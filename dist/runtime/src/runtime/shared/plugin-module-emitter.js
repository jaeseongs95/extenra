'use strict';

/**
 * Zero-dependency modular CJS bundle serializer and native `vm.compileFunction` syntax validator.
 *
 * Emits a deterministic `function(__defineJs, __defineJson) { ... }` registration source for both
 * Desktop Isolated World 998 (`desktop`) and Remote Web (`remote`) execution surfaces.
 */

const vm = require('node:vm');
const { parseSafeJson, serializeSafeInlineJson } = require('./safe-json');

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
 * Validates that a preprocessed module body parses strictly as a single V8 `FunctionBody`
 * for the given wrapper parameter list, without executing any code.
 *
 * @param {string} cleanedSource
 * @param {readonly string[]} wrapperParams
 * @param {string} [filename]
 * @returns {void}
 */
function validateModuleFunctionBodySyntax(cleanedSource, wrapperParams, filename = 'module.js') {
  if (typeof cleanedSource !== 'string' || !Array.isArray(wrapperParams)) {
    throw createEmitterError('ERR_BUNDLE_SYNTAX_INVALID', `${filename}:invalid-args`);
  }
  try {
    vm.compileFunction(`'use strict';\n${cleanedSource}\n`, wrapperParams, {
      filename: String(filename || 'module.js'),
    });
  } catch (err) {
    const msg = err && err.message ? err.message : String(err);
    throw createEmitterError('ERR_BUNDLE_SYNTAX_INVALID', `${filename}:${msg}`, err);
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
  const sourceFiles = snapshot && typeof snapshot === 'object' && snapshot.files ? snapshot.files : snapshot;
  const entries = [];
  if (sourceFiles instanceof Map) {
    for (const [k, v] of sourceFiles.entries()) {
      const raw = v && typeof v === 'object' && !Buffer.isBuffer(v) && Object.hasOwn(v, 'buf') ? v.buf : v;
      entries.push([String(k), raw]);
    }
  } else if (sourceFiles && typeof sourceFiles === 'object' && !Array.isArray(sourceFiles)) {
    const keys = Object.keys(sourceFiles);
    for (let i = 0; i < keys.length; i += 1) {
      const k = keys[i];
      const v = sourceFiles[k];
      const raw = v && typeof v === 'object' && !Buffer.isBuffer(v) && Object.hasOwn(v, 'buf') ? v.buf : v;
      entries.push([k, raw]);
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
 * @param {{ surface?: 'desktop' | 'remote', maxTotalBytes?: number }} [options]
 * @returns {string}
 */
function emitRegisterModulesFunctionSource(
  snapshot,
  { surface = EMITTER_SURFACES.DESKTOP, maxTotalBytes = MAX_BUNDLE_TOTAL_BYTES } = {}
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

  const lines = ['function(__defineJs, __defineJson) {', "'use strict';"];
  const seenKeys = new Set();

  for (let i = 0; i < entries.length; i += 1) {
    const [posixKey, rawSource] = entries[i];
    if (!SAFE_MODULE_KEY_RE.test(posixKey)) {
      throw createEmitterError('ERR_BUNDLE_SYNTAX_INVALID', `unsafe-key:${posixKey}`);
    }
    if (seenKeys.has(posixKey)) {
      throw createEmitterError('ERR_BUNDLE_DUPLICATE_MODULE', posixKey);
    }
    seenKeys.add(posixKey);

    const lowerKey = posixKey.toLowerCase();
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
    validateModuleFunctionBodySyntax(cleaned, wrapperParams, posixKey);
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
