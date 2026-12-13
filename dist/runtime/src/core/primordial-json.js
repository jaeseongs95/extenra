'use strict';

/**
 * Primordial-safe JSON serializer immune to shared-realm `Object.prototype.toJSON`,
 * `Array.prototype.toJSON`, and `globalThis.JSON.stringify` tampering.
 *
 * ZERO Node.js built-in imports, ZERO external dependencies, ZERO vendor literals.
 */

const _ObjectKeys = Object.keys;
const _ObjectHasOwn = Function.prototype.call.bind(Object.prototype.hasOwnProperty);
const _ObjectGetPrototypeOf = Object.getPrototypeOf;
const _ObjectPrototype = Object.prototype;
const _ArrayPrototype = Array.prototype;
const _ArrayIsArray = Array.isArray;
const _NumberIsFinite = Number.isFinite;
const _String = String;
const _JSONStringify = JSON.stringify;
const _TypeError = TypeError;
const _Set = Set;
const _SetHas = Function.prototype.call.bind(Set.prototype.has);
const _SetAdd = Function.prototype.call.bind(Set.prototype.add);
const _SetDelete = Function.prototype.call.bind(Set.prototype.delete);
const _DateGetTime = Function.prototype.call.bind(Date.prototype.getTime);
const _DateToISOString = Function.prototype.call.bind(Date.prototype.toISOString);
const { CORE_ERROR_CODES } = require('./domain-enums');

function isNativeDate(val) {
  // Fast prototype check skips plain objects/arrays without V8 TypeError overhead
  // and without calling Object.prototype.toString (which reads Symbol.toStringTag).
  const proto = _ObjectGetPrototypeOf(val);
  if (proto === _ObjectPrototype || proto === _ArrayPrototype || proto === null) {
    return false;
  }
  try {
    _DateGetTime(val);
    return true;
  } catch (_err) {
    return false;
  }
}

function stringifyPrimitiveString(str) {
  // Calling captured JSON.stringify on a primitive JS string never invokes Object.prototype.toJSON
  // or String.prototype.toJSON per ECMA-262 SerializeJSONProperty.
  return _JSONStringify(str);
}

const DEFAULT_MAX_DEPTH = 64;
const DEFAULT_MAX_NODES = 32768;
const DEFAULT_MAX_ARRAY_LENGTH = 65536;
const DEFAULT_MAX_OUTPUT_CHARS = 4 * 1024 * 1024;

function readPositiveLimit(opts, key, fallback) {
  if (!opts || typeof opts !== 'object' || !_ObjectHasOwn(opts, key)) return fallback;
  const val = opts[key];
  return typeof val === 'number' && _NumberIsFinite(val) && val >= 1 ? val : fallback;
}

/**
 * Serializes a JSON-compatible value without consulting prototype `toJSON` hooks,
 * enforcing strict recursion depth, total visited node (anti-DAG), sparse/oversized array,
 * and total output character budgets.
 *
 * @param {unknown} value
 * @param {{ maxDepth?: number, maxNodes?: number, maxArrayLength?: number, maxOutputChars?: number }} [opts]
 * @returns {string | undefined}
 */
function safeJsonStringify(value, opts) {
  const maxDepth = readPositiveLimit(opts, 'maxDepth', DEFAULT_MAX_DEPTH);
  const maxNodes = readPositiveLimit(opts, 'maxNodes', DEFAULT_MAX_NODES);
  const maxArrayLength = readPositiveLimit(opts, 'maxArrayLength', DEFAULT_MAX_ARRAY_LENGTH);
  const maxOutputChars = readPositiveLimit(opts, 'maxOutputChars', DEFAULT_MAX_OUTPUT_CHARS);
  const seen = new _Set();
  let visitedNodes = 0;
  let totalOutputChars = 0;

  function accountChars(count) {
    totalOutputChars += count;
    if (totalOutputChars > maxOutputChars) {
      throw new _TypeError(CORE_ERROR_CODES.JSON_OUTPUT_TOO_LARGE);
    }
  }

  function accountOutput(str) {
    accountChars(str.length);
    return str;
  }

  function serialize(val, depth) {
    if (depth > maxDepth) {
      throw new _TypeError(CORE_ERROR_CODES.JSON_MAX_DEPTH_EXCEEDED);
    }
    visitedNodes += 1;
    if (visitedNodes > maxNodes) {
      throw new _TypeError(CORE_ERROR_CODES.JSON_MAX_NODES_EXCEEDED);
    }
    if (val === null) return accountOutput('null');
    const t = typeof val;
    if (t === 'boolean') return accountOutput(val ? 'true' : 'false');
    if (t === 'number') return accountOutput(_NumberIsFinite(val) ? _String(val) : 'null');
    if (t === 'string') return accountOutput(stringifyPrimitiveString(val));
    if (t === 'bigint') throw new _TypeError('Do not know how to serialize a BigInt');
    if (t === 'undefined' || t === 'function' || t === 'symbol') return undefined;

    if (isNativeDate(val)) {
      const ms = _DateGetTime(val);
      return accountOutput(_NumberIsFinite(ms) ? stringifyPrimitiveString(_DateToISOString(val)) : 'null');
    }

    if (_SetHas(seen, val)) {
      throw new _TypeError('Converting circular structure to JSON');
    }
    _SetAdd(seen, val);
    try {
      if (_ArrayIsArray(val)) {
        const len = val.length;
        if (len > maxArrayLength || len > maxNodes - visitedNodes + 1) {
          throw new _TypeError(CORE_ERROR_CODES.JSON_ARRAY_TOO_LARGE);
        }
        accountChars(1); // '['
        let out = '[';
        for (let i = 0; i < len; i += 1) {
          if (i > 0) {
            accountChars(1); // ','
            out += ',';
          }
          const elem = _ObjectHasOwn(val, i) ? val[i] : undefined;
          const part = serialize(elem, depth + 1);
          out += part === undefined ? accountOutput('null') : part;
        }
        accountChars(1); // ']'
        return `${out}]`;
      }
      const keys = _ObjectKeys(val);
      if (keys.length > maxNodes - visitedNodes + 1) {
        throw new _TypeError(CORE_ERROR_CODES.JSON_MAX_NODES_EXCEEDED);
      }
      accountChars(1); // '{'
      let out = '{';
      let first = true;
      for (let i = 0; i < keys.length; i += 1) {
        const k = keys[i];
        if (!_ObjectHasOwn(val, k)) continue;
        const part = serialize(val[k], depth + 1);
        if (part === undefined) continue;
        if (!first) {
          accountChars(1); // ','
          out += ',';
        }
        first = false;
        const keyJson = accountOutput(stringifyPrimitiveString(k));
        accountChars(1); // ':'
        out += `${keyJson}:${part}`;
      }
      accountChars(1); // '}'
      return `${out}}`;
    } finally {
      _SetDelete(seen, val);
    }
  }

  return serialize(value, 0);
}

module.exports = {
  DEFAULT_MAX_DEPTH,
  DEFAULT_MAX_NODES,
  DEFAULT_MAX_ARRAY_LENGTH,
  DEFAULT_MAX_OUTPUT_CHARS,
  safeJsonStringify,
};
