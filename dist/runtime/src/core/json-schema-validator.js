'use strict';

/**
 * Minimal, zero-dependency JSON Schema Draft-07 subset validator for AddonManifest.v4.
 *
 * Pure JavaScript with ZERO Node.js built-ins, ZERO external packages, and ZERO vendor literals.
 * Supports all validation keywords used by `schemas/addon-manifest.v4.schema.json`:
 *   type, const, enum, pattern, minLength, maxLength, minimum, maximum,
 *   items, minItems, maxItems, uniqueItems, required, properties, additionalProperties, oneOf.
 */

/**
 * Checks whether plain object.
 *
 * @param {unknown} value
 * @returns {boolean}
 */
function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function escapeJsonPointer(segment) {
  return String(segment).replaceAll('~', '~0').replaceAll('/', '~1');
}

function appendPointer(basePath, segment) {
  return `${basePath}/${escapeJsonPointer(segment)}`;
}

const MAX_SCHEMA_VALUE_DEPTH = 64;
const MAX_UNIQUE_ITEM_VISITS = 10000;

function hasPairSeen(seenPairs, a, b) {
  const inner = seenPairs.get(a);
  return Boolean(inner && inner.has(b));
}

function recordPairSeen(seenPairs, a, b) {
  let inner = seenPairs.get(a);
  if (!inner) {
    inner = new Set();
    seenPairs.set(a, inner);
  }
  inner.add(b);
}

function deepEqualArrays(a, b, seenPairs, depth) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (!deepEqual(a[i], b[i], seenPairs, depth + 1)) return false;
  }
  return true;
}

function deepEqualObjects(a, b, seenPairs, depth) {
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (const k of keysA) {
    if (!Object.hasOwn(b, k) || !deepEqual(a[k], b[k], seenPairs, depth + 1)) return false;
  }
  return true;
}

/**
 * Performs cycle- and depth-bounded structural deep equality comparison across primitives, arrays, and plain objects.
 *
 * @param {unknown} a
 * @param {unknown} b
 * @param {Map<object, Set<object>>} [seenPairs]
 * @param {number} [depth=0]
 * @returns {boolean}
 */
function deepEqual(a, b, seenPairs, depth = 0) {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (typeof a !== 'object') return false;
  if (depth >= MAX_SCHEMA_VALUE_DEPTH) return false;
  const activePairs = seenPairs || new Map();
  if (hasPairSeen(activePairs, a, b)) return true;
  recordPairSeen(activePairs, a, b);
  return Array.isArray(a)
    ? deepEqualArrays(a, b, activePairs, depth)
    : deepEqualObjects(a, b, activePairs, depth);
}

function matchesSingleType(value, expectedType) {
  switch (expectedType) {
    case 'object':
      return isPlainObject(value);
    case 'array':
      return Array.isArray(value);
    case 'string':
      return typeof value === 'string';
    case 'boolean':
      return typeof value === 'boolean';
    case 'integer':
      return typeof value === 'number' && Number.isInteger(value);
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'null':
      return value === null;
    default:
      return false;
  }
}

function matchesSchemaType(value, typeSpec) {
  if (Array.isArray(typeSpec)) {
    return typeSpec.some((t) => matchesSingleType(value, t));
  }
  return matchesSingleType(value, typeSpec);
}

function pushError(errors, instancePath, keyword, message) {
  errors.push({ instancePath, keyword, message });
}

function optionalNumber(val) {
  return typeof val === 'number' ? val : null;
}

function optionalString(val) {
  return typeof val === 'string' ? val : null;
}

function prepareProperties(rawProps) {
  if (!isPlainObject(rawProps)) return null;
  const compiled = Object.create(null);
  for (const key of Object.keys(rawProps)) {
    compiled[key] = prepareNode(rawProps[key]);
  }
  return compiled;
}

function prepareAdditionalProperties(rawAdditional) {
  if (rawAdditional === false) return false;
  if (isPlainObject(rawAdditional)) return prepareNode(rawAdditional);
  return undefined;
}

function prepareNode(rawSchema) {
  if (!isPlainObject(rawSchema)) {
    throw new TypeError('ERR_INVALID_JSON_SCHEMA');
  }
  const patternSource = optionalString(rawSchema.pattern);
  return {
    type: rawSchema.type,
    hasConst: Object.hasOwn(rawSchema, 'const'),
    constVal: rawSchema.const,
    enumVals: Array.isArray(rawSchema.enum) ? rawSchema.enum : null,
    pattern: patternSource === null ? null : new RegExp(patternSource, 'u'),
    patternSource,
    minLength: optionalNumber(rawSchema.minLength),
    maxLength: optionalNumber(rawSchema.maxLength),
    minimum: optionalNumber(rawSchema.minimum),
    maximum: optionalNumber(rawSchema.maximum),
    minItems: optionalNumber(rawSchema.minItems),
    maxItems: optionalNumber(rawSchema.maxItems),
    uniqueItems: rawSchema.uniqueItems === true,
    items: isPlainObject(rawSchema.items) ? prepareNode(rawSchema.items) : null,
    required: Array.isArray(rawSchema.required) ? rawSchema.required : null,
    properties: prepareProperties(rawSchema.properties),
    additionalProperties: prepareAdditionalProperties(rawSchema.additionalProperties),
    oneOf: Array.isArray(rawSchema.oneOf) ? rawSchema.oneOf.map(prepareNode) : null,
  };
}

function countUnicodeCodePoints(str) {
  let count = 0;
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
      const next = str.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        i += 1;
      }
    }
    count += 1;
  }
  return count;
}

function validateStringKeywords(node, data, instancePath, errors) {
  if (node.minLength !== null || node.maxLength !== null) {
    const codePointLen = countUnicodeCodePoints(data);
    if (node.minLength !== null && codePointLen < node.minLength) {
      pushError(errors, instancePath, 'minLength', `must NOT have fewer than ${node.minLength} characters`);
    }
    if (node.maxLength !== null && codePointLen > node.maxLength) {
      pushError(errors, instancePath, 'maxLength', `must NOT have more than ${node.maxLength} characters`);
    }
  }
  if (node.pattern && !node.pattern.test(data)) {
    pushError(errors, instancePath, 'pattern', `must match pattern "${node.patternSource}"`);
  }
}

function validateNumberKeywords(node, data, instancePath, errors) {
  if (node.minimum !== null && data < node.minimum) {
    pushError(errors, instancePath, 'minimum', `must be >= ${node.minimum}`);
  }
  if (node.maximum !== null && data > node.maximum) {
    pushError(errors, instancePath, 'maximum', `must be <= ${node.maximum}`);
  }
}

function internCanonicalKey(rawKey, budget) {
  const existing = budget.internTable.get(rawKey);
  if (existing !== undefined) return existing;
  const id = `c:${budget.nextId}`;
  budget.nextId += 1;
  budget.internTable.set(rawKey, id);
  return id;
}

function canonicalPrimitiveKey(val, budget) {
  if (val === null) return 'n:null';
  const t = typeof val;
  if (t === 'string') return internCanonicalKey(`s:${val}`, budget);
  if (t === 'number') return `d:${Object.is(val, -0) ? '0' : String(val)}`;
  if (t === 'boolean') return val ? 'b:1' : 'b:0';
  if (t === 'undefined') return 'u:';
  return t === 'object' ? null : `x:${t}`;
}

function canonicalContainerKey(val, seen, depth, budget, memo) {
  if (Array.isArray(val)) {
    const parts = [];
    for (let i = 0; i < val.length; i += 1) {
      parts.push(canonicalItemKey(val[i], seen, depth + 1, budget, memo));
      if (budget.overflow) return '~budget';
      if (budget.sawCycle) return '~cycle';
      if (budget.sawDepth) return '~depth';
    }
    return `a:${val.length}:${parts.join(',')}]`;
  }
  const keys = Object.keys(val).sort((a, b) => (a < b ? -1 : Number(a > b)));
  const parts = [];
  for (let i = 0; i < keys.length; i += 1) {
    const k = keys[i];
    const childKey = canonicalItemKey(val[k], seen, depth + 1, budget, memo);
    if (budget.overflow) return '~budget';
    if (budget.sawCycle) return '~cycle';
    if (budget.sawDepth) return '~depth';
    parts.push(`${JSON.stringify(k)}=${childKey}`);
  }
  return `o:${keys.length}:${parts.join(',')}}`;
}

function canonicalItemKey(val, seen, depth, budget, memo) {
  const prim = canonicalPrimitiveKey(val, budget);
  if (prim !== null) return prim;
  budget.visits += 1;
  if (budget.visits > MAX_UNIQUE_ITEM_VISITS) {
    budget.overflow = true;
    return '~budget';
  }
  if (depth >= MAX_SCHEMA_VALUE_DEPTH) {
    budget.sawDepth = true;
    return '~depth';
  }
  if (seen.has(val)) {
    budget.sawCycle = true;
    return '~cycle';
  }
  if (memo.has(val)) return memo.get(val);
  seen.add(val);
  const prevSawCycle = budget.sawCycle;
  const prevSawDepth = budget.sawDepth;
  budget.sawCycle = false;
  budget.sawDepth = false;
  try {
    const rawKey = canonicalContainerKey(val, seen, depth, budget, memo);
    const unstable = budget.sawCycle || budget.sawDepth || budget.overflow;
    const key = unstable ? rawKey : internCanonicalKey(rawKey, budget);
    if (!unstable) {
      memo.set(val, key);
    }
    budget.sawCycle = prevSawCycle || budget.sawCycle;
    budget.sawDepth = prevSawDepth || budget.sawDepth;
    return key;
  } finally {
    seen.delete(val);
  }
}

function registerComplexDuplicateCheck(item, seenComplexBuckets, budget, memo) {
  const bucketKey = canonicalItemKey(item, new Set(), 0, budget, memo);
  if (budget.overflow || budget.sawDepth) return 'overflow';
  const bucket = seenComplexBuckets.get(bucketKey);
  if (!bucket) {
    seenComplexBuckets.set(bucketKey, [item]);
    return false;
  }
  for (let j = 0; j < bucket.length; j += 1) {
    if (deepEqual(bucket[j], item)) return true;
  }
  bucket.push(item);
  return false;
}

function hasDuplicateItems(arr) {
  // Fast-path sparse arrays with >= 2 holes: multiple missing slots represent duplicate undefined values.
  if (arr.length >= 2 && Object.keys(arr).length < arr.length - 1) return true;
  const seenPrimitives = new Set();
  const seenComplexBuckets = new Map();
  const budget = {
    visits: 0,
    overflow: false,
    sawCycle: false,
    sawDepth: false,
    internTable: new Map(),
    nextId: 0,
  };
  const memo = new Map();
  for (let i = 0; i < arr.length; i += 1) {
    const item = arr[i];
    if (item === null || (typeof item !== 'object' && typeof item !== 'function')) {
      const primKey = item === null ? 'n:null' : `${typeof item}:${Object.is(item, -0) ? '0' : String(item)}`;
      if (seenPrimitives.has(primKey)) return true;
      seenPrimitives.add(primKey);
    } else {
      const complexRes = registerComplexDuplicateCheck(item, seenComplexBuckets, budget, memo);
      if (complexRes) return complexRes;
      if (budget.overflow) return 'overflow';
    }
  }
  return false;
}

function validateArrayKeywords(node, data, instancePath, errors, seenObjects, depth) {
  if (node.minItems !== null && data.length < node.minItems) {
    pushError(errors, instancePath, 'minItems', `must NOT have fewer than ${node.minItems} items`);
  }
  const exceedsMaxItems = node.maxItems !== null && data.length > node.maxItems;
  if (exceedsMaxItems) {
    pushError(errors, instancePath, 'maxItems', `must NOT have more than ${node.maxItems} items`);
  }
  if (node.items && !exceedsMaxItems) {
    for (let i = 0; i < data.length; i += 1) {
      validateNode(node.items, data[i], appendPointer(instancePath, i), errors, seenObjects, depth + 1);
    }
  }
  if (node.uniqueItems && (!exceedsMaxItems || data.length <= 256)) {
    const dupRes = hasDuplicateItems(data);
    if (dupRes === 'overflow') {
      pushError(errors, instancePath, 'uniqueItems', 'must not contain excessively complex values');
    } else if (dupRes) {
      pushError(errors, instancePath, 'uniqueItems', 'must NOT have duplicate items');
    }
  }
}

function validateRequiredProps(required, data, instancePath, errors) {
  for (const reqKey of required) {
    if (!Object.hasOwn(data, reqKey) || data[reqKey] === undefined) {
      pushError(errors, instancePath, 'required', `must have required property '${reqKey}'`);
    }
  }
}

function validateKnownProps(props, data, instancePath, errors, seenObjects, depth) {
  for (const key of Object.keys(props)) {
    if (Object.hasOwn(data, key) && data[key] !== undefined) {
      validateNode(props[key], data[key], appendPointer(instancePath, key), errors, seenObjects, depth + 1);
    }
  }
}

function validateAdditionalProps(additionalSchema, props, data, instancePath, errors, seenObjects, depth) {
  for (const key of Object.keys(data)) {
    if (props && Object.hasOwn(props, key)) continue;
    if (additionalSchema === false) {
      pushError(errors, instancePath, 'additionalProperties', `must NOT have additional properties (${key})`);
    } else {
      validateNode(additionalSchema, data[key], appendPointer(instancePath, key), errors, seenObjects, depth + 1);
    }
  }
}

function validateObjectKeywords(node, data, instancePath, errors, seenObjects, depth) {
  if (node.required) {
    validateRequiredProps(node.required, data, instancePath, errors);
  }
  if (node.properties) {
    validateKnownProps(node.properties, data, instancePath, errors, seenObjects, depth);
  }
  if (node.additionalProperties !== undefined) {
    validateAdditionalProps(node.additionalProperties, node.properties, data, instancePath, errors, seenObjects, depth);
  }
}

function validateOneOf(branches, data, instancePath, errors, seenObjects, depth) {
  let matches = 0;
  for (const branch of branches) {
    const branchErrors = [];
    // Pass a shallow clone of seenObjects without current `data` so oneOf checks the same node cleanly.
    const branchSeen = new Set(seenObjects);
    branchSeen.delete(data);
    validateNode(branch, data, instancePath, branchErrors, branchSeen, depth);
    if (branchErrors.length === 0) {
      matches += 1;
    }
  }
  if (matches !== 1) {
    pushError(errors, instancePath, 'oneOf', 'must match exactly one schema in oneOf');
  }
}

function validateByRuntimeType(node, data, instancePath, errors, seenObjects, depth) {
  if (typeof data === 'string') {
    validateStringKeywords(node, data, instancePath, errors);
  } else if (typeof data === 'number' && Number.isFinite(data)) {
    validateNumberKeywords(node, data, instancePath, errors);
  } else if (Array.isArray(data)) {
    validateArrayKeywords(node, data, instancePath, errors, seenObjects, depth);
  } else if (isPlainObject(data)) {
    validateObjectKeywords(node, data, instancePath, errors, seenObjects, depth);
  }
}

function validateNode(node, data, instancePath, errors, seenObjects = new Set(), depth = 0) {
  if (data !== null && typeof data === 'object') {
    if (depth >= MAX_SCHEMA_VALUE_DEPTH || seenObjects.has(data)) {
      pushError(errors, instancePath, 'type', 'must not contain circular or excessively nested values');
      return;
    }
    seenObjects.add(data);
  }
  try {
    if (node.type !== undefined && !matchesSchemaType(data, node.type)) {
      const label = Array.isArray(node.type) ? node.type.join(',') : node.type;
      pushError(errors, instancePath, 'type', `must be ${label}`);
    }
    if (node.hasConst && !deepEqual(data, node.constVal)) {
      pushError(errors, instancePath, 'const', 'must be equal to constant');
    }
    if (node.enumVals && !node.enumVals.some((item) => deepEqual(data, item))) {
      pushError(errors, instancePath, 'enum', 'must be equal to one of the allowed values');
    }
    validateByRuntimeType(node, data, instancePath, errors, seenObjects, depth);
    if (node.oneOf) {
      validateOneOf(node.oneOf, data, instancePath, errors, seenObjects, depth);
    }
  } finally {
    if (data !== null && typeof data === 'object') {
      seenObjects.delete(data);
    }
  }
}

/**
 * Compiles a JSON Schema object into a reusable zero-dependency validator function.
 *
 * @param {Record<string, unknown>} rawSchema
 * @returns {((data: unknown) => boolean) & { errors: Array<{ instancePath: string, keyword: string, message: string }> | null }}
 */
function compileSchemaValidator(rawSchema) {
  const root = prepareNode(rawSchema);
  function validate(data) {
    const errors = [];
    validateNode(root, data, '', errors);
    validate.errors = errors.length === 0 ? null : errors;
    return errors.length === 0;
  }
  validate.errors = null;
  return validate;
}

module.exports = {
  compileSchemaValidator,
  deepEqual,
};
