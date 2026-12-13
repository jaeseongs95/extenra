'use strict';

/**
 * Minimal, zero-dependency JSON Schema Draft-07 subset validator for AddonManifest.v3.
 *
 * Pure JavaScript with ZERO Node.js built-ins, ZERO external packages, and ZERO vendor literals.
 * Supports all validation keywords used by `schemas/addon-manifest.v3.schema.json`:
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

function deepEqualArrays(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (!deepEqual(a[i], b[i])) return false;
  }
  return true;
}

function deepEqualObjects(a, b) {
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (const k of keysA) {
    if (!Object.hasOwn(b, k) || !deepEqual(a[k], b[k])) return false;
  }
  return true;
}

/**
 * Performs structural deep equality comparison across primitives, arrays, and plain objects.
 *
 * @param {unknown} a
 * @param {unknown} b
 * @returns {boolean}
 */
function deepEqual(a, b) {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) return deepEqualArrays(a, b);
  if (typeof a === 'object') return deepEqualObjects(a, b);
  return false;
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

function canonicalItemKey(val) {
  if (val === null) return 'n:null';
  const t = typeof val;
  if (t === 'string') return `s:${val}`;
  if (t === 'number') return `d:${Object.is(val, -0) ? '0' : String(val)}`;
  if (t === 'boolean') return val ? 'b:1' : 'b:0';
  if (t === 'undefined') return 'u:';
  if (Array.isArray(val)) {
    let acc = `a:${val.length}:`;
    for (let i = 0; i < val.length; i += 1) {
      if (i > 0) acc += ',';
      acc += canonicalItemKey(val[i]);
    }
    return `${acc}]`;
  }
  const keys = Object.keys(val).sort((a, b) => (a < b ? -1 : Number(a > b)));
  let acc = `o:${keys.length}:`;
  for (let i = 0; i < keys.length; i += 1) {
    const k = keys[i];
    if (i > 0) acc += ',';
    acc += `${JSON.stringify(k)}=${canonicalItemKey(val[k])}`;
  }
  return `${acc}}`;
}

function hasDuplicateItems(arr) {
  // Fast-path sparse arrays with >= 2 holes: multiple missing slots represent duplicate undefined values.
  if (arr.length >= 2 && Object.keys(arr).length < arr.length - 1) {
    return true;
  }
  const seenPrimitives = new Set();
  const seenComplexBuckets = new Map();
  for (let i = 0; i < arr.length; i += 1) {
    const item = arr[i];
    if (item === null || (typeof item !== 'object' && typeof item !== 'function')) {
      let primKey = 'n:null';
      if (item !== null) {
        const strVal = Object.is(item, -0) ? '0' : String(item);
        primKey = `${typeof item}:${strVal}`;
      }
      if (seenPrimitives.has(primKey)) return true;
      seenPrimitives.add(primKey);
    } else {
      const bucketKey = canonicalItemKey(item);
      const bucket = seenComplexBuckets.get(bucketKey);
      if (bucket) {
        for (let j = 0; j < bucket.length; j += 1) {
          if (deepEqual(bucket[j], item)) return true;
        }
        bucket.push(item);
      } else {
        seenComplexBuckets.set(bucketKey, [item]);
      }
    }
  }
  return false;
}

function validateArrayKeywords(node, data, instancePath, errors) {
  if (node.minItems !== null && data.length < node.minItems) {
    pushError(errors, instancePath, 'minItems', `must NOT have fewer than ${node.minItems} items`);
  }
  const exceedsMaxItems = node.maxItems !== null && data.length > node.maxItems;
  if (exceedsMaxItems) {
    pushError(errors, instancePath, 'maxItems', `must NOT have more than ${node.maxItems} items`);
  }
  if (node.uniqueItems && (!exceedsMaxItems || data.length <= 256) && hasDuplicateItems(data)) {
    pushError(errors, instancePath, 'uniqueItems', 'must NOT have duplicate items');
  }
  if (node.items && !exceedsMaxItems) {
    for (let i = 0; i < data.length; i += 1) {
      validateNode(node.items, data[i], appendPointer(instancePath, i), errors);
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

function validateKnownProps(props, data, instancePath, errors) {
  for (const key of Object.keys(props)) {
    if (Object.hasOwn(data, key) && data[key] !== undefined) {
      validateNode(props[key], data[key], appendPointer(instancePath, key), errors);
    }
  }
}

function validateAdditionalProps(additionalSchema, props, data, instancePath, errors) {
  for (const key of Object.keys(data)) {
    if (props && Object.hasOwn(props, key)) continue;
    if (additionalSchema === false) {
      pushError(errors, instancePath, 'additionalProperties', `must NOT have additional properties (${key})`);
    } else {
      validateNode(additionalSchema, data[key], appendPointer(instancePath, key), errors);
    }
  }
}

function validateObjectKeywords(node, data, instancePath, errors) {
  if (node.required) {
    validateRequiredProps(node.required, data, instancePath, errors);
  }
  if (node.properties) {
    validateKnownProps(node.properties, data, instancePath, errors);
  }
  if (node.additionalProperties !== undefined) {
    validateAdditionalProps(node.additionalProperties, node.properties, data, instancePath, errors);
  }
}

function validateOneOf(branches, data, instancePath, errors) {
  let matches = 0;
  for (const branch of branches) {
    const branchErrors = [];
    validateNode(branch, data, instancePath, branchErrors);
    if (branchErrors.length === 0) {
      matches += 1;
    }
  }
  if (matches !== 1) {
    pushError(errors, instancePath, 'oneOf', 'must match exactly one schema in oneOf');
  }
}

function validateByRuntimeType(node, data, instancePath, errors) {
  if (typeof data === 'string') {
    validateStringKeywords(node, data, instancePath, errors);
  } else if (typeof data === 'number' && Number.isFinite(data)) {
    validateNumberKeywords(node, data, instancePath, errors);
  } else if (Array.isArray(data)) {
    validateArrayKeywords(node, data, instancePath, errors);
  } else if (isPlainObject(data)) {
    validateObjectKeywords(node, data, instancePath, errors);
  }
}

function validateNode(node, data, instancePath, errors) {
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
  validateByRuntimeType(node, data, instancePath, errors);
  if (node.oneOf) {
    validateOneOf(node.oneOf, data, instancePath, errors);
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
