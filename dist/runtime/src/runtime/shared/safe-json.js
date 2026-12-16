'use strict';

/**
 * Iterative prototype-pollution-safe JSON parser & single-pass inline serializer (zero external dependencies).
 */

const DANGEROUS_KEY_LIST = Object.freeze(['__proto__', 'constructor', 'prototype']);
const DANGEROUS_KEY_SET = new Set(DANGEROUS_KEY_LIST);
const MAX_SCAN_ARRAY_LENGTH = 131072;
const MAX_SCAN_NODES = 262144;
const INLINE_JSON_ESCAPE_RE = /[<>&\u2028\u2029]/g;
const INLINE_JSON_ESCAPE_MAP = Object.freeze(
  Object.assign(Object.create(null), {
    '<': '\\u003c',
    '>': '\\u003e',
    '&': '\\u0026',
    '\u2028': '\\u2028',
    '\u2029': '\\u2029',
  })
);

/**
 * Iteratively checks whether an arbitrary value graph contains any own dangerous prototype-pollution key
 * (`__proto__`, `constructor`, `prototype`), failing closed when sparse/oversized arrays or total node
 * budgets exceed safe bounds (`MAX_SCAN_ARRAY_LENGTH`, `MAX_SCAN_NODES`).
 *
 * @param {unknown} value
 * @returns {boolean}
 */
function hasDangerousProtoKey(value) {
  if (!value || typeof value !== 'object') return false;
  const stack = [value];
  const seen = new Set();
  let visited = 0;
  while (stack.length > 0) {
    const cur = stack.pop();
    if (!cur || typeof cur !== 'object' || seen.has(cur)) continue;
    seen.add(cur);
    visited += 1;
    if (visited > MAX_SCAN_NODES) return true;
    if (Array.isArray(cur) && cur.length > MAX_SCAN_ARRAY_LENGTH) {
      return true;
    }
    // Object.keys skips unallocated sparse-array holes while also catching non-index dangerous keys on arrays.
    const keys = Object.keys(cur);
    for (let i = 0; i < keys.length; i += 1) {
      const k = keys[i];
      if (DANGEROUS_KEY_SET.has(k)) return true;
      const v = cur[k];
      if (v && typeof v === 'object') stack.push(v);
    }
  }
  return false;
}

const UNSAFE_JSON_PROTO_KEY_CODE = 'ERR_UNSAFE_JSON_PROTO_KEY';

/**
 * Checks whether an error was raised for a dangerous JSON prototype-pollution key.
 *
 * @param {unknown} err
 * @returns {boolean}
 */
function isUnsafeProtoKeyError(err) {
  return Boolean(err && typeof err === 'object' && err.code === UNSAFE_JSON_PROTO_KEY_CODE);
}

/**
 * Parses raw JSON text and throws `ERR_UNSAFE_JSON_PROTO_KEY` if any dangerous prototype key is present.
 *
 * @param {string} rawText
 * @returns {unknown}
 */
function parseSafeJson(rawText) {
  const parsed = JSON.parse(rawText);
  if (hasDangerousProtoKey(parsed)) {
    const err = new Error(UNSAFE_JSON_PROTO_KEY_CODE);
    err.code = UNSAFE_JSON_PROTO_KEY_CODE;
    throw err;
  }
  return parsed;
}

/**
 * Serializes a value into script/HTML-safe inline JSON in a single regex pass.
 *
 * @param {unknown} value
 * @returns {string}
 */
function serializeSafeInlineJson(value) {
  const raw = JSON.stringify(value === undefined ? null : value);
  return String(raw === undefined ? 'null' : raw).replace(
    INLINE_JSON_ESCAPE_RE,
    (ch) => INLINE_JSON_ESCAPE_MAP[ch]
  );
}

module.exports = {
  DANGEROUS_KEYS: DANGEROUS_KEY_LIST,
  UNSAFE_JSON_PROTO_KEY_CODE,
  hasDangerousProtoKey,
  isUnsafeProtoKeyError,
  parseSafeJson,
  serializeSafeInlineJson,
};
