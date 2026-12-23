'use strict';
// Auto-generated @extenra/sdk standalone plugin-module-emitter bundle (Acorn parser via sibling ./acorn.cjs, zero Node builtins).
(function() {
  const __hostReq = require;
  const __mods = {
  "./safe-json.js": function(module, exports, require) {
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

  },
  "../../../packages/sdk/dist/acorn.cjs": function(module) {
    module.exports = __hostReq('./acorn.cjs');
  },
  "./plugin-module-emitter.js": function(module, exports, require) {
'use strict';

/**
 * Zero-dependency modular CJS bundle serializer and Acorn AST strict-mode syntax validator.
 *
 * Emits a deterministic `function(__defineJs, __defineJson) { ... }` registration source for both
 * Desktop Isolated World 998 (`desktop`) and Remote Web (`remote`) execution surfaces.
 */

const { parseSafeJson, serializeSafeInlineJson } = require('./safe-json');

const _FunctionCall = Function.prototype.call;
const _ObjectHasOwn = _FunctionCall.bind(Object.prototype.hasOwnProperty);
const _ObjectKeys = Object.keys;
const _ArrayIsArray = Array.isArray;
const _Map = Map;
const _MapForEach = _FunctionCall.bind(Map.prototype.forEach);
const _Set = Set;
const _SetAdd = _FunctionCall.bind(Set.prototype.add);
const _SetHas = _FunctionCall.bind(Set.prototype.has);
const _String = String;

const IDENT_PARAM_RE = /^[$_\p{ID_Start}][$\u200C\u200D\p{ID_Continue}]*$/u;
let cachedAcornParser = null;

function resolveDefaultParseFn() {
  if (cachedAcornParser) return cachedAcornParser;
  const acorn = require('../../../packages/sdk/dist/acorn.cjs');
  if (!acorn || typeof acorn.parse !== 'function') {
    throw createEmitterError('ERR_BUNDLE_SYNTAX_INVALID', 'acorn-parser-unavailable');
  }
  cachedAcornParser = acorn.parse.bind(acorn);
  return cachedAcornParser;
}

const GM_SHADOW_PARAMS = Object.freeze([
  'GM',
  'GM_xmlhttpRequest',
  'GM_getValue',
  'GM_setValue',
  'GM_deleteValue',
  'GM_listValues',
  'GM_addStyle',
  'GM_info',
  'GM_openInTab',
  'GM_registerMenuCommand',
  'GM_notification',
  'GM_download',
  'GM_cookie',
  'unsafeWindow',
]);

const DESKTOP_WRAPPER_PARAMS = Object.freeze(['module', 'exports', 'require']);
const REMOTE_WRAPPER_PARAMS = Object.freeze([
  'module',
  'exports',
  'require',
  ...GM_SHADOW_PARAMS,
  '__addonHostRemoteRuntime',
]);

const EMITTER_SURFACES = Object.freeze({
  DESKTOP: 'desktop',
  REMOTE: 'remote',
});

const MAX_JSON_MODULE_DEPTH = 64;
const MAX_BUNDLE_FILES = 256;
const MAX_BUNDLE_TOTAL_BYTES = 8 * 1024 * 1024;
const SHEBANG_PREFIX_RE = /^#![^\r\n\u2028\u2029]*(?:\r\n|[\r\n\u2028\u2029])?/;
const FORBIDDEN_RAW_SOURCE_RE = /[\u2028\u2029]|<\/script|<!--|-->/i;
const SAFE_MODULE_KEY_RE = /^(?!\/)(?![A-Za-z]:)(?!.*(?:^|\/)\.\.?(?:\/|$))[^\0\r\n\\]{1,512}$/;

/**
 * Creates an Error whose message begins with a canonical error code.
 *
 * @param {string} code
 * @param {string} [detail]
 * @param {unknown} [cause]
 * @returns {Error}
 */
function createEmitterError(code, detail, cause) {
  const message = detail ? `${code}:${detail}` : code;
  const err = cause !== undefined ? new Error(message, { cause }) : new Error(message);
  err.code = code;
  return err;
}

/**
 * Decodes a module Buffer/string as UTF-8, strips a single leading BOM and single shebang line,
 * and rejects unsafe raw line separators or HTML script/comment breakout sequences without
 * mutating the source body (zero parser differential).
 *
 * @param {Buffer | string} bufOrStr
 * @param {string} [filename]
 * @returns {string}
 */
function preprocessModuleSource(bufOrStr, filename = 'module.js') {
  let raw;
  if (Buffer.isBuffer(bufOrStr)) {
    raw = bufOrStr.toString('utf8');
  } else if (typeof bufOrStr === 'string') {
    raw = bufOrStr;
  } else {
    throw createEmitterError('ERR_BUNDLE_SYNTAX_INVALID', `${filename}:non-string-source`);
  }
  if (raw.charCodeAt(0) === 0xfeff) {
    raw = raw.slice(1);
  }
  if (FORBIDDEN_RAW_SOURCE_RE.test(raw)) {
    throw createEmitterError('ERR_BUNDLE_SYNTAX_INVALID', `${filename}:forbidden-raw-sequence`);
  }
  if (raw.startsWith('#!')) {
    raw = raw.replace(SHEBANG_PREFIX_RE, '');
  }
  return raw;
}

/**
 * Validates that a preprocessed module body parses strictly as a single strict-mode `FunctionBody`
 * for the given wrapper parameter list using Acorn AST parsing, without executing or compiling code.
 *
 * @param {string} cleanedSource
 * @param {readonly string[]} wrapperParams
 * @param {string} [filename]
 * @param {((source: string, options: Record<string, unknown>) => unknown) | null} [parseFn=null]
 * @returns {void}
 */
function validateModuleFunctionBodySyntax(cleanedSource, wrapperParams, filename = 'module.js', parseFn = null) {
  if (typeof cleanedSource !== 'string' || !Array.isArray(wrapperParams)) {
    throw createEmitterError('ERR_BUNDLE_SYNTAX_INVALID', `${filename}:invalid-args`);
  }
  const activeParse = typeof parseFn === 'function' ? parseFn : resolveDefaultParseFn();
  for (let i = 0; i < wrapperParams.length; i += 1) {
    const param = wrapperParams[i];
    if (typeof param !== 'string' || !IDENT_PARAM_RE.test(param)) {
      throw createEmitterError('ERR_BUNDLE_SYNTAX_INVALID', `${filename}:invalid-wrapper-param`);
    }
  }
  const wrappedSource = `(function(${wrapperParams.join(', ')}) {'use strict';\n${cleanedSource}\n});`;
  let ast;
  try {
    ast = activeParse(wrappedSource, {
      ecmaVersion: 'latest',
      sourceType: 'script',
      allowReturnOutsideFunction: false,
      allowAwaitOutsideFunction: false,
      allowSuperOutsideMethod: false,
      allowHashBang: false,
    });
  } catch (err) {
    const msg = err && err.message ? err.message : String(err);
    throw createEmitterError('ERR_BUNDLE_SYNTAX_INVALID', `${filename}:${msg}`, err);
  }
  if (
    !ast ||
    ast.type !== 'Program' ||
    !Array.isArray(ast.body) ||
    ast.body.length !== 1 ||
    ast.body[0].type !== 'ExpressionStatement' ||
    !ast.body[0].expression ||
    ast.body[0].expression.type !== 'FunctionExpression'
  ) {
    throw createEmitterError('ERR_BUNDLE_SYNTAX_INVALID', `${filename}:unexpected-wrapper-ast`);
  }
  const fnParams = ast.body[0].expression.params;
  if (!Array.isArray(fnParams) || fnParams.length !== wrapperParams.length) {
    throw createEmitterError('ERR_BUNDLE_SYNTAX_INVALID', `${filename}:wrapper-param-mismatch`);
  }
  for (let i = 0; i < wrapperParams.length; i += 1) {
    if (!fnParams[i] || fnParams[i].type !== 'Identifier' || fnParams[i].name !== wrapperParams[i]) {
      throw createEmitterError('ERR_BUNDLE_SYNTAX_INVALID', `${filename}:wrapper-param-mismatch`);
    }
  }
}

/**
 * Iteratively verifies that a parsed JSON value does not exceed `maxDepth` nested containers.
 *
 * @param {unknown} value
 * @param {number} [maxDepth]
 * @returns {void}
 */
function assertJsonDepthBounded(value, maxDepth = MAX_JSON_MODULE_DEPTH) {
  if (value === null || typeof value !== 'object') {
    return;
  }
  const stack = [{ val: value, depth: 0 }];
  while (stack.length > 0) {
    const frame = stack.pop();
    if (frame.depth >= maxDepth) {
      throw createEmitterError('ERR_JSON_MAX_DEPTH_EXCEEDED', `maxDepth=${maxDepth}`);
    }
    const cur = frame.val;
    const nextDepth = frame.depth + 1;
    if (Array.isArray(cur)) {
      for (let i = 0; i < cur.length; i += 1) {
        const item = cur[i];
        if (item !== null && typeof item === 'object') {
          stack.push({ val: item, depth: nextDepth });
        }
      }
      continue;
    }
    const keys = Object.keys(cur);
    for (let i = 0; i < keys.length; i += 1) {
      const child = cur[keys[i]];
      if (child !== null && typeof child === 'object') {
        stack.push({ val: child, depth: nextDepth });
      }
    }
  }
}

/**
 * Resolves wrapper parameters for the target execution surface.
 *
 * @param {string} surface
 * @returns {readonly string[]}
 */
function getWrapperParamsForSurface(surface) {
  if (surface === EMITTER_SURFACES.REMOTE) {
    return REMOTE_WRAPPER_PARAMS;
  }
  if (surface === EMITTER_SURFACES.DESKTOP) {
    return DESKTOP_WRAPPER_PARAMS;
  }
  throw createEmitterError('ERR_BUNDLE_SYNTAX_INVALID', `unsupported-surface:${String(surface)}`);
}

/**
 * Normalizes a snapshot's `files` collection into sorted `[posixKey, rawBufOrStr]` pairs.
 *
 * @param {unknown} snapshot
 * @returns {Array<[string, Buffer | string]>}
 */
function extractSortedFileEntries(snapshot) {
  const hasOwnFiles =
    snapshot && typeof snapshot === 'object' && _ObjectHasOwn(snapshot, 'files') && snapshot.files;
  const sourceFiles = hasOwnFiles ? snapshot.files : snapshot;
  const entries = [];
  if (sourceFiles instanceof _Map) {
    _MapForEach(sourceFiles, (v, k) => {
      const raw = v && typeof v === 'object' && !Buffer.isBuffer(v) && _ObjectHasOwn(v, 'buf') ? v.buf : v;
      entries[entries.length] = [_String(k), raw];
    });
  } else if (sourceFiles && typeof sourceFiles === 'object' && !_ArrayIsArray(sourceFiles)) {
    const keys = _ObjectKeys(sourceFiles);
    for (let i = 0; i < keys.length; i += 1) {
      const k = keys[i];
      const v = sourceFiles[k];
      const raw = v && typeof v === 'object' && !Buffer.isBuffer(v) && _ObjectHasOwn(v, 'buf') ? v.buf : v;
      entries[entries.length] = [k, raw];
    }
  } else {
    throw createEmitterError('ERR_BUNDLE_SYNTAX_INVALID', 'missing-files-map');
  }
  entries.sort((a, b) => (a[0] < b[0] ? -1 : Number(a[0] > b[0])));
  return entries;
}

/**
 * Emits a deterministic `function(__defineJs, __defineJson) { ... }` registration source
 * from an in-memory renderer bundle snapshot.
 *
 * @param {{ files: Map<string, { buf: Buffer } | Buffer | string> } | Map<string, Buffer | string> | Record<string, Buffer | string>} snapshot
 * @param {{ surface?: 'desktop' | 'remote', maxTotalBytes?: number, parseFn?: ((source: string, options: Record<string, unknown>) => unknown) | null }} [options]
 * @returns {string}
 */
function emitRegisterModulesFunctionSource(
  snapshot,
  { surface = EMITTER_SURFACES.DESKTOP, maxTotalBytes = MAX_BUNDLE_TOTAL_BYTES, parseFn = null } = {}
) {
  const wrapperParams = getWrapperParamsForSurface(surface);
  const paramList = wrapperParams.join(', ');
  const entries = extractSortedFileEntries(snapshot);
  if (entries.length === 0) {
    throw createEmitterError('ERR_BUNDLE_SYNTAX_INVALID', 'empty-bundle');
  }
  if (entries.length > MAX_BUNDLE_FILES) {
    throw createEmitterError('ERR_BUNDLE_FILE_LIMIT_EXCEEDED', `count=${entries.length}`);
  }
  let estimatedRawBytes = 0;
  for (let i = 0; i < entries.length; i += 1) {
    const rawSource = entries[i][1];
    const entryBytes = Buffer.isBuffer(rawSource)
      ? rawSource.length
      : Buffer.byteLength(_String(rawSource ?? ''), 'utf8');
    estimatedRawBytes += entryBytes;
    if (estimatedRawBytes > maxTotalBytes) {
      throw createEmitterError('ERR_BUNDLE_SIZE_LIMIT_EXCEEDED', `maxBytes=${maxTotalBytes}`);
    }
  }

  const lines = ['function(__defineJs, __defineJson) {', "'use strict';"];
  const seenKeys = new _Set();

  for (let i = 0; i < entries.length; i += 1) {
    const [posixKey, rawSource] = entries[i];
    if (!SAFE_MODULE_KEY_RE.test(posixKey)) {
      throw createEmitterError('ERR_BUNDLE_SYNTAX_INVALID', `unsafe-key:${posixKey}`);
    }
    const lowerKey = posixKey.toLowerCase();
    if (_SetHas(seenKeys, lowerKey)) {
      throw createEmitterError('ERR_BUNDLE_DUPLICATE_MODULE', posixKey);
    }
    _SetAdd(seenKeys, lowerKey);

    const keyLiteral = serializeSafeInlineJson(posixKey);
    if (lowerKey.endsWith('.json')) {
      const text = Buffer.isBuffer(rawSource) ? rawSource.toString('utf8') : String(rawSource);
      const parsed = parseSafeJson(text);
      assertJsonDepthBounded(parsed, MAX_JSON_MODULE_DEPTH);
      const jsonStringLiteral = serializeSafeInlineJson(JSON.stringify(parsed));
      lines.push(`__defineJson(${keyLiteral}, ${jsonStringLiteral});`);
      continue;
    }
    if (!lowerKey.endsWith('.js') && !lowerKey.endsWith('.cjs')) {
      throw createEmitterError('ERR_BUNDLE_SYNTAX_INVALID', `unsupported-ext:${posixKey}`);
    }
    const cleaned = preprocessModuleSource(rawSource, posixKey);
    validateModuleFunctionBodySyntax(cleaned, wrapperParams, posixKey, parseFn);
    lines.push(`__defineJs(${keyLiteral}, function(${paramList}) {`);
    lines.push("'use strict';");
    lines.push(cleaned);
    lines.push('});');
  }

  lines.push('}');
  const output = lines.join('\n');
  if (Buffer.byteLength(output, 'utf8') > maxTotalBytes) {
    throw createEmitterError('ERR_BUNDLE_SIZE_LIMIT_EXCEEDED', `maxBytes=${maxTotalBytes}`);
  }
  return output;
}

module.exports = {
  GM_SHADOW_PARAMS,
  DESKTOP_WRAPPER_PARAMS,
  REMOTE_WRAPPER_PARAMS,
  EMITTER_SURFACES,
  MAX_JSON_MODULE_DEPTH,
  MAX_BUNDLE_FILES,
  MAX_BUNDLE_TOTAL_BYTES,
  preprocessModuleSource,
  validateModuleFunctionBodySyntax,
  assertJsonDepthBounded,
  getWrapperParamsForSurface,
  emitRegisterModulesFunctionSource,
};

  }
  };
  const __cache = Object.create(null);
  function __req(id) {
    const key = id.endsWith('.js') || id.endsWith('.json') || id.endsWith('.cjs') ? id : id + '.js';
    if (__cache[key]) return __cache[key].exports;
    const fn = __mods[key];
    if (!fn) throw new Error('ERR_SDK_DIST_MISSING_MOD:' + key);
    const mod = { exports: {} };
    __cache[key] = mod;
    fn(mod, mod.exports, __req);
    return mod.exports;
  }
  module.exports = __req("./plugin-module-emitter.js");
})();
