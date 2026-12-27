'use strict';

const CORE_ERROR_CODES =
  typeof require === 'function'
    ? require('./domain-enums').CORE_ERROR_CODES
    : Object.freeze(
        Object.assign(Object.create(null), {
          INVALID_PLUGIN_ID: 'ERR_INVALID_PLUGIN_ID',
          SERVICE_NAMESPACE_MISMATCH: 'ERR_SERVICE_NAMESPACE_MISMATCH',
          BUS_PAYLOAD_TOO_LARGE: 'ERR_BUS_PAYLOAD_TOO_LARGE',
          INVALID_SERVICE_PERMISSIONS: 'ERR_INVALID_SERVICE_PERMISSIONS',
        })
      );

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

// Capture JS primordials at module load so shared World 998 prototype tampering cannot bypass policy checks.
const _Error = Error;
const _String = String;
const _ObjectFreeze = Object.freeze;
const _ObjectKeys = Object.keys;
const _ObjectCreate = Object.create;
const _ObjectDefineProperty = Object.defineProperty;
const _ObjectHasOwn = Function.prototype.call.bind(Object.prototype.hasOwnProperty);
const _ObjectGetOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;
const _ArrayIsArray = Array.isArray;
const _NumberIsFinite = Number.isFinite;
const _Date = Date;
const _DateGetTime = Function.prototype.call.bind(Date.prototype.getTime);
const _NodeProto = typeof Node === 'function' ? Node.prototype : null;
const _nodeTypeDesc = _NodeProto ? _ObjectGetOwnPropertyDescriptor(_NodeProto, 'nodeType') : null;
const _nodeTypeGetter =
  _nodeTypeDesc && typeof _nodeTypeDesc.get === 'function'
    ? Function.prototype.call.bind(_nodeTypeDesc.get)
    : null;
const _Set = Set;
const _SetHas = Function.prototype.call.bind(Set.prototype.has);
const _SetAdd = Function.prototype.call.bind(Set.prototype.add);
const _WeakSet = WeakSet;
const _WeakSetHas = Function.prototype.call.bind(WeakSet.prototype.has);
const _WeakSetAdd = Function.prototype.call.bind(WeakSet.prototype.add);
const _WeakSetDelete = Function.prototype.call.bind(WeakSet.prototype.delete);
// Capture RegExp.prototype.exec directly so shared-realm prototype hooks cannot intercept matches.
const _RegExpExec = Function.prototype.call.bind(RegExp.prototype.exec);
const _RegExpCtor = RegExp;
const _StringStartsWith = Function.prototype.call.bind(String.prototype.startsWith);
const _StringEndsWith = Function.prototype.call.bind(String.prototype.endsWith);
const _StringIndexOf = Function.prototype.call.bind(String.prototype.indexOf);
const _StringSlice = Function.prototype.call.bind(String.prototype.slice);

const WELL_KNOWN_HOST_SERVICES = _ObjectFreeze(['host.statusbar']);
const WELL_KNOWN_HOST_SERVICE_SET = new _Set(WELL_KNOWN_HOST_SERVICES);
const PLUGIN_ID_RE = /^[a-z0-9][a-z0-9._-]{1,63}$/;
const WINDOWS_DOS_DEVICE_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9]|conin\$|conout\$|clock\$)(?:\s*(?:\.|$))/i;
const SERVICE_SEGMENT_RE = /^[a-z0-9][a-z0-9_-]{1,63}$/;
const SERVICE_NAME_RE = /^[a-z0-9][a-z0-9._-]{1,63}\.[a-z0-9][a-z0-9_-]{1,63}$/;
const ALLOWED_CALLER_RE = /^(?:\*|[a-z0-9][a-z0-9._-]{1,63})$/;
const FORBIDDEN_KEYS = new _Set(['__proto__', 'constructor', 'prototype']);
const MAX_PAYLOAD_DEPTH = 12;
const MAX_PAYLOAD_NODES = 4096;
const MAX_PROVIDED_SERVICES = 64;
const MAX_CONSUMED_SERVICES = 128;
const MAX_ALLOWED_CALLERS = 128;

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

function readNativeNodeType(val) {
  if (!_nodeTypeGetter) return null;
  try {
    const t = _nodeTypeGetter(val);
    return typeof t === 'number' ? t : null;
  } catch (_e) {
    return null;
  }
}

function isDomNodeObject(val) {
  if (readNativeNodeType(val) !== null) {
    return true;
  }
  // Reject own-property DOM node mocks (e.g., non-browser tests) without reading Object.prototype.
  return (
    _ObjectHasOwn(val, 'nodeType') &&
    _ObjectHasOwn(val, 'nodeName') &&
    typeof val.nodeType === 'number' &&
    typeof val.nodeName === 'string'
  );
}

/**
 * Validates a namespaced inter-addon service name (`<pluginId>.<service>`).
 * Rejects reserved `host` plugin namespaces, checks `host.*` well-known slots before prefix
 * matching, and requires a single dot-free service segment to prevent cross-plugin hijacking.
 *
 * @param {string} pluginId
 * @param {string} serviceName
 * @param {{ allowWellKnownHostServices?: boolean }} [opts]
 * @returns {{ ok: boolean, serviceName?: string, isWellKnownHostService?: boolean, reason?: string }}
 */
function validateServiceName(pluginId, serviceName, opts) {
  // Read only own property to ignore inherited prototype values.
  const allowWellKnownHostServices = !!getOwn(opts, 'allowWellKnownHostServices');
  if (typeof pluginId !== 'string' || !pluginId) {
    return { ok: false, reason: CORE_ERROR_CODES.INVALID_PLUGIN_ID };
  }
  if (pluginId === 'host' || _StringStartsWith(pluginId, 'host.') || _RegExpExec(WINDOWS_DOS_DEVICE_RE, pluginId) !== null) {
    return { ok: false, reason: 'ERR_FORBIDDEN_PLUGIN_ID' };
  }
  if (
    _RegExpExec(PLUGIN_ID_RE, pluginId) === null ||
    _StringIndexOf(pluginId, '..') !== -1 ||
    _StringEndsWith(pluginId, '.') ||
    _SetHas(FORBIDDEN_KEYS, pluginId)
  ) {
    return { ok: false, reason: CORE_ERROR_CODES.INVALID_PLUGIN_ID };
  }
  if (typeof serviceName !== 'string' || _RegExpExec(SERVICE_NAME_RE, serviceName) === null) {
    return { ok: false, reason: 'ERR_INVALID_SERVICE_NAME' };
  }
  if (_StringStartsWith(serviceName, 'host.')) {
    if (allowWellKnownHostServices && _SetHas(WELL_KNOWN_HOST_SERVICE_SET, serviceName)) {
      return { ok: true, serviceName, isWellKnownHostService: true };
    }
    return { ok: false, reason: CORE_ERROR_CODES.SERVICE_NAMESPACE_MISMATCH };
  }
  if (_StringStartsWith(serviceName, `${pluginId}.`)) {
    const suffix = _StringSlice(serviceName, pluginId.length + 1);
    if (_RegExpExec(SERVICE_SEGMENT_RE, suffix) !== null) {
      return { ok: true, serviceName, isWellKnownHostService: false };
    }
  }
  return { ok: false, reason: CORE_ERROR_CODES.SERVICE_NAMESPACE_MISMATCH };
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
  if (!_ArrayIsArray(allowedCallers) || allowedCallers.length === 0 || allowedCallers.length > MAX_ALLOWED_CALLERS) {
    return false; // Default-deny / fail-closed on oversized or sparse arrays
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
 * Deep-clones and sanitizes an untrusted service-bus payload, stripping unsafe prototype keys
 * and enforcing strict recursion depth and total visited node budgets.
 *
 * @param {unknown} value
 * @param {number} [maxDepth=MAX_PAYLOAD_DEPTH]
 * @param {number} [maxNodes=MAX_PAYLOAD_NODES]
 * @returns {unknown}
 */
function sanitizeBusPayload(value, maxDepth = MAX_PAYLOAD_DEPTH, maxNodes = MAX_PAYLOAD_NODES) {
  const seen = new _WeakSet();
  const nodeBudget = typeof maxNodes === 'number' && _NumberIsFinite(maxNodes) && maxNodes >= 1 ? maxNodes : MAX_PAYLOAD_NODES;
  let visitedNodes = 0;

  function clone(val, depth) {
    if (depth > maxDepth) {
      throw new _Error('ERR_BUS_PAYLOAD_TOO_DEEP');
    }
    visitedNodes += 1;
    if (visitedNodes > nodeBudget) {
      throw new _Error(CORE_ERROR_CODES.BUS_PAYLOAD_TOO_LARGE);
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
      // Reject DOM nodes or host objects using brand check & own-property guard (prototype-pollution safe)
      if (isDomNodeObject(val)) {
        throw new _Error('ERR_BUS_PAYLOAD_DOM_NODE_FORBIDDEN');
      }
      _WeakSetAdd(seen, val);
      try {
        if (_ArrayIsArray(val)) {
          if (val.length > nodeBudget - visitedNodes) {
            throw new _Error(CORE_ERROR_CODES.BUS_PAYLOAD_TOO_LARGE);
          }
          const arr = [];
          for (let i = 0; i < val.length; i += 1) {
            const elem = _ObjectHasOwn(val, i) ? val[i] : undefined;
            defineSafeDataProp(arr, i, clone(elem, depth + 1));
          }
          return arr;
        }
        // Use internal [[DateValue]] brand check via captured Date.prototype.getTime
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
 * @returns {{ ok: boolean, provide?: Array<{ name: string, allowedCallers: string[] }>, consume?: string[], reason?: string, errors?: string[] }}
 */
function validateServicePermissions(pluginId, servicesPerm) {
  if (servicesPerm === null || servicesPerm === undefined) {
    return { ok: true, provide: [], consume: [] };
  }
  if (typeof servicesPerm !== 'object' || _ArrayIsArray(servicesPerm)) {
    return {
      ok: false,
      reason: CORE_ERROR_CODES.INVALID_SERVICE_PERMISSIONS,
      errors: ['permissions.services must be an object'],
    };
  }
  const errors = [];
  const provide = [];
  const seenProvide = new _Set();

  const rawProvide = getOwn(servicesPerm, 'provide');
  if (rawProvide !== undefined && !_ArrayIsArray(rawProvide)) {
    pushSafe(errors, 'permissions.services.provide must be an array');
  } else if (rawProvide !== undefined && _ArrayIsArray(rawProvide)) {
    if (rawProvide.length > MAX_PROVIDED_SERVICES) {
      pushSafe(errors, `permissions.services.provide exceeds maximum entries (${MAX_PROVIDED_SERVICES})`);
    } else {
      for (let i = 0; i < rawProvide.length; i += 1) {
        const entry = _ObjectHasOwn(rawProvide, i) ? rawProvide[i] : undefined;
        if (!entry || typeof entry !== 'object' || _ArrayIsArray(entry)) {
          pushSafe(errors, `permissions.services.provide[${i}] must be an object`);
          continue;
        }
        const entryName = getOwn(entry, 'name');
        const nameOpts = _ObjectCreate(null);
        nameOpts.allowWellKnownHostServices = true;
        const check = validateServiceName(pluginId, entryName, nameOpts);
        if (!check.ok) {
          pushSafe(errors, `permissions.services.provide[${i}].name "${safeDiagString(entryName)}": ${check.reason}`);
          continue;
        }
        if (_SetHas(seenProvide, entryName)) {
          pushSafe(errors, `Duplicate provided service "${entryName}"`);
          continue;
        }
        _SetAdd(seenProvide, entryName);
        const callersCopy = [];
        const seenCallers = new _Set();
        const rawCallers = getOwn(entry, 'allowedCallers');
        if (rawCallers !== undefined && !_ArrayIsArray(rawCallers)) {
          pushSafe(errors, `permissions.services.provide[${i}].allowedCallers must be an array`);
          continue;
        }
        if (rawCallers !== undefined && _ArrayIsArray(rawCallers)) {
          if (rawCallers.length > MAX_ALLOWED_CALLERS) {
            pushSafe(
              errors,
              `permissions.services.provide[${i}].allowedCallers exceeds maximum entries (${MAX_ALLOWED_CALLERS})`
            );
            continue;
          }
          for (let j = 0; j < rawCallers.length; j += 1) {
            const caller = _ObjectHasOwn(rawCallers, j) ? rawCallers[j] : undefined;
            if (typeof caller !== 'string' || _RegExpExec(ALLOWED_CALLER_RE, caller) === null) {
              pushSafe(errors, `permissions.services.provide[${i}].allowedCallers[${j}] "${safeDiagString(caller)}" is invalid`);
            } else if (!_SetHas(seenCallers, caller)) {
              _SetAdd(seenCallers, caller);
              pushSafe(callersCopy, caller);
            }
          }
        }
        pushSafe(provide, {
          name: entryName,
          allowedCallers: callersCopy,
        });
      }
    }
  }

  const consume = [];
  const seenConsume = new _Set();
  const rawConsume = getOwn(servicesPerm, 'consume');
  if (rawConsume !== undefined && !_ArrayIsArray(rawConsume)) {
    pushSafe(errors, 'permissions.services.consume must be an array');
  } else if (rawConsume !== undefined && _ArrayIsArray(rawConsume)) {
    if (rawConsume.length > MAX_CONSUMED_SERVICES) {
      pushSafe(errors, `permissions.services.consume exceeds maximum entries (${MAX_CONSUMED_SERVICES})`);
    } else {
      for (let i = 0; i < rawConsume.length; i += 1) {
        const name = _ObjectHasOwn(rawConsume, i) ? rawConsume[i] : undefined;
        if (typeof name !== 'string' || _RegExpExec(SERVICE_NAME_RE, name) === null) {
          pushSafe(errors, `Invalid consumed service name "${safeDiagString(name)}"`);
        } else if (!_SetHas(seenConsume, name)) {
          _SetAdd(seenConsume, name);
          pushSafe(consume, name);
        }
      }
    }
  }

  if (errors.length > 0) {
    return { ok: false, reason: CORE_ERROR_CODES.INVALID_SERVICE_PERMISSIONS, errors };
  }
  return { ok: true, provide, consume };
}

const serviceBusPolicyExports = {
  WELL_KNOWN_HOST_SERVICES,
  MAX_PAYLOAD_DEPTH,
  MAX_PAYLOAD_NODES,
  validateServiceName,
  isCallerAllowed,
  sanitizeBusPayload,
  validateServicePermissions,
};

_ObjectDefineProperty(serviceBusPolicyExports, 'SERVICE_NAME_RE', {
  enumerable: true,
  get() {
    return new _RegExpCtor(SERVICE_NAME_RE.source, SERVICE_NAME_RE.flags);
  },
});
_ObjectDefineProperty(serviceBusPolicyExports, 'ALLOWED_CALLER_RE', {
  enumerable: true,
  get() {
    return new _RegExpCtor(ALLOWED_CALLER_RE.source, ALLOWED_CALLER_RE.flags);
  },
});

module.exports = serviceBusPolicyExports;
