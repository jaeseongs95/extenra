'use strict';

/**
 * Primordial-safe JSON serializer immune to shared-realm `Object.prototype.toJSON`,
 * `Array.prototype.toJSON`, and `globalThis.JSON.stringify` tampering.
 *
 * ZERO Node.js built-in imports, ZERO external dependencies, ZERO vendor literals.
 */

const _ObjectKeys = Object.keys;
const _ObjectHasOwn = Function.prototype.call.bind(Object.prototype.hasOwnProperty);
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

function isNativeDate(val) {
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

/**
 * Serializes a JSON-compatible value without consulting prototype `toJSON` hooks.
 *
 * @param {unknown} value
 * @returns {string | undefined}
 */
function safeJsonStringify(value) {
  const seen = new _Set();

  function serialize(val) {
    if (val === null) return 'null';
    const t = typeof val;
    if (t === 'boolean') return val ? 'true' : 'false';
    if (t === 'number') return _NumberIsFinite(val) ? _String(val) : 'null';
    if (t === 'string') return stringifyPrimitiveString(val);
    if (t === 'bigint') throw new _TypeError('Do not know how to serialize a BigInt');
    if (t === 'undefined' || t === 'function' || t === 'symbol') return undefined;

    if (isNativeDate(val)) {
      const ms = _DateGetTime(val);
      return _NumberIsFinite(ms) ? stringifyPrimitiveString(_DateToISOString(val)) : 'null';
    }

    if (_SetHas(seen, val)) {
      throw new _TypeError('Converting circular structure to JSON');
    }
    _SetAdd(seen, val);
    try {
      if (_ArrayIsArray(val)) {
        let out = '[';
        const len = val.length;
        for (let i = 0; i < len; i += 1) {
          if (i > 0) out += ',';
          const elem = _ObjectHasOwn(val, i) ? val[i] : undefined;
          const part = serialize(elem);
          out += part === undefined ? 'null' : part;
        }
        return `${out}]`;
      }
      const keys = _ObjectKeys(val);
      let out = '{';
      let first = true;
      for (let i = 0; i < keys.length; i += 1) {
        const k = keys[i];
        if (!_ObjectHasOwn(val, k)) continue;
        const part = serialize(val[k]);
        if (part === undefined) continue;
        if (!first) out += ',';
        first = false;
        out += `${stringifyPrimitiveString(k)}:${part}`;
      }
      return `${out}}`;
    } finally {
      _SetDelete(seen, val);
    }
  }

  return serialize(value);
}

module.exports = {
  safeJsonStringify,
};
