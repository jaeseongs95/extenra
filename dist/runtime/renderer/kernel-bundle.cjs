'use strict';
// Auto-generated World 998 Renderer Kernel Bundle (zero external dependencies).
(function() {
  const __mods = {
  "../../core/ui-schema-validator.js": function(module, exports, require) {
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
const _StringIndexOf = Function.prototype.call.bind(String.prototype.indexOf);
const _StringSlice = Function.prototype.call.bind(String.prototype.slice);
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

function ownProp(obj, key) {
  return _ObjectHasOwn(obj, key) ? obj[key] : undefined;
}

function arrayIncludesSafe(list, val) {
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
  const allList = ownProp(cond, 'all');
  if (allList !== undefined) {
    if (!_ArrayIsArray(allList)) {
      return { ok: false, reason: 'ERR_UI_CONDITION_INVALID' };
    }
    for (let i = 0; i < allList.length; i += 1) {
      if (!_ObjectHasOwn(allList, i)) {
        return { ok: false, reason: 'ERR_UI_CONDITION_INVALID' };
      }
      const r = validateUiCondition(allList[i], depth + 1);
      if (!r.ok) return r;
    }
    return { ok: true };
  }
  const anyList = ownProp(cond, 'any');
  if (anyList !== undefined) {
    if (!_ArrayIsArray(anyList)) {
      return { ok: false, reason: 'ERR_UI_CONDITION_INVALID' };
    }
    for (let i = 0; i < anyList.length; i += 1) {
      if (!_ObjectHasOwn(anyList, i)) {
        return { ok: false, reason: 'ERR_UI_CONDITION_INVALID' };
      }
      const r = validateUiCondition(anyList[i], depth + 1);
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
  const allList = ownProp(cond, 'all');
  if (allList !== undefined) {
    if (!_ArrayIsArray(allList)) return false;
    for (let i = 0; i < allList.length; i += 1) {
      if (!_ObjectHasOwn(allList, i) || !evaluateUiCondition(allList[i], state, depth + 1)) return false;
    }
    return true;
  }
  const anyList = ownProp(cond, 'any');
  if (anyList !== undefined) {
    if (!_ArrayIsArray(anyList)) return false;
    for (let i = 0; i < anyList.length; i += 1) {
      if (_ObjectHasOwn(anyList, i) && evaluateUiCondition(anyList[i], state, depth + 1)) return true;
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
    const nodeType = ownProp(node, 'type');
    if (typeof nodeType !== 'string' || !_SetHas(ALLOWED_UI_NODE_TYPE_SET, nodeType)) {
      pushErrorSafe(errors, `${pathLabel}: unsupported node type "${_String(nodeType)}"`);
      return;
    }
    const nodeId = ownProp(node, 'id');
    if (nodeId !== undefined) {
      if (typeof nodeId !== 'string' || !_RegExpExec(SAFE_NODE_ID_RE, nodeId)) {
        pushErrorSafe(errors, `${pathLabel}: invalid node id "${_String(nodeId)}"`);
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
    if (nodeType === 'select' || nodeType === 'segmented' || nodeType === 'tabs') {
      const optionsVal = ownProp(node, 'options');
      if (!_ArrayIsArray(optionsVal)) {
        pushErrorSafe(errors, `${pathLabel}: ${nodeType} node requires options array`);
      }
    }
    if (nodeType === 'list') {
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

  },
  "../../core/service-bus-policy.js": function(module, exports, require) {
'use strict';

/**
 * Pure vendor- & runtime-neutral Service Bus & Event Bus Security Policy (v3.0.0 — SOLID #0).
 *
 * - Enforces `<pluginId>.<name>` service naming (plus explicit well-known host service slots
 *   such as `host.statusbar` when declared in manifest `permissions.services.provide`).
 * - Default-deny `allowedCallers`: omitting `allowedCallers` permits ONLY the provider itself;
 *   explicit caller pluginIds or `'*'` are required for cross-plugin calls.
 * - Deep plain-data structured clone stripping `__proto__`, `constructor`, `prototype`,
 *   and rejecting functions / circular references / excessive nesting depth.
 */

// NEW-BLK-01 / R3-BLK-01..04: Capture JS primordials at module load so shared World 998 prototype tampering cannot bypass policy checks.
const _Error = Error;
const _String = String;
const _ObjectFreeze = Object.freeze;
const _ObjectKeys = Object.keys;
const _ObjectCreate = Object.create;
const _ObjectDefineProperty = Object.defineProperty;
const _ObjectHasOwn = Function.prototype.call.bind(Object.prototype.hasOwnProperty);
const _ArrayIsArray = Array.isArray;
const _NumberIsFinite = Number.isFinite;
const _Date = Date;
const _DateGetTime = Function.prototype.call.bind(Date.prototype.getTime);
const _Set = Set;
const _SetHas = Function.prototype.call.bind(Set.prototype.has);
const _SetAdd = Function.prototype.call.bind(Set.prototype.add);
const _WeakSet = WeakSet;
const _WeakSetHas = Function.prototype.call.bind(WeakSet.prototype.has);
const _WeakSetAdd = Function.prototype.call.bind(WeakSet.prototype.add);
const _WeakSetDelete = Function.prototype.call.bind(WeakSet.prototype.delete);
// R3-BLK-04: Capture RegExp.prototype.exec directly (RegExp.prototype.test delegates dynamically to this.exec).
const _RegExpExec = Function.prototype.call.bind(RegExp.prototype.exec);
const _StringStartsWith = Function.prototype.call.bind(String.prototype.startsWith);

const WELL_KNOWN_HOST_SERVICES = _ObjectFreeze(['host.statusbar']);
const WELL_KNOWN_HOST_SERVICE_SET = new _Set(WELL_KNOWN_HOST_SERVICES);
const SERVICE_NAME_RE = /^[a-z0-9][a-z0-9._-]{1,63}\.[a-z0-9][a-z0-9._-]{1,63}$/;
const FORBIDDEN_KEYS = new _Set(['__proto__', 'constructor', 'prototype']);
const MAX_PAYLOAD_DEPTH = 12;

function defineSafeDataProp(target, key, value) {
  const desc = _ObjectCreate(null);
  desc.value = value;
  desc.enumerable = true;
  desc.configurable = true;
  desc.writable = true;
  _ObjectDefineProperty(target, key, desc);
}

function pushSafe(arr, value) {
  defineSafeDataProp(arr, arr.length, value);
}

function getOwn(obj, key) {
  if (!obj || (typeof obj !== 'object' && typeof obj !== 'function')) return undefined;
  return _ObjectHasOwn(obj, key) ? obj[key] : undefined;
}

function isNativeDate(val) {
  try {
    _DateGetTime(val);
    return true;
  } catch (_e) {
    return false;
  }
}

/**
 * Validates a namespaced inter-addon service name (`<pluginId>.<service>`).
 *
 * @param {string} pluginId
 * @param {string} serviceName
 * @param {{ allowWellKnownHostServices?: boolean }} [opts]
 * @returns {{ ok: boolean, serviceName?: string, isWellKnownHostService?: boolean, reason?: string }}
 */
function validateServiceName(pluginId, serviceName, opts) {
  // R3-BLK-03: Never read inherited Object.prototype.allowWellKnownHostServices
  const allowWellKnownHostServices = !!getOwn(opts, 'allowWellKnownHostServices');
  if (typeof pluginId !== 'string' || !pluginId) {
    return { ok: false, reason: 'ERR_INVALID_PLUGIN_ID' };
  }
  if (typeof serviceName !== 'string' || _RegExpExec(SERVICE_NAME_RE, serviceName) === null) {
    return { ok: false, reason: 'ERR_INVALID_SERVICE_NAME' };
  }
  if (_StringStartsWith(serviceName, `${pluginId}.`)) {
    return { ok: true, serviceName, isWellKnownHostService: false };
  }
  if (allowWellKnownHostServices && _SetHas(WELL_KNOWN_HOST_SERVICE_SET, serviceName)) {
    return { ok: true, serviceName, isWellKnownHostService: true };
  }
  return { ok: false, reason: 'ERR_SERVICE_NAMESPACE_MISMATCH' };
}

/**
 * Checks whether a caller plugin is permitted to invoke a provider's service.
 *
 * @param {string} providerPluginId
 * @param {string} callerPluginId
 * @param {string[]} allowedCallers
 * @returns {boolean}
 */
function isCallerAllowed(providerPluginId, callerPluginId, allowedCallers) {
  if (typeof callerPluginId !== 'string' || !callerPluginId) return false;
  if (callerPluginId === providerPluginId) return true;
  if (!_ArrayIsArray(allowedCallers) || allowedCallers.length === 0) {
    return false; // Default-deny
  }
  for (let i = 0; i < allowedCallers.length; i += 1) {
    if (!_ObjectHasOwn(allowedCallers, i)) continue;
    const entry = allowedCallers[i];
    if (entry === '*' || entry === callerPluginId) {
      return true;
    }
  }
  return false;
}

/**
 * Deep-clones and sanitizes an untrusted service-bus payload, stripping unsafe prototype keys and capping recursion depth.
 *
 * @param {unknown} value
 * @param {number} [maxDepth=MAX_PAYLOAD_DEPTH]
 * @returns {unknown}
 */
function sanitizeBusPayload(value, maxDepth = MAX_PAYLOAD_DEPTH) {
  const seen = new _WeakSet();

  function clone(val, depth) {
    if (depth > maxDepth) {
      throw new _Error('ERR_BUS_PAYLOAD_TOO_DEEP');
    }
    if (val === null || val === undefined || typeof val === 'boolean' || typeof val === 'string') {
      return val;
    }
    if (typeof val === 'number') {
      return _NumberIsFinite(val) ? val : null;
    }
    if (typeof val === 'function' || typeof val === 'symbol' || typeof val === 'bigint') {
      throw new _Error('ERR_BUS_PAYLOAD_NON_SERIALIZABLE');
    }
    if (typeof val === 'object') {
      if (_WeakSetHas(seen, val)) {
        throw new _Error('ERR_BUS_PAYLOAD_CIRCULAR');
      }
      // Reject DOM nodes or host objects cleanly
      if (typeof val.nodeType === 'number' && typeof val.nodeName === 'string') {
        throw new _Error('ERR_BUS_PAYLOAD_DOM_NODE_FORBIDDEN');
      }
      _WeakSetAdd(seen, val);
      try {
        if (_ArrayIsArray(val)) {
          const arr = [];
          for (let i = 0; i < val.length; i += 1) {
            const elem = _ObjectHasOwn(val, i) ? val[i] : undefined;
            defineSafeDataProp(arr, i, clone(elem, depth + 1));
          }
          return arr;
        }
        // R3-NB-03: Use internal [[DateValue]] brand check via captured Date.prototype.getTime (immune to Date[Symbol.hasInstance])
        if (isNativeDate(val)) {
          return new _Date(_DateGetTime(val));
        }
        const out = {};
        const keys = _ObjectKeys(val);
        for (let i = 0; i < keys.length; i += 1) {
          const k = keys[i];
          if (_SetHas(FORBIDDEN_KEYS, k)) continue;
          const clonedVal = clone(val[k], depth + 1);
          if (clonedVal !== undefined) {
            defineSafeDataProp(out, k, clonedVal);
          }
        }
        return out;
      } finally {
        _WeakSetDelete(seen, val);
      }
    }
    return undefined;
  }

  return clone(value, 0);
}

/**
 * Validates a manifest's `permissions.services` (`provide` / `consume`) declarations.
 *
 * @param {string} pluginId
 * @param {Record<string, unknown> | null | undefined} servicesPerm
 * @returns {{ ok: boolean, provide?: Array<{ name: string, allowedCallers: string[], isWellKnownHostService: boolean }>, consume?: string[], reason?: string, errors?: string[] }}
 */
function validateServicePermissions(pluginId, servicesPerm) {
  if (servicesPerm === null || servicesPerm === undefined) {
    return { ok: true, provide: [], consume: [] };
  }
  if (typeof servicesPerm !== 'object' || _ArrayIsArray(servicesPerm)) {
    return { ok: false, reason: 'ERR_INVALID_SERVICE_PERMISSIONS', errors: ['permissions.services must be an object'] };
  }
  const errors = [];
  const provide = [];
  const seenProvide = new _Set();

  const rawProvide = getOwn(servicesPerm, 'provide');
  if (_ArrayIsArray(rawProvide)) {
    for (let i = 0; i < rawProvide.length; i += 1) {
      const entry = _ObjectHasOwn(rawProvide, i) ? rawProvide[i] : undefined;
      if (!entry || typeof entry !== 'object') {
        pushSafe(errors, `permissions.services.provide[${i}] must be an object`);
        continue;
      }
      const entryName = getOwn(entry, 'name');
      const nameOpts = _ObjectCreate(null);
      nameOpts.allowWellKnownHostServices = true;
      const check = validateServiceName(pluginId, entryName, nameOpts);
      if (!check.ok) {
        pushSafe(errors, `permissions.services.provide[${i}].name "${_String(entryName)}": ${check.reason}`);
        continue;
      }
      if (_SetHas(seenProvide, entryName)) {
        pushSafe(errors, `Duplicate provided service "${entryName}"`);
        continue;
      }
      _SetAdd(seenProvide, entryName);
      const callersCopy = [];
      const rawCallers = getOwn(entry, 'allowedCallers');
      if (_ArrayIsArray(rawCallers)) {
        for (let j = 0; j < rawCallers.length; j += 1) {
          if (_ObjectHasOwn(rawCallers, j)) {
            pushSafe(callersCopy, rawCallers[j]);
          }
        }
      }
      pushSafe(provide, {
        name: entryName,
        allowedCallers: callersCopy,
      });
    }
  }

  const consume = [];
  const seenConsume = new _Set();
  const rawConsume = getOwn(servicesPerm, 'consume');
  if (_ArrayIsArray(rawConsume)) {
    for (let i = 0; i < rawConsume.length; i += 1) {
      const name = _ObjectHasOwn(rawConsume, i) ? rawConsume[i] : undefined;
      if (typeof name !== 'string' || _RegExpExec(SERVICE_NAME_RE, name) === null) {
        pushSafe(errors, `Invalid consumed service name "${_String(name)}"`);
      } else if (!_SetHas(seenConsume, name)) {
        _SetAdd(seenConsume, name);
        pushSafe(consume, name);
      }
    }
  }

  if (errors.length > 0) {
    return { ok: false, reason: 'ERR_INVALID_SERVICE_PERMISSIONS', errors };
  }
  return { ok: true, provide, consume };
}

module.exports = {
  WELL_KNOWN_HOST_SERVICES,
  SERVICE_NAME_RE,
  MAX_PAYLOAD_DEPTH,
  validateServiceName,
  isCallerAllowed,
  sanitizeBusPayload,
  validateServicePermissions,
};

  },
  "../../core/net-policy.js": function(module, exports, require) {
'use strict';

/**
 * Pure vendor- & runtime-neutral Dual-Key Network Policy Engine (v3.0.0 — SOLID #0).
 *
 * ZERO Node.js built-in imports, ZERO vendor literals.
 *
 * Enforces the locked deliberation contract:
 * 1. `permissions.net.httpsHosts` (Desktop + Remote Web):
 *    - Public HTTPS FQDN only (`<= 253` chars, no wildcards, no raw IPv4/IPv6,
 *      no `localhost`, no internal suffixes, no profile-forbidden auth/host origins).
 *    - `credentials: 'omit'`, forbidden headers stripped (`Cookie`, `Host`, `Origin`, `Referer`).
 *    - Manual redirects up to `MAX_HTTPS_REDIRECTS` (3), re-validating every hop.
 *    - DNS pre-resolution IP classifier blocks RFC1918, loopback, link-local, IMDS (`169.254.169.254`),
 *      CGNAT, multicast, and IPv4-mapped IPv6 equivalents.
 * 2. `permissions.net.localLoopback` (Desktop `trusted` ONLY):
 *    - Explicit integer ports (`1024..65535`) or profile-resolved named targets (no wildcards).
 *    - Normalizes `localhost` -> `127.0.0.1` literal.
 *    - ZERO redirects (`MAX_LOOPBACK_REDIRECTS = 0`).
 *    - Strictly omitted / denied on Remote Web.
 */

// Capture JS & WHATWG URL primordials at module load so shared World 998 prototype/global tampering
// cannot bypass httpsHosts/secretHeaders policy gates, and browsers without URL.parse remain supported.
const _URL = typeof URL === 'function' ? URL : null;
const _urlGetters = _URL
  ? {
      href: Function.prototype.call.bind(Object.getOwnPropertyDescriptor(_URL.prototype, 'href').get),
      origin: Function.prototype.call.bind(Object.getOwnPropertyDescriptor(_URL.prototype, 'origin').get),
      protocol: Function.prototype.call.bind(Object.getOwnPropertyDescriptor(_URL.prototype, 'protocol').get),
      username: Function.prototype.call.bind(Object.getOwnPropertyDescriptor(_URL.prototype, 'username').get),
      password: Function.prototype.call.bind(Object.getOwnPropertyDescriptor(_URL.prototype, 'password').get),
      hostname: Function.prototype.call.bind(Object.getOwnPropertyDescriptor(_URL.prototype, 'hostname').get),
      port: Function.prototype.call.bind(Object.getOwnPropertyDescriptor(_URL.prototype, 'port').get),
      pathname: Function.prototype.call.bind(Object.getOwnPropertyDescriptor(_URL.prototype, 'pathname').get),
      search: Function.prototype.call.bind(Object.getOwnPropertyDescriptor(_URL.prototype, 'search').get),
    }
  : null;
const _ObjectCreate = Object.create;
const _ObjectDefineProperty = Object.defineProperty;
const _ObjectFreeze = Object.freeze;
const _ObjectEntries = Object.entries;
const _ObjectHasOwn = Function.prototype.call.bind(Object.prototype.hasOwnProperty);
const _ArrayIsArray = Array.isArray;
const _Set = Set;
const _SetHas = Function.prototype.call.bind(Set.prototype.has);
const _SetAdd = Function.prototype.call.bind(Set.prototype.add);
const _Number = Number;
const _NumberIsInteger = Number.isInteger;
const _NumberParseInt = Number.parseInt;
const _NumberToString = Function.prototype.call.bind(Number.prototype.toString);
const _String = String;
const _StringTrim = Function.prototype.call.bind(String.prototype.trim);
const _StringToLowerCase = Function.prototype.call.bind(String.prototype.toLowerCase);
const _StringToUpperCase = Function.prototype.call.bind(String.prototype.toUpperCase);
const _StringStartsWith = Function.prototype.call.bind(String.prototype.startsWith);
const _StringEndsWith = Function.prototype.call.bind(String.prototype.endsWith);
const _StringIncludes = Function.prototype.call.bind(String.prototype.includes);
const _StringSlice = Function.prototype.call.bind(String.prototype.slice);
const _StringIndexOf = Function.prototype.call.bind(String.prototype.indexOf);
const _StringCharCodeAt = Function.prototype.call.bind(String.prototype.charCodeAt);
const _RegExpExec = Function.prototype.call.bind(RegExp.prototype.exec);
const _RegExpTest = Function.prototype.call.bind(RegExp.prototype.test);

const FORBIDDEN_URL_BIDI_ZW_RE = /[\u200b-\u200f\u2028-\u202f\u2060-\u206f\ufeff]/;

const MAX_FQDN_LENGTH = 253;
const MAX_URL_LENGTH = 8192;
const PUBLIC_FQDN_RE = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;
const NAMED_LOOPBACK_TARGET_RE = /^[a-z0-9][a-z0-9._-]{1,63}$/;
const HEADER_NAME_RE = /^[a-z0-9-]+$/i;
const HEADER_CTRL_RE = /[\r\n\0]/;
const MAX_HTTPS_REDIRECTS = 3;
const MAX_LOOPBACK_REDIRECTS = 0;

const FORBIDDEN_INTERNAL_SUFFIXES = _ObjectFreeze([
  '.local',
  '.internal',
  '.localhost',
  '.localdomain',
  '.lan',
  '.home',
  '.corp',
  '.intranet',
  '.arpa',
  '.home.arpa',
]);

const FORBIDDEN_REQUEST_HEADERS = _ObjectFreeze([
  'cookie',
  'cookie2',
  'host',
  'origin',
  'referer',
  'proxy-authorization',
  'x-forwarded-for',
  'x-forwarded-host',
  'x-real-ip',
]);
const FORBIDDEN_REQUEST_HEADER_SET = new _Set(FORBIDDEN_REQUEST_HEADERS);

const ALLOWED_METHODS = new _Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']);
const STRICT_URL_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*$/;

/**
 * Strict Pre-Parse URL syntax gate that rejects control characters (including `\\t`/`\\r`/`\\n`
 * silently stripped by WHATWG URL), Bidi/zero-width characters, backslashes, raw authority `@`
 * (including empty userinfo `https://@host`), `#fragment`, and pathname `;` matrix parameters
 * (while preserving legitimate `;` inside query strings).
 *
 * @param {string} rawUrl
 * @param {{ allowFragment?: boolean, allowMatrixParams?: boolean, allowBackslash?: boolean }} [options={}]
 * @returns {{ ok: boolean, url?: string, reason?: string }}
 */
function validateRawUrlSyntax(rawUrl, options) {
  const allowFragment =
    options && typeof options === 'object' && _ObjectHasOwn(options, 'allowFragment') ? options.allowFragment === true : false;
  const allowMatrixParams =
    options && typeof options === 'object' && _ObjectHasOwn(options, 'allowMatrixParams') ? options.allowMatrixParams === true : false;
  const allowBackslash =
    options && typeof options === 'object' && _ObjectHasOwn(options, 'allowBackslash') ? options.allowBackslash === true : false;
  if (typeof rawUrl !== 'string') {
    return { ok: false, reason: 'ERR_NET_INVALID_URL' };
  }
  if (rawUrl.length > MAX_URL_LENGTH) {
    return { ok: false, reason: 'ERR_NET_URL_TOO_LONG' };
  }
  for (let i = 0; i < rawUrl.length; i += 1) {
    const code = _StringCharCodeAt(rawUrl, i);
    if (code <= 0x1f || code === 0x7f) {
      return { ok: false, reason: 'ERR_NET_URL_SYNTAX_FORBIDDEN' };
    }
  }
  const trimmed = _StringTrim(rawUrl);
  if (!trimmed) {
    return { ok: false, reason: 'ERR_NET_INVALID_URL' };
  }
  if (_RegExpTest(FORBIDDEN_URL_BIDI_ZW_RE, trimmed)) {
    return { ok: false, reason: 'ERR_NET_URL_SYNTAX_FORBIDDEN' };
  }
  if (!allowBackslash && _StringIndexOf(trimmed, '\\') !== -1) {
    return { ok: false, reason: 'ERR_NET_URL_SYNTAX_FORBIDDEN' };
  }
  const hashIdx = _StringIndexOf(trimmed, '#');
  if (!allowFragment && hashIdx !== -1) {
    return { ok: false, reason: 'ERR_NET_URL_FRAGMENT_FORBIDDEN' };
  }
  const schemeEnd = _StringIndexOf(trimmed, '://');
  if (schemeEnd <= 0) {
    return { ok: false, reason: 'ERR_NET_INVALID_URL' };
  }
  const rawScheme = _StringSlice(trimmed, 0, schemeEnd);
  if (!_RegExpTest(STRICT_URL_SCHEME_RE, rawScheme)) {
    return { ok: false, reason: 'ERR_NET_URL_SYNTAX_FORBIDDEN' };
  }
  const authStart = schemeEnd + 3;
  if (authStart >= trimmed.length) {
    return { ok: false, reason: 'ERR_NET_INVALID_URL' };
  }
  if (_StringCharCodeAt(trimmed, authStart) === 0x2f) {
    return { ok: false, reason: 'ERR_NET_URL_SYNTAX_FORBIDDEN' };
  }
  let authEnd = trimmed.length;
  for (let i = authStart; i < trimmed.length; i += 1) {
    const c = _StringCharCodeAt(trimmed, i);
    if (c === 0x2f || c === 0x3f || c === 0x23) {
      authEnd = i;
      break;
    }
  }
  const rawAuthority = _StringSlice(trimmed, authStart, authEnd);
  if (!rawAuthority) {
    return { ok: false, reason: 'ERR_NET_INVALID_URL' };
  }
  if (_StringIndexOf(rawAuthority, '@') !== -1) {
    return { ok: false, reason: 'ERR_NET_CREDENTIALS_IN_URL_FORBIDDEN' };
  }
  if (!allowMatrixParams && authEnd < trimmed.length && _StringCharCodeAt(trimmed, authEnd) === 0x2f) {
    const queryIdx = _StringIndexOf(trimmed, '?', authEnd);
    let pathEnd = trimmed.length;
    if (queryIdx !== -1 && queryIdx < pathEnd) pathEnd = queryIdx;
    if (hashIdx !== -1 && hashIdx > authEnd && hashIdx < pathEnd) pathEnd = hashIdx;
    const rawPathname = _StringSlice(trimmed, authEnd, pathEnd);
    if (_StringIndexOf(rawPathname, ';') !== -1) {
      return { ok: false, reason: 'ERR_NET_URL_MATRIX_FORBIDDEN' };
    }
  }
  return { ok: true, url: trimmed };
}

function parseUrlSafe(rawStr) {
  if (!_URL) return null;
  let u;
  try {
    u = new _URL(rawStr);
  } catch (_err) {
    return null;
  }
  return {
    href: _urlGetters.href(u),
    origin: _urlGetters.origin(u),
    protocol: _urlGetters.protocol(u),
    username: _urlGetters.username(u),
    password: _urlGetters.password(u),
    hostname: _urlGetters.hostname(u),
    port: _urlGetters.port(u),
    pathname: _urlGetters.pathname(u),
    search: _urlGetters.search(u),
  };
}

function normalizeHostName(raw) {
  if (typeof raw !== 'string') return '';
  let s = _StringToLowerCase(_StringTrim(raw));
  if (_StringEndsWith(s, '.')) s = _StringSlice(s, 0, -1);
  return s;
}

function isForbiddenHostMatch(host, forbiddenHosts = []) {
  if (!host) return true;
  if (host === 'localhost') return true;
  for (let i = 0; i < FORBIDDEN_INTERNAL_SUFFIXES.length; i += 1) {
    if (_StringEndsWith(host, FORBIDDEN_INTERNAL_SUFFIXES[i])) return true;
  }
  if (_ArrayIsArray(forbiddenHosts)) {
    for (let i = 0; i < forbiddenHosts.length; i += 1) {
      const f = normalizeHostName(forbiddenHosts[i]);
      if (!f) continue;
      if (host === f || _StringEndsWith(host, `.${f}`)) return true;
    }
  }
  return false;
}

function isPublicFqdnHost(rawHost, opts) {
  const forbiddenHosts =
    opts && typeof opts === 'object' && _ObjectHasOwn(opts, 'forbiddenHosts') ? opts.forbiddenHosts : [];
  const host = normalizeHostName(rawHost);
  if (!host || host.length > MAX_FQDN_LENGTH) return false;
  if (_StringIncludes(host, '*') || _StringIncludes(host, ':') || _StringIncludes(host, '/') || _StringIncludes(host, '@')) {
    return false;
  }
  if (!_RegExpExec(PUBLIC_FQDN_RE, host)) return false;
  if (isForbiddenHostMatch(host, forbiddenHosts)) return false;
  return true;
}

function pushOwnSlot(arr, value) {
  const desc = _ObjectCreate(null);
  desc.value = value;
  desc.enumerable = true;
  desc.writable = true;
  desc.configurable = true;
  _ObjectDefineProperty(arr, arr.length, desc);
}

function splitLiteralSafe(str, sep) {
  const out = [];
  const s = _String(str || '');
  const sepLen = sep.length;
  let pos = 0;
  const len = s.length;
  while (pos <= len) {
    const idx = _StringIndexOf(s, sep, pos);
    const end = idx === -1 ? len : idx;
    pushOwnSlot(out, _StringSlice(s, pos, end));
    if (idx === -1) break;
    pos = idx + sepLen;
  }
  return out;
}

function parseIpv4Octets(ip) {
  const parts = splitLiteralSafe(_StringTrim(_String(ip || '')), '.');
  if (parts.length !== 4) return null;
  const out = [];
  for (let i = 0; i < 4; i += 1) {
    if (!_RegExpTest(/^\d{1,3}$/, parts[i])) return null;
    if (parts[i].length > 1 && _StringCharCodeAt(parts[i], 0) === 0x30) return null;
    const n = _Number(parts[i]);
    if (!_NumberIsInteger(n) || n < 0 || n > 255) return null;
    pushOwnSlot(out, n);
  }
  return out;
}

function isPrivateOrReservedIpv4Octets(octets) {
  if (!octets || octets.length !== 4) return true;
  const a = octets[0];
  const b = octets[1];
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8 (RFC1918)
  if (a === 127) return true; // 127.0.0.0/8 (Loopback)
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT)
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 (Link-local & Cloud IMDS 169.254.169.254)
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 (RFC1918)
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 (RFC1918)
  if (a === 192 && b === 0 && (octets[2] === 0 || octets[2] === 2)) return true; // IETF / TEST-NET-1
  if (a === 198 && (b === 18 || b === 19)) return true; // Benchmarking
  if (a === 198 && b === 51 && octets[2] === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && octets[2] === 113) return true; // TEST-NET-3
  if (a >= 224) return true; // Multicast & Reserved (224.0.0.0/4, 240.0.0.0/4, broadcast)
  return false;
}

function expandIpv6Groups(rawIp) {
  let ip = _StringToLowerCase(_StringTrim(_String(rawIp || '')));
  if (ip.length >= 2 && _StringCharCodeAt(ip, 0) === 0x5b && _StringCharCodeAt(ip, ip.length - 1) === 0x5d) {
    ip = _StringSlice(ip, 1, -1);
  }
  const zoneIdx = _StringIndexOf(ip, '%');
  if (zoneIdx !== -1) ip = _StringSlice(ip, 0, zoneIdx);
  if (_StringIndexOf(ip, ':') === -1) return null;

  // Handle embedded IPv4 tail (e.g. ::ffff:127.0.0.1)
  let lastColon = -1;
  for (let i = ip.length - 1; i >= 0; i -= 1) {
    if (_StringCharCodeAt(ip, i) === 0x3a) {
      lastColon = i;
      break;
    }
  }
  const tail = _StringSlice(ip, lastColon + 1);
  if (_StringIndexOf(tail, '.') !== -1) {
    const v4 = parseIpv4Octets(tail);
    if (!v4) return null;
    const hi = _NumberToString((v4[0] << 8) | v4[1], 16);
    const lo = _NumberToString((v4[2] << 8) | v4[3], 16);
    ip = `${_StringSlice(ip, 0, lastColon)}:${hi}:${lo}`;
  }

  const halves = splitLiteralSafe(ip, '::');
  if (halves.length > 2) return null;
  const left = halves[0] ? splitLiteralSafe(halves[0], ':') : [];
  const right = halves.length === 2 && halves[1] ? splitLiteralSafe(halves[1], ':') : [];
  const missing = halves.length === 2 ? 8 - (left.length + right.length) : 0;
  if (missing < 0 || (halves.length === 1 && left.length !== 8)) return null;

  const groups = [];
  for (let i = 0; i < left.length; i += 1) pushOwnSlot(groups, left[i]);
  for (let i = 0; i < missing; i += 1) pushOwnSlot(groups, '0');
  for (let i = 0; i < right.length; i += 1) pushOwnSlot(groups, right[i]);
  if (groups.length !== 8) return null;
  const nums = [];
  for (let i = 0; i < 8; i += 1) {
    if (!_RegExpTest(/^[0-9a-f]{1,4}$/, groups[i])) return null;
    pushOwnSlot(nums, _NumberParseInt(groups[i], 16));
  }
  return nums;
}

/**
 * Returns true if the IP address is private, loopback, link-local, IMDS, multicast,
 * reserved, IPv4-mapped private IPv6, or unparseable (fail-closed).
 */
function isPrivateOrReservedIp(rawIp) {
  if (typeof rawIp !== 'string') return true;
  const trimmed = _StringTrim(rawIp);
  if (!trimmed) return true;
  const v4 = parseIpv4Octets(trimmed);
  if (v4) {
    return isPrivateOrReservedIpv4Octets(v4);
  }
  const v6 = expandIpv6Groups(trimmed);
  if (!v6) return true; // Fail-closed on unparseable IP

  const allZeroPrefix6 = v6[0] === 0 && v6[1] === 0 && v6[2] === 0 && v6[3] === 0 && v6[4] === 0;
  // Unspecified :: and Loopback ::1
  if (allZeroPrefix6 && v6[5] === 0 && v6[6] === 0 && (v6[7] === 0 || v6[7] === 1)) {
    return true;
  }
  // IPv4-mapped ::ffff:0:0/96, IPv4-compatible ::/96, RFC 2765 ::ffff:0:0:0/96, or NAT64 64:ff9b::/96
  // Unconditionally blocked (v4.1.0 SSRF hardening) to eliminate dual-stack / NAT64 bypass vectors.
  const isV4Mapped = allZeroPrefix6 && (v6[5] === 0xffff || v6[5] === 0);
  const isV4Translated = v6[0] === 0 && v6[1] === 0 && v6[2] === 0 && v6[3] === 0 && v6[4] === 0xffff && v6[5] === 0;
  const isNat64 = v6[0] === 0x0064 && v6[1] === 0xff9b && v6[2] === 0 && v6[3] === 0 && v6[4] === 0 && v6[5] === 0;
  if (isV4Mapped || isV4Translated || isNat64) {
    return true;
  }
  // RFC 8215 Local-Use NAT64 64:ff9b:1::/48
  if (v6[0] === 0x0064 && v6[1] === 0xff9b && v6[2] === 0x0001) return true;
  // RFC 4291 / IANA Reserved 0000::/8 (e.g., 0000:0001::1 outside ::/96)
  if ((v6[0] & 0xff00) === 0x0000) return true;
  // RFC 6666 Discard-Only 100::/64
  if (v6[0] === 0x0100 && v6[1] === 0 && v6[2] === 0 && v6[3] === 0) return true;
  // 6to4 2002::/16 (always block to prevent tunneled SSRF)
  if (v6[0] === 0x2002) return true;
  // Teredo 2001:0000::/32
  if (v6[0] === 0x2001 && v6[1] === 0x0000) return true;
  // Unique Local fc00::/7
  if ((v6[0] & 0xfe00) === 0xfc00) return true;
  // Link-Local fe80::/10
  if ((v6[0] & 0xffc0) === 0xfe80) return true;
  // Site-Local (deprecated) fec0::/10
  if ((v6[0] & 0xffc0) === 0xfec0) return true;
  // Multicast ff00::/8
  if ((v6[0] & 0xff00) === 0xff00) return true;
  // Documentation 2001:db8::/32
  if (v6[0] === 0x2001 && v6[1] === 0x0db8) return true;
  return false;
}

function normalizeLoopbackTarget(entry) {
  if (typeof entry === 'number' && _NumberIsInteger(entry) && entry >= 1024 && entry <= 65535) {
    return { kind: 'port', port: entry };
  }
  if (typeof entry === 'string') {
    const trimmed = _StringTrim(entry);
    if (_RegExpTest(NAMED_LOOPBACK_TARGET_RE, trimmed)) {
      return { kind: 'named', name: trimmed };
    }
  }
  return null;
}

function validateNetPermissions(netPerm, opts) {
  const trustLevel =
    opts && typeof opts === 'object' && _ObjectHasOwn(opts, 'trustLevel') ? opts.trustLevel : 'restricted';
  const forbiddenHosts =
    opts && typeof opts === 'object' && _ObjectHasOwn(opts, 'forbiddenHosts') ? opts.forbiddenHosts : [];
  if (netPerm === null || netPerm === undefined) {
    return { ok: true, httpsHosts: [], localLoopback: [], userApprovedHttps: false };
  }
  if (typeof netPerm !== 'object' || _ArrayIsArray(netPerm)) {
    return { ok: false, reason: 'ERR_INVALID_NET_PERMISSIONS', errors: ['permissions.net must be an object'] };
  }
  const errors = [];
  const httpsHosts = [];
  const seenHosts = new _Set();
  const rawHttpsHosts = _ObjectHasOwn(netPerm, 'httpsHosts') ? netPerm.httpsHosts : undefined;
  if (rawHttpsHosts !== undefined) {
    if (!_ArrayIsArray(rawHttpsHosts)) {
      pushOwnSlot(errors, 'permissions.net.httpsHosts must be an array');
    } else {
      for (let i = 0; i < rawHttpsHosts.length; i += 1) {
        const raw = _ObjectHasOwn(rawHttpsHosts, i) ? rawHttpsHosts[i] : undefined;
        const norm = normalizeHostName(raw);
        if (!isPublicFqdnHost(norm, { forbiddenHosts })) {
          pushOwnSlot(errors, `Invalid or forbidden httpsHost "${_String(raw)}"`);
        } else if (!_SetHas(seenHosts, norm)) {
          _SetAdd(seenHosts, norm);
          pushOwnSlot(httpsHosts, norm);
        }
      }
    }
  }

  let userApprovedHttps = false;
  const rawUserApproved = _ObjectHasOwn(netPerm, 'userApprovedHttps') ? netPerm.userApprovedHttps : undefined;
  if (rawUserApproved !== undefined) {
    if (typeof rawUserApproved !== 'boolean') {
      pushOwnSlot(errors, 'permissions.net.userApprovedHttps must be a boolean');
    } else {
      userApprovedHttps = rawUserApproved;
    }
  }

  const localLoopback = [];
  const seenLoopback = new _Set();
  const rawLocalLoopback = _ObjectHasOwn(netPerm, 'localLoopback') ? netPerm.localLoopback : undefined;
  if (rawLocalLoopback !== undefined) {
    if (!_ArrayIsArray(rawLocalLoopback)) {
      pushOwnSlot(errors, 'permissions.net.localLoopback must be an array');
    } else {
      if (rawLocalLoopback.length > 0 && trustLevel !== 'trusted') {
        return {
          ok: false,
          reason: 'ERR_RESTRICTED_LOCAL_LOOPBACK_FORBIDDEN',
          errors: ['permissions.net.localLoopback requires trustLevel: "trusted" and Desktop host trust approval'],
        };
      }
      for (let i = 0; i < rawLocalLoopback.length; i += 1) {
        const item = _ObjectHasOwn(rawLocalLoopback, i) ? rawLocalLoopback[i] : undefined;
        const parsed = normalizeLoopbackTarget(item);
        if (!parsed) {
          pushOwnSlot(errors, `Invalid localLoopback target "${_String(item)}" (must be port 1024..65535 or named target)`);
        } else {
          const key = parsed.kind === 'port' ? `port:${parsed.port}` : `named:${parsed.name}`;
          if (!_SetHas(seenLoopback, key)) {
            _SetAdd(seenLoopback, key);
            pushOwnSlot(localLoopback, parsed.kind === 'port' ? parsed.port : parsed.name);
          }
        }
      }
    }
  }

  if (errors.length > 0) {
    return { ok: false, reason: 'ERR_INVALID_NET_PERMISSIONS', errors };
  }
  return { ok: true, httpsHosts, localLoopback, userApprovedHttps };
}

function sanitizeNetHeaders(rawHeaders) {
  const clean = {};
  if (!rawHeaders || typeof rawHeaders !== 'object') return clean;
  const entries = _ArrayIsArray(rawHeaders) ? rawHeaders : _ObjectEntries(rawHeaders);
  for (let i = 0; i < entries.length; i += 1) {
    if (!_ObjectHasOwn(entries, i)) continue;
    const pair = entries[i];
    if (!_ArrayIsArray(pair) || pair.length < 2) continue;
    const rawName = _StringTrim(_String((_ObjectHasOwn(pair, 0) ? pair[0] : '') || ''));
    const lower = _StringToLowerCase(rawName);
    if (!rawName || !_RegExpExec(HEADER_NAME_RE, rawName)) continue;
    if (
      _SetHas(FORBIDDEN_REQUEST_HEADER_SET, lower) ||
      _StringStartsWith(lower, 'sec-fetch-') ||
      _StringStartsWith(lower, 'proxy-') ||
      _StringStartsWith(lower, 'x-addon-host-')
    ) {
      continue;
    }
    const valField = _ObjectHasOwn(pair, 1) ? pair[1] : undefined;
    const rawVal = _String(valField === undefined || valField === null ? '' : valField);
    if (_RegExpExec(HEADER_CTRL_RE, rawVal)) continue;
    const desc = _ObjectCreate(null);
    desc.value = rawVal;
    desc.enumerable = true;
    desc.writable = true;
    desc.configurable = true;
    _ObjectDefineProperty(clean, rawName, desc);
  }
  return clean;
}

/**
 * Classifies and authorizes a single `net.fetch(url, init)` target against a plugin's
 * validated dual-key net policy.
 *
 * @param {string} rawUrl
 * @param {Record<string, unknown>} [init={}]
 * @param {{
 *   httpsHosts?: string[],
 *   localLoopback?: Array<number|string>,
 *   namedLoopbackPorts?: Record<string, number>,
 *   dynamicLoopbackPorts?: number[],
 *   forbiddenHosts?: string[],
 *   allowLoopback?: boolean,
 * }} [policy={}]
 * @returns {Record<string, unknown>}
 */
function evaluateNetRequest(rawUrl, init = {}, policy = {}) {
  const syntaxCheck = validateRawUrlSyntax(rawUrl);
  if (!syntaxCheck.ok) {
    return { ok: false, reason: syntaxCheck.reason };
  }
  const parsed = parseUrlSafe(syntaxCheck.url);
  if (!parsed) {
    return { ok: false, reason: 'ERR_NET_INVALID_URL' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, reason: 'ERR_NET_CREDENTIALS_IN_URL_FORBIDDEN' };
  }

  const rawInit = init && typeof init === 'object' ? init : null;
  const rawPolicy = policy && typeof policy === 'object' ? policy : null;
  const initMethod = rawInit && _ObjectHasOwn(rawInit, 'method') ? rawInit.method : null;
  const method = _StringToUpperCase(_StringTrim(_String(initMethod || 'GET')));
  if (!_SetHas(ALLOWED_METHODS, method)) {
    return { ok: false, reason: `ERR_NET_METHOD_FORBIDDEN:${method}` };
  }

  const initHeaders = rawInit && _ObjectHasOwn(rawInit, 'headers') ? rawInit.headers : null;
  const headers = sanitizeNetHeaders(initHeaders);
  const rawHost = normalizeHostName(parsed.hostname);
  const isLoopbackHost = rawHost === 'localhost' || rawHost === '127.0.0.1' || rawHost === '[::1]' || rawHost === '::1';

  if (isLoopbackHost) {
    const allowLoopback = rawPolicy && _ObjectHasOwn(rawPolicy, 'allowLoopback') ? rawPolicy.allowLoopback === true : false;
    if (!allowLoopback) {
      return { ok: false, reason: 'ERR_NET_LOOPBACK_NOT_SUPPORTED' };
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { ok: false, reason: 'ERR_NET_SCHEME_FORBIDDEN' };
    }
    const explicitPort = parsed.port ? _Number(parsed.port) : parsed.protocol === 'https:' ? 443 : 80;
    if (!_NumberIsInteger(explicitPort) || explicitPort < 1024 || explicitPort > 65535) {
      return { ok: false, reason: 'ERR_NET_LOOPBACK_PORT_FORBIDDEN' };
    }
    const allowedPorts = new _Set();
    const rawDeclared = rawPolicy && _ObjectHasOwn(rawPolicy, 'localLoopback') ? rawPolicy.localLoopback : null;
    const declared = _ArrayIsArray(rawDeclared) ? rawDeclared : [];
    const rawNamedMap = rawPolicy && _ObjectHasOwn(rawPolicy, 'namedLoopbackPorts') ? rawPolicy.namedLoopbackPorts : null;
    const namedMap = rawNamedMap && typeof rawNamedMap === 'object' ? rawNamedMap : {};
    let hasNamedTarget = false;
    for (let i = 0; i < declared.length; i += 1) {
      if (!_ObjectHasOwn(declared, i)) continue;
      const entry = declared[i];
      if (typeof entry === 'number' && _NumberIsInteger(entry) && entry >= 1024 && entry <= 65535) {
        _SetAdd(allowedPorts, entry);
      } else if (typeof entry === 'string') {
        hasNamedTarget = true;
        if (_ObjectHasOwn(namedMap, entry)) {
          const resolvedPort = _Number(namedMap[entry]);
          if (_NumberIsInteger(resolvedPort) && resolvedPort >= 1024 && resolvedPort <= 65535) {
            _SetAdd(allowedPorts, resolvedPort);
          }
        }
      }
    }
    const rawDynPorts = rawPolicy && _ObjectHasOwn(rawPolicy, 'dynamicLoopbackPorts') ? rawPolicy.dynamicLoopbackPorts : null;
    if (hasNamedTarget && _ArrayIsArray(rawDynPorts)) {
      for (let i = 0; i < rawDynPorts.length; i += 1) {
        if (!_ObjectHasOwn(rawDynPorts, i)) continue;
        const dynPort = _Number(rawDynPorts[i]);
        if (_NumberIsInteger(dynPort) && dynPort >= 1024 && dynPort <= 65535) {
          _SetAdd(allowedPorts, dynPort);
        }
      }
    }
    if (!_SetHas(allowedPorts, explicitPort)) {
      return { ok: false, reason: `ERR_NET_LOOPBACK_PORT_NOT_ALLOWED:${explicitPort}` };
    }
    // Always normalize localhost / ::1 -> 127.0.0.1 literal, 0 redirects
    const normalizedUrl = `${parsed.protocol}//127.0.0.1:${explicitPort}${parsed.pathname}${parsed.search}`;
    return {
      ok: true,
      channel: 'localLoopback',
      method,
      url: normalizedUrl,
      hostname: '127.0.0.1',
      port: explicitPort,
      protocol: parsed.protocol,
      path: `${parsed.pathname}${parsed.search}`,
      headers,
      maxRedirects: MAX_LOOPBACK_REDIRECTS,
      credentials: 'omit',
    };
  }

  // Public HTTPS FQDN channel
  if (parsed.protocol !== 'https:') {
    return { ok: false, reason: 'ERR_NET_HTTPS_REQUIRED' };
  }
  const port = parsed.port ? _Number(parsed.port) : 443;
  if (!_NumberIsInteger(port) || port !== 443) {
    return { ok: false, reason: 'ERR_NET_NON_STANDARD_HTTPS_PORT_FORBIDDEN' };
  }
  const rawForbidden = rawPolicy && _ObjectHasOwn(rawPolicy, 'forbiddenHosts') ? rawPolicy.forbiddenHosts : null;
  const forbiddenHosts = _ArrayIsArray(rawForbidden) ? rawForbidden : [];
  if (!isPublicFqdnHost(rawHost, { forbiddenHosts })) {
    return { ok: false, reason: `ERR_NET_HOST_FORBIDDEN:${rawHost}` };
  }
  const allowSet = new _Set();
  const rawHttpsPolicy = rawPolicy && _ObjectHasOwn(rawPolicy, 'httpsHosts') ? rawPolicy.httpsHosts : null;
  const rawHttpsHosts = _ArrayIsArray(rawHttpsPolicy) ? rawHttpsPolicy : [];
  for (let i = 0; i < rawHttpsHosts.length; i += 1) {
    if (!_ObjectHasOwn(rawHttpsHosts, i)) continue;
    const normAllowed = normalizeHostName(rawHttpsHosts[i]);
    if (normAllowed) _SetAdd(allowSet, normAllowed);
  }
  if (!_SetHas(allowSet, rawHost)) {
    return { ok: false, reason: `ERR_NET_HOST_NOT_ALLOWED:${rawHost}` };
  }

  return {
    ok: true,
    channel: 'https',
    method,
    url: `${parsed.origin}${parsed.pathname}${parsed.search}`,
    hostname: rawHost,
    port: 443,
    protocol: 'https:',
    path: `${parsed.pathname}${parsed.search}`,
    headers,
    maxRedirects: MAX_HTTPS_REDIRECTS,
    credentials: 'omit',
  };
}

module.exports = {
  MAX_FQDN_LENGTH,
  PUBLIC_FQDN_RE,
  NAMED_LOOPBACK_TARGET_RE,
  MAX_HTTPS_REDIRECTS,
  MAX_LOOPBACK_REDIRECTS,
  FORBIDDEN_INTERNAL_SUFFIXES,
  FORBIDDEN_REQUEST_HEADERS,
  validateRawUrlSyntax,
  normalizeHostName,
  isPublicFqdnHost,
  isPrivateOrReservedIp,
  normalizeLoopbackTarget,
  validateNetPermissions,
  sanitizeNetHeaders,
  evaluateNetRequest,
};

  },
  "../../core/secrets-policy.js": function(module, exports, require) {
'use strict';

/**
 * Pure vendor- & runtime-neutral Secrets Storage, Header Injection & Settings Plaintext Guard (v4.1.0 — SOLID #0).
 *
 * ZERO Node.js built-in imports, ZERO vendor literals.
 * Captures all required primordials at module load so shared-realm prototype tampering
 * (e.g., `RegExp.prototype.test`, `Object.prototype` setters, `Array.prototype.push`, `Set.prototype.has`)
 * cannot exfiltrate `allowRead: false` secrets or bypass header/settings validation.
 */

const _ObjectCreate = Object.create;
const _ObjectDefineProperty = Object.defineProperty;
const _ObjectFreeze = Object.freeze;
const _ObjectKeys = Object.keys;
const _ObjectHasOwn = Function.prototype.call.bind(Object.prototype.hasOwnProperty);
const _ArrayIsArray = Array.isArray;
const _Set = Set;
const _SetHas = Function.prototype.call.bind(Set.prototype.has);
const _SetAdd = Function.prototype.call.bind(Set.prototype.add);
const _NumberIsInteger = Number.isInteger;
const _String = String;
const _StringTrim = Function.prototype.call.bind(String.prototype.trim);
const _StringToLowerCase = Function.prototype.call.bind(String.prototype.toLowerCase);
const _StringStartsWith = Function.prototype.call.bind(String.prototype.startsWith);
const _StringIndexOf = Function.prototype.call.bind(String.prototype.indexOf);
const _StringCharCodeAt = Function.prototype.call.bind(String.prototype.charCodeAt);
const _StringSlice = Function.prototype.call.bind(String.prototype.slice);
const _RegExpTest = Function.prototype.call.bind(RegExp.prototype.test);
const _RegExpExec = Function.prototype.call.bind(RegExp.prototype.exec);
const _TextEncoder = typeof TextEncoder === 'function' ? TextEncoder : null;
const _TextEncoderEncode = _TextEncoder ? Function.prototype.call.bind(_TextEncoder.prototype.encode) : null;
const _sharedTextEncoder = _TextEncoder ? new _TextEncoder() : null;
const _TypedArrayProto = typeof Uint8Array === 'function' ? Object.getPrototypeOf(Uint8Array.prototype) : null;
const _typedArrayLenDesc = _TypedArrayProto ? Object.getOwnPropertyDescriptor(_TypedArrayProto, 'length') : null;
const _getTypedArrayLength =
  _typedArrayLenDesc && typeof _typedArrayLenDesc.get === 'function'
    ? Function.prototype.call.bind(_typedArrayLenDesc.get)
    : null;

const SECRET_KEY_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,63}$/;
const HEADER_NAME_RE = /^[A-Za-z0-9-]+$/;
const HEADER_CTRL_RE = /[\r\n\0]/;
const FORBIDDEN_SECRET_KEYS = new _Set(['__proto__', 'constructor', 'prototype']);
const FORBIDDEN_SECRET_REQUEST_HEADERS = _ObjectFreeze([
  'cookie',
  'cookie2',
  'host',
  'origin',
  'referer',
  'proxy-authorization',
  'x-forwarded-for',
  'x-forwarded-host',
  'x-real-ip',
]);
const FORBIDDEN_SECRET_REQUEST_HEADER_SET = new _Set(FORBIDDEN_SECRET_REQUEST_HEADERS);

const DEFAULT_MAX_SECRET_KEYS = 32;
const MAX_SECRET_KEYS_LIMIT = 64;
const DEFAULT_MAX_SECRET_BYTES = 32768;
const MIN_MAX_SECRET_BYTES = 1024;
const MAX_SECRET_BYTES_LIMIT = 65536;
const MAX_SINGLE_SECRET_VALUE_BYTES = 8192;
const MAX_SECRET_HEADERS_PER_REQUEST = 8;
const MAX_SECRET_HEADER_AFFIX_LEN = 64;

const SENSITIVE_REDIRECT_STRIP_HEADERS = _ObjectFreeze([
  'authorization',
  'proxy-authorization',
  'x-api-key',
  'api-key',
  'x-goog-api-key',
  'x-auth-token',
  'x-access-token',
  'x-secret',
]);

// Normalized (lowercase, stripped '_' and '-') exact secret key allowlist-free block set.
// Deliberately excludes benign config names such as `maxTokens`, `cacheKey`, `publicKey`, `instanceId`.
const NORMALIZED_SECRET_FIELD_LIST = _ObjectFreeze([
  'apikey',
  'accesstoken',
  'refreshtoken',
  'idtoken',
  'authtoken',
  'clientsecret',
  'secretkey',
  'privatekey',
  'password',
  'passwd',
  'pwd',
  'secret',
  'token',
  'bearertoken',
  'authorization',
  'proxyauthorization',
  'xapikey',
  'xauthtoken',
  'xaccesstoken',
  'signingsecret',
  'webhooksecret',
  'sessiontoken',
  'sessionsecret',
  'csrftoken',
  'leasetoken',
  'sidecartoken',
  'masterkey',
  'encryptionkey',
]);
const NORMALIZED_SECRET_FIELD_SET = new _Set(NORMALIZED_SECRET_FIELD_LIST);

const PLAINTEXT_PEM_RE = /-----BEGIN [A-Z0-9 ]{0,32}PRIVATE KEY-----/;
const PLAINTEXT_KNOWN_TOKEN_RE =
  /\b(?:sk-(?:ant-|proj-|or-)?[A-Za-z0-9_-]{12,160}|AIza[0-9A-Za-z_-]{20,64}|gh[pousr]_[A-Za-z0-9]{20,100}|github_pat_[A-Za-z0-9_]{20,120}|xox[baprs]-[A-Za-z0-9-]{10,128}|(?:AKIA|ASIA)[0-9A-Z]{16})\b/;
const PLAINTEXT_JWT_RE = /\beyJ[A-Za-z0-9_-]{6,512}\.[A-Za-z0-9_-]{6,512}\.[A-Za-z0-9_-]{4,512}\b/;
const PLAINTEXT_AUTH_SCHEME_RE = /\b(?:Bearer|Basic)[ \t]+(\[REDACTED\][^\s"',;}\])]{0,502}|[^\s"',;}\])]{8,512})/gi;
const PLAINTEXT_QUERY_SECRET_RE =
  /(?:[?&]|%3[fF]|%26)(?:api[_-]?key|access[_-]?token|refresh[_-]?token|id[_-]?token|client[_-]?secret|token|secret|password|passwd|pwd|authorization|auth)(?:=|%3[dD])((?:(?!%26)[^&#\s"'<>]){4,512})/gi;

function defineHeaderProp(target, key, value) {
  const desc = _ObjectCreate(null);
  desc.value = value;
  desc.enumerable = true;
  desc.writable = true;
  desc.configurable = true;
  _ObjectDefineProperty(target, key, desc);
}

function pushOwnDataProp(arr, value) {
  defineHeaderProp(arr, arr.length, value);
}

function isSentinelMaskValue(raw) {
  if (!raw) return true;
  if (raw === 'REDACTED' || raw === '[REDACTED]' || raw === 'REDACTED:REDACTED' || raw === '[REDACTED]:[REDACTED]') {
    return true;
  }
  if (raw.length >= 4) {
    let allBullets = true;
    for (let i = 0; i < raw.length; i += 1) {
      if (_StringCharCodeAt(raw, i) !== 0x2022) {
        allBullets = false;
        break;
      }
    }
    if (allBullets) return true;
  }
  return false;
}

function normalizeFieldNameForSecretCheck(rawKey) {
  const lower = _StringToLowerCase(_String(rawKey || ''));
  let out = '';
  for (let i = 0; i < lower.length; i += 1) {
    const c = _StringCharCodeAt(lower, i);
    if (c === 0x5f || c === 0x2d) continue; // '_' or '-'
    out += _StringSlice(lower, i, i + 1);
  }
  return out;
}

function hasEmbeddedUrlUserinfo(str) {
  let schemeIdx = _StringIndexOf(str, '://');
  while (schemeIdx !== -1) {
    const authStart = schemeIdx + 3;
    let authEnd = authStart;
    let atIdx = -1;
    while (authEnd < str.length) {
      const c = _StringCharCodeAt(str, authEnd);
      if (c <= 0x20 || c === 0x2f || c === 0x3f || c === 0x23 || c === 0x5c) break;
      if (c === 0x40) atIdx = authEnd;
      authEnd += 1;
    }
    if (atIdx > authStart) {
      const userinfo = _StringSlice(str, authStart, atIdx);
      if (!isSentinelMaskValue(userinfo)) return true;
    }
    schemeIdx = _StringIndexOf(str, '://', authEnd);
  }
  return false;
}

function hasNonSentinelRegexMatch(re, str) {
  re.lastIndex = 0;
  let match = _RegExpExec(re, str);
  while (match !== null) {
    if (!isSentinelMaskValue(match[1])) {
      return true;
    }
    if (match[0].length === 0) {
      re.lastIndex += 1;
    }
    match = _RegExpExec(re, str);
  }
  return false;
}

function containsPlaintextSecretSignature(str) {
  if (typeof str !== 'string' || str.length < 8) return false;
  const trimmed = _StringTrim(str);
  if (!trimmed || isSentinelMaskValue(trimmed)) return false;
  if (_RegExpTest(PLAINTEXT_PEM_RE, trimmed)) return true;
  if (_RegExpTest(PLAINTEXT_KNOWN_TOKEN_RE, trimmed)) return true;
  if (_RegExpTest(PLAINTEXT_JWT_RE, trimmed)) return true;
  if (hasNonSentinelRegexMatch(PLAINTEXT_AUTH_SCHEME_RE, trimmed)) return true;
  if (hasEmbeddedUrlUserinfo(trimmed)) return true;
  if (hasNonSentinelRegexMatch(PLAINTEXT_QUERY_SECRET_RE, trimmed)) return true;
  return false;
}

/**
 * Recursively inspects a JSON-compatible settings object for plaintext secret fields or
 * embedded secret token signatures without mutating or leaking the secret value.
 *
 * @param {unknown} data
 * @param {{ maxDepth?: number }} [options={}]
 * @returns {{ found: boolean, path: string | null, reason: string | null }}
 */
function findPlaintextSecretInObject(data, options) {
  const rawMaxDepth = options && typeof options === 'object' && _ObjectHasOwn(options, 'maxDepth') ? options.maxDepth : 32;
  const depthLimit = _NumberIsInteger(rawMaxDepth) && rawMaxDepth > 0 ? rawMaxDepth : 32;
  const visited = new _Set();

  function walk(node, currentPath, depth) {
    if (node === null || node === undefined) return null;
    if (typeof node === 'string') {
      if (containsPlaintextSecretSignature(node)) {
        return currentPath || '$';
      }
      return null;
    }
    if (typeof node !== 'object') return null;
    if (_SetHas(visited, node)) return null;
    if (depth > depthLimit) {
      return currentPath || '$';
    }
    _SetAdd(visited, node);

    if (_ArrayIsArray(node)) {
      for (let i = 0; i < node.length; i += 1) {
        if (!_ObjectHasOwn(node, i)) continue;
        const hit = walk(node[i], `${currentPath}[${i}]`, depth + 1);
        if (hit) return hit;
      }
      return null;
    }

    const keys = _ObjectKeys(node);
    for (let i = 0; i < keys.length; i += 1) {
      const k = keys[i];
      if (!_ObjectHasOwn(node, k)) continue;
      const nextPath = currentPath ? `${currentPath}.${k}` : k;
      const val = node[k];
      const normKey = normalizeFieldNameForSecretCheck(k);
      if (_SetHas(NORMALIZED_SECRET_FIELD_SET, normKey)) {
        if (typeof val === 'string') {
          const trimmed = _StringTrim(val);
          if (trimmed && !isSentinelMaskValue(trimmed)) {
            return nextPath;
          }
        }
      }
      const hit = walk(val, nextPath, depth + 1);
      if (hit) return hit;
    }
    return null;
  }

  const hitPath = walk(data, '', 0);
  if (hitPath) {
    return {
      found: true,
      path: hitPath,
      reason: 'ERR_SETTINGS_PLAINTEXT_SECRET_FORBIDDEN',
    };
  }
  return { found: false, path: null, reason: null };
}

/**
 * Computes the UTF-8 byte length of a string across Node.js and browser runtimes.
 *
 * @param {string} str
 * @returns {number}
 */
function utf8ByteLength(str) {
  const s = _String(str || '');
  if (_sharedTextEncoder && _TextEncoderEncode && _getTypedArrayLength) {
    return _getTypedArrayLength(_TextEncoderEncode(_sharedTextEncoder, s));
  }
  if (typeof Buffer !== 'undefined' && typeof Buffer.byteLength === 'function') {
    return Buffer.byteLength(s, 'utf8');
  }
  let bytes = 0;
  for (let i = 0; i < s.length; i += 1) {
    const code = _StringCharCodeAt(s, i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4;
      i += 1;
    } else bytes += 3;
  }
  return bytes;
}

/**
 * Validates a secret key name against length and character constraints.
 *
 * @param {string} rawKey
 * @returns {{ ok: boolean, key?: string, reason?: string }}
 */
function validateSecretKey(rawKey) {
  if (typeof rawKey !== 'string') {
    return { ok: false, reason: 'ERR_SECRETS_INVALID_KEY' };
  }
  const key = _StringTrim(rawKey);
  if (!key || _SetHas(FORBIDDEN_SECRET_KEYS, key) || !_RegExpTest(SECRET_KEY_RE, key)) {
    return { ok: false, reason: 'ERR_SECRETS_INVALID_KEY' };
  }
  return { ok: true, key };
}

/**
 * Validates a secret value's type, byte budget, and control-character safety.
 *
 * @param {string} rawValue
 * @param {{ maxSingleBytes?: number }} [options]
 * @returns {{ ok: boolean, value?: string, byteLength?: number, reason?: string }}
 */
function validateSecretValue(rawValue, options) {
  const rawLimit =
    options && typeof options === 'object' && _ObjectHasOwn(options, 'maxSingleBytes')
      ? options.maxSingleBytes
      : MAX_SINGLE_SECRET_VALUE_BYTES;
  const maxSingleBytes =
    _NumberIsInteger(rawLimit) && rawLimit > 0 ? rawLimit : MAX_SINGLE_SECRET_VALUE_BYTES;
  if (typeof rawValue !== 'string') {
    return { ok: false, reason: 'ERR_SECRETS_INVALID_VALUE' };
  }
  if (rawValue.length === 0) {
    return { ok: false, reason: 'ERR_SECRETS_EMPTY_VALUE' };
  }
  if (_StringIndexOf(rawValue, '\0') !== -1) {
    return { ok: false, reason: 'ERR_SECRETS_INVALID_VALUE' };
  }
  const byteLength = utf8ByteLength(rawValue);
  if (byteLength > maxSingleBytes) {
    return { ok: false, reason: 'ERR_SECRETS_VALUE_TOO_LARGE' };
  }
  return { ok: true, value: rawValue, byteLength };
}

/**
 * Validates and clamps a manifest's `permissions.secrets` configuration.
 *
 * @param {Record<string, unknown> | null | undefined} secretsPerm
 * @param {{ trustLevel?: 'restricted' | 'trusted' }} [options]
 * @returns {{ ok: boolean, enabled?: boolean, maxKeys?: number, maxBytes?: number, allowRead?: boolean, reason?: string, errors?: string[] }}
 */
function validateSecretsPermissions(secretsPerm, options) {
  const trustLevel =
    options && typeof options === 'object' && _ObjectHasOwn(options, 'trustLevel') ? options.trustLevel : 'restricted';
  if (secretsPerm === null || secretsPerm === undefined) {
    return {
      ok: true,
      enabled: false,
      maxKeys: 0,
      maxBytes: 0,
      allowRead: false,
    };
  }
  if (typeof secretsPerm !== 'object' || _ArrayIsArray(secretsPerm)) {
    return {
      ok: false,
      reason: 'ERR_INVALID_SECRETS_PERMISSIONS',
      errors: ['permissions.secrets must be an object'],
    };
  }
  if (trustLevel !== 'trusted') {
    return {
      ok: false,
      reason: 'ERR_RESTRICTED_SECRETS_FORBIDDEN',
      errors: ['permissions.secrets requires trustLevel: "trusted" and host trust approval'],
    };
  }

  const errors = [];
  let maxKeys = DEFAULT_MAX_SECRET_KEYS;
  const rawMaxKeys = _ObjectHasOwn(secretsPerm, 'maxKeys') ? secretsPerm.maxKeys : undefined;
  if (rawMaxKeys !== undefined) {
    if (!_NumberIsInteger(rawMaxKeys) || rawMaxKeys < 1 || rawMaxKeys > MAX_SECRET_KEYS_LIMIT) {
      pushOwnDataProp(errors, `permissions.secrets.maxKeys must be an integer between 1 and ${MAX_SECRET_KEYS_LIMIT}`);
    } else {
      maxKeys = rawMaxKeys;
    }
  }

  let maxBytes = DEFAULT_MAX_SECRET_BYTES;
  const rawMaxBytes = _ObjectHasOwn(secretsPerm, 'maxBytes') ? secretsPerm.maxBytes : undefined;
  if (rawMaxBytes !== undefined) {
    if (
      !_NumberIsInteger(rawMaxBytes) ||
      rawMaxBytes < MIN_MAX_SECRET_BYTES ||
      rawMaxBytes > MAX_SECRET_BYTES_LIMIT
    ) {
      pushOwnDataProp(
        errors,
        `permissions.secrets.maxBytes must be an integer between ${MIN_MAX_SECRET_BYTES} and ${MAX_SECRET_BYTES_LIMIT}`
      );
    } else {
      maxBytes = rawMaxBytes;
    }
  }

  let allowRead = false;
  const rawAllowRead = _ObjectHasOwn(secretsPerm, 'allowRead') ? secretsPerm.allowRead : undefined;
  if (rawAllowRead !== undefined) {
    if (typeof rawAllowRead !== 'boolean') {
      pushOwnDataProp(errors, 'permissions.secrets.allowRead must be a boolean');
    } else {
      allowRead = rawAllowRead;
    }
  }

  if (errors.length > 0) {
    return { ok: false, reason: 'ERR_INVALID_SECRETS_PERMISSIONS', errors };
  }

  return {
    ok: true,
    enabled: true,
    maxKeys,
    maxBytes,
    allowRead,
  };
}

function isForbiddenSecretHeaderName(lowerName) {
  if (!lowerName) return true;
  if (_SetHas(FORBIDDEN_SECRET_KEYS, lowerName)) return true;
  if (_SetHas(FORBIDDEN_SECRET_REQUEST_HEADER_SET, lowerName)) return true;
  if (
    _StringStartsWith(lowerName, 'sec-fetch-') ||
    _StringStartsWith(lowerName, 'proxy-') ||
    _StringStartsWith(lowerName, 'x-addon-host-')
  ) {
    return true;
  }
  return false;
}

/**
 * Validates and normalizes `secretHeaders` template specifications prior to outbound fetch injection.
 *
 * @param {Record<string, unknown> | null | undefined} rawSecretHeaders
 * @returns {{ ok: boolean, entries?: Array<{ headerName: string, lowerName: string, secretKey: string, prefix: string, suffix: string }>, reason?: string }}
 */
function normalizeSecretHeadersSpec(rawSecretHeaders) {
  if (rawSecretHeaders === null || rawSecretHeaders === undefined) {
    return { ok: true, entries: [] };
  }
  if (typeof rawSecretHeaders !== 'object' || _ArrayIsArray(rawSecretHeaders)) {
    return { ok: false, reason: 'ERR_NET_INVALID_SECRET_HEADERS' };
  }

  const keys = _ObjectKeys(rawSecretHeaders);
  if (keys.length > MAX_SECRET_HEADERS_PER_REQUEST) {
    return { ok: false, reason: 'ERR_NET_TOO_MANY_SECRET_HEADERS' };
  }

  const entries = [];
  const seenLower = new _Set();
  for (let i = 0; i < keys.length; i += 1) {
    const rawHeaderName = _StringTrim(_String(keys[i] || ''));
    const lower = _StringToLowerCase(rawHeaderName);
    if (!rawHeaderName || !_RegExpTest(HEADER_NAME_RE, rawHeaderName) || isForbiddenSecretHeaderName(lower)) {
      return { ok: false, reason: `ERR_NET_SECRET_HEADER_FORBIDDEN:${rawHeaderName || 'empty'}` };
    }
    if (_SetHas(seenLower, lower)) {
      return { ok: false, reason: `ERR_NET_SECRET_HEADER_DUPLICATE:${lower}` };
    }
    _SetAdd(seenLower, lower);

    const spec = _ObjectHasOwn(rawSecretHeaders, keys[i]) ? rawSecretHeaders[keys[i]] : undefined;
    let secretKeyRaw;
    let prefix = '';
    let suffix = '';
    if (typeof spec === 'string') {
      secretKeyRaw = spec;
    } else if (spec && typeof spec === 'object' && !_ArrayIsArray(spec)) {
      secretKeyRaw = _ObjectHasOwn(spec, 'secretKey') ? spec.secretKey : undefined;
      const rawPrefix = _ObjectHasOwn(spec, 'prefix') ? spec.prefix : undefined;
      if (rawPrefix !== undefined) {
        if (typeof rawPrefix !== 'string' || rawPrefix.length > MAX_SECRET_HEADER_AFFIX_LEN || _RegExpTest(HEADER_CTRL_RE, rawPrefix)) {
          return { ok: false, reason: 'ERR_NET_INVALID_SECRET_HEADER_PREFIX' };
        }
        prefix = rawPrefix;
      }
      const rawSuffix = _ObjectHasOwn(spec, 'suffix') ? spec.suffix : undefined;
      if (rawSuffix !== undefined) {
        if (typeof rawSuffix !== 'string' || rawSuffix.length > MAX_SECRET_HEADER_AFFIX_LEN || _RegExpTest(HEADER_CTRL_RE, rawSuffix)) {
          return { ok: false, reason: 'ERR_NET_INVALID_SECRET_HEADER_SUFFIX' };
        }
        suffix = rawSuffix;
      }
    } else {
      return { ok: false, reason: 'ERR_NET_INVALID_SECRET_HEADERS' };
    }

    const keyCheck = validateSecretKey(secretKeyRaw);
    if (!keyCheck.ok) {
      return { ok: false, reason: keyCheck.reason };
    }

    pushOwnDataProp(entries, {
      headerName: rawHeaderName,
      lowerName: lower,
      secretKey: keyCheck.key,
      prefix,
      suffix,
    });
  }

  return { ok: true, entries };
}

/**
 * Resolves `secretHeaders` specifications into concrete outbound HTTP header values via an injected secret lookup function.
 * Uses null-prototype header maps and primordial property definitions so `Object.prototype` setters and
 * `RegExp.prototype.test` tampering in shared realms cannot intercept resolved secret values.
 *
 * @param {Record<string, unknown> | null | undefined} rawSecretHeaders
 * @param {(secretKey: string) => { ok: boolean, value?: string, reason?: string } | null | undefined} lookupFn
 * @returns {{ ok: boolean, reason: string | null, headers: Record<string, string>, injectedHeaderNames: string[] }}
 */
function resolveSecretHeaders(rawSecretHeaders, lookupFn) {
  const specRes = normalizeSecretHeadersSpec(rawSecretHeaders);
  if (!specRes.ok) {
    return { ok: false, reason: specRes.reason, headers: _ObjectCreate(null), injectedHeaderNames: [] };
  }
  if (specRes.entries.length === 0) {
    return { ok: true, reason: null, headers: _ObjectCreate(null), injectedHeaderNames: [] };
  }
  if (typeof lookupFn !== 'function') {
    return { ok: false, reason: 'ERR_SECRETS_NOT_DECLARED', headers: _ObjectCreate(null), injectedHeaderNames: [] };
  }

  const headers = _ObjectCreate(null);
  const injectedHeaderNames = [];
  for (let i = 0; i < specRes.entries.length; i += 1) {
    if (!_ObjectHasOwn(specRes.entries, i)) continue;
    const entry = specRes.entries[i];
    const lookupRes = lookupFn(entry.secretKey);
    const lookupOk = lookupRes && typeof lookupRes === 'object' && _ObjectHasOwn(lookupRes, 'ok') ? lookupRes.ok : false;
    const lookupVal = lookupRes && typeof lookupRes === 'object' && _ObjectHasOwn(lookupRes, 'value') ? lookupRes.value : undefined;
    const lookupReason = lookupRes && typeof lookupRes === 'object' && _ObjectHasOwn(lookupRes, 'reason') ? lookupRes.reason : null;
    if (lookupOk !== true || typeof lookupVal !== 'string' || lookupVal.length === 0) {
      return {
        ok: false,
        reason: lookupReason || `ERR_SECRET_NOT_FOUND:${entry.secretKey}`,
        headers: _ObjectCreate(null),
        injectedHeaderNames: [],
      };
    }
    if (_RegExpTest(HEADER_CTRL_RE, lookupVal)) {
      return {
        ok: false,
        reason: 'ERR_SECRET_INVALID_HEADER_VALUE',
        headers: _ObjectCreate(null),
        injectedHeaderNames: [],
      };
    }
    defineHeaderProp(headers, entry.headerName, `${entry.prefix}${lookupVal}${entry.suffix}`);
    pushOwnDataProp(injectedHeaderNames, entry.lowerName);
  }

  return { ok: true, reason: null, headers, injectedHeaderNames };
}

module.exports = {
  SECRET_KEY_RE,
  HEADER_NAME_RE,
  FORBIDDEN_SECRET_KEYS,
  DEFAULT_MAX_SECRET_KEYS,
  MAX_SECRET_KEYS_LIMIT,
  DEFAULT_MAX_SECRET_BYTES,
  MIN_MAX_SECRET_BYTES,
  MAX_SECRET_BYTES_LIMIT,
  MAX_SINGLE_SECRET_VALUE_BYTES,
  MAX_SECRET_HEADERS_PER_REQUEST,
  SENSITIVE_REDIRECT_STRIP_HEADERS,
  NORMALIZED_SECRET_FIELD_SET,
  findPlaintextSecretInObject,
  utf8ByteLength,
  validateSecretKey,
  validateSecretValue,
  validateSecretsPermissions,
  normalizeSecretHeadersSpec,
  resolveSecretHeaders,
};

  },
  "../../core/diagnostic-normalizer.js": function(module, exports, require) {
'use strict';

/**
 * Vendor-Independent Zero-Dependency Structured Host Diagnostic Normalizer (v4.1.0 — SOLID #0).
 *
 * Enforces Fail-Closed Allowlist error classification across Desktop Main, Desktop Isolated
 * World 998, and Remote Web without Node built-ins or external dependencies.
 * Captures all required primordial references at module load time so shared-realm prototype
 * tampering cannot leak raw text or hijack returned properties.
 */

const _ObjectCreate = Object.create;
const _ObjectDefineProperty = Object.defineProperty;
const _ObjectFreeze = Object.freeze;
const _ObjectHasOwn = Object.hasOwn;
const _ObjectGetPrototypeOf = Object.getPrototypeOf;
const _ObjectGetOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;
const _ObjectPrototype = Object.prototype;
const _ObjectToString = Function.prototype.call.bind(Object.prototype.toString);
const _FunctionCall = Function.prototype.call.bind(Function.prototype.call);
const _DOMExceptionPrototype = typeof DOMException === 'function' ? DOMException.prototype : null;
const _domExNameDesc = _DOMExceptionPrototype ? _ObjectGetOwnPropertyDescriptor(_DOMExceptionPrototype, 'name') : null;
const _domExNameGetter =
  _domExNameDesc && typeof _domExNameDesc.get === 'function'
    ? Function.prototype.call.bind(_domExNameDesc.get)
    : null;
const _domExMessageDesc = _DOMExceptionPrototype
  ? _ObjectGetOwnPropertyDescriptor(_DOMExceptionPrototype, 'message')
  : null;
const _domExMessageGetter =
  _domExMessageDesc && typeof _domExMessageDesc.get === 'function'
    ? Function.prototype.call.bind(_domExMessageDesc.get)
    : null;
const _String = String;
const _Number = Number;
const _NumberIsInteger = Number.isInteger;
const _MathMin = Math.min;
const _MathMax = Math.max;
const _StringSlice = Function.prototype.call.bind(String.prototype.slice);
const _StringTrim = Function.prototype.call.bind(String.prototype.trim);
const _StringIndexOf = Function.prototype.call.bind(String.prototype.indexOf);
const _StringToUpperCase = Function.prototype.call.bind(String.prototype.toUpperCase);
const _StringStartsWith = Function.prototype.call.bind(String.prototype.startsWith);
const _RegExpTest = Function.prototype.call.bind(RegExp.prototype.test);
const _RegExpExec = Function.prototype.call.bind(RegExp.prototype.exec);

const STRICT_DIAGNOSTIC_CODE_RE = /^[A-Z][A-Z0-9_]{1,63}$/;
const HTTP_STATUS_IN_CODE_RE = /_HTTP_([1-5][0-9]{2})$/;
const RAW_HTTP_STATUS_RE = /\b(?:http[ \t]+status|status(?:[ \t]+code)?|http)(?:[ \t]*[:=][ \t]*|[ \t]+)([45][0-9]{2})\b/i;

const RAW_AUTH_HINT_RE = /\b(?:unauthorized|unauthenticated|auth(?:entication|orization)?\s+required|oauth|invalid_token|token\s+expired|access\s+denied|forbidden)\b/i;
const RAW_RATE_LIMIT_RE = /\b(?:rate\s*limit(?:ed)?|too\s+many\s+requests|quota\s+exceeded)\b/i;
const RAW_TIMEOUT_RE = /\b(?:timed?\s*out|etimedout|deadline\s+exceeded|abort(?:ed|error))\b/i;
const RAW_NETWORK_RE = /\b(?:econnrefused|econnreset|enotfound|eai_again|ehostunreach|enetunreach|epipe|fetch\s+failed|network\s+error|socket\s+hang\s+up|dns|tls|certificate|connect(?:ion)?\s+(?:refused|reset|failed|closed))\b/i;
const RAW_PROCESS_RE = /\b(?:enoent|eacces|eperm|spawn|exited|crashed|process\s+(?:closed|terminated|unavailable)|not\s+running)\b/i;
const RAW_VALIDATION_RE = /\b(?:invalid\s+(?:json|config|argument|request|url|parameter)|syntaxerror|bad\s+request|malformed|unprocessable)\b/i;
const RAW_UPSTREAM_RE = /\b(?:internal\s+server\s+error|service\s+unavailable|bad\s+gateway|gateway\s+timeout|upstream)\b/i;

const DEFAULT_FALLBACK_CODE = 'ERR_UNKNOWN';
const DEFAULT_MAX_SUMMARY_LENGTH = 160;
const MIN_SUMMARY_LENGTH = 32;
const MAX_SUMMARY_LENGTH = 240;
const MAX_INSPECT_TEXT_LEN = 4096;

const DIAGNOSTIC_CATEGORIES = _ObjectFreeze([
  'auth',
  'network',
  'timeout',
  'validation',
  'permission',
  'conflict',
  'filesystem',
  'unavailable',
  'rate_limit',
  'internal',
]);

const CATEGORY_MAP = _ObjectCreate(null);
for (let i = 0; i < DIAGNOSTIC_CATEGORIES.length; i += 1) {
  CATEGORY_MAP[DIAGNOSTIC_CATEGORIES[i]] = true;
}

/**
 * @typedef {'auth' | 'network' | 'timeout' | 'validation' | 'permission' | 'conflict' | 'filesystem' | 'unavailable' | 'rate_limit' | 'internal'} HostDiagnosticCategory
 */

/**
 * @typedef {object} HostDiagnostic
 * @property {string} code
 * @property {HostDiagnosticCategory} category
 * @property {number | null} httpStatus
 * @property {boolean} retryable
 * @property {string} safeSummary
 */

/**
 * @typedef {object} SanitizedError
 * @property {string} code
 * @property {string} reason
 * @property {HostDiagnosticCategory} category
 * @property {number | null} httpStatus
 * @property {boolean} retryable
 * @property {string} safeSummary
 */

function defineDataProp(target, key, value) {
  const desc = _ObjectCreate(null);
  desc.value = value;
  desc.enumerable = true;
  desc.writable = false;
  desc.configurable = false;
  _ObjectDefineProperty(target, key, desc);
}

function makeMeta(category, retryable, safeSummary) {
  const m = _ObjectCreate(null);
  m.category = category;
  m.retryable = retryable;
  m.safeSummary = safeSummary;
  return _ObjectFreeze(m);
}

const CATEGORY_DEFAULT_SUMMARY = _ObjectCreate(null);
CATEGORY_DEFAULT_SUMMARY.auth = 'Authentication is required or credentials were rejected.';
CATEGORY_DEFAULT_SUMMARY.network = 'Network request failed.';
CATEGORY_DEFAULT_SUMMARY.timeout = 'The operation timed out or was aborted.';
CATEGORY_DEFAULT_SUMMARY.validation = 'The request or input did not pass validation.';
CATEGORY_DEFAULT_SUMMARY.permission = 'The operation is not permitted by host policy.';
CATEGORY_DEFAULT_SUMMARY.conflict = 'A state or version conflict prevented completion.';
CATEGORY_DEFAULT_SUMMARY.filesystem = 'A host filesystem operation failed.';
CATEGORY_DEFAULT_SUMMARY.unavailable = 'The requested host capability or service is unavailable.';
CATEGORY_DEFAULT_SUMMARY.rate_limit = 'Rate limit exceeded. Retry later.';
CATEGORY_DEFAULT_SUMMARY.internal = 'An internal host error occurred.';

const EXACT_CODE_CATALOG = _ObjectCreate(null);
// Auth / OAuth / Trust
EXACT_CODE_CATALOG.ERR_AUTH_REQUIRED = makeMeta('auth', false, 'Authentication is required.');
EXACT_CODE_CATALOG.ERR_MCP_AUTH_REQUIRED = makeMeta('auth', false, 'Authentication required for this server.');
EXACT_CODE_CATALOG.ERR_OAUTH_URL_MISSING = makeMeta('auth', false, 'OAuth sign-in URL was not provided by the host.');
EXACT_CODE_CATALOG.ERR_OAUTH_INVALID_URL = makeMeta('validation', false, 'OAuth sign-in URL failed host URL validation.');
EXACT_CODE_CATALOG.ERR_REMOTE_AUTH_REQUIRED = makeMeta('auth', false, 'Remote host bridge authentication is required.');
EXACT_CODE_CATALOG.ERR_REMOTE_PAIRING_REQUIRED = makeMeta('auth', false, 'Remote host bridge pairing is required.');
EXACT_CODE_CATALOG.ERR_REMOTE_TOKEN_INVALID = makeMeta('auth', false, 'Remote host bridge token is invalid or expired.');

// Network / SSRF / Timeout
EXACT_CODE_CATALOG.ERR_NET_ABORTED = makeMeta('timeout', true, 'Network request was aborted.');
EXACT_CODE_CATALOG.ERR_NET_TIMEOUT = makeMeta('timeout', true, 'Network request timed out.');
EXACT_CODE_CATALOG.ERR_TIMEOUT = makeMeta('timeout', true, 'Operation timed out.');
EXACT_CODE_CATALOG.ERR_NET_DNS_RESOLUTION_FAILED = makeMeta('network', true, 'DNS lookup failed for the target host.');
EXACT_CODE_CATALOG.ERR_NET_DNS_NO_RECORDS = makeMeta('network', true, 'DNS lookup returned no usable IP addresses.');
EXACT_CODE_CATALOG.ERR_NET_PRIVATE_IP_BLOCKED = makeMeta('permission', false, 'Target resolved to a blocked private or reserved IP address.');
EXACT_CODE_CATALOG.ERR_NET_RESPONSE_TOO_LARGE = makeMeta('validation', false, 'Network response exceeded the host size limit.');
EXACT_CODE_CATALOG.ERR_NET_REQUEST_BODY_TOO_LARGE = makeMeta('validation', false, 'Network request body exceeded the host size limit.');
EXACT_CODE_CATALOG.ERR_NET_RESPONSE_ERROR = makeMeta('network', true, 'Network response stream failed.');
EXACT_CODE_CATALOG.ERR_NET_REQUEST_FAILED = makeMeta('network', true, 'Network request could not be completed.');
EXACT_CODE_CATALOG.ERR_NET_NOT_DECLARED = makeMeta('permission', false, 'Network permission is not declared in the addon manifest.');
EXACT_CODE_CATALOG.ERR_NET_UNAVAILABLE = makeMeta('unavailable', true, 'Host network broker is unavailable.');
EXACT_CODE_CATALOG.ERR_NET_HOST_FORBIDDEN = makeMeta('permission', false, 'Target host is blocked by host security policy.');
EXACT_CODE_CATALOG.ERR_NET_HOST_NOT_ALLOWED = makeMeta('permission', false, 'Target host is not in the addon allowlist.');
EXACT_CODE_CATALOG.ERR_NET_METHOD_FORBIDDEN = makeMeta('permission', false, 'HTTP method is not allowed by host network policy.');
EXACT_CODE_CATALOG.ERR_NET_LOOPBACK_PORT_NOT_ALLOWED = makeMeta('permission', false, 'Loopback port is not allowed by the addon manifest.');
EXACT_CODE_CATALOG.ERR_NET_REDIRECT_FORBIDDEN = makeMeta('permission', false, 'HTTP redirect target was blocked by host policy.');
EXACT_CODE_CATALOG.ERR_NET_REDIRECT_LIMIT = makeMeta('network', false, 'Maximum number of HTTP redirects exceeded.');
EXACT_CODE_CATALOG.ERR_NET_REDIRECT_CROSS_ORIGIN_SENSITIVE = makeMeta('permission', false, 'Cross-origin redirect with sensitive headers was blocked.');
EXACT_CODE_CATALOG.ERR_NET_INVALID_URL = makeMeta('validation', false, 'Request URL failed strict host URL validation.');
EXACT_CODE_CATALOG.ERR_NET_URL_SYNTAX_FORBIDDEN = makeMeta('validation', false, 'Request URL contains forbidden syntax or control characters.');
EXACT_CODE_CATALOG.ERR_NET_URL_USERINFO_FORBIDDEN = makeMeta('validation', false, 'Embedded credentials in URLs are not allowed.');
EXACT_CODE_CATALOG.ERR_NET_URL_FRAGMENT_FORBIDDEN = makeMeta('validation', false, 'URL fragments are not allowed in brokered requests.');
EXACT_CODE_CATALOG.ERR_NET_URL_MATRIX_FORBIDDEN = makeMeta('validation', false, 'Matrix path parameters are not allowed in brokered requests.');
EXACT_CODE_CATALOG.ERR_MCP_CONNECTION_FAILED = makeMeta('network', true, 'Failed to connect to the server.');
EXACT_CODE_CATALOG.ERR_MCP_TIMEOUT = makeMeta('timeout', true, 'Server request timed out.');
EXACT_CODE_CATALOG.ERR_MCP_RATE_LIMITED = makeMeta('rate_limit', true, 'Server rate limit exceeded. Retry later.');
EXACT_CODE_CATALOG.ERR_MCP_PROCESS_UNAVAILABLE = makeMeta('unavailable', true, 'Server process is unavailable.');
EXACT_CODE_CATALOG.ERR_MCP_PROTOCOL_ERROR = makeMeta('validation', false, 'Server configuration or protocol error.');
EXACT_CODE_CATALOG.ERR_MCP_UPSTREAM_UNAVAILABLE = makeMeta('unavailable', true, 'Upstream server is temporarily unavailable.');
EXACT_CODE_CATALOG.ERR_MCP_RUNTIME_ERROR = makeMeta('internal', false, 'Server reported a runtime error.');

// Config Bridge
EXACT_CODE_CATALOG.ERR_CONFIG_CORRUPT_DESKTOP_RECOVERY_REQUIRED = makeMeta(
  'validation',
  false,
  'Configuration file is corrupt and must be recovered in the Desktop application.'
);
EXACT_CODE_CATALOG.ERR_CONFIG_CAS_CONFLICT = makeMeta('conflict', true, 'Configuration changed concurrently. Reload and retry.');
EXACT_CODE_CATALOG.ERR_CONFIG_LOCK_BUSY = makeMeta('conflict', true, 'Configuration lock is currently busy. Retry shortly.');
EXACT_CODE_CATALOG.ERR_CONFIG_INVALID_JSON = makeMeta('validation', false, 'Configuration file does not contain valid JSON.');
EXACT_CODE_CATALOG.ERR_CONFIG_MUST_BE_OBJECT = makeMeta('validation', false, 'Configuration root value must be a JSON object.');
EXACT_CODE_CATALOG.ERR_CONFIG_UNSAFE_PROTO_KEY = makeMeta('validation', false, 'Configuration contains forbidden prototype keys.');
EXACT_CODE_CATALOG.ERR_CONFIG_HARDLINK_FORBIDDEN = makeMeta('permission', false, 'Hardlinked configuration files are rejected by host security policy.');
EXACT_CODE_CATALOG.ERR_CONFIG_SYMLINK_FORBIDDEN = makeMeta('permission', false, 'Symlinked configuration files are rejected by host security policy.');
EXACT_CODE_CATALOG.ERR_CONFIG_ANCESTOR_SYMLINK_FORBIDDEN = makeMeta('permission', false, 'Symlinked parent directories are rejected by host security policy.');
EXACT_CODE_CATALOG.ERR_CONFIG_SCOPE_READ_ONLY = makeMeta('permission', false, 'Configuration scope is read-only.');
EXACT_CODE_CATALOG.ERR_CONFIG_SCOPE_NOT_DECLARED = makeMeta('permission', false, 'Configuration scope is not declared in the addon manifest.');
EXACT_CODE_CATALOG.ERR_CONFIG_SCOPE_NOT_SUPPORTED = makeMeta('unavailable', false, 'Configuration scope is not supported by this host.');
EXACT_CODE_CATALOG.ERR_CONFIG_BRIDGE_UNAVAILABLE = makeMeta('unavailable', true, 'Host configuration bridge is unavailable.');
EXACT_CODE_CATALOG.ERR_CONFIG_ACTION_NOT_SUPPORTED = makeMeta('unavailable', false, 'Requested configuration action is not supported.');
EXACT_CODE_CATALOG.ERR_CONFIG_ACTION_FAILED = makeMeta('internal', true, 'Configuration action failed.');
EXACT_CODE_CATALOG.ERR_CONFIG_NO_BACKUPS_AVAILABLE = makeMeta('filesystem', false, 'No configuration backups are available.');
EXACT_CODE_CATALOG.ERR_CONFIG_FILE_TOO_LARGE = makeMeta('validation', false, 'Configuration file exceeds the maximum allowed byte limit.');

// Settings Bridge
EXACT_CODE_CATALOG.ERR_SETTINGS_PLAINTEXT_SECRET_FORBIDDEN = makeMeta(
  'permission',
  false,
  'Plaintext secrets are forbidden in settingsBridge payloads.'
);
EXACT_CODE_CATALOG.ERR_SETTINGS_UNSAFE_PROTO_KEY = makeMeta('validation', false, 'Settings payload contains forbidden prototype keys.');
EXACT_CODE_CATALOG.ERR_SETTINGS_HARDLINK_FORBIDDEN = makeMeta('permission', false, 'Hardlinked settings files are rejected by host security policy.');
EXACT_CODE_CATALOG.ERR_SETTINGS_SYMLINK_FORBIDDEN = makeMeta('permission', false, 'Symlinked settings files are rejected by host security policy.');
EXACT_CODE_CATALOG.ERR_SETTINGS_FILE_TOO_LARGE = makeMeta('validation', false, 'Settings file exceeds the maximum allowed byte limit.');
EXACT_CODE_CATALOG.ERR_SETTINGS_BRIDGE_UNAVAILABLE = makeMeta('unavailable', true, 'Host settings bridge is unavailable.');
EXACT_CODE_CATALOG.ERR_SETTINGS_SAVE_UNAVAILABLE = makeMeta('unavailable', true, 'Host settings save operation is unavailable.');
EXACT_CODE_CATALOG.ERR_SETTINGS_WRITE_FAILED = makeMeta('filesystem', true, 'Failed to write settings file.');
EXACT_CODE_CATALOG.ERR_SETTINGS_READ_FAILED = makeMeta('filesystem', true, 'Failed to read settings file.');

// Secrets / Ports / Updates / Remote / Host Dialog
EXACT_CODE_CATALOG.ERR_SECRETS_READ_NOT_ALLOWED = makeMeta('permission', false, 'Reading secret values is disallowed by addon manifest policy.');
EXACT_CODE_CATALOG.ERR_SECRETS_NOT_DECLARED = makeMeta('permission', false, 'Secrets permission is not declared in the addon manifest.');
EXACT_CODE_CATALOG.ERR_SECRETS_UNAVAILABLE = makeMeta('unavailable', true, 'Host secrets store is unavailable.');
EXACT_CODE_CATALOG.ERR_PORT_ROTATE_COOLDOWN = makeMeta('rate_limit', true, 'Port rotation is cooling down. Retry shortly.');
EXACT_CODE_CATALOG.ERR_PORT_TARGET_NOT_ALLOWED = makeMeta('permission', false, 'Loopback port target is not permitted by the addon manifest.');
EXACT_CODE_CATALOG.ERR_UPDATE_DESKTOP_ONLY = makeMeta('unavailable', false, 'Self-updates are only available on the Desktop host.');
EXACT_CODE_CATALOG.ERR_UPDATE_USER_GESTURE_REQUIRED = makeMeta('permission', false, 'A direct user gesture is required to request an update.');
EXACT_CODE_CATALOG.ERR_UPDATE_STATUS_FAILED = makeMeta('unavailable', true, 'Failed to retrieve update status.');
EXACT_CODE_CATALOG.ERR_UPDATE_CHECK_FAILED = makeMeta('network', true, 'Failed to check for updates.');
EXACT_CODE_CATALOG.ERR_PLUGIN_UPDATE_FAILED = makeMeta('internal', true, 'Addon update operation failed.');
EXACT_CODE_CATALOG.ERR_UPDATE_RATE_LIMITED = makeMeta('rate_limit', true, 'Update check rate limit exceeded. Retry later.');
EXACT_CODE_CATALOG.ERR_REMOTE_HOST_DISPOSED = makeMeta('unavailable', false, 'Remote host bridge has been disposed.');
EXACT_CODE_CATALOG.ERR_REMOTE_HOST_NOT_CONNECTED = makeMeta('unavailable', true, 'Remote host bridge is not connected.');
EXACT_CODE_CATALOG.ERR_REMOTE_REQUEST_FAILED = makeMeta('network', true, 'Remote host bridge request failed.');
EXACT_CODE_CATALOG.ERR_HOST_BRIDGE_DIALOG_UNAVAILABLE = makeMeta('unavailable', false, 'Host bridge pairing dialog is unavailable.');
EXACT_CODE_CATALOG.ERR_HOST_BRIDGE_DIALOG_FAILED = makeMeta('internal', false, 'Failed to open host bridge dialog.');
EXACT_CODE_CATALOG.ERR_HOST_REFRESH_TIMEOUT = makeMeta('timeout', true, 'Host configuration refresh timed out.');
EXACT_CODE_CATALOG.ERR_HOST_REFRESH_REQUEST_FAILED = makeMeta('network', true, 'Host configuration refresh request failed.');
EXACT_CODE_CATALOG.ERR_HOST_REFRESH_UNSUPPORTED = makeMeta('unavailable', false, 'Host configuration refresh is not supported for this scope.');
EXACT_CODE_CATALOG.ERR_HOST_REFRESH_LS_UNAVAILABLE = makeMeta('unavailable', true, 'Host language server endpoint is unavailable.');
EXACT_CODE_CATALOG.ERR_RATE_LIMITED = makeMeta('rate_limit', true, 'Rate limit exceeded. Retry later.');
EXACT_CODE_CATALOG.ERR_PERMISSION_DENIED = makeMeta('permission', false, 'Permission denied.');
EXACT_CODE_CATALOG.ERR_CONFLICT = makeMeta('conflict', true, 'Resource conflict occurred.');
EXACT_CODE_CATALOG.ERR_INVALID_REQUEST = makeMeta('validation', false, 'Request parameters are invalid.');
EXACT_CODE_CATALOG.ERR_SERVICE_UNAVAILABLE = makeMeta('unavailable', true, 'Service is temporarily unavailable.');
EXACT_CODE_CATALOG.ERR_UNKNOWN = makeMeta('internal', false, 'An unexpected host error occurred.');

const SYS_ERR_CODE_MAP = _ObjectCreate(null);
SYS_ERR_CODE_MAP.ECONNREFUSED = 'ERR_NET_CONNECTION_REFUSED';
SYS_ERR_CODE_MAP.ECONNRESET = 'ERR_NET_CONNECTION_RESET';
SYS_ERR_CODE_MAP.ENOTFOUND = 'ERR_NET_DNS_RESOLUTION_FAILED';
SYS_ERR_CODE_MAP.EAI_AGAIN = 'ERR_NET_DNS_RESOLUTION_FAILED';
SYS_ERR_CODE_MAP.ETIMEDOUT = 'ERR_NET_TIMEOUT';
SYS_ERR_CODE_MAP.EHOSTUNREACH = 'ERR_NET_REQUEST_FAILED';
SYS_ERR_CODE_MAP.ENETUNREACH = 'ERR_NET_REQUEST_FAILED';
SYS_ERR_CODE_MAP.EPIPE = 'ERR_NET_REQUEST_FAILED';
SYS_ERR_CODE_MAP.ABORT_ERR = 'ERR_NET_ABORTED';
SYS_ERR_CODE_MAP.ENOENT = 'ERR_FS_NOT_FOUND';
SYS_ERR_CODE_MAP.EACCES = 'ERR_FS_PERMISSION_DENIED';
SYS_ERR_CODE_MAP.EPERM = 'ERR_FS_PERMISSION_DENIED';
SYS_ERR_CODE_MAP.EEXIST = 'ERR_FS_ALREADY_EXISTS';
SYS_ERR_CODE_MAP.ENOSPC = 'ERR_FS_NO_SPACE';
SYS_ERR_CODE_MAP.EMFILE = 'ERR_FS_TOO_MANY_OPEN_FILES';

function clampSummaryLength(raw) {
  if (!_NumberIsInteger(raw)) return DEFAULT_MAX_SUMMARY_LENGTH;
  return _MathMax(MIN_SUMMARY_LENGTH, _MathMin(MAX_SUMMARY_LENGTH, raw));
}

function normalizeHttpStatus(raw) {
  if (raw === null || raw === undefined) return null;
  const n = _Number(raw);
  if (_NumberIsInteger(n) && n >= 100 && n <= 599) return n;
  return null;
}

/**
 * Checks whether a value is a strict closed diagnostic code (`/^[A-Z][A-Z0-9_]{1,63}$/`).
 *
 * @param {unknown} code
 * @returns {boolean}
 */
function isStrictDiagnosticCode(code) {
  return typeof code === 'string' && _RegExpTest(STRICT_DIAGNOSTIC_CODE_RE, code);
}

/**
 * Extracts a strict closed base reason code, stripping any dynamic `:suffix` payload.
 *
 * @param {unknown} reason
 * @returns {string | null}
 */
function extractBaseReasonCode(reason) {
  if (typeof reason !== 'string') return null;
  const trimmed = _StringTrim(reason);
  if (!trimmed) return null;
  const colonIdx = _StringIndexOf(trimmed, ':');
  const candidate = colonIdx > 0 ? _StringSlice(trimmed, 0, colonIdx) : trimmed;
  if (_RegExpTest(STRICT_DIAGNOSTIC_CODE_RE, candidate)) {
    return candidate;
  }
  return null;
}

function classifyByHttpStatus(status) {
  if (status === 401) return { code: 'ERR_AUTH_REQUIRED', category: 'auth', retryable: false };
  if (status === 403) return { code: 'ERR_PERMISSION_DENIED', category: 'permission', retryable: false };
  if (status === 408 || status === 504) return { code: 'ERR_TIMEOUT', category: 'timeout', retryable: true };
  if (status === 409 || status === 412) return { code: 'ERR_CONFLICT', category: 'conflict', retryable: true };
  if (status === 429) return { code: 'ERR_RATE_LIMITED', category: 'rate_limit', retryable: true };
  if (status >= 400 && status < 500) return { code: 'ERR_INVALID_REQUEST', category: 'validation', retryable: false };
  if (status >= 500 && status <= 599) return { code: 'ERR_SERVICE_UNAVAILABLE', category: 'unavailable', retryable: true };
  return null;
}

function inferMetaFromCode(code, httpStatus) {
  if (_ObjectHasOwn(EXACT_CODE_CATALOG, code)) {
    return EXACT_CODE_CATALOG[code];
  }
  if (httpStatus !== null) {
    const byStatus = classifyByHttpStatus(httpStatus);
    if (byStatus) {
      return makeMeta(byStatus.category, byStatus.retryable, CATEGORY_DEFAULT_SUMMARY[byStatus.category]);
    }
  }
  if (_StringIndexOf(code, 'TIMEOUT') !== -1 || _StringIndexOf(code, 'ABORTED') !== -1) {
    return makeMeta('timeout', true, CATEGORY_DEFAULT_SUMMARY.timeout);
  }
  if (_StringIndexOf(code, 'RATE_LIMIT') !== -1 || _StringIndexOf(code, 'COOLDOWN') !== -1) {
    return makeMeta('rate_limit', true, CATEGORY_DEFAULT_SUMMARY.rate_limit);
  }
  if (_StringIndexOf(code, 'AUTH') !== -1 || _StringIndexOf(code, 'TOKEN') !== -1 || _StringIndexOf(code, 'PAIRING') !== -1) {
    return makeMeta('auth', false, CATEGORY_DEFAULT_SUMMARY.auth);
  }
  if (_StringIndexOf(code, 'CONFLICT') !== -1 || _StringIndexOf(code, 'BUSY') !== -1 || _StringIndexOf(code, 'LOCK') !== -1) {
    return makeMeta('conflict', true, CATEGORY_DEFAULT_SUMMARY.conflict);
  }
  if (
    _StringIndexOf(code, 'FORBIDDEN') !== -1 ||
    _StringIndexOf(code, 'DENIED') !== -1 ||
    _StringIndexOf(code, 'NOT_ALLOWED') !== -1 ||
    _StringIndexOf(code, 'NOT_DECLARED') !== -1 ||
    _StringIndexOf(code, 'READ_ONLY') !== -1 ||
    _StringIndexOf(code, 'SYMLINK') !== -1 ||
    _StringIndexOf(code, 'HARDLINK') !== -1 ||
    _StringIndexOf(code, 'TRUST') !== -1 ||
    _StringIndexOf(code, 'UNTRUSTED') !== -1 ||
    _StringIndexOf(code, 'GESTURE') !== -1
  ) {
    return makeMeta('permission', false, CATEGORY_DEFAULT_SUMMARY.permission);
  }
  if (
    _StringIndexOf(code, 'INVALID') !== -1 ||
    _StringIndexOf(code, 'TOO_LARGE') !== -1 ||
    _StringIndexOf(code, 'PROTO_KEY') !== -1 ||
    _StringIndexOf(code, 'MUST_BE_') !== -1 ||
    _StringIndexOf(code, 'MISSING') !== -1 ||
    _StringIndexOf(code, 'MALFORMED') !== -1 ||
    _StringIndexOf(code, 'CHECKSUM') !== -1 ||
    _StringIndexOf(code, 'DIGEST') !== -1 ||
    _StringIndexOf(code, 'SCHEMA') !== -1
  ) {
    return makeMeta('validation', false, CATEGORY_DEFAULT_SUMMARY.validation);
  }
  if (
    _StringIndexOf(code, 'UNAVAILABLE') !== -1 ||
    _StringIndexOf(code, 'UNSUPPORTED') !== -1 ||
    _StringIndexOf(code, 'NOT_SUPPORTED') !== -1 ||
    _StringIndexOf(code, 'DISPOSED') !== -1 ||
    _StringIndexOf(code, 'NOT_CONNECTED') !== -1 ||
    _StringIndexOf(code, 'DESKTOP_ONLY') !== -1 ||
    _StringIndexOf(code, 'NOT_FOUND') !== -1
  ) {
    return makeMeta('unavailable', true, CATEGORY_DEFAULT_SUMMARY.unavailable);
  }
  if (
    _StringStartsWith(code, 'ERR_FS_') ||
    _StringIndexOf(code, 'WRITE_FAILED') !== -1 ||
    _StringIndexOf(code, 'READ_FAILED') !== -1 ||
    _StringIndexOf(code, 'STAT_FAILED') !== -1 ||
    _StringIndexOf(code, 'REALPATH') !== -1 ||
    _StringIndexOf(code, 'BACKUP') !== -1
  ) {
    return makeMeta('filesystem', true, CATEGORY_DEFAULT_SUMMARY.filesystem);
  }
  if (_StringStartsWith(code, 'ERR_NET_') || _StringIndexOf(code, 'REQUEST_FAILED') !== -1 || _StringIndexOf(code, 'REMOTE_') !== -1) {
    return makeMeta('network', true, CATEGORY_DEFAULT_SUMMARY.network);
  }
  return makeMeta('internal', false, CATEGORY_DEFAULT_SUMMARY.internal);
}

function buildFrozenDiagnostic(code, category, httpStatus, retryable, safeSummary, maxSummaryLength) {
  const validCat = typeof category === 'string' && CATEGORY_MAP[category] ? category : 'internal';
  const rawSummary = typeof safeSummary === 'string' && safeSummary ? safeSummary : CATEGORY_DEFAULT_SUMMARY[validCat];
  const clampedSummary = rawSummary.length > maxSummaryLength ? _StringSlice(rawSummary, 0, maxSummaryLength) : rawSummary;
  const out = {};
  defineDataProp(out, 'code', code);
  defineDataProp(out, 'category', validCat);
  defineDataProp(out, 'httpStatus', httpStatus);
  defineDataProp(out, 'retryable', !!retryable);
  defineDataProp(out, 'safeSummary', clampedSummary);
  return _ObjectFreeze(out);
}

function readSafeErrorStringProp(input, prop, capturedDomExGetter) {
  if (_ObjectHasOwn(input, prop)) {
    return typeof input[prop] === 'string' ? input[prop] : null;
  }
  let proto = null;
  try {
    proto = _ObjectGetPrototypeOf(input);
  } catch (_err) {
    return null;
  }
  let depth = 0;
  let isDomExceptionInstance = false;
  while (proto !== null && proto !== _ObjectPrototype && depth < 8) {
    if (_DOMExceptionPrototype && proto === _DOMExceptionPrototype) {
      isDomExceptionInstance = true;
      break;
    }
    const desc = _ObjectGetOwnPropertyDescriptor(proto, prop);
    if (desc) {
      if (typeof desc.value === 'string') {
        return desc.value;
      }
      if (typeof desc.get === 'function' && _ObjectToString(input) === '[object DOMException]') {
        try {
          const val = _FunctionCall(desc.get, input);
          if (typeof val === 'string') return val;
        } catch (_getterErr) {
          return null;
        }
      }
      return null;
    }
    try {
      proto = _ObjectGetPrototypeOf(proto);
    } catch (_protoErr) {
      return null;
    }
    depth += 1;
  }
  if (isDomExceptionInstance && capturedDomExGetter) {
    try {
      const val = capturedDomExGetter(input);
      if (typeof val === 'string') return val;
    } catch (_domErr) {
      return null;
    }
  }
  return null;
}

function resolveFallbackCode(opts) {
  if (opts && typeof opts === 'object' && _ObjectHasOwn(opts, 'fallbackCode')) {
    const candidate = opts.fallbackCode;
    if (isStrictDiagnosticCode(candidate)) return candidate;
  }
  return DEFAULT_FALLBACK_CODE;
}

function resolveMaxSummaryLen(opts) {
  if (opts && typeof opts === 'object' && _ObjectHasOwn(opts, 'maxSummaryLength')) {
    return clampSummaryLength(opts.maxSummaryLength);
  }
  return DEFAULT_MAX_SUMMARY_LENGTH;
}

/**
 * Normalizes a host reason string, structured diagnostic, or error into a frozen `HostDiagnostic`
 * containing strictly closed allowlisted codes and summaries (zero raw text echo).
 *
 * @param {unknown} input
 * @param {{ fallbackCode?: string, maxSummaryLength?: number, httpStatus?: number | null }} [opts]
 * @returns {HostDiagnostic}
 */
function normalizeHostDiagnostic(input, opts) {
  const fallbackCode = resolveFallbackCode(opts);
  const maxSummaryLength = resolveMaxSummaryLen(opts);
  let explicitHttpStatus =
    opts && typeof opts === 'object' && _ObjectHasOwn(opts, 'httpStatus')
      ? normalizeHttpStatus(opts.httpStatus)
      : null;

  let code = null;
  let explicitCategory = null;
  let explicitRetryable = null;

  if (typeof input === 'string') {
    code = extractBaseReasonCode(input);
  } else if (input && typeof input === 'object') {
    if (_ObjectHasOwn(input, 'httpStatus') && explicitHttpStatus === null) {
      explicitHttpStatus = normalizeHttpStatus(input.httpStatus);
    }
    if (_ObjectHasOwn(input, 'status') && explicitHttpStatus === null) {
      explicitHttpStatus = normalizeHttpStatus(input.status);
    }
    if (_ObjectHasOwn(input, 'statusCode') && explicitHttpStatus === null) {
      explicitHttpStatus = normalizeHttpStatus(input.statusCode);
    }

    if (_ObjectHasOwn(input, 'code') && typeof input.code === 'string') {
      const upper = _StringToUpperCase(_StringTrim(input.code));
      if (_ObjectHasOwn(SYS_ERR_CODE_MAP, upper)) {
        code = SYS_ERR_CODE_MAP[upper];
      } else {
        code = extractBaseReasonCode(input.code);
      }
    }
    if (!code && _ObjectHasOwn(input, 'reason') && typeof input.reason === 'string') {
      code = extractBaseReasonCode(input.reason);
    }
    if (!code) {
      const errName = readSafeErrorStringProp(input, 'name', _domExNameGetter);
      if (errName === 'AbortError') code = 'ERR_NET_ABORTED';
      else if (errName === 'TimeoutError') code = 'ERR_NET_TIMEOUT';
    }
    if (!code) {
      const errMessage = readSafeErrorStringProp(input, 'message', _domExMessageGetter);
      if (errMessage) {
        const candidate = extractBaseReasonCode(errMessage);
        if (candidate && (_StringStartsWith(candidate, 'ERR_') || _ObjectHasOwn(EXACT_CODE_CATALOG, candidate))) {
          code = candidate;
        }
      }
    }
    if (_ObjectHasOwn(input, 'category') && typeof input.category === 'string' && CATEGORY_MAP[input.category]) {
      explicitCategory = input.category;
    }
    if (_ObjectHasOwn(input, 'retryable') && typeof input.retryable === 'boolean') {
      explicitRetryable = input.retryable;
    }
  }

  if (code && explicitHttpStatus === null) {
    const httpMatch = _RegExpExec(HTTP_STATUS_IN_CODE_RE, code);
    if (httpMatch) {
      explicitHttpStatus = normalizeHttpStatus(_Number(httpMatch[1]));
    }
  }

  if (!code && explicitHttpStatus !== null) {
    const byStatus = classifyByHttpStatus(explicitHttpStatus);
    if (byStatus) {
      code = byStatus.code;
    }
  }

  const finalCode = code || fallbackCode;
  const meta = inferMetaFromCode(finalCode, explicitHttpStatus);
  const finalCategory = explicitCategory || meta.category;
  const finalRetryable = explicitRetryable !== null ? explicitRetryable : meta.retryable;

  return buildFrozenDiagnostic(
    finalCode,
    finalCategory,
    explicitHttpStatus,
    finalRetryable,
    meta.safeSummary,
    maxSummaryLength
  );
}

/**
 * Fail-Closed Allowlist error normalizer for `ctx.security.sanitizeError(err, opts?)`.
 * Never echoes raw free-text error messages, secrets, URLs, or local paths.
 *
 * @param {unknown} err
 * @param {{ fallbackCode?: string, maxSummaryLength?: number }} [opts]
 * @returns {SanitizedError}
 */
function sanitizeError(err, opts) {
  let target = err;
  if (err && typeof err === 'object' && _ObjectHasOwn(err, 'diagnostic') && err.diagnostic && typeof err.diagnostic === 'object') {
    target = err.diagnostic;
  }
  const diag = normalizeHostDiagnostic(target, opts);
  const out = {};
  defineDataProp(out, 'code', diag.code);
  defineDataProp(out, 'reason', diag.code);
  defineDataProp(out, 'category', diag.category);
  defineDataProp(out, 'httpStatus', diag.httpStatus);
  defineDataProp(out, 'retryable', diag.retryable);
  defineDataProp(out, 'safeSummary', diag.safeSummary);
  return _ObjectFreeze(out);
}

/**
 * Classifies untrusted raw host/runtime error text (e.g., server state error strings) into a
 * strictly allowlisted `HostDiagnostic` without echoing any substring of the raw text.
 *
 * @param {unknown} rawText
 * @param {{ fallbackCode?: string, maxSummaryLength?: number }} [opts]
 * @returns {HostDiagnostic | null}
 */
function classifyRawRuntimeError(rawText, opts) {
  if (typeof rawText !== 'string') return null;
  const trimmed = _StringTrim(rawText);
  if (!trimmed) return null;
  const bounded = trimmed.length > MAX_INSPECT_TEXT_LEN ? _StringSlice(trimmed, 0, MAX_INSPECT_TEXT_LEN) : trimmed;
  const maxSummaryLength = resolveMaxSummaryLen(opts);
  const fallbackCode =
    opts && typeof opts === 'object' && _ObjectHasOwn(opts, 'fallbackCode') && isStrictDiagnosticCode(opts.fallbackCode)
      ? opts.fallbackCode
      : 'ERR_MCP_RUNTIME_ERROR';

  // If raw text is already a pure strict ERR_* code, normalize directly.
  const exactCode = extractBaseReasonCode(bounded);
  if (exactCode && _StringStartsWith(exactCode, 'ERR_')) {
    return normalizeHostDiagnostic(exactCode, { fallbackCode, maxSummaryLength });
  }

  let detectedHttp = null;
  const httpMatch = _RegExpExec(RAW_HTTP_STATUS_RE, bounded);
  if (httpMatch) {
    detectedHttp = normalizeHttpStatus(_Number(httpMatch[1]));
  }

  if (_RegExpTest(RAW_AUTH_HINT_RE, bounded) || detectedHttp === 401 || detectedHttp === 403) {
    return normalizeHostDiagnostic('ERR_MCP_AUTH_REQUIRED', {
      httpStatus: detectedHttp === 401 || detectedHttp === 403 ? detectedHttp : null,
      maxSummaryLength,
    });
  }
  if (_RegExpTest(RAW_RATE_LIMIT_RE, bounded) || detectedHttp === 429) {
    return normalizeHostDiagnostic('ERR_MCP_RATE_LIMITED', {
      httpStatus: detectedHttp === 429 ? 429 : null,
      maxSummaryLength,
    });
  }
  if (_RegExpTest(RAW_TIMEOUT_RE, bounded) || detectedHttp === 504 || detectedHttp === 408) {
    return normalizeHostDiagnostic('ERR_MCP_TIMEOUT', {
      httpStatus: detectedHttp === 504 || detectedHttp === 408 ? detectedHttp : null,
      maxSummaryLength,
    });
  }
  if (_RegExpTest(RAW_NETWORK_RE, bounded)) {
    return normalizeHostDiagnostic('ERR_MCP_CONNECTION_FAILED', {
      httpStatus: detectedHttp,
      maxSummaryLength,
    });
  }
  if (_RegExpTest(RAW_UPSTREAM_RE, bounded) || (detectedHttp !== null && detectedHttp >= 500)) {
    return normalizeHostDiagnostic('ERR_MCP_UPSTREAM_UNAVAILABLE', {
      httpStatus: detectedHttp,
      maxSummaryLength,
    });
  }
  if (_RegExpTest(RAW_PROCESS_RE, bounded)) {
    return normalizeHostDiagnostic('ERR_MCP_PROCESS_UNAVAILABLE', {
      httpStatus: detectedHttp,
      maxSummaryLength,
    });
  }
  if (_RegExpTest(RAW_VALIDATION_RE, bounded) || detectedHttp === 400 || detectedHttp === 422) {
    return normalizeHostDiagnostic('ERR_MCP_PROTOCOL_ERROR', {
      httpStatus: detectedHttp === 400 || detectedHttp === 422 ? detectedHttp : null,
      maxSummaryLength,
    });
  }

  return normalizeHostDiagnostic(fallbackCode, {
    httpStatus: detectedHttp,
    maxSummaryLength,
  });
}

/**
 * Produces a freshly constructed, deeply frozen `HostDiagnostic` copy safe to return across
 * untrusted renderer realms, or `null` when input is nullish.
 *
 * @param {unknown} diag
 * @param {{ fallbackCode?: string, maxSummaryLength?: number }} [opts]
 * @returns {HostDiagnostic | null}
 */
function deepFreezeDiagnostic(diag, opts) {
  if (diag === null || diag === undefined) return null;
  return normalizeHostDiagnostic(diag, opts);
}

/**
 * Returns a safe closed reason string (or fallback) guaranteed to contain no raw error text.
 *
 * @param {unknown} rawReason
 * @param {string} [fallbackCode='ERR_UNKNOWN']
 * @returns {string}
 */
function normalizeSafeReasonCode(rawReason, fallbackCode = DEFAULT_FALLBACK_CODE) {
  const safeFallback = isStrictDiagnosticCode(fallbackCode) ? fallbackCode : DEFAULT_FALLBACK_CODE;
  const extracted = extractBaseReasonCode(rawReason);
  return extracted || safeFallback;
}

module.exports = {
  DIAGNOSTIC_CATEGORIES,
  STRICT_DIAGNOSTIC_CODE_RE,
  DEFAULT_FALLBACK_CODE,
  DEFAULT_MAX_SUMMARY_LENGTH,
  isStrictDiagnosticCode,
  extractBaseReasonCode,
  normalizeHostDiagnostic,
  sanitizeError,
  classifyRawRuntimeError,
  deepFreezeDiagnostic,
  normalizeSafeReasonCode,
};

  },
  "../../core/text-redactor.js": function(module, exports, require) {
'use strict';

/**
 * Pure Zero-Dependency Primordial-Safe Linear-Time Text Redactor (v4.1.0 — SOLID #0).
 *
 * Shared across Desktop Main (`renderer-injector.js`), Desktop Isolated World 998
 * (`security-redactor.js`), and Remote Web (`remote-host-bridge.js`) without cross-layer
 * Main -> Renderer dependencies.
 *
 * - `redactSensitiveText(input)`: strict O(N) best-effort redactor for diagnostics and
 *   backward-compatible `ctx.security.redactText()`. Preserves `'REDACTED'`, `'[REDACTED]'`,
 *   and `'••••••••'` sentinel idempotency. Never used as a substitute for Zero-Raw-Echo on
 *   host IPC error boundaries.
 */

const _String = String;
const _StringSlice = Function.prototype.call.bind(String.prototype.slice);
const _StringCharCodeAt = Function.prototype.call.bind(String.prototype.charCodeAt);
const _StringIndexOf = Function.prototype.call.bind(String.prototype.indexOf);
const _StringToLowerCase = Function.prototype.call.bind(String.prototype.toLowerCase);
const _RegExpExec = Function.prototype.call.bind(RegExp.prototype.exec);
const _ObjectCreate = Object.create;

const REDACTED_MARKER = '[REDACTED]';
const MAX_REDACT_INPUT_CHARS = 65536;

const PEM_BEGIN_MARKER = '-----BEGIN ';
const PEM_KEY_MARKER = 'PRIVATE KEY-----';
const PEM_END_MARKER = '-----END ';
const MAX_PEM_HEADER_LABEL_OFFSET = 64;

const SENSITIVE_KEY_LIST = [
  'api_key',
  'apikey',
  'api-key',
  'access_token',
  'access-token',
  'refresh_token',
  'refresh-token',
  'id_token',
  'id-token',
  'auth_token',
  'auth-token',
  'client_secret',
  'client-secret',
  'secret_key',
  'secret-key',
  'private_key',
  'private-key',
  'authorization',
  'proxy-authorization',
  'x-api-key',
  'x-auth-token',
  'x-access-token',
  'x-csrf-token',
  'x-statusbar-token',
  'x-addon-host-token',
  'x-addon-host-lease-token',
  'cookie',
  'set-cookie',
  'password',
  'passwd',
  'pwd',
  'secret',
  'token',
  'auth',
  'key',
  'signature',
  'sig',
  'session_id',
  'session-id',
];

const SENSITIVE_KEY_MAP = _ObjectCreate(null);
for (let i = 0; i < SENSITIVE_KEY_LIST.length; i += 1) {
  SENSITIVE_KEY_MAP[SENSITIVE_KEY_LIST[i]] = true;
}

const BEARER_SCHEME_RE = /\b(Bearer|Basic|Token|ApiKey)[ \t]+(\[REDACTED\][^\s"',;}\])]{0,502}|[^\s"',;}\])]{4,512})/gi;
const HEADER_SECRET_RE =
  /\b(authorization|proxy-authorization|cookie|set-cookie|x-api-key|x-auth-token|x-access-token|x-csrf-token|x-statusbar-token|x-addon-host-token|x-addon-host-lease-token)[ \t]*:[ \t]*([^\r\n]{1,512})/gi;
const QUERY_SECRET_RE =
  /([?&]|%3[fF]|%26)(api[_-]?key|access[_-]?token|refresh[_-]?token|id[_-]?token|client[_-]?secret|session[_-]?id|token|secret|password|passwd|pwd|authorization|auth|signature|sig|key)(?:=|%3[dD])((?:(?!%26)[^&#\s"'<>]){1,512})/gi;
const KV_QUOTED_RE =
  /("(?:api[_-]?key|access[_-]?token|refresh[_-]?token|id[_-]?token|client[_-]?secret|secret[_-]?key|private[_-]?key|password|passwd|pwd|secret|token|authorization|x-api-key|x-auth-token|x-access-token)"|'(?:api[_-]?key|access[_-]?token|refresh[_-]?token|id[_-]?token|client[_-]?secret|secret[_-]?key|private[_-]?key|password|passwd|pwd|secret|token|authorization|x-api-key|x-auth-token|x-access-token)')([ \t]*[:=][ \t]*)("[^"\r\n]{1,512}"|'[^'\r\n]{1,512}')/gi;
const KV_UNQUOTED_RE =
  /\b(api[_-]?key|access[_-]?token|refresh[_-]?token|id[_-]?token|client[_-]?secret|secret[_-]?key|private[_-]?key|password|passwd|pwd|secret|token)[ \t]*=[ \t]*(\[REDACTED\][^\s&;,"'<>}\])]{0,502}|[^\s&;,"'<>}\])]{4,512})/gi;
const JWT_RE = /\beyJ[A-Za-z0-9_-]{6,512}\.[A-Za-z0-9_-]{6,512}\.[A-Za-z0-9_-]{4,512}\b/g;
const KNOWN_TOKEN_PREFIX_RE =
  /\b(?:sk-(?:ant-|proj-|or-)?[A-Za-z0-9_-]{12,160}|AIza[0-9A-Za-z_-]{20,64}|gh[pousr]_[A-Za-z0-9]{20,100}|github_pat_[A-Za-z0-9_]{20,120}|xox[baprs]-[A-Za-z0-9-]{10,128}|(?:AKIA|ASIA)[0-9A-Z]{16})\b/g;

function isSentinelValue(raw) {
  if (!raw) return false;
  if (raw === 'REDACTED' || raw === REDACTED_MARKER || raw === 'REDACTED:REDACTED' || raw === '[REDACTED]:[REDACTED]') {
    return true;
  }
  if (raw.length >= 4) {
    let allBullets = true;
    for (let i = 0; i < raw.length; i += 1) {
      if (_StringCharCodeAt(raw, i) !== 0x2022) {
        allBullets = false;
        break;
      }
    }
    if (allBullets) return true;
  }
  return false;
}

function replaceWithRegexLinear(text, re, replacer) {
  re.lastIndex = 0;
  let out = '';
  let lastIdx = 0;
  let match = _RegExpExec(re, text);
  while (match !== null) {
    const start = match.index;
    const matchedStr = match[0];
    if (start > lastIdx) {
      out += _StringSlice(text, lastIdx, start);
    }
    out += replacer(match);
    lastIdx = start + matchedStr.length;
    if (matchedStr.length === 0) {
      re.lastIndex = lastIdx + 1;
    }
    match = _RegExpExec(re, text);
  }
  if (lastIdx === 0) return text;
  if (lastIdx < text.length) {
    out += _StringSlice(text, lastIdx);
  }
  return out;
}

function redactPemBlocksLinear(text) {
  let pos = _StringIndexOf(text, PEM_BEGIN_MARKER);
  if (pos === -1) return text;
  let out = '';
  let cursor = 0;
  const maxHeaderSpan = MAX_PEM_HEADER_LABEL_OFFSET + PEM_KEY_MARKER.length;
  while (pos !== -1) {
    const windowEnd = pos + maxHeaderSpan < text.length ? pos + maxHeaderSpan : text.length;
    const headerWindow = _StringSlice(text, pos, windowEnd);
    const relHeaderEnd = _StringIndexOf(headerWindow, PEM_KEY_MARKER);
    if (relHeaderEnd === -1 || relHeaderEnd > MAX_PEM_HEADER_LABEL_OFFSET) {
      pos = _StringIndexOf(text, PEM_BEGIN_MARKER, pos + PEM_BEGIN_MARKER.length);
      continue;
    }
    const headerEnd = pos + relHeaderEnd;
    const endMarkerPos = _StringIndexOf(text, PEM_END_MARKER, headerEnd + PEM_KEY_MARKER.length);
    const endClose = endMarkerPos !== -1 ? _StringIndexOf(text, '-----', endMarkerPos + PEM_END_MARKER.length) : -1;
    if (pos > cursor) {
      out += _StringSlice(text, cursor, pos);
    }
    out += REDACTED_MARKER;
    if (endClose !== -1) {
      cursor = endClose + 5;
      pos = _StringIndexOf(text, PEM_BEGIN_MARKER, cursor);
    } else {
      cursor = text.length;
      break;
    }
  }
  if (cursor === 0) return text;
  if (cursor < text.length) {
    out += _StringSlice(text, cursor);
  }
  return out;
}

function isUrlDelimiter(chCode) {
  return (
    chCode <= 0x20 ||
    chCode === 0x22 ||
    chCode === 0x27 ||
    chCode === 0x3c ||
    chCode === 0x3e ||
    chCode === 0x29 ||
    chCode === 0x5d ||
    chCode === 0x7d
  );
}

function redactUrlUserinfoLinear(text) {
  let schemeIdx = _StringIndexOf(text, '://');
  if (schemeIdx === -1) return text;
  let out = '';
  let cursor = 0;
  while (schemeIdx !== -1) {
    const authStart = schemeIdx + 3;
    let authEnd = authStart;
    let atIdx = -1;
    while (authEnd < text.length) {
      const c = _StringCharCodeAt(text, authEnd);
      if (isUrlDelimiter(c) || c === 0x2f || c === 0x3f || c === 0x23 || c === 0x5c) {
        break;
      }
      if (c === 0x40) {
        atIdx = authEnd;
      }
      authEnd += 1;
    }
    if (atIdx > authStart) {
      const userinfo = _StringSlice(text, authStart, atIdx);
      if (!isSentinelValue(userinfo)) {
        out += _StringSlice(text, cursor, authStart);
        const hasColon = _StringIndexOf(userinfo, ':') !== -1;
        out += hasColon ? `${REDACTED_MARKER}:${REDACTED_MARKER}` : REDACTED_MARKER;
        cursor = atIdx;
      }
    }
    schemeIdx = _StringIndexOf(text, '://', authEnd);
  }
  if (cursor === 0) return text;
  out += _StringSlice(text, cursor);
  return out;
}

/**
 * Best-effort strict O(N) linear-time redactor for diagnostic text (`ctx.security.redactText`).
 * Preserves `'REDACTED'`, `'[REDACTED]'`, and bullet mask sentinel idempotency.
 *
 * @param {unknown} input
 * @returns {string}
 */
function redactSensitiveText(input) {
  if (input === null || input === undefined) return '';
  let text = _String(input);
  if (!text) return '';
  if (text.length > MAX_REDACT_INPUT_CHARS) {
    text = _StringSlice(text, 0, MAX_REDACT_INPUT_CHARS);
  }

  text = redactPemBlocksLinear(text);
  text = redactUrlUserinfoLinear(text);

  text = replaceWithRegexLinear(text, HEADER_SECRET_RE, (m) => {
    const val = m[2];
    if (isSentinelValue(val)) return m[0];
    const lowerVal = _StringToLowerCase(val);
    if (_StringIndexOf(lowerVal, 'bearer ') === 0) {
      const rest = _StringSlice(val, 7);
      return isSentinelValue(rest) ? m[0] : `${m[1]}: Bearer ${REDACTED_MARKER}`;
    }
    if (_StringIndexOf(lowerVal, 'basic ') === 0) {
      const rest = _StringSlice(val, 6);
      return isSentinelValue(rest) ? m[0] : `${m[1]}: Basic ${REDACTED_MARKER}`;
    }
    return `${m[1]}: ${REDACTED_MARKER}`;
  });

  text = replaceWithRegexLinear(text, BEARER_SCHEME_RE, (m) => {
    return isSentinelValue(m[2]) ? m[0] : `${m[1]} ${REDACTED_MARKER}`;
  });

  text = replaceWithRegexLinear(text, QUERY_SECRET_RE, (m) => {
    return isSentinelValue(m[3]) ? m[0] : `${m[1]}${m[2]}=${REDACTED_MARKER}`;
  });

  text = replaceWithRegexLinear(text, KV_QUOTED_RE, (m) => {
    const quotedVal = m[3];
    const quoteChar = _StringSlice(quotedVal, 0, 1);
    const inner = _StringSlice(quotedVal, 1, quotedVal.length - 1);
    if (isSentinelValue(inner)) return m[0];
    return `${m[1]}${m[2]}${quoteChar}${REDACTED_MARKER}${quoteChar}`;
  });

  text = replaceWithRegexLinear(text, KV_UNQUOTED_RE, (m) => {
    return isSentinelValue(m[2]) ? m[0] : `${m[1]}=${REDACTED_MARKER}`;
  });

  text = replaceWithRegexLinear(text, JWT_RE, () => REDACTED_MARKER);
  text = replaceWithRegexLinear(text, KNOWN_TOKEN_PREFIX_RE, () => REDACTED_MARKER);

  return text;
}

module.exports = {
  REDACTED_MARKER,
  SENSITIVE_KEY_MAP,
  redactSensitiveText,
};

  },
  "./promise-safe.js": function(module, exports, require) {
'use strict';

/**
 * Shared-world (World 998) Promise & Thenable Primordial Guard (D-0013 / R1-F2 / R2-F3 / R3-F1).
 *
 * Captures native Promise & Object/Reflect primordials at module load BEFORE any plugin
 * executes, so host async runners, service-bus calls, event/settings callbacks, and bridge
 * wrappers remain immune to global Promise.prototype.then/catch/finally/constructor,
 * Promise.prototype[Symbol.toStringTag], Promise.resolve/reject, Promise[Symbol.species],
 * and Object.prototype.then pollution.
 */

const _Error = Error;
const _Promise = Promise;
const _PromisePrototype = Promise.prototype;
const _PromiseProtoThen = Promise.prototype.then;
const _PromiseThen = Function.prototype.call.bind(_PromiseProtoThen);
const _ReflectApply = Reflect.apply;
const _ObjectPrototype = Object.prototype;
const _ObjectCreate = Object.create;
const _ObjectDefineProperty = Object.defineProperty;
const _ObjectGetPrototypeOf = Object.getPrototypeOf;
const _ObjectGetOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;
const _ObjectIsExtensible = Object.isExtensible;
const _ObjectHasOwn = Function.prototype.call.bind(Object.prototype.hasOwnProperty);
const _ObjectProtoIsPrototypeOf = Function.prototype.call.bind(Object.prototype.isPrototypeOf);
const _SymbolSpecies = typeof Symbol === 'function' ? Symbol.species : null;
const _OrigPromiseSpeciesGetter =
  _SymbolSpecies ? (_ObjectGetOwnPropertyDescriptor(_Promise, _SymbolSpecies) || {}).get : null;

const MAX_RESOLVE_DEPTH = 64;

function makeDataDesc(value, writable, enumerable, configurable) {
  const desc = _ObjectCreate(null);
  desc.value = value;
  desc.writable = writable;
  desc.enumerable = enumerable;
  desc.configurable = configurable;
  return desc;
}

// F1-b: Unforgeable [[PromiseState]] brand probe via ECMA-262 27.2.5.4 Step 2 (IsPromise) ->
// Step 3 (SpeciesConstructor) -> Step 4 (NewPromiseCapability) BEFORE Step 5 (PerformPromiseThen).
// Throws _PROMISE_BRAND_SENTINEL before any reaction is attached, immune to Symbol.toStringTag spoofing.
const _PROMISE_BRAND_SENTINEL = new _Error('PROMISE_BRAND_PROBE');
const _PROMISE_BRAND_PROBE_CTOR = _ObjectCreate(null);
if (_SymbolSpecies) {
  _ObjectDefineProperty(
    _PROMISE_BRAND_PROBE_CTOR,
    _SymbolSpecies,
    makeDataDesc(
      function PromiseBrandProbe() {
        throw _PROMISE_BRAND_SENTINEL;
      },
      false,
      false,
      false
    )
  );
}

function isPromiseSpeciesUnpoisoned() {
  if (!_SymbolSpecies) return true;
  const speciesDesc = _ObjectGetOwnPropertyDescriptor(_Promise, _SymbolSpecies);
  return Boolean(speciesDesc?.get === _OrigPromiseSpeciesGetter && !speciesDesc.set);
}

function isNonExtensiblePromiseSpeciesSafe(p) {
  if (_ObjectHasOwn(p, 'constructor')) {
    const ownDesc = _ObjectGetOwnPropertyDescriptor(p, 'constructor');
    if (!ownDesc || ownDesc.get || ownDesc.set) return false;
    if (ownDesc.value === undefined) return true;
    return ownDesc.value === _Promise && isPromiseSpeciesUnpoisoned();
  }
  const proto = _ObjectGetPrototypeOf(p);
  if (proto === null) {
    return true;
  }
  if (proto !== _PromisePrototype) {
    return false;
  }
  const protoDesc = _ObjectGetOwnPropertyDescriptor(_PromisePrototype, 'constructor');
  return Boolean(protoDesc && !protoDesc.get && !protoDesc.set && protoDesc.value === _Promise && isPromiseSpeciesUnpoisoned());
}

function tryPatchOwnConstructor(target, ctorValue) {
  if (!_ObjectIsExtensible(target)) {
    return null;
  }
  try {
    const hadOwn = _ObjectHasOwn(target, 'constructor');
    const prevDesc = hadOwn ? _ObjectGetOwnPropertyDescriptor(target, 'constructor') : null;
    _ObjectDefineProperty(target, 'constructor', makeDataDesc(ctorValue, true, false, true));
    return { hadOwn, prevDesc };
  } catch {
    return null;
  }
}

function restoreOwnConstructor(target, saved) {
  if (!saved) return;
  try {
    if (saved.hadOwn && saved.prevDesc) {
      _ObjectDefineProperty(target, 'constructor', saved.prevDesc);
    } else {
      delete target.constructor;
    }
  } catch {
    // Best-effort restoration; target may have been frozen mid-flight by a hostile trap.
  }
}

function pinSafePromiseConstructor(p, errorCode = 'ERR_SERVICE_PROMISE_UNSAFE') {
  if (_ObjectIsExtensible(p)) {
    try {
      _ObjectDefineProperty(p, 'constructor', makeDataDesc(undefined, true, false, true));
      return;
    } catch {
      // Non-configurable own constructor on an extensible Promise — fall through to species safety check.
    }
  }
  // R4-BLK-01: Non-extensible or non-configurable Promise — fail closed unless species is provably unpoisoned.
  if (isNonExtensiblePromiseSpeciesSafe(p)) {
    return;
  }
  throw new _Error(errorCode);
}

function shadowThenableOnResolvedValue(val) {
  // R5-BLK-01 / R6-BLK-01 / F1-d: Shadow non-enumerable own `then: undefined` on extensible objects/arrays/Dates
  // so ECMA-262 Promise Resolve Functions & caller `await` never walk `Object.prototype.then`,
  // without throwing TypeError on frozen/sealed/non-extensible values.
  if (val !== null && typeof val === 'object' && !_ObjectHasOwn(val, 'then') && _ObjectIsExtensible(val)) {
    _ObjectDefineProperty(val, 'then', makeDataDesc(undefined, true, false, true));
  }
  return val;
}

function hasCustomProtoThen(val) {
  let cur = val;
  let hops = 0;
  while (cur !== null && cur !== _ObjectPrototype && hops < MAX_RESOLVE_DEPTH) {
    if (_ObjectHasOwn(cur, 'then')) return true;
    cur = _ObjectGetPrototypeOf(cur);
    hops += 1;
  }
  return false;
}

function readThenableFn(val) {
  // F1-d: When Object.prototype.then is polluted, ignore inheritance solely from Object.prototype
  // so normal host/plugin objects are never misclassified as hanging/throwing thenables.
  if (_ObjectHasOwn(_ObjectPrototype, 'then') && !hasCustomProtoThen(val)) {
    return null;
  }
  const thenFn = val.then;
  return typeof thenFn === 'function' ? thenFn : null;
}

function invokePromiseBrandProbe(target) {
  // Throws synchronously: TypeError on non-Promise, or _PROMISE_BRAND_SENTINEL before PerformPromiseThen on native Promise.
  void _ReflectApply(_PromiseProtoThen, target, [undefined, undefined]);
}

function isNativePromise(val) {
  if (val === null || typeof val !== 'object') return false;
  const saved = _SymbolSpecies ? tryPatchOwnConstructor(val, _PROMISE_BRAND_PROBE_CTOR) : null;
  if (saved) {
    try {
      invokePromiseBrandProbe(val);
      return false;
    } catch (probeErr) {
      return probeErr === _PROMISE_BRAND_SENTINEL;
    } finally {
      restoreOwnConstructor(val, saved);
    }
  }
  // Fallback for non-extensible objects or non-configurable own constructor: never trust Symbol.toStringTag.
  try {
    return _ObjectProtoIsPrototypeOf(_PromisePrototype, val);
  } catch {
    return false;
  }
}

function attachNativeRaw(nativePromise, onFulfilled, onRejected) {
  const saved = tryPatchOwnConstructor(nativePromise, undefined);
  if (!saved && !isNonExtensiblePromiseSpeciesSafe(nativePromise)) {
    onRejected(new _Error('ERR_PROMISE_UNSAFE'));
    return;
  }
  try {
    _ReflectApply(_PromiseProtoThen, nativePromise, [onFulfilled, onRejected]);
  } catch (attachErr) {
    onRejected(attachErr);
  } finally {
    restoreOwnConstructor(nativePromise, saved);
  }
}

function invokeThenableOnce(val, thenFn, onFulfill, onReject) {
  let settled = false;
  try {
    _ReflectApply(thenFn, val, [
      (v) => {
        if (settled) return;
        settled = true;
        onFulfill(v);
      },
      (err) => {
        if (settled) return;
        settled = true;
        onReject(err);
      },
    ]);
  } catch (thenErr) {
    if (!settled) {
      settled = true;
      onReject(thenErr);
    }
  }
}

// F1-a & F1-c: Unified recursive unwrapper for native Promises and custom thenables.
// Never passes an unhardened native Promise or Object.prototype.then-inherited object to resolve(),
// and recursively observes rejecting native Promises resolved inside custom thenables.
function unwrapThenableChain(val, onValue, onError, depth = 0) {
  if (depth > MAX_RESOLVE_DEPTH) {
    onError(new _Error('ERR_PROMISE_RESOLUTION_DEPTH'));
    return;
  }
  if (val === null || (typeof val !== 'object' && typeof val !== 'function')) {
    onValue(val);
    return;
  }
  if (isNativePromise(val)) {
    attachNativeRaw(
      val,
      (innerVal) => unwrapThenableChain(innerVal, onValue, onError, depth + 1),
      onError
    );
    return;
  }
  let thenFn = null;
  try {
    thenFn = readThenableFn(val);
  } catch (getterErr) {
    onError(getterErr);
    return;
  }
  if (typeof thenFn === 'function') {
    invokeThenableOnce(
      val,
      thenFn,
      (v) => unwrapThenableChain(v, onValue, onError, depth + 1),
      onError
    );
    return;
  }
  onValue(val);
}

function resolveSafely(resolve, reject, val, depth = 0) {
  unwrapThenableChain(
    val,
    (v) => resolve(shadowThenableOnResolvedValue(v)),
    reject,
    depth
  );
}

function settleWithHandler(resolve, reject, handler, value, isRejection) {
  if (typeof handler === 'function') {
    try {
      resolveSafely(resolve, reject, handler(value), 0);
    } catch (cbErr) {
      reject(cbErr);
    }
    return;
  }
  if (isRejection) {
    reject(value);
  } else {
    resolveSafely(resolve, reject, value, 0);
  }
}

function observeThenableChain(val, onFulfilled, onRejected, resolve, reject, depth) {
  unwrapThenableChain(
    val,
    (v) => settleWithHandler(resolve, reject, onFulfilled, v, false),
    (err) => settleWithHandler(resolve, reject, onRejected, err, true),
    depth
  );
}

function attachNativePromiseHandlers(nativePromise, onFulfilled, onRejected) {
  return hardenReturnedPromise(
    new _Promise((resolve, reject) => {
      attachNativeRaw(
        nativePromise,
        (v) => observeThenableChain(v, onFulfilled, onRejected, resolve, reject, 1),
        (err) => settleWithHandler(resolve, reject, onRejected, err, true)
      );
    })
  );
}

function runFinallyCallback(onFinally, onComplete, reject) {
  try {
    const finRet = onFinally();
    const obs = observeAsyncValue(
      finRet,
      () => {
        onComplete();
        return undefined;
      },
      (finErr) => {
        reject(finErr);
        return undefined;
      }
    );
    if (!obs.isAsync) {
      onComplete();
    }
  } catch (err) {
    reject(err);
  }
}

function createHardenedFinally(p, onFinally) {
  if (typeof onFinally !== 'function') {
    return attachNativePromiseHandlers(p, onFinally, onFinally);
  }
  const settled = new _Promise((resolve, reject) => {
    attachNativeRaw(
      p,
      (val) => runFinallyCallback(onFinally, () => resolveSafely(resolve, reject, val, 0), reject),
      (reason) => runFinallyCallback(onFinally, () => reject(reason), reject)
    );
  });
  return hardenReturnedPromise(settled);
}

function hardenReturnedPromise(p) {
  pinSafePromiseConstructor(p);
  _ObjectDefineProperty(
    p,
    'then',
    makeDataDesc(
      function safeThen(onFulfilled, onRejected) {
        return attachNativePromiseHandlers(p, onFulfilled, onRejected);
      },
      true,
      false,
      true
    )
  );

  // R5-BLK-02: Pin own non-enumerable `catch` and `finally` so poisoned Promise.prototype.catch/finally cannot hijack chains.
  _ObjectDefineProperty(
    p,
    'catch',
    makeDataDesc(
      function safeCatch(onRejected) {
        return attachNativePromiseHandlers(p, undefined, onRejected);
      },
      true,
      false,
      true
    )
  );

  _ObjectDefineProperty(
    p,
    'finally',
    makeDataDesc(
      function safeFinally(onFinally) {
        return createHardenedFinally(p, onFinally);
      },
      true,
      false,
      true
    )
  );

  return p;
}

function makeResolvedPromise(val) {
  return hardenReturnedPromise(
    new _Promise((resolve, reject) => {
      resolveSafely(resolve, reject, val, 0);
    })
  );
}

function makeRejectedPromise(err) {
  return hardenReturnedPromise(
    new _Promise((_resolve, reject) => {
      reject(err);
    })
  );
}

function observeAsyncValue(val, onFulfilled, onRejected) {
  if (isNativePromise(val)) {
    return { isAsync: true, promise: attachNativePromiseHandlers(val, onFulfilled, onRejected) };
  }
  if (val !== null && (typeof val === 'object' || typeof val === 'function')) {
    let thenFn = null;
    try {
      thenFn = readThenableFn(val);
    } catch (getterErr) {
      if (typeof onRejected === 'function') {
        try {
          return { isAsync: true, promise: makeResolvedPromise(onRejected(getterErr)) };
        } catch (cbErr) {
          return { isAsync: true, promise: makeRejectedPromise(cbErr) };
        }
      }
      return { isAsync: true, promise: makeRejectedPromise(getterErr) };
    }
    if (typeof thenFn === 'function') {
      const wrappedThenable = hardenReturnedPromise(
        new _Promise((resolve, reject) => {
          invokeThenableOnce(
            val,
            thenFn,
            (v) => observeThenableChain(v, onFulfilled, onRejected, resolve, reject, 1),
            (err) => settleWithHandler(resolve, reject, onRejected, err, true)
          );
        })
      );
      return { isAsync: true, promise: wrappedThenable };
    }
  }
  return { isAsync: false, value: val };
}

function safeResolveAndThen(val, onFulfilled, onRejected) {
  const obs = observeAsyncValue(val, onFulfilled, onRejected);
  if (obs.isAsync) {
    return obs.promise;
  }
  if (typeof onFulfilled === 'function') {
    try {
      return makeResolvedPromise(onFulfilled(obs.value));
    } catch (err) {
      if (typeof onRejected === 'function') {
        try {
          return makeResolvedPromise(onRejected(err));
        } catch (cbErr) {
          return makeRejectedPromise(cbErr);
        }
      }
      return makeRejectedPromise(err);
    }
  }
  return makeResolvedPromise(obs.value);
}

function invokePromiseSafe(invokeFn, onResolved, onFailed) {
  let callVal;
  try {
    callVal = invokeFn();
  } catch (err) {
    return typeof onFailed === 'function' ? makeResolvedPromise(onFailed(err)) : makeRejectedPromise(err);
  }
  return safeResolveAndThen(callVal, onResolved, onFailed);
}

module.exports = {
  _Promise,
  _PromisePrototype,
  _PromiseThen,
  pinSafePromiseConstructor,
  shadowThenableOnResolvedValue,
  hardenReturnedPromise,
  isNativePromise,
  makeResolvedPromise,
  makeRejectedPromise,
  attachNativePromiseHandlers,
  observeAsyncValue,
  safeResolveAndThen,
  invokePromiseSafe,
};

  },
  "./ignore-guard.js": function(module, exports, require) {
'use strict';

/**
 * Shadow-DOM-aware Ignore & No-Translate Guard (FV4 / D-R4-8 / TC-025).
 *
 * - Safely uses `evt.composedPath()` when available (handles real ShadowRoot events
 *   as well as mock unit-test events that omit `composedPath`).
 * - Walks across ShadowRoot host boundaries (`node.parentNode || node.host`).
 */

function isNodeIgnored(node, extraNoTranslateAttributes = [], ignoreElements = []) {
  const ignoreSet = new Set(Array.isArray(ignoreElements) ? ignoreElements : []);
  const extraAttrs = Array.isArray(extraNoTranslateAttributes) ? extraNoTranslateAttributes : [];
  let cur = node;
  let guard = 0;
  while (cur && guard < 128) {
    guard++;
    if (ignoreSet.has(cur)) return true;
    if (typeof cur.getAttribute === 'function') {
      if (
        cur.getAttribute('translate') === 'no' ||
        cur.getAttribute('data-addon-host-no-translate') === 'true' ||
        cur.getAttribute('data-addon-host-slot') !== null
      ) {
        return true;
      }
      for (let i = 0; i < extraAttrs.length; i++) {
        const attrVal = cur.getAttribute(extraAttrs[i]);
        if (attrVal !== null && attrVal !== 'false') return true;
      }
    }
    if (cur.parentNode) {
      cur = cur.parentNode;
    } else if (cur.host) {
      cur = cur.host;
    } else {
      break;
    }
  }
  return false;
}

function isElementInsideIgnored(nodeOrEvent, { extraNoTranslateAttributes = [], ignoreElements = [] } = {}) {
  if (!nodeOrEvent) return false;
  const ignoreSet = new Set(Array.isArray(ignoreElements) ? ignoreElements : []);

  // R-5: Distinguish DOM nodes (e.g. <a>, <form>, <area>, <base> which have a `.target` property) from Events
  const isDomNode = typeof nodeOrEvent.nodeType === 'number';
  if (!isDomNode && typeof nodeOrEvent === 'object' && ('target' in nodeOrEvent || typeof nodeOrEvent.composedPath === 'function')) {
    const pathNodes =
      typeof nodeOrEvent.composedPath === 'function'
        ? nodeOrEvent.composedPath()
        : nodeOrEvent.target
          ? [nodeOrEvent.target]
          : [];
    for (let i = 0; i < pathNodes.length; i++) {
      const n = pathNodes[i];
      if (!n) continue;
      if (ignoreSet.has(n)) return true;
      if (isNodeIgnored(n, extraNoTranslateAttributes, ignoreElements)) return true;
    }
    return false;
  }

  return isNodeIgnored(nodeOrEvent, extraNoTranslateAttributes, ignoreElements);
}

const SIMPLE_ATTR_SELECTOR_RE = /^([a-zA-Z0-9_-]+)?\[([^=\]$]+)(?:(\$=|=)"([^"]*)")?\]$/;

function matchesDomSelector(el, sel, getAttr = null) {
  if (!el || el.nodeType !== 1 || typeof sel !== 'string') return false;
  const trimmed = sel.trim();
  if (!trimmed) return false;
  if (typeof el.matches === 'function') {
    try {
      return Boolean(el.matches(trimmed));
    } catch (_e) {}
  }
  const attrMatch = SIMPLE_ATTR_SELECTOR_RE.exec(trimmed);
  if (attrMatch) {
    if (attrMatch[1] && String(el.tagName || '').toLowerCase() !== attrMatch[1].toLowerCase()) {
      return false;
    }
    const val =
      typeof getAttr === 'function'
        ? getAttr(el, attrMatch[2])
        : typeof el.getAttribute === 'function'
          ? el.getAttribute(attrMatch[2])
          : null;
    if (val === null || val === undefined) return false;
    if (attrMatch[3] === '$=') return String(val).endsWith(attrMatch[4]);
    return attrMatch[3] === undefined || val === attrMatch[4];
  }
  return String(el.tagName || '').toLowerCase() === trimmed.toLowerCase();
}

function isInsideSelectorList(node, selectors, { getAttr = null, maxHops = 128 } = {}) {
  if (!node || !Array.isArray(selectors) || selectors.length === 0) return false;
  let cur = node.nodeType === 1 ? node : node.parentElement || node.parentNode;
  let hops = 0;
  while (cur && cur.nodeType === 1 && hops < maxHops) {
    hops += 1;
    for (let i = 0; i < selectors.length; i += 1) {
      if (matchesDomSelector(cur, selectors[i], getAttr)) return true;
    }
    cur = cur.parentElement || cur.parentNode;
  }
  return false;
}

module.exports = {
  isNodeIgnored,
  isElementInsideIgnored,
  matchesDomSelector,
  isInsideSelectorList,
};

  },
  "./style-manager.js": function(module, exports, require) {
'use strict';

/**
 * ShadowRoot-aware & Owner-Scoped CSS Style Manager (FV4 / D-R4-8 / TC-021 / TC-024).
 *
 * - Rejects dangerous CSS constructs (`@import`, `expression(`, `javascript:`,
 *   `behavior:`, `-moz-binding`, `</style`, `url(javascript:...)`, unicode escapes hiding them).
 * - Preserves `{ scope: 'owner' | 'global', slotId }` API contract.
 * - Restricts `scope: 'global'` strictly to trusted plugins.
 * - Routes styles into ShadowRoot (`<style>` inside ShadowRoot, compatible with strict CSP
 *   and mock DOMs) AND syncs owner styles automatically when Shadow slots mount later.
 */

const DANGEROUS_CSS_PATTERNS = [
  /@import\b/i,
  /expression\s*\(/i,
  /javascript\s*:/i,
  /vbscript\s*:/i,
  /-moz-binding\s*:/i,
  /behavior\s*:/i,
  /<\s*\/\s*style/i,
  /@charset\b/i,
];

const ALLOWED_OWNER_AT_RULES = new Set([
  '@media',
  '@supports',
  '@keyframes',
  '@-webkit-keyframes',
  '@layer',
]);

function preprocessCssInput(css) {
  // F4 (W3C CSS Syntax L3 §3.3): normalize CRLF -> LF, stray CR/FF -> LF, NUL -> U+FFFD
  const s = String(css || '');
  if (!s.includes('\r') && !s.includes('\f') && !s.includes('\0')) return s;
  return s
    .replace(/\r\n/g, '\n')
    .replace(/[\r\f]/g, '\n')
    .replaceAll('\0', '\uFFFD');
}

function stripCssComments(css, replacement = ' ') {
  // F8: Default to `' '` (token separator) so `//**/*` NEVER coalesces into a live `/*` comment.
  // Callers checking keyword smuggling (`@im/**/port`) explicitly pass `''`.
  const s = preprocessCssInput(css);
  if (!s.includes('/*')) return s;
  let out = '';
  let quote = null;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    const next = s[i + 1];
    if (quote) {
      out += ch;
      if (ch === '\\' && i + 1 < s.length) {
        out += s[++i];
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    // F6: Respect unquoted CSS backslash escapes so `\"` never desynchronizes quote state
    if (ch === '\\' && i + 1 < s.length) {
      out += ch + s[++i];
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      out += ch;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < s.length && !(s[i] === '*' && s[i + 1] === '/')) i++;
      i += 1;
      out += replacement;
      continue;
    }
    out += ch;
  }
  return out;
}

function decodeCssEscapesRaw(s) {
  const normalized = preprocessCssInput(s);
  if (!normalized.includes('\\')) return normalized;
  return normalized
    .replace(/\\\n/g, '')
    .replace(/\\([0-9a-fA-F]{1,6})[ \t\n]?/g, (_m, hex) => {
      const cp = Number.parseInt(hex, 16);
      if (!Number.isFinite(cp) || cp <= 0 || cp > 0x10ffff) return '';
      try {
        return String.fromCodePoint(cp);
      } catch (_e) {
        return '';
      }
    })
    .replace(/\\([^\n0-9a-fA-F])/g, '$1');
}

function decodeIdentEscapesForUrlCheck(css) {
  // F9: Decode ONLY ASCII ident escapes ([a-zA-Z0-9_-]) outside strings so hex quotes (\22/\27) NEVER synthesize string delimiters
  const s = preprocessCssInput(css);
  if (!s.includes('\\')) return s;
  let out = '';
  let quote = null;
  let inComment = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    const next = s[i + 1];
    if (inComment) {
      out += ch;
      if (ch === '*' && next === '/') {
        out += '/';
        inComment = false;
        i++;
      }
      continue;
    }
    if (quote) {
      out += ch;
      if (ch === '\\' && i + 1 < s.length) {
        out += s[++i];
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '/' && next === '*') {
      out += '/*';
      inComment = true;
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      out += ch;
      continue;
    }
    if (ch === '\\') {
      const hexMatch = s.slice(i + 1, i + 8).match(/^([0-9a-fA-F]{1,6})[ \t\n]?/);
      if (hexMatch) {
        const cp = Number.parseInt(hexMatch[1], 16);
        const decodedCh = Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
        if (/^[a-zA-Z0-9_-]$/.test(decodedCh)) {
          out += decodedCh;
          i += hexMatch[0].length;
          continue;
        }
        out += ' ';
        i += hexMatch[0].length;
        continue;
      }
      if (i + 1 < s.length) {
        out += /^[a-zA-Z0-9_-]$/.test(next) ? next : ' ';
        i++;
        continue;
      }
    }
    out += ch;
  }
  return out;
}

function scanCssUnquotedStream(s, onUnquoted, onUnclosedStringError = null) {
  let quote = null;
  let inComment = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    const next = s[i + 1];
    if (inComment) {
      if (ch === '*' && next === '/') {
        inComment = false;
        i++;
      }
      continue;
    }
    if (quote) {
      if (ch === '\\') {
        if (onUnclosedStringError && i + 1 >= s.length) return onUnclosedStringError();
        i++;
        continue;
      }
      if (onUnclosedStringError && ch === '\n') {
        return onUnclosedStringError();
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '/' && next === '*') {
      inComment = true;
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    const step = onUnquoted(s, i, ch, next);
    if (step === false) return { aborted: true, quote, inComment };
    if (typeof step === 'number' && step > 0) {
      i += step;
    }
  }
  return { aborted: false, quote, inComment };
}

function validateCssSyntaxBalanced(cssText) {
  const s = preprocessCssInput(cssText);
  // F11: Enforce full W3C CSS Syntax L3 LIFO block stack (`{}`, `()`, `[]`) and reject unquoted CDO/CDC (`<!--`/`-->`)
  const stack = [];
  const res = scanCssUnquotedStream(
    s,
    (str, i, ch, next) => {
      // F6: Respect unquoted backslash escapes (reject trailing EOF `\` or unquoted `\<newline>`)
      if (ch === '\\') {
        if (i + 1 >= str.length || next === '\n') return false;
        return 1;
      }
      if ((ch === '<' && str.slice(i, i + 4) === '<!--') || (ch === '-' && str.slice(i, i + 3) === '-->')) {
        return false;
      }
      if (ch === '{') stack.push('}');
      else if (ch === '(') stack.push(')');
      else if (ch === '[') stack.push(']');
      else if (ch === '}' || ch === ')' || ch === ']') {
        if (stack.length === 0 || stack[stack.length - 1] !== ch) return false;
        stack.pop();
      }
      return 0;
    },
    () => ({ aborted: true, quote: null, inComment: false })
  );
  return !res.aborted && !res.quote && !res.inComment && stack.length === 0;
}

const DANGEROUS_UNQUOTED_ESCAPED_CHARS = new Set([
  '"',
  "'",
  '{',
  '}',
  '(',
  ')',
  '[',
  ']',
  '/',
  '*',
  '\\',
  ';',
  ':',
  '@',
  ',',
  '+',
  '~',
  '>',
  '<',
]);

function hasDangerousUnquotedEscape(cssText) {
  // F6 + F9: Reject both literal (`\"`) and hex (`\22`, `\27`, `\2f`, `\7b`, etc.) unquoted escapes
  // that decode to syntax/delimiter/control characters.
  const s = preprocessCssInput(cssText);
  if (!s.includes('\\')) return false;
  const res = scanCssUnquotedStream(s, (str, i, ch, next) => {
    if (ch !== '\\') return 0;
    const hexMatch = str.slice(i + 1, i + 8).match(/^([0-9a-fA-F]{1,6})[ \t\n]?/);
    if (hexMatch) {
      const cp = Number.parseInt(hexMatch[1], 16);
      if (!Number.isFinite(cp) || cp <= 0x20 || cp === 0x7f || cp > 0x10ffff) return false;
      const decodedCh = String.fromCodePoint(cp);
      if (DANGEROUS_UNQUOTED_ESCAPED_CHARS.has(decodedCh)) return false;
      return hexMatch[0].length;
    }
    if (i + 1 >= str.length || next === '\n' || DANGEROUS_UNQUOTED_ESCAPED_CHARS.has(next)) {
      return false;
    }
    return 1;
  });
  return res.aborted;
}

function hasInvalidUnquotedUrlToken(str) {
  const s = preprocessCssInput(str);
  if (!/url\(/i.test(s)) return false;
  let quote = null;
  let inComment = false;
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    const next = s[i + 1];
    if (inComment) {
      if (ch === '*' && next === '/') {
        inComment = false;
        i += 2;
      } else {
        i += 1;
      }
      continue;
    }
    if (quote) {
      if (ch === '\\') {
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i += 1;
      continue;
    }
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === '/' && next === '*') {
      inComment = true;
      i += 2;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      i += 1;
      continue;
    }
    if (
      (ch === 'u' || ch === 'U') &&
      s.slice(i, i + 4).toLowerCase() === 'url(' &&
      (i === 0 || !/[a-z0-9_-]/i.test(s[i - 1]))
    ) {
      let k = i + 4;
      while (k < s.length && /\s/.test(s[k])) k++;
      if (k >= s.length) return true;
      if (s[k] === '"' || s[k] === "'") {
        i += 4;
        continue;
      }
      // F4: W3C CSS Syntax L3 §4.3.6 unquoted <url-token> — reject any <bad-url-token> / quote / brace desync chars
      let closed = false;
      for (; k < s.length; k++) {
        const c = s[k];
        if (c === ')') {
          closed = true;
          break;
        }
        if (/\s/.test(c)) {
          while (k < s.length && /\s/.test(s[k])) k++;
          if (k < s.length && s[k] === ')') {
            closed = true;
            break;
          }
          return true; // whitespace-split remnant inside unquoted url(...)
        }
        const code = c.charCodeAt(0);
        // F10: Also reject `/*` inside unquoted url(...) so comment stripping cannot desync from CSS Syntax L3 §4.3.6
        if (
          (c === '/' && s[k + 1] === '*') ||
          c === '"' ||
          c === "'" ||
          c === '(' ||
          c === '\\' ||
          c === '{' ||
          c === '}' ||
          code <= 0x1f ||
          code === 0x7f
        ) {
          return true;
        }
      }
      if (!closed) return true;
      i = k + 1;
      continue;
    }
    i += 1;
  }
  return false;
}

function splitTopLevelSelectorList(selList) {
  // F7 + F11: Split on top-level commas ONLY (parenDepth === 0 && bracketDepth === 0 && braceDepth === 0, quote & backslash safe)
  const out = [];
  let start = 0;
  let quote = null;
  let parenDepth = 0;
  let bracketDepth = 0;
  let braceDepth = 0;
  for (let i = 0; i < selList.length; i++) {
    const ch = selList[i];
    if (quote) {
      if (ch === '\\') {
        i++;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '\\') {
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '(') parenDepth++;
    else if (ch === ')' && parenDepth > 0) parenDepth--;
    else if (ch === '[') bracketDepth++;
    else if (ch === ']' && bracketDepth > 0) bracketDepth--;
    else if (ch === '{') braceDepth++;
    else if (ch === '}' && braceDepth > 0) braceDepth--;
    else if (ch === ',' && parenDepth === 0 && bracketDepth === 0 && braceDepth === 0) {
      out.push(selList.slice(start, i));
      start = i + 1;
    }
  }
  out.push(selList.slice(start));
  return out;
}

function getFirstTopLevelCombinator(selector) {
  // F7 + F11: Return the first top-level combinator ('+', '~', '>', ' ') outside quotes/parens/brackets/braces
  const s = selector.trim();
  let quote = null;
  let parenDepth = 0;
  let bracketDepth = 0;
  let braceDepth = 0;
  let sawSpace = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quote) {
      if (ch === '\\') {
        i++;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '\\') {
      if (sawSpace && parenDepth === 0 && bracketDepth === 0 && braceDepth === 0) return ' ';
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      if (sawSpace && parenDepth === 0 && bracketDepth === 0 && braceDepth === 0) return ' ';
      quote = ch;
      continue;
    }
    if (ch === '(') {
      if (sawSpace && parenDepth === 0 && bracketDepth === 0 && braceDepth === 0) return ' ';
      parenDepth++;
      continue;
    }
    if (ch === ')' && parenDepth > 0) {
      parenDepth--;
      continue;
    }
    if (ch === '[') {
      if (sawSpace && parenDepth === 0 && bracketDepth === 0 && braceDepth === 0) return ' ';
      bracketDepth++;
      continue;
    }
    if (ch === ']' && bracketDepth > 0) {
      bracketDepth--;
      continue;
    }
    if (ch === '{') {
      if (sawSpace && parenDepth === 0 && bracketDepth === 0 && braceDepth === 0) return ' ';
      braceDepth++;
      continue;
    }
    if (ch === '}' && braceDepth > 0) {
      braceDepth--;
      continue;
    }
    if (parenDepth > 0 || bracketDepth > 0 || braceDepth > 0) continue;
    if (/\s/.test(ch)) {
      sawSpace = true;
      continue;
    }
    if (ch === '+' || ch === '~' || ch === '>') {
      return ch;
    }
    if (sawSpace) {
      return ' ';
    }
  }
  return null;
}

function hasForbiddenOwnerSiblingSelector(cleanCss) {
  let i = 0;
  const len = cleanCss.length;
  while (i < len) {
    const delim = findNextTopLevelDelimiter(cleanCss, i);
    if (!delim) break;
    if (delim.ch === ';') {
      i = delim.idx + 1;
      continue;
    }
    const braceIdx = delim.idx;
    const prelude = cleanCss.slice(i, braceIdx);
    const closeIdx = findMatchingCloseBrace(cleanCss, braceIdx);
    const body = cleanCss.slice(braceIdx + 1, closeIdx);
    const lowerPrelude = prelude.trim().toLowerCase();
    if (lowerPrelude.startsWith('@media') || lowerPrelude.startsWith('@supports') || lowerPrelude.startsWith('@layer')) {
      if (hasForbiddenOwnerSiblingSelector(body)) return true;
    } else if (!lowerPrelude.startsWith('@')) {
      const selectors = splitTopLevelSelectorList(prelude);
      for (let sIdx = 0; sIdx < selectors.length; sIdx++) {
        const trimmed = selectors[sIdx].trim();
        if (!trimmed) continue;
        if (trimmed[0] === '+' || trimmed[0] === '~') return true;
        if (/^(?:\[\s*data-addon-host-owner\b|(?:html|body|:root)(?![a-z0-9_-]))/i.test(trimmed)) {
          const firstComb = getFirstTopLevelCombinator(trimmed);
          if (firstComb === '+' || firstComb === '~') return true;
        }
      }
    }
    i = closeIdx + 1;
  }
  return false;
}

function hasForbiddenOwnerNesting(cleanCss, inKeyframes = false) {
  let i = 0;
  const len = cleanCss.length;
  while (i < len) {
    const delim = findNextTopLevelDelimiter(cleanCss, i);
    if (!delim) break;
    if (delim.ch === ';') {
      i = delim.idx + 1;
      continue;
    }
    const braceIdx = delim.idx;
    const prelude = cleanCss.slice(i, braceIdx).trim().toLowerCase();
    const closeIdx = findMatchingCloseBrace(cleanCss, braceIdx);
    const body = cleanCss.slice(braceIdx + 1, closeIdx);
    if (inKeyframes) {
      if (findNextTopLevelChar(body, 0, '{') !== -1) return true;
    } else if (prelude.startsWith('@media') || prelude.startsWith('@supports') || prelude.startsWith('@layer')) {
      if (hasForbiddenOwnerNesting(body, false)) return true;
    } else if (prelude.startsWith('@keyframes') || prelude.startsWith('@-webkit-keyframes')) {
      if (hasForbiddenOwnerNesting(body, true)) return true;
    } else {
      // F5: Structurally disallow CSS Nesting Level 1 (`{` inside any non-@ style rule body) in owner scope
      if (findNextTopLevelChar(body, 0, '{') !== -1) return true;
    }
    i = closeIdx + 1;
  }
  return false;
}

function validateSafeCssText(cssText, { scope = 'owner' } = {}) {
  if (typeof cssText !== 'string') {
    return { ok: false, reason: 'ERR_CSS_NOT_STRING' };
  }
  const normalized = preprocessCssInput(cssText);
  const strippedSpace = stripCssComments(normalized, ' ');
  // F8: Verify BOTH pre-strip and space-stripped CSS are syntax-balanced (blocks `//**/*` comment synthesis)
  if (!validateCssSyntaxBalanced(normalized) || (strippedSpace !== normalized && !validateCssSyntaxBalanced(strippedSpace))) {
    return { ok: false, reason: 'ERR_FORBIDDEN_CSS_SYNTAX' };
  }
  const strippedCollapsed = stripCssComments(normalized, '');
  const decoded = decodeCssEscapesRaw(strippedCollapsed);
  // F10: Also check escape-decoded text WITHOUT comment stripping so unquoted `url(http://x/*)` cannot mask escaped keywords
  const decodedNoStrip = strippedCollapsed === normalized ? decoded : decodeCssEscapesRaw(normalized);
  for (let i = 0; i < DANGEROUS_CSS_PATTERNS.length; i++) {
    const pat = DANGEROUS_CSS_PATTERNS[i];
    if (
      pat.test(decoded) ||
      (decodedNoStrip !== decoded && pat.test(decodedNoStrip)) ||
      (normalized !== decoded && pat.test(normalized))
    ) {
      return { ok: false, reason: 'ERR_UNSAFE_CSS_CONSTRUCT' };
    }
  }
  // F4 + F6 + F9 + F10: Reject unquoted <bad-url-token> (using ident-only decode so \22/\27 never open fake quotes),
  // unquoted `url(.../*...)`, and dangerous literal/hex unquoted escapes.
  const identDecoded = decodeIdentEscapesForUrlCheck(normalized);
  if (
    hasInvalidUnquotedUrlToken(normalized) ||
    (strippedSpace !== normalized && hasInvalidUnquotedUrlToken(strippedSpace)) ||
    (identDecoded !== normalized && hasInvalidUnquotedUrlToken(identDecoded)) ||
    hasDangerousUnquotedEscape(normalized)
  ) {
    return { ok: false, reason: 'ERR_FORBIDDEN_CSS_SYNTAX' };
  }
  if (scope === 'owner') {
    // S-2: Reject backslash escapes inside @-rule identifiers (prevents @\media / @\6d edia scoping bypass)
    if (/@[^@;{}\s"'()]*\\/.test(strippedSpace) || (strippedCollapsed !== strippedSpace && /@[^@;{}\s"'()]*\\/.test(strippedCollapsed))) {
      return { ok: false, reason: 'ERR_FORBIDDEN_CSS_AT_RULE' };
    }
    // Enforce strict lowercased @-rule allowlist (rejects @scope, @property, @starting-style, @font-face, @container, etc.)
    const atMatches = decoded.match(/@[a-z-]+/gi) || [];
    for (let i = 0; i < atMatches.length; i++) {
      if (!ALLOWED_OWNER_AT_RULES.has(atMatches[i].toLowerCase())) {
        return { ok: false, reason: 'ERR_FORBIDDEN_CSS_AT_RULE' };
      }
    }
    // F7: Paren/bracket-aware sibling-combinator escape check out of owner/body/root (blocks `:is(*, .x) ~ *`)
    if (
      hasForbiddenOwnerSiblingSelector(strippedSpace) ||
      (decoded !== strippedSpace && hasForbiddenOwnerSiblingSelector(decoded))
    ) {
      return { ok: false, reason: 'ERR_FORBIDDEN_CSS_SELECTOR' };
    }
    if (
      /(?:&[^&;{}]*[+~]|:\s*has\s*\()/i.test(decoded) ||
      hasForbiddenOwnerNesting(strippedSpace) ||
      (decoded !== strippedSpace && hasForbiddenOwnerNesting(decoded))
    ) {
      return { ok: false, reason: 'ERR_FORBIDDEN_CSS_NESTING' };
    }
  }
  return { ok: true };
}

function findNextTopLevelMatch(str, startIdx, charA, charB) {
  // F11: Match charA (or optional charB) ONLY at top level (parenDepth === 0 && bracketDepth === 0 && braceDepth === 0)
  let quote = null;
  let parenDepth = 0;
  let bracketDepth = 0;
  let braceDepth = 0;
  for (let i = startIdx; i < str.length; i++) {
    const ch = str[i];
    if (quote) {
      if (ch === '\\') {
        i++;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '\\') {
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (parenDepth === 0 && bracketDepth === 0 && braceDepth === 0 && (ch === charA || (charB !== null && ch === charB))) {
      return { idx: i, ch };
    }
    if (ch === '(') parenDepth++;
    else if (ch === ')' && parenDepth > 0) parenDepth--;
    else if (ch === '[') bracketDepth++;
    else if (ch === ']' && bracketDepth > 0) bracketDepth--;
    else if (ch === '{') braceDepth++;
    else if (ch === '}' && braceDepth > 0) braceDepth--;
  }
  return null;
}

function findNextTopLevelDelimiter(str, startIdx) {
  return findNextTopLevelMatch(str, startIdx, '{', ';');
}

function findNextTopLevelChar(str, startIdx, targetChar) {
  const hit = findNextTopLevelMatch(str, startIdx, targetChar, null);
  return hit ? hit.idx : -1;
}

function findMatchingCloseBrace(str, openBraceIdx) {
  // F11: Track parenDepth & bracketDepth so braces inside `(...)` or `[...]` never desync block matching
  let depth = 1;
  let parenDepth = 0;
  let bracketDepth = 0;
  let quote = null;
  for (let j = openBraceIdx + 1; j < str.length; j++) {
    const ch = str[j];
    if (quote) {
      if (ch === '\\') {
        j++;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '\\') {
      j++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '(') {
      parenDepth++;
      continue;
    }
    if (ch === ')' && parenDepth > 0) {
      parenDepth--;
      continue;
    }
    if (ch === '[') {
      bracketDepth++;
      continue;
    }
    if (ch === ']' && bracketDepth > 0) {
      bracketDepth--;
      continue;
    }
    if (parenDepth === 0 && bracketDepth === 0) {
      if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === 0) return j;
      }
    }
  }
  return str.length;
}

function scopeCssToOwner(cssText, pluginId) {
  const ownerPrefix = `[data-addon-host-owner="${String(pluginId).replace(/"/g, '\\"')}"]`;
  // F8: Replace comments with a token-separating space (' ') so emitted CSS can NEVER synthesize `/*`
  const clean = stripCssComments(preprocessCssInput(cssText), ' ');
  let out = '';
  let i = 0;
  const len = clean.length;

  function prefixSelectorList(selList) {
    return splitTopLevelSelectorList(selList)
      .map((s) => {
        const trimmed = s.trim();
        if (!trimmed) return '';
        if (trimmed.startsWith(':host')) return trimmed;
        // Only treat exact leading ownerPrefix as already rooted (NEVER `includes(ownerPrefix)` which allows `body:not([owner])`)
        if (
          trimmed === ownerPrefix ||
          trimmed.startsWith(`${ownerPrefix} `) ||
          trimmed.startsWith(`${ownerPrefix}>`) ||
          trimmed.startsWith(`${ownerPrefix}.`) ||
          trimmed.startsWith(`${ownerPrefix}#`) ||
          trimmed.startsWith(`${ownerPrefix}:`) ||
          trimmed.startsWith(`${ownerPrefix}[`)
        ) {
          return trimmed;
        }
        if (/^(?:html|body|:root)(?![a-z0-9_-])/i.test(trimmed)) {
          return trimmed.replace(/^(?:html|body|:root)(?![a-z0-9_-])/i, ownerPrefix);
        }
        return `${ownerPrefix} ${trimmed}`;
      })
      .filter(Boolean)
      .join(', ');
  }

  while (i < len) {
    const delim = findNextTopLevelDelimiter(clean, i);
    if (!delim) {
      out += clean.slice(i);
      break;
    }
    // S-2: Split top-level `;`-terminated statements (e.g. `@layer a;`) before `{` so subsequent selectors are scoped
    if (delim.ch === ';') {
      out += clean.slice(i, delim.idx + 1);
      i = delim.idx + 1;
      continue;
    }
    const braceIdx = delim.idx;
    const prelude = clean.slice(i, braceIdx);
    const closeIdx = findMatchingCloseBrace(clean, braceIdx);
    const body = clean.slice(braceIdx + 1, closeIdx);
    const lowerPrelude = prelude.trim().toLowerCase();
    if (lowerPrelude.startsWith('@media') || lowerPrelude.startsWith('@supports') || lowerPrelude.startsWith('@layer')) {
      out += `${prelude}{${scopeCssToOwner(body, pluginId)}}`;
    } else if (lowerPrelude.startsWith('@')) {
      out += `${prelude}{${body}}`;
    } else {
      out += `${prefixSelectorList(prelude)} {${body}}`;
    }
    i = closeIdx + 1;
  }
  return out;
}

function createStyleManager(doc) {
  const recordsByKey = new Map(); // `${pluginId}:${styleId}` -> { pluginId, styleId, scope, slotId, finalCss, headEl, shadowEls: Map<ShadowRoot, Element> }
  const shadowRootsByOwner = new Map(); // pluginId -> Map<slotId, Set<ShadowRoot>> (R-6d Ruling 1)

  function upsertStyleElement(parentNode, existingEl, pluginId, styleId, scope, finalCss) {
    if (!parentNode || typeof parentNode.appendChild !== 'function') return null;
    let el = existingEl;
    if (!el || !el.parentNode) {
      el = doc.createElement('style');
      el.setAttribute('data-addon-host-owner', pluginId);
      el.setAttribute('data-addon-host-style', `${pluginId}:${styleId}`);
      el.setAttribute('data-addon-host-style-scope', scope);
      parentNode.appendChild(el);
    }
    el.textContent = finalCss;
    return el;
  }

  function removeHeadStyle(rec) {
    if (rec && rec.headEl && rec.headEl.parentNode && typeof rec.headEl.parentNode.removeChild === 'function') {
      try {
        rec.headEl.parentNode.removeChild(rec.headEl);
      } catch (_e) {}
    }
    if (rec) rec.headEl = null;
  }

  function registerShadowRoot(pluginId, slotId, shadowRoot) {
    if (!shadowRoot) return;
    let map = shadowRootsByOwner.get(pluginId);
    if (!map) {
      map = new Map();
      shadowRootsByOwner.set(pluginId, map);
    }
    let srSet = map.get(slotId);
    if (!srSet) {
      srSet = new Set();
      map.set(slotId, srSet);
    }
    srSet.add(shadowRoot);
    // Sync all existing owner-scoped styles (and matching slotId styles) into this newly mounted ShadowRoot
    for (const rec of recordsByKey.values()) {
      if (rec.pluginId !== pluginId) continue;
      if (rec.slotId && rec.slotId !== slotId) continue;
      const el = upsertStyleElement(shadowRoot, rec.shadowEls.get(shadowRoot), pluginId, rec.styleId, rec.scope, rec.finalCss);
      if (el) rec.shadowEls.set(shadowRoot, el);
      // D-11: If this style was specifically targeted to this slotId and previously fell back to document.head, clean up headEl
      if (rec.slotId === slotId && rec.headEl) {
        removeHeadStyle(rec);
      }
    }
  }

  function unregisterShadowRoot(pluginId, slotId, shadowRoot = null) {
    const map = shadowRootsByOwner.get(pluginId);
    if (!map) return;
    const srSet = map.get(slotId);
    if (!srSet) return;
    const targets = shadowRoot ? (srSet.has(shadowRoot) ? [shadowRoot] : []) : Array.from(srSet);
    for (const sr of targets) {
      srSet.delete(sr);
      for (const rec of recordsByKey.values()) {
        if (rec.pluginId !== pluginId) continue;
        const el = rec.shadowEls.get(sr);
        if (el && el.parentNode && typeof el.parentNode.removeChild === 'function') {
          try {
            el.parentNode.removeChild(el);
          } catch (_e) {}
        }
        rec.shadowEls.delete(sr);
      }
    }
    if (srSet.size === 0) {
      map.delete(slotId);
    }
    if (map.size === 0) {
      shadowRootsByOwner.delete(pluginId);
    }
  }

  function injectStyle(pluginMeta, styleId, cssText, opts = {}) {
    const pluginId = pluginMeta.pluginId;
    if (!styleId || typeof styleId !== 'string') {
      throw new Error('ERR_INVALID_STYLE_ID');
    }
    const defaultScope =
      pluginMeta.trustLevel === 'trusted' && pluginMeta.hasDocumentTransformSlot ? 'global' : 'owner';
    const scope = opts && opts.scope ? String(opts.scope) : defaultScope;
    if (scope !== 'owner' && scope !== 'global') {
      throw new Error(`ERR_INVALID_STYLE_SCOPE:${scope}`);
    }
    if (scope === 'global' && pluginMeta.trustLevel !== 'trusted') {
      throw new Error('ERR_RESTRICTED_GLOBAL_CSS_FORBIDDEN');
    }

    const safeCheck = validateSafeCssText(cssText, { scope });
    if (!safeCheck.ok) {
      throw new Error(safeCheck.reason);
    }

    const slotId = opts && typeof opts.slotId === 'string' && opts.slotId ? opts.slotId : null;
    const finalCss = scope === 'global' ? cssText : scopeCssToOwner(cssText, pluginId);
    const key = `${pluginId}:${styleId}`;
    let rec = recordsByKey.get(key);
    if (!rec) {
      rec = { pluginId, styleId, scope, slotId, finalCss, headEl: null, shadowEls: new Map() };
      recordsByKey.set(key, rec);
    } else {
      rec.scope = scope;
      rec.slotId = slotId;
      rec.finalCss = finalCss;
    }

    const ownerShadows = shadowRootsByOwner.get(pluginId);
    const specificSet = slotId && ownerShadows ? ownerShadows.get(slotId) : null;
    const hasSpecificShadow = Boolean(specificSet && specificSet.size > 0);

    if (hasSpecificShadow) {
      // Targeted shadow slot(s): inject directly into every open ShadowRoot for this slotId (zero document.head pollution!)
      removeHeadStyle(rec);
      let firstEl = null;
      for (const sr of specificSet) {
        const el = upsertStyleElement(sr, rec.shadowEls.get(sr), pluginId, styleId, scope, finalCss);
        if (el) {
          rec.shadowEls.set(sr, el);
          if (!firstEl) firstEl = el;
        }
      }
      return firstEl;
    }

    // Inject into document.head (for light DOM / global / v1 slots) AND sync to any open owner ShadowRoots
    const head = doc.head || doc.documentElement || doc.body;
    rec.headEl = upsertStyleElement(head, rec.headEl, pluginId, styleId, scope, finalCss);
    if (ownerShadows && scope === 'owner') {
      for (const [sId, srSet] of ownerShadows.entries()) {
        if (slotId && slotId !== sId) continue;
        for (const sr of srSet) {
          const el = upsertStyleElement(sr, rec.shadowEls.get(sr), pluginId, styleId, scope, finalCss);
          if (el) rec.shadowEls.set(sr, el);
        }
      }
    }

    return rec.headEl;
  }

  function removeStyle(pluginId, styleId) {
    const key = `${pluginId}:${styleId}`;
    const rec = recordsByKey.get(key);
    if (!rec) return false;
    if (rec.headEl && rec.headEl.parentNode && typeof rec.headEl.parentNode.removeChild === 'function') {
      try {
        rec.headEl.parentNode.removeChild(rec.headEl);
      } catch (_e) {}
    }
    for (const el of rec.shadowEls.values()) {
      if (el && el.parentNode && typeof el.parentNode.removeChild === 'function') {
        try {
          el.parentNode.removeChild(el);
        } catch (_e) {}
      }
    }
    recordsByKey.delete(key);
    return true;
  }

  function disposePluginStyles(pluginId) {
    for (const [key, rec] of Array.from(recordsByKey.entries())) {
      if (rec.pluginId === pluginId) {
        removeStyle(pluginId, rec.styleId);
      }
    }
    shadowRootsByOwner.delete(pluginId);
  }

  return Object.freeze({
    registerShadowRoot,
    unregisterShadowRoot,
    injectStyle,
    removeStyle,
    disposePluginStyles,
  });
}

module.exports = {
  validateSafeCssText,
  scopeCssToOwner,
  createStyleManager,
};

  },
  "./slot-manager.js": function(module, exports, require) {
'use strict';

/**
 * UI Slot Manager — Option B2 Shadow DOM Contract (T-B, F3).
 *
 * - `mountSlot(pluginMeta, slotId, opts)`:
 *   - Enforces manifest slot ownership (`slotId` must be declared in `pluginMeta.uiSlots`).
 *   - Resolves `shadow` from normalized v2 manifest (`v1` defaults `false`, `v2` defaults `true`,
 *     `document-transform` ALWAYS `false`).
 *   - Option B2 (`shadow: true`): creates open `ShadowRoot` on host wrapper element and returns
 *     inner `<div class="addon-host-slot-root" data-addon-host-owner="...">` (`HTMLElement`),
 *     preserving `.style`/`.classList`/`.setAttribute()` while exposing `ShadowRoot` via `el.getRootNode()`.
 *   - Anchor miss: returns `null` (NEVER auto-opens ModalPortal!).
 */

function createSlotManager(doc, { uiAnchors = {}, extraNoTranslateAttributes = [], styleManager = null } = {}) {
  const mountedByKey = new Map(); // `${pluginId}:${slotId}` -> { hostEl, rootEl, shadowRoot, slotDef }

  function findSlotDef(pluginMeta, slotId) {
    const slots = Array.isArray(pluginMeta && pluginMeta.uiSlots) ? pluginMeta.uiSlots : [];
    return slots.find((s) => s && s.slotId === slotId) || null;
  }

  function resolveAnchorContainer(slotDef, opts = {}) {
    if (opts && opts.container) return opts.container;
    const anchorKey = (opts && opts.anchor) || (slotDef && slotDef.anchor) || (slotDef && slotDef.slot);
    if (anchorKey && uiAnchors && Array.isArray(uiAnchors[anchorKey])) {
      const selectors = uiAnchors[anchorKey];
      for (let i = 0; i < selectors.length; i++) {
        try {
          const found = typeof doc.querySelector === 'function' ? doc.querySelector(selectors[i]) : null;
          if (found) return found;
        } catch (_e) {}
      }
      // Anchor was explicitly defined in HostProfile but not present in current DOM -> return null!
      return null;
    }
    return opts && opts.fallbackToBody ? doc.body : null;
  }

  function applyNoTranslateAttrs(el, pluginMeta) {
    const noTranslate = !pluginMeta.isolation || pluginMeta.isolation.noTranslate !== false;
    if (!noTranslate) return;
    el.setAttribute('translate', 'no');
    el.setAttribute('data-addon-host-no-translate', 'true');
    for (let i = 0; i < extraNoTranslateAttributes.length; i++) {
      el.setAttribute(extraNoTranslateAttributes[i], 'true');
    }
  }

  function mountSlot(pluginMeta, slotId, opts = {}) {
    const slotDef = findSlotDef(pluginMeta, slotId);
    if (!slotDef) {
      throw new Error(`ERR_UNDECLARED_SLOT:${pluginMeta.pluginId}:${slotId}`);
    }

    const key = `${pluginMeta.pluginId}:${slotId}`;
    const existing = mountedByKey.get(key);
    if (existing && existing.hostEl) {
      // R-3: Check isConnected (fallback to parentNode for lightweight mocks) so React anchor unmount triggers clean remount
      const stillConnected =
        existing.hostEl.isConnected !== undefined
          ? Boolean(existing.hostEl.isConnected)
          : Boolean(existing.hostEl.parentNode);
      if (stillConnected) {
        return existing.rootEl;
      }
      if (existing.shadowRoot && styleManager) {
        styleManager.unregisterShadowRoot(pluginMeta.pluginId, slotId, existing.shadowRoot);
      }
      mountedByKey.delete(key);
    }

    const container = resolveAnchorContainer(slotDef, opts);
    if (!container || typeof container.appendChild !== 'function') {
      return null;
    }

    const ALLOWED_SLOT_TAGS = new Set(['div', 'span', 'section', 'aside', 'nav', 'header', 'footer']);
    const useShadow =
      slotDef.slot === 'document-transform'
        ? false
        : typeof opts.shadow === 'boolean' && (opts.shadow === true || pluginMeta.trustLevel === 'trusted' || !slotDef.shadow)
          ? opts.shadow
          : Boolean(slotDef.shadow);

    const requestedTag = typeof opts.tagName === 'string' ? opts.tagName.toLowerCase() : 'div';
    const safeTag = ALLOWED_SLOT_TAGS.has(requestedTag) ? requestedTag : 'div';
    const hostEl = doc.createElement(safeTag);
    hostEl.setAttribute('data-addon-host-owner', pluginMeta.pluginId);
    hostEl.setAttribute('data-addon-host-slot', slotId);
    hostEl.setAttribute('data-addon-host-slot-kind', slotDef.slot);
    applyNoTranslateAttrs(hostEl, pluginMeta);
    container.appendChild(hostEl);

    let rootEl = hostEl;
    let shadowRoot = null;

    if (useShadow && typeof hostEl.attachShadow === 'function') {
      shadowRoot = hostEl.attachShadow({ mode: 'open' });
      const inner = doc.createElement('div');
      inner.className = 'addon-host-slot-root';
      inner.setAttribute('data-addon-host-owner', pluginMeta.pluginId);
      inner.setAttribute('data-addon-host-slot', slotId);
      if (typeof shadowRoot.appendChild === 'function') {
        shadowRoot.appendChild(inner);
      }
      rootEl = inner;
      if (styleManager) {
        styleManager.registerShadowRoot(pluginMeta.pluginId, slotId, shadowRoot);
      }
    }

    mountedByKey.set(key, { hostEl, rootEl, shadowRoot, slotDef });
    return rootEl;
  }

  function unmountSlot(pluginId, slotId) {
    const key = `${pluginId}:${slotId}`;
    const rec = mountedByKey.get(key);
    if (!rec) {
      for (const existingKey of mountedByKey.keys()) {
        if (existingKey.endsWith(`:${slotId}`) && !existingKey.startsWith(`${pluginId}:`)) {
          throw new Error(`ERR_FORBIDDEN_CROSS_PLUGIN_UNMOUNT:${pluginId}:${slotId}`);
        }
      }
      return false;
    }
    if (rec.shadowRoot && styleManager) {
      styleManager.unregisterShadowRoot(pluginId, slotId, rec.shadowRoot);
    }
    if (rec.hostEl && rec.hostEl.parentNode && typeof rec.hostEl.parentNode.removeChild === 'function') {
      try {
        rec.hostEl.parentNode.removeChild(rec.hostEl);
      } catch (_e) {}
    }
    mountedByKey.delete(key);
    return true;
  }

  function disposePluginSlots(pluginId) {
    for (const [key, rec] of Array.from(mountedByKey.entries())) {
      if (key.startsWith(`${pluginId}:`)) {
        unmountSlot(pluginId, rec.slotDef.slotId);
      }
    }
  }

  return Object.freeze({
    mountSlot,
    unmountSlot,
    disposePluginSlots,
  });
}

module.exports = {
  createSlotManager,
};

  },
  "./surface-geometry.js": function(module, exports, require) {
'use strict';

/**
 * Vendor-neutral Per-Surface Content Bounds & Center-Point Geometry Engine (v2.4.0 — SOLID #0).
 *
 * - ZERO vendor/app-specific literals: every surface selector, priority, chrome-exclusion
 *   selector, and safe inset comes declaratively from `HostProfile.uiSurfaces` / `uiAnchors`.
 * - Ignores addon-host modal/popover portals (`[data-addon-host-modal-dialog]`,
 *   `[data-addon-host-popover]`) so open plugin overlays never distort host surface measurements.
 * - Resolution order per surface:
 *   1. Direct visible container matching `selectors` (`source: 'selector'`).
 *   2. Viewport minus visible edge chrome matching `exclude{Left,Right,Top,Bottom}Selectors`
 *      (`source: 'chrome-subtracted'`).
 *   3. Optional caller-provided `anchorEl` nearest inset content-pane ancestor
 *      (`source: 'anchor-container'`).
 *   4. Safe viewport fallback (`source: 'viewport'`).
 * - Always returns finite, viewport-clamped, deep-frozen coordinates including `centerX`,
 *   `centerY`, bounding box (`left/top/right/bottom/width/height`), and CSS fixed insets
 *   (`insetLeft/insetTop/insetRight/insetBottom`).
 */

const _ObjectFreeze = Object.freeze;
const _ObjectKeys = Object.keys;
const _ArrayIsArray = Array.isArray;
const _Number = Number;
const _NumberIsFinite = Number.isFinite;
const _MathMax = Math.max;
const _MathMin = Math.min;
const _MathRound = Math.round;

const EDGE_TOUCH_TOLERANCE_PX = 12;

function toNonNegativeNumber(value, fallback = 0) {
  const n = _Number(value);
  return _NumberIsFinite(n) && n >= 0 ? n : fallback;
}

function roundCoord(value) {
  return _MathRound(value * 100) / 100;
}

function normalizeStringList(list) {
  if (!_ArrayIsArray(list)) return [];
  const out = [];
  for (let i = 0; i < list.length; i += 1) {
    const s = list[i];
    if (typeof s === 'string' && s.trim()) {
      out.push(s.trim());
    }
  }
  return out;
}

function normalizeSafeInsets(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  return _ObjectFreeze({
    top: toNonNegativeNumber(src.top, 0),
    right: toNonNegativeNumber(src.right, 0),
    bottom: toNonNegativeNumber(src.bottom, 0),
    left: toNonNegativeNumber(src.left, 0),
  });
}

function createSurfaceGeometry(doc, win, { uiSurfaces = {}, uiAnchors = {} } = {}) {
  const surfaceSpecs = new Map();
  const orderedIds = [];

  if (uiSurfaces && typeof uiSurfaces === 'object') {
    const keys = _ObjectKeys(uiSurfaces);
    for (let i = 0; i < keys.length; i += 1) {
      const id = keys[i];
      if (!id || id === 'viewport' || id === 'auto' || id === 'active') continue;
      const raw = uiSurfaces[id];
      if (!raw || typeof raw !== 'object' || _ArrayIsArray(raw)) continue;
      const anchorFallback = uiAnchors && _ArrayIsArray(uiAnchors[id]) ? uiAnchors[id] : [];
      const selectors = normalizeStringList(raw.selectors);
      const mergedSelectors = selectors.length > 0 ? selectors : normalizeStringList(anchorFallback);
      const spec = _ObjectFreeze({
        id,
        priority: _NumberIsFinite(_Number(raw.priority)) ? _Number(raw.priority) : 0,
        selectors: _ObjectFreeze(mergedSelectors),
        excludeLeftSelectors: _ObjectFreeze(normalizeStringList(raw.excludeLeftSelectors)),
        excludeRightSelectors: _ObjectFreeze(normalizeStringList(raw.excludeRightSelectors)),
        excludeTopSelectors: _ObjectFreeze(normalizeStringList(raw.excludeTopSelectors)),
        excludeBottomSelectors: _ObjectFreeze(normalizeStringList(raw.excludeBottomSelectors)),
        safeInsets: normalizeSafeInsets(raw.safeInsets),
      });
      surfaceSpecs.set(id, spec);
      orderedIds.push(id);
    }
  }

  // Sort surfaces by priority descending (stable tie-break by id)
  orderedIds.sort((a, b) => {
    const pa = surfaceSpecs.get(a).priority;
    const pb = surfaceSpecs.get(b).priority;
    if (pb !== pa) return pb - pa;
    return a < b ? -1 : a > b ? 1 : 0;
  });

  // Compute default viewport safeInsets from the highest-priority declared surface if any
  let defaultSafeTop = 0;
  let defaultSafeRight = 0;
  let defaultSafeBottom = 0;
  let defaultSafeLeft = 0;
  for (let i = 0; i < orderedIds.length; i += 1) {
    const s = surfaceSpecs.get(orderedIds[i]).safeInsets;
    if (s.top > defaultSafeTop) defaultSafeTop = s.top;
    if (s.right > defaultSafeRight) defaultSafeRight = s.right;
    if (s.bottom > defaultSafeBottom) defaultSafeBottom = s.bottom;
    if (s.left > defaultSafeLeft) defaultSafeLeft = s.left;
  }
  const defaultSafeInsets = _ObjectFreeze({
    top: defaultSafeTop,
    right: defaultSafeRight,
    bottom: defaultSafeBottom,
    left: defaultSafeLeft,
  });

  function getViewportSize() {
    const docEl = doc && doc.documentElement ? doc.documentElement : null;
    const w =
      win && _NumberIsFinite(_Number(win.innerWidth)) && _Number(win.innerWidth) > 0
        ? _Number(win.innerWidth)
        : docEl && _NumberIsFinite(_Number(docEl.clientWidth)) && _Number(docEl.clientWidth) > 0
          ? _Number(docEl.clientWidth)
          : 0;
    const h =
      win && _NumberIsFinite(_Number(win.innerHeight)) && _Number(win.innerHeight) > 0
        ? _Number(win.innerHeight)
        : docEl && _NumberIsFinite(_Number(docEl.clientHeight)) && _Number(docEl.clientHeight) > 0
          ? _Number(docEl.clientHeight)
          : 0;
    return { width: w, height: h };
  }

  function isInsideAddonPortal(el) {
    if (!el) return false;
    if (typeof el.closest === 'function') {
      try {
        if (el.closest('[data-addon-host-modal-dialog]') || el.closest('[data-addon-host-popover]')) {
          return true;
        }
      } catch (_e) {}
    }
    let cur = el;
    let guard = 0;
    while (cur && guard < 64) {
      guard += 1;
      if (typeof cur.getAttribute === 'function') {
        try {
          if (cur.getAttribute('data-addon-host-modal-dialog') || cur.getAttribute('data-addon-host-popover')) {
            return true;
          }
        } catch (_e) {}
      }
      cur = cur.parentNode;
    }
    return false;
  }

  function readVisibleRect(el) {
    if (!el || isInsideAddonPortal(el)) return null;
    if (el.isConnected === false) return null;
    if (win && typeof win.getComputedStyle === 'function') {
      try {
        const cs = win.getComputedStyle(el);
        if (cs) {
          if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') {
            return null;
          }
        }
      } catch (_e) {}
    }
    if (typeof el.getBoundingClientRect !== 'function') return null;
    let rect;
    try {
      rect = el.getBoundingClientRect();
    } catch (_e) {
      return null;
    }
    if (!rect || typeof rect !== 'object') return null;
    const left = _Number(rect.left);
    const top = _Number(rect.top);
    const width = _Number(rect.width);
    const height = _Number(rect.height);
    if (!_NumberIsFinite(left) || !_NumberIsFinite(top) || !_NumberIsFinite(width) || !_NumberIsFinite(height)) {
      return null;
    }
    if (width <= 0 || height <= 0) return null;
    const right = _NumberIsFinite(_Number(rect.right)) ? _Number(rect.right) : left + width;
    const bottom = _NumberIsFinite(_Number(rect.bottom)) ? _Number(rect.bottom) : top + height;
    return { left, top, right, bottom, width, height };
  }

  function queryMatchingElements(selector) {
    if (!doc || !selector) return [];
    if (typeof doc.querySelectorAll === 'function') {
      try {
        const list = doc.querySelectorAll(selector);
        if (list && typeof list.length === 'number') {
          const out = [];
          for (let i = 0; i < list.length; i += 1) {
            if (list[i]) out.push(list[i]);
          }
          return out;
        }
      } catch (_e) {
        return [];
      }
    }
    if (typeof doc.querySelector === 'function') {
      try {
        const one = doc.querySelector(selector);
        return one ? [one] : [];
      } catch (_e) {
        return [];
      }
    }
    return [];
  }

  function findFirstVisibleSelectorRect(selectors) {
    for (let i = 0; i < selectors.length; i += 1) {
      const els = queryMatchingElements(selectors[i]);
      for (let j = 0; j < els.length; j += 1) {
        const rect = readVisibleRect(els[j]);
        if (rect) return rect;
      }
    }
    return null;
  }

  function computeSafeViewportRect(safeInsets, vw, vh) {
    const left = _MathMin(vw, toNonNegativeNumber(safeInsets.left, 0));
    const top = _MathMin(vh, toNonNegativeNumber(safeInsets.top, 0));
    const right = _MathMax(left, vw - toNonNegativeNumber(safeInsets.right, 0));
    const bottom = _MathMax(top, vh - toNonNegativeNumber(safeInsets.bottom, 0));
    return { left, top, right, bottom };
  }

  function buildBoundsDto({ surfaceId, requestedSurfaceId, matched, source, left, top, right, bottom, vw, vh }) {
    const clampedLeft = vw > 0 ? _MathMax(0, _MathMin(vw, left)) : _MathMax(0, left);
    const clampedTop = vh > 0 ? _MathMax(0, _MathMin(vh, top)) : _MathMax(0, top);
    const clampedRight = vw > 0 ? _MathMax(clampedLeft, _MathMin(vw, right)) : _MathMax(clampedLeft, right);
    const clampedBottom = vh > 0 ? _MathMax(clampedTop, _MathMin(vh, bottom)) : _MathMax(clampedTop, bottom);
    const width = clampedRight - clampedLeft;
    const height = clampedBottom - clampedTop;
    const insetRight = vw > 0 ? _MathMax(0, vw - clampedRight) : 0;
    const insetBottom = vh > 0 ? _MathMax(0, vh - clampedBottom) : 0;

    return _ObjectFreeze({
      surfaceId,
      requestedSurfaceId,
      matched: Boolean(matched),
      source,
      left: roundCoord(clampedLeft),
      top: roundCoord(clampedTop),
      right: roundCoord(clampedRight),
      bottom: roundCoord(clampedBottom),
      width: roundCoord(width),
      height: roundCoord(height),
      centerX: roundCoord(clampedLeft + width / 2),
      centerY: roundCoord(clampedTop + height / 2),
      insetLeft: roundCoord(clampedLeft),
      insetTop: roundCoord(clampedTop),
      insetRight: roundCoord(insetRight),
      insetBottom: roundCoord(insetBottom),
      viewport: _ObjectFreeze({
        width: roundCoord(vw),
        height: roundCoord(vh),
      }),
    });
  }

  function measureBySelector(spec, safeRect, vw, vh) {
    if (!spec || spec.selectors.length === 0) return null;
    const rect = findFirstVisibleSelectorRect(spec.selectors);
    if (!rect) return null;
    const left = vw > 0 ? _MathMax(safeRect.left, rect.left) : rect.left;
    const top = vh > 0 ? _MathMax(safeRect.top, rect.top) : rect.top;
    const right = vw > 0 ? _MathMin(safeRect.right, rect.right) : rect.right;
    const bottom = vh > 0 ? _MathMin(safeRect.bottom, rect.bottom) : rect.bottom;
    if (right <= left || bottom <= top) return null;
    return { left, top, right, bottom };
  }

  function measureByChromeSubtraction(spec, safeRect, vw, vh) {
    if (!spec || vw <= 0 || vh <= 0) return null;
    const hasChrome =
      spec.excludeLeftSelectors.length > 0 ||
      spec.excludeRightSelectors.length > 0 ||
      spec.excludeTopSelectors.length > 0 ||
      spec.excludeBottomSelectors.length > 0;
    if (!hasChrome) return null;

    let left = safeRect.left;
    let top = safeRect.top;
    let right = safeRect.right;
    let bottom = safeRect.bottom;
    let subtracted = false;

    for (let i = 0; i < spec.excludeLeftSelectors.length; i += 1) {
      const els = queryMatchingElements(spec.excludeLeftSelectors[i]);
      for (let j = 0; j < els.length; j += 1) {
        const r = readVisibleRect(els[j]);
        if (!r) continue;
        if (r.left <= safeRect.left + EDGE_TOUCH_TOLERANCE_PX && r.height >= vh * 0.4 && r.right < vw * 0.65) {
          if (r.right > left) {
            left = r.right;
            subtracted = true;
          }
        }
      }
    }

    for (let i = 0; i < spec.excludeRightSelectors.length; i += 1) {
      const els = queryMatchingElements(spec.excludeRightSelectors[i]);
      for (let j = 0; j < els.length; j += 1) {
        const r = readVisibleRect(els[j]);
        if (!r) continue;
        if (r.right >= safeRect.right - EDGE_TOUCH_TOLERANCE_PX && r.height >= vh * 0.4 && r.left > vw * 0.35) {
          if (r.left < right) {
            right = r.left;
            subtracted = true;
          }
        }
      }
    }

    for (let i = 0; i < spec.excludeTopSelectors.length; i += 1) {
      const els = queryMatchingElements(spec.excludeTopSelectors[i]);
      for (let j = 0; j < els.length; j += 1) {
        const r = readVisibleRect(els[j]);
        if (!r) continue;
        if (r.top <= safeRect.top + EDGE_TOUCH_TOLERANCE_PX && r.width >= vw * 0.4 && r.bottom < vh * 0.4) {
          if (r.bottom > top) {
            top = r.bottom;
            subtracted = true;
          }
        }
      }
    }

    for (let i = 0; i < spec.excludeBottomSelectors.length; i += 1) {
      const els = queryMatchingElements(spec.excludeBottomSelectors[i]);
      for (let j = 0; j < els.length; j += 1) {
        const r = readVisibleRect(els[j]);
        if (!r) continue;
        if (r.bottom >= safeRect.bottom - EDGE_TOUCH_TOLERANCE_PX && r.width >= vw * 0.4 && r.top > vh * 0.6) {
          if (r.top < bottom) {
            bottom = r.top;
            subtracted = true;
          }
        }
      }
    }

    if (!subtracted) return null;
    const minWidth = _MathMin(200, vw * 0.25);
    const minHeight = _MathMin(120, vh * 0.25);
    if (right - left < minWidth || bottom - top < minHeight) {
      return null;
    }
    return { left, top, right, bottom };
  }

  function measureByAnchorContainer(anchorEl, safeRect, vw, vh) {
    if (!anchorEl || typeof anchorEl !== 'object' || vw <= 0 || vh <= 0) return null;
    if (anchorEl.isConnected === false || isInsideAddonPortal(anchorEl)) return null;
    const minWidth = _MathMin(240, vw * 0.25);
    const minHeight = _MathMin(240, vh * 0.45);
    const bodyEl = doc && doc.body ? doc.body : null;
    const docEl = doc && doc.documentElement ? doc.documentElement : null;

    let best = null;
    let bestArea = 0;
    let cur = anchorEl.parentNode;
    let guard = 0;
    while (cur && guard < 32) {
      guard += 1;
      if (cur === bodyEl || cur === docEl) break;
      const r = readVisibleRect(cur);
      if (r) {
        const left = _MathMax(safeRect.left, r.left);
        const top = _MathMax(safeRect.top, r.top);
        const right = _MathMin(safeRect.right, r.right);
        const bottom = _MathMin(safeRect.bottom, r.bottom);
        const w = right - left;
        const h = bottom - top;
        const isHorizontallyInset = left >= safeRect.left + 16 || right <= safeRect.right - 16;
        if (w >= minWidth && h >= minHeight && w < vw - 16 && isHorizontallyInset) {
          const area = w * h;
          if (area >= bestArea) {
            bestArea = area;
            best = { left, top, right, bottom };
          }
        }
      }
      cur = cur.parentNode;
    }
    return best;
  }

  function getActiveSurface(anchorEl = null) {
    const { width: vw, height: vh } = getViewportSize();

    // Pass 1: highest-priority direct selector match wins
    for (let i = 0; i < orderedIds.length; i += 1) {
      const id = orderedIds[i];
      const spec = surfaceSpecs.get(id);
      const safeRect = computeSafeViewportRect(spec.safeInsets, vw, vh);
      const matchedRect = measureBySelector(spec, safeRect, vw, vh);
      if (matchedRect) {
        return buildBoundsDto({
          surfaceId: id,
          requestedSurfaceId: 'auto',
          matched: true,
          source: 'selector',
          left: matchedRect.left,
          top: matchedRect.top,
          right: matchedRect.right,
          bottom: matchedRect.bottom,
          vw,
          vh,
        });
      }
    }

    // Pass 2: highest-priority chrome-subtracted match wins
    for (let i = 0; i < orderedIds.length; i += 1) {
      const id = orderedIds[i];
      const spec = surfaceSpecs.get(id);
      const safeRect = computeSafeViewportRect(spec.safeInsets, vw, vh);
      const chromeRect = measureByChromeSubtraction(spec, safeRect, vw, vh);
      if (chromeRect) {
        return buildBoundsDto({
          surfaceId: id,
          requestedSurfaceId: 'auto',
          matched: true,
          source: 'chrome-subtracted',
          left: chromeRect.left,
          top: chromeRect.top,
          right: chromeRect.right,
          bottom: chromeRect.bottom,
          vw,
          vh,
        });
      }
    }

    // Pass 3: caller-supplied anchor element ancestor pane fallback
    if (anchorEl) {
      const fallbackSafeRect = computeSafeViewportRect(defaultSafeInsets, vw, vh);
      const anchorRect = measureByAnchorContainer(anchorEl, fallbackSafeRect, vw, vh);
      if (anchorRect) {
        return buildBoundsDto({
          surfaceId: 'viewport',
          requestedSurfaceId: 'auto',
          matched: true,
          source: 'anchor-container',
          left: anchorRect.left,
          top: anchorRect.top,
          right: anchorRect.right,
          bottom: anchorRect.bottom,
          vw,
          vh,
        });
      }
    }

    const fallbackRect = computeSafeViewportRect(defaultSafeInsets, vw, vh);
    return buildBoundsDto({
      surfaceId: 'viewport',
      requestedSurfaceId: 'auto',
      matched: false,
      source: 'viewport',
      left: fallbackRect.left,
      top: fallbackRect.top,
      right: fallbackRect.right,
      bottom: fallbackRect.bottom,
      vw,
      vh,
    });
  }

  function getSurfaceBounds(surfaceIdOrOpts) {
    let requested = 'auto';
    let anchorEl = null;
    if (typeof surfaceIdOrOpts === 'string' && surfaceIdOrOpts.trim()) {
      requested = surfaceIdOrOpts.trim();
    } else if (surfaceIdOrOpts && typeof surfaceIdOrOpts === 'object') {
      if (typeof surfaceIdOrOpts.surface === 'string' && surfaceIdOrOpts.surface.trim()) {
        requested = surfaceIdOrOpts.surface.trim();
      }
      if (surfaceIdOrOpts.anchorEl && typeof surfaceIdOrOpts.anchorEl === 'object') {
        anchorEl = surfaceIdOrOpts.anchorEl;
      }
    }

    if (requested === 'auto' || requested === 'active') {
      return getActiveSurface(anchorEl);
    }

    const { width: vw, height: vh } = getViewportSize();

    if (requested === 'viewport') {
      const safeRect = computeSafeViewportRect(defaultSafeInsets, vw, vh);
      return buildBoundsDto({
        surfaceId: 'viewport',
        requestedSurfaceId: 'viewport',
        matched: true,
        source: 'viewport',
        left: safeRect.left,
        top: safeRect.top,
        right: safeRect.right,
        bottom: safeRect.bottom,
        vw,
        vh,
      });
    }

    const spec = surfaceSpecs.get(requested);
    if (spec) {
      const safeRect = computeSafeViewportRect(spec.safeInsets, vw, vh);
      const matchedRect = measureBySelector(spec, safeRect, vw, vh);
      if (matchedRect) {
        return buildBoundsDto({
          surfaceId: requested,
          requestedSurfaceId: requested,
          matched: true,
          source: 'selector',
          left: matchedRect.left,
          top: matchedRect.top,
          right: matchedRect.right,
          bottom: matchedRect.bottom,
          vw,
          vh,
        });
      }
      const chromeRect = measureByChromeSubtraction(spec, safeRect, vw, vh);
      if (chromeRect) {
        return buildBoundsDto({
          surfaceId: requested,
          requestedSurfaceId: requested,
          matched: true,
          source: 'chrome-subtracted',
          left: chromeRect.left,
          top: chromeRect.top,
          right: chromeRect.right,
          bottom: chromeRect.bottom,
          vw,
          vh,
        });
      }
      const anchorRect = measureByAnchorContainer(anchorEl, safeRect, vw, vh);
      if (anchorRect) {
        return buildBoundsDto({
          surfaceId: requested,
          requestedSurfaceId: requested,
          matched: true,
          source: 'anchor-container',
          left: anchorRect.left,
          top: anchorRect.top,
          right: anchorRect.right,
          bottom: anchorRect.bottom,
          vw,
          vh,
        });
      }
      return buildBoundsDto({
        surfaceId: requested,
        requestedSurfaceId: requested,
        matched: false,
        source: 'viewport',
        left: safeRect.left,
        top: safeRect.top,
        right: safeRect.right,
        bottom: safeRect.bottom,
        vw,
        vh,
      });
    }

    // Fallback to uiAnchors[requested] if declared only in uiAnchors
    if (uiAnchors && _ArrayIsArray(uiAnchors[requested])) {
      const anchorSelectors = normalizeStringList(uiAnchors[requested]);
      const safeRect = computeSafeViewportRect(defaultSafeInsets, vw, vh);
      const rect = findFirstVisibleSelectorRect(anchorSelectors);
      if (rect) {
        const left = vw > 0 ? _MathMax(safeRect.left, rect.left) : rect.left;
        const top = vh > 0 ? _MathMax(safeRect.top, rect.top) : rect.top;
        const right = vw > 0 ? _MathMin(safeRect.right, rect.right) : rect.right;
        const bottom = vh > 0 ? _MathMin(safeRect.bottom, rect.bottom) : rect.bottom;
        if (right > left && bottom > top) {
          return buildBoundsDto({
            surfaceId: requested,
            requestedSurfaceId: requested,
            matched: true,
            source: 'selector',
            left,
            top,
            right,
            bottom,
            vw,
            vh,
          });
        }
      }
    }

    const fallbackRect = computeSafeViewportRect(defaultSafeInsets, vw, vh);
    return buildBoundsDto({
      surfaceId: 'viewport',
      requestedSurfaceId: requested,
      matched: false,
      source: 'viewport',
      left: fallbackRect.left,
      top: fallbackRect.top,
      right: fallbackRect.right,
      bottom: fallbackRect.bottom,
      vw,
      vh,
    });
  }

  function listSurfaces() {
    return _ObjectFreeze([...orderedIds, 'viewport']);
  }

  return _ObjectFreeze({
    getSurfaceBounds,
    getActiveSurface,
    listSurfaces,
  });
}

module.exports = {
  createSurfaceGeometry,
};

  },
  "./placement-engine.js": function(module, exports, require) {
'use strict';

/**
 * Vendor-neutral Overlay Placement Engine for Tier-2 UI (v3.0.0 — SOLID #0).
 *
 * Computes deterministic, viewport-safe coordinates from a plugin's declarative
 * `PlacementSpec`:
 * - `zone`: `'anchor' | 'surface-center' | 'corner' | 'sheet' | 'drawer'`
 * - Flip on primary axis when overflowing viewport (`bottom` <-> `top`, `right` <-> `left`)
 * - Shift clamping on cross axis within safe viewport insets
 * - Automatic mobile bottom-sheet switch when `viewport.width <= mobileBreakpointPx` (default 640)
 * - Live `resize` + `scroll` repositioning with deterministic disposer cleanup.
 */

const DEFAULT_OFFSET_PX = 8;
const DEFAULT_VIEWPORT_MARGIN_PX = 8;
const DEFAULT_MOBILE_BREAKPOINT_PX = 640;

function toFiniteNumber(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function clamp(val, min, max) {
  if (max < min) return min;
  return Math.max(min, Math.min(max, val));
}

function parsePrefer(rawPrefer) {
  const raw = typeof rawPrefer === 'string' ? rawPrefer.trim().toLowerCase() : 'bottom-start';
  const [sideRaw, alignRaw] = raw.split('-');
  const side = ['top', 'bottom', 'left', 'right'].includes(sideRaw) ? sideRaw : 'bottom';
  const align = ['start', 'center', 'end'].includes(alignRaw) ? alignRaw : 'start';
  return { side, align };
}

function computeAnchoredPosition({ anchorRect, boxWidth, boxHeight, bounds, prefer, offset, margin }) {
  const { side, align } = parsePrefer(prefer);
  const minLeft = bounds.left + margin;
  const maxLeft = Math.max(minLeft, bounds.right - margin - boxWidth);
  const minTop = bounds.top + margin;
  const maxTop = Math.max(minTop, bounds.bottom - margin - boxHeight);

  let resolvedSide = side;
  let flipped = false;

  const spaceTop = anchorRect.top - (bounds.top + margin);
  const spaceBottom = bounds.bottom - margin - anchorRect.bottom;
  const spaceLeft = anchorRect.left - (bounds.left + margin);
  const spaceRight = bounds.right - margin - anchorRect.right;

  if (side === 'bottom' && spaceBottom < boxHeight + offset && spaceTop > spaceBottom) {
    resolvedSide = 'top';
    flipped = true;
  } else if (side === 'top' && spaceTop < boxHeight + offset && spaceBottom > spaceTop) {
    resolvedSide = 'bottom';
    flipped = true;
  } else if (side === 'right' && spaceRight < boxWidth + offset && spaceLeft > spaceRight) {
    resolvedSide = 'left';
    flipped = true;
  } else if (side === 'left' && spaceLeft < boxWidth + offset && spaceRight > spaceLeft) {
    resolvedSide = 'right';
    flipped = true;
  }

  let rawLeft = minLeft;
  let rawTop = minTop;

  if (resolvedSide === 'bottom' || resolvedSide === 'top') {
    rawTop = resolvedSide === 'bottom' ? anchorRect.bottom + offset : anchorRect.top - offset - boxHeight;
    if (align === 'end') {
      rawLeft = anchorRect.right - boxWidth;
    } else if (align === 'center') {
      rawLeft = anchorRect.left + (anchorRect.width - boxWidth) / 2;
    } else {
      rawLeft = anchorRect.left;
    }
  } else {
    rawLeft = resolvedSide === 'right' ? anchorRect.right + offset : anchorRect.left - offset - boxWidth;
    if (align === 'end') {
      rawTop = anchorRect.bottom - boxHeight;
    } else if (align === 'center') {
      rawTop = anchorRect.top + (anchorRect.height - boxHeight) / 2;
    } else {
      rawTop = anchorRect.top;
    }
  }

  const left = clamp(rawLeft, minLeft, maxLeft);
  const top = clamp(rawTop, minTop, maxTop);
  const shifted = Math.abs(left - rawLeft) > 0.5 || Math.abs(top - rawTop) > 0.5;

  return {
    left: Math.round(left),
    top: Math.round(top),
    resolvedSide,
    flipped,
    shifted,
  };
}

function createPlacementEngine(doc, win, { surfaceGeometry = null, uiAnchors = {} } = {}) {
  function resolveAnchorElement(spec) {
    if (!spec || typeof spec !== 'object') return null;
    if (spec.anchorEl && typeof spec.anchorEl.getBoundingClientRect === 'function') {
      return spec.anchorEl;
    }
    if (typeof spec.anchorKey === 'string' && spec.anchorKey && uiAnchors && Array.isArray(uiAnchors[spec.anchorKey])) {
      const sels = uiAnchors[spec.anchorKey];
      for (let i = 0; i < sels.length; i += 1) {
        try {
          const el = doc && typeof doc.querySelector === 'function' ? doc.querySelector(sels[i]) : null;
          if (el && typeof el.getBoundingClientRect === 'function') return el;
        } catch (_e) {}
      }
    }
    return null;
  }

  function getSurfaceRect(spec, anchorEl) {
    if (surfaceGeometry && typeof surfaceGeometry.getSurfaceBounds === 'function') {
      const surfaceArg = spec && typeof spec.surface === 'string' && spec.surface ? spec.surface : 'auto';
      const b = surfaceGeometry.getSurfaceBounds(anchorEl ? { surface: surfaceArg, anchorEl } : surfaceArg);
      if (b && b.viewport && b.viewport.width > 0 && b.viewport.height > 0) {
        return b;
      }
    }
    const vw = toFiniteNumber(win && win.innerWidth, 1280) || 1280;
    const vh = toFiniteNumber(win && win.innerHeight, 800) || 800;
    return {
      surfaceId: 'viewport',
      left: 0,
      top: 0,
      right: vw,
      bottom: vh,
      width: vw,
      height: vh,
      centerX: vw / 2,
      centerY: vh / 2,
      viewport: { width: vw, height: vh },
    };
  }

  function computePlacement(spec = {}, overlaySize = {}) {
    const requestedZone = typeof spec.zone === 'string' ? spec.zone.trim().toLowerCase() : 'surface-center';
    const margin = Math.max(0, toFiniteNumber(spec.margin, DEFAULT_VIEWPORT_MARGIN_PX));
    const offset = Math.max(0, toFiniteNumber(spec.offset, DEFAULT_OFFSET_PX));
    const mobileBp = Math.max(0, toFiniteNumber(spec.mobileBreakpointPx, DEFAULT_MOBILE_BREAKPOINT_PX));
    const anchorEl = resolveAnchorElement(spec);
    const bounds = getSurfaceRect(spec, anchorEl);
    const vw = bounds.viewport.width;
    const rawVh = bounds.viewport.height;
    const vvHeight =
      win && win.visualViewport && Number.isFinite(Number(win.visualViewport.height)) && Number(win.visualViewport.height) > 0
        ? Number(win.visualViewport.height)
        : 0;
    const effectiveVh = vvHeight > 0 && rawVh > 0 ? Math.min(rawVh, vvHeight) : vvHeight || rawVh;
    const boundedBottom =
      bounds.bottom > 0 && effectiveVh > 0 ? Math.min(bounds.bottom, effectiveVh) : effectiveVh || bounds.bottom;
    const safeBottom =
      effectiveVh > 0 && boundedBottom - bounds.top < Math.min(180, effectiveVh * 0.35)
        ? effectiveVh
        : boundedBottom;
    const minSafeTop = Math.ceil(bounds.top + margin);
    const maxSafeBottom = Math.floor(safeBottom - margin);
    const surfaceSpanH = Math.max(120, maxSafeBottom - minSafeTop);

    const maxW = Math.max(200, Math.min(toFiniteNumber(spec.maxWidth, vw - margin * 2), vw - margin * 2));
    const maxH = Math.max(120, Math.min(toFiniteNumber(spec.maxHeight, surfaceSpanH), surfaceSpanH));
    const explicitW = Number.isFinite(Number(spec.width)) && Number(spec.width) > 0 ? Number(spec.width) : null;
    const explicitH = Number.isFinite(Number(spec.height)) && Number(spec.height) > 0 ? Number(spec.height) : null;
    const boxWidth = Math.min(maxW, Math.max(160, explicitW || toFiniteNumber(overlaySize.width, 320)));
    const boxHeight = Math.min(maxH, Math.max(80, explicitH || toFiniteNumber(overlaySize.height, 220)));

    // Responsive mobile bottom-sheet auto-switch
    const isMobileViewport = vw > 0 && vw <= mobileBp && spec.disableMobileSheet !== true;
    if (requestedZone === 'sheet' || (isMobileViewport && (requestedZone === 'anchor' || requestedZone === 'corner' || requestedZone === 'drawer'))) {
      return Object.freeze({
        zone: 'sheet',
        requestedZone,
        autoMobileSheet: requestedZone !== 'sheet',
        surfaceId: bounds.surfaceId,
        left: 0,
        right: 0,
        bottom: 0,
        top: null,
        width: vw,
        maxWidth: vw,
        maxHeight: Math.max(120, Math.round(effectiveVh * 0.85)),
        flipped: false,
        shifted: false,
      });
    }

    if (requestedZone === 'drawer') {
      const side = spec.side === 'left' ? 'left' : 'right';
      const drawerWidth = Math.min(Math.max(260, toFiniteNumber(spec.width, 380)), Math.max(260, vw - 24));
      return Object.freeze({
        zone: 'drawer',
        requestedZone,
        autoMobileSheet: false,
        side,
        surfaceId: bounds.surfaceId,
        left: side === 'left' ? Math.round(bounds.left) : Math.round(bounds.right - drawerWidth),
        top: Math.round(bounds.top),
        width: Math.round(drawerWidth),
        height: Math.round(bounds.height),
        maxWidth: Math.round(drawerWidth),
        maxHeight: Math.round(bounds.height),
        flipped: false,
        shifted: false,
      });
    }

    if (requestedZone === 'corner') {
      const corner = typeof spec.corner === 'string' ? spec.corner.toLowerCase() : 'bottom-right';
      const isLeft = corner.includes('left');
      const isTop = corner.includes('top');
      const left = isLeft ? bounds.left + margin : bounds.right - margin - boxWidth;
      const top = isTop ? bounds.top + margin : bounds.bottom - margin - boxHeight;
      return Object.freeze({
        zone: 'corner',
        requestedZone,
        autoMobileSheet: false,
        corner,
        surfaceId: bounds.surfaceId,
        left: Math.round(clamp(left, bounds.left + margin, bounds.right - margin - boxWidth)),
        top: Math.round(clamp(top, bounds.top + margin, bounds.bottom - margin - boxHeight)),
        maxWidth: Math.round(maxW),
        maxHeight: Math.round(maxH),
        flipped: false,
        shifted: false,
      });
    }

    if (requestedZone === 'anchor') {
      let rect = null;
      if (anchorEl) {
        try {
          rect = anchorEl.getBoundingClientRect();
        } catch (_e) {}
      } else if (spec.anchorRect && typeof spec.anchorRect === 'object') {
        rect = spec.anchorRect;
      }
      if (
        rect &&
        Number.isFinite(Number(rect.left)) &&
        Number.isFinite(Number(rect.top))
      ) {
        const anchorRect = {
          left: Number(rect.left),
          top: Number(rect.top),
          width: Math.max(0, Number(rect.width) || 0),
          height: Math.max(0, Number(rect.height) || 0),
          right: Number.isFinite(Number(rect.right)) ? Number(rect.right) : Number(rect.left) + (Math.max(0, Number(rect.width) || 0)),
          bottom: Number.isFinite(Number(rect.bottom)) ? Number(rect.bottom) : Number(rect.top) + (Math.max(0, Number(rect.height) || 0)),
        };
        const pos = computeAnchoredPosition({
          anchorRect,
          boxWidth,
          boxHeight,
          bounds,
          prefer: spec.prefer,
          offset,
          margin,
        });
        return Object.freeze({
          zone: 'anchor',
          requestedZone,
          autoMobileSheet: false,
          surfaceId: bounds.surfaceId,
          left: pos.left,
          top: pos.top,
          width: explicitW ? Math.round(boxWidth) : undefined,
          resolvedSide: pos.resolvedSide,
          flipped: pos.flipped,
          shifted: pos.shifted,
          maxWidth: Math.round(maxW),
          maxHeight: Math.round(maxH),
        });
      }
    }

    // Default: surface-center
    const minLeft = Math.max(margin, Math.min(bounds.left + margin, Math.max(margin, vw - margin - boxWidth)));
    const maxLeft = Math.max(minLeft, Math.min(bounds.right, vw) - margin - boxWidth);
    const centerLeft = clamp(bounds.centerX - boxWidth / 2, minLeft, maxLeft);
    const effectiveCenterY = bounds.top + (safeBottom - bounds.top) / 2;
    const centerTop = Math.floor(
      clamp(effectiveCenterY - boxHeight / 2, minSafeTop, Math.max(minSafeTop, maxSafeBottom - boxHeight))
    );
    return Object.freeze({
      zone: 'surface-center',
      requestedZone,
      autoMobileSheet: false,
      surfaceId: bounds.surfaceId,
      left: Math.round(centerLeft),
      top: centerTop,
      width: explicitW ? Math.round(boxWidth) : undefined,
      maxWidth: Math.round(maxW),
      maxHeight: Math.floor(maxH),
      safeBottom: maxSafeBottom,
      flipped: false,
      shifted: false,
    });
  }

  function applyPlacementStyles(el, placement) {
    if (!el || !el.style || !placement) return placement;
    el.style.position = 'fixed';
    el.style.margin = '0';
    el.setAttribute('data-addon-host-placement-zone', placement.zone);
    if (placement.zone === 'sheet') {
      el.style.left = '0px';
      el.style.right = '0px';
      el.style.bottom = '0px';
      el.style.top = 'auto';
      el.style.width = '100vw';
      el.style.maxWidth = '100vw';
      el.style.maxHeight = `${placement.maxHeight}px`;
    } else {
      el.style.left = `${placement.left}px`;
      el.style.top = `${placement.top}px`;
      el.style.right = 'auto';
      el.style.bottom = 'auto';
      if (placement.width) {
        el.style.width = `${placement.width}px`;
      }
      if (placement.zone === 'drawer' && placement.height) {
        el.style.height = `${placement.height}px`;
      }
      el.style.maxWidth = `${placement.maxWidth}px`;
      el.style.maxHeight = `${placement.maxHeight}px`;
    }
    if (typeof el.style.setProperty === 'function') {
      el.style.setProperty('--ag-overlay-max-height', `${placement.maxHeight}px`);
    }
    return placement;
  }

  function trackElementPlacement(el, spec = {}, onUpdate = null) {
    let disposed = false;
    let syncing = false;
    let resizeObserver = null;
    let rafId = null;

    const sync = () => {
      if (disposed || syncing) return null;
      syncing = true;
      try {
        let measured = {};
        try {
          if (el && typeof el.getBoundingClientRect === 'function') {
            const r = el.getBoundingClientRect();
            if (r && r.width > 0 && r.height > 0) {
              measured = { width: r.width, height: r.height };
            }
          }
        } catch (_e) {}
        let placement = computePlacement(spec, measured);
        applyPlacementStyles(el, placement);
        if (placement.zone === 'surface-center' && el && typeof el.getBoundingClientRect === 'function') {
          try {
            const postRect = el.getBoundingClientRect();
            const safeMaxBottom = Number.isFinite(placement.safeBottom) ? placement.safeBottom : null;
            const heightShifted = postRect && postRect.height > 0 && Math.abs(postRect.height - (measured.height || 0)) > 0.5;
            const bottomOverflow = safeMaxBottom !== null && postRect && postRect.bottom > safeMaxBottom;
            if (heightShifted || bottomOverflow) {
              placement = computePlacement(spec, { width: postRect.width, height: postRect.height });
              applyPlacementStyles(el, placement);
            }
          } catch (_e) {}
        }
        if (typeof onUpdate === 'function') {
          try {
            onUpdate(placement);
          } catch (_e) {}
        }
        return placement;
      } finally {
        syncing = false;
      }
    };

    const initial = sync();
    if (win && typeof win.addEventListener === 'function') {
      win.addEventListener('resize', sync);
      win.addEventListener('scroll', sync, true);
    }
    if (win && win.visualViewport && typeof win.visualViewport.addEventListener === 'function') {
      try {
        win.visualViewport.addEventListener('resize', sync);
      } catch (_e) {}
    }

    const RO = (win && win.ResizeObserver) || (typeof ResizeObserver !== 'undefined' ? ResizeObserver : null);
    if (typeof RO === 'function' && el) {
      try {
        resizeObserver = new RO(() => {
          if (!disposed && !syncing) sync();
        });
        resizeObserver.observe(el);
        const inner = el.firstElementChild || (el.childNodes && el.childNodes[0]);
        if (inner && inner !== el && inner.nodeType === 1) {
          resizeObserver.observe(inner);
        }
      } catch (_e) {
        resizeObserver = null;
      }
    }

    if (win && typeof win.requestAnimationFrame === 'function') {
      try {
        rafId = win.requestAnimationFrame(() => {
          rafId = null;
          if (!disposed) sync();
        });
      } catch (_e) {
        rafId = null;
      }
    }

    return Object.freeze({
      initial,
      reposition: sync,
      dispose() {
        if (disposed) return;
        disposed = true;
        if (rafId !== null && win && typeof win.cancelAnimationFrame === 'function') {
          try {
            win.cancelAnimationFrame(rafId);
          } catch (_e) {}
          rafId = null;
        }
        if (resizeObserver && typeof resizeObserver.disconnect === 'function') {
          try {
            resizeObserver.disconnect();
          } catch (_e) {}
          resizeObserver = null;
        }
        if (win && typeof win.removeEventListener === 'function') {
          try {
            win.removeEventListener('resize', sync);
            win.removeEventListener('scroll', sync, true);
          } catch (_e) {}
        }
        if (win && win.visualViewport && typeof win.visualViewport.removeEventListener === 'function') {
          try {
            win.visualViewport.removeEventListener('resize', sync);
          } catch (_e) {}
        }
      },
    });
  }

  return Object.freeze({
    computePlacement,
    applyPlacementStyles,
    trackElementPlacement,
  });
}

module.exports = {
  DEFAULT_OFFSET_PX,
  DEFAULT_VIEWPORT_MARGIN_PX,
  DEFAULT_MOBILE_BREAKPOINT_PX,
  createPlacementEngine,
};

  },
  "./modal-portal.js": function(module, exports, require) {
'use strict';

/**
 * Host Modal & Popover Portal Stack (FV4 / P1-5 / Option B2 / T-C).
 *
 * - Validates `openModal` slot kind is strictly `'modal'` or `'overlay'` (FV4 fix).
 * - Uses native `<dialog>.showModal()` + `popover="manual"` when available (with safe
 *   degradation for lightweight unit-test DOM mocks).
 * - Capture-phase `Escape` keydown listener + `<dialog>` `cancel` `preventDefault()` LIFO stack
 *   (empirically verified on Electron 45.4.1 `sendInputEvent('Escape')` in P1-5!).
 * - Option B2 `bodyEl`: `<div class="addon-host-slot-root">` inside `ShadowRoot` when `shadow !== false`.
 * - Applies `titleBarOverlay` safe top inset (`env(titlebar-area-height, 36px)`).
 * - Emits `onPortalClaimChange(claimId, active)` ONLY on stack `0 -> 1` and `1 -> 0` transitions.
 */

// Capture Array primordials at module load so World 998 Array.prototype tampering cannot crash portal cleanup.
const _ArrayIsArray = Array.isArray;
const _ArrayPush = Function.prototype.call.bind(Array.prototype.push);
const _ArraySplice = Function.prototype.call.bind(Array.prototype.splice);

function isEventInsideElements(ev, elements) {
  if (!ev || !Array.isArray(elements) || elements.length === 0) return false;
  const path = typeof ev.composedPath === 'function' ? ev.composedPath() : [ev.target];
  for (let i = 0; i < path.length; i++) {
    const node = path[i];
    if (!node) continue;
    for (let j = 0; j < elements.length; j++) {
      const target = elements[j];
      if (!target) continue;
      if (node === target) return true;
      if (typeof target.contains === 'function' && target.contains(node)) return true;
    }
  }
  return false;
}

function createModalPortal(
  doc,
  win,
  { extraNoTranslateAttributes = [], styleManager = null, surfaceGeometry = null, onPortalClaimChange = () => {} } = {}
) {
  const stack = []; // LIFO: { id, kind: 'modal'|'popover', pluginId, slotId, el, bodyEl, shadowRoot, prevFocus, ignoreOutsideClickEls, onClose }
  let seq = 0;
  let globalListenersInstalled = false;
  let portalClaimActive = false;

  function notifyPortalState(_prevCount, nextCount) {
    const nextActive = nextCount > 0;
    if (nextActive === portalClaimActive) return;
    portalClaimActive = nextActive;
    try {
      onPortalClaimChange('host-modal-portal-stack', nextActive);
    } catch (_e) {}
  }

  function isNestedInside(parentEl, childEl) {
    if (!parentEl || !childEl || parentEl === childEl) return false;
    if (childEl.parentNode === parentEl) return true;
    if (typeof parentEl.contains === 'function') {
      try {
        return Boolean(parentEl.contains(childEl));
      } catch (_e) {}
    }
    let cur = childEl.parentNode;
    let guard = 0;
    while (cur && guard < 64) {
      guard++;
      if (cur === parentEl) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  function stackIndexOf(target) {
    for (let i = 0; i < stack.length; i += 1) {
      if (stack[i] === target) return i;
    }
    return -1;
  }

  function closeEntry(entry) {
    const idx = stackIndexOf(entry);
    if (idx === -1) return false;
    // NB-4: Mark closing before cascading so any popover opened inside a child onClose() will not mount into this dying <dialog>
    entry.closing = true;
    const prevCount = stack.length;

    // F2 / World 998: Index-based reverse snapshot avoids Array.prototype.toReversed/Symbol.iterator tampering
    const snapshot = [];
    for (let i = stack.length - 1; i >= 0; i -= 1) {
      snapshot[snapshot.length] = stack[i];
    }
    for (let i = 0; i < snapshot.length; i += 1) {
      const candidate = snapshot[i];
      if (candidate && candidate !== entry && stackIndexOf(candidate) !== -1 && isNestedInside(entry.el, candidate.el)) {
        closeEntry(candidate);
      }
    }

    const curIdx = stackIndexOf(entry);
    if (curIdx === -1) return true;
    _ArraySplice(stack, curIdx, 1);

    if (entry.shadowRoot && styleManager) {
      styleManager.unregisterShadowRoot(entry.pluginId, entry.slotId, entry.shadowRoot);
    }
    if (typeof entry.onResizeCleanup === 'function') {
      try {
        entry.onResizeCleanup();
      } catch (_e) {}
      entry.onResizeCleanup = null;
    }
    try {
      if (entry.kind === 'modal' && typeof entry.el.close === 'function' && entry.el.open) {
        entry.el.close();
      } else if (entry.kind === 'popover' && typeof entry.el.hidePopover === 'function') {
        entry.el.hidePopover();
      }
    } catch (_e) {}

    if (entry.el && entry.el.parentNode && typeof entry.el.parentNode.removeChild === 'function') {
      try {
        entry.el.parentNode.removeChild(entry.el);
      } catch (_e) {}
    }
    if (entry.prevFocus && typeof entry.prevFocus.focus === 'function') {
      try {
        entry.prevFocus.focus();
      } catch (_e) {}
    }
    if (typeof entry.onClose === 'function') {
      try {
        entry.onClose();
      } catch (_e) {}
    }
    notifyPortalState(prevCount, stack.length);
    return true;
  }

  function closeTop() {
    if (stack.length === 0) return false;
    return closeEntry(stack[stack.length - 1]);
  }

  function ensureGlobalListeners() {
    if (globalListenersInstalled) return;
    globalListenersInstalled = true;

    if (win && typeof win.addEventListener === 'function') {
      // Capture-phase Escape intercepts BEFORE Chromium CloseWatcher closes underlying <dialog> (P1-5)
      win.addEventListener(
        'keydown',
        (ev) => {
          if (!ev || ev.key !== 'Escape' || stack.length === 0) return;
          // R-6c: Do not intercept CJK IME composition cancellation or already-handled Escape events
          if (ev.isComposing || ev.keyCode === 229 || ev.defaultPrevented) return;
          if (typeof ev.preventDefault === 'function') ev.preventDefault();
          if (typeof ev.stopImmediatePropagation === 'function') ev.stopImmediatePropagation();
          closeTop();
        },
        true
      );
    }

    if (doc && typeof doc.addEventListener === 'function') {
      doc.addEventListener(
        'pointerdown',
        (ev) => {
          if (stack.length === 0) return;
          const top = stack[stack.length - 1];
          if (top.kind !== 'popover') return;
          const ignoreEls = [top.el];
          const extraIgnore = _ArrayIsArray(top.ignoreOutsideClickEls) ? top.ignoreOutsideClickEls : [];
          for (let i = 0; i < extraIgnore.length; i += 1) {
            ignoreEls[ignoreEls.length] = extraIgnore[i];
          }
          if (isEventInsideElements(ev, ignoreEls)) {
            return;
          }
          closeEntry(top);
        },
        true
      );
    }
  }

  function findSlotDef(pluginMeta, slotId) {
    const slots = Array.isArray(pluginMeta && pluginMeta.uiSlots) ? pluginMeta.uiSlots : [];
    return slots.find((s) => s && s.slotId === slotId) || null;
  }

  function createSurfaceBody(el, pluginMeta, slotId, useShadow) {
    if (useShadow) {
      // WHATWG DOM: <dialog> cannot call attachShadow() directly; attach open ShadowRoot to an inner host <div>.
      const shadowHost =
        String(el.tagName || '').toLowerCase() === 'dialog'
          ? (() => {
              const wrap = doc.createElement('div');
              wrap.className = 'addon-host-modal-shadow-host';
              wrap.setAttribute('data-addon-host-owner', pluginMeta.pluginId);
              wrap.setAttribute('data-addon-host-slot', slotId);
              el.appendChild(wrap);
              return wrap;
            })()
          : el;
      if (typeof shadowHost.attachShadow === 'function') {
        const sr = shadowHost.attachShadow({ mode: 'open' });
        const inner = doc.createElement('div');
        inner.className = 'addon-host-slot-root';
        inner.setAttribute('data-addon-host-owner', pluginMeta.pluginId);
        inner.setAttribute('data-addon-host-slot', slotId);
        if (typeof sr.appendChild === 'function') sr.appendChild(inner);
        if (styleManager) styleManager.registerShadowRoot(pluginMeta.pluginId, slotId, sr);
        return { bodyEl: inner, shadowRoot: sr };
      }
    }
    return { bodyEl: el, shadowRoot: null };
  }

  function resolveUseShadow(pluginMeta, slotDef, opts = {}) {
    // R-6a: Match slot-manager.js shadow guard — restricted v2 plugins cannot downgrade shadow: true to false
    return typeof opts.shadow === 'boolean' && (opts.shadow === true || pluginMeta.trustLevel === 'trusted' || !slotDef.shadow)
      ? opts.shadow
      : Boolean(slotDef.shadow);
  }

  function openModal(pluginMeta, slotId, opts = {}) {
    const slotDef = findSlotDef(pluginMeta, slotId);
    if (!slotDef) {
      throw new Error(`ERR_UNDECLARED_SLOT:${pluginMeta.pluginId}:${slotId}`);
    }
    if (slotDef.slot !== 'modal' && slotDef.slot !== 'overlay') {
      throw new Error(`ERR_INVALID_MODAL_SLOT_KIND:${slotDef.slot}`);
    }

    ensureGlobalListeners();
    const prevCount = stack.length;
    const prevFocus = doc.activeElement || null;
    const dlg = doc.createElement('dialog');
    dlg.setAttribute('data-addon-host-modal-dialog', '1');
    dlg.setAttribute('data-addon-host-owner', pluginMeta.pluginId);
    dlg.setAttribute('data-addon-host-slot', slotId);
    dlg.setAttribute('role', 'dialog');
    dlg.setAttribute('aria-modal', 'true');
    dlg.setAttribute('translate', 'no');
    dlg.setAttribute('data-addon-host-no-translate', 'true');
    for (let i = 0; i < extraNoTranslateAttributes.length; i++) {
      dlg.setAttribute(extraNoTranslateAttributes[i], 'true');
    }
    if (dlg.style) {
      // Center <dialog> inside the safe viewport region below the titlebar even under app CSS resets (* { margin: 0 }).
      dlg.style.position = 'fixed';
      dlg.style.inset = '0';
      dlg.style.top = '36px';
      dlg.style.top = 'max(env(titlebar-area-height, 36px), 36px)';
      dlg.style.right = '0';
      dlg.style.bottom = '0';
      dlg.style.left = '0';
      dlg.style.margin = 'auto';
      dlg.style.width = 'fit-content';
      dlg.style.height = 'fit-content';
      dlg.style.maxWidth = 'calc(100vw - 24px)';
      dlg.style.maxHeight = 'calc(100vh - 56px)';
      dlg.style.maxHeight = 'calc(100dvh - 56px - env(safe-area-inset-bottom, 0px))';
      dlg.style.zIndex = String(2147483000 + stack.length + 1);
    }

    const useShadow = resolveUseShadow(pluginMeta, slotDef, opts);
    const { bodyEl, shadowRoot } = createSurfaceBody(dlg, pluginMeta, slotId, useShadow);

    const hostBody = doc.body || doc.documentElement;
    hostBody.appendChild(dlg);

    const requestedSurface =
      typeof opts.surface === 'string' && opts.surface.trim()
        ? opts.surface.trim()
        : opts.align === 'surface'
          ? 'auto'
          : null;

    const applySurfaceBounds = (targetSurface, anchorEl = null) => {
      if (!surfaceGeometry || typeof surfaceGeometry.getSurfaceBounds !== 'function') {
        return null;
      }
      const queryArg = anchorEl ? { surface: targetSurface || 'auto', anchorEl } : targetSurface || 'auto';
      const bounds = surfaceGeometry.getSurfaceBounds(queryArg);
      if (bounds && dlg.style) {
        dlg.setAttribute('data-addon-host-modal-surface', bounds.surfaceId);
        if (typeof bounds.source === 'string' && bounds.source) {
          dlg.setAttribute('data-addon-host-modal-surface-source', bounds.source);
        }
        dlg.setAttribute('data-addon-host-modal-surface-matched', bounds.matched ? 'true' : 'false');
        if (bounds.viewport && bounds.viewport.width > 0 && bounds.viewport.height > 0) {
          dlg.style.position = 'fixed';
          dlg.style.inset = '';
          dlg.style.left = `${bounds.insetLeft}px`;
          dlg.style.top = `${bounds.insetTop}px`;
          dlg.style.right = `${bounds.insetRight}px`;
          dlg.style.bottom = `${bounds.insetBottom}px`;
          dlg.style.margin = 'auto';
          dlg.style.maxWidth = `${Math.max(120, Math.floor(bounds.width - 24))}px`;
          dlg.style.maxHeight = `${Math.max(120, Math.floor(bounds.height - 24))}px`;
        }
      }
      return bounds;
    };

    const entry = {
      id: `modal-${++seq}`,
      kind: 'modal',
      pluginId: pluginMeta.pluginId,
      slotId,
      el: dlg,
      bodyEl,
      shadowRoot,
      prevFocus,
      surfaceTarget: requestedSurface,
      anchorEl: opts.anchorEl && typeof opts.anchorEl === 'object' ? opts.anchorEl : null,
      onResizeCleanup: null,
      ignoreOutsideClickEls: Array.isArray(opts.ignoreOutsideClickEls) ? opts.ignoreOutsideClickEls : [],
      onClose: opts.onClose || null,
    };

    if (requestedSurface && surfaceGeometry) {
      applySurfaceBounds(requestedSurface, entry.anchorEl);
      if (win && typeof win.addEventListener === 'function') {
        const handleResize = () => {
          if (entry.closing || stackIndexOf(entry) === -1) return;
          applySurfaceBounds(entry.surfaceTarget, entry.anchorEl);
        };
        win.addEventListener('resize', handleResize);
        entry.onResizeCleanup = () => {
          if (typeof win.removeEventListener === 'function') {
            win.removeEventListener('resize', handleResize);
          }
        };
      }
    }

    if (typeof dlg.addEventListener === 'function') {
      dlg.addEventListener('cancel', (ev) => {
        if (ev && ev.cancelable && typeof ev.preventDefault === 'function') {
          ev.preventDefault();
        }
        closeTop();
      });
      // R-6b: Sync stack if <dialog> is closed programmatically or via <form method="dialog">
      dlg.addEventListener('close', () => {
        closeEntry(entry);
      });
    }

    _ArrayPush(stack, entry);
    if (typeof dlg.showModal === 'function') {
      try {
        dlg.showModal();
      } catch (_e) {}
    }
    notifyPortalState(prevCount, stack.length);

    return Object.freeze({
      id: entry.id,
      element: dlg,
      bodyEl,
      close: () => closeEntry(entry),
      reposition: (nextSurface) => {
        if (entry.closing || stackIndexOf(entry) === -1) return null;
        if (typeof nextSurface === 'string' && nextSurface.trim()) {
          entry.surfaceTarget = nextSurface.trim();
        } else if (nextSurface && typeof nextSurface === 'object') {
          if (typeof nextSurface.surface === 'string' && nextSurface.surface.trim()) {
            entry.surfaceTarget = nextSurface.surface.trim();
          }
          if (nextSurface.anchorEl !== undefined) {
            entry.anchorEl = nextSurface.anchorEl && typeof nextSurface.anchorEl === 'object' ? nextSurface.anchorEl : null;
          }
        } else if (!entry.surfaceTarget) {
          entry.surfaceTarget = 'auto';
        }
        return applySurfaceBounds(entry.surfaceTarget, entry.anchorEl);
      },
    });
  }

  function openPopover(pluginMeta, slotId, opts = {}) {
    const slotDef = findSlotDef(pluginMeta, slotId);
    if (!slotDef) {
      throw new Error(`ERR_UNDECLARED_SLOT:${pluginMeta.pluginId}:${slotId}`);
    }
    if (slotDef.slot !== 'overlay' && slotDef.slot !== 'modal') {
      throw new Error(`ERR_INVALID_POPOVER_SLOT_KIND:${slotDef.slot}`);
    }

    ensureGlobalListeners();
    const prevCount = stack.length;
    const prevFocus = doc.activeElement || null;
    const pop = doc.createElement('div');
    pop.setAttribute('popover', 'manual');
    pop.setAttribute('data-addon-host-popover', '1');
    pop.setAttribute('data-addon-host-owner', pluginMeta.pluginId);
    pop.setAttribute('data-addon-host-slot', slotId);
    pop.setAttribute('role', 'dialog');
    pop.setAttribute('translate', 'no');
    pop.setAttribute('data-addon-host-no-translate', 'true');
    for (let i = 0; i < extraNoTranslateAttributes.length; i++) {
      pop.setAttribute(extraNoTranslateAttributes[i], 'true');
    }
    if (pop.style) {
      pop.style.zIndex = String(2147483000 + stack.length + 1);
    }

    const useShadow = resolveUseShadow(pluginMeta, slotDef, opts);
    const { bodyEl, shadowRoot } = createSurfaceBody(pop, pluginMeta, slotId, useShadow);

    // R-2 + NB-4: Mount inside topmost non-closing connected modal <dialog> when active
    let mountParent = doc.body || doc.documentElement;
    for (let i = stack.length - 1; i >= 0; i--) {
      if (stack[i].kind === 'modal' && !stack[i].closing && stack[i].el && stack[i].el.isConnected !== false) {
        mountParent = stack[i].el;
        break;
      }
    }
    mountParent.appendChild(pop);

    const entry = {
      id: `popover-${++seq}`,
      kind: 'popover',
      pluginId: pluginMeta.pluginId,
      slotId,
      el: pop,
      bodyEl,
      shadowRoot,
      prevFocus,
      ignoreOutsideClickEls: Array.isArray(opts.ignoreOutsideClickEls) ? opts.ignoreOutsideClickEls : [],
      onClose: opts.onClose || null,
    };

    if (typeof pop.addEventListener === 'function') {
      // R-6b: Sync stack if popover is hidden externally via hidePopover()
      pop.addEventListener('toggle', (ev) => {
        if (ev && ev.newState === 'closed') {
          closeEntry(entry);
        }
      });
    }

    _ArrayPush(stack, entry);
    if (typeof pop.showPopover === 'function') {
      try {
        pop.showPopover();
      } catch (_e) {}
    }
    notifyPortalState(prevCount, stack.length);

    return Object.freeze({
      id: entry.id,
      element: pop,
      bodyEl,
      close: () => closeEntry(entry),
    });
  }

  function disposePluginPortals(pluginId) {
    const snapshot = [];
    for (let i = 0; i < stack.length; i += 1) {
      snapshot[snapshot.length] = stack[i];
    }
    for (let i = 0; i < snapshot.length; i += 1) {
      const entry = snapshot[i];
      if (entry && entry.pluginId === pluginId) {
        closeEntry(entry);
      }
    }
  }

  return Object.freeze({
    openModal,
    openPopover,
    closeTop,
    disposePluginPortals,
    getStackSize: () => stack.length,
  });
}

module.exports = {
  createModalPortal,
};

  },
  "./region-observer.js": function(module, exports, require) {
'use strict';

/**
 * Throttled DOM Region & Mutation Batch Observer with automatic per-plugin disposal.
 */

const { isElementInsideIgnored } = require('./ignore-guard');

function isEditableElement(el) {
  if (!el || el.nodeType !== 1) return false;
  const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
  if (tag === 'TEXTAREA' || tag === 'INPUT') return true;
  if (el.isContentEditable === true) return true;
  if (typeof el.getAttribute === 'function') {
    const ce = el.getAttribute('contenteditable');
    if (ce !== null) {
      const norm = String(ce).trim().toLowerCase();
      if (norm === '' || norm === 'true' || norm === 'plaintext-only') return true;
    }
  }
  return false;
}

function isNodeInsideEditable(node) {
  let cur = node;
  let guard = 0;
  while (cur && guard < 128) {
    guard += 1;
    if (isEditableElement(cur)) return true;
    cur = cur.parentNode || cur.host || null;
  }
  return false;
}

function createRegionObserver(doc, win, { extraNoTranslateAttributes = [] } = {}) {
  const observersByPlugin = new Map(); // pluginId -> Set<{ disconnect }>
  const sharedRegionEntries = new Set();
  let sharedRegionObserver = null;
  let sharedRegionTarget = null;

  function ensureSharedRegionObserver() {
    const MutationObs = (win && win.MutationObserver) || globalThis.MutationObserver;
    const root = doc && (doc.body || doc.documentElement);
    if (typeof MutationObs !== 'function' || !root) return;
    if (sharedRegionObserver && sharedRegionTarget === root) return;
    if (sharedRegionObserver && typeof sharedRegionObserver.disconnect === 'function') {
      try {
        sharedRegionObserver.disconnect();
      } catch (_e) {}
    }
    sharedRegionTarget = root;
    sharedRegionObserver = new MutationObs(() => {
      for (const entry of Array.from(sharedRegionEntries)) {
        entry.scheduleCheck();
      }
    });
    try {
      sharedRegionObserver.observe(root, { childList: true, subtree: true });
    } catch (_e) {}
  }

  function releaseSharedRegionObserverIfIdle() {
    if (sharedRegionEntries.size === 0 && sharedRegionObserver) {
      if (typeof sharedRegionObserver.disconnect === 'function') {
        try {
          sharedRegionObserver.disconnect();
        } catch (_e) {}
      }
      sharedRegionObserver = null;
      sharedRegionTarget = null;
    }
  }

  function trackHandle(pluginId, handle) {
    let set = observersByPlugin.get(pluginId);
    if (!set) {
      set = new Set();
      observersByPlugin.set(pluginId, set);
    }
    set.add(handle);
    return handle;
  }

  function untrackHandle(pluginId, handle) {
    const ownerSet = observersByPlugin.get(pluginId);
    if (ownerSet) ownerSet.delete(handle);
  }

  function observeRegion(pluginId, selector, callback, { debounceMs = 50 } = {}) {
    if (typeof callback !== 'function') throw new Error('ERR_OBSERVER_CALLBACK_REQUIRED');
    let timer = null;
    let disconnected = false;
    let lastMatch = null;

    const checkNow = () => {
      timer = null;
      if (disconnected) return;
      let el = null;
      try {
        el = typeof doc.querySelector === 'function' ? doc.querySelector(selector) : null;
      } catch (_e) {
        return;
      }
      if (el && el !== lastMatch) {
        lastMatch = el;
        try {
          callback(el);
        } catch (_err) {}
      } else if (!el) {
        lastMatch = null;
      }
    };

    checkNow();

    const entry = {
      scheduleCheck() {
        if (disconnected) return;
        if (timer) clearTimeout(timer);
        timer = setTimeout(checkNow, debounceMs);
      },
    };
    sharedRegionEntries.add(entry);
    ensureSharedRegionObserver();

    const handle = Object.freeze({
      disconnect() {
        disconnected = true;
        lastMatch = null;
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        sharedRegionEntries.delete(entry);
        releaseSharedRegionObserverIfIdle();
        untrackHandle(pluginId, handle);
      },
    });

    return trackHandle(pluginId, handle);
  }

  function observeMutations(
    pluginId,
    targetOrSelector,
    callback,
    {
      childList = true,
      subtree = true,
      attributes = false,
      attributeFilter = null,
      characterData = false,
      debounceMs = 16,
      maxPendingRecords = 1000,
      maxWaitMs = null,
      ignoreHostOwned = true,
      ignoreEditable = true,
      deferDuringComposition = true,
    } = {}
  ) {
    if (typeof callback !== 'function') throw new Error('ERR_OBSERVER_CALLBACK_REQUIRED');
    const MutationObs = (win && win.MutationObserver) || globalThis.MutationObserver;
    const effectiveMaxPending =
      Number.isFinite(Number(maxPendingRecords)) && Number(maxPendingRecords) >= 1
        ? Math.floor(Number(maxPendingRecords))
        : 1000;
    const effectiveMaxWaitMs =
      maxWaitMs !== null && maxWaitMs !== undefined && Number.isFinite(Number(maxWaitMs)) && Number(maxWaitMs) > 0
        ? Math.floor(Number(maxWaitMs))
        : debounceMs > 0
          ? Math.max(debounceMs * 4, 250)
          : 250;
    let targetEl = null;
    if (typeof targetOrSelector === 'string') {
      try {
        targetEl = doc && typeof doc.querySelector === 'function' ? doc.querySelector(targetOrSelector) : null;
      } catch (_e) {}
    } else if (targetOrSelector && typeof targetOrSelector === 'object') {
      targetEl = targetOrSelector;
    } else if (doc) {
      targetEl = doc.body || doc.documentElement || null;
    }

    let disconnected = false;
    let paused = false;
    let composing = false;
    let timer = null;
    let maxWaitTimer = null;
    let pending = [];

    const clearTimers = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (maxWaitTimer) {
        clearTimeout(maxWaitTimer);
        maxWaitTimer = null;
      }
    };

    const flush = (force = false) => {
      clearTimers();
      if (disconnected || paused || pending.length === 0) {
        pending = [];
        return;
      }
      if (composing && !force) {
        return;
      }
      const batch = pending;
      pending = [];
      try {
        callback(batch);
      } catch (_e) {}
    };

    const scheduleMaxWait = (force = false) => {
      if (!maxWaitTimer) {
        maxWaitTimer = setTimeout(() => flush(force), effectiveMaxWaitMs);
      }
    };

    const filterBatch = (records) => {
      if (!ignoreHostOwned && !ignoreEditable) {
        return Array.isArray(records) ? records.slice() : [];
      }
      const out = [];
      for (let i = 0; i < (records ? records.length : 0); i += 1) {
        const rec = records[i];
        const t = rec && rec.target;
        if (ignoreHostOwned && t && isElementInsideIgnored(t, { extraNoTranslateAttributes })) {
          continue;
        }
        if (ignoreEditable && t && isNodeInsideEditable(t)) {
          continue;
        }
        out.push(rec);
      }
      return out;
    };

    const onCompositionStart = () => {
      composing = true;
    };
    const onCompositionDone = () => {
      if (!composing) return;
      composing = false;
      if (!disconnected && !paused && pending.length > 0) {
        flush(false);
      }
    };
    let compositionListenersAttached = false;
    if (deferDuringComposition && doc && typeof doc.addEventListener === 'function') {
      doc.addEventListener('compositionstart', onCompositionStart, true);
      doc.addEventListener('compositionend', onCompositionDone, true);
      doc.addEventListener('compositioncancel', onCompositionDone, true);
      doc.addEventListener('blur', onCompositionDone, true);
      compositionListenersAttached = true;
    }

    let mo = null;
    if (typeof MutationObs === 'function' && targetEl) {
      mo = new MutationObs((records) => {
        if (disconnected || paused) return;
        const filtered = filterBatch(records);
        if (filtered.length === 0) return;
        for (let i = 0; i < filtered.length && pending.length < effectiveMaxPending; i += 1) {
          pending.push(filtered[i]);
        }
        if (composing) {
          scheduleMaxWait(true);
          return;
        }
        if (debounceMs <= 0 || pending.length >= effectiveMaxPending) {
          flush(false);
          return;
        }
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => flush(false), debounceMs);
        scheduleMaxWait(false);
      });
      const obsOpts = {
        childList: Boolean(childList),
        subtree: Boolean(subtree),
        attributes: Boolean(attributes),
        characterData: Boolean(characterData),
        ...(Array.isArray(attributeFilter) && attributeFilter.length > 0 ? { attributeFilter } : {}),
      };
      try {
        mo.observe(targetEl, obsOpts);
      } catch (_e) {}
    }

    const handle = Object.freeze({
      takeRecords() {
        return mo && typeof mo.takeRecords === 'function' ? mo.takeRecords() : [];
      },
      pauseWhile(fn) {
        if (typeof fn !== 'function') return undefined;
        paused = true;
        try {
          return fn();
        } finally {
          if (mo && typeof mo.takeRecords === 'function') {
            try {
              mo.takeRecords();
            } catch (_e) {}
          }
          clearTimers();
          pending = [];
          paused = false;
        }
      },
      disconnect() {
        disconnected = true;
        composing = false;
        pending = [];
        clearTimers();
        if (compositionListenersAttached && typeof doc.removeEventListener === 'function') {
          doc.removeEventListener('compositionstart', onCompositionStart, true);
          doc.removeEventListener('compositionend', onCompositionDone, true);
          doc.removeEventListener('compositioncancel', onCompositionDone, true);
          doc.removeEventListener('blur', onCompositionDone, true);
          compositionListenersAttached = false;
        }
        if (mo && typeof mo.disconnect === 'function') {
          try {
            mo.disconnect();
          } catch (_e) {}
        }
        untrackHandle(pluginId, handle);
      },
    });

    return trackHandle(pluginId, handle);
  }

  function disposePluginObservers(pluginId) {
    const set = observersByPlugin.get(pluginId);
    if (!set) return;
    for (const h of Array.from(set)) h.disconnect();
    observersByPlugin.delete(pluginId);
  }

  return Object.freeze({
    observeRegion,
    observeMutations,
    disposePluginObservers,
  });
}

module.exports = {
  isNodeInsideEditable,
  createRegionObserver,
};

  },
  "./settings-tab-coordinator.js": function(module, exports, require) {
'use strict';

/**
 * Fail-Open Settings Tab Coordinator with per-plugin cleanup.
 */

function createSettingsTabCoordinator() {
  const tabsByPlugin = new Map(); // pluginId -> Map<tabId, { tabId, label, onSelect }>

  function registerSettingsTab(pluginId, tabId, { label, onSelect } = {}) {
    if (!tabId || typeof tabId !== 'string') throw new Error('ERR_INVALID_TAB_ID');
    let map = tabsByPlugin.get(pluginId);
    if (!map) {
      map = new Map();
      tabsByPlugin.set(pluginId, map);
    }
    map.set(tabId, { tabId, label: String(label || tabId), onSelect: typeof onSelect === 'function' ? onSelect : null });
    return {
      unregister() {
        map.delete(tabId);
      },
    };
  }

  function listTabs() {
    const out = [];
    for (const [pluginId, map] of tabsByPlugin.entries()) {
      for (const tab of map.values()) {
        out.push({
          pluginId,
          tabId: tab.tabId,
          label: tab.label,
          selectable: typeof tab.onSelect === 'function',
        });
      }
    }
    return out;
  }

  function selectTab(pluginId, tabId) {
    if (typeof pluginId !== 'string' || !pluginId || typeof tabId !== 'string' || !tabId) {
      return { ok: false, reason: 'ERR_SETTINGS_TAB_NOT_FOUND' };
    }
    const map = tabsByPlugin.get(pluginId);
    const tab = map ? map.get(tabId) : null;
    if (!tab) {
      return { ok: false, reason: 'ERR_SETTINGS_TAB_NOT_FOUND' };
    }
    if (typeof tab.onSelect !== 'function') {
      return { ok: false, reason: 'ERR_SETTINGS_TAB_NOT_SELECTABLE' };
    }
    try {
      const result = tab.onSelect({ pluginId, tabId: tab.tabId, label: tab.label });
      return { ok: true, reason: null, result };
    } catch (err) {
      return {
        ok: false,
        reason: 'ERR_SETTINGS_TAB_SELECT_FAILED',
        error: err && err.message ? err.message : String(err),
      };
    }
  }

  function disposePluginTabs(pluginId) {
    tabsByPlugin.delete(pluginId);
  }

  return Object.freeze({
    registerSettingsTab,
    listTabs,
    selectTab,
    disposePluginTabs,
  });
}

module.exports = {
  createSettingsTabCoordinator,
};

  },
  "./theme-i18n.js": function(module, exports, require) {
'use strict';

/**
 * Vendor-neutral Theme & i18n Provider for AddonContextV3 (v3.0.0 — SOLID #0).
 *
 * - Provides semantic `--ag-*` CSS custom properties synced to dark/light mode.
 * - Detects active locale from `document.documentElement.lang` / `navigator.language`.
 * - Zero vendor literals, zero Node built-ins.
 */

const _ObjectFreeze = Object.freeze;
const _ObjectKeys = Object.keys;
const _DateNow = Date.now;
const _Number = Number;
const _NumberIsFinite = Number.isFinite;
const _String = String;
const _StringTrim = Function.prototype.call.bind(String.prototype.trim);
const _RegExpExec = Function.prototype.call.bind(RegExp.prototype.exec);
const _Set = Set;
const _SetAdd = Function.prototype.call.bind(Set.prototype.add);
const _SetDelete = Function.prototype.call.bind(Set.prototype.delete);
const _SetClear = Function.prototype.call.bind(Set.prototype.clear);
const _SetForEach = Function.prototype.call.bind(Set.prototype.forEach);

const _RGB_COLOR_RE = /^rgba?\(\s*([0-9.]+)(?:\s*,\s*|\s+)([0-9.]+)(?:\s*,\s*|\s+)([0-9.]+)(?:\s*[,/]\s*([0-9.]+))?\s*\)$/i;
const HOST_LOCALE_STORAGE_KEY = 'addon-host:settings-ui-lang';
const _SAFE_LOCALE_RE = /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i;

function normalizeHostLocale(value) {
  if (typeof value !== 'string') return null;
  const trimmed = _StringTrim(value);
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  if (lower === 'ko' || lower.startsWith('ko-')) return 'ko';
  if (lower === 'en' || lower.startsWith('en-')) return 'en';
  if (_SAFE_LOCALE_RE.test(trimmed)) return trimmed;
  return null;
}

function readStoredHostLocale(win) {
  try {
    const storage = win && win.localStorage;
    if (storage && typeof storage.getItem === 'function') {
      return normalizeHostLocale(storage.getItem(HOST_LOCALE_STORAGE_KEY));
    }
  } catch (_e) {}
  return null;
}

function writeStoredHostLocale(win, locale) {
  try {
    const storage = win && win.localStorage;
    if (storage && typeof storage.setItem === 'function') {
      storage.setItem(HOST_LOCALE_STORAGE_KEY, locale);
      return true;
    }
  } catch (_e) {}
  return false;
}

function parseOpaqueRgb(colorStr) {
  if (typeof colorStr !== 'string') return null;
  const trimmed = _StringTrim(colorStr);
  if (!trimmed || trimmed === 'transparent') return null;
  const match = _RegExpExec(_RGB_COLOR_RE, trimmed);
  if (!match) return null;
  const r = _Number(match[1]);
  const g = _Number(match[2]);
  const b = _Number(match[3]);
  const a = match[4] !== undefined ? _Number(match[4]) : 1;
  if (!_NumberIsFinite(r) || !_NumberIsFinite(g) || !_NumberIsFinite(b) || !_NumberIsFinite(a)) return null;
  if (a <= 0.05) return null;
  return { r, g, b };
}

function detectModeFromComputedBackground(doc, win) {
  if (!doc || !win || typeof win.getComputedStyle !== 'function') return null;
  const candidates = [doc.body, doc.documentElement];
  for (let i = 0; i < candidates.length; i += 1) {
    const el = candidates[i];
    if (!el) continue;
    try {
      const style = win.getComputedStyle(el);
      const rgb = parseOpaqueRgb(style && style.backgroundColor);
      if (rgb) {
        const luminance = 0.299 * rgb.r + 0.587 * rgb.g + 0.114 * rgb.b;
        return luminance < 128 ? 'dark' : 'light';
      }
    } catch (_e) {}
  }
  return null;
}

const DARK_TOKENS = _ObjectFreeze({
  '--ag-bg': '#0d1117',
  '--ag-surface': '#161b24',
  '--ag-surface-alt': '#11161f',
  '--ag-surface-elevated': 'rgba(255, 255, 255, 0.04)',
  '--ag-surface-hover': 'rgba(255, 255, 255, 0.08)',
  '--ag-hover-bg': 'rgba(255, 255, 255, 0.08)',
  '--ag-input-bg': 'rgba(9, 12, 18, 0.78)',
  '--ag-border': 'rgba(255, 255, 255, 0.09)',
  '--ag-border-strong': 'rgba(255, 255, 255, 0.16)',
  '--ag-text': '#f1f5f9',
  '--ag-text-muted': '#94a3b8',
  '--ag-accent': '#38bdf8',
  '--ag-accent-fg': '#082f49',
  '--ag-accent-subtle': 'rgba(56, 189, 248, 0.14)',
  '--ag-primary': '#2563eb',
  '--ag-primary-hover': '#3b82f6',
  '--ag-primary-fg': '#ffffff',
  '--ag-focus-ring': 'rgba(59, 130, 246, 0.32)',
  '--ag-scrollbar-thumb': 'rgba(148, 163, 184, 0.28)',
  '--ag-scrollbar-thumb-hover': 'rgba(148, 163, 184, 0.46)',
  '--ag-danger': '#ef4444',
  '--ag-danger-subtle': 'rgba(239, 68, 68, 0.14)',
  '--ag-success': '#4ade80',
  '--ag-success-subtle': 'rgba(74, 222, 128, 0.14)',
  '--ag-warning': '#fbbf24',
  '--ag-warning-subtle': 'rgba(251, 191, 36, 0.14)',
  '--ag-radius': '12px',
  '--ag-shadow': '0 20px 48px rgba(0, 0, 0, 0.56), 0 0 0 1px rgba(255, 255, 255, 0.06)',
  '--ag-font': 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Noto Sans KR", sans-serif',
});

const LIGHT_TOKENS = Object.freeze({
  '--ag-bg': '#ffffff',
  '--ag-surface': '#f8fafc',
  '--ag-surface-alt': '#f1f5f9',
  '--ag-surface-elevated': '#ffffff',
  '--ag-surface-hover': 'rgba(15, 23, 42, 0.05)',
  '--ag-hover-bg': 'rgba(15, 23, 42, 0.06)',
  '--ag-input-bg': '#ffffff',
  '--ag-border': 'rgba(15, 23, 42, 0.11)',
  '--ag-border-strong': 'rgba(15, 23, 42, 0.2)',
  '--ag-text': '#0f172a',
  '--ag-text-muted': '#475569',
  '--ag-accent': '#0284c7',
  '--ag-accent-fg': '#ffffff',
  '--ag-accent-subtle': 'rgba(2, 132, 199, 0.12)',
  '--ag-primary': '#2563eb',
  '--ag-primary-hover': '#1d4ed8',
  '--ag-primary-fg': '#ffffff',
  '--ag-focus-ring': 'rgba(37, 99, 235, 0.24)',
  '--ag-scrollbar-thumb': 'rgba(100, 116, 139, 0.3)',
  '--ag-scrollbar-thumb-hover': 'rgba(100, 116, 139, 0.5)',
  '--ag-danger': '#dc2626',
  '--ag-danger-subtle': 'rgba(220, 38, 38, 0.1)',
  '--ag-success': '#16a34a',
  '--ag-success-subtle': 'rgba(22, 163, 74, 0.1)',
  '--ag-warning': '#d97706',
  '--ag-warning-subtle': 'rgba(217, 119, 6, 0.1)',
  '--ag-radius': '12px',
  '--ag-shadow': '0 16px 40px rgba(15, 23, 42, 0.16), 0 0 0 1px rgba(15, 23, 42, 0.06)',
  '--ag-font': 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Noto Sans KR", sans-serif',
});

function buildTokenCssRaw(mode) {
  const isLight = mode === 'light';
  const tokens = isLight ? LIGHT_TOKENS : DARK_TOKENS;
  const keys = _ObjectKeys(tokens);
  const lines = [`  color-scheme: ${isLight ? 'light' : 'dark'};`];
  for (let i = 0; i < keys.length; i += 1) {
    lines[lines.length] = `  ${keys[i]}: ${tokens[keys[i]]};`;
  }
  return `:host {\n${lines.join('\n')}\n}`;
}

const DARK_TOKEN_CSS = buildTokenCssRaw('dark');
const LIGHT_TOKEN_CSS = buildTokenCssRaw('light');
const DARK_SNAPSHOT = _ObjectFreeze({ mode: 'dark', tokens: DARK_TOKENS });
const LIGHT_SNAPSHOT = _ObjectFreeze({ mode: 'light', tokens: LIGHT_TOKENS });

function buildTokenCss(mode) {
  return mode === 'light' ? LIGHT_TOKEN_CSS : DARK_TOKEN_CSS;
}

function createThemeAndI18n(doc, win, opts = {}) {
  const listeners = new _Set();
  const localeListeners = new _Set();
  const onPersistLocale = opts && typeof opts.onPersistLocale === 'function' ? opts.onPersistLocale : null;
  const computedCacheTtlMs =
    opts &&
    typeof opts.computedCacheTtlMs === 'number' &&
    _NumberIsFinite(opts.computedCacheTtlMs) &&
    opts.computedCacheTtlMs >= 0
      ? opts.computedCacheTtlMs
      : 250;
  let cachedBgMode = null;
  let cachedBgAt = 0;
  let bgCacheDirty = true;
  const initialLocale = normalizeHostLocale(opts && opts.initialLocale);
  const storedLocalLocale = readStoredHostLocale(win);
  let overrideLocale = initialLocale || storedLocalLocale;
  if (initialLocale) {
    writeStoredHostLocale(win, initialLocale);
  } else if (storedLocalLocale && onPersistLocale) {
    try {
      onPersistLocale(storedLocalLocale);
    } catch (_e) {}
  }

  function detectMode() {
    try {
      const docEl = doc && doc.documentElement;
      const explicit =
        docEl && typeof docEl.getAttribute === 'function'
          ? String(docEl.getAttribute('data-theme') || docEl.getAttribute('data-color-scheme') || '').toLowerCase()
          : '';
      if (explicit === 'light' || explicit === 'dark') return explicit;
      if (docEl && docEl.className && typeof docEl.className === 'string') {
        if (/\blight\b/i.test(docEl.className) && !/\bdark\b/i.test(docEl.className)) return 'light';
        if (/\bdark\b/i.test(docEl.className)) return 'dark';
      }
      const now = _DateNow();
      let bgMode;
      if (!bgCacheDirty && computedCacheTtlMs > 0 && now - cachedBgAt < computedCacheTtlMs) {
        bgMode = cachedBgMode;
      } else {
        bgMode = detectModeFromComputedBackground(doc, win);
        cachedBgMode = bgMode;
        cachedBgAt = now;
        bgCacheDirty = false;
      }
      if (bgMode) return bgMode;
      if (win && typeof win.matchMedia === 'function') {
        const mq = win.matchMedia('(prefers-color-scheme: light)');
        if (mq && mq.matches) return 'light';
      }
    } catch (_e) {}
    return 'dark';
  }

  let currentMode = detectMode();
  let mediaQuery = null;
  let themeObserver = null;
  const handleMediaChange = () => {
    bgCacheDirty = true;
    const next = detectMode();
    if (next === currentMode) return;
    currentMode = next;
    const snap = next === 'light' ? LIGHT_SNAPSHOT : DARK_SNAPSHOT;
    _SetForEach(listeners, (cb) => {
      try {
        cb(snap);
      } catch (_e) {}
    });
  };

  try {
    if (win && typeof win.matchMedia === 'function') {
      mediaQuery = win.matchMedia('(prefers-color-scheme: light)');
      if (mediaQuery && typeof mediaQuery.addEventListener === 'function') {
        mediaQuery.addEventListener('change', handleMediaChange);
      }
    }
  } catch (_e) {}

  try {
    const MutationObs = (win && win.MutationObserver) || globalThis.MutationObserver;
    if (typeof MutationObs === 'function' && doc) {
      themeObserver = new MutationObs(() => handleMediaChange());
      const obsOpts = {
        attributes: true,
        attributeFilter: ['class', 'style', 'data-theme', 'data-color-scheme'],
      };
      if (doc.documentElement) {
        try {
          themeObserver.observe(doc.documentElement, obsOpts);
        } catch (_e) {}
      }
      if (doc.body && doc.body !== doc.documentElement) {
        try {
          themeObserver.observe(doc.body, obsOpts);
        } catch (_e) {}
      }
    }
  } catch (_e) {}

  function getSnapshot() {
    const mode = detectMode();
    currentMode = mode;
    return mode === 'light' ? LIGHT_SNAPSHOT : DARK_SNAPSHOT;
  }

  function getLocale() {
    if (overrideLocale) return overrideLocale;
    try {
      const docLang =
        doc && doc.documentElement && typeof doc.documentElement.lang === 'string'
          ? doc.documentElement.lang.trim()
          : '';
      if (docLang) return docLang;
      const navLang =
        win && win.navigator && typeof win.navigator.language === 'string'
          ? win.navigator.language.trim()
          : '';
      if (navLang) return navLang;
    } catch (_e) {}
    return 'en';
  }

  function notifyLocaleChange(nextLocale) {
    _SetForEach(localeListeners, (cb) => {
      try {
        cb(nextLocale);
      } catch (_e) {}
    });
  }

  function setLocale(nextLocale, { persist = true } = {}) {
    const normalized = normalizeHostLocale(nextLocale);
    if (!normalized) return getLocale();
    const prev = getLocale();
    overrideLocale = normalized;
    if (persist !== false) {
      writeStoredHostLocale(win, normalized);
      if (onPersistLocale) {
        try {
          onPersistLocale(normalized);
        } catch (_e) {}
      }
    }
    if (normalized !== prev) {
      notifyLocaleChange(normalized);
    }
    return normalized;
  }

  function onLocaleDidChange(cb, registerDisposer) {
    if (typeof cb !== 'function') throw new Error('ERR_INVALID_I18N_LISTENER');
    _SetAdd(localeListeners, cb);
    const unsub = () => _SetDelete(localeListeners, cb);
    if (typeof registerDisposer === 'function') registerDisposer(unsub);
    return unsub;
  }

  const handleStorageLocaleSync = (ev) => {
    if (!ev || ev.key !== HOST_LOCALE_STORAGE_KEY) return;
    const prev = getLocale();
    overrideLocale = normalizeHostLocale(ev.newValue);
    const next = getLocale();
    if (next !== prev) {
      notifyLocaleChange(next);
    }
  };
  try {
    if (win && typeof win.addEventListener === 'function') {
      win.addEventListener('storage', handleStorageLocaleSync);
    }
  } catch (_e) {}

  function translate(key, dictOrParams = null, params = null) {
    const locale = getLocale().toLowerCase();
    const shortLocale = locale.split('-')[0];
    let template = String(key || '');
    let vars = params;
    if (dictOrParams && typeof dictOrParams === 'object' && !Array.isArray(dictOrParams)) {
      if (typeof dictOrParams[locale] === 'string') {
        template = dictOrParams[locale];
      } else if (typeof dictOrParams[shortLocale] === 'string') {
        template = dictOrParams[shortLocale];
      } else if (typeof dictOrParams.en === 'string') {
        template = dictOrParams.en;
      } else {
        vars = dictOrParams;
      }
    }
    if (vars && typeof vars === 'object') {
      template = template.replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (_m, k) => {
        if (Object.prototype.hasOwnProperty.call(vars, k) && vars[k] !== undefined && vars[k] !== null) {
          return String(vars[k]);
        }
        return '';
      });
    }
    return template;
  }

  function createThemeHandle(registerDisposer) {
    return _ObjectFreeze({
      getMode: () => getSnapshot().mode,
      getTokens: () => getSnapshot().tokens,
      getTokenCss: () => buildTokenCss(getSnapshot().mode),
      onDidChange(cb) {
        if (typeof cb !== 'function') throw new Error('ERR_INVALID_THEME_LISTENER');
        _SetAdd(listeners, cb);
        const unsub = () => _SetDelete(listeners, cb);
        if (typeof registerDisposer === 'function') registerDisposer(unsub);
        return unsub;
      },
    });
  }

  function getLanguage() {
    const loc = _String(getLocale() || 'en').toLowerCase();
    const short = loc.split('-')[0];
    return short || 'en';
  }

  function createTranslator(bundles = {}) {
    const safeBundles = bundles && typeof bundles === 'object' ? bundles : {};
    return (key, params = null) => {
      const k = _String(key || '');
      if (!k) return '';
      const lang = getLanguage();
      const fullLoc = _String(getLocale() || 'en').toLowerCase();
      const langDict =
        (safeBundles[fullLoc] && typeof safeBundles[fullLoc] === 'object' ? safeBundles[fullLoc] : null) ||
        (safeBundles[lang] && typeof safeBundles[lang] === 'object' ? safeBundles[lang] : null);
      const enDict = safeBundles.en && typeof safeBundles.en === 'object' ? safeBundles.en : null;
      const tpl =
        (langDict && Object.prototype.hasOwnProperty.call(langDict, k) && typeof langDict[k] === 'string'
          ? langDict[k]
          : null) ||
        (enDict && Object.prototype.hasOwnProperty.call(enDict, k) && typeof enDict[k] === 'string'
          ? enDict[k]
          : k);
      return translate(tpl, params);
    };
  }

  function createI18nHandle(registerDisposer) {
    return _ObjectFreeze({
      getLocale,
      getLanguage,
      setLocale(nextLocale, setOpts) {
        return setLocale(nextLocale, setOpts);
      },
      t: translate,
      createTranslator,
      onDidChange(cb) {
        return onLocaleDidChange(cb, registerDisposer);
      },
    });
  }

  function dispose() {
    _SetClear(listeners);
    _SetClear(localeListeners);
    if (themeObserver && typeof themeObserver.disconnect === 'function') {
      try {
        themeObserver.disconnect();
      } catch (_e) {}
      themeObserver = null;
    }
    try {
      if (mediaQuery && typeof mediaQuery.removeEventListener === 'function') {
        mediaQuery.removeEventListener('change', handleMediaChange);
      }
    } catch (_e) {}
    try {
      if (win && typeof win.removeEventListener === 'function') {
        win.removeEventListener('storage', handleStorageLocaleSync);
      }
    } catch (_e) {}
  }

  return _ObjectFreeze({
    getSnapshot,
    buildTokenCss,
    getLocale,
    setLocale,
    onLocaleDidChange,
    t: translate,
    createThemeHandle,
    createI18nHandle,
    dispose,
  });
}

module.exports = {
  HOST_LOCALE_STORAGE_KEY,
  DARK_TOKENS,
  LIGHT_TOKENS,
  normalizeHostLocale,
  buildTokenCss,
  createThemeAndI18n,
};

  },
  "./ui-schema-renderer.js": function(module, exports, require) {
'use strict';

/**
 * Vendor-neutral Tier-2 Declarative UI Schema Renderer & ID-based Patch Engine (v3.0.0 — SOLID #0).
 *
 * - Strictly ZERO HTML sinks (`innerHTML`, `outerHTML`, `insertAdjacentHTML` = 0).
 * - Strictly ZERO `eval` / `new Function`.
 * - Renders validated 17-primitive JSON trees using `--ag-*` semantic CSS tokens.
 * - Supports static JSON `visibleWhen` / `disabledWhen` predicates evaluated against current state.
 * - Supports `update(nextTree, nextState)` with ID-based in-place DOM patching so focused inputs
 *   and scroll positions are preserved across updates.
 * - Enforces `ev.isTrusted !== false` on user actions and IME-safe Enter handling.
 */

const {
  validateUiTree,
  evaluateUiCondition,
  readStateField,
} = require('../../core/ui-schema-validator');

const SCHEMA_UI_CSS = `
:host {
  display: flex;
  flex-direction: column;
  max-height: inherit;
  max-height: var(--ag-overlay-max-height, inherit);
  min-height: 0;
  width: 100%;
}
:host, .ag-ui-shell {
  box-sizing: border-box;
  font-family: var(--ag-font, system-ui, -apple-system, sans-serif);
  color: var(--ag-text, #f1f5f9);
  font-size: 13px;
  line-height: 1.5;
  -webkit-font-smoothing: antialiased;
}
*, *::before, *::after { box-sizing: border-box; }
.ag-ui-shell {
  background: var(--ag-surface, #161b24);
  border: 1px solid var(--ag-border-strong, rgba(255, 255, 255, 0.16));
  border-radius: var(--ag-radius, 12px);
  box-shadow: var(--ag-shadow, 0 20px 48px rgba(0, 0, 0, 0.56));
  display: flex;
  flex-direction: column;
  overflow: hidden;
  width: 100%;
  max-height: inherit;
  max-height: var(--ag-overlay-max-height, inherit);
  min-height: 0;
}
.ag-ui-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
  padding: 13px 16px;
  border-bottom: 1px solid var(--ag-border, rgba(255, 255, 255, 0.09));
  background: var(--ag-surface-elevated, rgba(255, 255, 255, 0.03));
  flex: 0 0 auto;
}
.ag-ui-header-meta { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 10px; min-width: 0; flex: 1 1 auto; }
.ag-ui-header-actions {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}
.ag-ui-lang-switch {
  display: inline-flex;
  align-items: center;
  padding: 2px;
  border-radius: 8px;
  border: 1px solid var(--ag-border-strong, rgba(255, 255, 255, 0.14));
  background: var(--ag-surface-elevated, rgba(255, 255, 255, 0.04));
  gap: 2px;
  flex-shrink: 0;
}
.ag-ui-lang-btn {
  appearance: none;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--ag-text-muted, #94a3b8);
  font-size: 11.5px;
  font-weight: 500;
  font-family: inherit;
  padding: 4px 8px;
  cursor: pointer;
  line-height: 1.2;
  white-space: nowrap;
  transition: background-color 120ms ease, color 120ms ease;
}
.ag-ui-lang-btn:hover {
  color: var(--ag-text, #f1f5f9);
}
.ag-ui-lang-btn[aria-pressed="true"] {
  background: var(--ag-primary, #2563eb);
  color: var(--ag-primary-fg, #ffffff);
  font-weight: 600;
}
.ag-ui-lang-btn:focus-visible {
  outline: 2px solid var(--ag-focus-ring, rgba(59, 130, 246, 0.32));
  outline-offset: 1px;
}
.ag-ui-title {
  font-weight: 600;
  font-size: 14.5px;
  letter-spacing: -0.01em;
  color: var(--ag-text, #f1f5f9);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 100%;
}
.ag-ui-attribution {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 500;
  background: rgba(148, 163, 184, 0.12);
  color: var(--ag-text-muted, #94a3b8);
  border: 1px solid var(--ag-border, rgba(255, 255, 255, 0.09));
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  flex-shrink: 1;
}
.ag-ui-close {
  appearance: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid transparent;
  background: transparent;
  color: var(--ag-text-muted, #94a3b8);
  border-radius: 8px;
  width: 28px;
  height: 28px;
  min-width: 28px;
  min-height: 28px;
  padding: 0;
  cursor: pointer;
  font-size: 16px;
  line-height: 1;
  transition: background-color 140ms ease, color 140ms ease, border-color 140ms ease;
}
.ag-ui-close:hover {
  background: var(--ag-surface-hover, rgba(255, 255, 255, 0.08));
  color: var(--ag-text, #f1f5f9);
}
.ag-ui-close:focus-visible {
  outline: 2px solid var(--ag-primary, #2563eb);
  outline-offset: 2px;
}
.ag-ui-body {
  padding: 16px 16px calc(16px + env(safe-area-inset-bottom, 0px));
  overflow-y: auto;
  flex: 1 1 auto; min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 14px;
  scrollbar-width: thin;
  scrollbar-color: var(--ag-scrollbar-thumb, rgba(148, 163, 184, 0.28)) transparent;
}
.ag-ui-body::-webkit-scrollbar,
.ag-textarea::-webkit-scrollbar {
  width: 6px;
  height: 6px;
}
.ag-ui-body::-webkit-scrollbar-track,
.ag-textarea::-webkit-scrollbar-track {
  background: transparent;
}
.ag-ui-body::-webkit-scrollbar-thumb,
.ag-textarea::-webkit-scrollbar-thumb {
  background: var(--ag-scrollbar-thumb, rgba(148, 163, 184, 0.28));
  border-radius: 999px;
}
.ag-ui-body::-webkit-scrollbar-thumb:hover,
.ag-textarea::-webkit-scrollbar-thumb:hover {
  background: var(--ag-scrollbar-thumb-hover, rgba(148, 163, 184, 0.46));
}
.ag-ui-body::-webkit-scrollbar-corner,
.ag-textarea::-webkit-scrollbar-corner {
  background: transparent;
}
.ag-stack { display: flex; flex-direction: column; gap: 12px; }
.ag-row { display: flex; flex-direction: row; align-items: center; gap: 8px; flex-wrap: wrap; }
.ag-section {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 14px 16px;
  border: 1px solid var(--ag-border, rgba(255, 255, 255, 0.09));
  border-radius: 10px;
  background: var(--ag-surface-elevated, rgba(255, 255, 255, 0.04));
}
.ag-section-title {
  font-weight: 600;
  font-size: 13px;
  letter-spacing: -0.005em;
  color: var(--ag-text, #f1f5f9);
}
.ag-heading { margin: 0; font-weight: 600; color: var(--ag-text, #f1f5f9); letter-spacing: -0.01em; }
.ag-text { margin: 0; color: var(--ag-text, #f1f5f9); line-height: 1.5; }
.ag-text[data-tone="muted"] { color: var(--ag-text-muted, #94a3b8); font-size: 12px; line-height: 1.5; }
.ag-badge {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 500;
  background: rgba(148, 163, 184, 0.14);
  border: 1px solid var(--ag-border, rgba(255, 255, 255, 0.09));
  color: var(--ag-text, #f1f5f9);
}
.ag-badge[data-variant="success"] {
  background: rgba(34, 197, 94, 0.14);
  border-color: rgba(34, 197, 94, 0.28);
  color: var(--ag-success, #4ade80);
}
.ag-badge[data-variant="warning"] {
  background: rgba(245, 158, 11, 0.14);
  border-color: rgba(245, 158, 11, 0.28);
  color: var(--ag-warning, #fbbf24);
}
.ag-badge[data-variant="danger"] {
  background: rgba(239, 68, 68, 0.14);
  border-color: rgba(239, 68, 68, 0.28);
  color: var(--ag-danger, #ef4444);
}
.ag-divider { border: 0; border-top: 1px solid var(--ag-border, rgba(255, 255, 255, 0.09)); margin: 4px 0; }
.ag-alert {
  padding: 10px 12px;
  border-radius: 9px;
  font-size: 12px;
  line-height: 1.5;
  background: rgba(56, 189, 248, 0.08);
  border: 1px solid rgba(56, 189, 248, 0.24);
  color: var(--ag-text, #f1f5f9);
}
.ag-alert[data-variant="danger"] {
  background: rgba(239, 68, 68, 0.1);
  border-color: rgba(239, 68, 68, 0.34);
  color: var(--ag-danger, #ef4444);
}
.ag-alert[data-variant="warning"] {
  background: rgba(245, 158, 11, 0.1);
  border-color: rgba(245, 158, 11, 0.34);
  color: var(--ag-warning, #fbbf24);
}
.ag-alert[data-variant="success"] {
  background: rgba(34, 197, 94, 0.1);
  border-color: rgba(34, 197, 94, 0.34);
  color: var(--ag-success, #4ade80);
}
.ag-btn {
  appearance: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  border: 1px solid var(--ag-border-strong, rgba(255, 255, 255, 0.16));
  background: var(--ag-surface-elevated, rgba(255, 255, 255, 0.06));
  color: var(--ag-text, #f1f5f9);
  border-radius: 8px;
  min-height: 34px;
  padding: 7px 14px;
  font-size: 12.5px;
  font-weight: 500;
  font-family: inherit;
  cursor: pointer;
  transition: background-color 140ms ease, border-color 140ms ease, box-shadow 140ms ease, opacity 140ms ease;
}
.ag-btn:hover:not(:disabled) {
  background: var(--ag-surface-hover, rgba(255, 255, 255, 0.11));
  border-color: rgba(148, 163, 184, 0.34);
}
.ag-btn:focus-visible {
  outline: 2px solid var(--ag-primary, #2563eb);
  outline-offset: 2px;
}
.ag-btn[data-variant="primary"] {
  background: var(--ag-primary, #2563eb);
  color: var(--ag-primary-fg, #ffffff);
  border-color: transparent;
  font-weight: 600;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.24), inset 0 1px 0 rgba(255, 255, 255, 0.14);
}
.ag-btn[data-variant="primary"]:hover:not(:disabled) {
  background: var(--ag-primary-hover, #3b82f6);
  border-color: transparent;
}
.ag-btn[data-variant="danger"] {
  background: rgba(239, 68, 68, 0.14);
  color: var(--ag-danger, #ef4444);
  border-color: rgba(239, 68, 68, 0.34);
}
.ag-btn[data-variant="danger"]:hover:not(:disabled) {
  background: var(--ag-danger, #ef4444);
  color: #ffffff;
  border-color: transparent;
}
.ag-btn:disabled { opacity: 0.45; cursor: not-allowed; }
.ag-field { display: flex; flex-direction: column; gap: 6px; }
.ag-field-label { font-size: 12px; font-weight: 500; color: var(--ag-text-muted, #94a3b8); }
.ag-toggle-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 2px 0;
  min-height: 28px;
  cursor: pointer;
}
.ag-toggle-row .ag-field-label {
  font-size: 13px;
  font-weight: 500;
  color: var(--ag-text, #f1f5f9);
}
.ag-toggle-row input[type="checkbox"] {
  appearance: none;
  -webkit-appearance: none;
  position: relative;
  width: 38px;
  height: 22px;
  margin: 0;
  border-radius: 999px;
  border: 1px solid var(--ag-border-strong, rgba(255, 255, 255, 0.16));
  background: rgba(148, 163, 184, 0.28);
  cursor: pointer;
  flex-shrink: 0;
  transition: background-color 150ms ease, border-color 150ms ease;
}
.ag-toggle-row input[type="checkbox"]::before {
  content: "";
  position: absolute;
  top: 2px;
  left: 2px;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: #ffffff;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.32);
  transition: transform 150ms ease;
}
.ag-toggle-row input[type="checkbox"]:checked {
  background: var(--ag-primary, #2563eb);
  border-color: transparent;
}
.ag-toggle-row input[type="checkbox"]:checked::before {
  transform: translateX(16px);
}
.ag-toggle-row input[type="checkbox"]:focus-visible {
  outline: 2px solid var(--ag-primary, #2563eb);
  outline-offset: 2px;
}
.ag-toggle-row input[type="checkbox"]:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.ag-input, .ag-textarea, .ag-select {
  width: 100%;
  background: var(--ag-input-bg, rgba(9, 12, 18, 0.78));
  color: var(--ag-text, #f1f5f9);
  border: 1px solid var(--ag-border-strong, rgba(255, 255, 255, 0.16));
  border-radius: 8px;
  padding: 8px 11px;
  font-size: 13px;
  line-height: 1.45;
  font-family: inherit;
  transition: border-color 140ms ease, box-shadow 140ms ease, background-color 140ms ease;
}
.ag-input:hover:not(:disabled),
.ag-textarea:hover:not(:disabled),
.ag-select:hover:not(:disabled) {
  border-color: rgba(148, 163, 184, 0.36);
}
.ag-input:focus,
.ag-textarea:focus,
.ag-select:focus {
  outline: none;
  border-color: var(--ag-primary-hover, #3b82f6);
  box-shadow: 0 0 0 3px var(--ag-focus-ring, rgba(59, 130, 246, 0.32));
}
.ag-textarea {
  resize: vertical;
  min-height: 92px;
  line-height: 1.55;
  scrollbar-width: thin;
  scrollbar-color: var(--ag-scrollbar-thumb, rgba(148, 163, 184, 0.28)) transparent;
}
.ag-select {
  appearance: none;
  -webkit-appearance: none;
  padding-right: 32px;
  cursor: pointer;
  background-image:
    linear-gradient(45deg, transparent 50%, var(--ag-text-muted, #94a3b8) 50%),
    linear-gradient(135deg, var(--ag-text-muted, #94a3b8) 50%, transparent 50%);
  background-position:
    calc(100% - 16px) calc(50% + 1px),
    calc(100% - 11px) calc(50% + 1px);
  background-size: 5px 5px, 5px 5px;
  background-repeat: no-repeat;
}
.ag-select option {
  background: var(--ag-surface, #161b24);
  color: var(--ag-text, #f1f5f9);
}
.ag-segmented {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  width: fit-content;
  max-width: 100%;
  flex-wrap: wrap;
  border-radius: 8px;
  border: 1px solid var(--ag-border-strong, rgba(255, 255, 255, 0.16));
  background: var(--ag-input-bg, rgba(9, 12, 18, 0.78));
}
.ag-segmented-btn {
  appearance: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: none;
  background: transparent;
  color: var(--ag-text-muted, #94a3b8);
  border-radius: 6px;
  min-height: 28px;
  padding: 5px 11px;
  font-size: 12px;
  font-weight: 600;
  font-family: inherit;
  line-height: 1.2;
  cursor: pointer;
  transition: background-color 140ms ease, color 140ms ease, opacity 140ms ease;
}
.ag-segmented-btn:hover:not(:disabled):not([aria-pressed="true"]) {
  color: var(--ag-text, #f1f5f9);
  background: var(--ag-surface-hover, rgba(255, 255, 255, 0.08));
}
.ag-segmented-btn[aria-pressed="true"] {
  background: var(--ag-primary, #2563eb);
  color: var(--ag-primary-fg, #ffffff);
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.24);
}
.ag-segmented-btn:focus-visible {
  outline: 2px solid var(--ag-primary, #2563eb);
  outline-offset: 1px;
}
.ag-segmented-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.ag-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  border-bottom: 1px solid var(--ag-border, rgba(255, 255, 255, 0.09));
  padding-bottom: 6px;
}
.ag-tab-btn {
  appearance: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid transparent;
  background: transparent;
  color: var(--ag-text-muted, #94a3b8);
  border-radius: 7px;
  min-height: 30px;
  padding: 5px 12px;
  font-size: 12.5px;
  font-weight: 500;
  font-family: inherit;
  cursor: pointer;
  transition: background-color 140ms ease, color 140ms ease, border-color 140ms ease;
}
.ag-tab-btn:hover:not(:disabled):not([aria-selected="true"]) {
  color: var(--ag-text, #f1f5f9);
  background: var(--ag-surface-hover, rgba(255, 255, 255, 0.08));
}
.ag-tab-btn[aria-selected="true"] {
  background: var(--ag-accent-subtle, rgba(56, 189, 248, 0.14));
  color: var(--ag-accent, #38bdf8);
  border-color: rgba(56, 189, 248, 0.28);
  font-weight: 600;
}
.ag-field-error {
  font-size: 11.5px;
  color: var(--ag-danger, #ef4444);
  line-height: 1.4;
}
.ag-progress {
  appearance: none;
  -webkit-appearance: none;
  width: 100%;
  height: 6px;
  border: none;
  border-radius: 999px;
  overflow: hidden;
  background: var(--ag-border-strong, rgba(255, 255, 255, 0.14));
}
.ag-progress::-webkit-progress-bar {
  background: var(--ag-border-strong, rgba(255, 255, 255, 0.14));
  border-radius: 999px;
}
.ag-progress::-webkit-progress-value {
  background: var(--ag-primary-hover, #3b82f6);
  border-radius: 999px;
}
.ag-progress[data-variant="success"]::-webkit-progress-value { background: var(--ag-success, #4ade80); }
.ag-progress[data-variant="warning"]::-webkit-progress-value { background: var(--ag-warning, #fbbf24); }
.ag-progress[data-variant="danger"]::-webkit-progress-value { background: var(--ag-danger, #ef4444); }
.ag-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
.ag-list-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid var(--ag-border, rgba(255, 255, 255, 0.09));
  background: var(--ag-surface-elevated, rgba(255, 255, 255, 0.03));
}
.ag-list-body {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
  flex: 1 1 auto;
}
.ag-list-head {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.ag-list-title {
  font-weight: 500;
  color: var(--ag-text, #f1f5f9);
}
.ag-list-subtitle {
  font-size: 11.5px;
  color: var(--ag-text-muted, #94a3b8);
  word-break: break-all;
}
.ag-list-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}
@media (prefers-reduced-motion: reduce) {
  .ag-ui-close,
  .ag-btn,
  .ag-toggle-row input[type="checkbox"],
  .ag-toggle-row input[type="checkbox"]::before,
  .ag-input,
  .ag-textarea,
  .ag-select,
  .ag-segmented-btn {
    transition: none;
  }
}
[hidden] { display: none !important; }
`;

function setStateField(state, fieldPath, nextVal) {
  if (!state || typeof state !== 'object' || typeof fieldPath !== 'string' || !fieldPath) return;
  const parts = fieldPath.split('.');
  let cur = state;
  for (let i = 0; i < parts.length - 1; i += 1) {
    const k = parts[i];
    if (!k || k === '__proto__' || k === 'constructor' || k === 'prototype') return;
    if (!cur[k] || typeof cur[k] !== 'object') cur[k] = {};
    cur = cur[k];
  }
  const last = parts[parts.length - 1];
  if (!last || last === '__proto__' || last === 'constructor' || last === 'prototype') return;
  cur[last] = nextVal;
}

function createSchemaUiController(doc, containerEl, {
  tree,
  state = {},
  onChange = null,
  onAction = null,
} = {}) {
  const validation = validateUiTree(tree);
  if (!validation.ok) {
    throw new Error(`${validation.reason}: ${(validation.errors || []).join('; ')}`);
  }

  let currentTree = tree;
  let currentState = state && typeof state === 'object' ? { ...state } : {};
  const elementsById = new Map(); // nodeId -> { nodeType, wrapperEl, controlEl, labelEl }

  function emitChange(field, value) {
    if (field) {
      setStateField(currentState, field, value);
    }
    if (typeof onChange === 'function') {
      try {
        onChange({ field, value, state: { ...currentState } });
      } catch (_e) {}
    }
    // Re-evaluate visibleWhen / disabledWhen across all mounted nodes in place
    syncVisibilityAndDisabled(currentTree);
  }

  function emitAction(actionId, payload) {
    if (typeof onAction === 'function') {
      try {
        onAction({ actionId, payload, state: { ...currentState } });
      } catch (_e) {}
    }
  }

  function applyCommonFlags(wrapperEl, controlEl, node) {
    const visible = node.visibleWhen ? evaluateUiCondition(node.visibleWhen, currentState) : true;
    const disabled = Boolean(node.disabled) || (node.disabledWhen ? evaluateUiCondition(node.disabledWhen, currentState) : false);
    if (visible) {
      if (typeof wrapperEl.removeAttribute === 'function') wrapperEl.removeAttribute('hidden');
      wrapperEl.hidden = false;
    } else {
      if (typeof wrapperEl.setAttribute === 'function') wrapperEl.setAttribute('hidden', 'true');
      wrapperEl.hidden = true;
    }
    if (typeof node.tooltip === 'string' && node.tooltip) {
      if (typeof wrapperEl.setAttribute === 'function') wrapperEl.setAttribute('title', node.tooltip);
    } else if (typeof wrapperEl.removeAttribute === 'function') {
      wrapperEl.removeAttribute('title');
    }
    if (controlEl && 'disabled' in controlEl) {
      controlEl.disabled = disabled;
    }
    if (
      controlEl &&
      typeof controlEl.getAttribute === 'function' &&
      (controlEl.getAttribute('data-ag-segmented') === '1' || controlEl.getAttribute('data-ag-tabs') === '1')
    ) {
      if (typeof controlEl.setAttribute === 'function') {
        controlEl.setAttribute('aria-disabled', disabled ? 'true' : 'false');
      }
      const kids = controlEl.childNodes || [];
      for (let i = 0; i < kids.length; i += 1) {
        const kid = kids[i];
        if (kid && 'disabled' in kid) {
          kid.disabled = disabled;
        }
      }
    }
  }

  function renderOptionButtons(targetEl, optionsList, activeValue, fieldName, cfg) {
    while (targetEl.firstChild) targetEl.removeChild(targetEl.firstChild);
    const activeStr = activeValue !== undefined && activeValue !== null ? String(activeValue) : '';
    const opts = Array.isArray(optionsList) ? optionsList : [];
    for (let i = 0; i < opts.length; i += 1) {
      const o = opts[i];
      const optVal = String(o && typeof o === 'object' ? o.value : o);
      const optLabel = String(o && typeof o === 'object' ? o.label || o.value : o);
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = cfg.btnClass;
      if (cfg.role) btn.setAttribute('role', cfg.role);
      btn.setAttribute(cfg.valueAttr, optVal);
      btn.setAttribute(cfg.activeAttr, activeStr === optVal ? 'true' : 'false');
      btn.textContent = optLabel;
      btn.addEventListener('click', (ev) => {
        if (ev && ev.isTrusted === false) return;
        if (btn.disabled) return;
        const kids = targetEl.childNodes || [];
        for (let j = 0; j < kids.length; j += 1) {
          const kid = kids[j];
          if (kid && typeof kid.setAttribute === 'function') {
            kid.setAttribute(cfg.activeAttr, kid === btn ? 'true' : 'false');
          }
        }
        emitChange(fieldName, optVal);
      });
      targetEl.appendChild(btn);
    }
  }

  function appendListBadge(parentEl, b) {
    if (b === null || b === undefined) return;
    const badgeEl = doc.createElement('span');
    badgeEl.className = 'ag-badge';
    if (typeof b === 'object') {
      if (b.variant) badgeEl.setAttribute('data-variant', String(b.variant));
      badgeEl.textContent = String(b.label !== undefined ? b.label : b.text || '');
    } else {
      badgeEl.textContent = String(b);
    }
    if (badgeEl.textContent) parentEl.appendChild(badgeEl);
  }

  function appendListActionButton(parentEl, act, defaultPayload) {
    if (!act || !act.actionId) return;
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = 'ag-btn';
    if (act.variant) btn.setAttribute('data-variant', String(act.variant));
    if (act.disabled) btn.disabled = true;
    btn.textContent = String(act.label || act.actionLabel || 'Open');
    btn.addEventListener('click', (ev) => {
      if (ev && ev.isTrusted === false) return;
      emitAction(act.actionId, act.payload !== undefined ? act.payload : defaultPayload);
    });
    parentEl.appendChild(btn);
  }

  function populateListItems(listEl, rawItems) {
    while (listEl.firstChild) listEl.removeChild(listEl.firstChild);
    const items = Array.isArray(rawItems) ? rawItems : [];
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      const li = doc.createElement('li');
      li.className = 'ag-list-item';
      const isObj = Boolean(item && typeof item === 'object');
      const hasRichFields = Boolean(isObj && (item.subtitle || (Array.isArray(item.badges) && item.badges.length > 0)));
      if (hasRichFields) {
        const bodyEl = doc.createElement('div');
        bodyEl.className = 'ag-list-body';
        const headEl = doc.createElement('div');
        headEl.className = 'ag-list-head';
        const titleSpan = doc.createElement('span');
        titleSpan.className = 'ag-list-title';
        titleSpan.textContent = String(item.label || item.text || '');
        headEl.appendChild(titleSpan);
        if (Array.isArray(item.badges)) {
          for (let b = 0; b < item.badges.length; b += 1) {
            appendListBadge(headEl, item.badges[b]);
          }
        }
        bodyEl.appendChild(headEl);
        if (item.subtitle) {
          const subEl = doc.createElement('span');
          subEl.className = 'ag-list-subtitle';
          subEl.textContent = String(item.subtitle);
          bodyEl.appendChild(subEl);
        }
        li.appendChild(bodyEl);
      } else {
        const textSpan = doc.createElement('span');
        textSpan.textContent = String(isObj ? item.label || item.text || '' : item);
        li.appendChild(textSpan);
      }

      const actions = isObj && Array.isArray(item.actions) ? item.actions : null;
      if (actions && actions.length > 0) {
        const actionsWrap = doc.createElement('div');
        actionsWrap.className = 'ag-list-actions';
        for (let a = 0; a < actions.length; a += 1) {
          appendListActionButton(actionsWrap, actions[a], item.id);
        }
        li.appendChild(actionsWrap);
      } else if (isObj && item.actionId) {
        appendListActionButton(li, { actionId: item.actionId, label: item.actionLabel || 'Open', payload: item.payload }, item.id);
      }
      listEl.appendChild(li);
    }
  }

  function syncFieldErrorEl(wrapperEl, ref, errorMsg) {
    const clean = typeof errorMsg === 'string' && errorMsg.trim() ? errorMsg.trim() : '';
    if (clean) {
      if (!ref.errorEl) {
        ref.errorEl = doc.createElement('span');
        ref.errorEl.className = 'ag-field-error';
        ref.errorEl.setAttribute('role', 'alert');
        wrapperEl.appendChild(ref.errorEl);
      }
      ref.errorEl.textContent = clean;
    } else if (ref.errorEl && ref.errorEl.parentNode) {
      ref.errorEl.parentNode.removeChild(ref.errorEl);
      ref.errorEl = null;
    }
  }

  function createFieldContainer(tagName, labelText) {
    const wrapperEl = doc.createElement(tagName);
    wrapperEl.className = 'ag-field';
    let labelEl = null;
    if (labelText) {
      labelEl = doc.createElement('span');
      labelEl.className = 'ag-field-label';
      labelEl.textContent = String(labelText);
      wrapperEl.appendChild(labelEl);
    }
    return { wrapperEl, labelEl };
  }

  function syncVisibilityAndDisabled(node) {
    if (!node || typeof node !== 'object') return;
    if (node.id && elementsById.has(node.id)) {
      const ref = elementsById.get(node.id);
      applyCommonFlags(ref.wrapperEl, ref.controlEl, node);
    }
    if (Array.isArray(node.children)) {
      for (let i = 0; i < node.children.length; i += 1) {
        syncVisibilityAndDisabled(node.children[i]);
      }
    }
  }

  function patchExistingNode(ref, node) {
    if (!ref || ref.nodeType !== node.type) return false;
    applyCommonFlags(ref.wrapperEl, ref.controlEl, node);
    const val = node.field ? readStateField(currentState, node.field) : node.value;

    switch (node.type) {
      case 'heading':
      case 'text':
      case 'badge':
      case 'alert':
        ref.wrapperEl.textContent = String(node.text !== undefined ? node.text : node.label || '');
        if (node.variant) ref.wrapperEl.setAttribute('data-variant', String(node.variant));
        if (node.tone) ref.wrapperEl.setAttribute('data-tone', String(node.tone));
        return true;
      case 'button':
        ref.controlEl.textContent = String(node.label || node.text || 'Action');
        if (node.variant) ref.controlEl.setAttribute('data-variant', String(node.variant));
        else if (typeof ref.controlEl.removeAttribute === 'function') ref.controlEl.removeAttribute('data-variant');
        return true;
      case 'toggle':
        if (ref.labelEl) ref.labelEl.textContent = String(node.label || '');
        if (ref.controlEl) ref.controlEl.checked = Boolean(val);
        return true;
      case 'input':
      case 'textarea': {
        if (ref.labelEl) ref.labelEl.textContent = String(node.label || '');
        const activeEl =
          ref.controlEl &&
          typeof ref.controlEl.getRootNode === 'function' &&
          ref.controlEl.getRootNode() &&
          ref.controlEl.getRootNode().activeElement
            ? ref.controlEl.getRootNode().activeElement
            : doc.activeElement;
        if (ref.controlEl && activeEl !== ref.controlEl) {
          ref.controlEl.value = val !== undefined && val !== null ? String(val) : '';
        }
        if (node.placeholder !== undefined && ref.controlEl) {
          ref.controlEl.setAttribute('placeholder', String(node.placeholder));
        }
        if (ref.controlEl && node.type === 'input') {
          if (node.inputMode) ref.controlEl.setAttribute('inputmode', String(node.inputMode));
          else if (typeof ref.controlEl.removeAttribute === 'function') ref.controlEl.removeAttribute('inputmode');
        }
        syncFieldErrorEl(ref.wrapperEl, ref, node.error);
        return true;
      }
      case 'select':
        if (ref.labelEl) ref.labelEl.textContent = String(node.label || '');
        if (ref.controlEl) {
          // Rebuild options only when changed
          const optSig = JSON.stringify(node.options || []);
          if (ref.optSig !== optSig) {
            while (ref.controlEl.firstChild) ref.controlEl.removeChild(ref.controlEl.firstChild);
            const opts = Array.isArray(node.options) ? node.options : [];
            for (let i = 0; i < opts.length; i += 1) {
              const o = opts[i];
              const optEl = doc.createElement('option');
              optEl.value = String(o && typeof o === 'object' ? o.value : o);
              optEl.textContent = String(o && typeof o === 'object' ? o.label || o.value : o);
              ref.controlEl.appendChild(optEl);
            }
            ref.optSig = optSig;
          }
          if (val !== undefined && val !== null) ref.controlEl.value = String(val);
        }
        return true;
      case 'segmented':
      case 'tabs': {
        if (ref.labelEl) ref.labelEl.textContent = String(node.label || '');
        if (ref.controlEl) {
          const isTabs = node.type === 'tabs';
          const btnCfg = isTabs
            ? { btnClass: 'ag-tab-btn', valueAttr: 'data-ag-tab-value', activeAttr: 'aria-selected', role: 'tab' }
            : { btnClass: 'ag-segmented-btn', valueAttr: 'data-ag-segment-value', activeAttr: 'aria-pressed', role: null };
          const opts = Array.isArray(node.options) ? node.options : [];
          const optSig = JSON.stringify(opts);
          if (ref.optSig !== optSig) {
            renderOptionButtons(ref.controlEl, opts, val, node.field || node.id, btnCfg);
            ref.optSig = optSig;
          } else {
            const activeStr = val !== undefined && val !== null ? String(val) : '';
            const kids = ref.controlEl.childNodes || [];
            for (let i = 0; i < kids.length; i += 1) {
              const kid = kids[i];
              if (kid && typeof kid.getAttribute === 'function' && typeof kid.setAttribute === 'function') {
                kid.setAttribute(btnCfg.activeAttr, kid.getAttribute(btnCfg.valueAttr) === activeStr ? 'true' : 'false');
              }
            }
          }
          applyCommonFlags(ref.wrapperEl, ref.controlEl, node);
        }
        return true;
      }
      case 'slider':
        if (ref.labelEl) ref.labelEl.textContent = String(node.label || '');
        if (ref.controlEl && val !== undefined && val !== null) {
          ref.controlEl.value = String(val);
        }
        return true;
      case 'progress':
        if (ref.controlEl) {
          ref.controlEl.value = Number.isFinite(Number(node.value)) ? Number(node.value) : 0;
          ref.controlEl.max = Number.isFinite(Number(node.max)) ? Number(node.max) : 100;
          if (node.variant) ref.controlEl.setAttribute('data-variant', String(node.variant));
          else if (typeof ref.controlEl.removeAttribute === 'function') ref.controlEl.removeAttribute('data-variant');
        }
        return true;
      case 'section':
        if (ref.labelEl && node.title !== undefined) {
          ref.labelEl.textContent = String(node.title);
        }
        return true;
      case 'list': {
        const listSig = JSON.stringify(node.items || []);
        if (ref.optSig !== listSig && ref.wrapperEl) {
          populateListItems(ref.wrapperEl, node.items);
          ref.optSig = listSig;
        }
        return true;
      }
      default:
        return true;
    }
  }

  function buildNodeElement(node) {
    let wrapperEl = null;
    let controlEl = null;
    let labelEl = null;
    let errorEl = null;
    let childrenMountEl = null;
    let optSig = null;
    const stateVal = node.field ? readStateField(currentState, node.field) : node.value;

    switch (node.type) {
      case 'stack': {
        wrapperEl = doc.createElement('div');
        wrapperEl.className = 'ag-stack';
        childrenMountEl = wrapperEl;
        break;
      }
      case 'row': {
        wrapperEl = doc.createElement('div');
        wrapperEl.className = 'ag-row';
        childrenMountEl = wrapperEl;
        break;
      }
      case 'section': {
        wrapperEl = doc.createElement('section');
        wrapperEl.className = 'ag-section';
        if (node.title) {
          labelEl = doc.createElement('div');
          labelEl.className = 'ag-section-title';
          labelEl.textContent = String(node.title);
          wrapperEl.appendChild(labelEl);
        }
        childrenMountEl = wrapperEl;
        break;
      }
      case 'heading': {
        const level = Number.isInteger(node.level) && node.level >= 1 && node.level <= 6 ? node.level : 3;
        wrapperEl = doc.createElement(`h${level}`);
        wrapperEl.className = 'ag-heading';
        wrapperEl.textContent = String(node.text || '');
        break;
      }
      case 'text': {
        wrapperEl = doc.createElement('p');
        wrapperEl.className = 'ag-text';
        if (node.tone) wrapperEl.setAttribute('data-tone', String(node.tone));
        wrapperEl.textContent = String(node.text || '');
        break;
      }
      case 'badge': {
        wrapperEl = doc.createElement('span');
        wrapperEl.className = 'ag-badge';
        if (node.variant) wrapperEl.setAttribute('data-variant', String(node.variant));
        wrapperEl.textContent = String(node.text || '');
        break;
      }
      case 'divider': {
        wrapperEl = doc.createElement('hr');
        wrapperEl.className = 'ag-divider';
        break;
      }
      case 'alert': {
        wrapperEl = doc.createElement('div');
        wrapperEl.className = 'ag-alert';
        wrapperEl.setAttribute('role', 'status');
        if (node.variant) wrapperEl.setAttribute('data-variant', String(node.variant));
        wrapperEl.textContent = String(node.text || '');
        break;
      }
      case 'button': {
        controlEl = doc.createElement('button');
        controlEl.type = 'button';
        controlEl.className = 'ag-btn';
        if (node.variant) controlEl.setAttribute('data-variant', String(node.variant));
        controlEl.textContent = String(node.label || node.text || 'Action');
        controlEl.addEventListener('click', (ev) => {
          if (ev && ev.isTrusted === false) return;
          emitAction(node.actionId || node.id || 'action', node.payload);
        });
        wrapperEl = controlEl;
        break;
      }
      case 'toggle': {
        wrapperEl = doc.createElement('label');
        wrapperEl.className = 'ag-toggle-row';
        labelEl = doc.createElement('span');
        labelEl.className = 'ag-field-label';
        labelEl.textContent = String(node.label || '');
        controlEl = doc.createElement('input');
        controlEl.type = 'checkbox';
        controlEl.checked = Boolean(stateVal);
        controlEl.addEventListener('change', (ev) => {
          if (ev && ev.isTrusted === false) return;
          emitChange(node.field || node.id, Boolean(controlEl.checked));
        });
        wrapperEl.appendChild(labelEl);
        wrapperEl.appendChild(controlEl);
        break;
      }
      case 'input': {
        ({ wrapperEl, labelEl } = createFieldContainer('label', node.label));
        controlEl = doc.createElement('input');
        controlEl.type = node.inputType === 'password' || node.inputType === 'number' || node.inputType === 'url' ? node.inputType : 'text';
        controlEl.className = 'ag-input';
        if (node.inputMode) controlEl.setAttribute('inputmode', String(node.inputMode));
        if (node.placeholder) controlEl.setAttribute('placeholder', String(node.placeholder));
        controlEl.value = stateVal !== undefined && stateVal !== null ? String(stateVal) : '';
        controlEl.addEventListener('input', () => {
          const v = controlEl.type === 'number' && controlEl.value !== '' ? Number(controlEl.value) : controlEl.value;
          emitChange(node.field || node.id, v);
        });
        controlEl.addEventListener('keydown', (ev) => {
          if (!ev || ev.key !== 'Enter') return;
          if (ev.isComposing || ev.keyCode === 229 || ev.isTrusted === false) return;
          if (node.submitActionId) {
            emitAction(node.submitActionId, { value: controlEl.value });
          }
        });
        wrapperEl.appendChild(controlEl);
        if (typeof node.error === 'string' && node.error.trim()) {
          errorEl = doc.createElement('span');
          errorEl.className = 'ag-field-error';
          errorEl.setAttribute('role', 'alert');
          errorEl.textContent = node.error.trim();
          wrapperEl.appendChild(errorEl);
        }
        break;
      }
      case 'textarea': {
        ({ wrapperEl, labelEl } = createFieldContainer('label', node.label));
        controlEl = doc.createElement('textarea');
        controlEl.className = 'ag-textarea';
        if (Number.isInteger(node.rows) && node.rows > 0) controlEl.setAttribute('rows', String(node.rows));
        if (node.placeholder) controlEl.setAttribute('placeholder', String(node.placeholder));
        controlEl.value = stateVal !== undefined && stateVal !== null ? String(stateVal) : '';
        controlEl.addEventListener('input', () => {
          emitChange(node.field || node.id, controlEl.value);
        });
        wrapperEl.appendChild(controlEl);
        if (typeof node.error === 'string' && node.error.trim()) {
          errorEl = doc.createElement('span');
          errorEl.className = 'ag-field-error';
          errorEl.setAttribute('role', 'alert');
          errorEl.textContent = node.error.trim();
          wrapperEl.appendChild(errorEl);
        }
        break;
      }
      case 'select': {
        ({ wrapperEl, labelEl } = createFieldContainer('label', node.label));
        controlEl = doc.createElement('select');
        controlEl.className = 'ag-select';
        const opts = Array.isArray(node.options) ? node.options : [];
        optSig = JSON.stringify(opts);
        for (let i = 0; i < opts.length; i += 1) {
          const o = opts[i];
          const optEl = doc.createElement('option');
          optEl.value = String(o && typeof o === 'object' ? o.value : o);
          optEl.textContent = String(o && typeof o === 'object' ? o.label || o.value : o);
          controlEl.appendChild(optEl);
        }
        if (stateVal !== undefined && stateVal !== null) controlEl.value = String(stateVal);
        controlEl.addEventListener('change', (ev) => {
          if (ev && ev.isTrusted === false) return;
          emitChange(node.field || node.id, controlEl.value);
        });
        wrapperEl.appendChild(controlEl);
        break;
      }
      case 'segmented':
      case 'tabs': {
        const isTabs = node.type === 'tabs';
        ({ wrapperEl, labelEl } = createFieldContainer('div', node.label));
        controlEl = doc.createElement('div');
        controlEl.className = isTabs ? 'ag-tabs' : 'ag-segmented';
        controlEl.setAttribute('role', isTabs ? 'tablist' : 'group');
        controlEl.setAttribute(isTabs ? 'data-ag-tabs' : 'data-ag-segmented', '1');
        if (node.label) controlEl.setAttribute('aria-label', String(node.label));
        const opts = Array.isArray(node.options) ? node.options : [];
        optSig = JSON.stringify(opts);
        renderOptionButtons(controlEl, opts, stateVal, node.field || node.id, {
          btnClass: isTabs ? 'ag-tab-btn' : 'ag-segmented-btn',
          valueAttr: isTabs ? 'data-ag-tab-value' : 'data-ag-segment-value',
          activeAttr: isTabs ? 'aria-selected' : 'aria-pressed',
          role: isTabs ? 'tab' : null,
        });
        wrapperEl.appendChild(controlEl);
        break;
      }
      case 'slider': {
        ({ wrapperEl, labelEl } = createFieldContainer('label', node.label));
        controlEl = doc.createElement('input');
        controlEl.type = 'range';
        if (node.min !== undefined) controlEl.setAttribute('min', String(node.min));
        if (node.max !== undefined) controlEl.setAttribute('max', String(node.max));
        if (node.step !== undefined) controlEl.setAttribute('step', String(node.step));
        controlEl.value = stateVal !== undefined && stateVal !== null ? String(stateVal) : String(node.min || 0);
        controlEl.addEventListener('input', () => {
          emitChange(node.field || node.id, Number(controlEl.value));
        });
        wrapperEl.appendChild(controlEl);
        break;
      }
      case 'progress': {
        ({ wrapperEl, labelEl } = createFieldContainer('div', node.label));
        controlEl = doc.createElement('progress');
        controlEl.className = 'ag-progress';
        if (node.variant) controlEl.setAttribute('data-variant', String(node.variant));
        controlEl.value = Number.isFinite(Number(node.value)) ? Number(node.value) : 0;
        controlEl.max = Number.isFinite(Number(node.max)) ? Number(node.max) : 100;
        wrapperEl.appendChild(controlEl);
        break;
      }
      case 'list': {
        wrapperEl = doc.createElement('ul');
        wrapperEl.className = 'ag-list';
        populateListItems(wrapperEl, node.items);
        break;
      }
      default:
        wrapperEl = doc.createElement('div');
    }

    if (node.id) {
      wrapperEl.setAttribute('data-ag-node-id', node.id);
      elementsById.set(node.id, {
        nodeType: node.type,
        wrapperEl,
        controlEl,
        labelEl,
        errorEl,
        childrenMountEl,
        optSig,
      });
    }
    applyCommonFlags(wrapperEl, controlEl, node);

    if (childrenMountEl && Array.isArray(node.children)) {
      for (let i = 0; i < node.children.length; i += 1) {
        childrenMountEl.appendChild(buildNodeElement(node.children[i]));
      }
    }
    return wrapperEl;
  }

  function reconcileNode(node, parentEl, nextSeenIds) {
    if (node.id && elementsById.has(node.id)) {
      const ref = elementsById.get(node.id);
      if (ref.nodeType === node.type) {
        nextSeenIds.add(node.id);
        patchExistingNode(ref, node);
        if (ref.childrenMountEl && Array.isArray(node.children)) {
          const desiredChildren = [];
          for (let i = 0; i < node.children.length; i += 1) {
            desiredChildren.push(reconcileNode(node.children[i], ref.childrenMountEl, nextSeenIds));
          }
          syncChildOrder(ref.childrenMountEl, desiredChildren, ref.labelEl);
        }
        return ref.wrapperEl;
      }
    }
    const freshEl = buildNodeElement(node);
    if (node.id) nextSeenIds.add(node.id);
    if (Array.isArray(node.children)) {
      collectIds(node, nextSeenIds);
    }
    return freshEl;
  }

  function collectIds(node, outSet) {
    if (!node || typeof node !== 'object') return;
    if (node.id) outSet.add(node.id);
    if (Array.isArray(node.children)) {
      for (let i = 0; i < node.children.length; i += 1) collectIds(node.children[i], outSet);
    }
  }

  function syncChildOrder(mountEl, desiredChildren, keepFirstHeaderEl) {
    const startIdx = keepFirstHeaderEl && mountEl.firstChild === keepFirstHeaderEl ? 1 : 0;
    const desiredSet = new Set(desiredChildren);
    const existing = [];
    for (let i = startIdx; i < mountEl.childNodes.length; i += 1) {
      existing.push(mountEl.childNodes[i]);
    }
    for (let i = 0; i < existing.length; i += 1) {
      if (!desiredSet.has(existing[i])) {
        mountEl.removeChild(existing[i]);
      }
    }
    for (let i = 0; i < desiredChildren.length; i += 1) {
      const target = desiredChildren[i];
      const currentAtSlot = mountEl.childNodes[startIdx + i] || null;
      if (currentAtSlot !== target) {
        if (typeof mountEl.insertBefore === 'function') {
          mountEl.insertBefore(target, currentAtSlot);
        } else {
          mountEl.appendChild(target);
        }
      }
    }
  }

  // Initial mount
  while (containerEl.firstChild) containerEl.removeChild(containerEl.firstChild);
  const rootEl = buildNodeElement(currentTree);
  containerEl.appendChild(rootEl);

  let lastUpdateSignature = null;
  try {
    lastUpdateSignature = JSON.stringify({ tree: currentTree, state: currentState });
  } catch (_e) {}

  function update(nextTree, nextState) {
    const resolvedState = nextState && typeof nextState === 'object' ? { ...nextState } : currentState;
    const resolvedTree = nextTree || currentTree;
    let nextSignature = null;
    try {
      nextSignature = JSON.stringify({ tree: resolvedTree, state: resolvedState });
    } catch (_e) {}
    if (nextSignature !== null && nextSignature === lastUpdateSignature) {
      return;
    }
    if (nextState && typeof nextState === 'object') {
      currentState = resolvedState;
    }
    if (nextTree) {
      const check = validateUiTree(nextTree);
      if (!check.ok) {
        throw new Error(`${check.reason}: ${(check.errors || []).join('; ')}`);
      }
      const nextSeenIds = new Set();
      const nextRootEl = reconcileNode(nextTree, containerEl, nextSeenIds);
      if (nextRootEl !== containerEl.firstChild) {
        while (containerEl.firstChild) containerEl.removeChild(containerEl.firstChild);
        containerEl.appendChild(nextRootEl);
      }
      for (const oldId of Array.from(elementsById.keys())) {
        if (!nextSeenIds.has(oldId)) elementsById.delete(oldId);
      }
      currentTree = nextTree;
    } else {
      syncVisibilityAndDisabled(currentTree);
    }
    lastUpdateSignature = nextSignature;
  }

  function getState() {
    return { ...currentState };
  }

  function getElementById(nodeId) {
    const ref = elementsById.get(nodeId);
    return ref ? ref.controlEl || ref.wrapperEl : null;
  }

  return Object.freeze({
    update,
    getState,
    getElementById,
  });
}

function normalizeHeaderLang(locale) {
  return String(locale || '').trim().toLowerCase().startsWith('ko') ? 'ko' : 'en';
}

function createHeaderLocaleSwitch(doc, themeAndI18n) {
  const group = doc.createElement('div');
  group.className = 'ag-ui-lang-switch';
  group.setAttribute('role', 'group');
  group.setAttribute('aria-label', 'Language');
  group.setAttribute('data-addon-host-control', 'locale-switch');

  const defs = [
    { code: 'ko', label: '한국어' },
    { code: 'en', label: 'EN' },
  ];
  const buttons = [];
  const sync = (nextLocale) => {
    const active = normalizeHeaderLang(
      nextLocale !== undefined
        ? nextLocale
        : themeAndI18n && typeof themeAndI18n.getLocale === 'function'
          ? themeAndI18n.getLocale()
          : 'en'
    );
    for (let i = 0; i < buttons.length; i += 1) {
      const entry = buttons[i];
      entry.btn.setAttribute('aria-pressed', active === entry.code ? 'true' : 'false');
    }
  };

  for (let i = 0; i < defs.length; i += 1) {
    const def = defs[i];
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = 'ag-ui-lang-btn';
    btn.setAttribute('data-addon-host-lang', def.code);
    btn.textContent = def.label;
    btn.addEventListener('click', (ev) => {
      if (ev && ev.isTrusted === false) return;
      if (themeAndI18n && typeof themeAndI18n.setLocale === 'function') {
        themeAndI18n.setLocale(def.code);
      }
      sync(def.code);
    });
    buttons.push({ code: def.code, btn });
    group.appendChild(btn);
  }

  sync();

  let unsub = null;
  if (themeAndI18n && typeof themeAndI18n.onLocaleDidChange === 'function') {
    try {
      unsub = themeAndI18n.onLocaleDidChange((nextLocale) => {
        sync(nextLocale);
      });
    } catch (_e) {
      unsub = null;
    }
  }

  return Object.freeze({
    element: group,
    sync,
    dispose() {
      if (typeof unsub === 'function') {
        try {
          unsub();
        } catch (_e) {}
        unsub = null;
      }
    },
  });
}

function buildOverlayChrome(doc, shadowRoot, {
  title,
  displayName,
  tokenCss,
  closable = true,
  onClose,
  showLocaleSwitch = false,
  themeAndI18n = null,
}) {
  const styleEl = doc.createElement('style');
  styleEl.textContent = `${tokenCss || ''}\n${SCHEMA_UI_CSS}`;
  shadowRoot.appendChild(styleEl);

  const shell = doc.createElement('div');
  shell.className = 'ag-ui-shell';

  const header = doc.createElement('div');
  header.className = 'ag-ui-header';

  const meta = doc.createElement('div');
  meta.className = 'ag-ui-header-meta';

  let titleEl = null;
  if (title) {
    titleEl = doc.createElement('div');
    titleEl.className = 'ag-ui-title';
    titleEl.textContent = String(title);
    meta.appendChild(titleEl);
  }

  // Non-removable host-owned attribution badge
  const badge = doc.createElement('span');
  badge.className = 'ag-ui-attribution';
  badge.setAttribute('data-addon-host-attribution', '1');
  badge.textContent = `Addon: ${String(displayName || 'Unknown')}`;
  meta.appendChild(badge);
  header.appendChild(meta);

  let localeSwitch = null;
  const actionsWrap = doc.createElement('div');
  actionsWrap.className = 'ag-ui-header-actions';
  if (showLocaleSwitch && themeAndI18n && typeof themeAndI18n.setLocale === 'function') {
    localeSwitch = createHeaderLocaleSwitch(doc, themeAndI18n);
    actionsWrap.appendChild(localeSwitch.element);
  }

  if (closable) {
    const closeBtn = doc.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'ag-ui-close';
    closeBtn.setAttribute('aria-label', 'Close');
    closeBtn.textContent = '×';
    closeBtn.addEventListener('click', (ev) => {
      if (ev && ev.isTrusted === false) return;
      if (typeof onClose === 'function') onClose();
    });
    actionsWrap.appendChild(closeBtn);
  }

  if (actionsWrap.childNodes && actionsWrap.childNodes.length > 0) {
    header.appendChild(actionsWrap);
  }

  const body = doc.createElement('div');
  body.className = 'ag-ui-body';

  shell.appendChild(header);
  shell.appendChild(body);
  shadowRoot.appendChild(shell);

  const setTitle = (nextTitle) => {
    const text = String(nextTitle || '');
    if (!titleEl && text) {
      titleEl = doc.createElement('div');
      titleEl.className = 'ag-ui-title';
      if (typeof meta.insertBefore === 'function') {
        meta.insertBefore(titleEl, badge);
      } else {
        meta.appendChild(titleEl);
      }
    }
    if (titleEl) {
      titleEl.textContent = text;
    }
  };

  const disposeChrome = () => {
    if (localeSwitch && typeof localeSwitch.dispose === 'function') {
      localeSwitch.dispose();
      localeSwitch = null;
    }
  };

  return { shell, header, body, badge, titleEl, setTitle, disposeChrome };
}

module.exports = {
  SCHEMA_UI_CSS,
  createSchemaUiController,
  createHeaderLocaleSwitch,
  buildOverlayChrome,
};

  },
  "./toast-manager.js": function(module, exports, require) {
'use strict';

/**
 * Vendor-neutral Tier-1 Toast, Confirm & Prompt Manager (v3.0.0 — SOLID #0).
 *
 * - `showToast`: Shadow DOM live region (`role="status"`, `aria-live="polite"`), auto-dismiss,
 *   variant styling (`info | success | warning | error`), non-removable `Addon: <displayName>` label.
 * - `confirm` / `prompt`: Top Layer `<dialog>` with non-removable `Addon: <displayName>` badge,
 *   LIFO Escape / cancel handling, focus return, IME-safe Enter, and `ev.isTrusted` click check.
 */

const { buildOverlayChrome } = require('./ui-schema-renderer');
const { hardenReturnedPromise } = require('./promise-safe');

const TOAST_CSS = `
@keyframes ag-toast-in {
  from { opacity: 0; transform: translateY(8px) scale(0.98); }
  to { opacity: 1; transform: translateY(0) scale(1); }
}
.ag-toast-host {
  position: fixed;
  right: 16px;
  bottom: 16px;
  z-index: 2147483500;
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 240px;
  max-width: min(360px, calc(100vw - 32px));
  pointer-events: none;
  font-family: var(--ag-font, system-ui, -apple-system, sans-serif);
  -webkit-font-smoothing: antialiased;
}
.ag-toast {
  pointer-events: auto;
  background: var(--ag-surface, #161b24);
  color: var(--ag-text, #f1f5f9);
  border: 1px solid var(--ag-border-strong, rgba(255, 255, 255, 0.14));
  border-radius: 11px;
  padding: 10px 12px;
  box-shadow: var(--ag-shadow, 0 16px 36px rgba(0, 0, 0, 0.52));
  backdrop-filter: blur(12px);
  -webkit-backdrop-filter: blur(12px);
  display: flex;
  flex-direction: column;
  gap: 5px;
  animation: ag-toast-in 160ms ease-out;
}
.ag-toast[data-variant="success"] { border-left: 3px solid var(--ag-success, #4ade80); }
.ag-toast[data-variant="warning"] { border-left: 3px solid var(--ag-warning, #fbbf24); }
.ag-toast[data-variant="error"] { border-left: 3px solid var(--ag-danger, #ef4444); }
.ag-toast[data-variant="info"] { border-left: 3px solid var(--ag-accent, #38bdf8); }
.ag-toast-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.ag-toast-head-left {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.ag-toast-head-right {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}
.ag-toast-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex-shrink: 0;
  background: var(--ag-accent, #38bdf8);
}
.ag-toast[data-variant="success"] .ag-toast-dot { background: var(--ag-success, #4ade80); }
.ag-toast[data-variant="warning"] .ag-toast-dot { background: var(--ag-warning, #fbbf24); }
.ag-toast[data-variant="error"] .ag-toast-dot { background: var(--ag-danger, #ef4444); }
.ag-toast-title {
  font-weight: 600;
  font-size: 12px;
  color: var(--ag-text, #f1f5f9);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ag-toast-badge {
  font-size: 10px;
  font-weight: 500;
  color: var(--ag-text-muted, #94a3b8);
  background: rgba(148, 163, 184, 0.12);
  border: 1px solid var(--ag-border, rgba(255, 255, 255, 0.09));
  border-radius: 999px;
  padding: 1px 6px;
  max-width: 150px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ag-toast-close {
  appearance: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: none;
  background: transparent;
  color: var(--ag-text-muted, #94a3b8);
  border-radius: 6px;
  width: 22px;
  height: 22px;
  padding: 0;
  font-size: 14px;
  line-height: 1;
  cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease;
}
.ag-toast-close:hover {
  background: var(--ag-surface-hover, rgba(255, 255, 255, 0.09));
  color: var(--ag-text, #f1f5f9);
}
.ag-toast-close:focus-visible {
  outline: 2px solid var(--ag-primary, #2563eb);
  outline-offset: 1px;
}
.ag-toast-msg {
  font-size: 12.5px;
  line-height: 1.45;
  color: var(--ag-text, #f1f5f9);
  padding-left: 13px;
}
.ag-toast-actions { display: flex; gap: 6px; justify-content: flex-end; margin-top: 3px; }
.ag-toast-btn {
  appearance: none;
  border: 1px solid var(--ag-border-strong, rgba(255, 255, 255, 0.16));
  background: var(--ag-surface-elevated, rgba(255, 255, 255, 0.06));
  color: var(--ag-text, #f1f5f9);
  border-radius: 7px;
  padding: 4px 10px;
  font-size: 11.5px;
  font-weight: 500;
  cursor: pointer;
  transition: background-color 120ms ease, border-color 120ms ease;
}
.ag-toast-btn:hover {
  background: var(--ag-surface-hover, rgba(255, 255, 255, 0.11));
}
.ag-dialog-details {
  margin: 0;
  padding-left: 16px;
  font-size: 12px;
  color: var(--ag-text-muted, #94a3b8);
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.ag-dialog-code {
  margin: 0;
  padding: 9px 11px;
  border-radius: 8px;
  border: 1px solid var(--ag-border, rgba(255, 255, 255, 0.09));
  background: var(--ag-input-bg, rgba(9, 12, 18, 0.78));
  color: var(--ag-text, #f1f5f9);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11.5px;
  line-height: 1.45;
  overflow-x: auto;
  white-space: pre-wrap;
  word-break: break-all;
}
@media (prefers-reduced-motion: reduce) {
  .ag-toast { animation: none; }
  .ag-toast-close, .ag-toast-btn { transition: none; }
}
`;

const VARIANT_LABELS = Object.freeze({
  info: Object.freeze({ ko: '안내', en: 'Info' }),
  success: Object.freeze({ ko: '완료', en: 'Success' }),
  warning: Object.freeze({ ko: '주의', en: 'Warning' }),
  error: Object.freeze({ ko: '오류', en: 'Error' }),
});

function createToastAndDialogManager(
  doc,
  win,
  { themeAndI18n = null, extraNoTranslateAttributes = [], onPortalClaimChange = null } = {}
) {
  let toastHostEl = null;
  let toastShadowRoot = null;
  let toastListEl = null;
  const toastsByPlugin = new Map(); // pluginId -> Set<{ dismiss }>
  const dialogsByPlugin = new Map(); // pluginId -> Set<{ close }>
  let seq = 0;

  function applyNoTranslate(el) {
    if (!el || typeof el.setAttribute !== 'function') return;
    el.setAttribute('translate', 'no');
    el.setAttribute('data-addon-host-no-translate', 'true');
    el.setAttribute('data-addon-host-ignore', 'true');
    for (let i = 0; i < extraNoTranslateAttributes.length; i += 1) {
      el.setAttribute(extraNoTranslateAttributes[i], 'true');
    }
  }

  function ensureToastContainer() {
    if (toastListEl && toastHostEl && toastHostEl.isConnected !== false) return toastListEl;
    toastHostEl = doc.createElement('div');
    toastHostEl.setAttribute('data-addon-host-toast-root', '1');
    applyNoTranslate(toastHostEl);
    if (typeof toastHostEl.attachShadow === 'function') {
      toastShadowRoot = toastHostEl.attachShadow({ mode: 'open' });
      const styleEl = doc.createElement('style');
      const tokenCss = themeAndI18n ? themeAndI18n.buildTokenCss(themeAndI18n.getSnapshot().mode) : '';
      styleEl.textContent = `${tokenCss}\n${TOAST_CSS}`;
      toastShadowRoot.appendChild(styleEl);
      toastListEl = doc.createElement('div');
      toastListEl.className = 'ag-toast-host';
      toastListEl.setAttribute('role', 'region');
      toastListEl.setAttribute('aria-label', 'Addon Notifications');
      toastShadowRoot.appendChild(toastListEl);
    } else {
      toastListEl = toastHostEl;
    }
    const parent = doc.body || doc.documentElement;
    if (parent && typeof parent.appendChild === 'function') {
      parent.appendChild(toastHostEl);
    }
    return toastListEl;
  }

  function showToast(pluginMeta, opts = {}) {
    const spec = typeof opts === 'string' ? { message: opts } : opts || {};
    const list = ensureToastContainer();
    const id = `toast-${++seq}`;
    const variant = ['info', 'success', 'warning', 'error'].includes(spec.variant) ? spec.variant : 'info';

    const card = doc.createElement('div');
    card.className = 'ag-toast';
    card.setAttribute('role', 'status');
    card.setAttribute('aria-live', variant === 'error' ? 'assertive' : 'polite');
    card.setAttribute('data-variant', variant);
    card.setAttribute('data-addon-host-owner', pluginMeta.pluginId);
    card.setAttribute('data-toast-id', id);

    const resolveDefaultToastTitle = (v) => {
      const dict = VARIANT_LABELS[v] || VARIANT_LABELS.info;
      if (themeAndI18n && typeof themeAndI18n.t === 'function') {
        return themeAndI18n.t(dict.en, dict);
      }
      return dict.en;
    };

    const top = doc.createElement('div');
    top.className = 'ag-toast-top';

    const headLeft = doc.createElement('div');
    headLeft.className = 'ag-toast-head-left';
    const dotEl = doc.createElement('span');
    dotEl.className = 'ag-toast-dot';
    dotEl.setAttribute('aria-hidden', 'true');
    const titleEl = doc.createElement('span');
    titleEl.className = 'ag-toast-title';
    titleEl.textContent = String(spec.title || resolveDefaultToastTitle(variant));
    headLeft.appendChild(dotEl);
    headLeft.appendChild(titleEl);

    let timer = null;
    let dismissed = false;
    const dismiss = () => {
      if (dismissed) return;
      dismissed = true;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (card.parentNode && typeof card.parentNode.removeChild === 'function') {
        card.parentNode.removeChild(card);
      }
      const set = toastsByPlugin.get(pluginMeta.pluginId);
      if (set) set.delete(handle);
    };

    const headRight = doc.createElement('div');
    headRight.className = 'ag-toast-head-right';
    const badgeEl = doc.createElement('span');
    badgeEl.className = 'ag-toast-badge';
    badgeEl.setAttribute('data-addon-host-attribution', '1');
    badgeEl.textContent = `Addon: ${String(pluginMeta.displayName || pluginMeta.pluginId)}`;
    const closeBtn = doc.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'ag-toast-close';
    closeBtn.setAttribute('aria-label', 'Close');
    closeBtn.textContent = '×';
    closeBtn.addEventListener('click', (ev) => {
      if (ev && ev.isTrusted === false) return;
      dismiss();
    });
    headRight.appendChild(badgeEl);
    headRight.appendChild(closeBtn);

    top.appendChild(headLeft);
    top.appendChild(headRight);
    card.appendChild(top);

    const msgEl = doc.createElement('div');
    msgEl.className = 'ag-toast-msg';
    msgEl.textContent = String(spec.message || '');
    card.appendChild(msgEl);

    if (spec.action && typeof spec.action.label === 'string' && typeof spec.action.onClick === 'function') {
      const actionsRow = doc.createElement('div');
      actionsRow.className = 'ag-toast-actions';
      const actBtn = doc.createElement('button');
      actBtn.type = 'button';
      actBtn.className = 'ag-toast-btn';
      actBtn.textContent = spec.action.label;
      actBtn.addEventListener('click', (ev) => {
        if (ev && ev.isTrusted === false) return;
        try {
          spec.action.onClick();
        } catch (_e) {}
        dismiss();
      });
      actionsRow.appendChild(actBtn);
      card.appendChild(actionsRow);
    }

    list.appendChild(card);

    const durationMs = Number.isFinite(Number(spec.durationMs)) ? Number(spec.durationMs) : 4000;
    if (durationMs > 0) {
      timer = setTimeout(dismiss, durationMs);
    }

    const handle = Object.freeze({ id, dismiss });
    let set = toastsByPlugin.get(pluginMeta.pluginId);
    if (!set) {
      set = new Set();
      toastsByPlugin.set(pluginMeta.pluginId, set);
    }
    set.add(handle);
    return handle;
  }

  function openSimpleDialog(pluginMeta, mode, opts = {}) {
    return new Promise((resolve) => {
      const prevFocus = doc.activeElement || null;
      const dlg = doc.createElement('dialog');
      dlg.setAttribute('data-addon-host-modal-dialog', '1');
      dlg.setAttribute('data-addon-host-owner', pluginMeta.pluginId);
      dlg.setAttribute('role', 'dialog');
      dlg.setAttribute('aria-modal', 'true');
      applyNoTranslate(dlg);
      if (dlg.style) {
        dlg.style.position = 'fixed';
        dlg.style.inset = '0';
        dlg.style.margin = 'auto';
        dlg.style.padding = '0';
        dlg.style.border = 'none';
        dlg.style.background = 'transparent';
        dlg.style.maxWidth = 'min(420px, calc(100vw - 24px))';
        dlg.style.zIndex = '2147483400';
      }

      const wrap = doc.createElement('div');
      dlg.appendChild(wrap);
      const sr = typeof wrap.attachShadow === 'function' ? wrap.attachShadow({ mode: 'open' }) : wrap;
      const tokenCss = themeAndI18n ? themeAndI18n.buildTokenCss(themeAndI18n.getSnapshot().mode) : '';

      let settled = false;
      seq += 1;
      const claimId = `v3:dialog:${pluginMeta.pluginId}:${seq}`;
      const notifyPortalClaim = (active) => {
        if (typeof onPortalClaimChange === 'function') {
          try {
            onPortalClaimChange(claimId, active);
          } catch (_e) {}
        }
      };
      const finish = (value) => {
        if (settled) return;
        settled = true;
        notifyPortalClaim(false);
        const set = dialogsByPlugin.get(pluginMeta.pluginId);
        if (set) set.delete(tracker);
        try {
          if (typeof dlg.close === 'function' && dlg.open) dlg.close();
        } catch (_e) {}
        if (dlg.parentNode && typeof dlg.parentNode.removeChild === 'function') {
          dlg.parentNode.removeChild(dlg);
        }
        if (prevFocus && typeof prevFocus.focus === 'function') {
          try {
            prevFocus.focus();
          } catch (_e) {}
        }
        resolve(value);
      };

      const { body } = buildOverlayChrome(doc, sr, {
        title: String(opts.title || (mode === 'prompt' ? 'Input Required' : 'Confirm')),
        displayName: pluginMeta.displayName || pluginMeta.pluginId,
        tokenCss,
        closable: true,
        onClose: () => finish(mode === 'prompt' ? null : false),
      });

      if (opts.message) {
        const msg = doc.createElement('p');
        msg.className = 'ag-text';
        msg.textContent = String(opts.message);
        body.appendChild(msg);
      }

      if (mode === 'confirm' && opts.details !== undefined && opts.details !== null) {
        const detailItems = Array.isArray(opts.details) ? opts.details : [String(opts.details)];
        const filtered = detailItems.map((d) => String(d || '').trim()).filter(Boolean);
        if (filtered.length > 0) {
          const list = doc.createElement('ul');
          list.className = 'ag-dialog-details';
          for (let i = 0; i < filtered.length; i += 1) {
            const li = doc.createElement('li');
            li.textContent = filtered[i];
            list.appendChild(li);
          }
          body.appendChild(list);
        }
      }

      if (mode === 'confirm' && typeof opts.codeBlock === 'string' && opts.codeBlock) {
        const pre = doc.createElement('pre');
        pre.className = 'ag-dialog-code';
        const code = doc.createElement('code');
        code.textContent = opts.codeBlock;
        pre.appendChild(code);
        body.appendChild(pre);
      }

      let inputEl = null;
      if (mode === 'prompt') {
        inputEl = doc.createElement('input');
        inputEl.type = opts.inputType === 'password' ? 'password' : 'text';
        inputEl.className = 'ag-input';
        inputEl.value = opts.defaultValue !== undefined && opts.defaultValue !== null ? String(opts.defaultValue) : '';
        if (opts.placeholder) inputEl.setAttribute('placeholder', String(opts.placeholder));
        inputEl.addEventListener('keydown', (ev) => {
          if (!ev || ev.key !== 'Enter') return;
          if (ev.isComposing || ev.keyCode === 229 || ev.isTrusted === false) return;
          finish(inputEl.value);
        });
        body.appendChild(inputEl);
      }

      const btnRow = doc.createElement('div');
      btnRow.className = 'ag-row';
      if (btnRow.style) btnRow.style.justifyContent = 'flex-end';

      const cancelBtn = doc.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'ag-btn';
      cancelBtn.setAttribute('data-ag-dialog-cancel', '1');
      cancelBtn.textContent = String(opts.cancelLabel || 'Cancel');
      cancelBtn.addEventListener('click', (ev) => {
        if (ev && ev.isTrusted === false) return;
        finish(mode === 'prompt' ? null : false);
      });

      const confirmBtn = doc.createElement('button');
      confirmBtn.type = 'button';
      confirmBtn.className = 'ag-btn';
      confirmBtn.setAttribute('data-ag-dialog-confirm', '1');
      const confirmVariant =
        opts.destructive || opts.variant === 'danger'
          ? 'danger'
          : opts.variant === 'warning'
            ? 'warning'
            : 'primary';
      confirmBtn.setAttribute('data-variant', confirmVariant);
      confirmBtn.textContent = String(opts.confirmLabel || 'OK');
      confirmBtn.addEventListener('click', (ev) => {
        if (ev && ev.isTrusted === false) return;
        finish(mode === 'prompt' ? (inputEl ? inputEl.value : '') : true);
      });

      btnRow.appendChild(cancelBtn);
      btnRow.appendChild(confirmBtn);
      body.appendChild(btnRow);

      if (typeof dlg.addEventListener === 'function') {
        dlg.addEventListener('cancel', (ev) => {
          if (ev && typeof ev.preventDefault === 'function') ev.preventDefault();
          finish(mode === 'prompt' ? null : false);
        });
      }

      const tracker = { close: () => finish(mode === 'prompt' ? null : false) };
      let set = dialogsByPlugin.get(pluginMeta.pluginId);
      if (!set) {
        set = new Set();
        dialogsByPlugin.set(pluginMeta.pluginId, set);
      }
      set.add(tracker);

      const parent = doc.body || doc.documentElement;
      if (parent && typeof parent.appendChild === 'function') {
        parent.appendChild(dlg);
      }
      notifyPortalClaim(true);
      if (typeof dlg.showModal === 'function') {
        try {
          dlg.showModal();
        } catch (_e) {}
      }
      if (inputEl && typeof inputEl.focus === 'function') {
        try {
          inputEl.focus();
        } catch (_e) {}
      }
    });
  }

  function confirm(pluginMeta, opts) {
    return hardenReturnedPromise(openSimpleDialog(pluginMeta, 'confirm', typeof opts === 'string' ? { message: opts } : opts || {}));
  }

  function prompt(pluginMeta, opts) {
    return hardenReturnedPromise(openSimpleDialog(pluginMeta, 'prompt', typeof opts === 'string' ? { message: opts } : opts || {}));
  }

  function disposePlugin(pluginId) {
    const tSet = toastsByPlugin.get(pluginId);
    if (tSet) {
      Array.from(tSet).forEach((h) => h.dismiss());
      toastsByPlugin.delete(pluginId);
    }
    const dSet = dialogsByPlugin.get(pluginId);
    if (dSet) {
      Array.from(dSet).forEach((d) => d.close());
      dialogsByPlugin.delete(pluginId);
    }
  }

  return Object.freeze({
    showToast,
    confirm,
    prompt,
    disposePlugin,
  });
}

module.exports = {
  createToastAndDialogManager,
};

  },
  "./service-bus.js": function(module, exports, require) {
'use strict';

/**
 * Vendor-neutral Typed Service Bus with Default-Deny ACL & Proto-Key Stripping (v3.0.0 — SOLID #0).
 *
 * - Enforces `<pluginId>.<name>` namespace (or manifest-declared well-known `host.*` service slot).
 * - Default-deny `allowedCallers`: cross-plugin calls fail unless explicitly permitted.
 * - Deep clones and strips `__proto__` / `constructor` / `prototype` on every argument & return value
 *   (except for internal host-to-service wiring like `host.statusbar` accessed via `getInternalService`).
 */

const {
  validateServiceName,
  isCallerAllowed,
  sanitizeBusPayload,
} = require('../../core/service-bus-policy');
const {
  _Promise,
  _PromisePrototype,
  _PromiseThen,
  pinSafePromiseConstructor,
  shadowThenableOnResolvedValue,
  hardenReturnedPromise,
} = require('./promise-safe');

// NEW-BLK-01 / R3-BLK-01..03: Capture JS primordials at module load so shared World 998 prototype tampering cannot hijack host.statusbar, ACLs, or bus payloads.
const _Error = Error;
const _String = String;
const _ObjectCreate = Object.create;
const _ObjectDefineProperty = Object.defineProperty;
const _ObjectFreeze = Object.freeze;
const _ObjectKeys = Object.keys;
const _ObjectHasOwn = Function.prototype.call.bind(Object.prototype.hasOwnProperty);
const _ObjectGetPrototypeOf = Object.getPrototypeOf;
const _ArrayIsArray = Array.isArray;
const _Map = Map;
const _MapGet = Function.prototype.call.bind(Map.prototype.get);
const _MapSet = Function.prototype.call.bind(Map.prototype.set);
const _MapHas = Function.prototype.call.bind(Map.prototype.has);
const _MapDelete = Function.prototype.call.bind(Map.prototype.delete);
const _MapForEach = Function.prototype.call.bind(Map.prototype.forEach);
const _Set = Set;
const _SetHas = Function.prototype.call.bind(Set.prototype.has);
const _SetAdd = Function.prototype.call.bind(Set.prototype.add);
const _SetDelete = Function.prototype.call.bind(Set.prototype.delete);
const _SetForEach = Function.prototype.call.bind(Set.prototype.forEach);
const _StringStartsWith = Function.prototype.call.bind(String.prototype.startsWith);
const _ReflectApply = Reflect.apply;

function shadowThenableDeep(val) {
  // R6-BLK-02: Recursively shadow non-enumerable own `then: undefined` across the entire freshly
  // sanitized payload tree (objects, Arrays, Dates) so nested `.then(r => r.nested)`, awaited sync
  // `serviceBus.call`, and awaited service args cannot trigger a poisoned `Object.prototype.then`.
  if (val === null || typeof val !== 'object') {
    return val;
  }
  shadowThenableOnResolvedValue(val);
  if (_ArrayIsArray(val)) {
    for (let i = 0; i < val.length; i += 1) {
      if (_ObjectHasOwn(val, i)) {
        shadowThenableDeep(val[i]);
      }
    }
    return val;
  }
  const keys = _ObjectKeys(val);
  for (let i = 0; i < keys.length; i += 1) {
    const k = keys[i];
    if (_ObjectHasOwn(val, k)) {
      shadowThenableDeep(val[k]);
    }
  }
  return val;
}

function defineSafeDataProp(target, key, value) {
  const desc = _ObjectCreate(null);
  desc.value = value;
  desc.enumerable = true;
  desc.configurable = true;
  desc.writable = true;
  _ObjectDefineProperty(target, key, desc);
}

function pushSafe(arr, value) {
  defineSafeDataProp(arr, arr.length, value);
}

function getOwn(obj, key) {
  if (!obj || (typeof obj !== 'object' && typeof obj !== 'function')) return undefined;
  return _ObjectHasOwn(obj, key) ? obj[key] : undefined;
}

function copyArrayPlain(src) {
  const out = [];
  if (!_ArrayIsArray(src)) return out;
  for (let i = 0; i < src.length; i += 1) {
    if (_ObjectHasOwn(src, i)) {
      pushSafe(out, src[i]);
    }
  }
  return out;
}

function createServiceBus({ onServiceRegistryChange = null } = {}) {
  const services = new _Map(); // serviceName -> null-proto { providerPluginId, name, allowedCallers, impl }
  const serviceListeners = new _Map(); // serviceName -> Set<{ callerPluginId, cb }>

  function notifyChange(serviceName, action) {
    if (typeof onServiceRegistryChange === 'function') {
      try {
        onServiceRegistryChange(serviceName, action);
      } catch (_e) {}
    }
    const set = _MapGet(serviceListeners, serviceName);
    if (!set) return;
    const rec = _MapGet(services, serviceName) || null;
    const listeners = [];
    _SetForEach(set, (entry) => {
      pushSafe(listeners, entry);
    });
    for (let i = 0; i < listeners.length; i += 1) {
      const entry = listeners[i];
      const available = !!(rec && isCallerAllowed(rec.providerPluginId, entry.callerPluginId, rec.allowedCallers));
      if (!available && action === 'provide') continue;
      try {
        entry.cb(
          _ObjectFreeze(
            shadowThenableOnResolvedValue({
              serviceName,
              available,
              action,
            })
          )
        );
      } catch (_e) {}
    }
  }

  function provide(pluginMeta, serviceName, impl, opts) {
    // R3-BLK-03: Read every metadata/permission/opts property via own-property lookup only.
    const pluginId = getOwn(pluginMeta, 'pluginId');
    const trustLevel = getOwn(pluginMeta, 'trustLevel') || 'restricted';
    const isV3 = !!(getOwn(pluginMeta, 'sourceSchemaVersion') === 3 || getOwn(pluginMeta, 'apiVersion') === 3);
    const perms = getOwn(pluginMeta, 'permissions');
    const svcPerms = getOwn(perms, 'services');
    const rawProvide = getOwn(svcPerms, 'provide');
    const declaredProvide = _ArrayIsArray(rawProvide) ? rawProvide : [];
    let declaredEntry = null;
    for (let i = 0; i < declaredProvide.length; i += 1) {
      if (!_ObjectHasOwn(declaredProvide, i)) continue;
      const p = declaredProvide[i];
      if (p && typeof p === 'object' && getOwn(p, 'name') === serviceName) {
        declaredEntry = p;
        break;
      }
    }
    const isHostWellKnown = typeof serviceName === 'string' && _StringStartsWith(serviceName, 'host.');

    // BLK-01: Well-known `host.*` services strictly require trusted + manifest declaration.
    // Never honor plugin-supplied `opts.allowWellKnownHostServices`.
    if (isHostWellKnown && (trustLevel !== 'trusted' || !declaredEntry)) {
      throw new _Error(`ERR_SERVICE_HOST_TRUST_FORBIDDEN:${serviceName}`);
    }
    const allowWellKnown = isHostWellKnown && trustLevel === 'trusted' && !!declaredEntry;

    const nameOpts = _ObjectCreate(null);
    nameOpts.allowWellKnownHostServices = allowWellKnown;
    const nameCheck = validateServiceName(pluginId, serviceName, nameOpts);
    if (!nameCheck.ok) {
      throw new _Error(`${nameCheck.reason}:${serviceName}`);
    }
    // Enforce manifest declaration on v3 manifests
    if (isV3 && !declaredEntry) {
      throw new _Error(`ERR_SERVICE_NOT_DECLARED:${serviceName}`);
    }
    if (!impl || typeof impl !== 'object') {
      throw new _Error('ERR_INVALID_SERVICE_IMPL');
    }
    if (_MapHas(services, serviceName) && _MapGet(services, serviceName).providerPluginId !== pluginId) {
      throw new _Error(`ERR_SERVICE_ALREADY_PROVIDED:${serviceName}`);
    }

    // Runtime opts.allowedCallers may only narrow (never widen) manifest-declared allowedCallers;
    // visibility: 'host-only' narrows allowedCallers explicitly to [].
    const rawManifestCallers = getOwn(declaredEntry, 'allowedCallers');
    const manifestCallers = _ArrayIsArray(rawManifestCallers) ? copyArrayPlain(rawManifestCallers) : [];
    const optVisibility = getOwn(opts, 'visibility');
    const rawOptCallers = optVisibility === 'host-only' ? [] : getOwn(opts, 'allowedCallers');
    let allowedCallers;
    if (declaredEntry) {
      if (_ArrayIsArray(rawOptCallers)) {
        let hasWildcard = false;
        const allowedSet = new _Set();
        for (let i = 0; i < manifestCallers.length; i += 1) {
          if (manifestCallers[i] === '*') hasWildcard = true;
          _SetAdd(allowedSet, manifestCallers[i]);
        }
        if (hasWildcard) {
          allowedCallers = copyArrayPlain(rawOptCallers);
        } else {
          allowedCallers = [];
          for (let i = 0; i < rawOptCallers.length; i += 1) {
            if (!_ObjectHasOwn(rawOptCallers, i)) continue;
            const c = rawOptCallers[i];
            if (_SetHas(allowedSet, c)) pushSafe(allowedCallers, c);
          }
        }
      } else {
        allowedCallers = manifestCallers;
      }
    } else {
      allowedCallers = _ArrayIsArray(rawOptCallers) ? copyArrayPlain(rawOptCallers) : [];
    }

    const record = _ObjectCreate(null);
    record.providerPluginId = pluginId;
    record.name = serviceName;
    record.allowedCallers = _ObjectFreeze(allowedCallers);
    record.impl = impl;
    _MapSet(services, serviceName, _ObjectFreeze(record));
    notifyChange(serviceName, 'provide');

    return _ObjectFreeze({
      name: serviceName,
      dispose() {
        const cur = _MapGet(services, serviceName);
        if (cur && cur.providerPluginId === pluginId) {
          _MapDelete(services, serviceName);
          notifyChange(serviceName, 'dispose');
        }
      },
    });
  }

  function has(callerPluginId, serviceName) {
    const rec = _MapGet(services, serviceName);
    if (!rec) return false;
    return isCallerAllowed(rec.providerPluginId, callerPluginId, rec.allowedCallers);
  }

  function list(callerPluginId) {
    const out = [];
    _MapForEach(services, (rec) => {
      if (isCallerAllowed(rec.providerPluginId, callerPluginId, rec.allowedCallers)) {
        const keys = _ObjectKeys(rec.impl);
        const methods = [];
        for (let i = 0; i < keys.length; i += 1) {
          if (typeof rec.impl[keys[i]] === 'function') {
            pushSafe(methods, keys[i]);
          }
        }
        pushSafe(
          out,
          _ObjectFreeze(
            shadowThenableOnResolvedValue({
              name: rec.name,
              providerPluginId: rec.providerPluginId,
              methods: _ObjectFreeze(shadowThenableOnResolvedValue(methods)),
            })
          )
        );
      }
    });
    return _ObjectFreeze(shadowThenableOnResolvedValue(out));
  }

  function call(callerPluginId, serviceName, methodName) {
    const rec = _MapGet(services, serviceName);
    if (!rec) {
      throw new _Error(`ERR_SERVICE_NOT_FOUND:${serviceName}`);
    }
    if (!isCallerAllowed(rec.providerPluginId, callerPluginId, rec.allowedCallers)) {
      throw new _Error(`ERR_SERVICE_CALLER_FORBIDDEN:${callerPluginId}:${serviceName}`);
    }
    if (typeof methodName !== 'string' || !methodName || methodName === '__proto__' || methodName === 'constructor') {
      throw new _Error(`ERR_SERVICE_METHOD_INVALID:${_String(methodName)}`);
    }
    const fn = _ObjectHasOwn(rec.impl, methodName) ? rec.impl[methodName] : null;
    if (typeof fn !== 'function') {
      throw new _Error(`ERR_SERVICE_METHOD_NOT_FOUND:${serviceName}.${methodName}`);
    }
    // R3-BLK-01 / R6-BLK-02: Populate cleanArgs via defineSafeDataProp & deep-shadow own `then: undefined`.
    const cleanArgs = [];
    for (let i = 3; i < arguments.length; i += 1) {
      pushSafe(cleanArgs, shadowThenableDeep(sanitizeBusPayload(arguments[i])));
    }
    const ret = _ReflectApply(fn, undefined, cleanArgs);
    // R3-BLK-03 / R4-BLK-01: Only treat genuine native Promises as async, pin own constructor=undefined
    // before invoking _PromiseThen (defeating Promise[Symbol.species] & Promise.prototype.constructor),
    // and return a fresh hardened Promise immune to Promise.prototype.then / species tampering.
    if (ret !== null && typeof ret === 'object' && _ObjectGetPrototypeOf(ret) === _PromisePrototype) {
      pinSafePromiseConstructor(ret);
      const safePromise = new _Promise((resolve, reject) => {
        _PromiseThen(
          ret,
          (resolved) => {
            try {
              resolve(shadowThenableDeep(sanitizeBusPayload(resolved)));
            } catch (err) {
              reject(err);
            }
          },
          reject
        );
      });
      return hardenReturnedPromise(safePromise);
    }
    return shadowThenableDeep(sanitizeBusPayload(ret));
  }

  function onDidChange(callerPluginId, serviceName, cb) {
    if (typeof serviceName !== 'string' || !serviceName) {
      throw new _Error('ERR_INVALID_SERVICE_NAME');
    }
    if (typeof cb !== 'function') {
      throw new _Error('ERR_INVALID_SERVICE_LISTENER');
    }
    let set = _MapGet(serviceListeners, serviceName);
    if (!set) {
      set = new _Set();
      _MapSet(serviceListeners, serviceName, set);
    }
    const entry = { callerPluginId, cb };
    _SetAdd(set, entry);
    return () => {
      const curSet = _MapGet(serviceListeners, serviceName);
      if (!curSet) return;
      _SetDelete(curSet, entry);
      if (curSet.size === 0) {
        _MapDelete(serviceListeners, serviceName);
      }
    };
  }

  function whenReady(callerPluginId, serviceName, opts) {
    if (typeof serviceName !== 'string' || !serviceName) {
      throw new _Error('ERR_INVALID_SERVICE_NAME');
    }
    if (has(callerPluginId, serviceName)) {
      const p = new _Promise((resolve) => resolve(true));
      return hardenReturnedPromise(p);
    }
    const rawSignal = getOwn(opts, 'signal');
    if (rawSignal && rawSignal.aborted) {
      const p = new _Promise((resolve) => resolve(false));
      return hardenReturnedPromise(p);
    }
    const rawTimeout = Number(getOwn(opts, 'timeoutMs'));
    const timeoutMs = Number.isFinite(rawTimeout) && rawTimeout > 0 ? rawTimeout : 10000;
    const p = new _Promise((resolve) => {
      let settled = false;
      let timer = null;
      let unsub = null;
      const cleanup = () => {
        if (timer !== null) {
          clearTimeout(timer);
          timer = null;
        }
        if (typeof unsub === 'function') {
          try {
            unsub();
          } catch (_e) {}
          unsub = null;
        }
        if (rawSignal && typeof rawSignal.removeEventListener === 'function') {
          try {
            rawSignal.removeEventListener('abort', onAbort);
          } catch (_e) {}
        }
      };
      const finish = (ready) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(!!ready);
      };
      const onAbort = () => finish(false);
      unsub = onDidChange(callerPluginId, serviceName, (ev) => {
        if (ev && ev.available) finish(true);
      });
      if (rawSignal && typeof rawSignal.addEventListener === 'function') {
        rawSignal.addEventListener('abort', onAbort, { once: true });
      }
      timer = setTimeout(() => finish(false), timeoutMs);
    });
    return hardenReturnedPromise(p);
  }

  function getInternalService(serviceName) {
    return _MapGet(services, serviceName) || null;
  }

  function disposePlugin(pluginId) {
    const toRemove = [];
    _MapForEach(services, (rec, name) => {
      if (rec.providerPluginId === pluginId) {
        pushSafe(toRemove, name);
      }
    });
    for (let i = 0; i < toRemove.length; i += 1) {
      _MapDelete(services, toRemove[i]);
      notifyChange(toRemove[i], 'dispose');
    }
    const listenerTopics = [];
    _MapForEach(serviceListeners, (set, svcName) => {
      const dead = [];
      _SetForEach(set, (entry) => {
        if (entry.callerPluginId === pluginId) pushSafe(dead, entry);
      });
      for (let i = 0; i < dead.length; i += 1) {
        _SetDelete(set, dead[i]);
      }
      if (set.size === 0) pushSafe(listenerTopics, svcName);
    });
    for (let i = 0; i < listenerTopics.length; i += 1) {
      _MapDelete(serviceListeners, listenerTopics[i]);
    }
  }

  return _ObjectFreeze({
    provide,
    has,
    list,
    call,
    onDidChange,
    whenReady,
    getInternalService,
    disposePlugin,
  });
}

module.exports = {
  createServiceBus,
};

  },
  "./event-bus.js": function(module, exports, require) {
'use strict';

/**
 * Vendor-neutral Plugin Event Bus with Payload Sanitization & Auto-Dispose (v3.0.0 — SOLID #0).
 */

const { sanitizeBusPayload } = require('../../core/service-bus-policy');
const { observeAsyncValue } = require('./promise-safe');

const _String = String;
const _uncurry = Function.prototype.bind.bind(Function.prototype.call);
const _strTrim = _uncurry(String.prototype.trim);
const _strToLowerCase = _uncurry(String.prototype.toLowerCase);
const _strStartsWith = _uncurry(String.prototype.startsWith);
const _ObjectFreeze = Object.freeze;
const _Map = Map;
const _mapGet = _uncurry(Map.prototype.get);
const _mapSet = _uncurry(Map.prototype.set);
const _mapDelete = _uncurry(Map.prototype.delete);
const _mapForEach = _uncurry(Map.prototype.forEach);
const _Set = Set;
const _setAdd = _uncurry(Set.prototype.add);
const _setDelete = _uncurry(Set.prototype.delete);
const _setForEach = _uncurry(Set.prototype.forEach);
const _setSizeGet = _uncurry(Object.getOwnPropertyDescriptor(Set.prototype, 'size').get);
const _arrayPush = _uncurry(Array.prototype.push);

function snapshotSet(set) {
  const out = [];
  _setForEach(set, (item) => {
    _arrayPush(out, item);
  });
  return out;
}

function snapshotMapEntries(map) {
  const out = [];
  _mapForEach(map, (val, key) => {
    _arrayPush(out, [key, val]);
  });
  return out;
}

function createEventBus({ reportPluginError = () => {} } = {}) {
  const listenersByTopic = new _Map(); // topic -> Set<{ pluginId, handler, once }>

  function normalizeTopic(topic) {
    if (typeof topic !== 'string') return '';
    return _strTrim(topic);
  }

  function isReservedHostTopic(cleanTopic) {
    const lower = _strToLowerCase(cleanTopic);
    return _strStartsWith(lower, 'host:');
  }

  function on(pluginId, topic, handler, { once = false } = {}) {
    const cleanTopic = normalizeTopic(topic);
    if (!cleanTopic) throw new Error('ERR_INVALID_EVENT_TOPIC');
    if (typeof handler !== 'function') throw new Error('ERR_INVALID_EVENT_HANDLER');
    let set = _mapGet(listenersByTopic, cleanTopic);
    if (!set) {
      set = new _Set();
      _mapSet(listenersByTopic, cleanTopic, set);
    }
    const entry = { pluginId, handler, once: Boolean(once) };
    _setAdd(set, entry);
    return () => {
      _setDelete(set, entry);
      if (_setSizeGet(set) === 0) _mapDelete(listenersByTopic, cleanTopic);
    };
  }

  function once(pluginId, topic, handler) {
    return on(pluginId, topic, handler, { once: true });
  }

  function emit(pluginId, topic, payload) {
    const cleanTopic = normalizeTopic(topic);
    if (!cleanTopic) throw new Error('ERR_INVALID_EVENT_TOPIC');
    // Reserve host:* event namespace exclusively for __host__ using uncurried primordials.
    if (isReservedHostTopic(cleanTopic) && pluginId !== '__host__') {
      throw new Error('ERR_RESERVED_HOST_EVENT_TOPIC');
    }
    const set = _mapGet(listenersByTopic, cleanTopic);
    if (!set || _setSizeGet(set) === 0) return 0;
    const cleanPayload = payload === undefined ? undefined : sanitizeBusPayload(payload);
    const snapshot = snapshotSet(set);
    let delivered = 0;
    for (let i = 0; i < snapshot.length; i += 1) {
      const entry = snapshot[i];
      if (entry.once) _setDelete(set, entry);
      delivered += 1;
      try {
        const ret = entry.handler(
          cleanPayload === undefined ? undefined : sanitizeBusPayload(cleanPayload),
          _ObjectFreeze({ topic: cleanTopic, sourcePluginId: pluginId })
        );
        observeAsyncValue(ret, undefined, (err) => {
          reportPluginError(entry.pluginId, err && err.message ? err.message : _String(err));
          return undefined;
        });
      } catch (err) {
        reportPluginError(entry.pluginId, err && err.message ? err.message : _String(err));
      }
    }
    if (_setSizeGet(set) === 0) _mapDelete(listenersByTopic, cleanTopic);
    return delivered;
  }

  function disposePlugin(pluginId) {
    const entries = snapshotMapEntries(listenersByTopic);
    for (let i = 0; i < entries.length; i += 1) {
      const topic = entries[i][0];
      const set = entries[i][1];
      const listeners = snapshotSet(set);
      for (let j = 0; j < listeners.length; j += 1) {
        const entry = listeners[j];
        if (entry.pluginId === pluginId) _setDelete(set, entry);
      }
      if (_setSizeGet(set) === 0) _mapDelete(listenersByTopic, topic);
    }
  }

  return _ObjectFreeze({
    on,
    once,
    emit,
    disposePlugin,
  });
}

module.exports = {
  createEventBus,
};

  },
  "./storage-v3.js": function(module, exports, require) {
'use strict';

/**
 * Vendor-neutral Plugin-Scoped KV Storage with Host-File Persistence, TTL, Batch Save & `onDidChange` (v3.4.0 — SOLID #0).
 *
 * - Strictly scoped per plugin (`storageNamespace`).
 * - Supports async `get(key)`, `getAll()`, `set(key, value, { ttlMs? })`, `setMany(entries, { ttlMs? })`,
 *   `delete(key)`, `keys()`, `clear()`, `onDidChange(cb)`, and sync `getPersistenceMode()`.
 * - On Desktop Electron, persists durably via `hostBridge.writePluginStorage` (`HOST_DATA_DIR/plugin-storage/<pluginId>.json`),
 *   making plugin storage 100% immune to `127.0.0.1:<random-port>` origin rotation restarts.
 * - On Remote Web, persists via isolated extension/userscript storage (`GM_*` / `chrome.storage.local`).
 * - Falls back cleanly to `localStorage` or in-memory storage when no host storage bridge is attached.
 */

const { sanitizeBusPayload } = require('../../core/service-bus-policy');
const { makeResolvedPromise, makeRejectedPromise, safeResolveAndThen, shadowThenableOnResolvedValue } = require('./promise-safe');

const _ObjectFreeze = Object.freeze;
const _ObjectCreate = Object.create;
const _ObjectDefineProperty = Object.defineProperty;
const _ObjectEntries = Object.entries;
const _ObjectKeys = Object.keys;
const _ObjectHasOwn = Function.prototype.call.bind(Object.prototype.hasOwnProperty);
const _ArrayIsArray = Array.isArray;
const _DateNow = Date.now;
const _Number = Number;
const _NumberIsFinite = Number.isFinite;
const _Error = Error;
const _JSONStringify = JSON.stringify;
const _JSONParse = JSON.parse;
const _StringCharCodeAt = Function.prototype.call.bind(String.prototype.charCodeAt);
const _TextEncoder = typeof TextEncoder === 'function' ? new TextEncoder() : null;
const _TextEncoderEncode = _TextEncoder ? Function.prototype.call.bind(TextEncoder.prototype.encode) : null;
const _Map = Map;
const _MapGet = Function.prototype.call.bind(Map.prototype.get);
const _MapSet = Function.prototype.call.bind(Map.prototype.set);
const _MapDelete = Function.prototype.call.bind(Map.prototype.delete);
const _MapClear = Function.prototype.call.bind(Map.prototype.clear);
const _MapForEach = Function.prototype.call.bind(Map.prototype.forEach);
const _Set = Set;
const _SetHas = Function.prototype.call.bind(Set.prototype.has);
const _SetAdd = Function.prototype.call.bind(Set.prototype.add);
const _SetDelete = Function.prototype.call.bind(Set.prototype.delete);
const _SetClear = Function.prototype.call.bind(Set.prototype.clear);
const _SetForEach = Function.prototype.call.bind(Set.prototype.forEach);

const FORBIDDEN_KEYS = new _Set(['__proto__', 'constructor', 'prototype']);

function defineSafeDataProp(target, key, value) {
  const desc = _ObjectCreate(null);
  desc.value = value;
  desc.enumerable = true;
  desc.writable = true;
  desc.configurable = true;
  _ObjectDefineProperty(target, key, desc);
}

function pushSafe(arr, value) {
  defineSafeDataProp(arr, arr.length, value);
}

function getOwn(obj, key) {
  if (!obj || (typeof obj !== 'object' && typeof obj !== 'function')) return undefined;
  return _ObjectHasOwn(obj, key) ? obj[key] : undefined;
}

function makeStorageRecord(v, exp) {
  const rec = _ObjectCreate(null);
  rec.v = v;
  rec.exp = exp;
  return rec;
}

function fallbackUtf8ByteLength(str) {
  let bytes = 0;
  for (let i = 0; i < str.length; i += 1) {
    const code = _StringCharCodeAt(str, i);
    if (code <= 0x7f) {
      bytes += 1;
    } else if (code <= 0x7ff) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
      const next = _StringCharCodeAt(str, i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

function utf8ByteLength(str) {
  if (typeof str !== 'string' || str.length === 0) return 0;
  return _TextEncoder && _TextEncoderEncode ? _TextEncoderEncode(_TextEncoder, str).length : fallbackUtf8ByteLength(str);
}

function serializeLiveBucketMap(map, now) {
  const obj = _ObjectCreate(null);
  const expired = [];
  _MapForEach(map, (rec, k) => {
    if (rec.exp !== null && rec.exp <= now) {
      pushSafe(expired, k);
    } else {
      obj[k] = makeStorageRecord(rec.v, rec.exp);
    }
  });
  for (let i = 0; i < expired.length; i += 1) {
    _MapDelete(map, expired[i]);
  }
  return obj;
}

function buildProjectedStorageMap(map, patchEntries, now) {
  const projected = _ObjectCreate(null);
  const patchKeys = new _Set();
  for (let i = 0; i < patchEntries.length; i += 1) {
    _SetAdd(patchKeys, patchEntries[i].key);
  }
  _MapForEach(map, (rec, existingKey) => {
    if (_SetHas(patchKeys, existingKey) || (rec.exp !== null && rec.exp <= now)) return;
    projected[existingKey] = makeStorageRecord(rec.v, rec.exp);
  });
  for (let i = 0; i < patchEntries.length; i += 1) {
    const p = patchEntries[i];
    projected[p.key] = makeStorageRecord(p.val, p.exp);
  }
  return projected;
}

function buildProjectedMapExcludingKey(map, excludedKey, now) {
  const projected = _ObjectCreate(null);
  _MapForEach(map, (rec, existingKey) => {
    if (existingKey === excludedKey || (rec.exp !== null && rec.exp <= now)) return;
    projected[existingKey] = makeStorageRecord(rec.v, rec.exp);
  });
  return projected;
}

function collectLiveStorageKeys(map, now) {
  const out = [];
  const expired = [];
  _MapForEach(map, (rec, k) => {
    if (rec.exp !== null && rec.exp <= now) {
      pushSafe(expired, k);
    } else {
      pushSafe(out, k);
    }
  });
  for (let i = 0; i < expired.length; i += 1) {
    _MapDelete(map, expired[i]);
  }
  return { keys: out, pruned: expired.length > 0 };
}

function populateMapFromObject(map, parsed) {
  if (!parsed || typeof parsed !== 'object' || _ArrayIsArray(parsed)) return;
  const now = _DateNow();
  const entries = _ObjectEntries(parsed);
  for (let i = 0; i < entries.length; i += 1) {
    const k = entries[i][0];
    const rec = entries[i][1];
    if (_SetHas(FORBIDDEN_KEYS, k) || !rec || typeof rec !== 'object' || _ArrayIsArray(rec)) continue;
    const rawExp = getOwn(rec, 'exp');
    if (typeof rawExp === 'number' && rawExp <= now) continue;
    _MapSet(map, k, makeStorageRecord(sanitizeBusPayload(getOwn(rec, 'v')), typeof rawExp === 'number' ? rawExp : null));
  }
}

function createStorageV3(win, { namespacePrefix = 'ag-v3-storage', getHostBridge = null } = {}) {
  const buckets = new _Map(); // pluginId -> { map: Map<k, { v, exp }>, listeners: Set<fn>, storageKey, hydratedFromHost }

  function activeHostBridge() {
    if (typeof getHostBridge !== 'function') return null;
    try {
      return getHostBridge() || null;
    } catch (_e) {
      return null;
    }
  }

  function hasHostStorageWriter() {
    const hb = activeHostBridge();
    return !!(hb && typeof hb.writePluginStorage === 'function');
  }

  function resolveBackingStore() {
    try {
      if (win && win.localStorage && typeof win.localStorage.getItem === 'function') {
        return win.localStorage;
      }
    } catch (_e) {}
    return null;
  }

  function resolvePersistenceMode() {
    const hb = activeHostBridge();
    if (hb && typeof hb.writePluginStorage === 'function') {
      if (typeof hb.getStoragePersistenceMode === 'function') {
        try {
          const mode = hb.getStoragePersistenceMode();
          if (typeof mode === 'string' && mode) return mode;
        } catch (_e) {}
      }
      return 'host-file';
    }
    return resolveBackingStore() ? 'local-storage' : 'memory';
  }

  function getBucket(pluginId, customNamespace) {
    let bucket = _MapGet(buckets, pluginId);
    if (bucket) return bucket;
    const ns = typeof customNamespace === 'string' && customNamespace ? customNamespace : pluginId;
    const storageKey = `${namespacePrefix}:${ns}`;
    const map = new _Map();
    if (!hasHostStorageWriter()) {
      const store = resolveBackingStore();
      if (store) {
        try {
          const raw = store.getItem(storageKey);
          if (raw) populateMapFromObject(map, _JSONParse(raw));
        } catch (_e) {}
      }
    }
    bucket = {
      map,
      listeners: new _Set(),
      storageKey,
      hydratedFromHost: false,
      queue: makeResolvedPromise(undefined),
    };
    _MapSet(buckets, pluginId, bucket);
    return bucket;
  }

  function hydrateBucket(pluginId, snapshotObj, customNamespace = null) {
    if (typeof pluginId !== 'string' || !pluginId) return false;
    const bucket = getBucket(pluginId, customNamespace);
    if (snapshotObj && typeof snapshotObj === 'object' && !_ArrayIsArray(snapshotObj)) {
      _MapClear(bucket.map);
      populateMapFromObject(bucket.map, snapshotObj);
      bucket.hydratedFromHost = true;
      return true;
    }
    return false;
  }

  function persistRawJsonLocal(bucket, rawJson) {
    const store = resolveBackingStore();
    if (!store) return;
    try {
      store.setItem(bucket.storageKey, rawJson);
    } catch (_e) {}
  }

  function persistRawJsonDurable(pluginId, bucket, rawJson, returnValue) {
    const hb = activeHostBridge();
    if (hb && typeof hb.writePluginStorage === 'function') {
      return safeResolveAndThen(hb.writePluginStorage(pluginId, rawJson), (res) => {
        if (!res || getOwn(res, 'ok') !== true) {
          throw new _Error((res && getOwn(res, 'reason')) || 'ERR_STORAGE_WRITE_FAILED');
        }
        return returnValue;
      });
    }
    persistRawJsonLocal(bucket, rawJson);
    return makeResolvedPromise(returnValue);
  }

  function persistBucketDurable(pluginId, bucket, returnValue) {
    const obj = serializeLiveBucketMap(bucket.map, _DateNow());
    const rawJson = _JSONStringify(obj) || '{}';
    return persistRawJsonDurable(pluginId, bucket, rawJson, returnValue);
  }

  function enqueueBucketOp(bucket, fn) {
    const run = () => {
      try {
        return makeResolvedPromise(fn());
      } catch (err) {
        return makeRejectedPromise(err);
      }
    };
    const nextP = safeResolveAndThen(bucket.queue, run, run);
    bucket.queue = safeResolveAndThen(
      nextP,
      () => undefined,
      () => undefined
    );
    return nextP;
  }

  function buildSafeChangeEvent(key, oldValue, newValue) {
    const ev = {};
    defineSafeDataProp(ev, 'key', key);
    defineSafeDataProp(ev, 'oldValue', oldValue);
    defineSafeDataProp(ev, 'newValue', newValue);
    return _ObjectFreeze(ev);
  }

  function emitChange(bucket, change) {
    const cbs = [];
    _SetForEach(bucket.listeners, (cb) => {
      pushSafe(cbs, cb);
    });
    for (let i = 0; i < cbs.length; i += 1) {
      try {
        cbs[i](change);
      } catch (_e) {}
    }
  }

  function createPluginStorage(pluginId, { namespace = null, maxBytes = 65536, assertActive = () => {}, registerDisposer = () => {} } = {}) {
    const bucket = getBucket(pluginId, namespace);

    function runStorageOp(fn) {
      try {
        assertActive();
        return makeResolvedPromise(fn());
      } catch (err) {
        return makeRejectedPromise(err);
      }
    }

    function runSerializedWriteOp(fn) {
      return enqueueBucketOp(bucket, () => {
        assertActive();
        return fn();
      });
    }

    function assertValidKey(key) {
      if (typeof key !== 'string' || !key || _SetHas(FORBIDDEN_KEYS, key)) {
        throw new _Error('ERR_INVALID_STORAGE_KEY');
      }
    }

    function pruneExpiredKeys(now) {
      const expired = [];
      _MapForEach(bucket.map, (rec, k) => {
        if (rec.exp !== null && rec.exp <= now) {
          pushSafe(expired, k);
        }
      });
      for (let i = 0; i < expired.length; i += 1) {
        _MapDelete(bucket.map, expired[i]);
      }
    }

    function persistExpiryCleanup(returnValue) {
      return runSerializedWriteOp(() => {
        pruneExpiredKeys(_DateNow());
        return persistBucketDurable(pluginId, bucket, returnValue);
      });
    }

    function applyBatchWriteCore(rawEntries, opts = {}) {
      const rawTtl = getOwn(opts, 'ttlMs');
      const ttlMs = _NumberIsFinite(_Number(rawTtl)) && _Number(rawTtl) > 0 ? _Number(rawTtl) : null;
      const now = _DateNow();
      const exp = ttlMs ? now + ttlMs : null;
      const normalized = [];
      for (let i = 0; i < rawEntries.length; i += 1) {
        const pair = rawEntries[i];
        const key = pair[0];
        assertValidKey(key);
        const cleanVal = sanitizeBusPayload(pair[1]);
        const serialized = _JSONStringify(cleanVal);
        if (serialized && utf8ByteLength(serialized) > maxBytes) {
          throw new _Error('ERR_STORAGE_QUOTA_EXCEEDED');
        }
        const entry = _ObjectCreate(null);
        entry.key = key;
        entry.val = cleanVal;
        entry.exp = exp;
        pushSafe(normalized, entry);
      }
      const projected = buildProjectedStorageMap(bucket.map, normalized, now);
      const totalSerialized = _JSONStringify(projected) || '{}';
      if (utf8ByteLength(totalSerialized) > maxBytes) {
        throw new _Error('ERR_STORAGE_QUOTA_EXCEEDED');
      }

      const changes = [];
      for (let i = 0; i < normalized.length; i += 1) {
        const item = normalized[i];
        const prevRec = _MapGet(bucket.map, item.key);
        const oldValue =
          prevRec && (prevRec.exp === null || prevRec.exp > now) ? sanitizeBusPayload(prevRec.v) : undefined;
        pushSafe(changes, buildSafeChangeEvent(item.key, oldValue, sanitizeBusPayload(item.val)));
      }

      return safeResolveAndThen(persistRawJsonDurable(pluginId, bucket, totalSerialized, true), () => {
        pruneExpiredKeys(now);
        for (let i = 0; i < normalized.length; i += 1) {
          const item = normalized[i];
          _MapSet(bucket.map, item.key, makeStorageRecord(item.val, item.exp));
        }
        for (let i = 0; i < changes.length; i += 1) {
          emitChange(bucket, changes[i]);
        }
        return true;
      });
    }

    return _ObjectFreeze({
      get(key) {
        return runStorageOp(() => {
          assertValidKey(key);
          const rec = _MapGet(bucket.map, key);
          if (!rec) return undefined;
          if (rec.exp !== null && rec.exp <= _DateNow()) {
            _MapDelete(bucket.map, key);
            return persistExpiryCleanup(undefined);
          }
          return sanitizeBusPayload(rec.v);
        });
      },

      getAll() {
        return runStorageOp(() => {
          const now = _DateNow();
          const out = {};
          const expired = [];
          _MapForEach(bucket.map, (rec, k) => {
            if (rec.exp !== null && rec.exp <= now) {
              pushSafe(expired, k);
            } else {
              defineSafeDataProp(out, k, sanitizeBusPayload(rec.v));
            }
          });
          shadowThenableOnResolvedValue(out);
          if (expired.length > 0) {
            for (let i = 0; i < expired.length; i += 1) {
              _MapDelete(bucket.map, expired[i]);
            }
            return persistExpiryCleanup(out);
          }
          return out;
        });
      },

      set(key, value, opts = {}) {
        return runSerializedWriteOp(() => applyBatchWriteCore([[key, value]], opts));
      },

      setMany(entriesObj, opts = {}) {
        return runSerializedWriteOp(() => {
          if (!entriesObj || typeof entriesObj !== 'object' || _ArrayIsArray(entriesObj)) {
            throw new _Error('ERR_INVALID_STORAGE_ENTRIES');
          }
          const keys = _ObjectKeys(entriesObj);
          const pairs = [];
          for (let i = 0; i < keys.length; i += 1) {
            const pair = [];
            pushSafe(pair, keys[i]);
            pushSafe(pair, getOwn(entriesObj, keys[i]));
            pushSafe(pairs, pair);
          }
          return applyBatchWriteCore(pairs, opts);
        });
      },

      delete(key) {
        return runSerializedWriteOp(() => {
          assertValidKey(key);
          const now = _DateNow();
          const prev = _MapGet(bucket.map, key);
          if (!prev) {
            return false;
          }
          const projected = buildProjectedMapExcludingKey(bucket.map, key, now);
          const rawJson = _JSONStringify(projected) || '{}';
          const change = buildSafeChangeEvent(
            key,
            prev.exp === null || prev.exp > now ? sanitizeBusPayload(prev.v) : undefined,
            undefined
          );
          return safeResolveAndThen(persistRawJsonDurable(pluginId, bucket, rawJson, true), () => {
            pruneExpiredKeys(now);
            _MapDelete(bucket.map, key);
            emitChange(bucket, change);
            return true;
          });
        });
      },

      keys() {
        return runStorageOp(() => {
          const { keys, pruned } = collectLiveStorageKeys(bucket.map, _DateNow());
          shadowThenableOnResolvedValue(keys);
          if (pruned) return persistExpiryCleanup(keys);
          return keys;
        });
      },

      clear() {
        return runSerializedWriteOp(() => {
          const change = buildSafeChangeEvent('*', undefined, undefined);
          return safeResolveAndThen(persistRawJsonDurable(pluginId, bucket, '{}', undefined), () => {
            _MapClear(bucket.map);
            emitChange(bucket, change);
            return undefined;
          });
        });
      },

      getPersistenceMode() {
        assertActive();
        return resolvePersistenceMode();
      },

      has(key) {
        return runStorageOp(() => {
          assertValidKey(key);
          const rec = _MapGet(bucket.map, key);
          if (!rec) return false;
          if (rec.exp !== null && rec.exp <= _DateNow()) {
            _MapDelete(bucket.map, key);
            return persistExpiryCleanup(false);
          }
          return true;
        });
      },

      getQuota() {
        return runStorageOp(() => {
          const now = _DateNow();
          const expired = [];
          const liveObj = _ObjectCreate(null);
          let keyCount = 0;
          _MapForEach(bucket.map, (rec, k) => {
            if (rec.exp !== null && rec.exp <= now) {
              pushSafe(expired, k);
            } else {
              liveObj[k] = makeStorageRecord(rec.v, rec.exp);
              keyCount += 1;
            }
          });
          const serialized = _JSONStringify(liveObj) || '{}';
          const usedBytes = utf8ByteLength(serialized);
          const remainingBytes = usedBytes >= maxBytes ? 0 : maxBytes - usedBytes;
          const summary = {};
          defineSafeDataProp(summary, 'usedBytes', usedBytes);
          defineSafeDataProp(summary, 'maxBytes', maxBytes);
          defineSafeDataProp(summary, 'remainingBytes', remainingBytes);
          defineSafeDataProp(summary, 'keyCount', keyCount);
          shadowThenableOnResolvedValue(summary);
          if (expired.length > 0) {
            for (let i = 0; i < expired.length; i += 1) {
              _MapDelete(bucket.map, expired[i]);
            }
            return persistExpiryCleanup(summary);
          }
          return summary;
        });
      },

      compareAndSet(key, expectedValue, nextValue, opts = {}) {
        return runSerializedWriteOp(() => {
          assertValidKey(key);
          const now = _DateNow();
          const rec = _MapGet(bucket.map, key);
          let currentLive = undefined;
          if (rec) {
            if (rec.exp !== null && rec.exp <= now) {
              _MapDelete(bucket.map, key);
            } else {
              currentLive = sanitizeBusPayload(rec.v);
            }
          }
          const cleanExpected = expectedValue === undefined ? undefined : sanitizeBusPayload(expectedValue);
          const curJson = currentLive === undefined ? undefined : _JSONStringify(currentLive);
          const expJson = cleanExpected === undefined ? undefined : _JSONStringify(cleanExpected);
          if (curJson !== expJson) {
            throw new _Error('ERR_STORAGE_CONFLICT');
          }
          return applyBatchWriteCore([[key, nextValue]], opts);
        });
      },

      onDidChange(cb) {
        assertActive();
        if (typeof cb !== 'function') throw new _Error('ERR_INVALID_STORAGE_LISTENER');
        _SetAdd(bucket.listeners, cb);
        const unsub = () => _SetDelete(bucket.listeners, cb);
        registerDisposer(unsub);
        return unsub;
      },
    });
  }

  function disposePlugin(pluginId) {
    const bucket = _MapGet(buckets, pluginId);
    if (bucket) {
      _SetClear(bucket.listeners);
    }
  }

  return _ObjectFreeze({
    hydrateBucket,
    createPluginStorage,
    disposePlugin,
  });
}

module.exports = {
  createStorageV3,
};

  },
  "./security-redactor.js": function(module, exports, require) {
'use strict';

/**
 * Renderer Security Redactor & Fail-Closed Error Sanitizer Facade (v4.1.0 — SOLID #0).
 *
 * Delegates linear-time text redaction to `src/core/text-redactor.js` and fail-closed
 * error sanitization to `src/core/diagnostic-normalizer.js`.
 */

const { REDACTED_MARKER, SENSITIVE_KEY_MAP, redactSensitiveText } = require('../../core/text-redactor');
const { sanitizeError } = require('../../core/diagnostic-normalizer');

module.exports = {
  REDACTED_MARKER,
  SENSITIVE_KEY_MAP,
  redactSensitiveText,
  sanitizeError,
};

  },
  "./browser-io.js": function(module, exports, require) {
'use strict';

/**
 * Sandboxed Browser IO Helper for AddonContextV3 (`clipboard`, `files`, `env.openExternal`) (v3.8.4 — SOLID #0).
 *
 * - Encapsulates `navigator.clipboard`, `Blob`/`URL.createObjectURL` downloads, and
 *   hidden `<input type="file">` reads inside the host kernel so plugins never touch
 *   `document.body` or raw browser globals directly.
 * - Primordial-safe & prototype-pollution resilient (Electron 45 Chromium World 998 hardened).
 */

const { makeResolvedPromise, invokePromiseSafe, _Promise, hardenReturnedPromise, shadowThenableOnResolvedValue } = require('./promise-safe');
const { validateRawUrlSyntax } = require('../../core/net-policy');
const { normalizeHostDiagnostic, deepFreezeDiagnostic } = require('../../core/diagnostic-normalizer');

const _Number = Number;
const _NumberIsFinite = Number.isFinite;
const _MathMin = Math.min;
const _MathMax = Math.max;
const _ObjectCreate = Object.create;
const _ObjectGetProtoOf = Object.getPrototypeOf;
const _ObjectFreeze = Object.freeze;
const _ObjectKeys = Object.keys;
const _StringTrim = Function.prototype.call.bind(String.prototype.trim);
const _StringSlice = Function.prototype.call.bind(String.prototype.slice);
const _StringIndexOf = Function.prototype.call.bind(String.prototype.indexOf);
const _StringLastIndexOf = Function.prototype.call.bind(String.prototype.lastIndexOf);
const _StringCharCodeAt = Function.prototype.call.bind(String.prototype.charCodeAt);
const _StringFromCharCode = String.fromCharCode;
const _ObjectHasOwn = Function.prototype.call.bind(Object.prototype.hasOwnProperty);
const _ObjectIsPrototypeOf = Function.prototype.call.bind(Object.prototype.isPrototypeOf);
const _URL = typeof URL === 'function' ? URL : null;

const MAX_CLIPBOARD_BYTES = 262144;
const MAX_FILE_BYTES = 2 * 1024 * 1024;

function makeFrozenLookupMap(keys) {
  const map = _ObjectCreate(null);
  for (let i = 0; i < keys.length; i += 1) {
    map[keys[i]] = true;
  }
  return _ObjectFreeze(map);
}

const WINDOWS_RESERVED_EXPORT_MAP = makeFrozenLookupMap([
  'con', 'prn', 'aux', 'nul',
  'com1', 'com2', 'com3', 'com4', 'com5', 'com6', 'com7', 'com8', 'com9',
  'lpt1', 'lpt2', 'lpt3', 'lpt4', 'lpt5', 'lpt6', 'lpt7', 'lpt8', 'lpt9',
]);
const ALLOWED_EXPORT_EXTENSIONS_MAP = makeFrozenLookupMap([
  '.json', '.txt', '.md', '.csv', '.log', '.yaml', '.yml', '.toml', '.ini', '.conf',
]);
const ALLOWED_EXPORT_MIME_MAP = makeFrozenLookupMap([
  'application/json', 'text/plain', 'text/markdown', 'text/csv',
  'application/yaml', 'application/x-yaml', 'text/yaml', 'application/toml',
]);

const _ReflectApply = typeof Reflect === 'function' && Reflect.apply ? Reflect.apply : (fn, self, args) => fn.apply(self, args);
const _GetOwnPropDesc = Object.getOwnPropertyDescriptor;
const _ObjectDefineProperty = Object.defineProperty;
const _SymbolIterator = typeof Symbol === 'function' ? Symbol.iterator : null;

function findProtoDesc(proto, prop) {
  let cur = proto;
  for (let hop = 0; cur && hop < 8; hop += 1) {
    const desc = _GetOwnPropDesc(cur, prop);
    if (desc) return desc;
    cur = _ObjectGetProtoOf(cur);
  }
  return null;
}

function getProtoGetter(proto, prop) {
  const desc = findProtoDesc(proto, prop);
  return desc && typeof desc.get === 'function' ? desc.get : null;
}

function getProtoSetter(proto, prop) {
  const desc = findProtoDesc(proto, prop);
  return desc && typeof desc.set === 'function' ? desc.set : null;
}

function getProtoMethod(proto, prop) {
  const desc = findProtoDesc(proto, prop);
  return desc && typeof desc.value === 'function' ? desc.value : null;
}

const _BOOT_GLOBAL = typeof globalThis === 'object' && globalThis ? globalThis : null;
const _WindowProto = typeof Window === 'function' ? Window.prototype : null;
const _DocumentProto = typeof Document === 'function' ? Document.prototype : null;
const _ElementProto = typeof Element === 'function' ? Element.prototype : null;
const _NodeProto = typeof Node === 'function' ? Node.prototype : null;
const _HTMLElementProto = typeof HTMLElement === 'function' ? HTMLElement.prototype : null;
const _HTMLInputProto = typeof HTMLInputElement === 'function' ? HTMLInputElement.prototype : null;
const _EventTargetProto = typeof EventTarget === 'function' ? EventTarget.prototype : null;
const _NavigatorProto = typeof Navigator === 'function' ? Navigator.prototype : null;
const _ClipboardProto = typeof Clipboard === 'function' ? Clipboard.prototype : null;
const _UserActivationProto = typeof UserActivation === 'function' ? UserActivation.prototype : null;
const _URLProto = _URL && _URL.prototype ? _URL.prototype : null;
const _Blob = typeof Blob === 'function' ? Blob : null;
const _BlobProto = _Blob && _Blob.prototype ? _Blob.prototype : null;
const _File = typeof File === 'function' ? File : null;
const _FileProto = _File && _File.prototype ? _File.prototype : null;
const _FileListProto = typeof FileList === 'function' ? FileList.prototype : null;
const _FileReader = typeof FileReader === 'function' ? FileReader : null;
const _FileReaderProto = _FileReader && _FileReader.prototype ? _FileReader.prototype : null;

const _WindowNavigatorGet =
  getProtoGetter(_WindowProto, 'navigator') ||
  (_BOOT_GLOBAL ? getProtoGetter(_BOOT_GLOBAL, 'navigator') : null);
const _BOOT_NAVIGATOR = (() => {
  if (_WindowNavigatorGet && _BOOT_GLOBAL) {
    try {
      return _ReflectApply(_WindowNavigatorGet, _BOOT_GLOBAL, []);
    } catch (_e) {}
  }
  return typeof navigator === 'object' ? navigator : null;
})();
const _WindowOpen = getProtoMethod(_WindowProto, 'open') || (typeof open === 'function' ? open : null);
const _DocCreateElement = getProtoMethod(_DocumentProto, 'createElement');
const _DocumentBodyGet = getProtoGetter(_DocumentProto, 'body');
const _DocumentElGet = getProtoGetter(_DocumentProto, 'documentElement');
const _ElemSetAttribute = getProtoMethod(_ElementProto, 'setAttribute');
const _NodeAppendChild = getProtoMethod(_NodeProto, 'appendChild');
const _NodeRemoveChild = getProtoMethod(_NodeProto, 'removeChild');
const _NodeParentNodeGet = getProtoGetter(_NodeProto, 'parentNode');
const _HTMLElemClick = getProtoMethod(_HTMLElementProto, 'click');
const _EventTargetAddListener = getProtoMethod(_EventTargetProto, 'addEventListener');
const _InputTypeSet = getProtoSetter(_HTMLInputProto, 'type');
const _InputAcceptSet = getProtoSetter(_HTMLInputProto, 'accept');
const _InputFilesGet = getProtoGetter(_HTMLInputProto, 'files');
const _FileListItem = getProtoMethod(_FileListProto, 'item');
const _BlobSizeGet = getProtoGetter(_BlobProto, 'size');
const _BlobText = getProtoMethod(_BlobProto, 'text');
const _FileNameGet = getProtoGetter(_FileProto, 'name');
const _FileReaderReadAsText = getProtoMethod(_FileReaderProto, 'readAsText');
const _FileReaderResultGet = getProtoGetter(_FileReaderProto, 'result');
const _NavigatorUserActivationGet = getProtoGetter(_NavigatorProto, 'userActivation');
const _NavigatorClipboardGet = getProtoGetter(_NavigatorProto, 'clipboard');
const _ClipboardWriteText = getProtoMethod(_ClipboardProto, 'writeText');
const _UserActivationIsActiveGet = getProtoGetter(_UserActivationProto, 'isActive');
const _URLProtocolGet = getProtoGetter(_URLProto, 'protocol');
const _URLUsernameGet = getProtoGetter(_URLProto, 'username');
const _URLPasswordGet = getProtoGetter(_URLProto, 'password');
const _URLHrefGet = getProtoGetter(_URLProto, 'href');
const _URLOriginGet = getProtoGetter(_URLProto, 'origin');
const _URLPathnameGet = getProtoGetter(_URLProto, 'pathname');
const _URLSearchGet = getProtoGetter(_URLProto, 'search');
const _URLCreateObjectURL = _URL && typeof _URL.createObjectURL === 'function' ? _URL.createObjectURL : null;
const _URLRevokeObjectURL = _URL && typeof _URL.revokeObjectURL === 'function' ? _URL.revokeObjectURL : null;

function defineSafeIoProp(target, key, value) {
  const desc = _ObjectCreate(null);
  desc.value = value;
  desc.enumerable = true;
  desc.writable = true;
  desc.configurable = true;
  _ObjectDefineProperty(target, key, desc);
}

function makeIoFailure(payload) {
  const out = {};
  if (payload && typeof payload === 'object') {
    const keys = _ObjectKeys(payload);
    for (let i = 0; i < keys.length; i += 1) {
      const k = keys[i];
      if (k === 'diagnostic' || k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
      defineSafeIoProp(out, k, payload[k]);
    }
  }
  defineSafeIoProp(out, 'ok', false);
  const diag =
    payload && payload.diagnostic && typeof payload.diagnostic === 'object'
      ? deepFreezeDiagnostic(payload.diagnostic)
      : deepFreezeDiagnostic(normalizeHostDiagnostic({ code: out.reason }));
  defineSafeIoProp(out, 'diagnostic', diag);
  shadowThenableOnResolvedValue(out);
  return _ObjectFreeze(out);
}

function normalizeIoResult(res, fallbackReason) {
  if (!res || typeof res !== 'object') {
    return makeIoFailure({ ok: false, reason: fallbackReason });
  }
  if (res.ok === false) {
    return makeIoFailure(res);
  }
  return res;
}

function makeSafeSingleItemArray(item) {
  const arr = [item];
  if (_SymbolIterator) {
    try {
      const desc = _ObjectCreate(null);
      desc.value = function safeSingleItemIterator() {
        let index = 0;
        const iter = _ObjectCreate(null);
        iter.next = function next() {
          const step = _ObjectCreate(null);
          if (index === 0) {
            index = 1;
            step.value = item;
            step.done = false;
          } else {
            step.value = undefined;
            step.done = true;
          }
          return step;
        };
        return iter;
      };
      desc.enumerable = false;
      desc.configurable = false;
      desc.writable = false;
      _ObjectDefineProperty(arr, _SymbolIterator, desc);
    } catch (_e) {}
  }
  return arr;
}

function getNativeNavigator(win) {
  if (_WindowProto && win && _ObjectIsPrototypeOf(_WindowProto, win)) {
    if (_WindowNavigatorGet) {
      return _ReflectApply(_WindowNavigatorGet, win, []);
    }
    return win === _BOOT_GLOBAL ? _BOOT_NAVIGATOR : null;
  }
  if (win && typeof win === 'object') {
    return win.navigator;
  }
  if (!win && _BOOT_NAVIGATOR) {
    return _BOOT_NAVIGATOR;
  }
  return null;
}

function toLowerAsciiSafe(str) {
  let out = '';
  for (let i = 0; i < str.length; i += 1) {
    const code = _StringCharCodeAt(str, i);
    out += code >= 65 && code <= 90 ? _StringFromCharCode(code + 32) : _StringSlice(str, i, i + 1);
  }
  return out;
}

function isAllowedFilenameChar(code) {
  return (
    (code >= 97 && code <= 122) || // a-z
    (code >= 65 && code <= 90) || // A-Z
    (code >= 48 && code <= 57) || // 0-9
    code === 46 || // .
    code === 95 || // _
    code === 45 // -
  );
}

function isWindowsReservedExportName(name) {
  const dotIdx = _StringIndexOf(name, '.');
  const stem = dotIdx >= 0 ? _StringSlice(name, 0, dotIdx) : name;
  return !!(stem && _ObjectHasOwn(WINDOWS_RESERVED_EXPORT_MAP, toLowerAsciiSafe(stem)));
}

function hasActiveUserGesture(win) {
  if (_NavigatorUserActivationGet) {
    try {
      const nav = getNativeNavigator(win);
      if (!nav || typeof nav !== 'object' || !_NavigatorProto || !_ObjectIsPrototypeOf(_NavigatorProto, nav)) {
        return false;
      }
      const ua = _ReflectApply(_NavigatorUserActivationGet, nav, []);
      if (
        !ua ||
        typeof ua !== 'object' ||
        !_UserActivationProto ||
        !_ObjectIsPrototypeOf(_UserActivationProto, ua) ||
        !_UserActivationIsActiveGet
      ) {
        return false;
      }
      return _ReflectApply(_UserActivationIsActiveGet, ua, []) === true;
    } catch (_uaErr) {
      return false;
    }
  }
  const nav = getNativeNavigator(win);
  if (!nav || typeof nav !== 'object') return true;
  if (!('userActivation' in nav)) return true;
  try {
    const ua = nav.userActivation;
    if (!ua || typeof ua !== 'object') return false;
    return ua.isActive === true;
  } catch (_uaErr) {
    return false;
  }
}

function sanitizeDownloadFilename(rawName) {
  const base = typeof rawName === 'string' ? _StringTrim(rawName) : '';
  let cleaned = '';
  let lastWasSafe = true;
  for (let i = 0; i < base.length; i += 1) {
    const code = _StringCharCodeAt(base, i);
    if (isAllowedFilenameChar(code)) {
      cleaned += _StringSlice(base, i, i + 1);
      lastWasSafe = true;
    } else if (lastWasSafe || i === 0) {
      cleaned += '_';
      lastWasSafe = false;
    }
  }
  let startIdx = 0;
  while (startIdx < cleaned.length && _StringCharCodeAt(cleaned, startIdx) === 46) {
    startIdx += 1;
  }
  const stripped = startIdx > 0 ? _StringSlice(cleaned, startIdx, cleaned.length) : cleaned;
  const capped = _StringSlice(stripped || 'export.json', 0, 128);
  return capped || 'export.json';
}

function validateSafeExportFilename(rawName) {
  const safeName = sanitizeDownloadFilename(rawName);
  if (isWindowsReservedExportName(safeName)) {
    return { ok: false, reason: 'ERR_UNSAFE_EXPORT_FILENAME' };
  }
  const dotIdx = _StringLastIndexOf(safeName, '.');
  if (dotIdx <= 0) {
    const withDefaultExt = _StringSlice(`${safeName}.txt`, 0, 128);
    return { ok: true, filename: withDefaultExt };
  }
  const ext = toLowerAsciiSafe(_StringSlice(safeName, dotIdx, safeName.length));
  if (!_ObjectHasOwn(ALLOWED_EXPORT_EXTENSIONS_MAP, ext)) {
    return { ok: false, reason: 'ERR_UNSAFE_EXPORT_FILENAME' };
  }
  return { ok: true, filename: safeName };
}

function validateSafeExportMime(rawMime) {
  const trimmed = typeof rawMime === 'string' ? _StringTrim(rawMime) : '';
  if (!trimmed) {
    return { ok: true, mimeType: 'text/plain;charset=utf-8' };
  }
  const semiIdx = _StringIndexOf(trimmed, ';');
  const rawBase = semiIdx >= 0 ? _StringSlice(trimmed, 0, semiIdx) : trimmed;
  const base = toLowerAsciiSafe(_StringTrim(rawBase));
  if (!_ObjectHasOwn(ALLOWED_EXPORT_MIME_MAP, base)) {
    return { ok: false, reason: 'ERR_UNSAFE_EXPORT_MIME' };
  }
  return { ok: true, mimeType: `${base};charset=utf-8` };
}

function estimateUtf8Length(str) {
  let bytes = 0;
  for (let i = 0; i < str.length; i += 1) {
    const code = _StringCharCodeAt(str, i);
    if (code <= 0x7f) {
      bytes += 1;
    } else if (code <= 0x7ff) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
      const next = _StringCharCodeAt(str, i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

function createBrowserIo(doc, win, { hostBridge = null, assertActive = () => {} } = {}) {
  const isNativeWin = !!(_WindowProto && win && _ObjectIsPrototypeOf(_WindowProto, win));
  const isNativeDoc = !!(_DocumentProto && doc && _ObjectIsPrototypeOf(_DocumentProto, doc));

  function getDocParent() {
    if (isNativeDoc) {
      return (
        (_DocumentBodyGet && _ReflectApply(_DocumentBodyGet, doc, [])) ||
        (_DocumentElGet && _ReflectApply(_DocumentElGet, doc, []))
      );
    }
    return doc.body || doc.documentElement;
  }

  function removeElementSafe(el) {
    if (!el) return;
    try {
      const pNode = isNativeDoc && _NodeParentNodeGet ? _ReflectApply(_NodeParentNodeGet, el, []) : el.parentNode;
      if (pNode) {
        if (isNativeDoc && _NodeRemoveChild) {
          _ReflectApply(_NodeRemoveChild, pNode, [el]);
        } else if (typeof pNode.removeChild === 'function') {
          pNode.removeChild(el);
        }
      }
    } catch (_rmErr) {}
  }

  function writeClipboardText(text) {
    assertActive();
    if (typeof text !== 'string') {
      return makeResolvedPromise(makeIoFailure({ ok: false, reason: 'ERR_INVALID_CLIPBOARD_TEXT' }));
    }
    if (estimateUtf8Length(text) > MAX_CLIPBOARD_BYTES) {
      return makeResolvedPromise(makeIoFailure({ ok: false, reason: 'ERR_CLIPBOARD_TEXT_TOO_LARGE' }));
    }
    if (hostBridge && typeof hostBridge.writeClipboardText === 'function') {
      return invokePromiseSafe(
        () => hostBridge.writeClipboardText(text),
        (res) => normalizeIoResult(res, 'ERR_CLIPBOARD_WRITE_FAILED'),
        () => makeIoFailure({ ok: false, reason: 'ERR_CLIPBOARD_WRITE_FAILED' })
      );
    }
    if (isNativeWin && _NavigatorClipboardGet) {
      let navClip = null;
      try {
        const nav = getNativeNavigator(win);
        if (nav && _NavigatorProto && _ObjectIsPrototypeOf(_NavigatorProto, nav)) {
          navClip = _ReflectApply(_NavigatorClipboardGet, nav, []);
        }
      } catch (_clipErr) {
        navClip = null;
      }
      if (!navClip || !_ClipboardProto || !_ObjectIsPrototypeOf(_ClipboardProto, navClip) || !_ClipboardWriteText) {
        return makeResolvedPromise(makeIoFailure({ ok: false, reason: 'ERR_CLIPBOARD_UNAVAILABLE' }));
      }
      return invokePromiseSafe(
        () => _ReflectApply(_ClipboardWriteText, navClip, [text]),
        () => ({ ok: true, reason: null }),
        () => makeIoFailure({ ok: false, reason: 'ERR_CLIPBOARD_WRITE_FAILED' })
      );
    }
    const nav = getNativeNavigator(win);
    const navClip = nav && nav.clipboard;
    if (!navClip || typeof navClip.writeText !== 'function') {
      return makeResolvedPromise(makeIoFailure({ ok: false, reason: 'ERR_CLIPBOARD_UNAVAILABLE' }));
    }
    return invokePromiseSafe(
      () => navClip.writeText(text),
      () => ({ ok: true, reason: null }),
      () => makeIoFailure({ ok: false, reason: 'ERR_CLIPBOARD_WRITE_FAILED' })
    );
  }

  function openExternal(rawUrl) {
    assertActive();
    const syntax = validateRawUrlSyntax(typeof rawUrl === 'string' ? rawUrl : '');
    if (!syntax.ok) {
      return makeResolvedPromise(makeIoFailure({ ok: false, reason: 'ERR_INVALID_EXTERNAL_URL' }));
    }
    const UrlCtor = isNativeWin ? _URL : _URL || (win && win.URL) || null;
    if (!UrlCtor) {
      return makeResolvedPromise(makeIoFailure({ ok: false, reason: 'ERR_OPEN_EXTERNAL_UNAVAILABLE' }));
    }
    let parsed;
    try {
      parsed = new UrlCtor(syntax.url);
    } catch (_err) {
      return makeResolvedPromise(makeIoFailure({ ok: false, reason: 'ERR_INVALID_EXTERNAL_URL' }));
    }
    const useUrlPrimordials = !!(
      _URLProto &&
      _ObjectIsPrototypeOf(_URLProto, parsed) &&
      _URLProtocolGet &&
      _URLUsernameGet &&
      _URLPasswordGet &&
      _URLHrefGet &&
      _URLOriginGet &&
      _URLPathnameGet &&
      _URLSearchGet
    );
    if (isNativeWin && !useUrlPrimordials) {
      return makeResolvedPromise(makeIoFailure({ ok: false, reason: 'ERR_OPEN_EXTERNAL_UNAVAILABLE' }));
    }
    let protocol = '';
    let username = '';
    let password = '';
    let href = '';
    try {
      protocol = useUrlPrimordials ? _ReflectApply(_URLProtocolGet, parsed, []) : parsed.protocol;
      username = useUrlPrimordials ? _ReflectApply(_URLUsernameGet, parsed, []) : parsed.username;
      password = useUrlPrimordials ? _ReflectApply(_URLPasswordGet, parsed, []) : parsed.password;
      const origin = useUrlPrimordials ? _ReflectApply(_URLOriginGet, parsed, []) : parsed.origin;
      const pathname = useUrlPrimordials ? _ReflectApply(_URLPathnameGet, parsed, []) : parsed.pathname;
      const search = useUrlPrimordials ? _ReflectApply(_URLSearchGet, parsed, []) : parsed.search;
      const rawHref = useUrlPrimordials ? _ReflectApply(_URLHrefGet, parsed, []) : parsed.href;
      href = origin && origin !== 'null' ? `${origin}${pathname}${search}` : rawHref;
    } catch (_urlReadErr) {
      return makeResolvedPromise(makeIoFailure({ ok: false, reason: 'ERR_INVALID_EXTERNAL_URL' }));
    }
    if (protocol !== 'https:' || username || password || !href) {
      return makeResolvedPromise(makeIoFailure({ ok: false, reason: 'ERR_INVALID_EXTERNAL_URL' }));
    }
    if (hostBridge && typeof hostBridge.openExternal === 'function') {
      return invokePromiseSafe(
        () => hostBridge.openExternal(href),
        (res) => normalizeIoResult(res, 'ERR_OPEN_EXTERNAL_FAILED'),
        () => makeIoFailure({ ok: false, reason: 'ERR_OPEN_EXTERNAL_FAILED' })
      );
    }
    if (isNativeWin) {
      if (!_WindowOpen) {
        return makeResolvedPromise(makeIoFailure({ ok: false, reason: 'ERR_OPEN_EXTERNAL_UNAVAILABLE' }));
      }
      try {
        _ReflectApply(_WindowOpen, win, [href, '_blank', 'noopener,noreferrer']);
        return makeResolvedPromise({ ok: true, reason: null });
      } catch (_e) {
        return makeResolvedPromise(makeIoFailure({ ok: false, reason: 'ERR_OPEN_EXTERNAL_FAILED' }));
      }
    }
    if (!win || typeof win.open !== 'function') {
      return makeResolvedPromise(makeIoFailure({ ok: false, reason: 'ERR_OPEN_EXTERNAL_UNAVAILABLE' }));
    }
    try {
      win.open(href, '_blank', 'noopener,noreferrer');
      return makeResolvedPromise({ ok: true, reason: null });
    } catch (_e) {
      return makeResolvedPromise(makeIoFailure({ ok: false, reason: 'ERR_OPEN_EXTERNAL_FAILED' }));
    }
  }

  function exportText({ filename = 'export.json', content = '', mimeType = 'application/json;charset=utf-8' } = {}) {
    assertActive();
    if (typeof content !== 'string') {
      return makeResolvedPromise(makeIoFailure({ ok: false, reason: 'ERR_INVALID_FILE_CONTENT' }));
    }
    if (estimateUtf8Length(content) > MAX_FILE_BYTES) {
      return makeResolvedPromise(makeIoFailure({ ok: false, reason: 'ERR_FILE_TOO_LARGE' }));
    }
    if (!hasActiveUserGesture(win)) {
      return makeResolvedPromise(makeIoFailure({ ok: false, reason: 'ERR_FILE_EXPORT_USER_GESTURE_REQUIRED' }));
    }
    const BlobCtor = isNativeWin ? _Blob : (win && win.Blob) || _Blob;
    const hasNativeUrl = !!(_URL && _URLCreateObjectURL);
    const UrlApi = isNativeWin ? (hasNativeUrl ? _URL : null) : (win && win.URL) || _URL;
    const canCreateDoc = isNativeDoc ? !!(_DocCreateElement && _ElemSetAttribute) : !!(doc && typeof doc.createElement === 'function');
    const canCreateUrl = !!(UrlApi && (isNativeWin ? _URLCreateObjectURL : typeof UrlApi.createObjectURL === 'function'));
    if (!canCreateDoc || !BlobCtor || !canCreateUrl) {
      return makeResolvedPromise(makeIoFailure({ ok: false, reason: 'ERR_FILE_EXPORT_UNAVAILABLE' }));
    }
    const nameCheck = validateSafeExportFilename(filename);
    if (!nameCheck.ok) {
      return makeResolvedPromise(makeIoFailure({ ok: false, reason: nameCheck.reason }));
    }
    const mimeCheck = validateSafeExportMime(mimeType);
    if (!mimeCheck.ok) {
      return makeResolvedPromise(makeIoFailure({ ok: false, reason: mimeCheck.reason }));
    }
    const safeName = nameCheck.filename;
    const safeMime = mimeCheck.mimeType;
    const blobOpts = _ObjectCreate(null);
    blobOpts.type = safeMime;
    blobOpts.endings = 'transparent';

    let objUrl = null;
    let anchor = null;
    try {
      const blob = new BlobCtor(makeSafeSingleItemArray(content), blobOpts);
      objUrl = isNativeWin ? _ReflectApply(_URLCreateObjectURL, UrlApi, [blob]) : UrlApi.createObjectURL(blob);
      anchor = isNativeDoc ? _ReflectApply(_DocCreateElement, doc, ['a']) : doc.createElement('a');
      if (isNativeDoc) {
        _ReflectApply(_ElemSetAttribute, anchor, ['href', objUrl]);
        _ReflectApply(_ElemSetAttribute, anchor, ['download', safeName]);
        _ReflectApply(_ElemSetAttribute, anchor, ['data-addon-host-ignore', 'true']);
        _ReflectApply(_ElemSetAttribute, anchor, ['style', 'display:none']);
      } else {
        anchor.setAttribute('href', objUrl);
        anchor.setAttribute('download', safeName);
        anchor.setAttribute('data-addon-host-ignore', 'true');
        if (anchor.style) anchor.style.display = 'none';
      }
      const parent = getDocParent();
      if (parent) {
        if (isNativeDoc && _NodeAppendChild) {
          _ReflectApply(_NodeAppendChild, parent, [anchor]);
        } else if (typeof parent.appendChild === 'function') {
          parent.appendChild(anchor);
        }
      }
      if (isNativeDoc && _HTMLElemClick) {
        _ReflectApply(_HTMLElemClick, anchor, []);
      } else if (typeof anchor.click === 'function') {
        anchor.click();
      }
      return makeResolvedPromise({ ok: true, filename: safeName, reason: null });
    } catch (_err) {
      return makeResolvedPromise(makeIoFailure({ ok: false, reason: 'ERR_FILE_EXPORT_FAILED' }));
    } finally {
      removeElementSafe(anchor);
      if (objUrl !== null) {
        try {
          if (isNativeWin && _URLRevokeObjectURL) {
            _ReflectApply(_URLRevokeObjectURL, UrlApi, [objUrl]);
          } else if (typeof UrlApi.revokeObjectURL === 'function') {
            UrlApi.revokeObjectURL(objUrl);
          }
        } catch (_revErr) {}
      }
    }
  }

  function readFileAsText(file) {
    if (isNativeWin && _BlobProto && file && _ObjectIsPrototypeOf(_BlobProto, file) && _BlobText) {
      return _ReflectApply(_BlobText, file, []);
    }
    if (!isNativeWin && file && typeof file.text === 'function') {
      return file.text();
    }
    const FileReaderCtor = isNativeWin ? _FileReader : (win && win.FileReader) || _FileReader;
    if (!FileReaderCtor) {
      return _Promise.reject(new Error('ERR_FILE_READ_UNAVAILABLE'));
    }
    return new _Promise((resolve, reject) => {
      const reader = new FileReaderCtor();
      const onLoad = () => {
        const res =
          isNativeWin && _FileReaderProto && _ObjectIsPrototypeOf(_FileReaderProto, reader) && _FileReaderResultGet
            ? _ReflectApply(_FileReaderResultGet, reader, [])
            : reader.result;
        resolve(typeof res === 'string' ? res : '');
      };
      const onError = () => reject(new Error('ERR_FILE_READ_FAILED'));
      if (isNativeWin && _EventTargetProto && _ObjectIsPrototypeOf(_EventTargetProto, reader) && _EventTargetAddListener && _FileReaderReadAsText) {
        _ReflectApply(_EventTargetAddListener, reader, ['load', onLoad]);
        _ReflectApply(_EventTargetAddListener, reader, ['error', onError]);
        _ReflectApply(_FileReaderReadAsText, reader, [file]);
      } else {
        reader.onload = onLoad;
        reader.onerror = onError;
        reader.readAsText(file);
      }
    });
  }

  function attachInputListener(input, eventName, handler) {
    if (isNativeDoc && _EventTargetProto && _ObjectIsPrototypeOf(_EventTargetProto, input) && _EventTargetAddListener) {
      _ReflectApply(_EventTargetAddListener, input, [eventName, handler]);
    } else {
      input.addEventListener(eventName, handler);
    }
  }

  function readInputSelectedFile(input) {
    const fileList =
      isNativeDoc && _HTMLInputProto && _ObjectIsPrototypeOf(_HTMLInputProto, input) && _InputFilesGet
        ? _ReflectApply(_InputFilesGet, input, [])
        : input.files;
    if (!fileList) return null;
    if (isNativeWin && _FileListProto && _ObjectIsPrototypeOf(_FileListProto, fileList) && _FileListItem) {
      return _ReflectApply(_FileListItem, fileList, [0]);
    }
    return fileList[0] ? fileList[0] : null;
  }

  function importText({ accept = '.json,application/json,text/plain', maxBytes = 262144 } = {}) {
    assertActive();
    const canCreateDoc = isNativeDoc
      ? !!(_DocCreateElement && _ElemSetAttribute && _EventTargetAddListener && _InputTypeSet && _InputAcceptSet && _InputFilesGet && _HTMLElemClick)
      : !!(doc && typeof doc.createElement === 'function');
    if (!canCreateDoc) {
      return makeResolvedPromise(makeIoFailure({ ok: false, cancelled: false, reason: 'ERR_FILE_IMPORT_UNAVAILABLE' }));
    }
    const rawLimit = _Number(maxBytes);
    const limit = _NumberIsFinite(rawLimit) && rawLimit > 0 ? _MathMin(MAX_FILE_BYTES, _MathMax(1024, rawLimit)) : 262144;
    const safeAccept = typeof accept === 'string' && _StringTrim(accept) ? _StringTrim(accept) : '.json,application/json,text/plain';

    let input = null;
    try {
      input = isNativeDoc ? _ReflectApply(_DocCreateElement, doc, ['input']) : doc.createElement('input');
      if (isNativeDoc) {
        _ReflectApply(_InputTypeSet, input, ['file']);
        _ReflectApply(_InputAcceptSet, input, [safeAccept]);
        _ReflectApply(_ElemSetAttribute, input, ['data-addon-host-ignore', 'true']);
        _ReflectApply(_ElemSetAttribute, input, ['style', 'display:none']);
      } else {
        input.type = 'file';
        input.accept = safeAccept;
        input.setAttribute('data-addon-host-ignore', 'true');
        if (input.style) input.style.display = 'none';
      }
    } catch (_setupErr) {
      removeElementSafe(input);
      return makeResolvedPromise(makeIoFailure({ ok: false, cancelled: false, reason: 'ERR_FILE_IMPORT_FAILED' }));
    }

    const parent = getDocParent();

    return hardenReturnedPromise(
      new _Promise((resolve) => {
        let settled = false;
        const finish = (out) => {
          if (settled) return;
          settled = true;
          removeElementSafe(input);
          resolve(out && out.ok === false ? makeIoFailure(out) : shadowThenableOnResolvedValue(out));
        };

        attachInputListener(input, 'cancel', () => {
          finish({ ok: false, cancelled: true, reason: 'ERR_FILE_IMPORT_CANCELLED' });
        });

        attachInputListener(input, 'change', () => {
          const file = readInputSelectedFile(input);
          if (!file) {
            finish({ ok: false, cancelled: true, reason: 'ERR_FILE_IMPORT_CANCELLED' });
            return;
          }
          const rawSize =
            isNativeWin && _BlobProto && _ObjectIsPrototypeOf(_BlobProto, file) && _BlobSizeGet
              ? _ReflectApply(_BlobSizeGet, file, [])
              : file.size;
          const fileName =
            isNativeWin && _FileProto && _ObjectIsPrototypeOf(_FileProto, file) && _FileNameGet
              ? _ReflectApply(_FileNameGet, file, [])
              : file.name;
          const size = _NumberIsFinite(_Number(rawSize)) ? _Number(rawSize) : 0;
          if (size > limit) {
            finish({ ok: false, cancelled: false, reason: 'ERR_FILE_TOO_LARGE' });
            return;
          }
          invokePromiseSafe(
            () => readFileAsText(file),
            (text) => {
              const safeText = typeof text === 'string' ? text : '';
              if (estimateUtf8Length(safeText) > limit) {
                finish({ ok: false, cancelled: false, reason: 'ERR_FILE_TOO_LARGE' });
                return;
              }
              finish({
                ok: true,
                cancelled: false,
                name: typeof fileName === 'string' ? fileName : '',
                size,
                text: safeText,
                reason: null,
              });
            },
            () => {
              finish({ ok: false, cancelled: false, reason: 'ERR_FILE_READ_FAILED' });
            }
          );
        });

        try {
          if (parent) {
            if (isNativeDoc && _NodeAppendChild) {
              _ReflectApply(_NodeAppendChild, parent, [input]);
            } else if (typeof parent.appendChild === 'function') {
              parent.appendChild(input);
            }
          }
          if (isNativeDoc && _HTMLElemClick) {
            _ReflectApply(_HTMLElemClick, input, []);
          } else if (typeof input.click === 'function') {
            input.click();
          } else {
            finish({ ok: false, cancelled: false, reason: 'ERR_FILE_IMPORT_UNAVAILABLE' });
          }
        } catch (_clickErr) {
          finish({ ok: false, cancelled: false, reason: 'ERR_FILE_IMPORT_FAILED' });
        }
      })
    );
  }

  return _ObjectFreeze({
    writeClipboardText,
    openExternal,
    exportText,
    importText,
  });
}

module.exports = {
  sanitizeDownloadFilename,
  validateSafeExportFilename,
  validateSafeExportMime,
  hasActiveUserGesture,
  estimateUtf8Length,
  createBrowserIo,
};

  },
  "./status-item-registry.js": function(module, exports, require) {
'use strict';

/**
 * Vendor-neutral Tier-1 Status Item Registry (v3.0.2 — SOLID #0).
 *
 * - Delegates `ui.registerStatusItem` to the installed `'host.statusbar'` service
 *   when available.
 * - On `surface === 'desktop'`, never mounts an uninvited floating fallback bar
 *   when `'host.statusbar'` is absent (status items remain registered for
 *   programmatic inspection/invocation and auto-delegate once `'host.statusbar'`
 *   registers; settings belong in the Desktop Settings UI).
 * - On `surface === 'remote-web'`, falls back automatically to a minimal,
 *   accessible Shadow-DOM host bar anchored at the bottom-right above the
 *   Remote Web drawer pill when `'host.statusbar'` is not installed.
 * - Delivers click modifiers `{ shiftKey, ctrlKey, metaKey, altKey, anchorEl, itemId }`
 *   to `onClick` and enforces `ev.isTrusted !== false`.
 */

const FALLBACK_BAR_CSS = `
.ag-fallback-bar {
  position: fixed;
  right: max(12px, env(safe-area-inset-right, 0px));
  bottom: max(64px, calc(64px + env(safe-area-inset-bottom, 0px)));
  z-index: 2147482900;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 8px;
  border-radius: 999px;
  background: var(--ag-surface, rgba(18, 22, 30, 0.92));
  border: 1px solid var(--ag-border, rgba(255, 255, 255, 0.14));
  box-shadow: var(--ag-shadow, 0 6px 20px rgba(0, 0, 0, 0.4));
  font-family: var(--ag-font, system-ui, -apple-system, sans-serif);
}
.ag-fallback-bar[hidden] { display: none; }
.ag-status-btn {
  appearance: none;
  border: 1px solid transparent;
  background: transparent;
  color: var(--ag-text, #f0f6fc);
  border-radius: 999px;
  padding: 4px 9px;
  min-height: 28px;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.ag-status-btn:hover { background: rgba(255, 255, 255, 0.08); }
.ag-status-badge {
  background: rgba(56, 189, 248, 0.18);
  color: var(--ag-accent, #38bdf8);
  border-radius: 999px;
  padding: 1px 6px;
  font-size: 10px;
}
`;

// NEW-BLK-01 / R3-BLK-01..02 / R3-NB-03: Capture JS primordials at module load so World 998 prototype tampering cannot hijack statusbar items or delegation.
const _Error = Error;
const _String = String;
const _Number = Number;
const _NumberIsFinite = Number.isFinite;
const _StringTrim = Function.prototype.call.bind(String.prototype.trim);
const _ObjectCreate = Object.create;
const _ObjectDefineProperty = Object.defineProperty;
const _ObjectFreeze = Object.freeze;
const _ObjectHasOwn = Function.prototype.call.bind(Object.prototype.hasOwnProperty);
const _ArrayIsArray = Array.isArray;
const _ReflectApply = Reflect.apply;
const _Map = Map;
const _MapGet = Function.prototype.call.bind(Map.prototype.get);
const _MapSet = Function.prototype.call.bind(Map.prototype.set);
const _MapHas = Function.prototype.call.bind(Map.prototype.has);
const _MapDelete = Function.prototype.call.bind(Map.prototype.delete);
const _MapClear = Function.prototype.call.bind(Map.prototype.clear);
const _MapForEach = Function.prototype.call.bind(Map.prototype.forEach);

function defineSafeDataProp(target, key, value) {
  const desc = _ObjectCreate(null);
  desc.value = value;
  desc.enumerable = true;
  desc.configurable = true;
  desc.writable = true;
  _ObjectDefineProperty(target, key, desc);
}

function pushSafe(arr, value) {
  defineSafeDataProp(arr, arr.length, value);
}

function getOwn(obj, key) {
  if (!obj || (typeof obj !== 'object' && typeof obj !== 'function')) return undefined;
  return _ObjectHasOwn(obj, key) ? obj[key] : undefined;
}

function createStatusItemRegistry(
  doc,
  _win,
  { serviceBus = null, themeAndI18n = null, extraNoTranslateAttributes = [], surface = 'desktop' } = {}
) {
  const allowFallbackBar = surface === 'remote-web';
  const itemsByKey = new _Map(); // `${pluginId}:${itemId}` -> itemRecord
  const delegatedByKey = new _Map(); // `${pluginId}:${itemId}` -> { unregister }
  let fallbackHostEl = null;
  let fallbackBarEl = null;
  let fallbackStyleEl = null;
  let lastFallbackThemeMode = null;

  function getDelegatedService() {
    if (!serviceBus || typeof serviceBus.getInternalService !== 'function') return null;
    const svc = serviceBus.getInternalService('host.statusbar');
    const impl = getOwn(svc, 'impl');
    if (impl && typeof getOwn(impl, 'registerItem') === 'function') {
      return impl;
    }
    return null;
  }

  function syncFallbackThemeCss() {
    if (!fallbackStyleEl) return;
    const mode = themeAndI18n ? themeAndI18n.getSnapshot().mode : 'dark';
    if (mode === lastFallbackThemeMode) return;
    lastFallbackThemeMode = mode;
    const tokenCss = themeAndI18n ? themeAndI18n.buildTokenCss(mode) : '';
    fallbackStyleEl.textContent = `${tokenCss}\n${FALLBACK_BAR_CSS}`;
  }

  function ensureFallbackBar() {
    if (fallbackBarEl && fallbackHostEl && fallbackHostEl.isConnected !== false) {
      syncFallbackThemeCss();
      return fallbackBarEl;
    }
    if (!doc || typeof doc.createElement !== 'function') return null;
    fallbackHostEl = doc.createElement('div');
    fallbackHostEl.setAttribute('data-addon-host-fallback-statusbar', '1');
    fallbackHostEl.setAttribute('data-addon-host-ignore', 'true');
    fallbackHostEl.setAttribute('translate', 'no');
    fallbackHostEl.setAttribute('data-addon-host-no-translate', 'true');
    for (let i = 0; i < extraNoTranslateAttributes.length; i += 1) {
      fallbackHostEl.setAttribute(extraNoTranslateAttributes[i], 'true');
    }
    if (typeof fallbackHostEl.attachShadow === 'function') {
      const sr = fallbackHostEl.attachShadow({ mode: 'open' });
      const styleEl = doc.createElement('style');
      fallbackStyleEl = styleEl;
      lastFallbackThemeMode = null;
      syncFallbackThemeCss();
      sr.appendChild(styleEl);
      fallbackBarEl = doc.createElement('div');
      fallbackBarEl.className = 'ag-fallback-bar';
      fallbackBarEl.setAttribute('role', 'toolbar');
      fallbackBarEl.setAttribute('aria-label', 'Addon Status Items');
      sr.appendChild(fallbackBarEl);
    } else {
      fallbackStyleEl = null;
      fallbackBarEl = fallbackHostEl;
    }
    const parent = doc.body || doc.documentElement;
    if (parent && typeof parent.appendChild === 'function') {
      parent.appendChild(fallbackHostEl);
    }
    return fallbackBarEl;
  }

  function removeFallbackBarIfEmpty() {
    if (!fallbackBarEl) return;
    if (fallbackBarEl.childNodes.length === 0) {
      if (typeof fallbackBarEl.setAttribute === 'function') {
        fallbackBarEl.setAttribute('hidden', 'true');
      }
    }
  }

  function buildClickPayload(record, ev, anchorEl) {
    return _ObjectFreeze({
      pluginId: record.pluginId,
      itemId: record.id,
      shiftKey: !!(ev && ev.shiftKey),
      ctrlKey: !!(ev && ev.ctrlKey),
      metaKey: !!(ev && ev.metaKey),
      altKey: !!(ev && ev.altKey),
      anchorEl: anchorEl || null,
    });
  }

  function renderFallbackItems() {
    const delegatedSvc = getDelegatedService();
    if (delegatedSvc || !allowFallbackBar) {
      if (fallbackBarEl) {
        while (fallbackBarEl.firstChild) fallbackBarEl.removeChild(fallbackBarEl.firstChild);
        if (typeof fallbackBarEl.setAttribute === 'function') fallbackBarEl.setAttribute('hidden', 'true');
      }
      return;
    }

    const sorted = [];
    _MapForEach(itemsByKey, (rec) => {
      pushSafe(sorted, rec);
    });
    // R3-BLK-02: Local insertion sort using defineSafeDataProp — never invokes Array.prototype.sort or Array.prototype[idx] setters.
    for (let i = 1; i < sorted.length; i += 1) {
      const cur = sorted[i];
      let j = i - 1;
      while (j >= 0) {
        const prev = sorted[j];
        const cmp = prev.priority !== cur.priority ? prev.priority - cur.priority : prev.key < cur.key ? -1 : 1;
        if (cmp <= 0) break;
        defineSafeDataProp(sorted, j + 1, prev);
        j -= 1;
      }
      defineSafeDataProp(sorted, j + 1, cur);
    }
    if (sorted.length === 0) {
      if (fallbackBarEl) {
        while (fallbackBarEl.firstChild) fallbackBarEl.removeChild(fallbackBarEl.firstChild);
        removeFallbackBarIfEmpty();
      }
      return;
    }

    const bar = ensureFallbackBar();
    if (!bar) return;
    if (typeof bar.removeAttribute === 'function') bar.removeAttribute('hidden');
    while (bar.firstChild) bar.removeChild(bar.firstChild);

    for (let i = 0; i < sorted.length; i += 1) {
      const rec = sorted[i];
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'ag-status-btn';
      btn.setAttribute('data-addon-host-owner', rec.pluginId);
      btn.setAttribute('data-status-item-id', rec.id);
      if (rec.tooltip) btn.setAttribute('title', rec.tooltip);
      const labelSpan = doc.createElement('span');
      labelSpan.textContent = rec.icon ? `${rec.icon} ${rec.label}` : rec.label;
      btn.appendChild(labelSpan);
      if (rec.badge) {
        const badgeSpan = doc.createElement('span');
        badgeSpan.className = 'ag-status-badge';
        badgeSpan.textContent = rec.badge;
        btn.appendChild(badgeSpan);
      }
      btn.addEventListener('click', (ev) => {
        if (ev && ev.isTrusted === false) return;
        if (typeof rec.onClick === 'function') {
          try {
            rec.onClick(buildClickPayload(rec, ev, btn));
          } catch (_e) {}
        }
      });
      bar.appendChild(btn);
    }
  }

  function syncDelegation() {
    const svc = getDelegatedService();
    if (!svc) {
      // Clear any stale delegation handles and fall back to host bar
      _MapClear(delegatedByKey);
      renderFallbackItems();
      return;
    }
    // Delegate every active item that is not yet delegated
    _MapForEach(itemsByKey, (rec, key) => {
      if (!_MapHas(delegatedByKey, key)) {
        try {
          const res = svc.registerItem({
            pluginId: rec.pluginId,
            id: rec.id,
            label: rec.label,
            icon: rec.icon,
            tooltip: rec.tooltip,
            badge: rec.badge,
            align: rec.align,
            priority: rec.priority,
            onClick: (ev) => {
              if (typeof rec.onClick === 'function') {
                rec.onClick(buildClickPayload(rec, ev, ev && ev.anchorEl ? ev.anchorEl : null));
              }
            },
          });
          _MapSet(delegatedByKey, key, res || { delegated: true });
        } catch (_e) {}
      }
    });
    renderFallbackItems();
  }

  function registerStatusItem(pluginId, spec) {
    const rawId = getOwn(spec, 'id');
    if (!spec || typeof spec !== 'object' || typeof rawId !== 'string' || !_StringTrim(rawId)) {
      throw new _Error('ERR_INVALID_STATUS_ITEM_ID');
    }
    const id = _StringTrim(rawId);
    const rawSurfaces = getOwn(spec, 'surfaces');
    if (_ArrayIsArray(rawSurfaces) && rawSurfaces.length > 0) {
      let allowedOnSurface = false;
      for (let i = 0; i < rawSurfaces.length; i += 1) {
        if (rawSurfaces[i] === surface) {
          allowedOnSurface = true;
          break;
        }
      }
      if (!allowedOnSurface) {
        return _ObjectFreeze({
          id,
          update() {},
          dispose() {},
        });
      }
    }
    const key = `${pluginId}:${id}`;
    const rawGetLabel = getOwn(spec, 'getLabel');
    let rawLabel = getOwn(spec, 'label');
    if (typeof rawGetLabel === 'function') {
      try {
        const dyn = rawGetLabel();
        if (typeof dyn === 'string' && _StringTrim(dyn)) rawLabel = dyn;
      } catch (_e) {}
    }
    const rawIcon = getOwn(spec, 'icon');
    const rawTooltip = getOwn(spec, 'tooltip');
    const rawBadge = getOwn(spec, 'badge');
    const rawAlign = getOwn(spec, 'align');
    const rawPriority = getOwn(spec, 'priority');
    const rawOnClick = getOwn(spec, 'onClick');
    const parsedPriority = _Number(rawPriority);
    const record = _ObjectCreate(null);
    record.key = key;
    record.pluginId = pluginId;
    record.id = id;
    record.label = _String(rawLabel || id);
    record.getLabel = typeof rawGetLabel === 'function' ? rawGetLabel : null;
    record.icon = typeof rawIcon === 'string' ? rawIcon : '';
    record.tooltip = typeof rawTooltip === 'string' ? rawTooltip : '';
    record.badge = rawBadge !== undefined && rawBadge !== null ? _String(rawBadge) : '';
    record.align = rawAlign === 'left' ? 'left' : 'right';
    record.priority = rawPriority !== undefined && _NumberIsFinite(parsedPriority) ? parsedPriority : 100;
    record.onClick = typeof rawOnClick === 'function' ? rawOnClick : null;
    record.unsubLocale = null;
    _MapSet(itemsByKey, key, record);

    const pushItemPatch = () => {
      const del = _MapGet(delegatedByKey, key);
      const delUpdateFn = getOwn(del, 'update');
      const patchObj = {
        label: record.label,
        icon: record.icon,
        tooltip: record.tooltip,
        badge: record.badge,
        priority: record.priority,
      };
      if (typeof delUpdateFn === 'function') {
        try {
          delUpdateFn(patchObj);
          return;
        } catch (_e) {}
      }
      const activeSvc = getDelegatedService();
      const updateFn = getOwn(activeSvc, 'updateItem');
      if (typeof updateFn === 'function') {
        try {
          const updateArgs = [];
          defineSafeDataProp(updateArgs, 0, pluginId);
          defineSafeDataProp(updateArgs, 1, id);
          defineSafeDataProp(updateArgs, 2, patchObj);
          _ReflectApply(updateFn, activeSvc, updateArgs);
        } catch (_e) {}
      } else {
        renderFallbackItems();
      }
    };

    if (record.getLabel && themeAndI18n && typeof themeAndI18n.onLocaleDidChange === 'function') {
      try {
        record.unsubLocale = themeAndI18n.onLocaleDidChange(() => {
          if (!_MapHas(itemsByKey, key) || !record.getLabel) return;
          try {
            const next = record.getLabel();
            if (typeof next === 'string' && _StringTrim(next) && next !== record.label) {
              record.label = next;
              pushItemPatch();
            }
          } catch (_e) {}
        });
      } catch (_e) {
        record.unsubLocale = null;
      }
    }

    const svc = getDelegatedService();
    if (svc) {
      try {
        const res = svc.registerItem({
          pluginId: record.pluginId,
          id: record.id,
          label: record.label,
          icon: record.icon,
          tooltip: record.tooltip,
          badge: record.badge,
          align: record.align,
          priority: record.priority,
          onClick: (ev) => {
            if (typeof record.onClick === 'function') {
              record.onClick(buildClickPayload(record, ev, ev && ev.anchorEl ? ev.anchorEl : null));
            }
          },
        });
        _MapSet(delegatedByKey, key, res || { delegated: true });
      } catch (_e) {}
    } else {
      renderFallbackItems();
    }

    return _ObjectFreeze({
      id,
      update(patch) {
        if (!_MapHas(itemsByKey, key) || !patch || typeof patch !== 'object') return;
        const pLabel = getOwn(patch, 'label');
        const pIcon = getOwn(patch, 'icon');
        const pTooltip = getOwn(patch, 'tooltip');
        const pBadge = getOwn(patch, 'badge');
        const pPriority = getOwn(patch, 'priority');
        if (pLabel !== undefined) record.label = _String(pLabel);
        if (pIcon !== undefined) record.icon = _String(pIcon || '');
        if (pTooltip !== undefined) record.tooltip = _String(pTooltip || '');
        if (pBadge !== undefined) record.badge = pBadge === null ? '' : _String(pBadge);
        if (pPriority !== undefined && _NumberIsFinite(_Number(pPriority))) {
          record.priority = _Number(pPriority);
        }
        pushItemPatch();
      },
      dispose() {
        if (!_MapHas(itemsByKey, key)) return;
        _MapDelete(itemsByKey, key);
        if (typeof record.unsubLocale === 'function') {
          try {
            record.unsubLocale();
          } catch (_e) {}
          record.unsubLocale = null;
        }
        const del = _MapGet(delegatedByKey, key);
        _MapDelete(delegatedByKey, key);
        const disposeFn = getOwn(del, 'dispose');
        if (typeof disposeFn === 'function') {
          try {
            disposeFn();
          } catch (_e) {}
        } else {
          const activeSvc = getDelegatedService();
          const removeFn = getOwn(activeSvc, 'removeItem');
          if (typeof removeFn === 'function') {
            try {
              const removeArgs = [];
              defineSafeDataProp(removeArgs, 0, pluginId);
              defineSafeDataProp(removeArgs, 1, id);
              _ReflectApply(removeFn, activeSvc, removeArgs);
            } catch (_e) {}
          }
        }
        renderFallbackItems();
      },
    });
  }

  function listStatusItems() {
    const out = [];
    _MapForEach(itemsByKey, (r) => {
      pushSafe(
        out,
        _ObjectFreeze({
          pluginId: r.pluginId,
          id: r.id,
          label: r.label,
          icon: r.icon,
          tooltip: r.tooltip,
          badge: r.badge,
          align: r.align,
          priority: r.priority,
          delegated: _MapHas(delegatedByKey, r.key),
        })
      );
    });
    return out;
  }

  function invokeStatusItem(pluginId, itemId, clickEvent = {}) {
    const rec = _MapGet(itemsByKey, `${pluginId}:${itemId}`);
    if (!rec || typeof rec.onClick !== 'function') {
      return { ok: false, reason: 'ERR_STATUS_ITEM_NOT_FOUND' };
    }
    rec.onClick(buildClickPayload(rec, clickEvent, clickEvent && clickEvent.anchorEl ? clickEvent.anchorEl : null));
    return { ok: true };
  }

  function disposePlugin(pluginId) {
    const toRemove = [];
    _MapForEach(itemsByKey, (rec, key) => {
      if (rec.pluginId === pluginId) pushSafe(toRemove, key);
    });
    for (let i = 0; i < toRemove.length; i += 1) {
      const key = toRemove[i];
      const rec = _MapGet(itemsByKey, key);
      _MapDelete(itemsByKey, key);
      if (rec && typeof rec.unsubLocale === 'function') {
        try {
          rec.unsubLocale();
        } catch (_e) {}
        rec.unsubLocale = null;
      }
      const del = _MapGet(delegatedByKey, key);
      _MapDelete(delegatedByKey, key);
      const disposeFn = getOwn(del, 'dispose');
      if (typeof disposeFn === 'function') {
        try {
          disposeFn();
        } catch (_e) {}
      }
    }
    renderFallbackItems();
  }

  return _ObjectFreeze({
    registerStatusItem,
    listStatusItems,
    invokeStatusItem,
    syncDelegation,
    isDelegated: () => !!getDelegatedService(),
    disposePlugin,
  });
}

module.exports = {
  createStatusItemRegistry,
};

  },
  "./section-action-registry.js": function(module, exports, require) {
'use strict';

/**
 * Vendor-neutral Tier-1 Declarative Section Action Registry (v3.3.0 — SOLID #0).
 *
 * - Lets plugins register host-styled action buttons on declarative host section targets
 *   (configured exclusively in `HostProfile.uiSectionTargets` — zero vendor literals here).
 * - Strictly ZERO HTML sinks (`innerHTML` / `outerHTML` / `insertAdjacentHTML` = 0).
 * - Mounts a single debounced `MutationObserver` ONLY while at least 1 action is registered,
 *   re-attaching seamlessly across SPA re-renders and disconnecting automatically on empty/dispose.
 * - Enforces `ev.isTrusted !== false` on user clicks.
 */

const { isInsideSelectorList } = require('./ignore-guard');

const _ObjectCreate = Object.create;
const _ObjectFreeze = Object.freeze;
const _ObjectDefineProperty = Object.defineProperty;
const _ObjectKeys = Object.keys;
const _ArrayIsArray = Array.isArray;
const _ArrayFrom = Array.from;
const _Map = Map;
const _Set = Set;
const _MapGet = Function.prototype.call.bind(Map.prototype.get);
const _MapSet = Function.prototype.call.bind(Map.prototype.set);
const _MapDelete = Function.prototype.call.bind(Map.prototype.delete);
const _MapValues = Function.prototype.call.bind(Map.prototype.values);
const _MapForEach = Function.prototype.call.bind(Map.prototype.forEach);
const _SetAdd = Function.prototype.call.bind(Set.prototype.add);
const _SetHas = Function.prototype.call.bind(Set.prototype.has);
const _SetForEach = Function.prototype.call.bind(Set.prototype.forEach);
const _Number = Number;
const _NumberIsFinite = Number.isFinite;
const _String = String;

function pushSafe(arr, value) {
  const desc = _ObjectCreate(null);
  desc.value = value;
  desc.writable = true;
  desc.enumerable = true;
  desc.configurable = true;
  _ObjectDefineProperty(arr, arr.length, desc);
}

const SAFE_ACTION_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,63}$/;
const SAFE_TARGET_ID_RE = /^[a-z0-9][a-z0-9._-]{1,95}$/;
const SECTION_STYLE_ATTR = 'data-addon-host-section-action-style';
const SECTION_GROUP_ATTR = 'data-addon-host-section-actions';
const SECTION_BTN_ATTR = 'data-addon-host-section-action-btn';

function normalizeText(value) {
  return _String(value || '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function buildSectionActionCss(mode) {
  const isLight = mode === 'light';
  const bg = isLight ? 'rgba(15, 23, 42, 0.05)' : 'rgba(255, 255, 255, 0.06)';
  const hoverBg = isLight ? 'rgba(15, 23, 42, 0.1)' : 'rgba(255, 255, 255, 0.12)';
  const border = isLight ? 'rgba(15, 23, 42, 0.16)' : 'rgba(255, 255, 255, 0.14)';
  const text = isLight ? '#0f172a' : '#f1f5f9';
  const badgeBg = isLight ? 'rgba(37, 99, 235, 0.12)' : 'rgba(56, 189, 248, 0.16)';
  const badgeFg = isLight ? '#1d4ed8' : '#7dd3fc';
  return `
[${SECTION_GROUP_ATTR}] {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}
[${SECTION_BTN_ATTR}] {
  appearance: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: 30px;
  padding: 5px 11px;
  border-radius: 7px;
  border: 1px solid ${border};
  background: ${bg};
  color: ${text};
  font-family: inherit;
  font-size: 12px;
  font-weight: 500;
  line-height: 1.25;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color 140ms ease, border-color 140ms ease, opacity 140ms ease;
}
[${SECTION_BTN_ATTR}]:hover:not(:disabled) {
  background: ${hoverBg};
}
[${SECTION_BTN_ATTR}]:focus-visible {
  outline: 2px solid #2563eb;
  outline-offset: 2px;
}
[${SECTION_BTN_ATTR}]:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
[${SECTION_BTN_ATTR}] .ag-sec-act-badge {
  display: inline-flex;
  align-items: center;
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 600;
  background: ${badgeBg};
  color: ${badgeFg};
}
@media (prefers-reduced-motion: reduce) {
  [${SECTION_BTN_ATTR}] { transition: none; }
}
`;
}

function applyShieldAttrs(el, extraNoTranslateAttributes) {
  if (!el || typeof el.setAttribute !== 'function') return;
  el.setAttribute('translate', 'no');
  el.setAttribute('data-addon-host-no-translate', 'true');
  el.setAttribute('data-addon-host-ignore', 'true');
  if (_ArrayIsArray(extraNoTranslateAttributes)) {
    for (let i = 0; i < extraNoTranslateAttributes.length; i += 1) {
      const attr = extraNoTranslateAttributes[i];
      if (typeof attr === 'string' && attr) {
        try {
          el.setAttribute(attr, 'true');
        } catch (_e) {}
      }
    }
  }
}

const DEFAULT_LABEL_SELECTORS = 'h1, h2, h3, h4, h5, h6, [role="heading"], button, span, summary';
const DEFAULT_EXCLUDE_ANCESTORS = ['aside', 'nav', 'pre', 'code', '[contenteditable="true"]'];
const MAX_LABEL_TEXT_LEN = 64;

function stripCountSuffix(txt) {
  let end = txt.length;
  while (end > 0 && /\s/.test(txt[end - 1])) end -= 1;
  if (end === 0) return '';
  if (txt[end - 1] === ')') {
    let idx = end - 1;
    while (idx > 0 && /\s/.test(txt[idx - 1])) idx -= 1;
    const digitsEnd = idx;
    while (idx > 0 && txt[idx - 1] >= '0' && txt[idx - 1] <= '9') idx -= 1;
    if (idx < digitsEnd) {
      while (idx > 0 && /\s/.test(txt[idx - 1])) idx -= 1;
      if (idx > 0 && txt[idx - 1] === '(') {
        return txt.slice(0, idx - 1).trim();
      }
    }
    return txt.slice(0, end);
  }
  const digitsEnd = end;
  while (end > 0 && txt[end - 1] >= '0' && txt[end - 1] <= '9') end -= 1;
  if (end < digitsEnd) {
    return txt.slice(0, end).trim();
  }
  return txt.slice(0, digitsEnd);
}

function buildExcludeList(excludeSelectors, defaultExcludes = []) {
  const seen = new _Set();
  _SetAdd(seen, '[data-addon-host-ignore]');
  _SetAdd(seen, `[${SECTION_GROUP_ATTR}]`);
  for (let i = 0; i < DEFAULT_EXCLUDE_ANCESTORS.length; i += 1) {
    _SetAdd(seen, DEFAULT_EXCLUDE_ANCESTORS[i]);
  }
  const sources = [defaultExcludes, excludeSelectors];
  for (let s = 0; s < sources.length; s += 1) {
    const list = sources[s];
    if (!_ArrayIsArray(list)) continue;
    for (let i = 0; i < list.length; i += 1) {
      if (typeof list[i] === 'string' && list[i].trim()) {
        _SetAdd(seen, list[i].trim());
      }
    }
  }
  const out = [];
  _SetForEach(seen, (val) => {
    pushSafe(out, val);
  });
  return out;
}

function matchesHeadingText(rawText, headingSet, allowCountSuffix) {
  const txt = normalizeText(rawText);
  if (!txt || txt.length > MAX_LABEL_TEXT_LEN) return false;
  if (headingSet.has(txt)) return true;
  if (allowCountSuffix !== false) {
    const stripped = stripCountSuffix(txt);
    if (stripped && headingSet.has(stripped)) return true;
  }
  return false;
}

function isInteractiveNode(node) {
  if (!node || node.nodeType !== 1) return false;
  const tag = _String(node.tagName || '').toUpperCase();
  if (tag === 'BUTTON' || tag === 'A') return true;
  if (typeof node.getAttribute === 'function' && node.getAttribute('role') === 'button') return true;
  return false;
}

function findHeaderRowMount(matchedEl, doc, targetConfig) {
  const maxDepth =
    Number.isInteger(targetConfig.maxParentDepth) && targetConfig.maxParentDepth >= 1
      ? Math.min(8, targetConfig.maxParentDepth)
      : 5;
  const requireSiblingActions = targetConfig.requireSiblingActions === true;

  let branch = matchedEl;
  let row = branch ? branch.parentElement || branch.parentNode : null;

  for (let depth = 1; depth <= maxDepth && row && row.nodeType === 1; depth += 1) {
    if (row === doc || row === doc.body || row === doc.documentElement) {
      break;
    }
    const rawChildren = _ArrayFrom(row.children || row.childNodes || []).filter(
      (node) =>
        node &&
        node.nodeType === 1 &&
        !(typeof node.getAttribute === 'function' && node.getAttribute(SECTION_GROUP_ATTR))
    );
    const branchIdx = rawChildren.indexOf(branch);
    const siblings = rawChildren.filter((node) => node !== branch);

    // Priority 1: sibling container (div/span/nav) holding interactive buttons on the same header row
    for (let i = siblings.length - 1; i >= 0; i -= 1) {
      const sib = siblings[i];
      const tag = _String(sib.tagName || '').toUpperCase();
      if (tag === 'DIV' || tag === 'SPAN' || tag === 'NAV') {
        const hasInteractive =
          typeof sib.querySelector === 'function' && Boolean(sib.querySelector('button, a, [role="button"]'));
        if (hasInteractive) {
          return {
            container: sib,
            insertPosition: targetConfig.insertPosition || 'before-first-child',
          };
        }
      }
    }

    // Priority 2: direct interactive button/link siblings on the same header row
    let firstDirectInteractive = null;
    for (let i = 0; i < rawChildren.length; i += 1) {
      const child = rawChildren[i];
      if (child === branch) continue;
      if (isInteractiveNode(child)) {
        if (branchIdx !== -1 && i > branchIdx) {
          firstDirectInteractive = child;
          break;
        }
        if (!firstDirectInteractive) firstDirectInteractive = child;
      }
    }
    if (firstDirectInteractive) {
      return {
        container: row,
        insertPosition: 'before-node',
        referenceNode: firstDirectInteractive,
      };
    }

    branch = row;
    row = branch.parentElement || branch.parentNode;
  }

  if (requireSiblingActions) {
    return null;
  }

  const directParent = matchedEl.parentElement || matchedEl.parentNode;
  if (!directParent || directParent === doc || directParent === doc.body || directParent === doc.documentElement) {
    return null;
  }
  return {
    container: directParent,
    insertPosition: 'append',
  };
}

function resolveTargetMountPoint(doc, targetConfig, defaultExcludeAncestorSelectors = []) {
  if (!doc || !targetConfig || typeof targetConfig !== 'object') return null;
  const rootSelectors = _ArrayIsArray(targetConfig.rootSelectors) ? targetConfig.rootSelectors : [];
  let root = null;
  if (rootSelectors.length > 0 && typeof doc.querySelector === 'function') {
    for (let i = 0; i < rootSelectors.length; i += 1) {
      const sel = rootSelectors[i];
      if (typeof sel !== 'string' || !sel.trim()) continue;
      try {
        const hit = doc.querySelector(sel);
        if (hit) {
          root = hit;
          break;
        }
      } catch (_e) {}
    }
    if (!root) {
      if (targetConfig.fallbackToDocumentRoot === true) {
        root = doc.body || doc.documentElement || doc;
      } else {
        return null;
      }
    }
  } else {
    root = doc.body || doc.documentElement || doc;
  }

  const containerSelectors = _ArrayIsArray(targetConfig.containerSelectors) ? targetConfig.containerSelectors : [];
  if (containerSelectors.length > 0 && root && typeof root.querySelector === 'function') {
    for (let i = 0; i < containerSelectors.length; i += 1) {
      const sel = containerSelectors[i];
      if (typeof sel !== 'string' || !sel.trim()) continue;
      try {
        const hit = root.querySelector(sel);
        if (hit) {
          return {
            container: hit,
            insertPosition: targetConfig.insertPosition || 'before-first-child',
          };
        }
      } catch (_e) {}
    }
  }

  const headingTexts = _ArrayIsArray(targetConfig.headingTexts)
    ? targetConfig.headingTexts.map((t) => normalizeText(t)).filter(Boolean)
    : [];
  if (headingTexts.length === 0 || !root || typeof root.querySelectorAll !== 'function') {
    return null;
  }
  const headingSet = new _Set(headingTexts);

  const labelSelectorStr =
    _ArrayIsArray(targetConfig.labelSelectors) && targetConfig.labelSelectors.length > 0
      ? targetConfig.labelSelectors.filter((s) => typeof s === 'string' && s.trim()).join(', ')
      : DEFAULT_LABEL_SELECTORS;
  const allowCountSuffix = targetConfig.allowCountSuffix !== false;
  const allExcludes = buildExcludeList(targetConfig.excludeAncestorSelectors, defaultExcludeAncestorSelectors);

  let candidates = [];
  try {
    candidates = _ArrayFrom(root.querySelectorAll(labelSelectorStr || DEFAULT_LABEL_SELECTORS));
  } catch (_e) {
    candidates = [];
  }

  const matched = [];
  for (let i = 0; i < candidates.length; i += 1) {
    const el = candidates[i];
    if (!el) continue;
    if (!matchesHeadingText(el.textContent, headingSet, allowCountSuffix)) continue;
    if (isInsideSelectorList(el, allExcludes)) continue;
    pushSafe(matched, el);
  }
  if (matched.length === 0) return null;

  // Prefer innermost matching nodes first (e.g., <span>MCP 서버</span> before its wrapping <button>)
  const innermost = matched.filter(
    (el) => !matched.some((other) => other !== el && typeof el.contains === 'function' && el.contains(other))
  );
  const ordered = innermost.concat(matched.filter((el) => !innermost.includes(el)));

  for (let i = 0; i < ordered.length; i += 1) {
    const mount = findHeaderRowMount(ordered[i], doc, targetConfig);
    if (mount && mount.container) return mount;
  }
  return null;
}

function syncOptionalSpan(doc, btn, currentEl, value, className, insertBeforeEl) {
  if (value) {
    if (!currentEl) {
      const span = doc.createElement('span');
      span.className = className;
      if (insertBeforeEl) {
        span.setAttribute('aria-hidden', 'true');
        btn.insertBefore(span, insertBeforeEl);
      } else {
        btn.appendChild(span);
      }
      span.textContent = value;
      return span;
    }
    if (currentEl.textContent !== value) currentEl.textContent = value;
    return currentEl;
  }
  if (currentEl && currentEl.parentNode === btn) {
    btn.removeChild(currentEl);
  }
  return null;
}

function isExactChildList(parent, expected) {
  const current = _ArrayFrom(parent.childNodes || []);
  if (current.length !== expected.length) return false;
  for (let i = 0; i < expected.length; i += 1) {
    if (current[i] !== expected[i]) return false;
  }
  return true;
}

function reconcileGroupChildren(grp, desiredButtons) {
  if (isExactChildList(grp, desiredButtons)) return;
  const desiredSet = new _Set(desiredButtons);
  const existing = _ArrayFrom(grp.childNodes || []);
  for (let i = 0; i < existing.length; i += 1) {
    if (!desiredSet.has(existing[i])) {
      grp.removeChild(existing[i]);
    }
  }
  for (let i = 0; i < desiredButtons.length; i += 1) {
    const expected = desiredButtons[i];
    const currentAt = grp.childNodes[i];
    if (currentAt === expected) continue;
    if (currentAt && typeof grp.insertBefore === 'function') {
      grp.insertBefore(expected, currentAt);
    } else {
      grp.appendChild(expected);
    }
  }
}

function createSectionActionRegistry(
  doc,
  win,
  {
    uiSectionTargets = {},
    defaultExcludeAncestorSelectors = [],
    themeAndI18n = null,
    extraNoTranslateAttributes = [],
    surface = 'desktop',
  } = {}
) {
  const targetsConfig = uiSectionTargets && typeof uiSectionTargets === 'object' ? uiSectionTargets : {};
  const baseExcludeSelectors = _ArrayIsArray(defaultExcludeAncestorSelectors) ? defaultExcludeAncestorSelectors : [];
  const items = new _Map(); // key (`${pluginId}:${id}`) -> record
  const mountedGroups = new _Map(); // target -> wrapperEl
  let observer = null;
  let syncTimer = null;
  let styleEl = null;
  let unsubTheme = null;
  let unsubLocale = null;
  let disposed = false;

  function ensureStyle() {
    if (!doc || typeof doc.createElement !== 'function') return;
    const mode = themeAndI18n && typeof themeAndI18n.getSnapshot === 'function' ? themeAndI18n.getSnapshot().mode : 'dark';
    const css = buildSectionActionCss(mode);
    if (styleEl && styleEl.isConnected !== false) {
      if (styleEl.textContent !== css) styleEl.textContent = css;
      return;
    }
    const existing = typeof doc.querySelector === 'function' ? doc.querySelector(`style[${SECTION_STYLE_ATTR}="1"]`) : null;
    if (existing) {
      styleEl = existing;
      if (styleEl.textContent !== css) styleEl.textContent = css;
      return;
    }
    const parent = doc.head || doc.documentElement || doc.body;
    if (!parent || typeof parent.appendChild !== 'function') return;
    const el = doc.createElement('style');
    el.setAttribute(SECTION_STYLE_ATTR, '1');
    el.setAttribute('data-addon-host-ignore', 'true');
    el.textContent = css;
    parent.appendChild(el);
    styleEl = el;
  }

  function isMountedGroupLive(grp) {
    if (!grp || !grp.parentNode || grp.isConnected === false || grp.parentNode.isConnected === false) {
      return false;
    }
    const root = doc.body || doc.documentElement;
    if (root) {
      let cur = grp.parentNode;
      while (cur) {
        if (cur === root) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    return true;
  }

  function isOwnedNode(node) {
    if (!node) return false;
    if (node === styleEl) return true;
    let owned = false;
    _MapForEach(mountedGroups, (grp) => {
      if (owned) return;
      if (node === grp || (typeof grp.contains === 'function' && grp.contains(node))) {
        owned = true;
      }
    });
    return owned;
  }

  function buildUnmountedExcludeLists() {
    const seenTargets = new _Set();
    const excludeLists = [];
    _MapForEach(items, (rec) => {
      const target = rec && rec.target;
      if (!target || _SetHas(seenTargets, target)) return;
      _SetAdd(seenTargets, target);
      const grp = _MapGet(mountedGroups, target);
      if (isMountedGroupLive(grp)) return;
      const cfg = Object.prototype.hasOwnProperty.call(targetsConfig, target) ? targetsConfig[target] : null;
      pushSafe(excludeLists, buildExcludeList(cfg && cfg.excludeAncestorSelectors, baseExcludeSelectors));
    });
    return excludeLists;
  }

  function isMutationIgnoredWithPrecomputed(targetNode, unmountedExcludeLists) {
    if (isOwnedNode(targetNode)) return true;
    for (let j = 0; j < unmountedExcludeLists.length; j += 1) {
      if (!isInsideSelectorList(targetNode, unmountedExcludeLists[j])) return false;
    }
    return true;
  }

  function isSelfOnlyMutations(mutations) {
    if (!_ArrayIsArray(mutations) || mutations.length === 0) return false;
    const unmountedExcludeLists = buildUnmountedExcludeLists();
    for (let i = 0; i < mutations.length; i += 1) {
      const m = mutations[i];
      if (!m || !m.target || !isMutationIgnoredWithPrecomputed(m.target, unmountedExcludeLists)) return false;
    }
    return true;
  }

  function drainObserverRecords() {
    if (observer && typeof observer.takeRecords === 'function') {
      try {
        observer.takeRecords();
      } catch (_e) {}
    }
  }

  function disconnectObserver() {
    if (syncTimer) {
      clearTimeout(syncTimer);
      syncTimer = null;
    }
    if (observer) {
      try {
        observer.disconnect();
      } catch (_e) {}
      observer = null;
    }
  }

  function ensureObserver() {
    if (disposed || observer || items.size === 0) return;
    const MO = (win && win.MutationObserver) || (typeof MutationObserver !== 'undefined' ? MutationObserver : null);
    const observeTarget = doc && (doc.body || doc.documentElement);
    if (!MO || !observeTarget) return;
    observer = new MO((mutations) => {
      if (disposed || syncTimer || isSelfOnlyMutations(mutations)) return;
      syncTimer = setTimeout(() => {
        syncTimer = null;
        if (!disposed) syncDomNow();
      }, 30);
    });
    try {
      observer.observe(observeTarget, { childList: true, subtree: true });
    } catch (_e) {
      observer = null;
    }
  }

  function removeGroupForTarget(target) {
    const grp = _MapGet(mountedGroups, target);
    if (grp && grp.parentNode && typeof grp.parentNode.removeChild === 'function') {
      try {
        grp.parentNode.removeChild(grp);
      } catch (_e) {}
    }
    _MapDelete(mountedGroups, target);
  }

  function syncButtonElement(rec) {
    if (!rec.buttonEl) return buildButtonElement(rec);
    const btn = rec.buttonEl;
    const prevTitle = btn.getAttribute('title');
    if (rec.tooltip) {
      if (prevTitle !== rec.tooltip) btn.setAttribute('title', rec.tooltip);
    } else if (prevTitle !== null) {
      btn.removeAttribute('title');
    }
    rec.iconEl = syncOptionalSpan(doc, btn, rec.iconEl, rec.icon, 'ag-sec-act-icon', rec.labelEl);
    if (rec.labelEl.textContent !== rec.label) {
      rec.labelEl.textContent = rec.label;
    }
    rec.badgeEl = syncOptionalSpan(doc, btn, rec.badgeEl, rec.badge, 'ag-sec-act-badge', null);
    return btn;
  }

  function buildButtonElement(rec) {
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.setAttribute(SECTION_BTN_ATTR, `${rec.pluginId}:${rec.id}`);
    btn.setAttribute('data-addon-host-owner', rec.pluginId);
    btn.setAttribute('data-addon-host-section-target', rec.target);
    applyShieldAttrs(btn, extraNoTranslateAttributes);

    const labelSpan = doc.createElement('span');
    labelSpan.className = 'ag-sec-act-label';
    labelSpan.textContent = rec.label;
    btn.appendChild(labelSpan);

    btn.addEventListener('click', (ev) => {
      if (ev && ev.isTrusted === false) return;
      invokeRecord(rec, {
        shiftKey: Boolean(ev && ev.shiftKey),
        ctrlKey: Boolean(ev && ev.ctrlKey),
        metaKey: Boolean(ev && ev.metaKey),
        altKey: Boolean(ev && ev.altKey),
        anchorEl: btn,
      });
    });

    rec.buttonEl = btn;
    rec.labelEl = labelSpan;
    rec.iconEl = null;
    rec.badgeEl = null;
    return syncButtonElement(rec);
  }

  function invokeRecord(rec, clickEv = {}) {
    if (!rec || typeof rec.onClick !== 'function') {
      return { ok: false, reason: 'ERR_SECTION_ACTION_NO_HANDLER' };
    }
    const payload = _ObjectFreeze({
      pluginId: rec.pluginId,
      actionId: rec.id,
      target: rec.target,
      shiftKey: Boolean(clickEv && clickEv.shiftKey),
      ctrlKey: Boolean(clickEv && clickEv.ctrlKey),
      metaKey: Boolean(clickEv && clickEv.metaKey),
      altKey: Boolean(clickEv && clickEv.altKey),
      anchorEl: (clickEv && clickEv.anchorEl) || rec.buttonEl || null,
    });
    try {
      rec.onClick(payload);
      return { ok: true, reason: null };
    } catch (err) {
      return { ok: false, reason: err && err.message ? err.message : 'ERR_SECTION_ACTION_CLICK_FAILED' };
    }
  }

  function syncDomNow() {
    if (disposed || !doc || typeof doc.createElement !== 'function') return;

    try {
      // Group active items by target
      const byTarget = new _Map();
      for (const rec of _MapValues(items)) {
        let arr = _MapGet(byTarget, rec.target);
        if (!arr) {
          arr = [];
          _MapSet(byTarget, rec.target, arr);
        }
        pushSafe(arr, rec);
      }

      // Remove mounted groups whose targets no longer have items
      for (const existingTarget of _ArrayFrom(mountedGroups.keys())) {
        if (!byTarget.has(existingTarget)) {
          removeGroupForTarget(existingTarget);
        }
      }

      if (byTarget.size === 0) {
        disconnectObserver();
        return;
      }

      ensureStyle();

      for (const [target, targetItems] of byTarget.entries()) {
        targetItems.sort((a, b) => {
          if (a.order !== b.order) return a.order - b.order;
          return a.seq - b.seq;
        });

        let grp = _MapGet(mountedGroups, target);
        if (!isMountedGroupLive(grp)) {
          const targetCfg = Object.prototype.hasOwnProperty.call(targetsConfig, target) ? targetsConfig[target] : null;
          const mount = resolveTargetMountPoint(doc, targetCfg, baseExcludeSelectors);
          if (!mount || !mount.container) {
            removeGroupForTarget(target);
            continue;
          }

          if (!grp || grp.parentNode !== mount.container) {
            if (grp && grp.parentNode && typeof grp.parentNode.removeChild === 'function') {
              try {
                grp.parentNode.removeChild(grp);
              } catch (_e) {}
            }
            grp = doc.createElement('span');
            grp.setAttribute(SECTION_GROUP_ATTR, target);
            applyShieldAttrs(grp, extraNoTranslateAttributes);

            if (
              mount.insertPosition === 'before-node' &&
              mount.referenceNode &&
              mount.referenceNode.parentNode === mount.container &&
              typeof mount.container.insertBefore === 'function'
            ) {
              mount.container.insertBefore(grp, mount.referenceNode);
            } else if (
              (mount.insertPosition === 'before-first-child' || mount.insertPosition === 'prepend') &&
              mount.container.firstChild &&
              typeof mount.container.insertBefore === 'function'
            ) {
              mount.container.insertBefore(grp, mount.container.firstChild);
            } else if (typeof mount.container.appendChild === 'function') {
              mount.container.appendChild(grp);
            }
            _MapSet(mountedGroups, target, grp);
          }
        }

        const desiredButtons = [];
        for (let i = 0; i < targetItems.length; i += 1) {
          pushSafe(desiredButtons, syncButtonElement(targetItems[i]));
        }
        reconcileGroupChildren(grp, desiredButtons);
      }
    } finally {
      drainObserverRecords();
    }
  }

  let seqCounter = 0;

  if (themeAndI18n && typeof themeAndI18n.createThemeHandle === 'function') {
    try {
      const th = themeAndI18n.createThemeHandle();
      if (th && typeof th.onDidChange === 'function') {
        unsubTheme = th.onDidChange(() => {
          if (!disposed && styleEl) ensureStyle();
        });
      }
    } catch (_e) {}
  }

  if (themeAndI18n && typeof themeAndI18n.onLocaleDidChange === 'function') {
    try {
      unsubLocale = themeAndI18n.onLocaleDidChange(() => {
        if (disposed) return;
        let changed = false;
        for (const rec of _MapValues(items)) {
          if (typeof rec.getLabel !== 'function') continue;
          try {
            const next = rec.getLabel();
            if (typeof next === 'string' && next.trim() && next.trim() !== rec.label) {
              rec.label = next.trim();
              changed = true;
            }
          } catch (_e) {}
        }
        if (changed) syncDomNow();
      });
    } catch (_e) {
      unsubLocale = null;
    }
  }

  function hasTarget(targetId) {
    if (typeof targetId !== 'string' || !targetId.trim()) return false;
    return Object.prototype.hasOwnProperty.call(targetsConfig, targetId.trim());
  }

  function registerSectionAction(pluginId, spec = {}) {
    if (!spec || typeof spec !== 'object') {
      throw new Error('ERR_INVALID_SECTION_ACTION_SPEC');
    }
    const id = typeof spec.id === 'string' ? spec.id.trim() : '';
    if (!id || !SAFE_ACTION_ID_RE.test(id)) {
      throw new Error('ERR_INVALID_SECTION_ACTION_ID');
    }
    const target = typeof spec.target === 'string' ? spec.target.trim() : '';
    if (!target || !SAFE_TARGET_ID_RE.test(target)) {
      throw new Error('ERR_INVALID_SECTION_ACTION_TARGET');
    }
    if (_ArrayIsArray(spec.surfaces) && spec.surfaces.length > 0 && !spec.surfaces.includes(surface)) {
      return _ObjectFreeze({
        id,
        target,
        update() {},
        dispose() {},
      });
    }
    const getLabelFn = typeof spec.getLabel === 'function' ? spec.getLabel : null;
    let label = typeof spec.label === 'string' && spec.label.trim() ? spec.label.trim() : '';
    if (getLabelFn) {
      try {
        const dyn = getLabelFn();
        if (typeof dyn === 'string' && dyn.trim()) label = dyn.trim();
      } catch (_e) {}
    }
    if (!label) {
      throw new Error('ERR_INVALID_SECTION_ACTION_LABEL');
    }

    const key = `${pluginId}:${id}`;
    seqCounter += 1;
    const record = {
      key,
      pluginId,
      id,
      target,
      label,
      getLabel: getLabelFn,
      icon: typeof spec.icon === 'string' ? spec.icon : '',
      tooltip: typeof spec.tooltip === 'string' ? spec.tooltip : '',
      badge: spec.badge !== undefined && spec.badge !== null ? _String(spec.badge) : null,
      order: _NumberIsFinite(_Number(spec.order)) ? _Number(spec.order) : 100,
      onClick: typeof spec.onClick === 'function' ? spec.onClick : null,
      seq: seqCounter,
      buttonEl: null,
      labelEl: null,
      iconEl: null,
      badgeEl: null,
    };
    _MapSet(items, key, record);
    syncDomNow();
    ensureObserver();

    let handleDisposed = false;
    return _ObjectFreeze({
      id,
      target,
      update(patch = {}) {
        if (handleDisposed || disposed || !patch || typeof patch !== 'object') return;
        if (typeof patch.label === 'string' && patch.label.trim()) record.label = patch.label.trim();
        if (patch.icon !== undefined) record.icon = typeof patch.icon === 'string' ? patch.icon : '';
        if (patch.tooltip !== undefined) record.tooltip = typeof patch.tooltip === 'string' ? patch.tooltip : '';
        if (patch.badge !== undefined) record.badge = patch.badge === null ? null : _String(patch.badge);
        if (patch.order !== undefined && _NumberIsFinite(_Number(patch.order))) record.order = _Number(patch.order);
        syncDomNow();
      },
      dispose() {
        if (handleDisposed) return;
        handleDisposed = true;
        if (_MapGet(items, key) === record) {
          _MapDelete(items, key);
          syncDomNow();
        }
      },
    });
  }

  function listSectionActions() {
    const out = [];
    for (const rec of _MapValues(items)) {
      pushSafe(
        out,
        _ObjectFreeze({
          pluginId: rec.pluginId,
          id: rec.id,
          target: rec.target,
          label: rec.label,
          icon: rec.icon,
          tooltip: rec.tooltip,
          badge: rec.badge,
          order: rec.order,
          mounted: Boolean(rec.buttonEl && rec.buttonEl.parentNode && rec.buttonEl.parentNode.parentNode),
        })
      );
    }
    return _ObjectFreeze(out);
  }

  function invokeSectionAction(pluginId, actionId, clickEv = {}) {
    const rec = _MapGet(items, `${pluginId}:${actionId}`);
    if (!rec) {
      return { ok: false, reason: `ERR_SECTION_ACTION_NOT_FOUND:${pluginId}:${actionId}` };
    }
    return invokeRecord(rec, clickEv);
  }

  function disposePlugin(pluginId) {
    let changed = false;
    for (const rec of _ArrayFrom(_MapValues(items))) {
      if (rec.pluginId === pluginId) {
        _MapDelete(items, rec.key);
        changed = true;
      }
    }
    if (changed) syncDomNow();
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    disconnectObserver();
    if (typeof unsubTheme === 'function') {
      try {
        unsubTheme();
      } catch (_e) {}
      unsubTheme = null;
    }
    if (typeof unsubLocale === 'function') {
      try {
        unsubLocale();
      } catch (_e) {}
      unsubLocale = null;
    }
    items.clear();
    for (const target of _ArrayFrom(mountedGroups.keys())) {
      removeGroupForTarget(target);
    }
    if (styleEl && styleEl.parentNode && typeof styleEl.parentNode.removeChild === 'function') {
      try {
        styleEl.parentNode.removeChild(styleEl);
      } catch (_e) {}
    }
    styleEl = null;
  }

  return _ObjectFreeze({
    registerSectionAction,
    listSectionActions,
    invokeSectionAction,
    hasTarget,
    syncDomNow,
    disposePlugin,
    dispose,
    getConfiguredTargets: () => _ObjectFreeze(_ObjectKeys(targetsConfig)),
  });
}

module.exports = {
  SECTION_STYLE_ATTR,
  SECTION_GROUP_ATTR,
  SECTION_BTN_ATTR,
  createSectionActionRegistry,
};

  },
  "./settings-page-coordinator.js": function(module, exports, require) {
'use strict';

/**
 * Vendor-neutral Unified Settings Page Coordinator for Tier-1 `ui.registerSettingsPage` (v3.0.3 — SOLID #0).
 *
 * - Bridges both Desktop Settings sidebar tabs (`settingsTabs` + inline Desktop Settings pane host)
 *   AND Remote Web Drawer settings tabs through a single declarative API.
 * - Supports either a Tier-2 declarative JSON `schema` (with `state`, `onChange`, `onAction`)
 *   OR a Tier-3 Shadow-DOM `render(canvasRoot)` callback.
 * - When an inline Settings host (`setInlineHost`) is mounted (Desktop Settings view), renders
 *   registered plugin pages directly inline inside the Settings content pane like a native tab;
 *   otherwise falls back cleanly to a host-managed modal/panel overlay (Command Palette / Remote Web).
 */

function createSettingsPageCoordinator({ settingsTabs = null, openTier2Modal = null, openTier3Modal = null } = {}) {
  const pagesByKey = new Map(); // `${pluginId}:${pageId}` -> record
  const changeListeners = new Set();
  let inlineHost = null;
  let activePageKey = null;
  let activePageHandle = null;

  function notifyChange() {
    for (const fn of Array.from(changeListeners)) {
      try {
        fn();
      } catch (_e) {}
    }
  }

  function closeActiveHandle() {
    const prev = activePageHandle;
    activePageHandle = null;
    activePageKey = null;
    if (prev && typeof prev.close === 'function') {
      try {
        prev.close();
      } catch (_e) {}
    }
  }

  function setInlineHost(host) {
    if (host && typeof host.canMountInline === 'function' && typeof host.mountInlinePage === 'function') {
      inlineHost = host;
      return () => {
        if (inlineHost === host) inlineHost = null;
      };
    }
    inlineHost = null;
    return () => {};
  }

  function registerSettingsPage(pluginMeta, spec = {}) {
    if (!spec || typeof spec !== 'object' || typeof spec.id !== 'string' || !spec.id.trim()) {
      throw new Error('ERR_INVALID_SETTINGS_PAGE_ID');
    }
    const pageId = spec.id.trim();
    const key = `${pluginMeta.pluginId}:${pageId}`;
    const resolveTitle = () => {
      if (typeof spec.getTitle === 'function') {
        try {
          const dynamic = spec.getTitle();
          if (typeof dynamic === 'string' && dynamic.trim()) return dynamic.trim();
        } catch (_e) {}
      }
      return String(spec.title || spec.label || pageId);
    };
    const showLocaleSwitch = spec.showLocaleSwitch !== false;
    const hasSchema = Boolean((spec.schema && typeof spec.schema === 'object') || typeof spec.getSchema === 'function');
    const hasRender = typeof spec.render === 'function';
    if (!hasSchema && !hasRender) {
      throw new Error('ERR_SETTINGS_PAGE_REQUIRES_SCHEMA_OR_RENDER');
    }

    const openPage = () => {
      closeActiveHandle();
      const liveTitle = resolveTitle();

      let openedHandle = null;
      const onClosed = () => {
        if (activePageHandle === openedHandle) {
          activePageHandle = null;
          activePageKey = null;
        }
      };

      if (inlineHost && typeof inlineHost.canMountInline === 'function' && inlineHost.canMountInline()) {
        openedHandle = inlineHost.mountInlinePage({
          pluginMeta,
          pageId,
          key,
          title: liveTitle,
          showLocaleSwitch,
          kind: hasSchema ? 'schema' : 'canvas',
          spec,
          onClosed,
        });
        if (openedHandle) {
          activePageHandle = openedHandle;
          activePageKey = key;
          return openedHandle;
        }
      }

      if (hasSchema && typeof openTier2Modal === 'function') {
        openedHandle = openTier2Modal(pluginMeta, {
          title: liveTitle,
          getTitle: typeof spec.getTitle === 'function' ? resolveTitle : null,
          showLocaleSwitch,
          placement: { zone: 'surface-center', width: spec.width || 560 },
          tree: typeof spec.getSchema === 'function' ? spec.getSchema() : spec.schema,
          state: typeof spec.getState === 'function' ? spec.getState() : spec.state || {},
          onChange: spec.onChange || null,
          onAction: spec.onAction || null,
          onClose: () => {
            onClosed();
            if (typeof spec.onClose === 'function') spec.onClose();
          },
        });
        if (openedHandle) {
          activePageHandle = openedHandle;
          activePageKey = key;
        }
        return openedHandle;
      }
      if (hasRender && typeof openTier3Modal === 'function') {
        openedHandle = openTier3Modal(pluginMeta, {
          title: liveTitle,
          getTitle: typeof spec.getTitle === 'function' ? resolveTitle : null,
          showLocaleSwitch,
          placement: { zone: 'surface-center', width: spec.width || 560 },
          onClose: () => {
            onClosed();
            if (typeof spec.onClose === 'function') spec.onClose();
          },
        });
        if (openedHandle) {
          activePageHandle = openedHandle;
          activePageKey = key;
          if (openedHandle.bodyEl) {
            spec.render(openedHandle.bodyEl, openedHandle);
          }
        }
        return openedHandle;
      }
      return null;
    };

    let tabHandle = null;
    if (settingsTabs && typeof settingsTabs.registerSettingsTab === 'function') {
      tabHandle = settingsTabs.registerSettingsTab(pluginMeta.pluginId, pageId, {
        label: resolveTitle(),
        onSelect: () => openPage(),
      });
    }

    const record = {
      key,
      pluginId: pluginMeta.pluginId,
      id: pageId,
      resolveTitle,
      showLocaleSwitch,
      order: Number.isFinite(Number(spec.order)) ? Number(spec.order) : 100,
      kind: hasSchema ? 'schema' : 'canvas',
      openPage,
      tabHandle,
    };
    pagesByKey.set(key, record);
    notifyChange();

    return Object.freeze({
      id: pageId,
      open: openPage,
      update(nextSchema, nextState) {
        if (nextSchema && typeof nextSchema === 'object') spec.schema = nextSchema;
        if (nextState && typeof nextState === 'object') spec.state = nextState;
        if (activePageKey === key && activePageHandle && typeof activePageHandle.update === 'function') {
          activePageHandle.update(nextSchema || spec.schema, nextState);
        }
      },
      dispose() {
        if (activePageKey === key) {
          closeActiveHandle();
        }
        if (tabHandle && typeof tabHandle.unregister === 'function') {
          try {
            tabHandle.unregister();
          } catch (_e) {}
        }
        const deleted = pagesByKey.delete(key);
        if (deleted) notifyChange();
      },
    });
  }

  function listSettingsPages() {
    return Array.from(pagesByKey.values())
      .sort((a, b) => (a.order !== b.order ? a.order - b.order : a.key < b.key ? -1 : 1))
      .map((r) =>
        Object.freeze({
          pluginId: r.pluginId,
          id: r.id,
          title: typeof r.resolveTitle === 'function' ? r.resolveTitle() : r.title,
          order: r.order,
          kind: r.kind,
          showLocaleSwitch: r.showLocaleSwitch !== false,
        })
      );
  }

  function openSettingsPage(pluginId, pageId) {
    const rec = pagesByKey.get(`${pluginId}:${pageId}`);
    if (!rec) return { ok: false, reason: 'ERR_SETTINGS_PAGE_NOT_FOUND' };
    const handle = rec.openPage();
    return { ok: true, handle };
  }

  function disposePlugin(pluginId) {
    let removed = false;
    for (const [key, rec] of Array.from(pagesByKey.entries())) {
      if (rec.pluginId !== pluginId) continue;
      if (activePageKey === key) {
        closeActiveHandle();
      }
      if (rec.tabHandle && typeof rec.tabHandle.unregister === 'function') {
        try {
          rec.tabHandle.unregister();
        } catch (_e) {}
      }
      if (pagesByKey.delete(key)) removed = true;
    }
    if (removed) notifyChange();
  }

  function onChange(listener) {
    if (typeof listener !== 'function') return () => {};
    changeListeners.add(listener);
    return () => {
      changeListeners.delete(listener);
    };
  }

  return Object.freeze({
    registerSettingsPage,
    listSettingsPages,
    openSettingsPage,
    setInlineHost,
    getActivePageKey: () => activePageKey,
    disposePlugin,
    onChange,
  });
}

module.exports = {
  createSettingsPageCoordinator,
};

  },
  "./context-v3.js": function(module, exports, require) {
'use strict';

/**
 * Clean-Slate ISP-Segregated AddonContextV3 Builder (v3.0.0 — SOLID #0).
 *
 * Always-on namespaces:
 *   `apiVersion: 3`, `meta`, `env` (abstract surface & capabilities — NO raw `hostProfileId`),
 *   `theme`, `i18n`, `ui` (Tier 1 + Tier 2 + Tier 3), `storage`, `events`, `services`, `lifecycle` (`AbortSignal`)
 *
 * Capability-gated namespaces (strictly omitted / `undefined` when undeclared, unapproved, or unsupported):
 *   `net?`, `dom?`, `configBridge?`, `settingsBridge?`
 */

const { buildOverlayChrome, createSchemaUiController } = require('./ui-schema-renderer');
const { validateSafeCssText } = require('./style-manager');
const { evaluateNetRequest } = require('../../core/net-policy');
const { normalizeHostDiagnostic, deepFreezeDiagnostic } = require('../../core/diagnostic-normalizer');
const { redactSensitiveText, sanitizeError } = require('./security-redactor');
const { createBrowserIo, hasActiveUserGesture } = require('./browser-io');
const {
  _Promise,
  hardenReturnedPromise,
  makeResolvedPromise,
  makeRejectedPromise,
  observeAsyncValue,
  safeResolveAndThen,
  shadowThenableOnResolvedValue,
} = require('./promise-safe');

const _String = String;
const _DateNow = Date.now;
const _JSONParse = JSON.parse;
const _ObjectCreate = Object.create;
const _ObjectDefineProperty = Object.defineProperty;
const _ObjectFreeze = Object.freeze;
const _ObjectKeys = Object.keys;
const _ObjectHasOwn = Function.prototype.call.bind(Object.prototype.hasOwnProperty);
const _ReflectApply = Reflect.apply;
const _ArrayIsArray = Array.isArray;
const _ArrayJoin = Function.prototype.call.bind(Array.prototype.join);
const _StringTrim = Function.prototype.call.bind(String.prototype.trim);
const _Set = Set;
const _SetAdd = Function.prototype.call.bind(Set.prototype.add);
const _SetDelete = Function.prototype.call.bind(Set.prototype.delete);
const _SetClear = Function.prototype.call.bind(Set.prototype.clear);
const _SetForEach = Function.prototype.call.bind(Set.prototype.forEach);
const _WeakMap = WeakMap;
const _WeakMapGet = Function.prototype.call.bind(WeakMap.prototype.get);
const _WeakMapSet = Function.prototype.call.bind(WeakMap.prototype.set);

// BLK-02: Null-prototype descriptor avoids both Object.prototype.<prop> setter theft
// AND Object.prototype.get/set descriptor collision throws in shared World 998.
function defineSafeReadOnlyProp(target, key, value) {
  const desc = _ObjectCreate(null);
  desc.value = value;
  desc.enumerable = true;
  desc.writable = false;
  desc.configurable = false;
  _ObjectDefineProperty(target, key, desc);
}

function defineSafeDataProp(target, key, value) {
  const desc = _ObjectCreate(null);
  desc.value = value;
  desc.enumerable = true;
  desc.writable = true;
  desc.configurable = true;
  _ObjectDefineProperty(target, key, desc);
}

function pushSafe(arr, value) {
  defineSafeDataProp(arr, arr.length, value);
}

function arrayIncludesSafe(arr, target) {
  if (!arr || typeof arr.length !== 'number') return false;
  for (let i = 0; i < arr.length; i += 1) {
    if (_ObjectHasOwn(arr, i) && arr[i] === target) return true;
  }
  return false;
}

function getOwn(obj, key) {
  if (!obj || (typeof obj !== 'object' && typeof obj !== 'function')) return undefined;
  return _ObjectHasOwn(obj, key) ? obj[key] : undefined;
}

function cloneAndFreezeNestedValue(val, depth = 0) {
  if (val === null || val === undefined || typeof val !== 'object' || depth > 6) {
    return val;
  }
  if (_ArrayIsArray(val)) {
    const arr = [];
    for (let i = 0; i < val.length; i += 1) {
      if (_ObjectHasOwn(val, i)) {
        defineSafeDataProp(arr, arr.length, cloneAndFreezeNestedValue(val[i], depth + 1));
      }
    }
    shadowThenableOnResolvedValue(arr);
    return _ObjectFreeze(arr);
  }
  const copy = {};
  const keys = _ObjectKeys(val);
  for (let i = 0; i < keys.length; i += 1) {
    const k = keys[i];
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    const raw = getOwn(val, k);
    if ((k === 'diagnostic' || k === 'hostRefreshDiagnostic') && raw && typeof raw === 'object') {
      defineSafeDataProp(copy, k, deepFreezeDiagnostic(raw));
    } else {
      defineSafeDataProp(copy, k, cloneAndFreezeNestedValue(raw, depth + 1));
    }
  }
  shadowThenableOnResolvedValue(copy);
  return _ObjectFreeze(copy);
}

function cloneAndFreezeSecretsResult(res) {
  const out = {};
  if (res && typeof res === 'object') {
    const keys = _ObjectKeys(res);
    for (let i = 0; i < keys.length; i += 1) {
      const k = keys[i];
      const v = getOwn(res, k);
      if (k === 'diagnostic' && v && typeof v === 'object') {
        defineSafeDataProp(out, k, deepFreezeDiagnostic(v));
      } else {
        defineSafeDataProp(out, k, v);
      }
    }
  } else {
    defineSafeDataProp(out, 'ok', false);
  }
  if (getOwn(out, 'ok') === false && !getOwn(out, 'diagnostic')) {
    defineSafeDataProp(out, 'diagnostic', deepFreezeDiagnostic(normalizeHostDiagnostic({ code: getOwn(out, 'reason') })));
  }
  shadowThenableOnResolvedValue(out);
  return _ObjectFreeze(out);
}

// NB-01 / R4-NB-02: Module-scoped LIFO stack for v3 overlays with prototype-safe mutations.
const v3EscapeStack = [];
let v3OverlaySeq = 0;
let v3NetReqSeq = 0;

function attachNonEnumerableMethod(target, name, fn) {
  const desc = _ObjectCreate(null);
  desc.value = fn;
  desc.enumerable = false;
  desc.configurable = true;
  desc.writable = true;
  _ObjectDefineProperty(target, name, desc);
}

function decorateNetResponse(res) {
  if (!res || typeof res !== 'object') return res;
  const out = {};
  const keys = _ObjectKeys(res);
  for (let i = 0; i < keys.length; i += 1) {
    const k = keys[i];
    const v = getOwn(res, k);
    if (k === 'diagnostic' && v && typeof v === 'object') {
      defineSafeDataProp(out, k, deepFreezeDiagnostic(v));
    } else {
      defineSafeDataProp(out, k, v);
    }
  }
  if (getOwn(out, 'ok') === false && !getOwn(out, 'diagnostic')) {
    const rawStatus = getOwn(out, 'status');
    const httpStatus = typeof rawStatus === 'number' && rawStatus >= 100 && rawStatus <= 599 ? rawStatus : null;
    defineSafeDataProp(
      out,
      'diagnostic',
      deepFreezeDiagnostic(normalizeHostDiagnostic({ code: getOwn(out, 'reason'), httpStatus }))
    );
  }
  shadowThenableOnResolvedValue(out);
  attachNonEnumerableMethod(out, 'text', () => makeResolvedPromise(_String(out.bodyText !== undefined && out.bodyText !== null ? out.bodyText : '')));
  attachNonEnumerableMethod(out, 'json', () => {
    try {
      const parsed = _JSONParse(_String(out.bodyText !== undefined && out.bodyText !== null ? out.bodyText : ''));
      return makeResolvedPromise(shadowThenableOnResolvedValue(parsed));
    } catch (err) {
      return makeRejectedPromise(err);
    }
  });
  return out;
}

function freezePortResult(res) {
  if (!res || typeof res !== 'object') {
    const fallback = {
      ok: false,
      reason: 'ERR_PORT_LEASE_UNAVAILABLE',
      diagnostic: deepFreezeDiagnostic(normalizeHostDiagnostic({ code: 'ERR_PORT_LEASE_UNAVAILABLE' })),
    };
    shadowThenableOnResolvedValue(fallback);
    return _ObjectFreeze(fallback);
  }
  const out = {};
  const keys = _ObjectKeys(res);
  for (let i = 0; i < keys.length; i += 1) {
    const k = keys[i];
    const v = getOwn(res, k);
    if (k === 'diagnostic' && v && typeof v === 'object') {
      defineSafeDataProp(out, k, deepFreezeDiagnostic(v));
    } else if (k === 'ports' && _ArrayIsArray(v)) {
      const clonedPorts = [];
      for (let j = 0; j < v.length; j += 1) {
        const item = v[j];
        if (item && typeof item === 'object') {
          const itemCopy = {};
          const itemKeys = _ObjectKeys(item);
          for (let m = 0; m < itemKeys.length; m += 1) {
            defineSafeDataProp(itemCopy, itemKeys[m], item[itemKeys[m]]);
          }
          shadowThenableOnResolvedValue(itemCopy);
          defineSafeDataProp(clonedPorts, clonedPorts.length, _ObjectFreeze(itemCopy));
        } else {
          defineSafeDataProp(clonedPorts, clonedPorts.length, item);
        }
      }
      defineSafeDataProp(out, 'ports', _ObjectFreeze(clonedPorts));
    } else {
      defineSafeDataProp(out, k, v);
    }
  }
  if (getOwn(out, 'ok') === false && !getOwn(out, 'diagnostic')) {
    defineSafeDataProp(out, 'diagnostic', deepFreezeDiagnostic(normalizeHostDiagnostic({ code: getOwn(out, 'reason') })));
  }
  shadowThenableOnResolvedValue(out);
  return _ObjectFreeze(out);
}

function freezeUpdateResult(res, fallbackReason) {
  if (!res || typeof res !== 'object') {
    const fallback = {
      ok: false,
      reason: fallbackReason,
      diagnostic: deepFreezeDiagnostic(normalizeHostDiagnostic({ code: fallbackReason })),
    };
    shadowThenableOnResolvedValue(fallback);
    return _ObjectFreeze(fallback);
  }
  const out = {};
  const keys = _ObjectKeys(res);
  for (let i = 0; i < keys.length; i += 1) {
    const k = keys[i];
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    const v = getOwn(res, k);
    if (k === 'diagnostic' && v && typeof v === 'object') {
      defineSafeDataProp(out, k, deepFreezeDiagnostic(v));
    } else if (v && typeof v === 'object') {
      defineSafeDataProp(out, k, cloneAndFreezeNestedValue(v, 1));
    } else {
      defineSafeDataProp(out, k, v);
    }
  }
  if (getOwn(out, 'ok') === false && !getOwn(out, 'diagnostic')) {
    defineSafeDataProp(
      out,
      'diagnostic',
      deepFreezeDiagnostic(normalizeHostDiagnostic({ code: getOwn(out, 'reason') || fallbackReason }))
    );
  }
  shadowThenableOnResolvedValue(out);
  return _ObjectFreeze(out);
}

const MODAL_BACKDROP_STYLE_ATTR = 'data-addon-host-v3-backdrop';
const MODAL_BACKDROP_CSS = `
dialog[data-addon-host-v3-overlay="modal"]::backdrop,
dialog[data-addon-host-modal-dialog="1"]::backdrop {
  background: rgba(5, 8, 15, 0.56);
  backdrop-filter: blur(4px);
  -webkit-backdrop-filter: blur(4px);
}
`;
const modalBackdropDocs = typeof WeakSet === 'function' ? new WeakSet() : null;

function ensureModalBackdropStyle(doc) {
  if (!doc || typeof doc.createElement !== 'function') return;
  try {
    if (modalBackdropDocs && modalBackdropDocs.has(doc)) return;
    const targetParent = doc.head || doc.documentElement || doc.body;
    const existing =
      (targetParent && typeof targetParent.querySelector === 'function'
        ? targetParent.querySelector(`[${MODAL_BACKDROP_STYLE_ATTR}="1"]`)
        : null) ||
      (typeof doc.querySelector === 'function' ? doc.querySelector(`[${MODAL_BACKDROP_STYLE_ATTR}="1"]`) : null);
    if (existing) {
      if (modalBackdropDocs) modalBackdropDocs.add(doc);
      return;
    }
    if (!targetParent || typeof targetParent.appendChild !== 'function') return;
    const styleEl = doc.createElement('style');
    styleEl.setAttribute(MODAL_BACKDROP_STYLE_ATTR, '1');
    styleEl.textContent = MODAL_BACKDROP_CSS;
    targetParent.appendChild(styleEl);
    if (modalBackdropDocs) modalBackdropDocs.add(doc);
  } catch (_e) {}
}

function removeFromEscapeStack(fn) {
  let idx = -1;
  for (let i = 0; i < v3EscapeStack.length; i += 1) {
    if (v3EscapeStack[i] === fn) {
      idx = i;
      break;
    }
  }
  if (idx === -1) return;
  for (let i = idx; i < v3EscapeStack.length - 1; i += 1) {
    defineSafeDataProp(v3EscapeStack, i, v3EscapeStack[i + 1]);
  }
  v3EscapeStack.length -= 1;
}

function detectLayoutMode(win) {
  const w = win && Number.isFinite(Number(win.innerWidth)) ? Number(win.innerWidth) : 1280;
  if (w > 0 && w <= 640) return 'mobile';
  if (w > 0 && w <= 1024) return 'compact';
  return 'desktop';
}

/**
 * Builds the frozen, permission-gated `AddonContextV3` object injected into an `AddonManifest.v3` renderer addon.
 *
 * @param {Record<string, unknown>} options
 * @returns {Readonly<Record<string, unknown>>}
 */
function createAddonContextV3({
  doc,
  win,
  pluginMeta,
  surface = 'desktop',
  hostVersion = '3.5.0',
  uiAnchors = {},
  hostBridge = null,
  extraNoTranslateAttributes = [],
  styleManager,
  slotManager,
  surfaceGeometry,
  placementEngine,
  modalPortal,
  regionObserver,
  themeAndI18n,
  toastManager,
  statusItemRegistry,
  sectionActionRegistry,
  settingsPageCoordinator,
  serviceBus,
  eventBus,
  storageV3,
  registerCommand,
  listCommands,
  invokeCommand,
  isElementInsideIgnored,
  readConfigScope,
  writeConfigScope,
  refreshConfigScope,
  invokeConfigAction,
  listConfigBackups,
  restoreConfigBackup,
  hasConfigBridge,
  frozenConfigScopes,
  hasSettingsBridge,
  getSettings,
  onSettingsChange,
  saveSettings,
  onSecretsChange,
  emitSecretsChange,
  onUpdateStatusChange,
  openHostBridgeDialog,
  assertActive,
  addDisposer,
  disposeSelf,
  runSafe,
  addManagedListener,
}) {
  // R4-NB-02: Use own-property lookups so inherited Object.prototype.net/dom/trustLevel cannot expose undeclared capabilities.
  const pluginId = getOwn(pluginMeta, 'pluginId');
  const displayName = getOwn(pluginMeta, 'displayName') || pluginId;
  const effectiveTrustLevel = getOwn(pluginMeta, 'trustLevel') || 'restricted';
  const rawPerms = getOwn(pluginMeta, 'permissions');
  const perms = rawPerms && typeof rawPerms === 'object' ? rawPerms : null;
  const rawNet = getOwn(perms, 'net');
  const netPerm = rawNet && typeof rawNet === 'object' ? rawNet : null;
  const rawDom = getOwn(perms, 'dom');
  const domPerm = rawDom && typeof rawDom === 'object' ? rawDom : null;
  const rawSecrets = getOwn(perms, 'secrets');
  const secretsPerm = rawSecrets && typeof rawSecrets === 'object' && !_ArrayIsArray(rawSecrets) ? rawSecrets : null;
  const rawUiPerm = getOwn(perms, 'ui');
  const uiPerm = rawUiPerm && typeof rawUiPerm === 'object' && !_ArrayIsArray(rawUiPerm) ? rawUiPerm : null;
  const allowSectionActions = !(uiPerm && getOwn(uiPerm, 'sectionActions') === false);

  const netHttpsHosts = getOwn(netPerm, 'httpsHosts');
  const netLocalLoopback = getOwn(netPerm, 'localLoopback');
  const netUserApprovedHttps = getOwn(netPerm, 'userApprovedHttps') === true;
  const domAnchors = getOwn(domPerm, 'anchors');
  const uiSlots = getOwn(pluginMeta, 'uiSlots');

  const hasNetHttps = !!(
    (_ArrayIsArray(netHttpsHosts) && netHttpsHosts.length > 0) ||
      (netUserApprovedHttps && (surface === 'remote-web' || effectiveTrustLevel === 'trusted'))
  );
  const supportsRemoteHostBridge = !!(
    surface === 'remote-web' && hostBridge && typeof hostBridge.getRemoteBridgeStatus === 'function'
  );
  const isRemoteHostBridgeConnected = () => {
    if (!supportsRemoteHostBridge) return false;
    try {
      const st = hostBridge.getRemoteBridgeStatus();
      return !!(st && st.connected === true);
    } catch (_err) {
      return false;
    }
  };
  const hasDeclaredTrustedLoopback = !!(
    effectiveTrustLevel === 'trusted' &&
      _ArrayIsArray(netLocalLoopback) &&
      netLocalLoopback.length > 0
  );
  const hasDesktopLoopback = !!(surface === 'desktop' && hasDeclaredTrustedLoopback);
  const hasRemoteLoopbackViaBridge = !!(supportsRemoteHostBridge && hasDeclaredTrustedLoopback);
  const hasNetCapability = !!(
    (hasNetHttps || hasDesktopLoopback || hasRemoteLoopbackViaBridge) &&
      hostBridge &&
      typeof hostBridge.netFetch === 'function'
  );
  const hasSecretsCapability = !!(
    effectiveTrustLevel === 'trusted' &&
      secretsPerm &&
      hostBridge &&
      typeof hostBridge.secretsSet === 'function' &&
      typeof hostBridge.secretsHas === 'function' &&
      typeof hostBridge.secretsDelete === 'function' &&
      typeof hostBridge.secretsList === 'function'
  );
  const secretsAllowRead = !!(
    hasSecretsCapability &&
      getOwn(secretsPerm, 'allowRead') === true &&
      typeof hostBridge.secretsGet === 'function'
  );
  const getSecretsPersistenceMode = () => {
    if (!hasSecretsCapability) return 'none';
    if (surface === 'remote-web') {
      return isRemoteHostBridgeConnected() ? 'remote-bridge' : 'session-memory';
    }
    return 'os-encrypted';
  };
  const hasDocumentTransform = !!(
    effectiveTrustLevel === 'trusted' &&
      (getOwn(pluginMeta, 'hasDocumentTransformSlot') || getOwn(domPerm, 'documentTransform') === true)
  );
  const hasDomCapability = !!(
    hasDocumentTransform ||
      (_ArrayIsArray(domAnchors) && domAnchors.length > 0) ||
      (_ArrayIsArray(uiSlots) && uiSlots.length > 0)
  );

  // Lifecycle AbortController
  const abortController = typeof AbortController === 'function' ? new AbortController() : null;
  if (abortController) {
    addDisposer(() => {
      try {
        abortController.abort();
      } catch (_e) {}
    });
  }

  const browserIo = createBrowserIo(doc, win, { hostBridge, assertActive });
  const activeTimeouts = new _Set();
  const activeIntervals = new _Set();
  addDisposer(() => {
    _SetForEach(activeTimeouts, (tid) => {
      try {
        clearTimeout(tid);
      } catch (_e) {}
    });
    _SetClear(activeTimeouts);
    _SetForEach(activeIntervals, (iid) => {
      try {
        clearInterval(iid);
      } catch (_e) {}
    });
    _SetClear(activeIntervals);
  });

  // Helper to mount a Tier-2 or Tier-3 overlay using Top Layer + PlacementEngine + non-removable attribution
  const activeOverlays = new _Set();
  addDisposer(() => {
    const closers = [];
    _SetForEach(activeOverlays, (fn) => {
      pushSafe(closers, fn);
    });
    for (let i = 0; i < closers.length; i += 1) {
      try {
        closers[i]();
      } catch (_e) {}
    }
    _SetClear(activeOverlays);
  });

  function openPositionedOverlay(kind, opts = {}) {
    assertActive();
    const isModal = kind === 'modal';
    const prevFocus = doc && doc.activeElement ? doc.activeElement : null;
    const el = doc.createElement(isModal ? 'dialog' : 'div');
    if (isModal) {
      ensureModalBackdropStyle(doc);
      el.setAttribute('data-addon-host-modal-dialog', '1');
      el.setAttribute('aria-modal', 'true');
    } else {
      el.setAttribute('popover', 'manual');
      el.setAttribute('data-addon-host-popover', '1');
    }
    el.setAttribute('data-addon-host-v3-overlay', kind);
    el.setAttribute('data-ag-surface-mode', kind);
    el.setAttribute('data-addon-host-owner', pluginId);
    el.setAttribute('role', 'dialog');
    el.setAttribute('translate', 'no');
    el.setAttribute('data-addon-host-no-translate', 'true');
    el.setAttribute('data-addon-host-ignore', 'true');
    for (let i = 0; i < extraNoTranslateAttributes.length; i += 1) {
      el.setAttribute(extraNoTranslateAttributes[i], 'true');
    }
    if (el.style) {
      el.style.padding = '0';
      el.style.border = 'none';
      el.style.borderRadius = 'var(--ag-radius, 12px)';
      el.style.background = 'transparent';
      el.style.overflow = 'hidden';
      el.style.boxSizing = 'border-box';
      el.style.zIndex = String(2147483200 + activeOverlays.size + 1);
    }

    const shadowHost = isModal ? doc.createElement('div') : el;
    if (isModal) {
      if (shadowHost.style) {
        shadowHost.style.width = '100%';
        shadowHost.style.maxHeight = 'inherit';
        shadowHost.style.display = 'flex';
        shadowHost.style.flexDirection = 'column';
        shadowHost.style.overflow = 'hidden';
        shadowHost.style.boxSizing = 'border-box';
      }
      el.appendChild(shadowHost);
    }
    const sr = typeof shadowHost.attachShadow === 'function' ? shadowHost.attachShadow({ mode: 'open' }) : shadowHost;

    let closed = false;
    let tracker = null;
    let outsideCleanup = null;
    let escCleanup = null;
    let chromeCleanup = null;
    let titleLocaleCleanup = null;
    const escapeHandlers = [];
    v3OverlaySeq += 1;
    const claimId = `v3:${pluginId}:${kind}:${v3OverlaySeq}`;
    const notifyPortalClaim = (active) => {
      if (hostBridge && typeof hostBridge.setPortalClaim === 'function') {
        try {
          hostBridge.setPortalClaim(claimId, active);
        } catch (_e) {}
      }
    };

    const close = () => {
      if (closed) return false;
      closed = true;
      _SetDelete(activeOverlays, close);
      removeFromEscapeStack(close);
      notifyPortalClaim(false);
      if (titleLocaleCleanup) {
        try {
          titleLocaleCleanup();
        } catch (_e) {}
        titleLocaleCleanup = null;
      }
      if (chromeCleanup) {
        try {
          chromeCleanup();
        } catch (_e) {}
        chromeCleanup = null;
      }
      if (tracker) {
        tracker.dispose();
        tracker = null;
      }
      if (outsideCleanup) {
        outsideCleanup();
        outsideCleanup = null;
      }
      if (escCleanup) {
        escCleanup();
        escCleanup = null;
      }
      try {
        if (isModal && typeof el.close === 'function' && el.open) el.close();
        else if (!isModal && typeof el.hidePopover === 'function') el.hidePopover();
      } catch (_e) {}
      if (el.parentNode && typeof el.parentNode.removeChild === 'function') {
        el.parentNode.removeChild(el);
      }
      if (prevFocus && typeof prevFocus.focus === 'function') {
        try {
          prevFocus.focus();
        } catch (_e) {}
      }
      if (typeof opts.onClose === 'function') {
        try {
          opts.onClose();
        } catch (_e) {}
      }
      return true;
    };

    const tokenCss = themeAndI18n ? themeAndI18n.buildTokenCss(themeAndI18n.getSnapshot().mode) : '';
    const resolvedTitle =
      typeof opts.getTitle === 'function' ? String(opts.getTitle() || opts.title || '') : opts.title || '';
    const { body, badge, setTitle, disposeChrome } = buildOverlayChrome(doc, sr, {
      title: resolvedTitle,
      displayName,
      tokenCss,
      closable: opts.closable !== false,
      onClose: close,
      showLocaleSwitch: opts.showLocaleSwitch === true,
      themeAndI18n,
    });
    chromeCleanup = disposeChrome;
    if (typeof opts.getTitle === 'function' && themeAndI18n && typeof themeAndI18n.onLocaleDidChange === 'function') {
      try {
        titleLocaleCleanup = themeAndI18n.onLocaleDidChange(() => {
          if (closed) return;
          try {
            setTitle(String(opts.getTitle() || opts.title || ''));
          } catch (_e) {}
        });
      } catch (_e) {
        titleLocaleCleanup = null;
      }
    }

    let schemaController = null;
    if (opts.tree && typeof opts.tree === 'object') {
      schemaController = createSchemaUiController(doc, body, {
        tree: opts.tree,
        state: opts.state || {},
        onChange: opts.onChange || null,
        onAction: opts.onAction || null,
      });
    }

    const parent = doc.body || doc.documentElement;
    if (parent && typeof parent.appendChild === 'function') {
      parent.appendChild(el);
    }

    if (isModal && typeof el.showModal === 'function') {
      try {
        el.showModal();
      } catch (_e) {}
    } else if (!isModal && typeof el.showPopover === 'function') {
      try {
        el.showPopover();
      } catch (_e) {}
    }

    const defaultZone = kind === 'panel' ? 'drawer' : kind === 'modal' ? 'surface-center' : 'anchor';
    const placementSpec = {
      zone: defaultZone,
      ...(opts.placement && typeof opts.placement === 'object' ? opts.placement : {}),
    };
    tracker = placementEngine.trackElementPlacement(el, placementSpec);

    if (isModal && typeof el.addEventListener === 'function') {
      el.addEventListener('cancel', (ev) => {
        if (ev && typeof ev.preventDefault === 'function') ev.preventDefault();
        close();
      });
    }

    if (!isModal && opts.closeOnOutsideClick !== false && doc && typeof doc.addEventListener === 'function') {
      const onPointerDown = (ev) => {
        if (closed) return;
        const path = typeof ev.composedPath === 'function' ? ev.composedPath() : [ev.target];
        if (arrayIncludesSafe(path, el)) return;
        const anchor = placementSpec.anchorEl;
        if (anchor && (arrayIncludesSafe(path, anchor) || (typeof anchor.contains === 'function' && anchor.contains(ev.target)))) {
          return;
        }
        close();
      };
      doc.addEventListener('pointerdown', onPointerDown, true);
      outsideCleanup = () => doc.removeEventListener('pointerdown', onPointerDown, true);
    }

    if (win && typeof win.addEventListener === 'function') {
      const onKeyDown = (ev) => {
        if (closed || !ev || ev.key !== 'Escape') return;
        if (v3EscapeStack.length > 0 && v3EscapeStack[v3EscapeStack.length - 1] !== close) return;
        if (ev.isComposing || ev.keyCode === 229 || ev.defaultPrevented) return;
        if (ev.isTrusted === false) return;
        if (escapeHandlers.length > 0) {
          const topHandler = escapeHandlers[escapeHandlers.length - 1];
          escapeHandlers.length -= 1;
          if (typeof ev.preventDefault === 'function') ev.preventDefault();
          if (typeof ev.stopImmediatePropagation === 'function') ev.stopImmediatePropagation();
          try {
            if (topHandler() !== false) return;
          } catch (_e) {
            return;
          }
        }
        if (typeof ev.preventDefault === 'function') ev.preventDefault();
        if (typeof ev.stopImmediatePropagation === 'function') ev.stopImmediatePropagation();
        close();
      };
      win.addEventListener('keydown', onKeyDown, true);
      escCleanup = () => win.removeEventListener('keydown', onKeyDown, true);
    }

    pushSafe(v3EscapeStack, close);
    notifyPortalClaim(true);
    _SetAdd(activeOverlays, close);

    return _ObjectFreeze({
      kind,
      surfaceMode: kind,
      element: el,
      bodyEl: opts.tree ? null : body, // Tier-2 schema overlays keep DOM host-owned; Tier-3 canvas overlays expose bodyEl
      attributionBadge: badge,
      pushEscapeHandler(fn) {
        if (closed || typeof fn !== 'function') return () => {};
        pushSafe(escapeHandlers, fn);
        return () => {
          for (let i = escapeHandlers.length - 1; i >= 0; i -= 1) {
            if (escapeHandlers[i] === fn) {
              for (let j = i; j < escapeHandlers.length - 1; j += 1) {
                defineSafeDataProp(escapeHandlers, j, escapeHandlers[j + 1]);
              }
              escapeHandlers.length -= 1;
              break;
            }
          }
        };
      },
      getPlacement: () => (tracker ? tracker.reposition() : null),
      reposition: () => (tracker ? tracker.reposition() : null),
      update(nextTree, nextState) {
        if (!schemaController) {
          throw new Error('ERR_OVERLAY_NOT_SCHEMA_DRIVEN');
        }
        schemaController.update(nextTree, nextState);
        if (tracker) tracker.reposition();
      },
      setTitle(nextTitle) {
        if (!closed && typeof setTitle === 'function') setTitle(nextTitle);
      },
      getState: () => (schemaController ? schemaController.getState() : null),
      getElementById: (nodeId) => (schemaController ? schemaController.getElementById(nodeId) : null),
      close,
    });
  }

  function createStyleElementSafe(cssText) {
    assertActive();
    const check = validateSafeCssText(cssText, { scope: 'owner' });
    if (!check.ok) {
      throw new Error(check.reason || 'ERR_UNSAFE_CSS_CONSTRUCT');
    }
    const styleEl = doc.createElement('style');
    styleEl.setAttribute('data-addon-host-owner', pluginId);
    styleEl.textContent = String(cssText);
    return styleEl;
  }

  const canvasTokenStyles = new _WeakMap();

  function mountCanvas(slotId, opts = {}) {
    assertActive();
    const canvasOpts = { ...opts, shadow: true };
    const slotHandle = slotManager.mountSlot(pluginMeta, slotId, canvasOpts);
    const targetRoot =
      (slotHandle && slotHandle.shadowRoot) ||
      (slotHandle && typeof slotHandle.getRootNode === 'function' ? slotHandle.getRootNode() : null);
    if (targetRoot && targetRoot !== doc && themeAndI18n) {
      const modeNow = themeAndI18n.getSnapshot().mode;
      const existingTokenStyle = _WeakMapGet(canvasTokenStyles, targetRoot);
      const isAttached = Boolean(
        existingTokenStyle &&
          (existingTokenStyle.parentNode === targetRoot ||
            (existingTokenStyle.parentNode === undefined &&
              (typeof targetRoot.contains !== 'function' || targetRoot.contains(existingTokenStyle))))
      );
      if (isAttached) {
        existingTokenStyle.textContent = themeAndI18n.buildTokenCss(modeNow);
      } else {
        const tokenStyle = doc.createElement('style');
        tokenStyle.setAttribute('data-addon-host-tokens', '1');
        tokenStyle.textContent = themeAndI18n.buildTokenCss(modeNow);
        if (typeof targetRoot.insertBefore === 'function' && targetRoot.firstChild) {
          targetRoot.insertBefore(tokenStyle, targetRoot.firstChild);
        } else if (typeof targetRoot.appendChild === 'function') {
          targetRoot.appendChild(tokenStyle);
        }
        _WeakMapSet(canvasTokenStyles, targetRoot, tokenStyle);
        if (typeof themeAndI18n.createThemeHandle === 'function') {
          try {
            const th = themeAndI18n.createThemeHandle(addDisposer);
            if (th && typeof th.onDidChange === 'function') {
              th.onDidChange((snap) => {
                try {
                  tokenStyle.textContent = themeAndI18n.buildTokenCss(snap && snap.mode);
                } catch (_e) {}
              });
            }
          } catch (_e) {}
        }
      }
    }
    return slotHandle;
  }

  const meta = _ObjectFreeze({
    pluginId,
    displayName,
    version: getOwn(pluginMeta, 'version') || '0.0.0',
    trustLevel: effectiveTrustLevel,
    sourceSchemaVersion: getOwn(pluginMeta, 'sourceSchemaVersion') || 3,
  });

  const getRemoteBridgeStateFn = () => {
    if (!supportsRemoteHostBridge) {
      return _ObjectFreeze({ available: false, connected: false, baseUrl: null });
    }
    try {
      const st = hostBridge.getRemoteBridgeStatus();
      return _ObjectFreeze({
        available: true,
        connected: !!(st && st.connected === true),
        baseUrl: st && typeof st.baseUrl === 'string' ? st.baseUrl : null,
      });
    } catch (_err) {
      return _ObjectFreeze({ available: true, connected: false, baseUrl: null });
    }
  };

  // ISP + SOLID #0: Expose ONLY abstract capabilities and surface — NEVER raw hostProfileId
  const env = _ObjectFreeze({
    surface: surface === 'remote-web' ? 'remote-web' : 'desktop',
    hostVersion: typeof hostVersion === 'string' && hostVersion ? hostVersion : '3.5.0',
    get layoutMode() {
      return detectLayoutMode(win);
    },
    capabilities: _ObjectFreeze({
      get hasLocalLoopback() {
        return hasDesktopLoopback || (hasRemoteLoopbackViaBridge && isRemoteHostBridgeConnected());
      },
      get hasRemoteHostBridge() {
        return isRemoteHostBridgeConnected();
      },
      hasNetHttps,
      hasSecrets: hasSecretsCapability,
      get secretsPersistence() {
        return getSecretsPersistenceMode();
      },
      hasConfigBridge: !!hasConfigBridge,
      hasConfigBackups: !!(
        hasConfigBridge &&
        hostBridge &&
        typeof hostBridge.listConfigBackups === 'function' &&
        typeof hostBridge.restoreConfigBackup === 'function'
      ),
      hasSettingsBridge: !!hasSettingsBridge,
      hasDocumentTransform,
      hasStructuredDiagnostics: true,
    }),
    getRemoteBridgeState() {
      assertActive();
      return getRemoteBridgeStateFn();
    },
    onRemoteBridgeChange(cb) {
      assertActive();
      if (typeof cb !== 'function') throw new Error('ERR_INVALID_REMOTE_BRIDGE_LISTENER');
      const unsub = eventBus.on(pluginId, 'host:remote-bridge-changed', (payload) => {
        cb(
          _ObjectFreeze({
            available: supportsRemoteHostBridge,
            connected: !!(payload && payload.connected === true),
            baseUrl: payload && typeof payload.baseUrl === 'string' ? payload.baseUrl : null,
          })
        );
      });
      addDisposer(unsub);
      return unsub;
    },
    openExternal(url) {
      return browserIo.openExternal(url);
    },
  });

  const ui = _ObjectFreeze({
    // Tier 1: Zero-DOM Semantic Host Surfaces
    showToast(opts) {
      assertActive();
      return toastManager.showToast(pluginMeta, opts);
    },
    confirm(opts) {
      assertActive();
      return toastManager.confirm(pluginMeta, opts);
    },
    prompt(opts) {
      assertActive();
      return toastManager.prompt(pluginMeta, opts);
    },
    registerCommand(commandId, spec) {
      assertActive();
      return registerCommand(commandId, spec);
    },
    listCommands() {
      assertActive();
      return listCommands();
    },
    invokeCommand() {
      assertActive();
      return _ReflectApply(invokeCommand, undefined, arguments);
    },
    registerStatusItem(spec) {
      assertActive();
      const handle = statusItemRegistry.registerStatusItem(pluginId, spec);
      addDisposer(() => handle.dispose());
      return handle;
    },
    registerSectionAction(spec) {
      assertActive();
      if (!allowSectionActions) {
        throw new Error('ERR_UI_SECTION_ACTIONS_FORBIDDEN');
      }
      if (!sectionActionRegistry || typeof sectionActionRegistry.registerSectionAction !== 'function') {
        throw new Error('ERR_SECTION_ACTIONS_UNAVAILABLE');
      }
      const handle = sectionActionRegistry.registerSectionAction(pluginId, spec);
      addDisposer(() => handle.dispose());
      return handle;
    },
    hasSectionTarget(targetId) {
      assertActive();
      return !!(
        sectionActionRegistry &&
        typeof sectionActionRegistry.hasTarget === 'function' &&
        sectionActionRegistry.hasTarget(targetId)
      );
    },
    openHostBridgeDialog() {
      assertActive();
      if (typeof openHostBridgeDialog === 'function') {
        return openHostBridgeDialog();
      }
      return _ObjectFreeze({
        ok: false,
        reason: 'ERR_HOST_BRIDGE_DIALOG_UNAVAILABLE',
        diagnostic: deepFreezeDiagnostic(normalizeHostDiagnostic({ code: 'ERR_HOST_BRIDGE_DIALOG_UNAVAILABLE' })),
      });
    },
    registerSettingsPage(spec) {
      assertActive();
      const handle = settingsPageCoordinator.registerSettingsPage(pluginMeta, spec);
      addDisposer(() => handle.dispose());
      return handle;
    },

    // Tier 2: Host-Positioned Overlays + Typed Declarative Schema
    openPopup(opts) {
      return openPositionedOverlay('popup', opts);
    },
    openModal(opts) {
      return openPositionedOverlay('modal', opts);
    },
    openPanel(opts) {
      return openPositionedOverlay('panel', opts);
    },

    // Tier 3: Controlled Escape Hatch
    mountCanvas,
    createStyleElementSafe,
    injectStyle(styleId, cssText, opts) {
      assertActive();
      return styleManager.injectStyle(pluginMeta, styleId, cssText, opts);
    },
    removeStyle(styleId) {
      assertActive();
      return styleManager.removeStyle(pluginId, styleId);
    },
    getSurfaceBounds(surfaceIdOrOpts) {
      assertActive();
      return surfaceGeometry.getSurfaceBounds(surfaceIdOrOpts);
    },
    getActiveSurface() {
      assertActive();
      return surfaceGeometry.getActiveSurface();
    },
    listSurfaces() {
      assertActive();
      return surfaceGeometry.listSurfaces();
    },
  });

  const rawStoragePerm = getOwn(perms, 'storage');
  const storagePerm = rawStoragePerm && typeof rawStoragePerm === 'object' ? rawStoragePerm : null;
  const isolationMeta = getOwn(pluginMeta, 'isolation');
  const storage = storageV3.createPluginStorage(pluginId, {
    namespace:
      getOwn(storagePerm, 'namespace') ||
      getOwn(isolationMeta, 'storageNamespace') ||
      pluginId,
    maxBytes: getOwn(storagePerm, 'maxBytes') || 65536,
    assertActive,
    registerDisposer: addDisposer,
  });

  const events = _ObjectFreeze({
    on(topic, handler) {
      assertActive();
      const unsub = eventBus.on(pluginId, topic, handler);
      addDisposer(unsub);
      return unsub;
    },
    once(topic, handler) {
      assertActive();
      const unsub = eventBus.once(pluginId, topic, handler);
      addDisposer(unsub);
      return unsub;
    },
    emit(topic, payload) {
      assertActive();
      return eventBus.emit(pluginId, topic, payload);
    },
  });

  const services = _ObjectFreeze({
    provide(serviceName, impl, opts) {
      assertActive();
      const handle = serviceBus.provide(pluginMeta, serviceName, impl, opts);
      addDisposer(() => handle.dispose());
      return handle;
    },
    has(serviceName) {
      assertActive();
      return serviceBus.has(pluginId, serviceName);
    },
    list() {
      assertActive();
      return serviceBus.list(pluginId);
    },
    // R3-BLK-01: Avoid `...args` spread (which invokes Array.prototype[Symbol.iterator]) and element assignment setters.
    call() {
      assertActive();
      const callArgs = [];
      defineSafeDataProp(callArgs, 0, pluginId);
      for (let i = 0; i < arguments.length; i += 1) {
        defineSafeDataProp(callArgs, i + 1, arguments[i]);
      }
      return _ReflectApply(serviceBus.call, undefined, callArgs);
    },
    onDidChange(serviceName, cb) {
      assertActive();
      if (!serviceBus || typeof serviceBus.onDidChange !== 'function') {
        return () => {};
      }
      const unsub = serviceBus.onDidChange(pluginId, serviceName, cb);
      addDisposer(unsub);
      return unsub;
    },
    whenReady(serviceName, opts) {
      assertActive();
      if (!serviceBus || typeof serviceBus.whenReady !== 'function') {
        return makeResolvedPromise(serviceBus ? serviceBus.has(pluginId, serviceName) : false);
      }
      return serviceBus.whenReady(pluginId, serviceName, opts);
    },
  });

  const lifecycle = _ObjectFreeze({
    signal: abortController ? abortController.signal : null,
    get isVisible() {
      return !!(doc ? !doc.hidden : true);
    },
    onVisibilityChange(cb) {
      assertActive();
      if (typeof cb !== 'function') throw new Error('ERR_INVALID_VISIBILITY_LISTENER');
      let lastVisible = doc ? !doc.hidden : true;
      const emit = (reason) => {
        const nextVisible = doc ? !doc.hidden : true;
        if (nextVisible === lastVisible && reason === 'visibilitychange') return;
        lastVisible = nextVisible;
        cb(_ObjectFreeze({ visible: nextVisible, reason }));
      };
      const cleanups = [];
      if (doc && typeof doc.addEventListener === 'function') {
        pushSafe(cleanups, addManagedListener(doc, 'visibilitychange', () => emit('visibilitychange')));
      }
      if (win && typeof win.addEventListener === 'function') {
        pushSafe(cleanups, addManagedListener(win, 'focus', () => emit('focus')));
        pushSafe(cleanups, addManagedListener(win, 'blur', () => emit('blur')));
      }
      return () => {
        for (let i = 0; i < cleanups.length; i += 1) {
          try {
            cleanups[i]();
          } catch (_e) {}
        }
      };
    },
    whenDomReady() {
      assertActive();
      if (!doc || doc.readyState !== 'loading') {
        return makeResolvedPromise(true);
      }
      return hardenReturnedPromise(
        new _Promise((resolve) => {
          let settled = false;
          let removeReady = null;
          let onAbort = null;
          const finish = (ready) => {
            if (settled) return;
            settled = true;
            if (removeReady) {
              try {
                removeReady();
              } catch (_e) {}
              removeReady = null;
            }
            if (abortController && abortController.signal && onAbort && typeof abortController.signal.removeEventListener === 'function') {
              try {
                abortController.signal.removeEventListener('abort', onAbort);
              } catch (_e) {}
            }
            resolve(!!ready);
          };
          onAbort = () => finish(false);
          if (abortController && abortController.signal && typeof abortController.signal.addEventListener === 'function') {
            abortController.signal.addEventListener('abort', onAbort, { once: true });
          }
          if (typeof doc.addEventListener === 'function') {
            removeReady = addManagedListener(doc, 'DOMContentLoaded', () => finish(true), { once: true });
          } else {
            finish(true);
          }
        })
      );
    },
    setTimeout(fn, delayMs) {
      assertActive();
      if (typeof fn !== 'function') throw new Error('ERR_INVALID_TIMER_CALLBACK');
      const id = setTimeout(() => {
        _SetDelete(activeTimeouts, id);
        runSafe(fn);
      }, delayMs);
      _SetAdd(activeTimeouts, id);
      return id;
    },
    clearTimeout(id) {
      _SetDelete(activeTimeouts, id);
      clearTimeout(id);
    },
    setInterval(fn, intervalMs) {
      assertActive();
      if (typeof fn !== 'function') throw new Error('ERR_INVALID_TIMER_CALLBACK');
      const id = setInterval(() => {
        runSafe(fn);
      }, intervalMs);
      _SetAdd(activeIntervals, id);
      return id;
    },
    clearInterval(id) {
      _SetDelete(activeIntervals, id);
      clearInterval(id);
    },
    createDisposableStore() {
      assertActive();
      const entries = [];
      let storeDisposed = false;
      const disposeStore = () => {
        if (storeDisposed) return;
        storeDisposed = true;
        for (let i = entries.length - 1; i >= 0; i -= 1) {
          const d = entries[i];
          try {
            if (typeof d === 'function') d();
            else if (d && typeof d.dispose === 'function') d.dispose();
            else if (d && typeof d.unregister === 'function') d.unregister();
          } catch (_e) {}
        }
        entries.length = 0;
      };
      addDisposer(disposeStore);
      return _ObjectFreeze({
        get isDisposed() {
          return storeDisposed;
        },
        add(disposable) {
          if (storeDisposed) {
            try {
              if (typeof disposable === 'function') disposable();
              else if (disposable && typeof disposable.dispose === 'function') disposable.dispose();
              else if (disposable && typeof disposable.unregister === 'function') disposable.unregister();
            } catch (_e) {}
            return disposable;
          }
          if (disposable && (typeof disposable === 'function' || typeof disposable.dispose === 'function' || typeof disposable.unregister === 'function')) {
            pushSafe(entries, disposable);
          }
          return disposable;
        },
        dispose: disposeStore,
      });
    },
    onDispose(fn) {
      assertActive();
      addDisposer(fn);
    },
    addManagedListener,
    runSafe,
    dispose: disposeSelf,
  });

  const clipboard = _ObjectFreeze({
    writeText(text) {
      return browserIo.writeClipboardText(text);
    },
  });

  const files = _ObjectFreeze({
    exportText(opts) {
      return browserIo.exportText(opts);
    },
    importText(opts) {
      return browserIo.importText(opts);
    },
  });

  const security = _ObjectFreeze({
    redactText(text) {
      assertActive();
      return redactSensitiveText(text);
    },
    sanitizeError(err, opts) {
      assertActive();
      return sanitizeError(err, opts);
    },
  });

  const isDesktopSurface = surface === 'desktop';
  const pluginVersion = typeof getOwn(pluginMeta, 'version') === 'string' ? getOwn(pluginMeta, 'version') : null;
  const effectiveHostVersion = typeof hostVersion === 'string' && hostVersion ? hostVersion : '4.1.0';
  const updates = _ObjectFreeze({
    getStatus() {
      assertActive();
      if (isDesktopSurface && hostBridge && typeof hostBridge.getPluginUpdateStatus === 'function') {
        return safeResolveAndThen(hostBridge.getPluginUpdateStatus(pluginId), (res) => {
          if (res && typeof res === 'object') {
            return freezeUpdateResult(res, 'ERR_UPDATE_STATUS_FAILED');
          }
          return freezeUpdateResult(
            {
              ok: false,
              supported: true,
              pluginId,
              currentVersion: pluginVersion,
              latestVersion: pluginVersion,
              updateAvailable: false,
              reason: 'ERR_UPDATE_STATUS_FAILED',
            },
            'ERR_UPDATE_STATUS_FAILED'
          );
        });
      }
      return makeResolvedPromise(
        _ObjectFreeze(
          shadowThenableOnResolvedValue({
            ok: true,
            supported: false,
            pluginId,
            currentVersion: pluginVersion,
            latestVersion: pluginVersion,
            updateAvailable: false,
            reason: 'ERR_UPDATE_DESKTOP_ONLY',
            host: _ObjectFreeze({
              currentVersion: effectiveHostVersion,
              latestVersion: effectiveHostVersion,
              updateAvailable: false,
              restartRequired: false,
              stagedVersion: null,
            }),
          })
        )
      );
    },
    check() {
      assertActive();
      if (isDesktopSurface && hostBridge && typeof hostBridge.checkPluginUpdate === 'function') {
        return safeResolveAndThen(hostBridge.checkPluginUpdate(pluginId), (res) => {
          if (res && typeof res === 'object') {
            return freezeUpdateResult(res, 'ERR_UPDATE_CHECK_FAILED');
          }
          return freezeUpdateResult(
            {
              ok: false,
              supported: true,
              pluginId,
              updateAvailable: false,
              reason: 'ERR_UPDATE_CHECK_FAILED',
            },
            'ERR_UPDATE_CHECK_FAILED'
          );
        });
      }
      return makeResolvedPromise(
        freezeUpdateResult(
          {
            ok: false,
            supported: false,
            pluginId,
            updateAvailable: false,
            reason: 'ERR_UPDATE_DESKTOP_ONLY',
          },
          'ERR_UPDATE_DESKTOP_ONLY'
        )
      );
    },
    requestUpdate() {
      assertActive();
      if (isDesktopSurface && !hasActiveUserGesture(win)) {
        return makeResolvedPromise(
          freezeUpdateResult(
            {
              ok: false,
              supported: true,
              applied: false,
              pluginId,
              reason: 'ERR_UPDATE_USER_GESTURE_REQUIRED',
            },
            'ERR_UPDATE_USER_GESTURE_REQUIRED'
          )
        );
      }
      if (isDesktopSurface && hostBridge && typeof hostBridge.requestPluginUpdate === 'function') {
        return safeResolveAndThen(hostBridge.requestPluginUpdate(pluginId), (res) => {
          if (res && typeof res === 'object') {
            return freezeUpdateResult(res, 'ERR_PLUGIN_UPDATE_FAILED');
          }
          return freezeUpdateResult(
            {
              ok: false,
              supported: true,
              applied: false,
              pluginId,
              reason: 'ERR_PLUGIN_UPDATE_FAILED',
            },
            'ERR_PLUGIN_UPDATE_FAILED'
          );
        });
      }
      return makeResolvedPromise(
        freezeUpdateResult(
          {
            ok: false,
            supported: false,
            applied: false,
            pluginId,
            reason: 'ERR_UPDATE_DESKTOP_ONLY',
          },
          'ERR_UPDATE_DESKTOP_ONLY'
        )
      );
    },
    onStatusChange(callback) {
      assertActive();
      if (typeof callback !== 'function') {
        throw new Error('ERR_INVALID_UPDATE_LISTENER');
      }
      if (typeof onUpdateStatusChange === 'function') {
        return onUpdateStatusChange(callback);
      }
      return () => {};
    },
  });

  const ctx = {};
  defineSafeReadOnlyProp(ctx, 'apiVersion', 3);
  defineSafeReadOnlyProp(ctx, 'meta', meta);
  defineSafeReadOnlyProp(ctx, 'env', env);
  defineSafeReadOnlyProp(ctx, 'theme', themeAndI18n.createThemeHandle(addDisposer));
  defineSafeReadOnlyProp(ctx, 'i18n', themeAndI18n.createI18nHandle(addDisposer));
  defineSafeReadOnlyProp(ctx, 'ui', ui);
  defineSafeReadOnlyProp(ctx, 'storage', storage);
  defineSafeReadOnlyProp(ctx, 'events', events);
  defineSafeReadOnlyProp(ctx, 'services', services);
  defineSafeReadOnlyProp(ctx, 'lifecycle', lifecycle);
  defineSafeReadOnlyProp(ctx, 'clipboard', clipboard);
  defineSafeReadOnlyProp(ctx, 'files', files);
  defineSafeReadOnlyProp(ctx, 'security', security);
  defineSafeReadOnlyProp(ctx, 'updates', updates);

  // Capability-gated namespaces: strictly omitted when not declared/permitted/supported.
  // BLK-02: defineSafeReadOnlyProp uses a null-prototype descriptor so neither
  // Object.prototype.<prop> setters nor Object.prototype.get/set can hijack or crash World 998.
  if (hasNetCapability) {
    const baseNetHttps = _ArrayIsArray(netHttpsHosts) ? netHttpsHosts : [];
    const baseNetLoopback = _ArrayIsArray(netLocalLoopback) ? netLocalLoopback : [];
    defineSafeReadOnlyProp(
      ctx,
      'net',
      _ObjectFreeze({
        canFetch(url) {
          assertActive();
          const allowLoopbackNow = !!(hasDesktopLoopback || (hasRemoteLoopbackViaBridge && isRemoteHostBridgeConnected()));
          const check = evaluateNetRequest(
            url,
            { method: 'GET' },
            {
              httpsHosts: baseNetHttps,
              localLoopback: baseNetLoopback,
              allowLoopback: allowLoopbackNow,
              forbiddenHosts: [],
            }
          );
          return _ObjectFreeze({
            allowed: !!check.ok,
            channel: check.channel || null,
            reason: check.ok ? null : check.reason || null,
            requiresUserApproval: !!(!check.ok && netUserApprovedHttps),
          });
        },
        fetch(url, init = {}) {
          assertActive();
          const rawInit = init && typeof init === 'object' ? init : {};
          const rawSignal = getOwn(rawInit, 'signal');
          const reqSignal = rawSignal && typeof rawSignal === 'object' ? rawSignal : null;
          if (reqSignal && reqSignal.aborted) {
            return makeResolvedPromise(decorateNetResponse({ ok: false, reason: 'ERR_NET_ABORTED', aborted: true }));
          }
          const rawSecretHeaders = getOwn(rawInit, 'secretHeaders');
          if (!hasSecretsCapability && rawSecretHeaders !== undefined && rawSecretHeaders !== null) {
            return makeResolvedPromise(decorateNetResponse({ ok: false, reason: 'ERR_SECRETS_NOT_DECLARED' }));
          }
          v3NetReqSeq += 1;
          const requestId = `${pluginId}:${v3NetReqSeq}:${_DateNow()}`;
          const cleanInit = {};
          const keys = _ObjectKeys(rawInit);
          for (let i = 0; i < keys.length; i += 1) {
            const k = keys[i];
            if (!hasSecretsCapability && k === 'secretHeaders') continue;
            defineSafeDataProp(cleanInit, k, getOwn(rawInit, k));
          }
          defineSafeDataProp(cleanInit, 'requestId', requestId);
          if (!reqSignal) {
            return safeResolveAndThen(hostBridge.netFetch(pluginId, url, cleanInit), decorateNetResponse);
          }
          return hardenReturnedPromise(
            new _Promise((resolve, reject) => {
              let settled = false;
              const cleanup = () => {
                if (typeof reqSignal.removeEventListener === 'function') {
                  try {
                    reqSignal.removeEventListener('abort', onAbort);
                  } catch (_e) {}
                }
              };
              const finish = (val) => {
                if (settled) return;
                settled = true;
                cleanup();
                resolve(decorateNetResponse(val));
              };
              const onAbort = () => {
                if (hostBridge && typeof hostBridge.abortNetFetch === 'function') {
                  try {
                    observeAsyncValue(hostBridge.abortNetFetch(requestId), undefined, () => undefined);
                  } catch (_e) {}
                }
                finish({ ok: false, reason: 'ERR_NET_ABORTED', aborted: true });
              };
              if (typeof reqSignal.addEventListener === 'function') {
                reqSignal.addEventListener('abort', onAbort, { once: true });
              }
              observeAsyncValue(
                hostBridge.netFetch(pluginId, url, cleanInit),
                (val) => finish(val),
                (err) => {
                  if (settled) return;
                  settled = true;
                  cleanup();
                  reject(err);
                }
              );
            })
          );
        },
        resolvePort(target) {
          assertActive();
          const cleanTarget = typeof target === 'string' ? _StringTrim(target) : '';
          if (!hasDesktopLoopback && !hasRemoteLoopbackViaBridge) {
            return makeResolvedPromise(freezePortResult({ ok: false, target: cleanTarget, reason: 'ERR_PORT_ALLOC_NOT_DECLARED' }));
          }
          if (!cleanTarget) {
            return makeResolvedPromise(freezePortResult({ ok: false, target: '', reason: 'ERR_PORT_TARGET_INVALID' }));
          }
          if (!hostBridge || typeof hostBridge.resolveNetPort !== 'function') {
            return makeResolvedPromise(freezePortResult({ ok: false, target: cleanTarget, reason: 'ERR_PORT_ALLOCATOR_UNAVAILABLE' }));
          }
          return safeResolveAndThen(hostBridge.resolveNetPort(pluginId, cleanTarget), (res) => freezePortResult(res));
        },
        allocatePort(target, options = {}) {
          assertActive();
          const cleanTarget = typeof target === 'string' ? _StringTrim(target) : '';
          if (!hasDesktopLoopback && !hasRemoteLoopbackViaBridge) {
            return makeResolvedPromise(freezePortResult({ ok: false, target: cleanTarget, reason: 'ERR_PORT_ALLOC_NOT_DECLARED' }));
          }
          if (!hasDesktopLoopback) {
            return makeResolvedPromise(freezePortResult({ ok: false, target: cleanTarget, reason: 'ERR_PORT_MUTATION_DESKTOP_ONLY' }));
          }
          if (!cleanTarget) {
            return makeResolvedPromise(freezePortResult({ ok: false, target: '', reason: 'ERR_PORT_TARGET_INVALID' }));
          }
          if (!hostBridge || typeof hostBridge.allocateNetPort !== 'function') {
            return makeResolvedPromise(freezePortResult({ ok: false, target: cleanTarget, reason: 'ERR_PORT_ALLOCATOR_UNAVAILABLE' }));
          }
          const rawOpts = options && typeof options === 'object' ? options : {};
          return safeResolveAndThen(
            hostBridge.allocateNetPort(pluginId, cleanTarget, { forceRotate: getOwn(rawOpts, 'forceRotate') === true }),
            (res) => freezePortResult(res)
          );
        },
        releasePort(target) {
          assertActive();
          const cleanTarget = typeof target === 'string' ? _StringTrim(target) : '';
          if (!hasDesktopLoopback && !hasRemoteLoopbackViaBridge) {
            return makeResolvedPromise(freezePortResult({ ok: false, target: cleanTarget, released: false, reason: 'ERR_PORT_ALLOC_NOT_DECLARED' }));
          }
          if (!hasDesktopLoopback) {
            return makeResolvedPromise(freezePortResult({ ok: false, target: cleanTarget, released: false, reason: 'ERR_PORT_MUTATION_DESKTOP_ONLY' }));
          }
          if (!cleanTarget) {
            return makeResolvedPromise(freezePortResult({ ok: false, target: '', released: false, reason: 'ERR_PORT_TARGET_INVALID' }));
          }
          if (!hostBridge || typeof hostBridge.releaseNetPort !== 'function') {
            return makeResolvedPromise(freezePortResult({ ok: false, target: cleanTarget, released: false, reason: 'ERR_PORT_ALLOCATOR_UNAVAILABLE' }));
          }
          return safeResolveAndThen(hostBridge.releaseNetPort(pluginId, cleanTarget), (res) => freezePortResult(res));
        },
        listPorts() {
          assertActive();
          if (!hasDesktopLoopback && !hasRemoteLoopbackViaBridge) {
            return makeResolvedPromise(freezePortResult({ ok: false, ports: _ObjectFreeze([]), reason: 'ERR_PORT_ALLOC_NOT_DECLARED' }));
          }
          if (!hostBridge || typeof hostBridge.listNetPorts !== 'function') {
            return makeResolvedPromise(freezePortResult({ ok: false, ports: _ObjectFreeze([]), reason: 'ERR_PORT_ALLOCATOR_UNAVAILABLE' }));
          }
          return safeResolveAndThen(hostBridge.listNetPorts(pluginId), (res) => freezePortResult(res));
        },
      })
    );
  }

  if (hasSecretsCapability) {
    const secretsApi = {};
    defineSafeReadOnlyProp(secretsApi, 'set', function set(key, value) {
      assertActive();
      return safeResolveAndThen(hostBridge.secretsSet(pluginId, key, value), (res) => {
        const resOk = Boolean(res && getOwn(res, 'ok') === true);
        if (resOk && typeof emitSecretsChange === 'function') {
          const resKey = getOwn(res, 'key');
          emitSecretsChange('set', typeof resKey === 'string' ? resKey : _String(key || ''));
        }
        return cloneAndFreezeSecretsResult(res);
      });
    });
    defineSafeReadOnlyProp(secretsApi, 'has', function has(key) {
      assertActive();
      return safeResolveAndThen(hostBridge.secretsHas(pluginId, key), (res) =>
        Boolean(res && getOwn(res, 'ok') && getOwn(res, 'exists'))
      );
    });
    defineSafeReadOnlyProp(secretsApi, 'delete', function remove(key) {
      assertActive();
      return safeResolveAndThen(hostBridge.secretsDelete(pluginId, key), (res) => {
        const deleted = Boolean(res && getOwn(res, 'ok') && getOwn(res, 'deleted'));
        if (deleted && typeof emitSecretsChange === 'function') {
          emitSecretsChange('delete', _String(key || ''));
        }
        return deleted;
      });
    });
    defineSafeReadOnlyProp(secretsApi, 'keys', function keys() {
      assertActive();
      return safeResolveAndThen(hostBridge.secretsList(pluginId), (res) => {
        const rawKeys = res && getOwn(res, 'ok') ? getOwn(res, 'keys') : null;
        const out = [];
        if (_ArrayIsArray(rawKeys)) {
          for (let i = 0; i < rawKeys.length; i += 1) {
            if (_ObjectHasOwn(rawKeys, i)) {
              pushSafe(out, rawKeys[i]);
            }
          }
        }
        shadowThenableOnResolvedValue(out);
        return _ObjectFreeze(out);
      });
    });
    defineSafeReadOnlyProp(secretsApi, 'getPersistenceMode', function getPersistenceMode() {
      assertActive();
      return getSecretsPersistenceMode();
    });
    if (typeof onSecretsChange === 'function') {
      defineSafeReadOnlyProp(secretsApi, 'onDidChange', function onDidChange(cb) {
        assertActive();
        return onSecretsChange(cb);
      });
    }
    if (secretsAllowRead) {
      defineSafeReadOnlyProp(secretsApi, 'get', function get(key) {
        assertActive();
        return safeResolveAndThen(hostBridge.secretsGet(pluginId, key), (res) =>
          res && getOwn(res, 'ok') && getOwn(res, 'exists') ? getOwn(res, 'value') : undefined
        );
      });
    }
    defineSafeReadOnlyProp(ctx, 'secrets', _ObjectFreeze(secretsApi));
  }

  if (hasDomCapability) {
    const noTranslateParts = [
      '[data-addon-host-ignore]',
      '[data-addon-host-owner]',
      '[data-addon-host-slot]',
      '[data-addon-host-no-translate="true"]',
      '[translate="no"]',
    ];
    if (_ArrayIsArray(extraNoTranslateAttributes)) {
      for (let i = 0; i < extraNoTranslateAttributes.length; i += 1) {
        const attr = _ObjectHasOwn(extraNoTranslateAttributes, i) ? extraNoTranslateAttributes[i] : undefined;
        if (typeof attr === 'string' && _StringTrim(attr)) {
          pushSafe(noTranslateParts, `[${_StringTrim(attr)}="true"]`);
        }
      }
    }
    const noTranslateSelector = _ArrayJoin(noTranslateParts, ', ');
    defineSafeReadOnlyProp(
      ctx,
      'dom',
      _ObjectFreeze({
        getNoTranslateSelector() {
          assertActive();
          return noTranslateSelector;
        },
        observeRegion(selector, callback, opts) {
          assertActive();
          return regionObserver.observeRegion(pluginId, selector, callback, opts);
        },
        observeMutations(targetOrSelector, callback, opts) {
          assertActive();
          return regionObserver && typeof regionObserver.observeMutations === 'function'
            ? regionObserver.observeMutations(pluginId, targetOrSelector, callback, opts)
            : { takeRecords: () => [], pauseWhile: (fn) => (typeof fn === 'function' ? fn() : undefined), disconnect() {} };
        },
        queryAnchor(anchorKey) {
          assertActive();
          if (typeof anchorKey !== 'string' || !anchorKey || !uiAnchors || !doc || typeof doc.querySelector !== 'function') {
            return null;
          }
          const sels = getOwn(uiAnchors, anchorKey);
          if (!_ArrayIsArray(sels)) return null;
          for (let i = 0; i < sels.length; i += 1) {
            try {
              const el = doc.querySelector(sels[i]);
              if (el) return el;
            } catch (_e) {}
          }
          return null;
        },
        listAnchors() {
          assertActive();
          return uiAnchors && typeof uiAnchors === 'object' ? _ObjectFreeze(_ObjectKeys(uiAnchors)) : _ObjectFreeze([]);
        },
        isElementInsideIgnored(nodeOrEvent, opts) {
          return isElementInsideIgnored(nodeOrEvent, opts);
        },
        mountSlot(slotId, opts) {
          assertActive();
          return slotManager.mountSlot(pluginMeta, slotId, opts);
        },
        unmountSlot(slotId) {
          assertActive();
          return slotManager.unmountSlot(pluginId, slotId);
        },
      })
    );
  }

  if (hasConfigBridge) {
    defineSafeReadOnlyProp(
      ctx,
      'configBridge',
      _ObjectFreeze({
        scopes: frozenConfigScopes,
        read(scopeId) {
          assertActive();
          return readConfigScope(scopeId);
        },
        write(scopeId, nextDataOrRawJson, opts) {
          assertActive();
          return writeConfigScope(scopeId, nextDataOrRawJson, opts);
        },
        ...(typeof refreshConfigScope === 'function'
          ? {
              refresh(scopeId) {
                assertActive();
                return refreshConfigScope(scopeId);
              },
            }
          : {}),
        ...(typeof invokeConfigAction === 'function'
          ? {
              invokeAction(scopeId, actionId, payload) {
                assertActive();
                return invokeConfigAction(scopeId, actionId, payload);
              },
            }
          : {}),
        ...(typeof listConfigBackups === 'function'
          ? {
              listBackups(scopeId) {
                assertActive();
                return listConfigBackups(scopeId);
              },
            }
          : {}),
        ...(typeof restoreConfigBackup === 'function'
          ? {
              restoreBackup(scopeId, opts) {
                assertActive();
                return restoreConfigBackup(scopeId, opts);
              },
            }
          : {}),
      })
    );
  }

  if (
    hasSettingsBridge &&
    typeof getSettings === 'function' &&
    typeof onSettingsChange === 'function' &&
    typeof saveSettings === 'function'
  ) {
    const readSnap = () => {
      assertActive();
      return getSettings();
    };
    const subscribeSnap = (callback) => {
      assertActive();
      return onSettingsChange(callback);
    };
    const persistSnap = (nextData) => {
      assertActive();
      return saveSettings(nextData);
    };
    defineSafeReadOnlyProp(
      ctx,
      'settingsBridge',
      _ObjectFreeze({
        get: readSnap,
        getSettings: readSnap,
        getSnapshot: readSnap,
        onChange: subscribeSnap,
        onSettingsChange: subscribeSnap,
        onDidChange: subscribeSnap,
        saveSettings: persistSnap,
        save: persistSnap,
      })
    );
  }

  return _ObjectFreeze(ctx);
}

module.exports = {
  createAddonContextV3,
};

  },
  "./v2-compat-adapter.js": function(module, exports, require) {
'use strict';

/**
 * 1-Major Backward-Compatibility Adapter (`createV2CompatAdapter(v3, legacy)`) — v3.0.0.
 *
 * Preserves 100% of the v2.x flat 21-method `addonHost` API contract for existing
 * AddonManifest v1/v2 plugins throughout `v3.x` (planned removal: `v4.0.0`), while
 * delegating shared primitives directly to `AddonContextV3`.
 */

const _ObjectFreeze = Object.freeze;
const _ReflectApply = Reflect.apply;

function createV2CompatAdapter(v3Context, legacy = {}) {
  const {
    hostProfileId = null,
    hasSettingsBridge = false,
    hasConfigBridge = false,
    configScopes = _ObjectFreeze([]),
    mountSlot,
    unmountSlot,
    openModal,
    openPopover,
    observeRegion,
    registerSettingsTab,
    isElementInsideIgnored,
    getSettings,
    onSettingsChange,
    saveSettings,
    readConfigScope,
    writeConfigScope,
  } = legacy;

  return _ObjectFreeze({
    pluginId: v3Context.meta.pluginId,
    version: v3Context.meta.version,
    trustLevel: v3Context.meta.trustLevel,
    hostProfileId,
    schemaVersion: 2,
    sourceSchemaVersion: v3Context.meta.sourceSchemaVersion,
    hasSettingsBridge,
    hasConfigBridge,
    configScopes,
    // Opt-in bridge allowing v2 plugins to adopt v3 APIs incrementally during migration
    v3: v3Context,

    mountSlot(slotId, opts) {
      return mountSlot(slotId, opts);
    },
    unmountSlot(slotId) {
      return unmountSlot(slotId);
    },
    injectStyle(styleId, cssText, opts) {
      return v3Context.ui.injectStyle(styleId, cssText, opts);
    },
    removeStyle(styleId) {
      return v3Context.ui.removeStyle(styleId);
    },
    openModal(slotId, opts) {
      return openModal(slotId, opts);
    },
    openPopover(slotId, opts) {
      return openPopover(slotId, opts);
    },
    getSurfaceBounds(surfaceIdOrOpts) {
      return v3Context.ui.getSurfaceBounds(surfaceIdOrOpts);
    },
    getActiveSurface() {
      return v3Context.ui.getActiveSurface();
    },
    listSurfaces() {
      return v3Context.ui.listSurfaces();
    },
    observeRegion(selector, callback, opts) {
      return observeRegion(selector, callback, opts);
    },
    registerSettingsTab(tabId, opts) {
      return registerSettingsTab(tabId, opts);
    },
    registerAction(actionId, spec) {
      return v3Context.ui.registerCommand(actionId, spec);
    },
    listActions() {
      return v3Context.ui.listCommands();
    },
    invokeAction() {
      return _ReflectApply(v3Context.ui.invokeCommand, v3Context.ui, arguments);
    },
    isElementInsideIgnored(nodeOrEvent, opts) {
      return isElementInsideIgnored(nodeOrEvent, opts);
    },
    getSettings() {
      return getSettings();
    },
    onSettingsChange(callback) {
      return onSettingsChange(callback);
    },
    saveSettings(nextData) {
      return saveSettings(nextData);
    },
    readConfigScope(scopeId) {
      return readConfigScope(scopeId);
    },
    writeConfigScope(scopeId, nextDataOrRawJson, opts) {
      return writeConfigScope(scopeId, nextDataOrRawJson, opts);
    },
    addManagedListener(target, type, listener, opts) {
      return v3Context.lifecycle.addManagedListener(target, type, listener, opts);
    },
    runSafe(fn) {
      return v3Context.lifecycle.runSafe(fn);
    },
    onDispose(fn) {
      return v3Context.lifecycle.onDispose(fn);
    },
    dispose() {
      return v3Context.lifecycle.dispose();
    },
  });
}

module.exports = {
  createV2CompatAdapter,
};

  },
  "./host-bridge-port.js": function(module, exports, require) {
'use strict';

/**
 * Renderer-side HostBridgePort contract (v2.3.0 — DIP / LSP / ISP).
 *
 * Unifies the transport boundary between the shared renderer `kernel.js` and
 * host-specific bridge implementations:
 * - Desktop Electron: `preload-bridge.js` (`window.__addonHostBootstrap.claim(nonce)`)
 * - Remote Web: `src/adapters/remote-web/*` (injected via `kernel.boot({ hostBridge })`
 *   or `window.__addonHostBootstrap.claim(nonce)`)
 *
 * Uses captured primordials to remain immune to shared-world prototype tampering (I4).
 */

const _Error = Error;
const _Number = Number;
const _ObjectFreeze = Object.freeze;
const _ReflectApply = Reflect.apply;

const HOST_BRIDGE_PORT_REQUIRED_METHODS = _ObjectFreeze([
  'setPortalClaim',
  'saveSettings',
  'reportError',
  'ping',
]);

const HOST_BRIDGE_PORT_OPTIONAL_METHODS = _ObjectFreeze([
  'readConfigScope',
  'writeConfigScope',
  'refreshConfigScope',
  'invokeConfigAction',
  'listConfigBackups',
  'restoreConfigBackup',
  'getHostAdminState',
  'setRemoteAddonPreference',
  'setHostLocale',
  'configureRemoteBridge',
  'rotateRemoteBridgeToken',
  'copyRemotePairingCode',
  'copyRemoteBundleUpdateUrl',
  'rebuildRemoteBundle',
  'approveAddonTrust',
  'revokeAddonTrust',
  'installAddonFromGitHub',
  'checkHostUpdates',
  'applyHostUpdate',
  'applyPluginUpdate',
  'bindPluginUpdateSource',
  'updateTrustedSources',
  'getPluginUpdateStatus',
  'checkPluginUpdate',
  'requestPluginUpdate',
  'getRemoteBridgeStatus',
  'netFetch',
  'abortNetFetch',
  'resolveNetPort',
  'allocateNetPort',
  'releaseNetPort',
  'listNetPorts',
  'writeClipboardText',
  'openExternal',
  'secretsSet',
  'secretsGet',
  'secretsHas',
  'secretsDelete',
  'secretsList',
  'readPluginStorage',
  'writePluginStorage',
  'getStoragePersistenceMode',
]);

function isValidHostBridgePort(candidate) {
  if (!candidate || typeof candidate !== 'object') return false;
  for (let i = 0; i < HOST_BRIDGE_PORT_REQUIRED_METHODS.length; i += 1) {
    if (typeof candidate[HOST_BRIDGE_PORT_REQUIRED_METHODS[i]] !== 'function') {
      return false;
    }
  }
  return true;
}

function wrapHostBridgePort(candidate) {
  if (!candidate || typeof candidate !== 'object') {
    throw new _Error('ERR_INVALID_HOST_BRIDGE_PORT');
  }
  for (let i = 0; i < HOST_BRIDGE_PORT_REQUIRED_METHODS.length; i += 1) {
    const name = HOST_BRIDGE_PORT_REQUIRED_METHODS[i];
    if (typeof candidate[name] !== 'function') {
      throw new _Error(`ERR_HOST_BRIDGE_PORT_MISSING_METHOD:${name}`);
    }
  }

  const docGenId = _Number(candidate.docGenId) || 0;
  const profileId = typeof candidate.profileId === 'string' && candidate.profileId ? candidate.profileId : null;
  const fnSetPortalClaim = candidate.setPortalClaim;
  const fnSaveSettings = candidate.saveSettings;
  const fnReportError = candidate.reportError;
  const fnPing = candidate.ping;
  const fnReadConfigScope = typeof candidate.readConfigScope === 'function' ? candidate.readConfigScope : null;
  const fnWriteConfigScope = typeof candidate.writeConfigScope === 'function' ? candidate.writeConfigScope : null;
  const fnRefreshConfigScope = typeof candidate.refreshConfigScope === 'function' ? candidate.refreshConfigScope : null;
  const fnInvokeConfigAction = typeof candidate.invokeConfigAction === 'function' ? candidate.invokeConfigAction : null;
  const fnListConfigBackups = typeof candidate.listConfigBackups === 'function' ? candidate.listConfigBackups : null;
  const fnRestoreConfigBackup = typeof candidate.restoreConfigBackup === 'function' ? candidate.restoreConfigBackup : null;
  const fnGetHostAdminState = typeof candidate.getHostAdminState === 'function' ? candidate.getHostAdminState : null;
  const fnSetRemoteAddonPreference =
    typeof candidate.setRemoteAddonPreference === 'function' ? candidate.setRemoteAddonPreference : null;
  const fnSetHostLocale = typeof candidate.setHostLocale === 'function' ? candidate.setHostLocale : null;
  const fnConfigureRemoteBridge =
    typeof candidate.configureRemoteBridge === 'function' ? candidate.configureRemoteBridge : null;
  const fnRotateRemoteBridgeToken =
    typeof candidate.rotateRemoteBridgeToken === 'function' ? candidate.rotateRemoteBridgeToken : null;
  const fnCopyRemotePairingCode =
    typeof candidate.copyRemotePairingCode === 'function' ? candidate.copyRemotePairingCode : null;
  const fnCopyRemoteBundleUpdateUrl =
    typeof candidate.copyRemoteBundleUpdateUrl === 'function' ? candidate.copyRemoteBundleUpdateUrl : null;
  const fnRebuildRemoteBundle =
    typeof candidate.rebuildRemoteBundle === 'function' ? candidate.rebuildRemoteBundle : null;
  const fnApproveAddonTrust =
    typeof candidate.approveAddonTrust === 'function' ? candidate.approveAddonTrust : null;
  const fnRevokeAddonTrust =
    typeof candidate.revokeAddonTrust === 'function' ? candidate.revokeAddonTrust : null;
  const fnInstallAddonFromGitHub =
    typeof candidate.installAddonFromGitHub === 'function' ? candidate.installAddonFromGitHub : null;
  const fnCheckHostUpdates =
    typeof candidate.checkHostUpdates === 'function' ? candidate.checkHostUpdates : null;
  const fnApplyHostUpdate =
    typeof candidate.applyHostUpdate === 'function' ? candidate.applyHostUpdate : null;
  const fnApplyPluginUpdate =
    typeof candidate.applyPluginUpdate === 'function' ? candidate.applyPluginUpdate : null;
  const fnBindPluginUpdateSource =
    typeof candidate.bindPluginUpdateSource === 'function' ? candidate.bindPluginUpdateSource : null;
  const fnUpdateTrustedSources =
    typeof candidate.updateTrustedSources === 'function' ? candidate.updateTrustedSources : null;
  const fnGetPluginUpdateStatus =
    typeof candidate.getPluginUpdateStatus === 'function' ? candidate.getPluginUpdateStatus : null;
  const fnCheckPluginUpdate =
    typeof candidate.checkPluginUpdate === 'function' ? candidate.checkPluginUpdate : null;
  const fnRequestPluginUpdate =
    typeof candidate.requestPluginUpdate === 'function' ? candidate.requestPluginUpdate : null;
  const fnGetRemoteBridgeStatus =
    typeof candidate.getRemoteBridgeStatus === 'function' ? candidate.getRemoteBridgeStatus : null;
  const fnNetFetch = typeof candidate.netFetch === 'function' ? candidate.netFetch : null;
  const fnAbortNetFetch = typeof candidate.abortNetFetch === 'function' ? candidate.abortNetFetch : null;
  const fnResolveNetPort = typeof candidate.resolveNetPort === 'function' ? candidate.resolveNetPort : null;
  const fnAllocateNetPort = typeof candidate.allocateNetPort === 'function' ? candidate.allocateNetPort : null;
  const fnReleaseNetPort = typeof candidate.releaseNetPort === 'function' ? candidate.releaseNetPort : null;
  const fnListNetPorts = typeof candidate.listNetPorts === 'function' ? candidate.listNetPorts : null;
  const fnWriteClipboardText = typeof candidate.writeClipboardText === 'function' ? candidate.writeClipboardText : null;
  const fnOpenExternal = typeof candidate.openExternal === 'function' ? candidate.openExternal : null;
  const fnSecretsSet = typeof candidate.secretsSet === 'function' ? candidate.secretsSet : null;
  const fnSecretsGet = typeof candidate.secretsGet === 'function' ? candidate.secretsGet : null;
  const fnSecretsHas = typeof candidate.secretsHas === 'function' ? candidate.secretsHas : null;
  const fnSecretsDelete = typeof candidate.secretsDelete === 'function' ? candidate.secretsDelete : null;
  const fnSecretsList = typeof candidate.secretsList === 'function' ? candidate.secretsList : null;
  const fnReadPluginStorage = typeof candidate.readPluginStorage === 'function' ? candidate.readPluginStorage : null;
  const fnWritePluginStorage = typeof candidate.writePluginStorage === 'function' ? candidate.writePluginStorage : null;
  const fnGetStoragePersistenceMode =
    typeof candidate.getStoragePersistenceMode === 'function' ? candidate.getStoragePersistenceMode : null;

  const wrapped = {
    docGenId,
    profileId,
    setPortalClaim(claimId, active) {
      return _ReflectApply(fnSetPortalClaim, candidate, [claimId, active]);
    },
    saveSettings(pluginId, rawJson) {
      return _ReflectApply(fnSaveSettings, candidate, [pluginId, rawJson]);
    },
    reportError(pluginId, detail) {
      return _ReflectApply(fnReportError, candidate, [pluginId, detail]);
    },
    ping() {
      return _ReflectApply(fnPing, candidate, []);
    },
  };

  if (fnReadConfigScope) {
    wrapped.readConfigScope = function readConfigScope(pluginId, scopeId) {
      return _ReflectApply(fnReadConfigScope, candidate, [pluginId, scopeId]);
    };
  }
  if (fnWriteConfigScope) {
    wrapped.writeConfigScope = function writeConfigScope(pluginId, scopeId, rawJson, opts) {
      return _ReflectApply(fnWriteConfigScope, candidate, [pluginId, scopeId, rawJson, opts]);
    };
  }
  if (fnRefreshConfigScope) {
    wrapped.refreshConfigScope = function refreshConfigScope(pluginId, scopeId) {
      return _ReflectApply(fnRefreshConfigScope, candidate, [pluginId, scopeId]);
    };
  }
  if (fnInvokeConfigAction) {
    wrapped.invokeConfigAction = function invokeConfigAction(pluginId, scopeId, actionId, payload) {
      return _ReflectApply(fnInvokeConfigAction, candidate, [pluginId, scopeId, actionId, payload]);
    };
  }
  if (fnListConfigBackups) {
    wrapped.listConfigBackups = function listConfigBackups(pluginId, scopeId) {
      return _ReflectApply(fnListConfigBackups, candidate, [pluginId, scopeId]);
    };
  }
  if (fnRestoreConfigBackup) {
    wrapped.restoreConfigBackup = function restoreConfigBackup(pluginId, scopeId, opts) {
      return _ReflectApply(fnRestoreConfigBackup, candidate, [pluginId, scopeId, opts]);
    };
  }
  if (fnGetHostAdminState) {
    wrapped.getHostAdminState = function getHostAdminState() {
      return _ReflectApply(fnGetHostAdminState, candidate, []);
    };
  }
  if (fnSetRemoteAddonPreference) {
    wrapped.setRemoteAddonPreference = function setRemoteAddonPreference(pluginId, enabled) {
      return _ReflectApply(fnSetRemoteAddonPreference, candidate, [pluginId, enabled]);
    };
  }
  if (fnSetHostLocale) {
    wrapped.setHostLocale = function setHostLocale(locale) {
      return _ReflectApply(fnSetHostLocale, candidate, [locale]);
    };
  }
  if (fnConfigureRemoteBridge) {
    wrapped.configureRemoteBridge = function configureRemoteBridge(patch) {
      return _ReflectApply(fnConfigureRemoteBridge, candidate, [patch]);
    };
  }
  if (fnRotateRemoteBridgeToken) {
    wrapped.rotateRemoteBridgeToken = function rotateRemoteBridgeToken() {
      return _ReflectApply(fnRotateRemoteBridgeToken, candidate, []);
    };
  }
  if (fnCopyRemotePairingCode) {
    wrapped.copyRemotePairingCode = function copyRemotePairingCode() {
      return _ReflectApply(fnCopyRemotePairingCode, candidate, []);
    };
  }
  if (fnCopyRemoteBundleUpdateUrl) {
    wrapped.copyRemoteBundleUpdateUrl = function copyRemoteBundleUpdateUrl() {
      return _ReflectApply(fnCopyRemoteBundleUpdateUrl, candidate, []);
    };
  }
  if (fnRebuildRemoteBundle) {
    wrapped.rebuildRemoteBundle = function rebuildRemoteBundle() {
      return _ReflectApply(fnRebuildRemoteBundle, candidate, []);
    };
  }
  if (fnApproveAddonTrust) {
    wrapped.approveAddonTrust = function approveAddonTrust(pluginId, opts) {
      return _ReflectApply(fnApproveAddonTrust, candidate, [pluginId, opts]);
    };
  }
  if (fnRevokeAddonTrust) {
    wrapped.revokeAddonTrust = function revokeAddonTrust(pluginId) {
      return _ReflectApply(fnRevokeAddonTrust, candidate, [pluginId]);
    };
  }
  if (fnInstallAddonFromGitHub) {
    wrapped.installAddonFromGitHub = function installAddonFromGitHub(repoUrl, opts) {
      return _ReflectApply(fnInstallAddonFromGitHub, candidate, [repoUrl, opts]);
    };
  }
  if (fnCheckHostUpdates) {
    wrapped.checkHostUpdates = function checkHostUpdates(opts) {
      return _ReflectApply(fnCheckHostUpdates, candidate, [opts]);
    };
  }
  if (fnApplyHostUpdate) {
    wrapped.applyHostUpdate = function applyHostUpdate(opts) {
      return _ReflectApply(fnApplyHostUpdate, candidate, [opts]);
    };
  }
  if (fnApplyPluginUpdate) {
    wrapped.applyPluginUpdate = function applyPluginUpdate(pluginId, opts) {
      return _ReflectApply(fnApplyPluginUpdate, candidate, [pluginId, opts]);
    };
  }
  if (fnBindPluginUpdateSource) {
    wrapped.bindPluginUpdateSource = function bindPluginUpdateSource(pluginId, repoUrl) {
      return _ReflectApply(fnBindPluginUpdateSource, candidate, [pluginId, repoUrl]);
    };
  }
  if (fnUpdateTrustedSources) {
    wrapped.updateTrustedSources = function updateTrustedSources(patch) {
      return _ReflectApply(fnUpdateTrustedSources, candidate, [patch]);
    };
  }
  if (fnGetPluginUpdateStatus) {
    wrapped.getPluginUpdateStatus = function getPluginUpdateStatus(pluginId) {
      return _ReflectApply(fnGetPluginUpdateStatus, candidate, [pluginId]);
    };
  }
  if (fnCheckPluginUpdate) {
    wrapped.checkPluginUpdate = function checkPluginUpdate(pluginId) {
      return _ReflectApply(fnCheckPluginUpdate, candidate, [pluginId]);
    };
  }
  if (fnRequestPluginUpdate) {
    wrapped.requestPluginUpdate = function requestPluginUpdate(pluginId) {
      return _ReflectApply(fnRequestPluginUpdate, candidate, [pluginId]);
    };
  }
  if (fnGetRemoteBridgeStatus) {
    wrapped.getRemoteBridgeStatus = function getRemoteBridgeStatus() {
      return _ReflectApply(fnGetRemoteBridgeStatus, candidate, []);
    };
  }
  if (fnNetFetch) {
    wrapped.netFetch = function netFetch(pluginId, url, init) {
      return _ReflectApply(fnNetFetch, candidate, [pluginId, url, init]);
    };
  }
  if (fnAbortNetFetch) {
    wrapped.abortNetFetch = function abortNetFetch(requestId) {
      return _ReflectApply(fnAbortNetFetch, candidate, [requestId]);
    };
  }
  if (fnResolveNetPort) {
    wrapped.resolveNetPort = function resolveNetPort(pluginId, target) {
      return _ReflectApply(fnResolveNetPort, candidate, [pluginId, target]);
    };
  }
  if (fnAllocateNetPort) {
    wrapped.allocateNetPort = function allocateNetPort(pluginId, target, opts) {
      return _ReflectApply(fnAllocateNetPort, candidate, [pluginId, target, opts]);
    };
  }
  if (fnReleaseNetPort) {
    wrapped.releaseNetPort = function releaseNetPort(pluginId, target) {
      return _ReflectApply(fnReleaseNetPort, candidate, [pluginId, target]);
    };
  }
  if (fnListNetPorts) {
    wrapped.listNetPorts = function listNetPorts(pluginId) {
      return _ReflectApply(fnListNetPorts, candidate, [pluginId]);
    };
  }
  if (fnWriteClipboardText) {
    wrapped.writeClipboardText = function writeClipboardText(text) {
      return _ReflectApply(fnWriteClipboardText, candidate, [text]);
    };
  }
  if (fnOpenExternal) {
    wrapped.openExternal = function openExternal(url) {
      return _ReflectApply(fnOpenExternal, candidate, [url]);
    };
  }
  if (fnSecretsSet) {
    wrapped.secretsSet = function secretsSet(pluginId, key, value) {
      return _ReflectApply(fnSecretsSet, candidate, [pluginId, key, value]);
    };
  }
  if (fnSecretsGet) {
    wrapped.secretsGet = function secretsGet(pluginId, key) {
      return _ReflectApply(fnSecretsGet, candidate, [pluginId, key]);
    };
  }
  if (fnSecretsHas) {
    wrapped.secretsHas = function secretsHas(pluginId, key) {
      return _ReflectApply(fnSecretsHas, candidate, [pluginId, key]);
    };
  }
  if (fnSecretsDelete) {
    wrapped.secretsDelete = function secretsDelete(pluginId, key) {
      return _ReflectApply(fnSecretsDelete, candidate, [pluginId, key]);
    };
  }
  if (fnSecretsList) {
    wrapped.secretsList = function secretsList(pluginId) {
      return _ReflectApply(fnSecretsList, candidate, [pluginId]);
    };
  }
  if (fnReadPluginStorage) {
    wrapped.readPluginStorage = function readPluginStorage(pluginId) {
      return _ReflectApply(fnReadPluginStorage, candidate, [pluginId]);
    };
  }
  if (fnWritePluginStorage) {
    wrapped.writePluginStorage = function writePluginStorage(pluginId, rawJson) {
      return _ReflectApply(fnWritePluginStorage, candidate, [pluginId, rawJson]);
    };
  }
  if (fnGetStoragePersistenceMode) {
    wrapped.getStoragePersistenceMode = function getStoragePersistenceMode() {
      return _ReflectApply(fnGetStoragePersistenceMode, candidate, []);
    };
  }

  return _ObjectFreeze(wrapped);
}

module.exports = {
  HOST_BRIDGE_PORT_REQUIRED_METHODS,
  HOST_BRIDGE_PORT_OPTIONAL_METHODS,
  isValidHostBridgePort,
  wrapHostBridgePort,
};

  },
  "./host-settings-ui.js": function(module, exports, require) {
'use strict';

/**
 * Vendor-neutral Built-in Host Settings UI (`Addon Manager` / `애드온 관리`) — v2.5.0.
 *
 * - Runs strictly inside the privileged Renderer Kernel (World 998) using the claimed
 *   HostBridgePort admin methods (`getHostAdminState`, `setRemoteAddonPreference`).
 * - NEVER exposed on consumer plugin `addonHost` handles.
 * - Zero vendor literals (SOLID #0), zero HTML sinks (`innerHTML` / `outerHTML` /
 *   `insertAdjacentHTML` = 0), zero `eval` / `new Function`, Shadow DOM isolated.
 * - Coexists cleanly with native Settings tabs and peer plugin tabs (e.g. MCP Manager).
 */

const { SCHEMA_UI_CSS, createSchemaUiController, createHeaderLocaleSwitch } = require('./ui-schema-renderer');
const { makeResolvedPromise, invokePromiseSafe } = require('./promise-safe');
const { isInsideSelectorList } = require('./ignore-guard');

// Capture DOM/Event/JS primordials at kernel bundle load time (before any addon executes in World 998)
// using pre-uncurried bound functions so mutating Function.prototype.call, Symbol.hasInstance,
// EventTarget.prototype.addEventListener, Element.prototype.attachShadow, Node.prototype.appendChild,
// Element.prototype.setAttribute, Document.prototype.createElement, or Event.prototype.isTrusted
// cannot intercept or forge Admin UI actions.
const _uncurry = Function.prototype.bind.bind(Function.prototype.call);
const _callCaptured = _uncurry(Function.prototype.call);
const _getOwnPropDesc = Object.getOwnPropertyDescriptor;
const _ObjectFreeze = Object.freeze;
const _ObjectKeys = Object.keys;

function uncurryMethod(proto, prop) {
  if (!proto) return null;
  const fn = proto[prop];
  return typeof fn === 'function' ? _uncurry(fn) : null;
}

function uncurryProtoGetter(proto, prop) {
  if (!proto) return null;
  const desc = _getOwnPropDesc(proto, prop);
  return desc && typeof desc.get === 'function' ? _uncurry(desc.get) : null;
}

function uncurryProtoSetter(proto, prop) {
  if (!proto) return null;
  const desc = _getOwnPropDesc(proto, prop);
  return desc && typeof desc.set === 'function' ? _uncurry(desc.set) : null;
}

function captureDomPrimordials(scope) {
  const g = scope && typeof scope === 'object' ? scope : null;
  const EventCtor = g && typeof g.Event === 'function' ? g.Event : null;
  const EventTargetCtor = g && typeof g.EventTarget === 'function' ? g.EventTarget : null;
  const ElementCtor = g && typeof g.Element === 'function' ? g.Element : null;
  const NodeCtor = g && typeof g.Node === 'function' ? g.Node : null;
  const DocumentCtor = g && typeof g.Document === 'function' ? g.Document : null;
  const MutationObserverCtor = g && typeof g.MutationObserver === 'function' ? g.MutationObserver : null;

  const eventProto = EventCtor ? EventCtor.prototype : null;
  const eventTargetProto = EventTargetCtor ? EventTargetCtor.prototype : null;
  const elementProto = ElementCtor ? ElementCtor.prototype : null;
  const nodeProto = NodeCtor ? NodeCtor.prototype : null;
  const documentProto = DocumentCtor ? DocumentCtor.prototype : null;

  return _ObjectFreeze({
    hasNativeDom: Boolean(ElementCtor && EventTargetCtor && EventCtor),
    MutationObserverCtor,
    addEventListener: uncurryMethod(eventTargetProto, 'addEventListener'),
    removeEventListener: uncurryMethod(eventTargetProto, 'removeEventListener'),
    attachShadow: uncurryMethod(elementProto, 'attachShadow'),
    createElement: uncurryMethod(documentProto, 'createElement'),
    createTextNode: uncurryMethod(documentProto, 'createTextNode'),
    appendChild: uncurryMethod(nodeProto, 'appendChild'),
    removeChild: uncurryMethod(nodeProto, 'removeChild'),
    insertBefore: uncurryMethod(nodeProto, 'insertBefore'),
    setAttribute: uncurryMethod(elementProto, 'setAttribute'),
    getAttribute: uncurryMethod(elementProto, 'getAttribute'),
    removeAttribute: uncurryMethod(elementProto, 'removeAttribute'),
    getBoundingClientRect: uncurryMethod(elementProto, 'getBoundingClientRect'),
    scrollTopGet: uncurryProtoGetter(elementProto, 'scrollTop'),
    scrollTopSet: uncurryProtoSetter(elementProto, 'scrollTop'),
    scrollLeftGet: uncurryProtoGetter(elementProto, 'scrollLeft'),
    scrollLeftSet: uncurryProtoSetter(elementProto, 'scrollLeft'),
    eventTypeGet: uncurryProtoGetter(eventProto, 'type'),
    eventIsTrustedGet: uncurryProtoGetter(eventProto, 'isTrusted'),
    eventCurrentTargetGet: uncurryProtoGetter(eventProto, 'currentTarget'),
  });
}

const MODULE_DOM_PRIMORDIALS = captureDomPrimordials(typeof globalThis !== 'undefined' ? globalThis : null);

function isNativeTrustedEvent(ev, expectedTarget, domPrims) {
  // Enforce native Event internal-slot brand check via captured getter (zero Symbol.hasInstance / instanceof).
  if (!domPrims.eventTypeGet) {
    return false;
  }
  try {
    domPrims.eventTypeGet(ev);
  } catch (_err) {
    return false;
  }
  let trusted = false;
  if (domPrims.eventIsTrustedGet) {
    try {
      trusted = domPrims.eventIsTrustedGet(ev) === true;
    } catch (_err) {
      return false;
    }
  } else {
    // Chromium defines `isTrusted` as a non-configurable own property (data or accessor) on native Event instances.
    const ownDesc = _getOwnPropDesc(ev, 'isTrusted');
    if (!ownDesc || ownDesc.configurable !== false) {
      return false;
    }
    if (typeof ownDesc.get === 'function') {
      try {
        trusted = _callCaptured(ownDesc.get, ev) === true;
      } catch (_err) {
        return false;
      }
    } else if (ownDesc.writable === false && 'value' in ownDesc) {
      trusted = ownDesc.value === true;
    } else {
      return false;
    }
  }
  if (!trusted) return false;
  if (expectedTarget && domPrims.eventCurrentTargetGet) {
    try {
      return domPrims.eventCurrentTargetGet(ev) === expectedTarget;
    } catch (_err) {
      return false;
    }
  }
  return true;
}

const NAV_ATTR = 'data-addon-host-admin-nav';
const PLUGIN_NAV_ATTR = 'data-addon-host-plugin-settings-nav';
const PANE_ATTR = 'data-addon-host-admin-pane';
const PLUGIN_PANE_ATTR = 'data-addon-host-plugin-settings-pane';
const IGNORE_ATTR = 'data-addon-host-ignore';
const NO_TRANSLATE_ATTR = 'data-addon-host-no-translate';
const LANG_STORAGE_KEY = 'addon-host:settings-ui-lang';

const DEFAULT_SETTINGS_UI_CONFIG = Object.freeze({
  navId: 'addon-manager',
  navLabel: Object.freeze({
    en: 'Addon Manager',
    ko: '애드온 관리',
  }),
  anchorGroups: Object.freeze([
    Object.freeze(['general', '일반']),
    Object.freeze(['application', '애플리케이션', '앱']),
    Object.freeze(['appearance', '모양 및 테마', '외관', '모양', '화면']),
    Object.freeze(['shortcuts', '단축키', '바로가기']),
    Object.freeze(['notifications', '알림']),
    Object.freeze(['models', '모델']),
    Object.freeze(['browser', '브라우저']),
    Object.freeze(['editor', '에디터']),
    Object.freeze(['account', '계정']),
  ]),
});

const COPY_PAIRS = Object.freeze({
  title: ['Addon Manager', '애드온 관리'],
  subtitle: [
    'Manage addons running on the native addon host and choose which ones appear on Remote Web.',
    '네이티브 애드온 호스트에서 실행 중인 플러그인 현황과 원격 웹(Remote Web) 표시 여부를 관리합니다.',
  ],
  refresh: ['Refresh', '새로고침'],
  refreshing: ['Refreshing...', '불러오는 중...'],
  hostLabel: ['Host', '호스트'],
  buildLabel: ['Build', '빌드'],
  summaryDesktop: ['Running on Desktop', '데스크톱 실행 중'],
  summaryDesktopSub: ['Registered', '전체 등록'],
  summaryRemote: ['Shown on Remote Web', '원격 웹 표시'],
  summaryRemoteSub: ['Remote-compatible', '원격 지원'],
  summaryBundle: ['Remote Web Bundle', '원격 웹 번들'],
  bundleUpToDate: ['Up to date', '최신 상태'],
  bundleNeedsRebuild: ['Rebuild needed', '재빌드 필요'],
  bundleNotBuilt: ['Not built yet', '미빌드'],
  sectionAddons: ['Installed Native Host Addons', '네이티브 호스트 애드온 목록'],
  emptyTitle: ['No addons registered yet', '등록된 애드온이 없습니다'],
  emptyBody: [
    'Register an AddonManifest.v3 / v2 plugin with the host CLI to manage it here.',
    '호스트 CLI로 AddonManifest.v3 / v2 플러그인을 등록하면 이 화면에서 관리할 수 있습니다.',
  ],
  openSettings: ['Settings', '설정'],
  sectionPluginPages: ['Plugin Settings Pages', '플러그인 설정 페이지'],
  statusActive: ['Running', '실행 중'],
  statusDisabled: ['Disabled', '비활성'],
  statusDisabledConfig: ['Disabled (config.json)', '비활성 (config.json)'],
  statusDisabledConfigHint: [
    'Disabled in config.json (enabled: false). Re-enable the plugin in host settings to run it.',
    'config.json에서 비활성화됨(enabled: false) — 호스트 플러그인 설정에서 다시 켜면 실행됩니다.',
  ],
  statusRejected: ['Blocked', '차단됨'],
  statusFailed: ['Failed', '오류'],
  statusPending: ['Pending', '대기 중'],
  trustApproved: ['Trusted', '신뢰 승인됨'],
  trustUnapproved: ['Approval required', '승인 필요'],
  trustRestricted: ['Restricted', '제한 모드'],
  capRenderer: ['Renderer', '렌더러 UI'],
  capMainHook: ['Main Hook', '메인 훅'],
  capSettings: ['Settings', '설정 브리지'],
  capConfig: ['Config', '구성 브리지'],
  remoteToggleLabel: ['Show on Remote Web', '원격 웹 표시'],
  remoteToggleOn: ['Included', '표시함'],
  remoteToggleOff: ['Hidden', '숨김'],
  remoteReasonDesktopOnly: ['Desktop only', '데스크톱 전용'],
  remoteReasonConfigBridge: ['Local config bridge only', '로컬 설정 브리지 전용'],
  remoteReasonDisabled: ['Disabled in config.json', 'config.json에서 비활성화됨'],
  remoteReasonDisabledConfig: ['Disabled in config.json', 'config.json에서 비활성화됨'],
  remoteReasonTrustRequired: ['Trust approval required', '신뢰 승인 필요'],
  remoteReasonUnsupported: ['Not supported on Remote Web', '원격 웹 미지원'],
  remoteReasonUnconfigured: ['Remote Web unavailable', '원격 프로필 미구성'],
  syncTitleUpToDate: ['Remote Web bundle is synchronized', '원격 웹 번들이 최신 상태입니다'],
  syncTitleNeedsRebuild: ['Remote Web bundle needs rebuild', '원격 웹 번들 재빌드가 필요합니다'],
  syncTitleNotBuilt: ['Remote Web bundle has not been built yet', '원격 웹 번들이 아직 생성되지 않았습니다'],
  syncDescUpToDate: [
    'Your Remote Web settings match the latest bundle. For zero-PC access from any network (LTE/5G/other devices), install each addon’s public HTTPS .user.js release, or copy this single .user.js file via cloud drive/messenger once.',
    '현재 선택한 원격 웹 표시 설정이 최신 번들과 일치합니다. 외부 네트워크(LTE/5G·타 기기)에서 PC 없이 쓰려면 각 애드온의 공개 HTTPS .user.js 릴리스를 1클릭 설치하거나, 빌드된 .user.js 파일 1개를 클라우드·메신저로 옮겨 한 번만 가져오세요.',
  ],
  syncDescNeedsRebuild: [
    'Visibility preferences are saved. Run the command below to rebuild the portable Remote Web Userscript, @require host library, and secondary extension.',
    '변경된 원격 웹 표시 설정은 즉시 저장되었습니다. 아래 명령으로 휴대용 Remote Web Userscript, @require 호스트 라이브러리 및 보조 확장을 재빌드하세요.',
  ],
  syncDescNotBuilt: [
    'Run the command below to generate the portable Remote Web Userscript, @require host library, and secondary browser extension.',
    '아래 명령을 실행하면 선택한 애드온이 포함된 휴대용 Remote Web Userscript, @require 호스트 라이브러리 및 보조 브라우저 확장을 생성합니다.',
  ],
  copyCommand: ['Copy command', '명령 복사'],
  rebuildNow: ['Rebuild Bundle Now', '지금 원격 번들 빌드'],
  rebuilding: ['Rebuilding...', '빌드 중...'],
  rebuildSuccess: ['Rebuilt Remote Web bundle.', '원격 웹 번들을 최신 상태로 다시 빌드했습니다.'],
  rebuildError: ['Failed to rebuild Remote Web bundle.', '원격 웹 번들 빌드에 실패했습니다.'],
  rebuildUnavailableCliMissing: [
    'In-app rebuild is disabled because the Extenra CLI path recorded in host-cli.json was not found (folder moved or removed). Run node ./bin/addon-host.js --upgrade once from your current Extenra folder, then refresh.',
    '인앱 재빌드가 비활성화되었습니다: host-cli.json에 기록된 Extenra CLI 경로를 찾을 수 없습니다(폴더 이동·삭제). 현재 Extenra 폴더에서 node ./bin/addon-host.js --upgrade 를 1회 실행한 뒤 새로고침하면 다시 활성화됩니다.',
  ],
  rebuildUnavailableGeneric: [
    'In-app rebuild is disabled because the local Extenra CLI was not found. Run node ./bin/addon-host.js --upgrade from your Extenra folder or install addon-host / extenra on PATH, then refresh.',
    '인앱 재빌드가 비활성화되었습니다: 로컬 Extenra CLI를 찾을 수 없습니다. Extenra 폴더에서 node ./bin/addon-host.js --upgrade 를 실행하거나 addon-host / extenra CLI를 PATH에 설치한 뒤 새로고침하세요.',
  ],
  bridgeTitle: ['Remote Host Bridge', '원격 호스트 브리지 (통합 원격 연결)'],
  bridgeDesc: [
    'Enable a single authenticated bridge on this desktop host so Remote Web connects ONCE via Pairing Code and runs all plugins (settings, config, local sidecars) without per-plugin URL/token setup.',
    '네이티브 호스트에서 인증된 단일 브리지 서버를 열면, 원격 웹의 Addons → Host Bridge 탭에서 페어링 코드 한 번만 연결해 모든 플러그인(설정·구성·로컬 사이드카)을 개별 URL/토큰 입력 없이 바로 사용할 수 있습니다.',
  ],
  bridgeToggleLabel: ['Enable Bridge Server', '원격 브리지 서버 켜기'],
  bridgeStatusRunning: ['Running', '실행 중'],
  bridgeStatusStopped: ['Stopped', '중지됨'],
  bridgePortLabel: ['Port', '포트'],
  bridgeBindLabel: ['Bind Address', '바인드 주소'],
  bridgeBindLocal: ['Local PC only (127.0.0.1)', '이 PC 전용 (127.0.0.1)'],
  bridgeBindAll: ['LAN / Reverse Proxy (0.0.0.0)', 'LAN / 터널·프록시 허용 (0.0.0.0)'],
  bridgePublicUrlLabel: [
    'Public HTTPS URL (optional, for tunnel/proxy)',
    '외부 공개 HTTPS 주소 (선택 · Cloudflare Tunnel/프록시 사용 시)',
  ],
  bridgePublicUrlPlaceholder: ['https://host-bridge.example.com', 'https://host-bridge.example.com'],
  bridgeSave: ['Save Bridge Settings', '브리지 설정 저장'],
  bridgeSaving: ['Saving...', '저장 중...'],
  bridgeSaved: ['Saved Remote Host Bridge settings.', '원격 호스트 브리지 설정을 저장했습니다.'],
  bridgeSaveError: ['Failed to update Remote Host Bridge.', '원격 호스트 브리지 설정 저장에 실패했습니다.'],
  bridgePairingLabel: [
    '1-Line Pairing Code (paste in Remote Web -> Addons -> Host Bridge)',
    '페어링 코드 (원격 웹 Addons → Host Bridge 탭에 붙여넣기)',
  ],
  bridgeCopyPairing: ['Copy Pairing Code', '페어링 코드 복사'],
  bridgeCopyBundleUrl: ['Copy Auto-Update Install URL', '모바일 자동 업데이트 URL 복사'],
  bridgeBundleHint: [
    'Open the auto-update URL once in your mobile browser (Violentmonkey/Tampermonkey) so updates install automatically whenever this PC rebuilds the bundle.',
    '모바일 브라우저(Violentmonkey 등) 주소창에 자동 업데이트 URL을 1회 열어 설치하면 PC 번들이 갱신될 때 자동으로 업데이트됩니다.',
  ],
  bridgeRotateToken: ['Rotate Token', '토큰 재발급'],
  bridgeTokenRotated: [
    'Rotated Remote Host Bridge token. Re-pair Remote Web.',
    '원격 호스트 브리지 토큰을 재발급했습니다. 원격 웹을 다시 페어링하세요.',
  ],
  copyServeCommand: ['Copy same-Wi-Fi QR command', '같은 Wi-Fi QR 복사 명령'],
  copyExtensionPath: ['Copy extension path', '확장 경로 복사'],
  copyUserscriptPath: ['Copy userscript path', 'Userscript 경로 복사'],
  copyBookmarklet: ['Copy bookmarklet', '북마클릿 복사'],
  userscriptGuide: [
    'Universal setup (works anywhere): Install public HTTPS addon .user.js releases (auto-updating, multi-addon coexistence), OR transfer the built .user.js file once via cloud/messenger and import it in Userscripts (iOS/iPadOS Safari) or Violentmonkey/Tampermonkey (Android Firefox / Desktop). Once imported, no PC or LAN is needed. (Optional: same-Wi-Fi QR helper only works on the same local network with firewall open; desktop Chrome/Edge fallback: chrome://extensions.)',
    '범용 설치(어디서나 동작): 공개 HTTPS 애드온 .user.js(다중 애드온 자동 공존·자동 업데이트)를 설치하거나, 빌드된 .user.js 파일 1개를 클라우드/메신저로 옮겨 iOS Safari(Userscripts)·Android Firefox/데스크톱(Violentmonkey/Tampermonkey)에 한 번만 가져오세요. 설치 후에는 PC나 사설 IP가 필요 없습니다. (보조: 같은 Wi-Fi QR 명령은 동일 네트워크·방화벽 개방 시에만 동작 / 데스크톱 Chrome·Edge: chrome://extensions.)',
  ],
  extensionGuide: [
    'Browser setup: Open chrome://extensions (Edge supported) -> Enable Developer mode -> Load unpacked -> select the copied folder path. After future rebuilds, click Reload on the extension card.',
    '브라우저 적용: chrome://extensions 열기(Edge 동일) → 개발자 모드 켜기 → 압축해제된 확장 프로그램 로드 → 복사한 확장 폴더 선택. 재빌드 후에는 확장 카드의 새로고침(↻)만 누르면 됩니다.',
  ],
  copied: ['Copied', '복사됨'],
  copyFailed: ['Copy failed', '복사 실패'],
  loadError: ['Failed to load addon host status.', '애드온 호스트 상태를 불러오지 못했습니다.'],
  saveError: ['Failed to save Remote Web preference.', '원격 웹 표시 설정 저장에 실패했습니다.'],
  loading: ['Loading addon status...', '애드온 상태를 불러오는 중...'],
  remotePrefsSaved: ['Saved Remote Web preference.', '원격 웹 표시 설정을 저장했습니다.'],
  langSwitchAria: ['Addon Manager language', '애드온 관리 언어'],
  langKo: ['한국어', '한국어'],
  langEn: ['EN', 'EN'],
  approveTrust: ['Approve Trust', '신뢰 승인'],
  approvingTrust: ['Approving...', '승인 중...'],
  confirmApproveTrust: ['Confirm & Activate', '승인 확정 및 실행'],
  cancel: ['Cancel', '취소'],
  revokeTrust: ['Revoke', '승인 해제'],
  revokingTrust: ['Revoking...', '해제 중...'],
  confirmRevokeTrust: ['Confirm Revoke', '해제 확정'],
  trustConfirmTitleNew: [
    'Review SHA-256 digest and confirm approval to activate immediately:',
    '이 신뢰 애드온의 SHA-256 무결성을 확인한 뒤 승인 확정을 눌러 즉시 실행하세요:',
  ],
  trustConfirmTitleChanged: [
    'Bundle updated since last approval — review new SHA-256 to activate:',
    '이전 승인 이후 번들이 변경되었습니다 — 새 SHA-256을 확인한 뒤 재승인하세요:',
  ],
  trustConfirmShaLabel: ['Bundle SHA-256', '번들 SHA-256'],
  trustConfirmMainHookShaLabel: ['Main Hook Bundle SHA-256', '메인 훅 번들 SHA-256'],
  trustConfirmMainHookWarning: [
    'This addon includes a Main Process Node.js hook (`mainHookScript`). Verify both digests carefully before confirming.',
    '이 애드온에는 메인 프로세스 Node.js 훅(`mainHookScript`)이 포함되어 있습니다. 두 무결성 해시를 모두 확인한 뒤 승인하세요.',
  ],
  trustApprovedSuccess: ['Approved and activated addon.', '애드온 신뢰 승인을 완료하고 즉시 활성화했습니다.'],
  trustApproveError: ['Failed to approve addon trust.', '애드온 신뢰 승인에 실패했습니다.'],
  trustRevokedSuccess: ['Revoked addon trust approval.', '애드온 신뢰 승인을 해제했습니다.'],
  trustRevokeError: ['Failed to revoke addon trust.', '애드온 신뢰 승인 해제에 실패했습니다.'],
  githubInstallTitle: ['Install Addon from GitHub', 'GitHub 주소로 애드온 설치'],
  githubInstallDesc: [
    'Enter an Extenra-compatible GitHub repository URL to validate its manifest and install automatically.',
    'Extenra 호환 매니페스트(addon-manifest*.json)가 있는 GitHub 저장소 주소를 입력하면 자동으로 검증·설치합니다.',
  ],
  githubInstallPlaceholder: ['https://github.com/owner/repo', 'https://github.com/owner/repo'],
  githubInstallBtn: ['Install', '설치'],
  githubInstalling: ['Installing...', '설치 중...'],
  githubInstallEmpty: ['Enter a GitHub repository URL.', 'GitHub 저장소 주소를 입력하세요.'],
  githubInstallSuccessActive: ['Installed and activated addon.', 'GitHub에서 애드온을 설치하고 즉시 활성화했습니다.'],
  githubInstallSuccessNeedsTrust: [
    'Installed addon. Review SHA-256 below and click Confirm & Activate to run it.',
    'GitHub에서 애드온을 설치했습니다. 아래 SHA-256을 확인한 뒤 승인 확정을 눌러 실행하세요.',
  ],
  githubInstallError: ['Failed to install addon from GitHub.', 'GitHub에서 애드온을 설치하지 못했습니다.'],
  errInvalidGithubUrl: ['Invalid GitHub repository URL.', '올바른 GitHub 저장소 주소가 아닙니다.'],
  errNotExtenraPlugin: [
    'Repository does not contain a valid Extenra manifest.',
    '저장소에 유효한 Extenra 매니페스트(addon-manifest*.json)가 없습니다.',
  ],
  errPrebuiltMissing: [
    'Prebuilt addon bundle is missing from repository and release assets.',
    '저장소와 릴리즈 에셋에 빌드된 애드온 번들이 없습니다.',
  ],
  errGithubNotFound: ['GitHub repository or tag was not found.', 'GitHub 저장소 또는 태그를 찾을 수 없습니다.'],
  errHostVersionOld: ['Installed Extenra host version is older than required.', '현재 Extenra 호스트 버전이 요구 버전보다 낮습니다.'],
  errSlotConflict: ['Addon UI slot conflicts with an installed addon.', '설치된 다른 애드온과 UI 슬롯이 충돌합니다.'],
  errTrustShaChanged: [
    'Bundle digest changed on disk before confirmation — refreshed latest digest.',
    '승인 확인 중 디스크 번들이 변경되어 최신 해시로 다시 불러왔습니다.',
  ],
  errTrustMainHookShaChanged: [
    'Main Hook bundle digest changed on disk before confirmation — refreshed latest digest.',
    '승인 확인 중 메인 훅 번들이 변경되어 최신 해시로 다시 불러왔습니다.',
  ],
  errPluginAlreadyInstalled: [
    'Plugin is already installed. Use Update plugin instead of new repository install.',
    '이미 설치된 플러그인입니다. 신규 설치 대신 해당 애드온의 업데이트 버튼을 사용하세요.',
  ],
  errPluginSourceConflict: [
    'Blocked: repository conflicts with the source already bound to this pluginId.',
    '차단됨: 기존 플러그인에 바인딩된 GitHub 저장소와 일치하지 않습니다.',
  ],
  errPluginSyncLockBusy: [
    'Another installation or update for this plugin is currently in progress. Please try again shortly.',
    '이 플러그인에 대한 다른 설치 또는 업데이트 작업이 진행 중입니다. 잠시 후 다시 시도하세요.',
  ],
  errUpdatePermissionExpansion: [
    'Blocked automatic update: manifest requests expanded permissions that require manual host installation review.',
    '자동 업데이트 차단됨: 새 버전이 추가 권한을 요청하여 호스트의 수동 검토가 필요합니다.',
  ],
  errUntrustedSource: [
    'Blocked: repository is not in your Trusted Asset Sources allowlist.',
    '차단됨: 신뢰 가능한 자산 소스 허용 목록에 없는 GitHub 저장소입니다.',
  ],
  errUntrustedHostSource: [
    'Blocked: host update source does not match trusted Extenra source.',
    '차단됨: Extenra 호스트 신뢰 소스와 일치하지 않습니다.',
  ],
  errUntrustedNoRelease: [
    'Blocked: repository has no immutable published GitHub Release.',
    '차단됨: 게시된 정식 GitHub Release가 없어 설치·업데이트할 수 없습니다.',
  ],
  errUntrustedDraft: [
    'Blocked: draft GitHub Releases cannot be installed or updated.',
    '차단됨: Draft(임시) GitHub Release는 사용할 수 없습니다.',
  ],
  errUntrustedPrerelease: [
    'Blocked: prerelease updates are disabled in Trusted Asset Sources policy.',
    '차단됨: 신뢰 소스 정책에서 사전 릴리즈(Prerelease)가 비활성화되어 있습니다.',
  ],
  errAssetDigestMismatch: [
    'Blocked: downloaded asset SHA-256 digest does not match GitHub release digest.',
    '차단됨: 다운로드한 자산의 SHA-256 해시가 릴리즈 다이제스트와 일치하지 않습니다.',
  ],
  errAssetChecksumMismatch: [
    'Blocked: downloaded asset checksum does not match SHA256SUMS.',
    '차단됨: 다운로드한 자산이 SHA256SUMS.txt 체크섬과 일치하지 않습니다.',
  ],
  errAssetChecksumMissing: [
    'Blocked: required release checksum entry is missing.',
    '차단됨: 필수 체크섬(SHA256SUMS.txt) 항목이 누락되었습니다.',
  ],
  errAssetSigMissing: [
    'Blocked: required Ed25519 release signature (.sig) is missing.',
    '차단됨: 필수 Ed25519 릴리즈 서명(.sig) 파일이 없습니다.',
  ],
  errAssetSigInvalid: [
    'Blocked: Ed25519 release signature verification failed.',
    '차단됨: Ed25519 릴리즈 서명 검증에 실패했습니다.',
  ],
  errPublicKeyMissing: [
    'Blocked: Ed25519 public key is missing for signed release verification.',
    '차단됨: 서명 검증에 필요한 Ed25519 공개 키가 설정되지 않았습니다.',
  ],
  errInvalidPublicKey: [
    'Invalid Ed25519 public key PEM format.',
    '올바른 Ed25519 공개 키(PEM) 형식이 아닙니다.',
  ],
  errManifestIntegrity: [
    'Blocked: plugin bundle SHA-256 does not match manifest integrity pin.',
    '차단됨: 플러그인 번들 SHA-256이 매니페스트 무결성 해시와 일치하지 않습니다.',
  ],
  errRuntimeIntegrity: [
    'Blocked: staged Extenra runtime bundle failed integrity verification.',
    '차단됨: Extenra 런타임 번들 무결성 검증에 실패했습니다.',
  ],
  errUpdateDowngrade: [
    'Update skipped: target version is not newer than currently installed version.',
    '업데이트 차단됨: 현재 설치된 버전보다 높지 않은 버전(동일 또는 다운그레이드)입니다.',
  ],
  errUpdatePluginIdMismatch: [
    'Blocked: release manifest pluginId does not match target plugin.',
    '차단됨: 릴리즈 매니페스트의 pluginId가 대상 플러그인과 일치하지 않습니다.',
  ],
  errUpdateSourceUnbound: [
    'No trusted GitHub repository is linked to this plugin yet.',
    '이 플러그인에 연결된 신뢰 GitHub 저장소가 아직 없습니다.',
  ],
  errInvalidGithubOwner: ['Invalid GitHub owner or organization name.', '올바른 GitHub 소유자/조직 이름이 아닙니다.'],
  updateCardTitle: ['Extenra Framework Updates', 'Extenra 프레임워크 자동 업데이트'],
  checkUpdatesBtn: ['Check for Updates', '업데이트 확인'],
  checkingUpdatesBtn: ['Checking...', '확인 중...'],
  updateHostBtn: ['Update Extenra', 'Extenra 업데이트'],
  updatingHostBtn: ['Updating Extenra...', '업데이트 적용 중...'],
  autoUpdateToggle: ['Automatic background check', '백그라운드 자동 확인'],
  hostUpToDateLabel: ['Up to date', '최신 버전'],
  hostUpdateAvailLabel: ['Update available', '업데이트 가능'],
  hostRestartBannerPrefix: [
    'Restart the host app once to activate staged Extenra',
    'Extenra 새 버전 적용 준비 완료 — 호스트 앱을 1회 재시작하면 활성화됩니다:',
  ],
  lastCheckedPrefix: ['Last checked', '마지막 확인'],
  neverChecked: ['Never checked', '미확인'],
  updatesCheckedFlash: ['Checked trusted Extenra & plugin updates.', '신뢰 소스를 기준으로 Extenra 및 플러그인 업데이트를 확인했습니다.'],
  updatesCheckError: ['Failed to check for updates.', '업데이트 확인에 실패했습니다.'],
  hostUpdateSuccess: ['Staged Extenra update. Restart the host app to apply.', 'Extenra 업데이트를 안전하게 스테이징했습니다. 호스트 앱 재시작 후 적용됩니다.'],
  hostUpdateError: ['Failed to update Extenra.', 'Extenra 자체 업데이트에 실패했습니다.'],
  trustedSourcesToggle: ['Trusted Asset Sources', '신뢰 가능한 자산 소스 관리'],
  trustedSourcesDesc: [
    'New installs and updates only accept immutable GitHub Releases from allowlisted owners/repos with SHA-256 (and optional Ed25519) verification.',
    '신규 설치와 업데이트 모두 아래 허용 목록의 GitHub 정식 릴리즈 + SHA-256(선택적 Ed25519 서명) 검증을 통과한 자산만 허용합니다.',
  ],
  trustedOwnersLabel: ['Trusted GitHub Owners', '신뢰 GitHub 소유자'],
  trustedReposLabel: ['Pinned Repositories', '핀 고정 저장소 (Ed25519 서명 지원)'],
  addOwnerPlaceholder: ['GitHub owner (e.g. jaeseongs95)', 'GitHub 소유자 (예: jaeseongs95)'],
  addOwnerBtn: ['Add Owner', '소유자 추가'],
  addRepoPlaceholder: ['owner/repo', 'owner/repo'],
  addRepoPemPlaceholder: ['Optional Ed25519 public key PEM', '선택: Ed25519 공개 키 (PEM)'],
  addRepoBtn: ['Add Repo', '저장소 추가'],
  removeSourceBtn: ['Remove', '제거'],
  trustedSourcesSaved: ['Updated Trusted Asset Sources policy.', '신뢰 가능한 자산 소스 정책을 저장했습니다.'],
  trustedSourcesError: ['Failed to update Trusted Asset Sources policy.', '신뢰 소스 정책 업데이트에 실패했습니다.'],
  updateAddonBtn: ['Update', '업데이트'],
  updatingAddonBtn: ['Updating...', '업데이트 중...'],
  bindSourceBtn: ['Link GitHub', '소스 연결'],
  bindSourceSaveBtn: ['Bind Source', '연결 저장'],
  bindSourcePlaceholder: ['owner/repo or https://github.com/owner/repo', 'owner/repo 또는 GitHub 주소'],
  boundSourcePrefix: ['Source', '소스'],
  pluginUpdateSuccess: ['Updated and activated plugin.', '플러그인을 신뢰 검증 후 최신 버전으로 업데이트했습니다.'],
  pluginUpdateNeedsTrust: [
    'Updated plugin files. Review new SHA-256 below and click Confirm & Activate.',
    '플러그인 파일을 업데이트했습니다. 아래 새 SHA-256을 확인한 뒤 승인 확정을 눌러 실행하세요.',
  ],
  pluginUpdateError: ['Failed to update plugin.', '플러그인 업데이트에 실패했습니다.'],
  sourceBoundSuccess: ['Linked trusted update source for plugin.', '플러그인의 신뢰 업데이트 소스를 연결했습니다.'],
  sourceBindError: ['Failed to link update source.', '업데이트 소스 연결에 실패했습니다.'],
});

function buildLocaleCopy(index) {
  const out = {};
  const keys = _ObjectKeys(COPY_PAIRS);
  for (let i = 0; i < keys.length; i += 1) {
    const k = keys[i];
    out[k] = COPY_PAIRS[k][index];
  }
  return _ObjectFreeze(out);
}

const COPY = _ObjectFreeze({
  en: buildLocaleCopy(0),
  ko: buildLocaleCopy(1),
});

const PANEL_CSS = `
:host {
  display: block;
  width: 100%;
  height: 100%;
  box-sizing: border-box;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Noto Sans KR", sans-serif;
  color: #f1f5f9;
  --surface-bg: transparent;
  --card-bg: rgba(255, 255, 255, 0.035);
  --card-bg-hover: rgba(255, 255, 255, 0.055);
  --card-border: rgba(255, 255, 255, 0.09);
  --text-primary: #f1f5f9;
  --text-secondary: #94a3b8;
  --text-muted: #64748b;
  --accent: #38bdf8;
  --accent-strong: #0284c7;
  --ok-bg: rgba(34, 197, 94, 0.14);
  --ok-fg: #4ade80;
  --ok-border: rgba(34, 197, 94, 0.3);
  --warn-bg: rgba(245, 158, 11, 0.14);
  --warn-fg: #fbbf24;
  --warn-border: rgba(245, 158, 11, 0.32);
  --err-bg: rgba(239, 68, 68, 0.14);
  --err-fg: #f87171;
  --err-border: rgba(239, 68, 68, 0.3);
  --chip-bg: rgba(148, 163, 184, 0.12);
  --chip-fg: #cbd5e1;
  --switch-off: rgba(148, 163, 184, 0.28);
  --switch-on: #22c55e;
  --focus-ring: #38bdf8;
}

@media (prefers-color-scheme: light) {
  :host([data-theme="light"]) {
    color: #0f172a;
    --card-bg: rgba(15, 23, 42, 0.03);
    --card-bg-hover: rgba(15, 23, 42, 0.055);
    --card-border: rgba(15, 23, 42, 0.12);
    --text-primary: #0f172a;
    --text-secondary: #475569;
    --text-muted: #64748b;
    --ok-bg: rgba(22, 163, 74, 0.12);
    --ok-fg: #15803d;
    --ok-border: rgba(22, 163, 74, 0.28);
    --warn-bg: rgba(217, 119, 6, 0.12);
    --warn-fg: #b45309;
    --warn-border: rgba(217, 119, 6, 0.3);
    --err-bg: rgba(220, 38, 38, 0.12);
    --err-fg: #b91c1c;
    --err-border: rgba(220, 38, 38, 0.28);
    --chip-bg: rgba(15, 23, 42, 0.07);
    --chip-fg: #334155;
    --switch-off: rgba(100, 116, 139, 0.35);
    --switch-on: #16a34a;
  }
}

* {
  box-sizing: border-box;
}

.ah-root {
  display: flex;
  flex-direction: column;
  gap: 18px;
  padding: 24px 32px 28px 28px;
  max-width: 840px;
  color: var(--text-primary);
  overflow-y: auto;
  height: 100%;
  scrollbar-width: thin;
  scrollbar-color: rgba(148, 163, 184, 0.28) transparent;
}

.ah-root::-webkit-scrollbar {
  width: 8px;
}

.ah-root::-webkit-scrollbar-track {
  background: transparent;
}

.ah-root::-webkit-scrollbar-thumb {
  background: rgba(148, 163, 184, 0.25);
  border-radius: 999px;
}

.ah-root::-webkit-scrollbar-thumb:hover {
  background: rgba(148, 163, 184, 0.4);
}

.ah-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  padding-right: 36px;
  flex-wrap: wrap;
}

.ah-title-wrap {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  flex: 1 1 320px;
}

.ah-title {
  margin: 0;
  font-size: 20px;
  font-weight: 600;
  line-height: 1.3;
  letter-spacing: -0.01em;
  color: var(--text-primary);
}

.ah-subtitle {
  margin: 0;
  font-size: 13px;
  line-height: 1.5;
  color: var(--text-secondary);
}

.ah-header-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.ah-meta-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 10px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 500;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  background: var(--chip-bg);
  color: var(--chip-fg);
  border: 1px solid var(--card-border);
}

.ah-lang-switch {
  display: inline-flex;
  align-items: center;
  padding: 2px;
  border-radius: 8px;
  border: 1px solid var(--card-border);
  background: var(--card-bg);
  gap: 2px;
}

.ah-lang-btn {
  appearance: none;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--text-secondary);
  font-size: 11.5px;
  font-weight: 500;
  padding: 4px 8px;
  cursor: pointer;
  line-height: 1.2;
  transition: background-color 120ms ease, color 120ms ease;
}

.ah-lang-btn:hover {
  color: var(--text-primary);
}

.ah-lang-btn[aria-pressed="true"] {
  background: var(--accent-strong);
  color: #ffffff;
  font-weight: 600;
}

.ah-lang-btn:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: 1px;
}

.ah-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 6px 12px;
  border-radius: 8px;
  border: 1px solid var(--card-border);
  background: var(--card-bg);
  color: var(--text-primary);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  transition: background-color 140ms ease, border-color 140ms ease, opacity 140ms ease;
}

.ah-btn:hover:not(:disabled) {
  background: var(--card-bg-hover);
  border-color: rgba(148, 163, 184, 0.32);
}

.ah-btn:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: 2px;
}

.ah-btn:disabled {
  opacity: 0.55;
  cursor: default;
}

.ah-btn-primary {
  background: rgba(56, 189, 248, 0.16);
  border-color: rgba(56, 189, 248, 0.35);
  color: #7dd3fc;
}

.ah-btn-primary:hover:not(:disabled) {
  background: rgba(56, 189, 248, 0.24);
  border-color: rgba(56, 189, 248, 0.5);
}

.ah-btn-warn {
  background: var(--warn-bg);
  border-color: var(--warn-border);
  color: var(--warn-fg);
}

.ah-btn-warn:hover:not(:disabled) {
  background: rgba(245, 158, 11, 0.22);
}

.ah-btn-danger {
  background: var(--err-bg);
  border-color: var(--err-border);
  color: var(--err-fg);
}

.ah-btn-danger:hover:not(:disabled) {
  background: rgba(239, 68, 68, 0.22);
}

.ah-install-card {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 14px 16px;
  border-radius: 12px;
  background: var(--card-bg);
  border: 1px solid var(--card-border);
}

.ah-install-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.ah-install-row .ah-input {
  flex: 1 1 260px;
  min-width: 0;
}

.ah-trust-confirm {
  flex: 1 0 100%;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  border-radius: 10px;
  background: var(--warn-bg);
  border: 1px solid var(--warn-border);
}

.ah-trust-confirm--revoke {
  background: var(--err-bg);
  border-color: var(--err-border);
}

.ah-trust-confirm-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-primary);
}

.ah-trust-sha {
  font-size: 11px;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  color: var(--text-secondary);
  word-break: break-all;
  user-select: all;
}

.ah-trust-confirm-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.ah-summary-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
}

@media (max-width: 640px) {
  .ah-summary-grid {
    grid-template-columns: 1fr;
  }
}

.ah-stat-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 14px 16px;
  border-radius: 12px;
  background: var(--card-bg);
  border: 1px solid var(--card-border);
}

.ah-stat-label {
  font-size: 12px;
  font-weight: 500;
  color: var(--text-secondary);
}

.ah-stat-value-row {
  display: flex;
  align-items: baseline;
  gap: 8px;
}

.ah-stat-value {
  font-size: 22px;
  font-weight: 700;
  line-height: 1.2;
  color: var(--text-primary);
}

.ah-stat-value--ok {
  color: var(--ok-fg);
}

.ah-stat-value--warn {
  color: var(--warn-fg);
}

.ah-stat-sub {
  font-size: 11px;
  color: var(--text-muted);
}

.ah-banner {
  padding: 10px 14px;
  border-radius: 10px;
  font-size: 12.5px;
  line-height: 1.45;
  border: 1px solid var(--card-border);
}

.ah-banner--error {
  background: var(--err-bg);
  border-color: var(--err-border);
  color: var(--err-fg);
}

.ah-banner--ok {
  background: var(--ok-bg);
  border-color: var(--ok-border);
  color: var(--ok-fg);
}

.ah-section-title {
  margin: 0;
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.03em;
  text-transform: uppercase;
  color: var(--text-secondary);
}

.ah-addon-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.ah-addon-card {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 14px 16px;
  padding: 14px 16px;
  border-radius: 12px;
  background: var(--card-bg);
  border: 1px solid var(--card-border);
  transition: border-color 140ms ease, background-color 140ms ease;
}

.ah-addon-card:hover {
  background: var(--card-bg-hover);
  border-color: rgba(148, 163, 184, 0.22);
}

.ah-addon-main {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
  flex: 1 1 280px;
}

.ah-addon-top {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.ah-addon-name {
  font-size: 14px;
  font-weight: 600;
  color: var(--text-primary);
}

.ah-addon-ver {
  font-size: 11px;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  color: var(--text-secondary);
  background: var(--chip-bg);
  padding: 2px 7px;
  border-radius: 6px;
}

.ah-addon-id {
  font-size: 11.5px;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  color: var(--text-muted);
}

.ah-badge-row {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.ah-badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 500;
  line-height: 1.5;
  border: 1px solid transparent;
}

.ah-badge-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
}

.ah-badge--ok {
  background: var(--ok-bg);
  color: var(--ok-fg);
  border-color: var(--ok-border);
}

.ah-badge--warn {
  background: var(--warn-bg);
  color: var(--warn-fg);
  border-color: var(--warn-border);
}

.ah-badge--err {
  background: var(--err-bg);
  color: var(--err-fg);
  border-color: var(--err-border);
}

.ah-badge--neutral {
  background: var(--chip-bg);
  color: var(--chip-fg);
  border-color: var(--card-border);
}

.ah-addon-control {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 8px;
  flex: 0 0 auto;
}

.ah-addon-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
  flex-wrap: wrap;
}

.ah-plugin-pages-bar {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.ah-toggle-row {
  display: flex;
  align-items: center;
  gap: 10px;
}

.ah-toggle-label {
  font-size: 12px;
  font-weight: 500;
  color: var(--text-secondary);
  white-space: nowrap;
}

.ah-switch {
  position: relative;
  display: inline-flex;
  align-items: center;
  width: 40px;
  height: 22px;
  padding: 2px;
  border: none;
  border-radius: 999px;
  background: var(--switch-off);
  cursor: pointer;
  transition: background-color 150ms ease, opacity 150ms ease;
}

.ah-switch[aria-checked="true"] {
  background: var(--switch-on);
}

.ah-switch:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.ah-switch:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: 2px;
}

.ah-switch-thumb {
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: #ffffff;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.35);
  transform: translateX(0);
  transition: transform 150ms ease;
}

.ah-switch[aria-checked="true"] .ah-switch-thumb {
  transform: translateX(18px);
}

.ah-toggle-hint {
  font-size: 11px;
  color: var(--text-muted);
  text-align: right;
}

.ah-sync-card {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 16px 18px;
  border-radius: 12px;
  background: var(--card-bg);
  border: 1px solid var(--card-border);
}

.ah-sync-card--warn {
  background: rgba(245, 158, 11, 0.08);
  border-color: var(--warn-border);
}

.ah-sync-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.ah-sync-title {
  margin: 0;
  font-size: 13.5px;
  font-weight: 600;
  color: var(--text-primary);
}

.ah-sync-desc {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.5;
  color: var(--text-secondary);
}

.ah-cmd-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.ah-cmd-code {
  flex: 1 1 220px;
  min-width: 0;
  overflow-x: auto;
  white-space: nowrap;
  padding: 7px 11px;
  border-radius: 8px;
  font-size: 12px;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  background: rgba(0, 0, 0, 0.28);
  border: 1px solid var(--card-border);
  color: #e2e8f0;
  user-select: all;
}

.ah-delivery-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.ah-bridge-grid {
  display: grid;
  grid-template-columns: 110px 1fr;
  gap: 10px;
}

@media (max-width: 640px) {
  .ah-bridge-grid {
    grid-template-columns: 1fr;
  }
}

.ah-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.ah-field--full {
  grid-column: 1 / -1;
}

.ah-field-label {
  font-size: 11.5px;
  font-weight: 500;
  color: var(--text-secondary);
}

.ah-input,
.ah-select {
  width: 100%;
  padding: 7px 10px;
  border-radius: 8px;
  border: 1px solid var(--card-border);
  background: rgba(0, 0, 0, 0.25);
  color: var(--text-primary);
  font-size: 12px;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}

.ah-input:focus-visible,
.ah-select:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: 1px;
}

.ah-install-guide {
  margin: 0;
  padding: 8px 10px;
  border-radius: 8px;
  font-size: 11.5px;
  line-height: 1.5;
  color: var(--text-secondary);
  background: rgba(15, 23, 42, 0.42);
  border: 1px solid var(--card-border);
}

.ah-install-guide--warn {
  border-color: var(--warn-border);
  background: rgba(245, 158, 11, 0.12);
  color: var(--text-primary);
}

.ah-empty {
  padding: 28px 20px;
  border-radius: 12px;
  border: 1px dashed var(--card-border);
  text-align: center;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.ah-empty-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--text-primary);
}

.ah-empty-body {
  font-size: 12.5px;
  color: var(--text-secondary);
}

.ah-update-card {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 14px 16px;
  border-radius: 12px;
  background: var(--card-bg);
  border: 1px solid var(--card-border);
}

.ah-update-card--avail {
  border-color: var(--ok-border);
  background: rgba(16, 185, 129, 0.06);
}

.ah-update-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  font-size: 11.5px;
  color: var(--text-secondary);
}

.ah-trusted-sources {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin-top: 4px;
  padding-top: 10px;
  border-top: 1px solid var(--card-border);
}

.ah-source-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.ah-source-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 8px;
  border-radius: 999px;
  font-size: 11px;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  background: var(--chip-bg);
  color: var(--chip-fg);
  border: 1px solid var(--card-border);
}

.ah-source-chip-remove {
  border: none;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
  padding: 0 2px;
  font-size: 12px;
  line-height: 1;
}

.ah-source-chip-remove:hover {
  color: var(--err-fg);
}

.ah-bind-strip {
  flex: 1 0 100%;
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 6px;
  padding: 10px 12px;
  border-radius: 8px;
  background: rgba(15, 23, 42, 0.42);
  border: 1px solid var(--card-border);
}

@media (prefers-reduced-motion: reduce) {
  .ah-btn,
  .ah-lang-btn,
  .ah-addon-card,
  .ah-switch,
  .ah-switch-thumb {
    transition: none;
  }
}
`;

const INLINE_PLUGIN_PANE_CSS = `
:host {
  all: initial;
  display: block;
  width: 100%;
  height: 100%;
  box-sizing: border-box;
  font-family: var(--ag-font, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Noto Sans KR", sans-serif);
  color: var(--ag-text, #f0f6fc);
}
*, *::before, *::after {
  box-sizing: border-box;
}
.ag-inline-page {
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding: 24px 32px 28px 28px;
  max-width: 880px;
  height: 100%;
  overflow-y: auto;
  color: var(--ag-text, #f0f6fc);
}
.ag-inline-page--canvas {
  padding: 18px 28px 28px 28px;
  max-width: 1040px;
  gap: 12px;
}
.ag-inline-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding-right: 36px;
  flex-wrap: wrap;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--ag-border, rgba(255, 255, 255, 0.1));
}
.ag-inline-header--compact {
  justify-content: space-between;
  padding-bottom: 6px;
  border-bottom: none;
}
.ag-inline-header-actions {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  flex-shrink: 0;
}
.ag-inline-title {
  margin: 0;
  font-size: 20px;
  font-weight: 700;
  letter-spacing: -0.015em;
  color: var(--ag-text, #f0f6fc);
}
.ag-inline-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
  flex: 1 1 auto;
  min-height: 0;
}
`;

function normalizeText(value) {
  return String(value || '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function normalizeLang(value) {
  if (typeof value !== 'string') return null;
  const v = value.trim().toLowerCase();
  if (v === 'ko' || v.startsWith('ko-')) return 'ko';
  if (v === 'en' || v.startsWith('en-')) return 'en';
  return null;
}

function readStoredLanguage(win) {
  try {
    const storage = win && win.localStorage;
    if (storage && typeof storage.getItem === 'function') {
      return normalizeLang(storage.getItem(LANG_STORAGE_KEY));
    }
  } catch (_err) {}
  return null;
}

function writeStoredLanguage(win, lang) {
  try {
    const storage = win && win.localStorage;
    if (storage && typeof storage.setItem === 'function') {
      storage.setItem(LANG_STORAGE_KEY, lang);
      return true;
    }
  } catch (_err) {}
  return false;
}

function resolveLanguage(win, doc, overrideLang) {
  const explicit = normalizeLang(overrideLang);
  if (explicit) return explicit;
  const stored = readStoredLanguage(win);
  if (stored) return stored;
  try {
    const docLang =
      doc && doc.documentElement && doc.documentElement.lang
        ? normalizeLang(String(doc.documentElement.lang))
        : null;
    if (docLang) return docLang;
    const nav = win && win.navigator;
    const navLang = nav
      ? normalizeLang(nav.language || (Array.isArray(nav.languages) ? nav.languages[0] : ''))
      : null;
    if (navLang) return navLang;
  } catch (_err) {}
  return 'en';
}

function applyShieldAttributes(el, extraNoTranslateAttributes, setAttrFn) {
  if (!el) return;
  const setAttr = typeof setAttrFn === 'function'
    ? setAttrFn
    : (target, k, v) => {
        if (typeof target.setAttribute === 'function') target.setAttribute(k, v);
      };
  setAttr(el, IGNORE_ATTR, 'true');
  setAttr(el, NO_TRANSLATE_ATTR, 'true');
  setAttr(el, 'translate', 'no');
  if (Array.isArray(extraNoTranslateAttributes)) {
    for (let i = 0; i < extraNoTranslateAttributes.length; i += 1) {
      const attr = extraNoTranslateAttributes[i];
      if (typeof attr === 'string' && attr) {
        try {
          setAttr(el, attr, 'true');
        } catch (_e) {}
      }
    }
  }
}

function resolveActionErrorReason(reason, t) {
  switch (reason) {
    case 'ERR_INVALID_GITHUB_URL':
      return t.errInvalidGithubUrl;
    case 'ERR_GITHUB_NOT_EXTENRA_PLUGIN':
      return t.errNotExtenraPlugin;
    case 'ERR_PLUGIN_PREBUILT_BUNDLE_MISSING':
      return t.errPrebuiltMissing;
    case 'ERR_GITHUB_REPO_NOT_FOUND':
      return t.errGithubNotFound;
    case 'ERR_HOST_VERSION_TOO_OLD':
      return t.errHostVersionOld;
    case 'ERR_SLOT_CONFLICT':
      return t.errSlotConflict;
    case 'ERR_TRUST_SHA_CHANGED':
    case 'ERR_TRUST_RENDERER_SHA_REQUIRED':
      return t.errTrustShaChanged;
    case 'ERR_TRUST_MAIN_HOOK_SHA_CHANGED':
    case 'ERR_TRUST_MAIN_HOOK_SHA_REQUIRED':
      return t.errTrustMainHookShaChanged;
    case 'ERR_PLUGIN_ALREADY_INSTALLED':
      return t.errPluginAlreadyInstalled;
    case 'ERR_PLUGIN_SOURCE_CONFLICT':
      return t.errPluginSourceConflict;
    case 'ERR_PLUGIN_SYNC_LOCK_BUSY':
      return t.errPluginSyncLockBusy;
    case 'ERR_UPDATE_PERMISSION_EXPANSION_REQUIRES_USER':
      return t.errUpdatePermissionExpansion;
    case 'ERR_UNTRUSTED_ASSET_SOURCE':
      return t.errUntrustedSource;
    case 'ERR_UNTRUSTED_HOST_SOURCE':
      return t.errUntrustedHostSource;
    case 'ERR_UNTRUSTED_NO_RELEASE':
      return t.errUntrustedNoRelease;
    case 'ERR_UNTRUSTED_DRAFT_RELEASE':
      return t.errUntrustedDraft;
    case 'ERR_UNTRUSTED_PRERELEASE':
      return t.errUntrustedPrerelease;
    case 'ERR_ASSET_DIGEST_MISMATCH':
      return t.errAssetDigestMismatch;
    case 'ERR_ASSET_CHECKSUM_MISMATCH':
      return t.errAssetChecksumMismatch;
    case 'ERR_ASSET_CHECKSUM_MISSING':
      return t.errAssetChecksumMissing;
    case 'ERR_ASSET_SIGNATURE_MISSING':
      return t.errAssetSigMissing;
    case 'ERR_ASSET_SIGNATURE_INVALID':
      return t.errAssetSigInvalid;
    case 'ERR_TRUSTED_PUBLIC_KEY_MISSING':
      return t.errPublicKeyMissing;
    case 'ERR_INVALID_ED25519_PUBLIC_KEY':
      return t.errInvalidPublicKey;
    case 'ERR_MANIFEST_INTEGRITY_MISMATCH':
      return t.errManifestIntegrity;
    case 'ERR_RUNTIME_INTEGRITY_MISMATCH':
      return t.errRuntimeIntegrity;
    case 'ERR_UPDATE_DOWNGRADE_BLOCKED':
    case 'ERR_ALREADY_UP_TO_DATE':
      return t.errUpdateDowngrade;
    case 'ERR_UPDATE_PLUGIN_ID_MISMATCH':
      return t.errUpdatePluginIdMismatch;
    case 'ERR_UPDATE_SOURCE_UNBOUND':
      return t.errUpdateSourceUnbound;
    case 'ERR_INVALID_GITHUB_OWNER':
      return t.errInvalidGithubOwner;
    default:
      return reason || null;
  }
}

function resolveRemoteReasonLabel(reason, t) {
  switch (reason) {
    case 'ERR_UNSUPPORTED_HOST_CAPABILITY':
      return t.remoteReasonDesktopOnly;
    case 'ERR_REMOTE_REQUIRES_LOCAL_CONFIG_BRIDGE':
      return t.remoteReasonConfigBridge;
    case 'DISABLED_IN_CONFIG':
    case 'SKIPPED_DISABLED':
      return t.remoteReasonDisabled;
    case 'ERR_TRUST_POLICY_NOT_APPROVED':
    case 'ERR_TRUST_HASH_MISMATCH':
    case 'ERR_TRUST_POLICY_READ_FAILED':
      return t.remoteReasonTrustRequired;
    case 'ERR_REMOTE_PROFILE_UNCONFIGURED':
      return t.remoteReasonUnconfigured;
    default:
      return t.remoteReasonUnsupported;
  }
}

function buildDesktopStatusBadge(addon, t, createBadgeFn, setAttrFn) {
  if (addon.desktopStatus === 'active') {
    return createBadgeFn(t.statusActive, 'ok', true);
  }
  if (addon.desktopStatus === 'disabled') {
    const isConfigDisabled =
      !addon.desktopReason ||
      addon.desktopReason === 'SKIPPED_DISABLED' ||
      addon.desktopReason === 'DISABLED_IN_CONFIG';
    const badge = createBadgeFn(isConfigDisabled ? t.statusDisabledConfig : t.statusDisabled, 'neutral', true);
    if (isConfigDisabled) {
      setAttrFn(badge, 'title', t.statusDisabledConfigHint);
      setAttrFn(badge, 'data-ah-status-reason', addon.desktopReason || 'DISABLED_IN_CONFIG');
    }
    return badge;
  }
  if (addon.desktopStatus === 'rejected') {
    return createBadgeFn(t.statusRejected, 'err', true);
  }
  if (addon.desktopStatus === 'failed') {
    return createBadgeFn(t.statusFailed, 'err', true);
  }
  return createBadgeFn(t.statusPending, 'warn', true);
}

function hasVisibleBackground(el, win) {
  if (!el || !win || typeof win.getComputedStyle !== 'function') return false;
  try {
    const bg = String(win.getComputedStyle(el).backgroundColor || '').trim().toLowerCase();
    if (!bg || bg === 'transparent' || bg === 'rgba(0, 0, 0, 0)' || bg === 'rgba(0,0,0,0)') {
      return false;
    }
    return true;
  } catch (_err) {
    return false;
  }
}

function replaceLeafText(rootEl, nextText, doc, createElFn, appendFn) {
  if (!rootEl) return;
  const textNodes = [];
  function walk(node) {
    const list = node && node.childNodes ? node.childNodes : [];
    for (let i = 0; i < list.length; i += 1) {
      const ch = list[i];
      if (!ch) continue;
      if (ch.nodeType === 3) {
        if (String(ch.nodeValue !== undefined ? ch.nodeValue : ch.textContent || '').trim().length > 0) {
          textNodes.push(ch);
        }
      } else if (ch.nodeType === 1) {
        const tag = String(ch.tagName || '').toUpperCase();
        if (tag !== 'SVG' && tag !== 'STYLE' && tag !== 'SCRIPT') {
          walk(ch);
        }
      }
    }
  }
  walk(rootEl);
  if (textNodes.length > 0) {
    for (let i = 0; i < textNodes.length; i += 1) {
      const val = i === 0 ? nextText : '';
      if ('nodeValue' in textNodes[i]) {
        textNodes[i].nodeValue = val;
      } else {
        textNodes[i].textContent = val;
      }
    }
    return;
  }
  // If cloned item contains an SVG icon alongside empty text wrapper, preserve SVG; otherwise replace text cleanly
  const hasSvg = Boolean(rootEl.querySelector && rootEl.querySelector('svg'));
  if (hasSvg && (typeof createElFn === 'function' || (doc && typeof doc.createElement === 'function'))) {
    const span = typeof createElFn === 'function' ? createElFn('span') : doc.createElement('span');
    span.textContent = nextText;
    if (typeof appendFn === 'function') appendFn(rootEl, span);
    else rootEl.appendChild(span);
    return;
  }
  rootEl.textContent = nextText;
}

function setImportantStyle(el, prop, value) {
  if (!el || !el.style) return;
  if (typeof el.style.setProperty === 'function') {
    el.style.setProperty(prop, value, 'important');
  } else {
    const camel = prop.replace(/-([a-z])/g, (_m, ch) => ch.toUpperCase());
    el.style[camel] = value;
  }
}

function removeStyleProp(el, prop, restoreValue) {
  if (!el || !el.style) return;
  if (typeof el.style.removeProperty === 'function') {
    el.style.removeProperty(prop);
  }
  const camel = prop.replace(/-([a-z])/g, (_m, ch) => ch.toUpperCase());
  el.style[camel] = restoreValue || '';
}

/**
 * Creates the built-in Extenra Addon Manager settings modal/drawer UI controller.
 *
 * @param {Document} doc
 * @param {Window & typeof globalThis} win
 * @param {Record<string, unknown>} [opts={}]
 * @returns {Record<string, Function>}
 */
function createHostSettingsUi(doc, win, opts = {}) {
  const domPrims = MODULE_DOM_PRIMORDIALS.hasNativeDom ? MODULE_DOM_PRIMORDIALS : captureDomPrimordials(win);
  const hostBridge = opts.hostBridge || null;
  const settingsPageCoordinator = opts.settingsPageCoordinator || null;
  const themeAndI18n = opts.themeAndI18n || null;
  const settingsUiCfg = opts.settingsUi && typeof opts.settingsUi === 'object' ? opts.settingsUi : DEFAULT_SETTINGS_UI_CONFIG;
  const extraNoTranslateAttributes = Array.isArray(opts.extraNoTranslateAttributes) ? opts.extraNoTranslateAttributes : [];
  const excludeSelectorSet = new Set();
  for (const list of [opts.excludeAncestorSelectors, settingsUiCfg.excludeAncestorSelectors]) {
    if (!Array.isArray(list)) continue;
    for (let i = 0; i < list.length; i += 1) {
      if (typeof list[i] === 'string' && list[i].trim()) {
        excludeSelectorSet.add(list[i].trim());
      }
    }
  }
  const excludeSelectors = Array.from(excludeSelectorSet);
  const isInsideExcludedAncestor = (node) =>
    isInsideSelectorList(node, excludeSelectors, { getAttr: safeGetAttribute });
  const anchorGroups =
    Array.isArray(settingsUiCfg.anchorGroups) && settingsUiCfg.anchorGroups.length > 0
      ? settingsUiCfg.anchorGroups
      : DEFAULT_SETTINGS_UI_CONFIG.anchorGroups;

  let disposed = false;
  let started = false;
  let observer = null;
  let domReadyHandler = null;
  let mountTimer = null;

  let mountedListParent = null;
  let mountedOuterSidebar = null;
  let mountedContentPane = null;
  let mountedReferenceItem = null;
  let mountedLang = null;
  let userLangOverride = readStoredLanguage(win);
  let navElement = null;
  let navInactiveColor = '';
  let pluginNavElements = [];
  let unsubSettingsPages = null;
  let unsubInlineHost = null;
  let unsubLocale = null;
  let paneHostElement = null;
  let shadowRoot = null;
  let panelStyleEl = null;
  let panelRootEl = null;
  let pluginPaneHostElement = null;
  let pluginShadowRoot = null;
  let activePluginPageKey = null;
  let activePluginCloseFn = null;
  let lastActiveTheme = null;
  let isOpen = false;
  let isLoading = false;
  let lastState = null;
  let lastError = null;
  let flashMessage = null;
  let flashTimer = null;
  let pendingToggleIds = new Set();
  let pendingTrustIds = new Set();
  let confirmTrustPluginId = null;
  let confirmRevokePluginId = null;
  let githubRepoInput = '';
  let githubInstallBusy = false;
  let updateCheckBusy = false;
  let hostUpdateBusy = false;
  let pendingPluginUpdateIds = new Set();
  let trustedSourcesOpen = false;
  let trustedOwnerInput = '';
  let trustedRepoInput = '';
  let trustedRepoPemInput = '';
  let trustedSourcesBusy = false;
  let bindSourcePluginId = null;
  let bindSourceInput = '';
  let bindSourceBusy = false;
  let bridgeBusy = false;
  let rebuildBusy = false;
  let bridgeDraft = null;
  const savedChildDisplay = new WeakMap();
  const suppressedSiblingStyles = new Map(); // el -> { bg, color }
  let clickHostElement = null;
  let listClickHandler = null;

  function getNavLabel(lang) {
    const labels = settingsUiCfg.navLabel;
    if (labels && typeof labels === 'object') {
      if (lang === 'ko' && typeof labels.ko === 'string' && labels.ko.trim()) return labels.ko.trim();
      if (typeof labels.en === 'string' && labels.en.trim()) return labels.en.trim();
    }
    return lang === 'ko' ? DEFAULT_SETTINGS_UI_CONFIG.navLabel.ko : DEFAULT_SETTINGS_UI_CONFIG.navLabel.en;
  }

  function getLanguage() {
    if (themeAndI18n && typeof themeAndI18n.getLocale === 'function') {
      const fromHost = normalizeLang(themeAndI18n.getLocale());
      if (fromHost) return fromHost;
    }
    return resolveLanguage(win, doc, userLangOverride);
  }

  function setLanguage(nextLang) {
    const norm = normalizeLang(nextLang);
    if (!norm) return getLanguage();
    userLangOverride = norm;
    if (themeAndI18n && typeof themeAndI18n.setLocale === 'function') {
      themeAndI18n.setLocale(norm, { persist: true });
    } else {
      writeStoredLanguage(win, norm);
    }
    mountedLang = norm;
    if (navElement && navElement.isConnected) {
      replaceLeafText(navElement, getNavLabel(norm), doc, safeCreateElement, safeAppendChild);
    }
    if (!disposed && isOpen) {
      renderPanel();
    }
    return norm;
  }

  const NAV_CANDIDATE_SEL = 'button, a, [role="tab"], [role="menuitem"], [role="button"], li, div';
  const anchorTextToGroup = new Map();
  for (let g = 0; g < anchorGroups.length; g += 1) {
    const group = anchorGroups[g];
    if (!Array.isArray(group)) continue;
    for (let i = 0; i < group.length; i += 1) {
      const candidate = normalizeText(group[i]);
      if (candidate && !anchorTextToGroup.has(candidate)) {
        anchorTextToGroup.set(candidate, g);
      }
    }
  }

  function matchAnchorGroupIndex(text) {
    const norm = normalizeText(text);
    if (!norm || norm.length > 48) return -1;
    const hit = anchorTextToGroup.get(norm);
    return hit === undefined ? -1 : hit;
  }

  function unwrapNavItem(el, groupIdx, stopContainer) {
    let cur = el;
    while (
      cur &&
      cur.parentElement &&
      cur.parentElement !== stopContainer &&
      cur.parentElement !== doc.body &&
      cur.parentElement !== doc.documentElement
    ) {
      const parent = cur.parentElement;
      const isSingleChild = parent.children && parent.children.length === 1;
      const isSameAnchorItem =
        parent.children &&
        parent.children.length <= 3 &&
        matchAnchorGroupIndex(parent.textContent) === groupIdx;
      if (isSingleChild || isSameAnchorItem) {
        cur = parent;
      } else {
        break;
      }
    }
    return cur;
  }

  function findSettingsSidebarAndContent() {
    if (!doc || typeof doc.querySelectorAll !== 'function') return null;
    const candidates = doc.querySelectorAll(NAV_CANDIDATE_SEL);
    const matchedLeaves = [];

    for (let i = 0; i < candidates.length; i += 1) {
      const el = candidates[i];
      if (!el || !el.parentElement) continue;
      if (el.children && el.children.length > 2) continue;
      if (!el.firstChild && !el.textContent) continue;
      const groupIdx = matchAnchorGroupIndex(el.textContent);
      if (groupIdx === -1) continue;
      if (el.getAttribute && safeGetAttribute(el, NAV_ATTR) === 'true') continue;
      if (el.closest && el.closest(`[${PANE_ATTR}="true"]`)) continue;
      if (isInsideExcludedAncestor(el)) continue;
      // Keep only the innermost matching node so outer wrappers don't shadow actual clickable items
      let hasMatchingChild = false;
      if (el.children && el.children.length > 0 && typeof el.querySelectorAll === 'function') {
        const desc = el.querySelectorAll(NAV_CANDIDATE_SEL);
        for (let j = 0; j < desc.length; j += 1) {
          if (desc[j] !== el && matchAnchorGroupIndex(desc[j].textContent) !== -1) {
            hasMatchingChild = true;
            break;
          }
        }
      }
      if (hasMatchingChild) continue;
      matchedLeaves.push({ el, groupIdx });
    }

    if (matchedLeaves.length < 2) return null;

    // Group matched leaves by ancestor containers up to depth 4 (handles both direct siblings and wrapped items)
    const byContainer = new Map();
    for (let i = 0; i < matchedLeaves.length; i += 1) {
      const { el, groupIdx } = matchedLeaves[i];
      let container = el.parentElement;
      for (let depth = 0; depth < 4 && container && container !== doc.body && container !== doc.documentElement; depth += 1) {
        let rec = byContainer.get(container);
        if (!rec) {
          rec = { container, depthSum: 0, maxDepth: depth, groups: new Set(), items: [] };
          byContainer.set(container, rec);
        }
        if (!rec.groups.has(groupIdx)) {
          rec.groups.add(groupIdx);
          rec.depthSum += depth;
          if (depth > rec.maxDepth) rec.maxDepth = depth;
          rec.items.push({ el, groupIdx });
        }
        container = container.parentElement;
      }
    }

    let best = null;
    for (const rec of byContainer.values()) {
      if (rec.groups.size < 2) continue;
      if (
        !best ||
        rec.groups.size > best.groups.size ||
        (rec.groups.size === best.groups.size && rec.maxDepth < best.maxDepth) ||
        (rec.groups.size === best.groups.size && rec.maxDepth === best.maxDepth && rec.depthSum < best.depthSum)
      ) {
        best = rec;
      }
    }
    if (!best) return null;

    // Resolve unwrapped sibling items & true listParent inside the matched sidebar container
    const unwrappedItems = best.items.map((entry) => unwrapNavItem(entry.el, entry.groupIdx, best.container));
    const listParentCounts = new Map();
    for (let i = 0; i < unwrappedItems.length; i += 1) {
      const p = unwrappedItems[i].parentElement || best.container;
      listParentCounts.set(p, (listParentCounts.get(p) || 0) + 1);
    }
    let listParent = best.container;
    let bestParentCount = 0;
    for (const [p, count] of listParentCounts.entries()) {
      if (count > bestParentCount) {
        bestParentCount = count;
        listParent = p;
      }
    }
    const directMatchedItems = unwrappedItems.filter((item) => item.parentElement === listParent);
    const matchedList = directMatchedItems.length > 0 ? directMatchedItems : unwrappedItems;

    // Walk up up to 10 levels to locate the 2-pane split container (outerSidebar + largest right-hand contentPane)
    const sidebarRect =
      typeof best.container.getBoundingClientRect === 'function' ? best.container.getBoundingClientRect() : null;
    let cur = listParent;
    let outerSidebar = best.container;
    let contentPane = null;
    for (let depth = 0; depth < 10 && cur && cur.parentElement && cur.parentElement !== doc.documentElement; depth += 1) {
      const container = cur.parentElement;
      const curRect = typeof cur.getBoundingClientRect === 'function' ? cur.getBoundingClientRect() : null;
      const hasLayout = Boolean(curRect && curRect.width > 0 && curRect.height > 0);
      const rightBoundary = hasLayout
        ? Math.max(curRect.right, sidebarRect && sidebarRect.width > 0 ? sidebarRect.right : 0)
        : 0;
      const siblings = Array.from(container.children || []).filter((child) => child !== cur);
      const viableList = siblings.filter((sib) => {
        if (!sib || sib.nodeType !== 1) return false;
        const tag = String(sib.tagName || '').toUpperCase();
        if (tag === 'STYLE' || tag === 'SCRIPT' || tag === 'BUTTON' || tag === 'HEADER' || /^H[1-6]$/.test(tag)) {
          return false;
        }
        if (hasLayout && typeof sib.getBoundingClientRect === 'function') {
          const sibRect = sib.getBoundingClientRect();
          if (sibRect.width < 260 || sibRect.height < 200) return false;
          // Require side-by-side placement to the right (or non-overlapping horizontally)
          const horizontalOverlap = Math.min(curRect.right, sibRect.right) - Math.max(curRect.left, sibRect.left);
          if (sibRect.left < rightBoundary - 24 && horizontalOverlap > Math.min(curRect.width, sibRect.width) * 0.5) {
            return false;
          }
          return true;
        }
        // Fallback for non-layout mock DOMs: skip tiny text-only sidebar titles with no element children
        const childCount = sib.children ? sib.children.length : 0;
        const textLen = String(sib.textContent || '').trim().length;
        if (childCount === 0 && textLen < 40 && tag !== 'MAIN') return false;
        return true;
      });
      if (viableList.length > 0) {
        let chosen = viableList[0];
        if (hasLayout) {
          let bestArea = 0;
          for (let i = 0; i < viableList.length; i += 1) {
            const r = viableList[i].getBoundingClientRect();
            const area = r.width * r.height;
            if (area > bestArea) {
              bestArea = area;
              chosen = viableList[i];
            }
          }
        }
        outerSidebar = cur;
        contentPane = chosen;
        break;
      }
      cur = container;
    }

    if (!contentPane) return null;

    // Pick an INACTIVE sibling as clone template so native classes/spacing match with 0px shift
    const inactiveItem =
      matchedList.find((item) => !hasVisibleBackground(item, win) && matchAnchorGroupIndex(item.textContent) !== 0) ||
      matchedList.find((item) => !hasVisibleBackground(item, win)) ||
      matchedList[matchedList.length - 1] ||
      matchedList[0];

    return {
      listParent,
      outerSidebar,
      contentPane,
      referenceItem: inactiveItem,
      lastMatchedItem: matchedList[matchedList.length - 1] || inactiveItem,
    };
  }

  function isCloseButtonElement(el, contentPaneRect) {
    if (!el || el.nodeType !== 1) return false;
    const checkBtn = (btn) => {
      const aria = normalizeText(btn.getAttribute ? safeGetAttribute(btn, 'aria-label') : '');
      const title = normalizeText(btn.getAttribute ? safeGetAttribute(btn, 'title') : '');
      const text = normalizeText(btn.textContent);
      if (
        aria.includes('close') ||
        aria.includes('닫기') ||
        title.includes('close') ||
        title.includes('닫기') ||
        text === '×' ||
        text === '✕' ||
        text === 'x'
      ) {
        return true;
      }
      if (contentPaneRect && typeof btn.getBoundingClientRect === 'function') {
        const r = btn.getBoundingClientRect();
        if (r && r.width > 0 && r.width <= 52 && r.height > 0 && r.height <= 52) {
          if (r.right >= contentPaneRect.right - 72 && r.top <= contentPaneRect.top + 72) {
            return true;
          }
        }
      }
      return false;
    };
    const tag = String(el.tagName || '').toUpperCase();
    if (tag === 'BUTTON' && checkBtn(el)) return true;
    if (contentPaneRect && typeof el.getBoundingClientRect === 'function') {
      const r = el.getBoundingClientRect();
      if (
        r &&
        r.width > 0 &&
        r.width <= 64 &&
        r.height > 0 &&
        r.height <= 64 &&
        r.right >= contentPaneRect.right - 72 &&
        r.top <= contentPaneRect.top + 72
      ) {
        const innerBtn = el.querySelector ? el.querySelector('button') : null;
        if (innerBtn && checkBtn(innerBtn)) return true;
      }
    }
    return false;
  }

  function suppressNativeActiveSiblings() {
    let activeBg = 'rgba(255, 255, 255, 0.08)';
    let activeColor = '#f8fafc';
    if (!mountedListParent) return { activeBg, activeColor };

    const dim = (node) => {
      if (!node || !node.style || suppressedSiblingStyles.has(node)) return;
      suppressedSiblingStyles.set(node, {
        bg: node.style.backgroundColor || '',
        color: node.style.color || '',
      });
      setImportantStyle(node, 'background-color', 'transparent');
      if (navInactiveColor) {
        setImportantStyle(node, 'color', navInactiveColor);
      }
    };

    const children = Array.from(mountedListParent.children || []);
    for (let i = 0; i < children.length; i += 1) {
      const sib = children[i];
      if (!sib || sib.nodeType !== 1 || sib === navElement) continue;
      if (sib.getAttribute && (safeGetAttribute(sib, NAV_ATTR) === 'true' || safeGetAttribute(sib, PLUGIN_NAV_ATTR))) continue;
      if (hasVisibleBackground(sib, win)) {
        try {
          const cs = win.getComputedStyle(sib);
          if (cs.backgroundColor) activeBg = cs.backgroundColor;
          if (cs.color) activeColor = cs.color;
        } catch (_e) {}
      }
      dim(sib);
      if (typeof sib.querySelectorAll === 'function') {
        const inners = sib.querySelectorAll('button, span, div, a');
        for (let j = 0; j < inners.length; j += 1) {
          const inner = inners[j];
          if (hasVisibleBackground(inner, win)) {
            try {
              const ics = win.getComputedStyle(inner);
              if (ics.backgroundColor) activeBg = ics.backgroundColor;
              if (ics.color) activeColor = ics.color;
            } catch (_e2) {}
          }
          dim(inner);
        }
      }
    }
    return { activeBg, activeColor };
  }

  function restoreNativeActiveSiblings() {
    for (const [node, saved] of suppressedSiblingStyles.entries()) {
      removeStyleProp(node, 'background-color', saved.bg);
      removeStyleProp(node, 'color', saved.color);
    }
    suppressedSiblingStyles.clear();
  }

  function updateNavVisualState(active, activeTheme) {
    if (!navElement) return;
    safeSetAttribute(navElement, 'aria-selected', active ? 'true' : 'false');
    safeSetAttribute(navElement, 'data-active', active ? 'true' : 'false');
    if (active) {
      const bg = (activeTheme && activeTheme.activeBg) || 'rgba(56, 189, 248, 0.14)';
      const fg = (activeTheme && activeTheme.activeColor) || '#f8fafc';
      setImportantStyle(navElement, 'background-color', bg);
      setImportantStyle(navElement, 'color', fg);
    } else {
      removeStyleProp(navElement, 'background-color', '');
      removeStyleProp(navElement, 'color', '');
    }
  }

  function ensureNativeSuppressed() {
    if (suppressedSiblingStyles.size === 0 || !lastActiveTheme) {
      lastActiveTheme = suppressNativeActiveSiblings();
    }
    return lastActiveTheme;
  }

  function updatePluginNavVisualState(selectedKey, activeTheme) {
    for (let i = 0; i < pluginNavElements.length; i += 1) {
      const el = pluginNavElements[i];
      if (!el) continue;
      const key = el.getAttribute ? safeGetAttribute(el, PLUGIN_NAV_ATTR) : null;
      const active = Boolean(selectedKey && key === selectedKey);
      safeSetAttribute(el, 'aria-selected', active ? 'true' : 'false');
      safeSetAttribute(el, 'data-active', active ? 'true' : 'false');
      if (active) {
        const bg = (activeTheme && activeTheme.activeBg) || 'rgba(56, 189, 248, 0.14)';
        const fg = (activeTheme && activeTheme.activeColor) || '#f8fafc';
        setImportantStyle(el, 'background-color', bg);
        setImportantStyle(el, 'color', fg);
      } else {
        removeStyleProp(el, 'background-color', '');
        removeStyleProp(el, 'color', '');
      }
    }
  }

  function restoreNativeContentChildren() {
    if (!mountedContentPane) return;
    const children = Array.from(mountedContentPane.children || []);
    for (let i = 0; i < children.length; i += 1) {
      const child = children[i];
      if (child === paneHostElement || child === pluginPaneHostElement) continue;
      if (savedChildDisplay.has(child)) {
        child.style.display = savedChildDisplay.get(child);
        savedChildDisplay.delete(child);
      }
    }
  }

  function hideOtherContentChildren() {
    if (!mountedContentPane) return;
    const paneRect =
      typeof mountedContentPane.getBoundingClientRect === 'function'
        ? mountedContentPane.getBoundingClientRect()
        : null;
    const children = Array.from(mountedContentPane.children || []);
    for (let i = 0; i < children.length; i += 1) {
      const child = children[i];
      if (child === paneHostElement || child === pluginPaneHostElement) continue;
      if (isCloseButtonElement(child, paneRect)) {
        if (child.style) child.style.zIndex = '20';
        continue;
      }
      if (!savedChildDisplay.has(child)) {
        savedChildDisplay.set(child, child.style ? child.style.display || '' : '');
      }
      if (child.style) {
        child.style.display = 'none';
      }
    }
  }

  function clearFlashLater() {
    if (flashTimer) {
      clearTimeout(flashTimer);
      flashTimer = null;
    }
    flashTimer = setTimeout(() => {
      flashTimer = null;
      flashMessage = null;
      if (isOpen) renderPanel();
    }, 2600);
  }

  function safeCreateElement(tag) {
    if (domPrims.hasNativeDom) {
      if (!domPrims.createElement) {
        throw new Error('ERR_UNTRUSTED_DOCUMENT');
      }
      return domPrims.createElement(doc, tag);
    }
    return doc.createElement(tag);
  }

  function safeCreateTextNode(text) {
    if (domPrims.hasNativeDom) {
      if (!domPrims.createTextNode) {
        throw new Error('ERR_UNTRUSTED_DOCUMENT');
      }
      return domPrims.createTextNode(doc, text);
    }
    return doc.createTextNode(text);
  }

  function safeAppendChild(parent, child) {
    if (!parent) return child;
    if (domPrims.hasNativeDom) {
      if (!domPrims.appendChild) {
        throw new Error('ERR_UNTRUSTED_DOM_NODE');
      }
      return domPrims.appendChild(parent, child);
    }
    return parent.appendChild(child);
  }

  function safeRemoveChild(parent, child) {
    if (!parent) return child;
    if (domPrims.hasNativeDom) {
      if (!domPrims.removeChild) {
        throw new Error('ERR_UNTRUSTED_DOM_NODE');
      }
      return domPrims.removeChild(parent, child);
    }
    return parent.removeChild(child);
  }

  function safeInsertBefore(parent, child, ref) {
    if (!parent) return child;
    if (domPrims.hasNativeDom) {
      if (!domPrims.insertBefore) {
        throw new Error('ERR_UNTRUSTED_DOM_NODE');
      }
      return domPrims.insertBefore(parent, child, ref);
    }
    return parent.insertBefore(child, ref);
  }

  function safeSetAttribute(el, name, value) {
    if (!el) return;
    if (domPrims.hasNativeDom) {
      if (!domPrims.setAttribute) {
        throw new Error('ERR_UNTRUSTED_DOM_ELEMENT');
      }
      domPrims.setAttribute(el, name, value);
      return;
    }
    if (typeof el.setAttribute === 'function') {
      el.setAttribute(name, value);
    }
  }

  function safeGetAttribute(el, name) {
    if (!el) return null;
    if (domPrims.hasNativeDom) {
      if (!domPrims.getAttribute) return null;
      try {
        return domPrims.getAttribute(el, name);
      } catch (_err) {
        return null;
      }
    }
    return typeof el.getAttribute === 'function' ? el.getAttribute(name) : null;
  }

  function safeRemoveAttribute(el, name) {
    if (!el) return;
    if (domPrims.hasNativeDom) {
      if (!domPrims.removeAttribute) return;
      domPrims.removeAttribute(el, name);
      return;
    }
    if (typeof el.removeAttribute === 'function') {
      el.removeAttribute(name);
    }
  }

  function safeAttachShadow(el, mode) {
    if (domPrims.hasNativeDom) {
      if (!domPrims.attachShadow) {
        throw new Error('ERR_UNTRUSTED_SHADOW_HOST');
      }
      return domPrims.attachShadow(el, { mode });
    }
    return el.attachShadow({ mode });
  }

  function safeAddEventListener(el, eventName, listener, options) {
    if (!el) return;
    if (domPrims.hasNativeDom) {
      if (!domPrims.addEventListener) return;
      try {
        domPrims.addEventListener(el, eventName, listener, options);
      } catch (_err) {
        // Non-native EventTarget fails closed
      }
      return;
    }
    if (typeof el.addEventListener === 'function') {
      el.addEventListener(eventName, listener, options);
    }
  }

  function safeRemoveEventListener(el, eventName, listener, options) {
    if (!el) return;
    if (domPrims.hasNativeDom) {
      if (!domPrims.removeEventListener) return;
      try {
        domPrims.removeEventListener(el, eventName, listener, options);
      } catch (_err) {
        // Non-native EventTarget fails closed
      }
      return;
    }
    if (typeof el.removeEventListener === 'function') {
      el.removeEventListener(eventName, listener, options);
    }
  }

  function isTrustedEvent(ev, expectedTarget) {
    if (!ev || typeof ev !== 'object') return false;
    if (domPrims.hasNativeDom) {
      return isNativeTrustedEvent(ev, expectedTarget, domPrims);
    }
    return ev.isTrusted === true;
  }

  function onTrusted(el, eventName, handler) {
    if (!el) return;
    safeAddEventListener(el, eventName, (ev) => {
      if (!isTrustedEvent(ev, el)) return;
      handler(ev);
    });
  }

  function flashCopyButton(triggerBtn, ok, t) {
    if (!triggerBtn) return;
    const prev = triggerBtn.textContent;
    triggerBtn.textContent = ok ? t.copied : t.copyFailed;
    setTimeout(() => {
      if (triggerBtn && triggerBtn.isConnected) {
        triggerBtn.textContent = prev;
      }
    }, 1500);
  }

  async function copyText(text, triggerBtn, t) {
    let ok = false;
    try {
      if (win && win.navigator && win.navigator.clipboard && typeof win.navigator.clipboard.writeText === 'function') {
        await win.navigator.clipboard.writeText(text);
        ok = true;
      }
    } catch (_err) {
      ok = false;
    }
    if (!ok && doc && typeof doc.createElement === 'function' && typeof doc.execCommand === 'function') {
      try {
        const ta = safeCreateElement('textarea');
        ta.value = text;
        safeSetAttribute(ta, 'readonly', 'true');
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        safeAppendChild(doc.body, ta);
        ta.select();
        ok = Boolean(doc.execCommand('copy'));
        ta.remove();
      } catch (_err2) {
        ok = false;
      }
    }
    flashCopyButton(triggerBtn, ok, t);
    return ok;
  }

  function handleCopyBridgeSecret(triggerBtn, methodName, t) {
    if (!hostBridge || typeof hostBridge[methodName] !== 'function') {
      flashCopyButton(triggerBtn, false, t);
      return makeResolvedPromise(false);
    }
    return invokePromiseSafe(
      () => hostBridge[methodName](),
      (res) => {
        const ok = Boolean(res && res.ok === true);
        flashCopyButton(triggerBtn, ok, t);
        return ok;
      },
      () => {
        flashCopyButton(triggerBtn, false, t);
        return false;
      }
    );
  }

  function formatErrDetail(prefix, detail) {
    return detail ? `${prefix} (${detail})` : prefix;
  }

  function runBridgeConfigMutation(invokeFn, successMsg, t) {
    if (bridgeBusy) {
      return makeResolvedPromise(undefined);
    }
    bridgeBusy = true;
    lastError = null;
    renderPanel();
    const finish = () => {
      bridgeBusy = false;
      if (!disposed && isOpen) renderPanel();
    };
    return invokePromiseSafe(
      invokeFn,
      (res) => {
        if (res?.state) {
          lastState = res.state;
          bridgeDraft = null;
        }
        if (res?.ok === true) {
          flashMessage = successMsg;
          clearFlashLater();
        } else {
          lastError = formatErrDetail(t.bridgeSaveError, res?.reason);
        }
        finish();
      },
      (err) => {
        lastError = formatErrDetail(t.bridgeSaveError, err?.message);
        finish();
      }
    );
  }

  function handleConfigureBridge(patch, t) {
    if (!hostBridge || typeof hostBridge.configureRemoteBridge !== 'function') {
      return makeResolvedPromise(undefined);
    }
    return runBridgeConfigMutation(() => hostBridge.configureRemoteBridge(patch), t.bridgeSaved, t);
  }

  function handleRotateBridgeToken(t) {
    if (!hostBridge || typeof hostBridge.rotateRemoteBridgeToken !== 'function') {
      return makeResolvedPromise(undefined);
    }
    return runBridgeConfigMutation(() => hostBridge.rotateRemoteBridgeToken(), t.bridgeTokenRotated, t);
  }

  function handleRebuildBundle(t) {
    if (
      typeof hostBridge?.rebuildRemoteBundle !== 'function' ||
      rebuildBusy ||
      lastState?.remoteBundle?.canRebuildInApp === false
    ) {
      return makeResolvedPromise(undefined);
    }
    rebuildBusy = true;
    lastError = null;
    renderPanel();
    const finish = () => {
      rebuildBusy = false;
      if (!disposed && isOpen) renderPanel();
    };
    return invokePromiseSafe(
      () => hostBridge.rebuildRemoteBundle(),
      (res) => {
        if (res?.state) lastState = res.state;
        if (res?.ok === true) {
          flashMessage = formatErrDetail(t.rebuildSuccess, res.buildSha8);
          clearFlashLater();
        } else {
          lastError = formatErrDetail(t.rebuildError, res?.reason);
        }
        finish();
      },
      (err) => {
        lastError = formatErrDetail(t.rebuildError, err?.message);
        finish();
      }
    );
  }

  function handleToggleRemote(addon, nextEnabled, t) {
    if (typeof hostBridge?.setRemoteAddonPreference !== 'function' || pendingToggleIds.has(addon.pluginId)) {
      return makeResolvedPromise(undefined);
    }
    pendingToggleIds.add(addon.pluginId);
    lastError = null;
    renderPanel();
    const finish = () => {
      pendingToggleIds.delete(addon.pluginId);
      if (!disposed && isOpen) renderPanel();
    };
    return invokePromiseSafe(
      () => hostBridge.setRemoteAddonPreference(addon.pluginId, nextEnabled),
      (res) => {
        if (res?.ok === true && res.state) {
          lastState = res.state;
          flashMessage = t.remotePrefsSaved;
          clearFlashLater();
        } else {
          lastError = formatErrDetail(t.saveError, res?.reason);
        }
        finish();
      },
      (err) => {
        lastError = formatErrDetail(t.saveError, err?.message);
        finish();
      }
    );
  }

  function handleApproveAddon(addon, t) {
    if (typeof hostBridge?.approveAddonTrust !== 'function' || pendingTrustIds.has(addon.pluginId)) {
      return makeResolvedPromise(undefined);
    }
    pendingTrustIds.add(addon.pluginId);
    lastError = null;
    renderPanel();
    const finish = () => {
      pendingTrustIds.delete(addon.pluginId);
      if (!disposed && isOpen) renderPanel();
    };
    const approveOpts = {};
    if (addon.liveRendererSha256) approveOpts.expectedRendererSha256 = addon.liveRendererSha256;
    if (addon.liveMainHookBundleSha256) approveOpts.expectedMainHookBundleSha256 = addon.liveMainHookBundleSha256;
    const opts = Object.keys(approveOpts).length > 0 ? approveOpts : undefined;
    return invokePromiseSafe(
      () => hostBridge.approveAddonTrust(addon.pluginId, opts),
      (res) => {
        if (res?.state) lastState = res.state;
        if (res?.ok === true) {
          confirmTrustPluginId = null;
          confirmRevokePluginId = null;
          flashMessage = t.trustApprovedSuccess;
          clearFlashLater();
        } else {
          lastError = formatErrDetail(t.trustApproveError, resolveActionErrorReason(res?.reason, t));
        }
        finish();
      },
      (err) => {
        lastError = formatErrDetail(t.trustApproveError, err?.message);
        finish();
      }
    );
  }

  function handleRevokeAddon(addon, t) {
    if (typeof hostBridge?.revokeAddonTrust !== 'function' || pendingTrustIds.has(addon.pluginId)) {
      return makeResolvedPromise(undefined);
    }
    pendingTrustIds.add(addon.pluginId);
    lastError = null;
    renderPanel();
    const finish = () => {
      pendingTrustIds.delete(addon.pluginId);
      if (!disposed && isOpen) renderPanel();
    };
    return invokePromiseSafe(
      () => hostBridge.revokeAddonTrust(addon.pluginId),
      (res) => {
        if (res?.state) lastState = res.state;
        if (res?.ok === true) {
          confirmRevokePluginId = null;
          confirmTrustPluginId = null;
          flashMessage = t.trustRevokedSuccess;
          clearFlashLater();
        } else {
          lastError = formatErrDetail(t.trustRevokeError, resolveActionErrorReason(res?.reason, t));
        }
        finish();
      },
      (err) => {
        lastError = formatErrDetail(t.trustRevokeError, err?.message);
        finish();
      }
    );
  }

  function handleInstallFromGitHub(t) {
    if (typeof hostBridge?.installAddonFromGitHub !== 'function' || githubInstallBusy) {
      return makeResolvedPromise(undefined);
    }
    const cleanUrl = String(githubRepoInput || '').trim();
    if (!cleanUrl) {
      lastError = t.githubInstallEmpty;
      renderPanel();
      return makeResolvedPromise(undefined);
    }
    githubInstallBusy = true;
    lastError = null;
    renderPanel();
    const finish = () => {
      githubInstallBusy = false;
      if (!disposed && isOpen) renderPanel();
    };
    return invokePromiseSafe(
      () => hostBridge.installAddonFromGitHub(cleanUrl),
      (res) => {
        if (res?.state) lastState = res.state;
        if (res?.ok === true) {
          githubRepoInput = '';
          if (res.requiresTrustApproval && res.pluginId) {
            confirmTrustPluginId = res.pluginId;
            confirmRevokePluginId = null;
            flashMessage = t.githubInstallSuccessNeedsTrust;
          } else {
            flashMessage = t.githubInstallSuccessActive;
          }
          clearFlashLater();
        } else {
          lastError = formatErrDetail(t.githubInstallError, resolveActionErrorReason(res?.reason, t));
        }
        finish();
      },
      (err) => {
        lastError = formatErrDetail(t.githubInstallError, err?.message);
        finish();
      }
    );
  }

  function handleCheckUpdates(t) {
    if (typeof hostBridge?.checkHostUpdates !== 'function' || updateCheckBusy) {
      return makeResolvedPromise(undefined);
    }
    updateCheckBusy = true;
    lastError = null;
    renderPanel();
    const finish = () => {
      updateCheckBusy = false;
      if (!disposed && isOpen) renderPanel();
    };
    return invokePromiseSafe(
      () => hostBridge.checkHostUpdates({ target: 'all' }),
      (res) => {
        if (res?.state) lastState = res.state;
        if (res?.ok === true) {
          flashMessage = t.updatesCheckedFlash;
          clearFlashLater();
        } else {
          lastError = formatErrDetail(t.updatesCheckError, resolveActionErrorReason(res?.reason, t));
        }
        finish();
      },
      (err) => {
        lastError = formatErrDetail(t.updatesCheckError, err?.message);
        finish();
      }
    );
  }

  function handleApplyHostUpdate(t) {
    if (typeof hostBridge?.applyHostUpdate !== 'function' || hostUpdateBusy) {
      return makeResolvedPromise(undefined);
    }
    hostUpdateBusy = true;
    lastError = null;
    renderPanel();
    const finish = () => {
      hostUpdateBusy = false;
      if (!disposed && isOpen) renderPanel();
    };
    return invokePromiseSafe(
      () => hostBridge.applyHostUpdate(),
      (res) => {
        if (res?.state) lastState = res.state;
        if (res?.ok === true && res.applied) {
          flashMessage = formatErrDetail(t.hostUpdateSuccess, res.version ? `v${res.version}` : null);
          clearFlashLater();
        } else {
          lastError = formatErrDetail(t.hostUpdateError, resolveActionErrorReason(res?.reason, t));
        }
        finish();
      },
      (err) => {
        lastError = formatErrDetail(t.hostUpdateError, err?.message);
        finish();
      }
    );
  }

  function handleApplyPluginUpdate(addon, t) {
    if (typeof hostBridge?.applyPluginUpdate !== 'function' || pendingPluginUpdateIds.has(addon.pluginId)) {
      return makeResolvedPromise(undefined);
    }
    pendingPluginUpdateIds.add(addon.pluginId);
    lastError = null;
    renderPanel();
    const finish = () => {
      pendingPluginUpdateIds.delete(addon.pluginId);
      if (!disposed && isOpen) renderPanel();
    };
    return invokePromiseSafe(
      () => hostBridge.applyPluginUpdate(addon.pluginId),
      (res) => {
        if (res?.state) lastState = res.state;
        if (res?.ok === true) {
          if (res.requiresTrustApproval) {
            confirmTrustPluginId = addon.pluginId;
            confirmRevokePluginId = null;
            flashMessage = t.pluginUpdateNeedsTrust;
          } else {
            flashMessage = formatErrDetail(t.pluginUpdateSuccess, res.version ? `v${res.version}` : null);
          }
          clearFlashLater();
        } else {
          lastError = formatErrDetail(t.pluginUpdateError, resolveActionErrorReason(res?.reason, t));
        }
        finish();
      },
      (err) => {
        lastError = formatErrDetail(t.pluginUpdateError, err?.message);
        finish();
      }
    );
  }

  function handleUpdateTrustedSources(patch, t, { clearOwner = false, clearRepo = false } = {}) {
    if (typeof hostBridge?.updateTrustedSources !== 'function' || trustedSourcesBusy) {
      return makeResolvedPromise(undefined);
    }
    trustedSourcesBusy = true;
    lastError = null;
    renderPanel();
    const finish = () => {
      trustedSourcesBusy = false;
      if (!disposed && isOpen) renderPanel();
    };
    return invokePromiseSafe(
      () => hostBridge.updateTrustedSources(patch),
      (res) => {
        if (res?.state) lastState = res.state;
        if (res?.ok === true) {
          if (clearOwner) trustedOwnerInput = '';
          if (clearRepo) {
            trustedRepoInput = '';
            trustedRepoPemInput = '';
          }
          flashMessage = t.trustedSourcesSaved;
          clearFlashLater();
        } else {
          lastError = formatErrDetail(t.trustedSourcesError, resolveActionErrorReason(res?.reason, t));
        }
        finish();
      },
      (err) => {
        lastError = formatErrDetail(t.trustedSourcesError, err?.message);
        finish();
      }
    );
  }

  function handleBindPluginSource(addon, t) {
    if (typeof hostBridge?.bindPluginUpdateSource !== 'function' || bindSourceBusy) {
      return makeResolvedPromise(undefined);
    }
    const cleanRepo = String(bindSourceInput || '').trim();
    if (!cleanRepo) {
      lastError = t.githubInstallEmpty;
      renderPanel();
      return makeResolvedPromise(undefined);
    }
    bindSourceBusy = true;
    lastError = null;
    renderPanel();
    const finish = () => {
      bindSourceBusy = false;
      if (!disposed && isOpen) renderPanel();
    };
    return invokePromiseSafe(
      () => hostBridge.bindPluginUpdateSource(addon.pluginId, cleanRepo),
      (res) => {
        if (res?.state) lastState = res.state;
        if (res?.ok === true) {
          bindSourcePluginId = null;
          bindSourceInput = '';
          flashMessage = t.sourceBoundSuccess;
          clearFlashLater();
        } else {
          lastError = formatErrDetail(t.sourceBindError, resolveActionErrorReason(res?.reason, t));
        }
        finish();
      },
      (err) => {
        lastError = formatErrDetail(t.sourceBindError, err?.message);
        finish();
      }
    );
  }

  function createEl(tag, className, text) {
    const el = safeCreateElement(tag);
    if (className) el.className = className;
    if (text !== undefined && text !== null) el.textContent = String(text);
    return el;
  }

  function appendHostUpdateCard(root, t) {
    const upd = lastState && lastState.updates && typeof lastState.updates === 'object' ? lastState.updates : null;
    if (!upd && typeof hostBridge?.checkHostUpdates !== 'function') return;
    const hostUpd = upd && upd.host && typeof upd.host === 'object' ? upd.host : {};
    const ts = upd && upd.trustedSources && typeof upd.trustedSources === 'object' ? upd.trustedSources : null;
    const autoEnabled = ts && ts.autoUpdate ? Boolean(ts.autoUpdate.enabled) : true;
    const staged = upd && upd.pendingHostRestart ? upd.pendingHostRestart : null;
    const hasAvail = Boolean(hostUpd.updateAvailable);

    const card = createEl('div', hasAvail ? 'ah-update-card ah-update-card--avail' : 'ah-update-card');
    safeSetAttribute(card, 'data-ah-section', 'host-updates');

    const head = createEl('div', 'ah-sync-head');
    const titleWrap = createEl('div', 'ah-addon-top');
    safeAppendChild(titleWrap, createEl('h3', 'ah-sync-title', t.updateCardTitle));
    if (staged) {
      safeAppendChild(titleWrap, createBadge(`v${staged.version}`, 'ok', true));
    } else if (hasAvail) {
      safeAppendChild(titleWrap, createBadge(`${t.hostUpdateAvailLabel}: v${hostUpd.latestVersion}`, 'ok', true));
    } else {
      safeAppendChild(titleWrap, createBadge(t.hostUpToDateLabel, 'neutral'));
    }
    safeAppendChild(head, titleWrap);

    const controls = createEl('div', 'ah-addon-actions');
    if (typeof hostBridge?.updateTrustedSources === 'function') {
      const autoLabel = createEl('span', 'ah-toggle-label', t.autoUpdateToggle);
      safeAppendChild(controls, autoLabel);
      const autoSwitch = createEl('button', 'ah-switch');
      safeSetAttribute(autoSwitch, 'type', 'button');
      safeSetAttribute(autoSwitch, 'role', 'switch');
      safeSetAttribute(autoSwitch, 'aria-label', t.autoUpdateToggle);
      safeSetAttribute(autoSwitch, 'aria-checked', autoEnabled ? 'true' : 'false');
      safeSetAttribute(autoSwitch, 'data-ah-auto-update-toggle', '1');
      autoSwitch.disabled = trustedSourcesBusy;
      safeAppendChild(autoSwitch, createEl('span', 'ah-switch-thumb'));
      onTrusted(autoSwitch, 'click', () => {
        void handleUpdateTrustedSources({ autoUpdate: { enabled: !autoEnabled } }, t);
      });
      safeAppendChild(controls, autoSwitch);
    }

    if (typeof hostBridge?.checkHostUpdates === 'function') {
      const checkBtn = createEl('button', 'ah-btn', updateCheckBusy ? t.checkingUpdatesBtn : t.checkUpdatesBtn);
      safeSetAttribute(checkBtn, 'type', 'button');
      safeSetAttribute(checkBtn, 'data-ah-check-updates', '1');
      checkBtn.disabled = updateCheckBusy;
      onTrusted(checkBtn, 'click', () => {
        void handleCheckUpdates(t);
      });
      safeAppendChild(controls, checkBtn);
    }

    if (hasAvail && typeof hostBridge?.applyHostUpdate === 'function') {
      const applyBtn = createEl(
        'button',
        'ah-btn ah-btn-primary',
        hostUpdateBusy ? t.updatingHostBtn : `${t.updateHostBtn} v${hostUpd.latestVersion}`
      );
      safeSetAttribute(applyBtn, 'type', 'button');
      safeSetAttribute(applyBtn, 'data-ah-apply-host-update', '1');
      applyBtn.disabled = hostUpdateBusy;
      onTrusted(applyBtn, 'click', () => {
        void handleApplyHostUpdate(t);
      });
      safeAppendChild(controls, applyBtn);
    }

    safeAppendChild(head, controls);
    safeAppendChild(card, head);

    const metaRow = createEl('div', 'ah-update-meta');
    const curVer = (lastState && lastState.host && lastState.host.version) || hostUpd.currentVersion || '4.1.0';
    safeAppendChild(metaRow, createEl('span', null, `${t.hostLabel} v${curVer}`));
    if (hostUpd.source) {
      safeAppendChild(metaRow, createEl('span', null, `· ${hostUpd.source}`));
    }
    const checkedLabel = upd && upd.lastCheckedAt ? `${t.lastCheckedPrefix}: ${upd.lastCheckedAt}` : `${t.lastCheckedPrefix}: ${t.neverChecked}`;
    safeAppendChild(metaRow, createEl('span', null, `· ${checkedLabel}`));
    safeAppendChild(card, metaRow);

    if (staged) {
      const restartBanner = createEl('div', 'ah-banner ah-banner--ok', `${t.hostRestartBannerPrefix} v${staged.version} (${staged.buildSha8})`);
      safeSetAttribute(restartBanner, 'data-ah-restart-required', '1');
      safeAppendChild(card, restartBanner);
    }

    safeAppendChild(root, card);
  }

  function appendTrustedSourcesSection(card, t) {
    const upd = lastState && lastState.updates && typeof lastState.updates === 'object' ? lastState.updates : null;
    const ts = upd && upd.trustedSources && typeof upd.trustedSources === 'object' ? upd.trustedSources : null;
    if (!ts && typeof hostBridge?.updateTrustedSources !== 'function') return;

    const headRow = createEl('div', 'ah-addon-actions');
    const toggleBtn = createEl('button', 'ah-btn', t.trustedSourcesToggle);
    safeSetAttribute(toggleBtn, 'type', 'button');
    safeSetAttribute(toggleBtn, 'data-ah-trusted-sources-toggle', '1');
    safeSetAttribute(toggleBtn, 'aria-expanded', trustedSourcesOpen ? 'true' : 'false');
    onTrusted(toggleBtn, 'click', () => {
      trustedSourcesOpen = !trustedSourcesOpen;
      renderPanel();
    });
    safeAppendChild(headRow, toggleBtn);
    safeAppendChild(card, headRow);

    if (!trustedSourcesOpen) return;

    const panel = createEl('div', 'ah-trusted-sources');
    safeSetAttribute(panel, 'data-ah-trusted-sources-panel', '1');
    safeAppendChild(panel, createEl('p', 'ah-sync-desc', t.trustedSourcesDesc));

    const owners = ts && Array.isArray(ts.trustedOwners) ? ts.trustedOwners : [];
    safeAppendChild(panel, createEl('div', 'ah-field-label', t.trustedOwnersLabel));
    const ownerChips = createEl('div', 'ah-source-chips');
    for (let i = 0; i < owners.length; i += 1) {
      const ownerName = owners[i];
      const chip = createEl('span', 'ah-source-chip');
      safeAppendChild(chip, safeCreateTextNode(ownerName));
      if (typeof hostBridge?.updateTrustedSources === 'function') {
        const rm = createEl('button', 'ah-source-chip-remove', '×');
        safeSetAttribute(rm, 'type', 'button');
        safeSetAttribute(rm, 'aria-label', `${t.removeSourceBtn} ${ownerName}`);
        safeSetAttribute(rm, 'data-ah-remove-owner', ownerName);
        rm.disabled = trustedSourcesBusy;
        onTrusted(rm, 'click', () => {
          void handleUpdateTrustedSources({ removeOwner: ownerName }, t);
        });
        safeAppendChild(chip, rm);
      }
      safeAppendChild(ownerChips, chip);
    }
    safeAppendChild(panel, ownerChips);

    if (typeof hostBridge?.updateTrustedSources === 'function') {
      const addOwnerRow = createEl('div', 'ah-install-row');
      const ownerInput = safeCreateElement('input');
      ownerInput.className = 'ah-input';
      ownerInput.type = 'text';
      ownerInput.value = trustedOwnerInput;
      ownerInput.disabled = trustedSourcesBusy;
      safeSetAttribute(ownerInput, 'placeholder', t.addOwnerPlaceholder);
      safeSetAttribute(ownerInput, 'data-ah-add-owner-input', '1');
      onTrusted(ownerInput, 'input', () => {
        trustedOwnerInput = ownerInput.value;
      });
      safeAppendChild(addOwnerRow, ownerInput);
      const addOwnerBtn = createEl('button', 'ah-btn', t.addOwnerBtn);
      safeSetAttribute(addOwnerBtn, 'type', 'button');
      safeSetAttribute(addOwnerBtn, 'data-ah-add-owner-btn', '1');
      addOwnerBtn.disabled = trustedSourcesBusy;
      onTrusted(addOwnerBtn, 'click', () => {
        const val = String(ownerInput.value || '').trim();
        if (!val) return;
        void handleUpdateTrustedSources({ addOwner: val }, t, { clearOwner: true });
      });
      safeAppendChild(addOwnerRow, addOwnerBtn);
      safeAppendChild(panel, addOwnerRow);
    }

    const repos = ts && Array.isArray(ts.trustedRepos) ? ts.trustedRepos : [];
    safeAppendChild(panel, createEl('div', 'ah-field-label', t.trustedReposLabel));
    const repoChips = createEl('div', 'ah-source-chips');
    for (let i = 0; i < repos.length; i += 1) {
      const rec = repos[i];
      if (!rec || !rec.repo) continue;
      const chip = createEl('span', 'ah-source-chip');
      const label = rec.publicKeyPem ? `${rec.repo} [Ed25519]` : rec.repo;
      safeAppendChild(chip, safeCreateTextNode(label));
      if (typeof hostBridge?.updateTrustedSources === 'function') {
        const rm = createEl('button', 'ah-source-chip-remove', '×');
        safeSetAttribute(rm, 'type', 'button');
        safeSetAttribute(rm, 'aria-label', `${t.removeSourceBtn} ${rec.repo}`);
        safeSetAttribute(rm, 'data-ah-remove-repo', rec.repo);
        rm.disabled = trustedSourcesBusy;
        onTrusted(rm, 'click', () => {
          void handleUpdateTrustedSources({ removeRepo: rec.repo }, t);
        });
        safeAppendChild(chip, rm);
      }
      safeAppendChild(repoChips, chip);
    }
    safeAppendChild(panel, repoChips);

    if (typeof hostBridge?.updateTrustedSources === 'function') {
      const addRepoRow = createEl('div', 'ah-install-row');
      const repoInput = safeCreateElement('input');
      repoInput.className = 'ah-input';
      repoInput.type = 'text';
      repoInput.value = trustedRepoInput;
      repoInput.disabled = trustedSourcesBusy;
      safeSetAttribute(repoInput, 'placeholder', t.addRepoPlaceholder);
      safeSetAttribute(repoInput, 'data-ah-add-repo-input', '1');
      onTrusted(repoInput, 'input', () => {
        trustedRepoInput = repoInput.value;
      });
      safeAppendChild(addRepoRow, repoInput);

      const pemInput = safeCreateElement('input');
      pemInput.className = 'ah-input';
      pemInput.type = 'text';
      pemInput.value = trustedRepoPemInput;
      pemInput.disabled = trustedSourcesBusy;
      safeSetAttribute(pemInput, 'placeholder', t.addRepoPemPlaceholder);
      safeSetAttribute(pemInput, 'data-ah-add-repo-pem', '1');
      onTrusted(pemInput, 'input', () => {
        trustedRepoPemInput = pemInput.value;
      });
      safeAppendChild(addRepoRow, pemInput);

      const addRepoBtn = createEl('button', 'ah-btn', t.addRepoBtn);
      safeSetAttribute(addRepoBtn, 'type', 'button');
      safeSetAttribute(addRepoBtn, 'data-ah-add-repo-btn', '1');
      addRepoBtn.disabled = trustedSourcesBusy;
      onTrusted(addRepoBtn, 'click', () => {
        const slug = String(repoInput.value || '').trim();
        if (!slug) return;
        const pem = String(pemInput.value || '').trim();
        void handleUpdateTrustedSources(
          { addRepo: pem ? { repo: slug, publicKeyPem: pem, requireSignature: true } : { repo: slug } },
          t,
          { clearRepo: true }
        );
      });
      safeAppendChild(addRepoRow, addRepoBtn);
      safeAppendChild(panel, addRepoRow);
    }

    safeAppendChild(card, panel);
  }

  function buildBindSourceStrip(addon, t) {
    const box = createEl('div', 'ah-bind-strip');
    safeSetAttribute(box, 'data-ah-bind-strip', addon.pluginId);
    const input = safeCreateElement('input');
    input.className = 'ah-input';
    input.type = 'text';
    input.value = bindSourceInput;
    input.disabled = bindSourceBusy;
    safeSetAttribute(input, 'placeholder', t.bindSourcePlaceholder);
    safeSetAttribute(input, 'data-ah-bind-input', addon.pluginId);
    onTrusted(input, 'input', () => {
      bindSourceInput = input.value;
    });
    safeAppendChild(box, input);

    const saveBtn = createEl('button', 'ah-btn ah-btn-primary', t.bindSourceSaveBtn);
    safeSetAttribute(saveBtn, 'type', 'button');
    safeSetAttribute(saveBtn, 'data-ah-bind-save', addon.pluginId);
    saveBtn.disabled = bindSourceBusy;
    onTrusted(saveBtn, 'click', () => {
      bindSourceInput = input.value;
      void handleBindPluginSource(addon, t);
    });
    safeAppendChild(box, saveBtn);

    const cancelBtn = createEl('button', 'ah-btn', t.cancel);
    safeSetAttribute(cancelBtn, 'type', 'button');
    safeSetAttribute(cancelBtn, 'data-ah-bind-cancel', addon.pluginId);
    cancelBtn.disabled = bindSourceBusy;
    onTrusted(cancelBtn, 'click', () => {
      bindSourcePluginId = null;
      renderPanel();
    });
    safeAppendChild(box, cancelBtn);
    return box;
  }

  function appendGitHubInstallCard(root, t) {
    if (typeof hostBridge?.installAddonFromGitHub !== 'function') return;
    const card = createEl('div', 'ah-install-card');
    safeSetAttribute(card, 'data-ah-section', 'github-install');
    safeAppendChild(card, createEl('h3', 'ah-sync-title', t.githubInstallTitle));
    safeAppendChild(card, createEl('p', 'ah-sync-desc', t.githubInstallDesc));
    const row = createEl('div', 'ah-install-row');
    const urlInput = safeCreateElement('input');
    urlInput.className = 'ah-input';
    urlInput.type = 'url';
    urlInput.value = githubRepoInput;
    urlInput.disabled = githubInstallBusy;
    safeSetAttribute(urlInput, 'placeholder', t.githubInstallPlaceholder);
    safeSetAttribute(urlInput, 'aria-label', t.githubInstallTitle);
    safeSetAttribute(urlInput, 'data-ah-github-url', '1');
    onTrusted(urlInput, 'input', () => {
      githubRepoInput = urlInput.value;
    });
    onTrusted(urlInput, 'keydown', (ev) => {
      if (ev.isComposing || ev.keyCode === 229) return;
      if (ev.key === 'Enter') {
        if (typeof ev.preventDefault === 'function') ev.preventDefault();
        githubRepoInput = urlInput.value;
        void handleInstallFromGitHub(t);
      }
    });
    safeAppendChild(row, urlInput);
    const installBtn = createEl(
      'button',
      'ah-btn ah-btn-primary',
      githubInstallBusy ? t.githubInstalling : t.githubInstallBtn
    );
    safeSetAttribute(installBtn, 'type', 'button');
    safeSetAttribute(installBtn, 'data-ah-github-install-btn', '1');
    if (githubInstallBusy) safeSetAttribute(installBtn, 'aria-busy', 'true');
    installBtn.disabled = githubInstallBusy;
    onTrusted(installBtn, 'click', () => {
      githubRepoInput = urlInput.value;
      void handleInstallFromGitHub(t);
    });
    safeAppendChild(row, installBtn);
    safeAppendChild(card, row);
    appendTrustedSourcesSection(card, t);
    safeAppendChild(root, card);
  }

  function buildTrustReviewStrip(addon, t) {
    const isTrustPending = pendingTrustIds.has(addon.pluginId);
    const box = createEl('div', 'ah-trust-confirm');
    safeSetAttribute(box, 'data-ah-trust-confirm', addon.pluginId);
    const titleText =
      addon.approvedRendererSha256 || addon.approvedMainHookBundleSha256
        ? t.trustConfirmTitleChanged
        : t.trustConfirmTitleNew;
    safeAppendChild(box, createEl('div', 'ah-trust-confirm-title', titleText));
    if (addon.liveRendererSha256) {
      safeAppendChild(box, createEl('div', 'ah-trust-sha', `${t.trustConfirmShaLabel}: ${addon.liveRendererSha256}`));
    }
    if (addon.liveMainHookBundleSha256) {
      safeAppendChild(
        box,
        createEl('div', 'ah-trust-sha', `${t.trustConfirmMainHookShaLabel}: ${addon.liveMainHookBundleSha256}`)
      );
    }
    if (addon.hasMainHook || addon.liveMainHookBundleSha256) {
      safeAppendChild(box, createEl('div', 'ah-trust-confirm-title', t.trustConfirmMainHookWarning));
    }
    const actionsRow = createEl('div', 'ah-trust-confirm-actions');
    const confirmBtn = createEl(
      'button',
      'ah-btn ah-btn-warn',
      isTrustPending ? t.approvingTrust : t.confirmApproveTrust
    );
    safeSetAttribute(confirmBtn, 'type', 'button');
    safeSetAttribute(confirmBtn, 'data-ah-approve-confirm', addon.pluginId);
    confirmBtn.disabled = isTrustPending;
    onTrusted(confirmBtn, 'click', () => {
      void handleApproveAddon(addon, t);
    });
    safeAppendChild(actionsRow, confirmBtn);
    const cancelBtn = createEl('button', 'ah-btn', t.cancel);
    safeSetAttribute(cancelBtn, 'type', 'button');
    safeSetAttribute(cancelBtn, 'data-ah-approve-cancel', addon.pluginId);
    cancelBtn.disabled = isTrustPending;
    onTrusted(cancelBtn, 'click', () => {
      confirmTrustPluginId = null;
      renderPanel();
    });
    safeAppendChild(actionsRow, cancelBtn);
    safeAppendChild(box, actionsRow);
    return box;
  }

  function buildRevokeReviewStrip(addon, t) {
    const isTrustPending = pendingTrustIds.has(addon.pluginId);
    const box = createEl('div', 'ah-trust-confirm ah-trust-confirm--revoke');
    safeSetAttribute(box, 'data-ah-revoke-confirm-box', addon.pluginId);
    const actionsRow = createEl('div', 'ah-trust-confirm-actions');
    const confirmBtn = createEl(
      'button',
      'ah-btn ah-btn-danger',
      isTrustPending ? t.revokingTrust : t.confirmRevokeTrust
    );
    safeSetAttribute(confirmBtn, 'type', 'button');
    safeSetAttribute(confirmBtn, 'data-ah-revoke-confirm', addon.pluginId);
    confirmBtn.disabled = isTrustPending;
    onTrusted(confirmBtn, 'click', () => {
      void handleRevokeAddon(addon, t);
    });
    safeAppendChild(actionsRow, confirmBtn);
    const cancelBtn = createEl('button', 'ah-btn', t.cancel);
    safeSetAttribute(cancelBtn, 'type', 'button');
    safeSetAttribute(cancelBtn, 'data-ah-revoke-cancel', addon.pluginId);
    cancelBtn.disabled = isTrustPending;
    onTrusted(cancelBtn, 'click', () => {
      confirmRevokePluginId = null;
      renderPanel();
    });
    safeAppendChild(actionsRow, cancelBtn);
    safeAppendChild(box, actionsRow);
    return box;
  }

  function createBadge(text, variant, withDot = false) {
    const badge = createEl('span', `ah-badge ah-badge--${variant}`);
    if (withDot) {
      safeAppendChild(badge, createEl('span', 'ah-badge-dot'));
    }
    safeAppendChild(badge, safeCreateTextNode(String(text)));
    return badge;
  }

  function readScrollOffset(el, axis) {
    if (!el) return 0;
    try {
      const getter = domPrims.hasNativeDom
        ? axis === 'scrollTop'
          ? domPrims.scrollTopGet
          : domPrims.scrollLeftGet
        : null;
      const val = getter ? getter(el) : el[axis];
      return Number.isFinite(val) && val > 0 ? val : 0;
    } catch (_err) {
      return 0;
    }
  }

  function writeScrollOffset(el, axis, value) {
    if (!el) return;
    const clamped = Number.isFinite(value) && value > 0 ? value : 0;
    try {
      const setter = domPrims.hasNativeDom
        ? axis === 'scrollTop'
          ? domPrims.scrollTopSet
          : domPrims.scrollLeftSet
        : null;
      if (setter) setter(el, clamped);
      else el[axis] = clamped;
    } catch (_err) {}
  }

  function readElementRect(el) {
    if (!el) return null;
    try {
      let rect = null;
      if (domPrims.hasNativeDom && domPrims.getBoundingClientRect) {
        rect = domPrims.getBoundingClientRect(el);
      } else if (typeof el.getBoundingClientRect === 'function') {
        rect = el.getBoundingClientRect();
      }
      return rect && Number.isFinite(rect.top) ? rect : null;
    } catch (_err) {
      return null;
    }
  }

  function collectScrollSnapshots() {
    const ancestors = [];
    let cur = mountedContentPane;
    for (let i = 0; i < 4 && cur && cur !== doc?.body && cur !== doc?.documentElement; i += 1) {
      const top = readScrollOffset(cur, 'scrollTop');
      const left = readScrollOffset(cur, 'scrollLeft');
      if (top > 0 || left > 0) {
        ancestors.push({ el: cur, top, left });
      }
      cur = cur.parentElement;
    }
    return {
      rootTop: readScrollOffset(panelRootEl, 'scrollTop'),
      rootLeft: readScrollOffset(panelRootEl, 'scrollLeft'),
      ancestors,
    };
  }

  function collectAnchorNodes(rootEl, out) {
    if (!rootEl || !rootEl.children) return;
    const children = rootEl.children;
    for (let i = 0; i < children.length; i += 1) {
      const ch = children[i];
      const pluginId = safeGetAttribute(ch, 'data-plugin-id');
      if (pluginId) {
        out.push({ el: ch, attr: 'data-plugin-id', val: pluginId });
        continue;
      }
      const section = safeGetAttribute(ch, 'data-ah-section');
      if (section) {
        out.push({ el: ch, attr: 'data-ah-section', val: section });
        continue;
      }
      if (ch.className === 'ah-addon-list') {
        collectAnchorNodes(ch, out);
      }
    }
  }

  function captureVisibleAnchor(rootEl, scrollContainer) {
    const containerRect = readElementRect(scrollContainer);
    if (!containerRect || !rootEl) return null;
    const nodes = [];
    collectAnchorNodes(rootEl, nodes);
    for (let i = 0; i < nodes.length; i += 1) {
      const item = nodes[i];
      const rect = readElementRect(item.el);
      if (!rect) continue;
      const bottom = Number.isFinite(rect.bottom) ? rect.bottom : rect.top + 1;
      if (bottom > containerRect.top) {
        return {
          scrollContainer,
          attr: item.attr,
          val: item.val,
          prevRelTop: rect.top - containerRect.top,
        };
      }
    }
    return null;
  }

  function compensateAnchorShift(rootEl, anchor) {
    const nextContainerRect = readElementRect(anchor.scrollContainer);
    if (!nextContainerRect) return;
    const nodes = [];
    collectAnchorNodes(rootEl, nodes);
    for (let i = 0; i < nodes.length; i += 1) {
      const item = nodes[i];
      if (item.attr !== anchor.attr || item.val !== anchor.val) continue;
      const nextRect = readElementRect(item.el);
      if (!nextRect) return;
      const delta = nextRect.top - nextContainerRect.top - anchor.prevRelTop;
      if (Math.abs(delta) >= 1) {
        const curTop = readScrollOffset(anchor.scrollContainer, 'scrollTop');
        writeScrollOffset(anchor.scrollContainer, 'scrollTop', curTop + delta);
      }
      return;
    }
  }

  function ensurePanelContainers() {
    if (panelStyleEl && panelRootEl && panelStyleEl.parentNode === shadowRoot && panelRootEl.parentNode === shadowRoot) {
      return panelRootEl;
    }
    while (shadowRoot.firstChild) {
      safeRemoveChild(shadowRoot, shadowRoot.firstChild);
    }
    panelStyleEl = safeCreateElement('style');
    panelStyleEl.textContent = PANEL_CSS;
    safeAppendChild(shadowRoot, panelStyleEl);
    panelRootEl = createEl('div', 'ah-root');
    safeAppendChild(shadowRoot, panelRootEl);
    return panelRootEl;
  }

  function renderPanel() {
    if (!shadowRoot) return;
    const lang = getLanguage();
    const t = COPY[lang] || COPY.en;

    const scrollSnap = collectScrollSnapshots();
    const anchorContainer =
      scrollSnap.rootTop > 0
        ? panelRootEl
        : scrollSnap.ancestors.length > 0 && scrollSnap.ancestors[0].top > 0
          ? scrollSnap.ancestors[0].el
          : null;
    const visibleAnchor = anchorContainer ? captureVisibleAnchor(panelRootEl, anchorContainer) : null;

    const root = ensurePanelContainers();
    while (root.firstChild) {
      safeRemoveChild(root, root.firstChild);
    }

    const restoreScrollState = (allowAnchor) => {
      writeScrollOffset(root, 'scrollTop', scrollSnap.rootTop);
      writeScrollOffset(root, 'scrollLeft', scrollSnap.rootLeft);
      for (let i = 0; i < scrollSnap.ancestors.length; i += 1) {
        const anc = scrollSnap.ancestors[i];
        writeScrollOffset(anc.el, 'scrollTop', anc.top);
        writeScrollOffset(anc.el, 'scrollLeft', anc.left);
      }
      if (allowAnchor && visibleAnchor) {
        compensateAnchorShift(root, visibleAnchor);
      }
    };

    // 1. Header
    const header = createEl('div', 'ah-header');
    const titleWrap = createEl('div', 'ah-title-wrap');
    safeAppendChild(titleWrap, createEl('h2', 'ah-title', t.title));
    safeAppendChild(titleWrap, createEl('p', 'ah-subtitle', t.subtitle));
    safeAppendChild(header, titleWrap);

    const actions = createEl('div', 'ah-header-actions');
    if (lastState && lastState.host) {
      safeAppendChild(actions, 
        createEl('span', 'ah-meta-pill', `${t.hostLabel} v${lastState.host.version || '3.0.1'}`)
      );
      if (lastState.host.buildSha8) {
        safeAppendChild(actions, createEl('span', 'ah-meta-pill', `${t.buildLabel} ${lastState.host.buildSha8}`));
      }
    }
    const langGroup = createEl('div', 'ah-lang-switch');
    safeSetAttribute(langGroup, 'role', 'group');
    safeSetAttribute(langGroup, 'aria-label', t.langSwitchAria);
    safeSetAttribute(langGroup, 'data-ah-control', 'language-switch');
    const langDefs = [
      { code: 'ko', label: t.langKo },
      { code: 'en', label: t.langEn },
    ];
    for (let i = 0; i < langDefs.length; i += 1) {
      const def = langDefs[i];
      const lBtn = createEl('button', 'ah-lang-btn', def.label);
      safeSetAttribute(lBtn, 'type', 'button');
      safeSetAttribute(lBtn, 'data-ah-lang', def.code);
      safeSetAttribute(lBtn, 'aria-pressed', lang === def.code ? 'true' : 'false');
      onTrusted(lBtn, 'click', () => {
        setLanguage(def.code);
      });
      safeAppendChild(langGroup, lBtn);
    }
    safeAppendChild(actions, langGroup);

    const refreshBtn = createEl('button', 'ah-btn', isLoading ? t.refreshing : t.refresh);
    safeSetAttribute(refreshBtn, 'type', 'button');
    refreshBtn.disabled = isLoading;
    onTrusted(refreshBtn, 'click', () => {
      void refresh();
    });
    safeAppendChild(actions, refreshBtn);
    safeAppendChild(header, actions);
    safeAppendChild(root, header);

    if (lastError) {
      const errBanner = createEl('div', 'ah-banner ah-banner--error', lastError);
      safeSetAttribute(errBanner, 'role', 'alert');
      safeAppendChild(root, errBanner);
    } else if (flashMessage) {
      const okBanner = createEl('div', 'ah-banner ah-banner--ok', flashMessage);
      safeSetAttribute(okBanner, 'role', 'status');
      safeAppendChild(root, okBanner);
    }

    if (!lastState) {
      safeAppendChild(root, createEl('div', 'ah-empty', isLoading ? t.loading : t.loadError));
      restoreScrollState(false);
      return;
    }

    const summary = lastState.summary || {
      totalCount: 0,
      desktopActiveCount: 0,
      remoteEligibleCount: 0,
      remoteEnabledCount: 0,
    };
    const bundle = lastState.remoteBundle || {
      built: false,
      needsRebuild: true,
      buildSha8: null,
      buildCommand: 'addon-host --build-remote',
      hasBookmarklet: false,
      bookmarkletText: null,
    };

    // 2. Summary cards
    const summaryGrid = createEl('div', 'ah-summary-grid');

    const statDesktop = createEl('div', 'ah-stat-card');
    safeAppendChild(statDesktop, createEl('div', 'ah-stat-label', t.summaryDesktop));
    const desktopRow = createEl('div', 'ah-stat-value-row');
    safeAppendChild(desktopRow, 
      createEl('span', 'ah-stat-value ah-stat-value--ok', `${summary.desktopActiveCount} / ${summary.totalCount}`)
    );
    safeAppendChild(statDesktop, desktopRow);
    safeAppendChild(statDesktop, createEl('div', 'ah-stat-sub', `${t.summaryDesktopSub}: ${summary.totalCount}`));
    safeAppendChild(summaryGrid, statDesktop);

    const statRemote = createEl('div', 'ah-stat-card');
    safeAppendChild(statRemote, createEl('div', 'ah-stat-label', t.summaryRemote));
    const remoteRow = createEl('div', 'ah-stat-value-row');
    safeAppendChild(remoteRow, 
      createEl('span', 'ah-stat-value', `${summary.remoteEnabledCount} / ${summary.remoteEligibleCount}`)
    );
    safeAppendChild(statRemote, remoteRow);
    safeAppendChild(statRemote, createEl('div', 'ah-stat-sub', `${t.summaryRemoteSub}: ${summary.remoteEligibleCount}`));
    safeAppendChild(summaryGrid, statRemote);

    const statBundle = createEl('div', 'ah-stat-card');
    safeAppendChild(statBundle, createEl('div', 'ah-stat-label', t.summaryBundle));
    const bundleRow = createEl('div', 'ah-stat-value-row');
    const bundleLabel = !bundle.built
      ? t.bundleNotBuilt
      : bundle.needsRebuild
        ? t.bundleNeedsRebuild
        : t.bundleUpToDate;
    const bundleValueClass = !bundle.built || bundle.needsRebuild ? 'ah-stat-value ah-stat-value--warn' : 'ah-stat-value ah-stat-value--ok';
    safeAppendChild(bundleRow, createEl('span', bundleValueClass, bundleLabel));
    safeAppendChild(statBundle, bundleRow);
    safeAppendChild(statBundle, 
      createEl('div', 'ah-stat-sub', bundle.buildSha8 ? `SHA ${bundle.buildSha8}` : 'remote-dist')
    );
    safeAppendChild(summaryGrid, statBundle);

    safeAppendChild(root, summaryGrid);

    // 3. Addon list
    const registeredPages =
      settingsPageCoordinator && typeof settingsPageCoordinator.listSettingsPages === 'function'
        ? settingsPageCoordinator.listSettingsPages()
        : [];
    const pagesByPlugin = new Map();
    for (let p = 0; p < registeredPages.length; p += 1) {
      const pg = registeredPages[p];
      if (!pg || !pg.pluginId) continue;
      if (!pagesByPlugin.has(pg.pluginId)) pagesByPlugin.set(pg.pluginId, []);
      pagesByPlugin.get(pg.pluginId).push(pg);
    }
    const renderedPageKeys = new Set();

    appendHostUpdateCard(root, t);
    appendGitHubInstallCard(root, t);

    safeAppendChild(root, createEl('h3', 'ah-section-title', t.sectionAddons));
    const addons = Array.isArray(lastState.addons) ? lastState.addons : [];
    if (addons.length === 0) {
      const empty = createEl('div', 'ah-empty');
      safeAppendChild(empty, createEl('div', 'ah-empty-title', t.emptyTitle));
      safeAppendChild(empty, createEl('div', 'ah-empty-body', t.emptyBody));
      safeAppendChild(root, empty);
    } else {
      const list = createEl('div', 'ah-addon-list');
      for (let i = 0; i < addons.length; i += 1) {
        const addon = addons[i];
        const card = createEl('div', 'ah-addon-card');
        safeSetAttribute(card, 'data-plugin-id', addon.pluginId);

        const main = createEl('div', 'ah-addon-main');
        const top = createEl('div', 'ah-addon-top');
        safeAppendChild(top, createEl('span', 'ah-addon-name', addon.displayName || addon.pluginId));
        safeAppendChild(top, createEl('span', 'ah-addon-ver', `v${addon.version || '0.0.0'}`));
        if (addon.displayName && addon.displayName !== addon.pluginId) {
          safeAppendChild(top, createEl('span', 'ah-addon-id', addon.pluginId));
        }
        safeAppendChild(main, top);

        const badges = createEl('div', 'ah-badge-row');
        safeAppendChild(badges, buildDesktopStatusBadge(addon, t, createBadge, safeSetAttribute));

        if (addon.trustLevel === 'trusted') {
          safeAppendChild(badges, 
            createBadge(addon.trustApproved ? t.trustApproved : t.trustUnapproved, addon.trustApproved ? 'neutral' : 'warn')
          );
        } else {
          safeAppendChild(badges, createBadge(t.trustRestricted, 'neutral'));
        }

        const caps = Array.isArray(addon.capabilities) ? addon.capabilities : [];
        if (caps.includes('renderer')) safeAppendChild(badges, createBadge(t.capRenderer, 'neutral'));
        if (caps.includes('mainHook')) safeAppendChild(badges, createBadge(t.capMainHook, 'neutral'));
        if (addon.hasSettingsBridge) safeAppendChild(badges, createBadge(t.capSettings, 'neutral'));
        if (addon.hasConfigBridge) safeAppendChild(badges, createBadge(t.capConfig, 'neutral'));
        if (addon.updateSource) {
          safeAppendChild(badges, createBadge(`${t.boundSourcePrefix}: ${addon.updateSource}`, 'neutral'));
        }
        if (addon.updateAvailable && addon.latestVersion) {
          safeAppendChild(badges, createBadge(`${t.hostUpdateAvailLabel} v${addon.latestVersion}`, 'ok', true));
        }
        safeAppendChild(main, badges);
        safeAppendChild(card, main);

        // Right control: Plugin Settings Page button(s) + Update + Trust Approve/Revoke + Remote Web visibility toggle
        const ctrl = createEl('div', 'ah-addon-control');
        const pluginPages = pagesByPlugin.get(addon.pluginId) || [];
        const canUpdateAddon =
          Boolean(addon.updateAvailable && addon.updateTrustedSource) &&
          typeof hostBridge?.applyPluginUpdate === 'function';
        const canBindSource =
          !addon.updateSource && typeof hostBridge?.bindPluginUpdateSource === 'function';
        const canApprove =
          addon.trustLevel === 'trusted' &&
          addon.trustApproved === false &&
          typeof hostBridge?.approveAddonTrust === 'function';
        const canRevoke =
          addon.trustLevel === 'trusted' &&
          addon.trustApproved === true &&
          typeof hostBridge?.revokeAddonTrust === 'function';
        const hasSettingsBtns =
          pluginPages.length > 0 && settingsPageCoordinator && typeof settingsPageCoordinator.openSettingsPage === 'function';
        if (hasSettingsBtns || canUpdateAddon || canBindSource || canApprove || canRevoke) {
          const actionRow = createEl('div', 'ah-addon-actions');
          if (hasSettingsBtns) {
            for (let j = 0; j < pluginPages.length; j += 1) {
              const page = pluginPages[j];
              const pageKey = `${addon.pluginId}:${page.id}`;
              renderedPageKeys.add(pageKey);
              const btnLabel = pluginPages.length === 1 ? t.openSettings : page.title;
              const openBtn = createEl('button', 'ah-btn ah-btn-primary', btnLabel);
              safeSetAttribute(openBtn, 'type', 'button');
              safeSetAttribute(openBtn, 'title', page.title);
              safeSetAttribute(openBtn, 'aria-label', page.title);
              safeSetAttribute(openBtn, 'data-ah-settings-page', pageKey);
              onTrusted(openBtn, 'click', () => {
                settingsPageCoordinator.openSettingsPage(addon.pluginId, page.id);
              });
              safeAppendChild(actionRow, openBtn);
            }
          }
          if (canUpdateAddon) {
            const isUpdating = pendingPluginUpdateIds.has(addon.pluginId);
            const updBtn = createEl(
              'button',
              'ah-btn ah-btn-primary',
              isUpdating ? t.updatingAddonBtn : `v${addon.latestVersion} ${t.updateAddonBtn}`
            );
            safeSetAttribute(updBtn, 'type', 'button');
            safeSetAttribute(updBtn, 'data-ah-update-plugin', addon.pluginId);
            updBtn.disabled = isUpdating;
            onTrusted(updBtn, 'click', () => {
              void handleApplyPluginUpdate(addon, t);
            });
            safeAppendChild(actionRow, updBtn);
          } else if (canBindSource) {
            const bindBtn = createEl('button', 'ah-btn', t.bindSourceBtn);
            safeSetAttribute(bindBtn, 'type', 'button');
            safeSetAttribute(bindBtn, 'data-ah-bind-source', addon.pluginId);
            onTrusted(bindBtn, 'click', () => {
              bindSourcePluginId = bindSourcePluginId === addon.pluginId ? null : addon.pluginId;
              bindSourceInput = '';
              renderPanel();
            });
            safeAppendChild(actionRow, bindBtn);
          }
          if (canApprove) {
            const isTrustPending = pendingTrustIds.has(addon.pluginId);
            const appBtn = createEl('button', 'ah-btn ah-btn-warn', isTrustPending ? t.approvingTrust : t.approveTrust);
            safeSetAttribute(appBtn, 'type', 'button');
            safeSetAttribute(appBtn, 'data-ah-approve-trust', addon.pluginId);
            appBtn.disabled = isTrustPending;
            onTrusted(appBtn, 'click', () => {
              confirmTrustPluginId = confirmTrustPluginId === addon.pluginId ? null : addon.pluginId;
              confirmRevokePluginId = null;
              renderPanel();
            });
            safeAppendChild(actionRow, appBtn);
          } else if (canRevoke) {
            const isTrustPending = pendingTrustIds.has(addon.pluginId);
            const revBtn = createEl('button', 'ah-btn', isTrustPending ? t.revokingTrust : t.revokeTrust);
            safeSetAttribute(revBtn, 'type', 'button');
            safeSetAttribute(revBtn, 'data-ah-revoke-trust', addon.pluginId);
            revBtn.disabled = isTrustPending;
            onTrusted(revBtn, 'click', () => {
              confirmRevokePluginId = confirmRevokePluginId === addon.pluginId ? null : addon.pluginId;
              confirmTrustPluginId = null;
              renderPanel();
            });
            safeAppendChild(actionRow, revBtn);
          }
          safeAppendChild(ctrl, actionRow);
        }
        const toggleRow = createEl('div', 'ah-toggle-row');
        const toggleLabel = createEl('span', 'ah-toggle-label', t.remoteToggleLabel);
        safeAppendChild(toggleRow, toggleLabel);

        const isPending = pendingToggleIds.has(addon.pluginId);
        const switchBtn = createEl('button', 'ah-switch');
        safeSetAttribute(switchBtn, 'type', 'button');
        safeSetAttribute(switchBtn, 'role', 'switch');
        safeSetAttribute(switchBtn, 'aria-label', `${addon.displayName || addon.pluginId} ${t.remoteToggleLabel}`);
        safeSetAttribute(switchBtn, 'aria-checked', addon.remoteEnabled ? 'true' : 'false');
        safeSetAttribute(switchBtn, 'data-remote-toggle', addon.pluginId);
        if (isPending) safeSetAttribute(switchBtn, 'aria-busy', 'true');
        switchBtn.disabled = !addon.remoteToggleable || isPending;
        safeAppendChild(switchBtn, createEl('span', 'ah-switch-thumb'));

        if (addon.remoteToggleable) {
          onTrusted(switchBtn, 'click', () => {
            void handleToggleRemote(addon, !addon.remoteEnabled, t);
          });
        }
        safeAppendChild(toggleRow, switchBtn);
        safeAppendChild(ctrl, toggleRow);

        const hintText = addon.remoteToggleable
          ? addon.remoteEnabled
            ? t.remoteToggleOn
            : t.remoteToggleOff
          : resolveRemoteReasonLabel(addon.remoteBlockedReason, t);
        safeAppendChild(ctrl, createEl('div', 'ah-toggle-hint', hintText));
        safeAppendChild(card, ctrl);

        if (bindSourcePluginId === addon.pluginId) {
          safeAppendChild(card, buildBindSourceStrip(addon, t));
        }

        if (addon.trustLevel === 'trusted' && addon.trustApproved === false && confirmTrustPluginId === addon.pluginId) {
          safeAppendChild(card, buildTrustReviewStrip(addon, t));
        } else if (addon.trustLevel === 'trusted' && addon.trustApproved === true && confirmRevokePluginId === addon.pluginId) {
          safeAppendChild(card, buildRevokeReviewStrip(addon, t));
        }

        safeAppendChild(list, card);
      }
      safeAppendChild(root, list);
    }

    const extraPages = registeredPages.filter((pg) => pg && !renderedPageKeys.has(`${pg.pluginId}:${pg.id}`));
    if (extraPages.length > 0 && settingsPageCoordinator && typeof settingsPageCoordinator.openSettingsPage === 'function') {
      safeAppendChild(root, createEl('h3', 'ah-section-title', t.sectionPluginPages));
      const extraBar = createEl('div', 'ah-plugin-pages-bar');
      for (let e = 0; e < extraPages.length; e += 1) {
        const pg = extraPages[e];
        const pageKey = `${pg.pluginId}:${pg.id}`;
        const btn = createEl('button', 'ah-btn ah-btn-primary', pg.title);
        safeSetAttribute(btn, 'type', 'button');
        safeSetAttribute(btn, 'data-ah-settings-page', pageKey);
        onTrusted(btn, 'click', () => {
          settingsPageCoordinator.openSettingsPage(pg.pluginId, pg.id);
        });
        safeAppendChild(extraBar, btn);
      }
      safeAppendChild(root, extraBar);
    }

    // 3.5 Native Host Remote Bridge Card
    const rb = lastState.remoteBridge && typeof lastState.remoteBridge === 'object' ? lastState.remoteBridge : null;
    if (rb) {
      if (!bridgeDraft) {
        bridgeDraft = {
          port: String(rb.port || 19384),
          bindHost: rb.bindHost || '127.0.0.1',
          publicUrl: rb.publicUrl || '',
        };
      }
      const bridgeCard = createEl('div', 'ah-sync-card');
      safeSetAttribute(bridgeCard, 'data-ah-section', 'remote-bridge');
      const bridgeHead = createEl('div', 'ah-sync-head');
      safeAppendChild(bridgeHead, createEl('h3', 'ah-sync-title', t.bridgeTitle));

      const bridgeHeadRight = createEl('div', 'ah-toggle-row');
      const statusText = rb.running
        ? `${t.bridgeStatusRunning} · :${rb.listeningPort || rb.port}`
        : t.bridgeStatusStopped;
      safeAppendChild(bridgeHeadRight, createBadge(statusText, rb.running ? 'ok' : 'neutral', true));

      const bridgeSwitch = createEl('button', 'ah-switch');
      safeSetAttribute(bridgeSwitch, 'type', 'button');
      safeSetAttribute(bridgeSwitch, 'role', 'switch');
      safeSetAttribute(bridgeSwitch, 'aria-label', t.bridgeToggleLabel);
      safeSetAttribute(bridgeSwitch, 'aria-checked', rb.enabled ? 'true' : 'false');
      safeSetAttribute(bridgeSwitch, 'data-ah-bridge-toggle', '1');
      bridgeSwitch.disabled = bridgeBusy || typeof hostBridge.configureRemoteBridge !== 'function';
      safeAppendChild(bridgeSwitch, createEl('span', 'ah-switch-thumb'));
      onTrusted(bridgeSwitch, 'click', () => {
        const nextPort = Number(bridgeDraft.port);
        void handleConfigureBridge(
          {
            enabled: !rb.enabled,
            bindHost: bridgeDraft.bindHost,
            ...(Number.isInteger(nextPort) ? { port: nextPort } : {}),
            publicUrl: bridgeDraft.publicUrl,
          },
          t
        );
      });
      safeAppendChild(bridgeHeadRight, bridgeSwitch);
      safeAppendChild(bridgeHead, bridgeHeadRight);
      safeAppendChild(bridgeCard, bridgeHead);

      safeAppendChild(bridgeCard, createEl('p', 'ah-sync-desc', t.bridgeDesc));
      if (rb.error) {
        const bErr = createEl('div', 'ah-banner ah-banner--error', String(rb.error));
        safeAppendChild(bridgeCard, bErr);
      }

      const formGrid = createEl('div', 'ah-bridge-grid');

      const portField = createEl('label', 'ah-field');
      safeAppendChild(portField, createEl('span', 'ah-field-label', t.bridgePortLabel));
      const portInput = createEl('input', 'ah-input');
      safeSetAttribute(portInput, 'type', 'number');
      safeSetAttribute(portInput, 'min', '1024');
      safeSetAttribute(portInput, 'max', '65535');
      safeSetAttribute(portInput, 'data-ah-bridge-port', '1');
      portInput.value = bridgeDraft.port;
      onTrusted(portInput, 'input', () => {
        bridgeDraft.port = String(portInput.value || '').trim();
      });
      safeAppendChild(portField, portInput);
      safeAppendChild(formGrid, portField);

      const bindField = createEl('label', 'ah-field');
      safeAppendChild(bindField, createEl('span', 'ah-field-label', t.bridgeBindLabel));
      const bindSelect = createEl('select', 'ah-select');
      safeSetAttribute(bindSelect, 'data-ah-bridge-bind', '1');
      const optLocal = createEl('option', null, t.bridgeBindLocal);
      optLocal.value = '127.0.0.1';
      const optAll = createEl('option', null, t.bridgeBindAll);
      optAll.value = '0.0.0.0';
      safeAppendChild(bindSelect, optLocal);
      safeAppendChild(bindSelect, optAll);
      bindSelect.value = bridgeDraft.bindHost === '0.0.0.0' ? '0.0.0.0' : '127.0.0.1';
      onTrusted(bindSelect, 'change', () => {
        bridgeDraft.bindHost = bindSelect.value === '0.0.0.0' ? '0.0.0.0' : '127.0.0.1';
      });
      safeAppendChild(bindField, bindSelect);
      safeAppendChild(formGrid, bindField);

      const pubField = createEl('label', 'ah-field ah-field--full');
      safeAppendChild(pubField, createEl('span', 'ah-field-label', t.bridgePublicUrlLabel));
      const pubInput = createEl('input', 'ah-input');
      safeSetAttribute(pubInput, 'type', 'url');
      safeSetAttribute(pubInput, 'placeholder', t.bridgePublicUrlPlaceholder);
      safeSetAttribute(pubInput, 'data-ah-bridge-public-url', '1');
      pubInput.value = bridgeDraft.publicUrl;
      onTrusted(pubInput, 'input', () => {
        bridgeDraft.publicUrl = String(pubInput.value || '').trim();
      });
      safeAppendChild(pubField, pubInput);
      safeAppendChild(formGrid, pubField);

      safeAppendChild(bridgeCard, formGrid);

      const bridgeActions = createEl('div', 'ah-delivery-row');
      const saveBridgeBtn = createEl('button', 'ah-btn ah-btn-primary', bridgeBusy ? t.bridgeSaving : t.bridgeSave);
      safeSetAttribute(saveBridgeBtn, 'type', 'button');
      safeSetAttribute(saveBridgeBtn, 'data-ah-bridge-save', '1');
      saveBridgeBtn.disabled = bridgeBusy || typeof hostBridge.configureRemoteBridge !== 'function';
      onTrusted(saveBridgeBtn, 'click', () => {
        const nextPort = Number(bridgeDraft.port);
        void handleConfigureBridge(
          {
            enabled: rb.enabled,
            bindHost: bridgeDraft.bindHost,
            ...(Number.isInteger(nextPort) ? { port: nextPort } : {}),
            publicUrl: bridgeDraft.publicUrl,
          },
          t
        );
      });
      safeAppendChild(bridgeActions, saveBridgeBtn);

      if (rb.hasPairingCode === true && typeof hostBridge.copyRemotePairingCode === 'function') {
        const copyPairBtn = createEl('button', 'ah-btn ah-btn-primary', t.bridgeCopyPairing);
        safeSetAttribute(copyPairBtn, 'type', 'button');
        safeSetAttribute(copyPairBtn, 'data-ah-bridge-copy-pairing', '1');
        onTrusted(copyPairBtn, 'click', () => {
          void handleCopyBridgeSecret(copyPairBtn, 'copyRemotePairingCode', t);
        });
        safeAppendChild(bridgeActions, copyPairBtn);
      }

      if (rb.hasBundleUpdateUrl === true && typeof hostBridge.copyRemoteBundleUpdateUrl === 'function') {
        const copyBundleUrlBtn = createEl('button', 'ah-btn ah-btn-primary', t.bridgeCopyBundleUrl);
        safeSetAttribute(copyBundleUrlBtn, 'type', 'button');
        safeSetAttribute(copyBundleUrlBtn, 'data-ah-bridge-copy-bundle-url', '1');
        onTrusted(copyBundleUrlBtn, 'click', () => {
          void handleCopyBridgeSecret(copyBundleUrlBtn, 'copyRemoteBundleUpdateUrl', t);
        });
        safeAppendChild(bridgeActions, copyBundleUrlBtn);
      }

      if (typeof hostBridge.rotateRemoteBridgeToken === 'function') {
        const rotateBtn = createEl('button', 'ah-btn', t.bridgeRotateToken);
        safeSetAttribute(rotateBtn, 'type', 'button');
        safeSetAttribute(rotateBtn, 'data-ah-bridge-rotate-token', '1');
        rotateBtn.disabled = bridgeBusy;
        onTrusted(rotateBtn, 'click', () => {
          void handleRotateBridgeToken(t);
        });
        safeAppendChild(bridgeActions, rotateBtn);
      }
      safeAppendChild(bridgeCard, bridgeActions);

      if (rb.connectUrl) {
        const maskedHint = `${t.bridgePairingLabel}: ${rb.connectUrl}${rb.tokenHint ? ` · token ${rb.tokenHint}` : ''}`;
        safeAppendChild(bridgeCard, createEl('p', 'ah-install-guide', maskedHint));
      }
      if (rb.hasBundleUpdateUrl === true) {
        safeAppendChild(bridgeCard, createEl('p', 'ah-install-guide', t.bridgeBundleHint));
      }

      safeAppendChild(root, bridgeCard);
    }

    // 4. Remote Web Bundle Sync Footer
    const needsAttention = !bundle.built || bundle.needsRebuild;
    const syncCard = createEl('div', needsAttention ? 'ah-sync-card ah-sync-card--warn' : 'ah-sync-card');
    const syncHead = createEl('div', 'ah-sync-head');
    const syncTitleText = !bundle.built
      ? t.syncTitleNotBuilt
      : bundle.needsRebuild
        ? t.syncTitleNeedsRebuild
        : t.syncTitleUpToDate;
    safeAppendChild(syncHead, createEl('h3', 'ah-sync-title', syncTitleText));
    safeAppendChild(syncHead, createBadge(bundleLabel, needsAttention ? 'warn' : 'ok', true));
    safeAppendChild(syncCard, syncHead);

    const syncDescText = !bundle.built
      ? t.syncDescNotBuilt
      : bundle.needsRebuild
        ? t.syncDescNeedsRebuild
        : t.syncDescUpToDate;
    safeAppendChild(syncCard, createEl('p', 'ah-sync-desc', syncDescText));

    const cmdRow = createEl('div', 'ah-cmd-row');
    const buildCmd = bundle.buildCommand || 'addon-host --build-remote';
    safeAppendChild(cmdRow, createEl('code', 'ah-cmd-code', buildCmd));

    const hasRebuildBridge = typeof hostBridge.rebuildRemoteBundle === 'function';
    const canRebuildInApp = hasRebuildBridge && bundle.canRebuildInApp !== false;
    const rebuildUnavailableHint =
      bundle.cliMetaError === 'ERR_HOST_CLI_ENTRY_MISSING'
        ? t.rebuildUnavailableCliMissing
        : t.rebuildUnavailableGeneric;
    if (hasRebuildBridge) {
      const rebuildBtn = createEl(
        'button',
        canRebuildInApp && needsAttention ? 'ah-btn ah-btn-primary' : 'ah-btn',
        rebuildBusy ? t.rebuilding : t.rebuildNow
      );
      safeSetAttribute(rebuildBtn, 'type', 'button');
      safeSetAttribute(rebuildBtn, 'data-ah-action', 'rebuild-bundle');
      if (!canRebuildInApp) {
        safeSetAttribute(rebuildBtn, 'data-ah-rebuild-unavailable', 'true');
        safeSetAttribute(rebuildBtn, 'aria-disabled', 'true');
        safeSetAttribute(rebuildBtn, 'title', rebuildUnavailableHint);
      }
      rebuildBtn.disabled = rebuildBusy || !canRebuildInApp;
      onTrusted(rebuildBtn, 'click', () => {
        if (canRebuildInApp) {
          void handleRebuildBundle(t);
        }
      });
      safeAppendChild(cmdRow, rebuildBtn);
    }

    const copyCmdBtn = createEl('button', needsAttention && !canRebuildInApp ? 'ah-btn ah-btn-primary' : 'ah-btn', t.copyCommand);
    safeSetAttribute(copyCmdBtn, 'type', 'button');
    safeSetAttribute(copyCmdBtn, 'data-ah-action', 'copy-command');
    onTrusted(copyCmdBtn, 'click', () => {
      void copyText(buildCmd, copyCmdBtn, t);
    });
    safeAppendChild(cmdRow, copyCmdBtn);
    safeAppendChild(syncCard, cmdRow);

    if (hasRebuildBridge && !canRebuildInApp) {
      const hintEl = createEl('p', 'ah-install-guide ah-install-guide--warn', rebuildUnavailableHint);
      safeSetAttribute(hintEl, 'role', 'status');
      safeSetAttribute(hintEl, 'data-ah-rebuild-unavailable-hint', '1');
      safeAppendChild(syncCard, hintEl);
    }

    const canCopyExtension = Boolean(
      bundle.built && bundle.hasExtension && typeof bundle.extensionDir === 'string' && bundle.extensionDir.length > 0
    );
    const canCopyUserscript = Boolean(
      bundle.built && bundle.hasUserscript && typeof bundle.userscriptPath === 'string' && bundle.userscriptPath.length > 0
    );
    const canCopyServeCommand = Boolean(
      canCopyUserscript && typeof bundle.serveCommand === 'string' && bundle.serveCommand.length > 0
    );
    const canCopyBookmarklet = Boolean(
      typeof bundle.bookmarkletText === 'string' &&
        bundle.bookmarkletText.length > 0 &&
        (bundle.bookmarkletRunnable === true ||
          (bundle.bookmarkletRunnable === undefined &&
            bundle.hasBookmarklet === true &&
            bundle.bookmarkletText.length <= 65536))
    );

    if (canCopyUserscript || canCopyServeCommand || canCopyExtension || canCopyBookmarklet) {
      const deliveryRow = createEl('div', 'ah-delivery-row');
      if (canCopyUserscript) {
        const copyUserBtn = createEl(
          'button',
          !needsAttention ? 'ah-btn ah-btn-primary' : 'ah-btn',
          t.copyUserscriptPath
        );
        safeSetAttribute(copyUserBtn, 'type', 'button');
        safeSetAttribute(copyUserBtn, 'data-ah-action', 'copy-userscript-path');
        onTrusted(copyUserBtn, 'click', () => {
          void copyText(bundle.userscriptPath, copyUserBtn, t);
        });
        safeAppendChild(deliveryRow, copyUserBtn);
      }
      if (canCopyServeCommand) {
        const copyServeBtn = createEl('button', 'ah-btn', t.copyServeCommand);
        safeSetAttribute(copyServeBtn, 'type', 'button');
        safeSetAttribute(copyServeBtn, 'data-ah-action', 'copy-serve-command');
        onTrusted(copyServeBtn, 'click', () => {
          void copyText(bundle.serveCommand, copyServeBtn, t);
        });
        safeAppendChild(deliveryRow, copyServeBtn);
      }
      if (canCopyExtension) {
        const copyExtBtn = createEl(
          'button',
          !needsAttention && !canCopyUserscript ? 'ah-btn ah-btn-primary' : 'ah-btn',
          t.copyExtensionPath
        );
        safeSetAttribute(copyExtBtn, 'type', 'button');
        safeSetAttribute(copyExtBtn, 'data-ah-action', 'copy-extension-path');
        onTrusted(copyExtBtn, 'click', () => {
          void copyText(bundle.extensionDir, copyExtBtn, t);
        });
        safeAppendChild(deliveryRow, copyExtBtn);
      }
      if (canCopyBookmarklet) {
        const copyBmBtn = createEl('button', 'ah-btn', t.copyBookmarklet);
        safeSetAttribute(copyBmBtn, 'type', 'button');
        safeSetAttribute(copyBmBtn, 'data-ah-action', 'copy-bookmarklet');
        onTrusted(copyBmBtn, 'click', () => {
          void copyText(bundle.bookmarkletText, copyBmBtn, t);
        });
        safeAppendChild(deliveryRow, copyBmBtn);
      }
      safeAppendChild(syncCard, deliveryRow);
    }

    if (canCopyUserscript) {
      safeAppendChild(syncCard, createEl('p', 'ah-install-guide', t.userscriptGuide));
    } else if (canCopyExtension) {
      safeAppendChild(syncCard, createEl('p', 'ah-install-guide', t.extensionGuide));
    }

    safeAppendChild(root, syncCard);
    restoreScrollState(true);
  }

  function refresh() {
    if (disposed || typeof hostBridge?.getHostAdminState !== 'function') {
      return makeResolvedPromise({ ok: false, reason: 'ERR_HOST_ADMIN_UNAVAILABLE' });
    }
    const lang = getLanguage();
    const t = COPY[lang] || COPY.en;
    isLoading = true;
    lastError = null;
    if (isOpen) renderPanel();
    const finish = () => {
      isLoading = false;
      if (!disposed && isOpen) renderPanel();
    };
    return invokePromiseSafe(
      () => hostBridge.getHostAdminState(),
      (res) => {
        if (res?.ok === true) {
          lastState = res;
          bridgeDraft = null;
        } else {
          lastError = formatErrDetail(t.loadError, res?.reason);
        }
        finish();
        return res;
      },
      (err) => {
        lastError = formatErrDetail(t.loadError, err?.message);
        finish();
        return { ok: false, reason: err?.message || String(err) };
      }
    );
  }

  function closePluginPane({ restoreNative = true } = {}) {
    if (!activePluginPageKey && !activePluginCloseFn && !pluginPaneHostElement) return false;
    const closer = activePluginCloseFn;
    activePluginCloseFn = null;
    activePluginPageKey = null;
    updatePluginNavVisualState(null);
    if (pluginShadowRoot) {
      while (pluginShadowRoot.firstChild) safeRemoveChild(pluginShadowRoot, pluginShadowRoot.firstChild);
    }
    if (pluginPaneHostElement && pluginPaneHostElement.style) {
      pluginPaneHostElement.style.display = 'none';
    }
    if (typeof closer === 'function') {
      try {
        closer();
      } catch (_err) {}
    }
    if (restoreNative && !isOpen) {
      restoreNativeActiveSiblings();
      lastActiveTheme = null;
      restoreNativeContentChildren();
    }
    return true;
  }

  function canMountInline() {
    return Boolean(!disposed && mountedContentPane && mountedContentPane.isConnected);
  }

  function mountInlinePage({ pluginMeta, pageId, key, title, kind, spec, showLocaleSwitch = true, onClosed }) {
    if (!canMountInline()) return null;

    closePanel({ restoreNative: false });
    closePluginPane({ restoreNative: false });

    const activeTheme = ensureNativeSuppressed();
    hideOtherContentChildren();

    if (!pluginPaneHostElement || pluginPaneHostElement.parentElement !== mountedContentPane) {
      pluginPaneHostElement = safeCreateElement('div');
      safeSetAttribute(pluginPaneHostElement, PLUGIN_PANE_ATTR, 'true');
      applyShieldAttributes(pluginPaneHostElement, extraNoTranslateAttributes, safeSetAttribute);
      pluginPaneHostElement.style.width = '100%';
      pluginPaneHostElement.style.height = '100%';
      pluginPaneHostElement.style.overflow = 'hidden';
      pluginShadowRoot =
        domPrims.hasNativeDom || typeof pluginPaneHostElement.attachShadow === 'function'
          ? safeAttachShadow(pluginPaneHostElement, 'open')
          : pluginPaneHostElement;
      safeAppendChild(mountedContentPane, pluginPaneHostElement);
    }
    safeSetAttribute(pluginPaneHostElement, 'data-addon-host-owner', pluginMeta.pluginId);
    safeSetAttribute(pluginPaneHostElement, 'data-addon-host-settings-page', key);
    safeSetAttribute(pluginPaneHostElement, 'data-ag-surface-mode', 'inline-settings');

    while (pluginShadowRoot.firstChild) {
      safeRemoveChild(pluginShadowRoot, pluginShadowRoot.firstChild);
    }

    const tokenCss = themeAndI18n ? themeAndI18n.buildTokenCss(themeAndI18n.getSnapshot().mode) : '';
    const styleEl = safeCreateElement('style');
    styleEl.textContent = `${tokenCss}\n${SCHEMA_UI_CSS}\n${INLINE_PLUGIN_PANE_CSS}`;
    safeAppendChild(pluginShadowRoot, styleEl);

    const isCanvas = kind === 'canvas';
    const pageWrap = createEl('div', isCanvas ? 'ag-inline-page ag-inline-page--canvas' : 'ag-inline-page');
    const header = createEl('div', isCanvas ? 'ag-inline-header ag-inline-header--compact' : 'ag-inline-header');
    let titleEl = null;
    if (!isCanvas) {
      titleEl = createEl('h2', 'ag-inline-title', title);
      safeAppendChild(header, titleEl);
    }
    const headerActions = createEl('div', 'ag-inline-header-actions');
    const badge = createEl('span', 'ag-ui-attribution', `Addon: ${String(pluginMeta.displayName || pluginMeta.pluginId)}`);
    safeSetAttribute(badge, 'data-addon-host-attribution', '1');
    safeAppendChild(headerActions, badge);

    let localeSwitch = null;
    if (showLocaleSwitch !== false && themeAndI18n && typeof themeAndI18n.setLocale === 'function') {
      localeSwitch = createHeaderLocaleSwitch(doc, themeAndI18n);
      safeAppendChild(headerActions, localeSwitch.element);
    }
    safeAppendChild(header, headerActions);
    safeAppendChild(pageWrap, header);

    const bodyEl = createEl('div', 'ag-inline-body');
    safeAppendChild(pageWrap, bodyEl);
    safeAppendChild(pluginShadowRoot, pageWrap);

    let closed = false;
    let schemaController = null;
    let unsubTitleLocale = null;
    if (titleEl && spec && typeof spec.getTitle === 'function' && themeAndI18n && typeof themeAndI18n.onLocaleDidChange === 'function') {
      try {
        unsubTitleLocale = themeAndI18n.onLocaleDidChange(() => {
          if (closed || !titleEl) return;
          try {
            const nextTitle = spec.getTitle();
            if (typeof nextTitle === 'string' && nextTitle.trim()) {
              titleEl.textContent = nextTitle.trim();
            }
          } catch (_e) {}
        });
      } catch (_e) {
        unsubTitleLocale = null;
      }
    }

    const notifyClosedOnce = () => {
      if (closed) return;
      closed = true;
      if (typeof unsubTitleLocale === 'function') {
        try {
          unsubTitleLocale();
        } catch (_e) {}
        unsubTitleLocale = null;
      }
      if (localeSwitch && typeof localeSwitch.dispose === 'function') {
        try {
          localeSwitch.dispose();
        } catch (_e) {}
        localeSwitch = null;
      }
      if (typeof onClosed === 'function') {
        try {
          onClosed();
        } catch (_e) {}
      }
      if (spec && typeof spec.onClose === 'function') {
        try {
          spec.onClose();
        } catch (_e) {}
      }
    };

    const handle = Object.freeze({
      kind: 'inline-settings',
      surfaceMode: 'inline-settings',
      element: pluginPaneHostElement,
      bodyEl,
      attributionBadge: badge,
      getPlacement: () => null,
      reposition: () => null,
      update(nextTree, nextState) {
        if (closed || !schemaController) return;
        schemaController.update(nextTree, nextState);
      },
      setTitle(nextTitle) {
        if (!closed && titleEl && typeof nextTitle === 'string') {
          titleEl.textContent = nextTitle;
        }
      },
      getState: () => (schemaController ? schemaController.getState() : null),
      getElementById: (nodeId) => (schemaController ? schemaController.getElementById(nodeId) : null),
      close() {
        if (closed) return false;
        if (activePluginPageKey === key) {
          closePluginPane({ restoreNative: true });
        } else {
          notifyClosedOnce();
        }
        return true;
      },
    });

    activePluginPageKey = key;
    activePluginCloseFn = notifyClosedOnce;
    pluginPaneHostElement.style.display = 'block';
    updateNavVisualState(false);
    updatePluginNavVisualState(key, activeTheme);

    if (!isCanvas) {
      const tree = typeof spec.getSchema === 'function' ? spec.getSchema() : spec.schema;
      const state = typeof spec.getState === 'function' ? spec.getState() : spec.state || {};
      schemaController = createSchemaUiController(doc, bodyEl, {
        tree,
        state,
        onChange: spec.onChange || null,
        onAction: spec.onAction || null,
      });
    } else if (typeof spec.render === 'function') {
      spec.render(bodyEl, handle);
    }

    return handle;
  }

  function openPanel() {
    if (disposed || !mountedContentPane) return false;
    closePluginPane({ restoreNative: false });
    const activeTheme = ensureNativeSuppressed();
    hideOtherContentChildren();

    if (!paneHostElement || paneHostElement.parentElement !== mountedContentPane) {
      paneHostElement = safeCreateElement('div');
      safeSetAttribute(paneHostElement, PANE_ATTR, 'true');
      applyShieldAttributes(paneHostElement, extraNoTranslateAttributes, safeSetAttribute);
      paneHostElement.style.width = '100%';
      paneHostElement.style.height = '100%';
      paneHostElement.style.overflow = 'hidden';
      shadowRoot = safeAttachShadow(paneHostElement, 'closed');
      safeAppendChild(mountedContentPane, paneHostElement);
    }
    paneHostElement.style.display = 'block';
    isOpen = true;
    updateNavVisualState(true, activeTheme);
    updatePluginNavVisualState(null);
    renderPanel();
    void refresh();
    return true;
  }

  function closePanel({ restoreNative = true } = {}) {
    if (!isOpen && !paneHostElement) return false;
    isOpen = false;
    updateNavVisualState(false);
    if (paneHostElement && paneHostElement.style) {
      paneHostElement.style.display = 'none';
    }
    if (restoreNative && !activePluginPageKey) {
      restoreNativeActiveSiblings();
      lastActiveTheme = null;
      restoreNativeContentChildren();
    }
    return true;
  }

  function detachNavListeners() {
    if (clickHostElement && listClickHandler) {
      try {
        safeRemoveEventListener(clickHostElement, 'click', listClickHandler, true);
      } catch (_err) {}
    }
    clickHostElement = null;
    listClickHandler = null;
  }

  function buildNavItem(referenceItem, lang) {
    let btn;
    if (referenceItem && typeof referenceItem.cloneNode === 'function') {
      btn = referenceItem.cloneNode(true);
      safeRemoveAttribute(btn, 'id');
      safeRemoveAttribute(btn, 'aria-current');
      safeRemoveAttribute(btn, 'data-state');
      safeRemoveAttribute(btn, 'data-active');
      if (btn.tagName && String(btn.tagName).toUpperCase() === 'BUTTON') {
        safeSetAttribute(btn, 'type', 'button');
      }
      if (typeof btn.querySelectorAll === 'function') {
        const innerBtns = btn.querySelectorAll('button');
        for (let i = 0; i < innerBtns.length; i += 1) {
          safeRemoveAttribute(innerBtns[i], 'id');
          safeSetAttribute(innerBtns[i], 'type', 'button');
        }
      }
      replaceLeafText(btn, getNavLabel(lang), doc, safeCreateElement, safeAppendChild);
    } else {
      btn = safeCreateElement('button');
      safeSetAttribute(btn, 'type', 'button');
      btn.textContent = getNavLabel(lang);
    }

    safeSetAttribute(btn, NAV_ATTR, 'true');
    safeSetAttribute(btn, 'role', 'tab');
    safeSetAttribute(btn, 'aria-selected', 'false');
    applyShieldAttributes(btn, extraNoTranslateAttributes, safeSetAttribute);
    if (btn.style && !btn.style.cursor) {
      btn.style.cursor = 'pointer';
    }

    onTrusted(btn, 'click', (ev) => {
      if (ev && typeof ev.preventDefault === 'function') ev.preventDefault();
      if (ev && typeof ev.stopPropagation === 'function') ev.stopPropagation();
      openPanel();
    });

    return btn;
  }

  function findInsertReferenceAfterSettingsGroup(listParent, lastMatchedItem) {
    if (!listParent || !lastMatchedItem || lastMatchedItem.parentElement !== listParent) {
      return null;
    }
    let anchor = lastMatchedItem;
    const siblings = Array.from(listParent.children || []);
    let idx = siblings.indexOf(anchor);
    if (idx === -1) return null;
    // Stay cleanly after any adjacent peer addon slot nav items mounted right after the settings group
    while (idx + 1 < siblings.length) {
      const next = siblings[idx + 1];
      if (
        next &&
        next.getAttribute &&
        (safeGetAttribute(next, 'data-addon-host-slot') || safeGetAttribute(next, 'data-addon-host-owner'))
      ) {
        idx += 1;
        anchor = next;
      } else {
        break;
      }
    }
    return idx + 1 < siblings.length ? siblings[idx + 1] : null;
  }

  function removePluginNavItems() {
    for (let i = 0; i < pluginNavElements.length; i += 1) {
      const el = pluginNavElements[i];
      if (el && el.parentNode && (domPrims.hasNativeDom || typeof el.parentNode.removeChild === 'function')) {
        try {
          safeRemoveChild(el.parentNode, el);
        } catch (_err) {}
      }
    }
    pluginNavElements = [];
  }

  function buildPluginNavItem(referenceItem, page) {
    let btn;
    if (referenceItem && typeof referenceItem.cloneNode === 'function') {
      btn = referenceItem.cloneNode(true);
      safeRemoveAttribute(btn, 'id');
      safeRemoveAttribute(btn, 'aria-current');
      safeRemoveAttribute(btn, 'data-state');
      safeRemoveAttribute(btn, 'data-active');
      if (btn.tagName && String(btn.tagName).toUpperCase() === 'BUTTON') {
        safeSetAttribute(btn, 'type', 'button');
      }
      if (typeof btn.querySelectorAll === 'function') {
        const innerBtns = btn.querySelectorAll('button');
        for (let i = 0; i < innerBtns.length; i += 1) {
          safeRemoveAttribute(innerBtns[i], 'id');
          safeSetAttribute(innerBtns[i], 'type', 'button');
        }
      }
      replaceLeafText(btn, page.title, doc, safeCreateElement, safeAppendChild);
    } else {
      btn = safeCreateElement('button');
      safeSetAttribute(btn, 'type', 'button');
      btn.textContent = page.title;
    }

    const pageKey = `${page.pluginId}:${page.id}`;
    safeSetAttribute(btn, PLUGIN_NAV_ATTR, pageKey);
    safeSetAttribute(btn, 'data-addon-host-owner', page.pluginId);
    safeSetAttribute(btn, 'role', 'tab');
    safeSetAttribute(btn, 'aria-selected', 'false');
    applyShieldAttributes(btn, extraNoTranslateAttributes, safeSetAttribute);
    if (btn.style && !btn.style.cursor) {
      btn.style.cursor = 'pointer';
    }

    onTrusted(btn, 'click', (ev) => {
      if (ev && typeof ev.preventDefault === 'function') ev.preventDefault();
      if (ev && typeof ev.stopPropagation === 'function') ev.stopPropagation();
      if (settingsPageCoordinator && typeof settingsPageCoordinator.openSettingsPage === 'function') {
        settingsPageCoordinator.openSettingsPage(page.pluginId, page.id);
      }
    });

    return btn;
  }

  function syncPluginNavItems() {
    if (disposed || !mountedListParent || !mountedListParent.isConnected || !navElement || !navElement.isConnected) {
      return;
    }
    removePluginNavItems();
    if (!settingsPageCoordinator || typeof settingsPageCoordinator.listSettingsPages !== 'function') {
      return;
    }
    const pages = settingsPageCoordinator.listSettingsPages();
    if (!Array.isArray(pages) || pages.length === 0) return;

    let anchor = navElement;
    for (let i = 0; i < pages.length; i += 1) {
      const page = pages[i];
      if (!page || !page.pluginId || !page.id) continue;
      const btn = buildPluginNavItem(mountedReferenceItem, page);
      const nextSib = anchor.nextSibling || null;
      if (nextSib && (domPrims.hasNativeDom || typeof mountedListParent.insertBefore === 'function')) {
        safeInsertBefore(mountedListParent, btn, nextSib);
      } else if (domPrims.hasNativeDom || typeof mountedListParent.appendChild === 'function') {
        safeAppendChild(mountedListParent, btn);
      }
      pluginNavElements.push(btn);
      anchor = btn;
    }
    if (activePluginPageKey) {
      updatePluginNavVisualState(activePluginPageKey, lastActiveTheme);
    }
  }

  function ensureMount() {
    if (disposed || !doc) return false;

    if (navElement && navElement.isConnected && mountedListParent && mountedListParent.isConnected) {
      const liveLang = getLanguage();
      if (liveLang !== mountedLang) {
        mountedLang = liveLang;
        replaceLeafText(navElement, getNavLabel(liveLang), doc, safeCreateElement, safeAppendChild);
        if (isOpen) renderPanel();
      }
      return true;
    }

    // Previous Settings modal was unmounted; clean stale references
    closePluginPane({ restoreNative: false });
    restoreNativeActiveSiblings();
    lastActiveTheme = null;
    detachNavListeners();
    removePluginNavItems();
    navElement = null;
    navInactiveColor = '';
    paneHostElement = null;
    shadowRoot = null;
    panelStyleEl = null;
    panelRootEl = null;
    pluginPaneHostElement = null;
    pluginShadowRoot = null;
    mountedListParent = null;
    mountedOuterSidebar = null;
    mountedContentPane = null;
    mountedReferenceItem = null;
    mountedLang = null;
    isOpen = false;

    const found = findSettingsSidebarAndContent();
    if (!found) return false;

    const { listParent, outerSidebar, contentPane, referenceItem, lastMatchedItem } = found;
    const existing = listParent.querySelector ? listParent.querySelector(`[${NAV_ATTR}="true"]`) : null;
    if (existing) {
      navElement = existing;
      mountedListParent = listParent;
      mountedOuterSidebar = outerSidebar || listParent;
      mountedContentPane = contentPane;
      mountedReferenceItem = referenceItem || null;
      mountedLang = getLanguage();
      syncPluginNavItems();
      return true;
    }

    const lang = getLanguage();
    try {
      if (referenceItem && win && typeof win.getComputedStyle === 'function') {
        navInactiveColor = String(win.getComputedStyle(referenceItem).color || '');
      }
    } catch (_e) {
      navInactiveColor = '';
    }
    const btn = buildNavItem(referenceItem, lang);
    const insertRef = findInsertReferenceAfterSettingsGroup(listParent, lastMatchedItem);
    if (insertRef && (domPrims.hasNativeDom || typeof listParent.insertBefore === 'function')) {
      safeInsertBefore(listParent, btn, insertRef);
    } else {
      safeAppendChild(listParent, btn);
    }

    mountedListParent = listParent;
    mountedOuterSidebar = outerSidebar || listParent;
    mountedContentPane = contentPane;
    mountedReferenceItem = referenceItem || null;
    mountedLang = lang;
    navElement = btn;
    syncPluginNavItems();

    // Close our panels smoothly whenever the user selects any other tab/item in the sidebar (native OR peer addon)
    const clickHost = mountedOuterSidebar || listParent;
    clickHostElement = clickHost;
    listClickHandler = (ev) => {
      const target = ev && ev.target;
      if (!target || !navElement || (!isOpen && !activePluginPageKey)) return;
      if (target === navElement || (navElement.contains && navElement.contains(target))) {
        return;
      }
      for (let i = 0; i < pluginNavElements.length; i += 1) {
        const pNav = pluginNavElements[i];
        if (pNav && (target === pNav || (pNav.contains && pNav.contains(target)))) {
          return;
        }
      }
      if (clickHost && clickHost.contains && clickHost.contains(target)) {
        closePanel({ restoreNative: false });
        closePluginPane({ restoreNative: true });
        if (!isOpen && !activePluginPageKey) {
          restoreNativeActiveSiblings();
          lastActiveTheme = null;
          restoreNativeContentChildren();
        }
      }
    };
    safeAddEventListener(clickHost, 'click', listClickHandler, true);
    return true;
  }

  function subtreeHasAnchorCandidate(node) {
    if (!node || node.nodeType !== 1) return false;
    if (isInsideExcludedAncestor(node)) return false;
    if (
      typeof node.getAttribute === 'function' &&
      (safeGetAttribute(node, NAV_ATTR) === 'true' || safeGetAttribute(node, 'data-addon-host-ignore') === 'true')
    ) {
      return false;
    }
    if (node.children && node.children.length <= 2 && (node.firstChild || node.textContent)) {
      if (matchAnchorGroupIndex(node.textContent) !== -1) return true;
    }
    if (typeof node.querySelectorAll === 'function') {
      const desc = node.querySelectorAll(NAV_CANDIDATE_SEL);
      for (let i = 0; i < desc.length; i += 1) {
        const d = desc[i];
        if (!d || (d.children && d.children.length > 2) || (!d.firstChild && !d.textContent)) continue;
        if (matchAnchorGroupIndex(d.textContent) !== -1) return true;
      }
    }
    return false;
  }

  function mutationsMayAffectSettingsMount(mutations) {
    if (!Array.isArray(mutations) || mutations.length === 0) return true;
    if (navElement) {
      if (!navElement.isConnected || !mountedListParent || !mountedListParent.isConnected) {
        return true;
      }
      return getLanguage() !== mountedLang;
    }
    for (let i = 0; i < mutations.length; i += 1) {
      const m = mutations[i];
      if (!m) return true;
      if (m.target && isInsideExcludedAncestor(m.target)) continue;
      if (m.target && m.target.nodeType === 1 && m.target.children && m.target.children.length <= 2) {
        if (matchAnchorGroupIndex(m.target.textContent) !== -1) return true;
      }
      const added = m.addedNodes;
      if (added && added.length > 0) {
        for (let j = 0; j < added.length; j += 1) {
          if (isInsideExcludedAncestor(added[j])) continue;
          if (subtreeHasAnchorCandidate(added[j])) return true;
        }
      }
    }
    return false;
  }

  function scheduleEnsureMount() {
    if (disposed || mountTimer) return;
    mountTimer = setTimeout(() => {
      mountTimer = null;
      if (!disposed) ensureMount();
    }, 30);
  }

  function start() {
    if (disposed || started) return false;
    started = true;
    if (settingsPageCoordinator && typeof settingsPageCoordinator.setInlineHost === 'function') {
      unsubInlineHost = settingsPageCoordinator.setInlineHost({
        canMountInline,
        mountInlinePage,
      });
    }
    if (settingsPageCoordinator && typeof settingsPageCoordinator.onChange === 'function') {
      unsubSettingsPages = settingsPageCoordinator.onChange(() => {
        if (disposed) return;
        syncPluginNavItems();
        if (isOpen) renderPanel();
      });
    }
    if (themeAndI18n && typeof themeAndI18n.onLocaleDidChange === 'function') {
      unsubLocale = themeAndI18n.onLocaleDidChange((nextLoc) => {
        if (disposed) return;
        const norm = normalizeLang(nextLoc) || getLanguage();
        userLangOverride = norm;
        mountedLang = norm;
        if (navElement && navElement.isConnected) {
          replaceLeafText(navElement, getNavLabel(norm), doc, safeCreateElement, safeAppendChild);
        }
        syncPluginNavItems();
        if (isOpen) renderPanel();
      });
    }
    ensureMount();
    const MO =
      domPrims.MutationObserverCtor ||
      (win && win.MutationObserver) ||
      (typeof MutationObserver !== 'undefined' ? MutationObserver : null);
    const observeTarget = doc && (doc.documentElement || doc.body);
    if (MO && observeTarget) {
      observer = new MO((mutations) => {
        if (disposed || mountTimer || !mutationsMayAffectSettingsMount(mutations)) return;
        scheduleEnsureMount();
      });
      observer.observe(observeTarget, {
        childList: true,
        subtree: true,
      });
    }
    if (doc && doc.readyState === 'loading') {
      domReadyHandler = () => {
        domReadyHandler = null;
        if (!disposed) ensureMount();
      };
      safeAddEventListener(doc, 'DOMContentLoaded', domReadyHandler, { once: true });
    }
    return true;
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    if (mountTimer) {
      clearTimeout(mountTimer);
      mountTimer = null;
    }
    if (flashTimer) {
      clearTimeout(flashTimer);
      flashTimer = null;
    }
    if (domReadyHandler && doc) {
      try {
        safeRemoveEventListener(doc, 'DOMContentLoaded', domReadyHandler);
      } catch (_err) {}
      domReadyHandler = null;
    }
    if (observer) {
      try {
        observer.disconnect();
      } catch (_err) {}
      observer = null;
    }
    if (unsubInlineHost) {
      try {
        unsubInlineHost();
      } catch (_err) {}
      unsubInlineHost = null;
    }
    if (unsubSettingsPages) {
      try {
        unsubSettingsPages();
      } catch (_err) {}
      unsubSettingsPages = null;
    }
    if (unsubLocale) {
      try {
        unsubLocale();
      } catch (_err) {}
      unsubLocale = null;
    }
    closePluginPane({ restoreNative: false });
    closePanel({ restoreNative: true });
    restoreNativeActiveSiblings();
    lastActiveTheme = null;
    detachNavListeners();
    removePluginNavItems();
    if (navElement && navElement.parentNode) {
      try {
        safeRemoveChild(navElement.parentNode, navElement);
      } catch (_err) {}
    }
    if (paneHostElement && paneHostElement.parentNode) {
      try {
        safeRemoveChild(paneHostElement.parentNode, paneHostElement);
      } catch (_err) {}
    }
    if (pluginPaneHostElement && pluginPaneHostElement.parentNode) {
      try {
        safeRemoveChild(pluginPaneHostElement.parentNode, pluginPaneHostElement);
      } catch (_err) {}
    }
    navElement = null;
    navInactiveColor = '';
    paneHostElement = null;
    shadowRoot = null;
    panelStyleEl = null;
    panelRootEl = null;
    pluginPaneHostElement = null;
    pluginShadowRoot = null;
    mountedListParent = null;
    mountedOuterSidebar = null;
    mountedContentPane = null;
    mountedReferenceItem = null;
    mountedLang = null;
  }

  function openHostBridgeSection() {
    if (disposed) return false;
    const opened = openPanel();
    if (!opened || !shadowRoot) return false;
    try {
      const bridgeEl =
        typeof shadowRoot.querySelector === 'function' ? shadowRoot.querySelector('.ah-bridge-card') : null;
      if (bridgeEl && typeof bridgeEl.scrollIntoView === 'function') {
        bridgeEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    } catch (_e) {}
    return true;
  }

  return Object.freeze({
    start,
    ensureMount,
    openPanel,
    openHostBridgeSection,
    closePanel,
    closePluginPane,
    refresh,
    dispose,
    getLanguage,
    setLanguage,
    isMounted: () => Boolean(navElement && navElement.isConnected),
    isOpen: () => isOpen,
    getActivePluginPageKey: () => activePluginPageKey,
    getElements: () => ({
      navElement,
      pluginNavElements: pluginNavElements.slice(),
      paneHostElement,
      shadowRoot,
      pluginPaneHostElement,
      pluginShadowRoot,
    }),
  });
}

module.exports = {
  NAV_ATTR,
  PLUGIN_NAV_ATTR,
  PANE_ATTR,
  PLUGIN_PANE_ATTR,
  LANG_STORAGE_KEY,
  DEFAULT_SETTINGS_UI_CONFIG,
  createHostSettingsUi,
};

  },
  "./kernel.js": function(module, exports, require) {
'use strict';

/**
 * Isolated World 998 Renderer Kernel (v2.0.0 — T-A Option A1 + T-B Option B2).
 *
 * - Claims `window.__addonHostBootstrap.claim(cfg.claimNonce)` ONCE per document generation.
 * - Composes modular `ignore-guard`, `style-manager`, `slot-manager`, `modal-portal`,
 *   `region-observer`, and `settings-tab-coordinator`.
 * - Provides each plugin an isolated, capability-scoped `addonHost` API handle with
 *   deterministic `dispose()` cleanup.
 */

const { isElementInsideIgnored } = require('./ignore-guard');
const { createStyleManager } = require('./style-manager');
const { createSlotManager } = require('./slot-manager');
const { createSurfaceGeometry } = require('./surface-geometry');
const { createPlacementEngine } = require('./placement-engine');
const { createModalPortal } = require('./modal-portal');
const { createRegionObserver } = require('./region-observer');
const { createSettingsTabCoordinator } = require('./settings-tab-coordinator');
const { createThemeAndI18n } = require('./theme-i18n');
const { createToastAndDialogManager } = require('./toast-manager');
const { createServiceBus } = require('./service-bus');
const { createEventBus } = require('./event-bus');
const { createStorageV3 } = require('./storage-v3');
const { createStatusItemRegistry } = require('./status-item-registry');
const { createSectionActionRegistry } = require('./section-action-registry');
const { createSettingsPageCoordinator } = require('./settings-page-coordinator');
const { createAddonContextV3 } = require('./context-v3');
const { createV2CompatAdapter } = require('./v2-compat-adapter');
const { wrapHostBridgePort } = require('./host-bridge-port');
const { createHostSettingsUi } = require('./host-settings-ui');
const { normalizeHostDiagnostic, deepFreezeDiagnostic } = require('../../core/diagnostic-normalizer');
const {
  hardenReturnedPromise,
  isNativePromise,
  makeRejectedPromise,
  observeAsyncValue,
  safeResolveAndThen,
  shadowThenableOnResolvedValue,
} = require('./promise-safe');

// I4: Capture JS primordials BEFORE any plugin executes in shared Isolated World 998
const _Error = Error;
const _String = String;
const _Number = Number;
const _NumberIsFinite = Number.isFinite;
const _ReflectApply = Reflect.apply;
const _ObjectKeys = Object.keys;
const _ObjectCreate = Object.create;
const _ObjectFreeze = Object.freeze;
const _ObjectHasOwn = Function.prototype.call.bind(Object.prototype.hasOwnProperty);
const _ObjectDefineProperty = Object.defineProperty;
const _ObjectGetOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;
const _ArrayIsArray = Array.isArray;
const _ArrayPush = Function.prototype.call.bind(Array.prototype.push);
const _ArrayShift = Function.prototype.call.bind(Array.prototype.shift);
const _ArraySlice = Function.prototype.call.bind(Array.prototype.slice);
const _Map = Map;
const _MapGet = Function.prototype.call.bind(Map.prototype.get);
const _MapSet = Function.prototype.call.bind(Map.prototype.set);
const _MapHas = Function.prototype.call.bind(Map.prototype.has);
const _MapDelete = Function.prototype.call.bind(Map.prototype.delete);
const _MapForEach = Function.prototype.call.bind(Map.prototype.forEach);
const _Set = Set;
const _SetAdd = Function.prototype.call.bind(Set.prototype.add);
const _SetHas = Function.prototype.call.bind(Set.prototype.has);
const _SetDelete = Function.prototype.call.bind(Set.prototype.delete);
const _SetClear = Function.prototype.call.bind(Set.prototype.clear);
const _SetForEach = Function.prototype.call.bind(Set.prototype.forEach);
const _SetSize = Function.prototype.call.bind(_ObjectGetOwnPropertyDescriptor(Set.prototype, 'size').get);
const _WeakMap = WeakMap;
const _WeakMapGet = Function.prototype.call.bind(WeakMap.prototype.get);
const _WeakMapSet = Function.prototype.call.bind(WeakMap.prototype.set);
const _WeakMapHas = Function.prototype.call.bind(WeakMap.prototype.has);
const _WeakSet = WeakSet;
const _WeakSetAdd = Function.prototype.call.bind(WeakSet.prototype.add);
const _WeakSetHas = Function.prototype.call.bind(WeakSet.prototype.has);
const _WeakSetDelete = Function.prototype.call.bind(WeakSet.prototype.delete);
const _Uint8Array = Uint8Array;
const _NumberToString = Function.prototype.call.bind(Number.prototype.toString);
const _StringPadStart = Function.prototype.call.bind(String.prototype.padStart);
const _StringSlice = Function.prototype.call.bind(String.prototype.slice);
const _StringTrim = Function.prototype.call.bind(String.prototype.trim);
const _StringToLowerCase = Function.prototype.call.bind(String.prototype.toLowerCase);
const _StringSplit = Function.prototype.call.bind(String.prototype.split);
const _ArrayJoin = Function.prototype.call.bind(Array.prototype.join);
const _MathRound = Math.round;
const _DateNow = Date.now;
const _JSONStringify = JSON.stringify;
const _GlobalCrypto = typeof globalThis !== 'undefined' && globalThis.crypto ? globalThis.crypto : null;
const _CryptoGetRandomValues =
  _GlobalCrypto && typeof _GlobalCrypto.getRandomValues === 'function'
    ? Function.prototype.bind.call(_GlobalCrypto.getRandomValues, _GlobalCrypto)
    : null;

const FORBIDDEN_CLONE_KEYS = new _Set(['__proto__', 'constructor', 'prototype']);
const UI_GRID_MERGE_STYLE_ATTR = 'data-addon-host-ui-grid-merge';
const UNSAFE_GRID_MERGE_SELECTOR_RE = /[{};@\r\n\\]|\/\*|\*\/|<\/style/i;

function isSafeGridMergeSelector(selector) {
  if (typeof selector !== 'string') return false;
  const trimmed = _StringTrim(selector);
  if (!trimmed || trimmed.length > 256) return false;
  return !UNSAFE_GRID_MERGE_SELECTOR_RE.test(trimmed);
}

function buildUiGridMergeCss(uiGridMerges) {
  if (!_ArrayIsArray(uiGridMerges) || uiGridMerges.length === 0) return '';
  const blocks = [];
  for (let i = 0; i < uiGridMerges.length; i += 1) {
    const spec = uiGridMerges[i];
    if (!spec || typeof spec !== 'object' || _ArrayIsArray(spec)) continue;
    const s = typeof spec.section === 'string' ? _StringTrim(spec.section) : '';
    const t = typeof spec.secondary === 'string' ? _StringTrim(spec.secondary) : '';
    if (!isSafeGridMergeSelector(s) || !isSafeGridMergeSelector(t)) continue;
    // SOLID #0: Read structural wrapper/grid selectors declaratively from HostProfile (zero vendor/Tailwind literals in kernel)
    const rawWrap = typeof spec.wrapperSelector === 'string' ? _StringTrim(spec.wrapperSelector) : '[data-grid-wrapper]';
    const rawGrid = typeof spec.gridSelector === 'string' ? _StringTrim(spec.gridSelector) : '[data-grid]';
    if (!isSafeGridMergeSelector(rawWrap) || !isSafeGridMergeSelector(rawGrid)) continue;
    const minW = _NumberIsFinite(spec.minWidthPx) && spec.minWidthPx >= 0 ? _MathRound(spec.minWidthPx) : 640;
    const cols = _NumberIsFinite(spec.columns) && spec.columns >= 2 && spec.columns <= 12 ? _MathRound(spec.columns) : 2;
    const gap = _NumberIsFinite(spec.gapPx) && spec.gapPx >= 0 ? _MathRound(spec.gapPx) : 8;
    const hdrGap = _NumberIsFinite(spec.headerGapPx) && spec.headerGapPx >= 0 ? _MathRound(spec.headerGapPx) : 4;
    const sel = `${s}:has(> ${rawWrap} > ${rawGrid}):has(> ${t})`;
    const rule =
      `@media (min-width: ${minW}px) {` +
      `${sel} { display: grid; grid-template-columns: repeat(${cols}, minmax(0, 1fr)); gap: ${gap}px; }` +
      `${sel} > :first-child { grid-column: 1 / -1; margin-bottom: ${hdrGap}px; }` +
      `${sel} > [role="alert"] { grid-column: 1 / -1; }` +
      `${sel} > ${rawWrap}:has(> ${rawGrid}), ${sel} > ${rawWrap}:has(> ${rawGrid}) > ${rawGrid}, ${sel} > ${t} { display: contents; }` +
      `${sel} > ${rawWrap}:has(> ${rawGrid}) > :not(${rawGrid}) { grid-column: 1 / -1; order: 10; }` +
      `}`;
    _ArrayPush(blocks, rule);
  }
  return _ArrayJoin(blocks, '\n');
}

function applyUiGridMerges(doc, uiGridMerges) {
  const css = buildUiGridMergeCss(uiGridMerges);
  if (!css || !doc || typeof doc.createElement !== 'function') return false;
  const existing =
    typeof doc.querySelector === 'function' ? doc.querySelector(`style[${UI_GRID_MERGE_STYLE_ATTR}="1"]`) : null;
  if (existing) {
    existing.textContent = css;
    return true;
  }
  const target = doc.head || doc.documentElement || doc.body;
  if (!target || typeof target.appendChild !== 'function') return false;
  const styleEl = doc.createElement('style');
  if (typeof styleEl.setAttribute === 'function') {
    styleEl.setAttribute(UI_GRID_MERGE_STYLE_ATTR, '1');
    styleEl.setAttribute('data-addon-host-ignore', 'true');
  }
  styleEl.textContent = css;
  target.appendChild(styleEl);
  return true;
}

function defineSafeOwnProp(target, key, value) {
  const desc = _ObjectCreate(null);
  desc.value = value;
  desc.enumerable = true;
  desc.configurable = true;
  desc.writable = true;
  _ObjectDefineProperty(target, key, desc);
}

function deepFreezeClone(value, seen = new _WeakMap()) {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (_WeakMapHas(seen, value)) {
    return _WeakMapGet(seen, value);
  }
  if (_ArrayIsArray(value)) {
    const out = [];
    _WeakMapSet(seen, value, out);
    for (let i = 0; i < value.length; i++) {
      defineSafeOwnProp(out, i, deepFreezeClone(value[i], seen));
    }
    return _ObjectFreeze(shadowThenableOnResolvedValue(out));
  }
  const out = {};
  _WeakMapSet(seen, value, out);
  const keys = _ObjectKeys(value);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    if (_SetHas(FORBIDDEN_CLONE_KEYS, k)) continue;
    defineSafeOwnProp(out, k, deepFreezeClone(value[k], seen));
  }
  return _ObjectFreeze(shadowThenableOnResolvedValue(out));
}

function sanitizeJsonPayload(value, seen = new _WeakSet()) {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') {
    return value;
  }
  if (typeof value === 'number') {
    return _NumberIsFinite(value) ? value : null;
  }
  if (typeof value !== 'object') {
    return undefined;
  }
  if (_WeakSetHas(seen, value)) {
    throw new _Error('ERR_SETTINGS_INVALID_JSON');
  }
  _WeakSetAdd(seen, value);
  try {
    if (_ArrayIsArray(value)) {
      const out = [];
      for (let i = 0; i < value.length; i++) {
        const item = sanitizeJsonPayload(value[i], seen);
        defineSafeOwnProp(out, i, item === undefined ? null : item);
      }
      return out;
    }
    const out = {};
    const keys = _ObjectKeys(value);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      if (_SetHas(FORBIDDEN_CLONE_KEYS, k)) {
        throw new _Error('ERR_SETTINGS_UNSAFE_PROTO_KEY');
      }
      const nextVal = sanitizeJsonPayload(value[k], seen);
      if (nextVal !== undefined) {
        defineSafeOwnProp(out, k, nextVal);
      }
    }
    return out;
  } finally {
    _WeakSetDelete(seen, value);
  }
}

function parseCommandShortcut(shortcut) {
  if (typeof shortcut !== 'string') return null;
  const trimmed = _StringTrim(shortcut);
  if (!trimmed) return null;
  const parts = _StringSplit(trimmed, '+');
  let ctrl = false;
  let shift = false;
  let alt = false;
  let meta = false;
  let key = '';
  for (let i = 0; i < parts.length; i += 1) {
    const token = _StringToLowerCase(_StringTrim(parts[i]));
    if (!token) continue;
    if (token === 'ctrl' || token === 'control') ctrl = true;
    else if (token === 'shift') shift = true;
    else if (token === 'alt' || token === 'option') alt = true;
    else if (token === 'meta' || token === 'cmd' || token === 'command') meta = true;
    else if (token === 'mod') ctrl = true;
    else key = token;
  }
  if (!key || (!ctrl && !alt && !meta)) return null;
  return _ObjectFreeze({ ctrl, shift, alt, meta, key });
}

/**
 * Creates the Isolated World 998 renderer kernel hosting UI portals, Shadow DOM isolation,
 * AddonContextV3/v2 adapters, event/service buses, and host settings UI.
 *
 * @param {Document} [doc=globalThis.document]
 * @param {Window & typeof globalThis} [win=globalThis.window || globalThis]
 * @returns {Record<string, Function>}
 */
function createRendererKernel(doc = globalThis.document, win = globalThis.window || globalThis) {
  let booted = false;
  let docGenId = 0;
  let hostProfileId = null;
  let hostVersion = '3.5.0';
  let hostSurface = 'desktop';
  let hostToken = null;
  let hostBridge = null;
  let extraNoTranslateAttributes = [];
  let uiAnchors = {};
  let hostBridgeDialogOpener = null;
  let styleManager = null;
  let slotManager = null;
  let surfaceGeometry = null;
  let placementEngine = null;
  let modalPortal = null;
  let regionObserver = null;
  let settingsTabs = null;
  let themeAndI18n = null;
  let toastManager = null;
  let serviceBus = null;
  let eventBus = null;
  let storageV3 = null;
  let statusItemRegistry = null;
  let sectionActionRegistry = null;
  let settingsPageCoordinator = null;
  let hostSettingsUi = null;

  const pluginDisposers = new _Map(); // pluginId -> Set<Function>
  const pluginMarkDisposed = new _Map(); // pluginId -> Set<Function>
  const disposingPlugins = new _Set(); // pluginId (I10: re-entrancy guard during onDispose)
  const pluginActions = new _Map(); // pluginId -> Map<actionId, object>
  const pluginTrustLevels = new _Map(); // pluginId -> 'trusted' | 'restricted' (I4)
  const pluginSettingsAllowed = new _Set(); // pluginId (trusted + settingsBridge declared)
  const pluginSettingsSnapshots = new _Map(); // pluginId -> frozen snapshot
  const pluginSettingsListeners = new _Map(); // pluginId -> Set<Function>
  const pluginSecretsListeners = new _Map(); // pluginId -> Set<Function>
  const pluginUpdateListeners = new _Map(); // pluginId -> Set<Function>
  const pluginConfigScopes = new _Map(); // pluginId -> Map<scopeId, { scopeId, access, maxBytes }>
  const pluginV3Contexts = new _Map(); // pluginId -> AddonContextV3
  const stagedHandles = new _Map(); // runNonce -> { pluginId, handle } (S-1 CSP-safe two-phase execution)
  const recordedErrors = [];
  let nonceSeq = 0;

  function generateRunNonce() {
    nonceSeq += 1;
    const getRandom =
      _CryptoGetRandomValues ||
      (win && win.crypto && typeof win.crypto.getRandomValues === 'function'
        ? (arr) => win.crypto.getRandomValues(arr)
        : null);
    if (!getRandom) {
      throw new _Error('ERR_WEBCRYPTO_UNAVAILABLE');
    }
    const bytes = new _Uint8Array(16);
    getRandom(bytes);
    let hex = '';
    for (let i = 0; i < 16; i++) {
      hex += _StringPadStart(_NumberToString(bytes[i], 16), 2, '0');
    }
    return `rn-${nonceSeq}-${hex}`;
  }

  function assertHostToken(providedToken) {
    if (hostToken !== null && providedToken !== hostToken) {
      throw new _Error('ERR_FORBIDDEN_HOST_TOKEN');
    }
  }

  function reportPluginError(pluginId, detail) {
    const entry = { pluginId: _String(pluginId || 'unknown'), detail: _String(detail || '') };
    _ArrayPush(recordedErrors, entry);
    if (recordedErrors.length > 200) _ArrayShift(recordedErrors);
    if (hostBridge && typeof hostBridge.reportError === 'function') {
      try {
        hostBridge.reportError(entry.pluginId, entry.detail);
      } catch (_e) {}
    }
  }

  function boot(cfg = {}) {
    if (booted) {
      if (hostToken !== null && cfg.hostToken !== hostToken) {
        return shadowThenableOnResolvedValue({ ok: false, reason: 'ERR_KERNEL_ALREADY_BOOTED' });
      }
      return shadowThenableOnResolvedValue({ ok: true, alreadyBooted: true, docGenId, hostProfileId });
    }
    if (typeof cfg.hostToken === 'string' && cfg.hostToken.length >= 16) {
      hostToken = cfg.hostToken;
    }
    docGenId = _Number(cfg.docGenId) || 1;
    hostProfileId = typeof cfg.hostProfileId === 'string' && cfg.hostProfileId ? cfg.hostProfileId : null;
    if (typeof cfg.hostVersion === 'string' && cfg.hostVersion) {
      hostVersion = cfg.hostVersion;
    }
    extraNoTranslateAttributes = _ArrayIsArray(cfg.extraNoTranslateAttributes)
      ? _ArraySlice(cfg.extraNoTranslateAttributes)
      : [];
    uiAnchors = cfg.uiAnchors && typeof cfg.uiAnchors === 'object' ? cfg.uiAnchors : {};

    // v2.3.0 HostBridgePort: accept direct cfg.hostBridge injection (e.g. Remote Web adapter)
    // OR T-A Option A1 single-claim Electron preload bootstrap (`claim(nonce)`).
    if (cfg.hostBridge !== undefined && cfg.hostBridge !== null) {
      try {
        hostBridge = wrapHostBridgePort(cfg.hostBridge);
      } catch (err) {
        return shadowThenableOnResolvedValue({
          ok: false,
          reason: err && err.message ? err.message : 'ERR_INVALID_HOST_BRIDGE_PORT',
        });
      }
    } else {
      const bootstrap = win && win.__addonHostBootstrap;
      if (bootstrap && typeof bootstrap.claim === 'function' && cfg.claimNonce) {
        try {
          hostBridge = wrapHostBridgePort(bootstrap.claim(cfg.claimNonce));
        } catch (err) {
          return shadowThenableOnResolvedValue({
            ok: false,
            reason: err && err.message ? err.message : 'ERR_BRIDGE_CLAIM_FAILED',
          });
        }
      }
    }
    if (!hostProfileId && hostBridge && hostBridge.profileId) {
      hostProfileId = hostBridge.profileId;
    }
    hostSurface =
      cfg.surface === 'remote-web' ||
      (typeof hostProfileId === 'string' && hostProfileId.indexOf('remote') !== -1)
        ? 'remote-web'
        : 'desktop';

    styleManager = createStyleManager(doc);
    slotManager = createSlotManager(doc, {
      uiAnchors: cfg.uiAnchors || {},
      extraNoTranslateAttributes,
      styleManager,
    });
    surfaceGeometry = createSurfaceGeometry(doc, win, {
      uiSurfaces: cfg.uiSurfaces || {},
      uiAnchors: cfg.uiAnchors || {},
    });
    placementEngine = createPlacementEngine(doc, win, {
      surfaceGeometry,
      uiAnchors: cfg.uiAnchors || {},
    });
    const onPortalClaimChange = (claimId, active) => {
      if (hostBridge && typeof hostBridge.setPortalClaim === 'function') {
        try {
          hostBridge.setPortalClaim(claimId, active);
        } catch (_e) {}
      }
    };
    modalPortal = createModalPortal(doc, win, {
      extraNoTranslateAttributes,
      styleManager,
      surfaceGeometry,
      onPortalClaimChange,
    });
    regionObserver = createRegionObserver(doc, win, { extraNoTranslateAttributes });
    settingsTabs = createSettingsTabCoordinator();
    themeAndI18n = createThemeAndI18n(doc, win, {
      initialLocale: typeof cfg.hostLocale === 'string' ? cfg.hostLocale : null,
      onPersistLocale:
        hostBridge && typeof hostBridge.setHostLocale === 'function'
          ? (nextLocale) => {
              try {
                observeAsyncValue(hostBridge.setHostLocale(nextLocale), undefined, () => undefined);
              } catch (_e) {}
            }
          : null,
    });
    toastManager = createToastAndDialogManager(doc, win, {
      themeAndI18n,
      extraNoTranslateAttributes,
      onPortalClaimChange,
    });
    eventBus = createEventBus({ reportPluginError });
    storageV3 = createStorageV3(win, { getHostBridge: () => hostBridge });
    serviceBus = createServiceBus({
      onServiceRegistryChange: (serviceName) => {
        if (serviceName === 'host.statusbar' && statusItemRegistry) {
          statusItemRegistry.syncDelegation();
        }
      },
    });
    statusItemRegistry = createStatusItemRegistry(doc, win, {
      serviceBus,
      themeAndI18n,
      extraNoTranslateAttributes,
      surface: hostSurface,
    });
    const conversationExcludeSelectors =
      cfg.uiAnchors && _ArrayIsArray(cfg.uiAnchors['conversation-view'])
        ? cfg.uiAnchors['conversation-view']
        : [];
    sectionActionRegistry = createSectionActionRegistry(doc, win, {
      uiSectionTargets: cfg.uiSectionTargets || {},
      defaultExcludeAncestorSelectors: conversationExcludeSelectors,
      themeAndI18n,
      extraNoTranslateAttributes,
      surface: hostSurface,
    });
    settingsPageCoordinator = createSettingsPageCoordinator({
      settingsTabs,
      openTier2Modal: (pMeta, modalOpts) => {
        const ctxRef = _MapGet(pluginV3Contexts, pMeta.pluginId);
        return ctxRef ? ctxRef.ui.openModal(modalOpts) : null;
      },
      openTier3Modal: (pMeta, modalOpts) => {
        const ctxRef = _MapGet(pluginV3Contexts, pMeta.pluginId);
        return ctxRef ? ctxRef.ui.openModal(modalOpts) : null;
      },
    });
    if (
      typeof createHostSettingsUi === 'function' &&
      cfg.settingsUi &&
      typeof cfg.settingsUi === 'object' &&
      hostBridge &&
      typeof hostBridge.getHostAdminState === 'function'
    ) {
      hostSettingsUi = createHostSettingsUi(doc, win, {
        hostBridge,
        settingsUi: cfg.settingsUi,
        excludeAncestorSelectors: conversationExcludeSelectors,
        extraNoTranslateAttributes,
        settingsPageCoordinator,
        themeAndI18n,
      });
      hostSettingsUi.start();
      if (typeof hostSettingsUi.openHostBridgeSection === 'function') {
        hostBridgeDialogOpener = () => hostSettingsUi.openHostBridgeSection();
      }
    }
    const hasUiGridMerges = applyUiGridMerges(doc, cfg.uiGridMerges);
    booted = true;
    return shadowThenableOnResolvedValue({
      ok: true,
      alreadyBooted: false,
      docGenId,
      hostProfileId,
      hasBridge: !!hostBridge,
      hasHostSettingsUi: !!hostSettingsUi,
      hasUiGridMerges,
    });
  }

  function addPluginDisposer(pluginId, fn) {
    if (typeof fn !== 'function') return;
    let set = _MapGet(pluginDisposers, pluginId);
    if (!set) {
      set = new _Set();
      _MapSet(pluginDisposers, pluginId, set);
    }
    _SetAdd(set, fn);
  }

  function disposePluginInternal(pluginId) {
    if (_SetHas(disposingPlugins, pluginId)) {
      return true;
    }
    _SetAdd(disposingPlugins, pluginId);
    try {
      // I10: Run registered onDispose callbacks BEFORE marking handle disposed so cleanup calls (e.g. removeStyle) succeed cleanly
      const set = _MapGet(pluginDisposers, pluginId);
      if (set) {
        const fns = [];
        _SetForEach(set, (fn) => {
          _ArrayPush(fns, fn);
        });
        for (let i = 0; i < fns.length; i++) {
          try {
            fns[i]();
          } catch (err) {
            reportPluginError(pluginId, err && err.message ? err.message : _String(err));
          }
        }
        _SetClear(set);
        _MapDelete(pluginDisposers, pluginId);
      }
      const markers = _MapGet(pluginMarkDisposed, pluginId);
      if (markers) {
        const marks = [];
        _SetForEach(markers, (mark) => {
          _ArrayPush(marks, mark);
        });
        for (let i = 0; i < marks.length; i++) {
          try {
            marks[i]();
          } catch (_e) {}
        }
        _SetClear(markers);
        _MapDelete(pluginMarkDisposed, pluginId);
      }
      if (slotManager) slotManager.disposePluginSlots(pluginId);
      if (styleManager) styleManager.disposePluginStyles(pluginId);
      if (modalPortal) modalPortal.disposePluginPortals(pluginId);
      if (regionObserver) regionObserver.disposePluginObservers(pluginId);
      if (settingsTabs) settingsTabs.disposePluginTabs(pluginId);
      if (toastManager) toastManager.disposePlugin(pluginId);
      if (statusItemRegistry) statusItemRegistry.disposePlugin(pluginId);
      if (sectionActionRegistry) sectionActionRegistry.disposePlugin(pluginId);
      if (settingsPageCoordinator) settingsPageCoordinator.disposePlugin(pluginId);
      if (serviceBus) serviceBus.disposePlugin(pluginId);
      if (eventBus) eventBus.disposePlugin(pluginId);
      if (storageV3) storageV3.disposePlugin(pluginId);
      _MapDelete(pluginV3Contexts, pluginId);
      _MapDelete(pluginActions, pluginId);
      _MapDelete(pluginTrustLevels, pluginId);
      _SetDelete(pluginSettingsAllowed, pluginId);
      _MapDelete(pluginSettingsSnapshots, pluginId);
      _MapDelete(pluginConfigScopes, pluginId);
      const settingsSubs = _MapGet(pluginSettingsListeners, pluginId);
      if (settingsSubs) {
        _SetClear(settingsSubs);
        _MapDelete(pluginSettingsListeners, pluginId);
      }
      const secretsSubs = _MapGet(pluginSecretsListeners, pluginId);
      if (secretsSubs) {
        _SetClear(secretsSubs);
        _MapDelete(pluginSecretsListeners, pluginId);
      }
      const updateSubs = _MapGet(pluginUpdateListeners, pluginId);
      if (updateSubs) {
        _SetClear(updateSubs);
        _MapDelete(pluginUpdateListeners, pluginId);
      }
      return true;
    } finally {
      _SetDelete(disposingPlugins, pluginId);
    }
  }

  function disposePlugin(pluginId, token) {
    assertHostToken(token);
    return disposePluginInternal(pluginId);
  }

  function createPluginHandle(pluginMeta, token, initialSettingsSnapshot = null) {
    assertHostToken(token);
    if (!booted) {
      throw new _Error('ERR_KERNEL_NOT_BOOTED');
    }
    const pluginId = pluginMeta.pluginId;
    const effectiveTrustLevel = pluginMeta.trustLevel || 'restricted';
    const hasSettingsBridge = !!(pluginMeta.hasSettingsBridge && effectiveTrustLevel === 'trusted');
    const scopeMap = new _Map();
    const declaredConfigScopes = [];
    if (pluginMeta.hasConfigBridge && effectiveTrustLevel === 'trusted' && _ArrayIsArray(pluginMeta.configScopes)) {
      for (let i = 0; i < pluginMeta.configScopes.length; i += 1) {
        const s = pluginMeta.configScopes[i];
        if (!s || typeof s.scopeId !== 'string' || !s.scopeId) continue;
        const access = s.access === 'rw' ? 'rw' : 'ro';
        const maxBytes = _NumberIsFinite(s.maxBytes) ? s.maxBytes : 262144;
        const scopeSpec = {
          scopeId: s.scopeId,
          access,
          maxBytes,
        };
        if (typeof s.displayPath === 'string' && s.displayPath) {
          scopeSpec.displayPath = s.displayPath;
        }
        if (typeof s.supportsRefresh === 'boolean') {
          scopeSpec.supportsRefresh = s.supportsRefresh;
        }
        if (typeof s.supportsBackups === 'boolean') {
          scopeSpec.supportsBackups = s.supportsBackups;
        }
        if (_ArrayIsArray(s.actions)) {
          scopeSpec.actions = deepFreezeClone(s.actions);
        }
        const frozenEntry = _ObjectFreeze(scopeSpec);
        _MapSet(scopeMap, s.scopeId, frozenEntry);
        _ArrayPush(declaredConfigScopes, frozenEntry);
      }
    }
    const frozenConfigScopes = _ObjectFreeze(declaredConfigScopes);
    const hasConfigBridge = frozenConfigScopes.length > 0;
    let disposed = false;

    _MapSet(pluginTrustLevels, pluginId, effectiveTrustLevel);

    if (hasSettingsBridge) {
      _SetAdd(pluginSettingsAllowed, pluginId);
      _MapSet(
        pluginSettingsSnapshots,
        pluginId,
        initialSettingsSnapshot && typeof initialSettingsSnapshot === 'object'
          ? deepFreezeClone(initialSettingsSnapshot)
          : null
      );
    }
    if (hasConfigBridge) {
      _MapSet(pluginConfigScopes, pluginId, scopeMap);
    }

    let markers = _MapGet(pluginMarkDisposed, pluginId);
    if (!markers) {
      markers = new _Set();
      _MapSet(pluginMarkDisposed, pluginId, markers);
    }
    _SetAdd(markers, () => {
      disposed = true;
    });

    const assertActive = () => {
      if (disposed) throw new _Error(`ERR_PLUGIN_HANDLE_DISPOSED:${pluginId}`);
    };

    const resolveActionLabel = (a) => {
      if (a && typeof a.getLabel === 'function') {
        try {
          const dyn = a.getLabel();
          if (typeof dyn === 'string' && dyn) return dyn;
        } catch (_e) {}
      }
      return a ? a.label : '';
    };

    const registerCommand = (actionId, spec = {}) => {
      assertActive();
      if (!actionId || typeof actionId !== 'string') throw new _Error('ERR_INVALID_ACTION_ID');
      let map = _MapGet(pluginActions, pluginId);
      if (!map) {
        map = new _Map();
        _MapSet(pluginActions, pluginId, map);
      }
      const entry = {
        pluginId,
        actionId,
        label: _String(spec.label || actionId),
        getLabel: typeof spec.getLabel === 'function' ? spec.getLabel : null,
        run: typeof spec.run === 'function' ? spec.run : null,
      };
      _MapSet(map, actionId, entry);
      let unbindShortcut = null;
      const combo = parseCommandShortcut(spec.shortcut);
      if (combo && win && typeof win.addEventListener === 'function') {
        const onKey = (ev) => {
          if (disposed || !ev || ev.isTrusted === false || ev.isComposing || ev.keyCode === 229 || ev.defaultPrevented) {
            return;
          }
          const k = typeof ev.key === 'string' ? _StringToLowerCase(ev.key) : '';
          if (k !== combo.key) return;
          if (!!ev.ctrlKey !== combo.ctrl || !!ev.shiftKey !== combo.shift || !!ev.altKey !== combo.alt || !!ev.metaKey !== combo.meta) {
            return;
          }
          if (typeof ev.preventDefault === 'function') ev.preventDefault();
          if (typeof entry.run === 'function') {
            try {
              entry.run();
            } catch (err) {
              reportPluginError(pluginId, err && err.message ? err.message : _String(err));
            }
          }
        };
        win.addEventListener('keydown', onKey, false);
        unbindShortcut = () => {
          if (typeof win.removeEventListener === 'function') {
            try {
              win.removeEventListener('keydown', onKey, false);
            } catch (_e) {}
          }
        };
        addPluginDisposer(pluginId, unbindShortcut);
      }
      const cleanup = () => {
        if (_MapGet(map, actionId) === entry) {
          _MapDelete(map, actionId);
        }
        if (typeof unbindShortcut === 'function') {
          unbindShortcut();
          unbindShortcut = null;
        }
      };
      return _ObjectFreeze({
        update(patch = {}) {
          if (disposed || !patch || typeof patch !== 'object') return;
          if (typeof patch.label === 'string' && patch.label) entry.label = _String(patch.label);
          if (patch.getLabel !== undefined) entry.getLabel = typeof patch.getLabel === 'function' ? patch.getLabel : null;
          if (typeof patch.run === 'function') entry.run = patch.run;
        },
        unregister: cleanup,
        dispose: cleanup,
      });
    };

    const listCommands = () => {
      assertActive();
      const out = [];
      _MapForEach(pluginActions, (map) => {
        _MapForEach(map, (a) => {
          const ownerTrust = _MapGet(pluginTrustLevels, a.pluginId) || 'restricted';
          if (effectiveTrustLevel !== 'trusted' && ownerTrust === 'trusted' && a.pluginId !== pluginId) {
            return;
          }
          _ArrayPush(out, { pluginId: a.pluginId, actionId: a.actionId, label: resolveActionLabel(a) });
        });
      });
      return out;
    };

    const invokeCommand = (targetPluginId, actionId, ...args) => {
      assertActive();
      const targetTrust = _MapGet(pluginTrustLevels, targetPluginId) || 'restricted';
      if (effectiveTrustLevel !== 'trusted' && targetTrust === 'trusted' && targetPluginId !== pluginId) {
        throw new _Error(`ERR_ACTION_TRUST_FORBIDDEN:${targetPluginId}:${actionId}`);
      }
      const map = _MapGet(pluginActions, targetPluginId);
      const a = map && _MapGet(map, actionId);
      if (!a || !a.run) throw new _Error(`ERR_ACTION_NOT_FOUND:${targetPluginId}:${actionId}`);
      return _ReflectApply(a.run, undefined, args);
    };

    function cloneWithMissingDiagnostics(res, includeHostRefresh = false) {
      const needsDiag = res.ok === false && (!_ObjectHasOwn(res, 'diagnostic') || !res.diagnostic);
      const needsRefreshDiag =
        includeHostRefresh &&
        res.ok === false &&
        res.hostRefreshed === false &&
        typeof res.hostRefreshReason === 'string' &&
        res.hostRefreshReason.length > 0 &&
        (!_ObjectHasOwn(res, 'hostRefreshDiagnostic') || !res.hostRefreshDiagnostic);
      if (!needsDiag && !needsRefreshDiag) {
        return deepFreezeClone(res);
      }
      const enriched = {};
      const keys = _ObjectKeys(res);
      for (let i = 0; i < keys.length; i += 1) {
        const k = keys[i];
        const desc = _ObjectCreate(null);
        desc.value = res[k];
        desc.enumerable = true;
        desc.writable = true;
        desc.configurable = true;
        _ObjectDefineProperty(enriched, k, desc);
      }
      if (needsDiag) {
        const diagDesc = _ObjectCreate(null);
        diagDesc.value = normalizeHostDiagnostic({ code: res.reason || res.hostRefreshReason });
        diagDesc.enumerable = true;
        diagDesc.writable = true;
        diagDesc.configurable = true;
        _ObjectDefineProperty(enriched, 'diagnostic', diagDesc);
      }
      if (needsRefreshDiag) {
        const refDesc = _ObjectCreate(null);
        refDesc.value = normalizeHostDiagnostic({ code: res.hostRefreshReason });
        refDesc.enumerable = true;
        refDesc.writable = true;
        refDesc.configurable = true;
        _ObjectDefineProperty(enriched, 'hostRefreshDiagnostic', refDesc);
      }
      return deepFreezeClone(enriched);
    }

    const readConfigScope = (scopeId) => {
      assertActive();
      if (!hasConfigBridge) {
        return makeRejectedPromise(new _Error('ERR_CONFIG_BRIDGE_NOT_DECLARED'));
      }
      if (typeof scopeId !== 'string' || !scopeId) {
        return makeRejectedPromise(new _Error('ERR_INVALID_CONFIG_SCOPE_ID'));
      }
      const boundScopes = _MapGet(pluginConfigScopes, pluginId);
      if (!boundScopes || !_MapHas(boundScopes, scopeId)) {
        return makeRejectedPromise(new _Error(`ERR_CONFIG_SCOPE_NOT_DECLARED:${scopeId}`));
      }
      if (!hostBridge || typeof hostBridge.readConfigScope !== 'function') {
        return makeRejectedPromise(new _Error('ERR_CONFIG_BRIDGE_UNAVAILABLE'));
      }
      return safeResolveAndThen(hostBridge.readConfigScope(pluginId, scopeId), (res) => {
        if (res && typeof res === 'object') {
          return cloneWithMissingDiagnostics(res);
        }
        return _ObjectFreeze(
          shadowThenableOnResolvedValue({
            ok: false,
            scopeId,
            status: 'error',
            data: null,
            rawText: null,
            sha256: null,
            reason: 'ERR_CONFIG_READ_FAILED',
            diagnostic: deepFreezeDiagnostic(normalizeHostDiagnostic({ code: 'ERR_CONFIG_READ_FAILED' })),
          })
        );
      });
    };

    const writeConfigScope = (scopeId, nextDataOrRawJson, opts) => {
      assertActive();
      if (!hasConfigBridge) {
        return makeRejectedPromise(new _Error('ERR_CONFIG_BRIDGE_NOT_DECLARED'));
      }
      if (typeof scopeId !== 'string' || !scopeId) {
        return makeRejectedPromise(new _Error('ERR_INVALID_CONFIG_SCOPE_ID'));
      }
      const boundScopes = _MapGet(pluginConfigScopes, pluginId);
      const scopeEntry = boundScopes ? _MapGet(boundScopes, scopeId) : null;
      if (!scopeEntry) {
        return makeRejectedPromise(new _Error(`ERR_CONFIG_SCOPE_NOT_DECLARED:${scopeId}`));
      }
      if (scopeEntry.access !== 'rw') {
        return makeRejectedPromise(new _Error(`ERR_CONFIG_SCOPE_READ_ONLY:${scopeId}`));
      }
      if (!hostBridge || typeof hostBridge.writeConfigScope !== 'function') {
        return makeRejectedPromise(new _Error('ERR_CONFIG_BRIDGE_UNAVAILABLE'));
      }
      let rawJson;
      if (typeof nextDataOrRawJson === 'string') {
        rawJson = nextDataOrRawJson;
      } else if (nextDataOrRawJson && typeof nextDataOrRawJson === 'object' && !_ArrayIsArray(nextDataOrRawJson)) {
        try {
          const clean = sanitizeJsonPayload(nextDataOrRawJson);
          rawJson = _JSONStringify(clean);
        } catch (err) {
          const msg = err && err.message ? err.message : 'ERR_CONFIG_INVALID_JSON';
          return makeRejectedPromise(
            new _Error(
              msg === 'ERR_SETTINGS_UNSAFE_PROTO_KEY'
                ? 'ERR_CONFIG_UNSAFE_PROTO_KEY'
                : msg === 'ERR_SETTINGS_INVALID_JSON'
                  ? 'ERR_CONFIG_INVALID_JSON'
                  : msg
            )
          );
        }
      } else {
        return makeRejectedPromise(new _Error('ERR_CONFIG_MUST_BE_OBJECT'));
      }
      if (typeof rawJson !== 'string') {
        return makeRejectedPromise(new _Error('ERR_CONFIG_INVALID_JSON'));
      }
      const forwardOpts = {};
      if (opts && typeof opts === 'object' && _ObjectHasOwn(opts, 'expectedSha256') && opts.expectedSha256 !== undefined) {
        if (opts.expectedSha256 !== null && typeof opts.expectedSha256 !== 'string') {
          return makeRejectedPromise(new _Error('ERR_INVALID_EXPECTED_SHA256'));
        }
        forwardOpts.expectedSha256 = opts.expectedSha256;
      }
      return safeResolveAndThen(hostBridge.writeConfigScope(pluginId, scopeId, rawJson, forwardOpts), (res) => {
        if (res && typeof res === 'object') {
          return cloneWithMissingDiagnostics(res);
        }
        return _ObjectFreeze(
          shadowThenableOnResolvedValue({
            ok: false,
            reason: 'ERR_CONFIG_WRITE_FAILED',
            currentSha256: null,
            snapshot: null,
            diagnostic: deepFreezeDiagnostic(normalizeHostDiagnostic({ code: 'ERR_CONFIG_WRITE_FAILED' })),
          })
        );
      });
    };

    const refreshConfigScope = (scopeId) => {
      assertActive();
      if (!hasConfigBridge) {
        return makeRejectedPromise(new _Error('ERR_CONFIG_BRIDGE_NOT_DECLARED'));
      }
      if (typeof scopeId !== 'string' || !scopeId) {
        return makeRejectedPromise(new _Error('ERR_INVALID_CONFIG_SCOPE_ID'));
      }
      const boundScopes = _MapGet(pluginConfigScopes, pluginId);
      const scopeEntry = boundScopes ? _MapGet(boundScopes, scopeId) : null;
      if (!scopeEntry) {
        return makeRejectedPromise(new _Error(`ERR_CONFIG_SCOPE_NOT_DECLARED:${scopeId}`));
      }
      if (scopeEntry.access !== 'rw') {
        return makeRejectedPromise(new _Error(`ERR_CONFIG_SCOPE_READ_ONLY:${scopeId}`));
      }
      if (!hostBridge || typeof hostBridge.refreshConfigScope !== 'function') {
        return makeRejectedPromise(new _Error('ERR_CONFIG_REFRESH_UNAVAILABLE'));
      }
      return safeResolveAndThen(hostBridge.refreshConfigScope(pluginId, scopeId), (res) => {
        if (res && typeof res === 'object') {
          return cloneWithMissingDiagnostics(res, true);
        }
        const diag = deepFreezeDiagnostic(normalizeHostDiagnostic({ code: 'ERR_HOST_REFRESH_REQUEST_FAILED' }));
        return _ObjectFreeze(
          shadowThenableOnResolvedValue({
            ok: false,
            scopeId,
            hostRefreshed: false,
            hostRefreshReason: 'ERR_HOST_REFRESH_REQUEST_FAILED',
            hostRefreshDiagnostic: diag,
            reason: 'ERR_HOST_REFRESH_REQUEST_FAILED',
            diagnostic: diag,
          })
        );
      });
    };

    const invokeConfigAction = (scopeId, actionId, actionPayload) => {
      assertActive();
      if (!hasConfigBridge) {
        return makeRejectedPromise(new _Error('ERR_CONFIG_BRIDGE_NOT_DECLARED'));
      }
      if (typeof scopeId !== 'string' || !scopeId) {
        return makeRejectedPromise(new _Error('ERR_INVALID_CONFIG_SCOPE_ID'));
      }
      if (typeof actionId !== 'string' || !actionId) {
        return makeRejectedPromise(new _Error('ERR_INVALID_CONFIG_ACTION_ID'));
      }
      const boundScopes = _MapGet(pluginConfigScopes, pluginId);
      const scopeEntry = boundScopes ? _MapGet(boundScopes, scopeId) : null;
      if (!scopeEntry) {
        return makeRejectedPromise(new _Error(`ERR_CONFIG_SCOPE_NOT_DECLARED:${scopeId}`));
      }
      if (!hostBridge || typeof hostBridge.invokeConfigAction !== 'function') {
        return makeRejectedPromise(new _Error('ERR_CONFIG_ACTION_UNAVAILABLE'));
      }
      let cleanPayload = {};
      if (actionPayload !== undefined && actionPayload !== null) {
        if (typeof actionPayload !== 'object' || _ArrayIsArray(actionPayload)) {
          return makeRejectedPromise(new _Error('ERR_INVALID_CONFIG_ACTION_PAYLOAD'));
        }
        try {
          cleanPayload = sanitizeJsonPayload(actionPayload);
        } catch (err) {
          const msg = err && err.message ? err.message : 'ERR_INVALID_CONFIG_ACTION_PAYLOAD';
          return makeRejectedPromise(new _Error(msg));
        }
      }
      return safeResolveAndThen(hostBridge.invokeConfigAction(pluginId, scopeId, actionId, cleanPayload), (res) => {
        if (res && typeof res === 'object') {
          return cloneWithMissingDiagnostics(res);
        }
        return _ObjectFreeze(
          shadowThenableOnResolvedValue({
            ok: false,
            scopeId,
            actionId,
            reason: 'ERR_CONFIG_ACTION_FAILED',
            diagnostic: deepFreezeDiagnostic(normalizeHostDiagnostic({ code: 'ERR_CONFIG_ACTION_FAILED' })),
          })
        );
      });
    };

    const resolveRwConfigBridgeScope = (scopeId, bridgeMethod, unavailableErr) => {
      assertActive();
      if (!hasConfigBridge) {
        return { err: makeRejectedPromise(new _Error('ERR_CONFIG_BRIDGE_NOT_DECLARED')) };
      }
      if (typeof scopeId !== 'string' || !scopeId) {
        return { err: makeRejectedPromise(new _Error('ERR_INVALID_CONFIG_SCOPE_ID')) };
      }
      const boundScopes = _MapGet(pluginConfigScopes, pluginId);
      const scopeEntry = boundScopes ? _MapGet(boundScopes, scopeId) : null;
      if (!scopeEntry) {
        return { err: makeRejectedPromise(new _Error(`ERR_CONFIG_SCOPE_NOT_DECLARED:${scopeId}`)) };
      }
      if (scopeEntry.access !== 'rw') {
        return { err: makeRejectedPromise(new _Error(`ERR_CONFIG_SCOPE_READ_ONLY:${scopeId}`)) };
      }
      if (!hostBridge || typeof hostBridge[bridgeMethod] !== 'function') {
        return { err: makeRejectedPromise(new _Error(unavailableErr)) };
      }
      return { err: null };
    };

    const listConfigBackups = (scopeId) => {
      const guard = resolveRwConfigBridgeScope(scopeId, 'listConfigBackups', 'ERR_CONFIG_BACKUPS_UNAVAILABLE');
      if (guard.err) return guard.err;
      return safeResolveAndThen(hostBridge.listConfigBackups(pluginId, scopeId), (res) => {
        if (res && typeof res === 'object') {
          return cloneWithMissingDiagnostics(res);
        }
        return _ObjectFreeze(
          shadowThenableOnResolvedValue({
            ok: false,
            scopeId,
            backups: _ObjectFreeze([]),
            reason: 'ERR_CONFIG_BACKUP_LIST_FAILED',
            diagnostic: deepFreezeDiagnostic(normalizeHostDiagnostic({ code: 'ERR_CONFIG_BACKUP_LIST_FAILED' })),
          })
        );
      });
    };

    const restoreConfigBackup = (scopeId, opts = {}) => {
      const guard = resolveRwConfigBridgeScope(scopeId, 'restoreConfigBackup', 'ERR_CONFIG_BACKUPS_UNAVAILABLE');
      if (guard.err) return guard.err;
      const forwardOpts = {};
      if (opts && typeof opts === 'object') {
        if (typeof opts.backupFileName === 'string' && _StringTrim(opts.backupFileName)) {
          forwardOpts.backupFileName = _StringTrim(opts.backupFileName);
        }
        if (_ObjectHasOwn(opts, 'expectedSha256') && opts.expectedSha256 !== undefined) {
          if (opts.expectedSha256 !== null && typeof opts.expectedSha256 !== 'string') {
            return makeRejectedPromise(new _Error('ERR_INVALID_EXPECTED_SHA256'));
          }
          forwardOpts.expectedSha256 = opts.expectedSha256;
        }
      }
      return safeResolveAndThen(hostBridge.restoreConfigBackup(pluginId, scopeId, forwardOpts), (res) => {
        if (res && typeof res === 'object') {
          return cloneWithMissingDiagnostics(res);
        }
        return _ObjectFreeze(
          shadowThenableOnResolvedValue({
            ok: false,
            reason: 'ERR_CONFIG_BACKUP_RESTORE_FAILED',
            currentSha256: null,
            snapshot: null,
            diagnostic: deepFreezeDiagnostic(normalizeHostDiagnostic({ code: 'ERR_CONFIG_BACKUP_RESTORE_FAILED' })),
          })
        );
      });
    };

    const onSecretsChangeFn = (callback) => {
      assertActive();
      if (typeof callback !== 'function') {
        throw new _Error('ERR_INVALID_SECRETS_LISTENER');
      }
      let subs = _MapGet(pluginSecretsListeners, pluginId);
      if (!subs) {
        subs = new _Set();
        _MapSet(pluginSecretsListeners, pluginId, subs);
      }
      _SetAdd(subs, callback);
      const unsub = () => {
        _SetDelete(subs, callback);
      };
      addPluginDisposer(pluginId, unsub);
      return unsub;
    };

    const emitSecretsChangeFn = (action, key) => {
      const subs = _MapGet(pluginSecretsListeners, pluginId);
      if (!subs || _SetSize(subs) === 0) return;
      const ev = _ObjectFreeze(shadowThenableOnResolvedValue({ action, key }));
      const cbs = [];
      _SetForEach(subs, (cb) => {
        _ArrayPush(cbs, cb);
      });
      for (let i = 0; i < cbs.length; i += 1) {
        try {
          cbs[i](ev);
        } catch (err) {
          reportPluginError(pluginId, err && err.message ? err.message : _String(err));
        }
      }
    };

    const onUpdateStatusChangeFn = (callback) => {
      assertActive();
      if (typeof callback !== 'function') {
        throw new _Error('ERR_INVALID_UPDATE_LISTENER');
      }
      let subs = _MapGet(pluginUpdateListeners, pluginId);
      if (!subs) {
        subs = new _Set();
        _MapSet(pluginUpdateListeners, pluginId, subs);
      }
      _SetAdd(subs, callback);
      const unsub = () => {
        _SetDelete(subs, callback);
      };
      addPluginDisposer(pluginId, unsub);
      return unsub;
    };

    const openHostBridgeDialogFn = () => {
      assertActive();
      if (typeof hostBridgeDialogOpener !== 'function') {
        return _ObjectFreeze(
          shadowThenableOnResolvedValue({
            ok: false,
            reason: 'ERR_HOST_BRIDGE_DIALOG_UNAVAILABLE',
            diagnostic: deepFreezeDiagnostic(normalizeHostDiagnostic({ code: 'ERR_HOST_BRIDGE_DIALOG_UNAVAILABLE' })),
          })
        );
      }
      try {
        const opened = hostBridgeDialogOpener();
        return opened === false
          ? _ObjectFreeze(
              shadowThenableOnResolvedValue({
                ok: false,
                reason: 'ERR_HOST_BRIDGE_DIALOG_UNAVAILABLE',
                diagnostic: deepFreezeDiagnostic(normalizeHostDiagnostic({ code: 'ERR_HOST_BRIDGE_DIALOG_UNAVAILABLE' })),
              })
            )
          : _ObjectFreeze(shadowThenableOnResolvedValue({ ok: true, reason: null }));
      } catch (_e) {
        return _ObjectFreeze(
          shadowThenableOnResolvedValue({
            ok: false,
            reason: 'ERR_HOST_BRIDGE_DIALOG_FAILED',
            diagnostic: deepFreezeDiagnostic(normalizeHostDiagnostic({ code: 'ERR_HOST_BRIDGE_DIALOG_FAILED' })),
          })
        );
      }
    };

    const addManagedListenerFn = (target, type, listener, opts) => {
      assertActive();
      if (!target || typeof target.addEventListener !== 'function') {
        throw new _Error('ERR_INVALID_EVENT_TARGET');
      }
      const safeListener = (ev) => {
        if (disposed) return;
        try {
          const ret = listener(ev);
          observeAsyncValue(ret, undefined, (err) => {
            reportPluginError(pluginId, err && err.message ? err.message : _String(err));
            return undefined;
          });
        } catch (err) {
          reportPluginError(pluginId, err && err.message ? err.message : _String(err));
        }
      };
      target.addEventListener(type, safeListener, opts);
      const remove = () => {
        if (typeof target.removeEventListener === 'function') {
          try {
            target.removeEventListener(type, safeListener, opts);
          } catch (_e) {}
        }
      };
      addPluginDisposer(pluginId, remove);
      return remove;
    };

    const runSafeFn = (fn) => {
      if (disposed || typeof fn !== 'function') return undefined;
      try {
        const ret = fn();
        const obs = observeAsyncValue(ret, undefined, (err) => {
          reportPluginError(pluginId, err && err.message ? err.message : _String(err));
          return undefined;
        });
        return obs.isAsync ? obs.promise : ret;
      } catch (err) {
        reportPluginError(pluginId, err && err.message ? err.message : _String(err));
        return undefined;
      }
    };

    const disposeSelfFn = () => {
      if (disposed) return;
      disposePluginInternal(pluginId);
    };

    const isIgnoredFn = (nodeOrEvent, opts = {}) =>
      isElementInsideIgnored(nodeOrEvent, {
        extraNoTranslateAttributes,
        ignoreElements: (opts && opts.ignoreElements) || [],
      });

    const getSettingsFn = () => {
      assertActive();
      if (!hasSettingsBridge) return null;
      return _MapGet(pluginSettingsSnapshots, pluginId) || null;
    };

    const onSettingsChangeFn = (callback) => {
      assertActive();
      if (typeof callback !== 'function') {
        throw new _Error('ERR_INVALID_SETTINGS_CALLBACK');
      }
      if (!hasSettingsBridge) {
        throw new _Error('ERR_SETTINGS_BRIDGE_NOT_DECLARED');
      }
      let subs = _MapGet(pluginSettingsListeners, pluginId);
      if (!subs) {
        subs = new _Set();
        _MapSet(pluginSettingsListeners, pluginId, subs);
      }
      _SetAdd(subs, callback);
      const unsub = () => {
        _SetDelete(subs, callback);
      };
      addPluginDisposer(pluginId, unsub);
      return unsub;
    };

    const saveSettingsFn = (nextData) => {
      assertActive();
      if (!hasSettingsBridge) {
        return makeRejectedPromise(new _Error('ERR_SETTINGS_BRIDGE_NOT_DECLARED'));
      }
      if (!nextData || typeof nextData !== 'object' || _ArrayIsArray(nextData)) {
        return makeRejectedPromise(new _Error('ERR_SETTINGS_MUST_BE_OBJECT'));
      }
      if (!hostBridge || typeof hostBridge.saveSettings !== 'function') {
        return makeRejectedPromise(new _Error('ERR_SETTINGS_SAVE_UNAVAILABLE'));
      }
      let rawJson;
      try {
        const clean = sanitizeJsonPayload(nextData);
        rawJson = _JSONStringify(clean);
      } catch (err) {
        return makeRejectedPromise(new _Error(err && err.message ? err.message : 'ERR_SETTINGS_INVALID_JSON'));
      }
      if (typeof rawJson !== 'string') {
        return makeRejectedPromise(new _Error('ERR_SETTINGS_INVALID_JSON'));
      }
      return safeResolveAndThen(hostBridge.saveSettings(pluginId, rawJson), (res) => {
        if (res && res.ok === true && res.snapshot && typeof res.snapshot === 'object') {
          const frozen = deepFreezeClone(res.snapshot);
          return _ObjectFreeze(shadowThenableOnResolvedValue({ ok: true, reason: null, snapshot: frozen }));
        }
        const reason = res?.reason || 'ERR_SETTINGS_SAVE_FAILED';
        const diag =
          res && res.diagnostic && typeof res.diagnostic === 'object'
            ? deepFreezeDiagnostic(res.diagnostic)
            : deepFreezeDiagnostic(normalizeHostDiagnostic({ code: reason }));
        return _ObjectFreeze(
          shadowThenableOnResolvedValue({
            ok: false,
            reason,
            snapshot: null,
            diagnostic: diag,
          })
        );
      });
    };

    const v3Context = createAddonContextV3({
      doc,
      win,
      pluginMeta,
      surface: hostSurface,
      hostVersion,
      uiAnchors,
      hostBridge,
      extraNoTranslateAttributes,
      styleManager,
      slotManager,
      surfaceGeometry,
      placementEngine,
      modalPortal,
      regionObserver,
      themeAndI18n,
      toastManager,
      statusItemRegistry,
      sectionActionRegistry,
      settingsPageCoordinator,
      serviceBus,
      eventBus,
      storageV3,
      registerCommand,
      listCommands,
      invokeCommand,
      isElementInsideIgnored: isIgnoredFn,
      readConfigScope,
      writeConfigScope,
      refreshConfigScope,
      invokeConfigAction,
      listConfigBackups,
      restoreConfigBackup,
      hasConfigBridge,
      frozenConfigScopes,
      hasSettingsBridge,
      getSettings: getSettingsFn,
      onSettingsChange: onSettingsChangeFn,
      saveSettings: saveSettingsFn,
      onSecretsChange: onSecretsChangeFn,
      emitSecretsChange: emitSecretsChangeFn,
      onUpdateStatusChange: onUpdateStatusChangeFn,
      openHostBridgeDialog: openHostBridgeDialogFn,
      assertActive,
      addDisposer: (fn) => addPluginDisposer(pluginId, fn),
      disposeSelf: disposeSelfFn,
      runSafe: runSafeFn,
      addManagedListener: addManagedListenerFn,
    });
    _MapSet(pluginV3Contexts, pluginId, v3Context);

    if (pluginMeta.sourceSchemaVersion === 3 || pluginMeta.apiVersion === 3) {
      return v3Context;
    }

    const handle = createV2CompatAdapter(v3Context, {
      hostProfileId,
      hasSettingsBridge,
      hasConfigBridge,
      configScopes: frozenConfigScopes,
      mountSlot(slotId, opts) {
        assertActive();
        return slotManager.mountSlot(pluginMeta, slotId, opts);
      },
      unmountSlot(slotId) {
        assertActive();
        return slotManager.unmountSlot(pluginId, slotId);
      },
      openModal(slotId, opts) {
        assertActive();
        return modalPortal.openModal(pluginMeta, slotId, opts);
      },
      openPopover(slotId, opts) {
        assertActive();
        return modalPortal.openPopover(pluginMeta, slotId, opts);
      },
      observeRegion(selector, callback, opts) {
        assertActive();
        return regionObserver.observeRegion(pluginId, selector, callback, opts);
      },
      registerSettingsTab(tabId, opts) {
        assertActive();
        return settingsTabs.registerSettingsTab(pluginId, tabId, opts);
      },
      isElementInsideIgnored: isIgnoredFn,
      getSettings: getSettingsFn,
      onSettingsChange: onSettingsChangeFn,
      saveSettings: saveSettingsFn,
      readConfigScope,
      writeConfigScope,
      refreshConfigScope,
      invokeConfigAction,
    });

    return handle;
  }

  function stagePluginHandle(pluginMeta, token, initialSettingsSnapshot = null, initialStorageSnapshot = null) {
    assertHostToken(token);
    if (
      storageV3 &&
      typeof storageV3.hydrateBucket === 'function' &&
      initialStorageSnapshot &&
      typeof initialStorageSnapshot === 'object' &&
      !_ArrayIsArray(initialStorageSnapshot)
    ) {
      const storagePerm = pluginMeta && pluginMeta.permissions && pluginMeta.permissions.storage;
      const isoMeta = pluginMeta && pluginMeta.isolation;
      const storageNs =
        (storagePerm && typeof storagePerm.namespace === 'string' && storagePerm.namespace) ||
        (isoMeta && typeof isoMeta.storageNamespace === 'string' && isoMeta.storageNamespace) ||
        pluginMeta.pluginId;
      storageV3.hydrateBucket(pluginMeta.pluginId, initialStorageSnapshot, storageNs);
    }
    const handle = createPluginHandle(pluginMeta, token, initialSettingsSnapshot);
    const runNonce = generateRunNonce();
    _MapSet(stagedHandles, runNonce, { pluginId: pluginMeta.pluginId, handle });
    return shadowThenableOnResolvedValue({ ok: true, runNonce });
  }

  function pushPluginSettings(pluginId, snapshot, token) {
    assertHostToken(token);
    if (!booted) {
      return shadowThenableOnResolvedValue({ ok: false, reason: 'ERR_KERNEL_NOT_BOOTED', delivered: 0 });
    }
    if (!_SetHas(pluginSettingsAllowed, pluginId)) {
      return shadowThenableOnResolvedValue({ ok: false, reason: 'ERR_SETTINGS_BRIDGE_NOT_BOUND', delivered: 0 });
    }
    const frozen = snapshot && typeof snapshot === 'object' ? deepFreezeClone(snapshot) : null;
    _MapSet(pluginSettingsSnapshots, pluginId, frozen);
    const subs = _MapGet(pluginSettingsListeners, pluginId);
    if (!subs || _SetSize(subs) === 0) {
      return shadowThenableOnResolvedValue({ ok: true, delivered: 0 });
    }
    const cbs = [];
    _SetForEach(subs, (cb) => {
      _ArrayPush(cbs, cb);
    });
    let delivered = 0;
    for (let i = 0; i < cbs.length; i++) {
      delivered += 1;
      try {
        const ret = cbs[i](frozen);
        observeAsyncValue(ret, undefined, (err) => {
          reportPluginError(pluginId, err && err.message ? err.message : _String(err));
          return undefined;
        });
      } catch (err) {
        reportPluginError(pluginId, err && err.message ? err.message : _String(err));
      }
    }
    return shadowThenableOnResolvedValue({ ok: true, delivered });
  }

  function consumeStagedHandle(runNonce) {
    if (typeof runNonce !== 'string' || !_MapHas(stagedHandles, runNonce)) {
      throw new _Error('ERR_INVALID_OR_CONSUMED_RUN_NONCE');
    }
    const entry = _MapGet(stagedHandles, runNonce);
    _MapDelete(stagedHandles, runNonce);
    return entry.handle;
  }

  // D-0013 / R1-F2 / R2-F3: Primordial-captured plugin runner immune to global
  // Promise.prototype.then/catch/finally/constructor, Promise.resolve/reject, and Symbol.species pollution.
  function runStagedPlugin(runNonce, runnerFn) {
    if (typeof runNonce !== 'string' || !_MapHas(stagedHandles, runNonce)) {
      throw new _Error('ERR_INVALID_OR_CONSUMED_RUN_NONCE');
    }
    const entry = _MapGet(stagedHandles, runNonce);
    _MapDelete(stagedHandles, runNonce);
    const { pluginId, handle } = entry;
    const failPlugin = (err) => {
      const detail = err && err.message ? _String(err.message) : _String(err);
      try {
        disposePluginInternal(pluginId);
      } catch (_d) {}
      try {
        reportPluginError(pluginId, detail);
      } catch (_r) {}
      return shadowThenableOnResolvedValue({ ok: false, error: detail });
    };
    if (typeof runnerFn !== 'function') {
      return failPlugin(new _Error('ERR_PLUGIN_RUNNER_REQUIRED'));
    }
    try {
      const ret = _ReflectApply(runnerFn, undefined, [handle]);
      const obs = observeAsyncValue(
        ret,
        () => shadowThenableOnResolvedValue({ ok: true }),
        (asyncErr) => failPlugin(asyncErr)
      );
      if (obs.isAsync) {
        return obs.promise;
      }
      return shadowThenableOnResolvedValue({ ok: true });
    } catch (syncErr) {
      return failPlugin(syncErr);
    }
  }

  function clearStagedHandle(runNonce, token) {
    assertHostToken(token);
    if (typeof runNonce !== 'string') return false;
    return _MapDelete(stagedHandles, runNonce);
  }

  function selectSettingsTab(pluginId, tabId, token) {
    assertHostToken(token);
    if (!booted || !settingsTabs || typeof settingsTabs.selectTab !== 'function') {
      return shadowThenableOnResolvedValue({ ok: false, reason: 'ERR_KERNEL_NOT_BOOTED' });
    }
    const res = settingsTabs.selectTab(pluginId, tabId);
    if (res && res.ok === false && res.reason === 'ERR_SETTINGS_TAB_SELECT_FAILED') {
      reportPluginError(pluginId, res.error || res.reason);
    } else if (res && res.ok === true && res.result !== undefined) {
      observeAsyncValue(res.result, undefined, (err) => {
        reportPluginError(pluginId, err && err.message ? err.message : _String(err));
        return undefined;
      });
    }
    return shadowThenableOnResolvedValue(res);
  }

  function listHostActions(token) {
    assertHostToken(token);
    const out = [];
    _MapForEach(pluginActions, (map) => {
      _MapForEach(map, (a) => {
        _ArrayPush(out, {
          pluginId: a.pluginId,
          actionId: a.actionId,
          label: typeof a.getLabel === 'function' ? _String(a.getLabel() || a.label) : a.label,
          runnable: typeof a.run === 'function',
        });
      });
    });
    return shadowThenableOnResolvedValue(out);
  }

  function invokeHostAction(targetPluginId, actionId, args, token) {
    assertHostToken(token);
    if (typeof targetPluginId !== 'string' || !targetPluginId || typeof actionId !== 'string' || !actionId) {
      return shadowThenableOnResolvedValue({ ok: false, reason: 'ERR_ACTION_NOT_FOUND' });
    }
    const map = _MapGet(pluginActions, targetPluginId);
    const a = map && _MapGet(map, actionId);
    if (!a || typeof a.run !== 'function') {
      return shadowThenableOnResolvedValue({ ok: false, reason: `ERR_ACTION_NOT_FOUND:${targetPluginId}:${actionId}` });
    }
    try {
      const result = _ReflectApply(a.run, undefined, _ArrayIsArray(args) ? args : []);
      const obs = observeAsyncValue(result, undefined, (err) => {
        reportPluginError(targetPluginId, err && err.message ? err.message : _String(err));
        return undefined;
      });
      return shadowThenableOnResolvedValue({ ok: true, reason: null, result: obs.isAsync ? obs.promise : result });
    } catch (err) {
      const detail = err && err.message ? err.message : _String(err);
      reportPluginError(targetPluginId, detail);
      return shadowThenableOnResolvedValue({ ok: false, reason: 'ERR_ACTION_EXEC_FAILED', error: detail });
    }
  }

  function pushUpdateStatus(payload, token) {
    assertHostToken(token);
    if (!booted) return 0;
    const rawState = payload && typeof payload === 'object' && payload.state && typeof payload.state === 'object'
      ? payload.state
      : {};
    const hostInfo = rawState.host && typeof rawState.host === 'object' ? rawState.host : null;
    const pluginsMap = rawState.plugins && typeof rawState.plugins === 'object' ? rawState.plugins : {};
    let delivered = 0;

    _MapForEach(pluginUpdateListeners, (subs, pid) => {
      if (!subs || _SetSize(subs) === 0) return;
      const selfPluginInfo = _ObjectHasOwn(pluginsMap, pid) ? pluginsMap[pid] : null;
      const ev = deepFreezeClone({
        kind: payload && typeof payload.kind === 'string' ? payload.kind : 'updates-checked',
        pluginId: pid,
        plugin: selfPluginInfo || null,
        host: hostInfo
          ? {
              currentVersion: hostInfo.currentVersion || hostVersion,
              latestVersion: hostInfo.latestVersion || hostVersion,
              updateAvailable: Boolean(hostInfo.updateAvailable),
              restartRequired: Boolean(hostInfo.restartRequired),
              stagedVersion: hostInfo.stagedVersion || null,
            }
          : null,
      });
      const cbs = [];
      _SetForEach(subs, (cb) => {
        _ArrayPush(cbs, cb);
      });
      for (let i = 0; i < cbs.length; i += 1) {
        delivered += 1;
        try {
          const ret = cbs[i](ev);
          observeAsyncValue(ret, undefined, (err) => {
            reportPluginError(pid, err && err.message ? err.message : _String(err));
            return undefined;
          });
        } catch (err) {
          reportPluginError(pid, err && err.message ? err.message : _String(err));
        }
      }
    });
    return delivered;
  }

  function emitHostEvent(topic, payload, token) {
    assertHostToken(token);
    if (!booted || !eventBus || typeof eventBus.emit !== 'function') {
      return 0;
    }
    return eventBus.emit('__host__', topic, payload);
  }

  function hardenPromise(p) {
    return isNativePromise(p) ? hardenReturnedPromise(p) : p;
  }

  const api = _ObjectFreeze({
    boot,
    createPluginHandle,
    stagePluginHandle,
    pushPluginSettings,
    pushUpdateStatus,
    emitHostEvent,
    consumeStagedHandle,
    runStagedPlugin,
    hardenPromise,
    clearStagedHandle,
    disposePlugin,
    reportPluginError,
    getErrors: () => _ArraySlice(recordedErrors),
    getBridgeStatus: () =>
      shadowThenableOnResolvedValue({ booted, docGenId, hostProfileId, surface: hostSurface, hasBridge: !!hostBridge }),
    listSettingsTabs: () => (settingsTabs ? settingsTabs.listTabs() : []),
    selectSettingsTab,
    listSettingsPages: () => (settingsPageCoordinator ? settingsPageCoordinator.listSettingsPages() : []),
    openSettingsPage: (pid, pageId, token) => {
      assertHostToken(token);
      return shadowThenableOnResolvedValue(
        settingsPageCoordinator
          ? settingsPageCoordinator.openSettingsPage(pid, pageId)
          : { ok: false, reason: 'ERR_KERNEL_NOT_BOOTED' }
      );
    },
    listStatusItems: () => (statusItemRegistry ? statusItemRegistry.listStatusItems() : []),
    invokeStatusItem: (pid, itemId, clickEv, token) => {
      assertHostToken(token);
      return shadowThenableOnResolvedValue(
        statusItemRegistry
          ? statusItemRegistry.invokeStatusItem(pid, itemId, clickEv)
          : { ok: false, reason: 'ERR_KERNEL_NOT_BOOTED' }
      );
    },
    listSectionActions: () => (sectionActionRegistry ? sectionActionRegistry.listSectionActions() : []),
    invokeSectionAction: (pid, actionId, clickEv, token) => {
      assertHostToken(token);
      return shadowThenableOnResolvedValue(
        sectionActionRegistry
          ? sectionActionRegistry.invokeSectionAction(pid, actionId, clickEv)
          : { ok: false, reason: 'ERR_KERNEL_NOT_BOOTED' }
      );
    },
    syncSectionActions: (token) => {
      assertHostToken(token);
      if (sectionActionRegistry && typeof sectionActionRegistry.syncDomNow === 'function') {
        sectionActionRegistry.syncDomNow();
        return true;
      }
      return false;
    },
    getHostLocale: () => (themeAndI18n && typeof themeAndI18n.getLocale === 'function' ? themeAndI18n.getLocale() : 'en'),
    setHostLocale: (locale, token, opts) => {
      assertHostToken(token);
      return themeAndI18n && typeof themeAndI18n.setLocale === 'function'
        ? themeAndI18n.setLocale(locale, opts && typeof opts === 'object' ? opts : undefined)
        : 'en';
    },
    listHostActions,
    invokeHostAction,
    setHostBridgeDialogOpener(fn, token) {
      assertHostToken(token);
      hostBridgeDialogOpener = typeof fn === 'function' ? fn : null;
      return true;
    },
    getSurfaceBounds: (surfaceIdOrOpts) => (surfaceGeometry ? surfaceGeometry.getSurfaceBounds(surfaceIdOrOpts) : null),
    getActiveSurface: () => (surfaceGeometry ? surfaceGeometry.getActiveSurface() : null),
    listSurfaces: () => (surfaceGeometry ? surfaceGeometry.listSurfaces() : _ObjectFreeze(['viewport'])),
  });

  return api;
}

if (typeof globalThis !== 'undefined' && typeof globalThis.document !== 'undefined') {
  if (!globalThis.__addonHostKernel) {
    Object.defineProperty(globalThis, '__addonHostKernel', {
      value: createRendererKernel(globalThis.document, globalThis.window || globalThis),
      writable: false,
      configurable: false,
      enumerable: false,
    });
  }
}

module.exports = {
  createRendererKernel,
  UI_GRID_MERGE_STYLE_ATTR,
  isSafeGridMergeSelector,
  buildUiGridMergeCss,
  applyUiGridMerges,
};

  }
  };
  const __cache = Object.create(null);
  function __req(id) {
    const key = id.endsWith('.js') ? id : id + '.js';
    if (__cache[key]) return __cache[key].exports;
    const fn = __mods[key];
    if (!fn) throw new Error('ERR_KERNEL_BUNDLE_MISSING_MOD:' + key);
    const mod = { exports: {} };
    __cache[key] = mod;
    fn(mod, mod.exports, __req);
    return mod.exports;
  }
  const kernelMod = __req('./kernel.js');
  if (typeof globalThis !== 'undefined' && typeof globalThis.document !== 'undefined') {
    if (!globalThis.__addonHostKernel) {
      Object.defineProperty(globalThis, '__addonHostKernel', {
        value: kernelMod.createRendererKernel(globalThis.document, globalThis.window || globalThis),
        writable: false,
        configurable: false,
        enumerable: false,
      });
    }
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = kernelMod;
  }
})();
