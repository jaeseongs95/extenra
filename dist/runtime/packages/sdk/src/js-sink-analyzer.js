'use strict';

/**
 * Unified ES2023+ ESTree static sink analyzer for `@extenra/sdk`.
 * Consumes standard Acorn ESTree ASTs for scope, fixed-point, folding, and sink verification.
 */

/**
 * Freezes a null-prototype constant lookup map.
 *
 * @param {Record<string, unknown>} entries
 * @returns {Readonly<Record<string, unknown>>}
 */
function freezeNullProto(entries) {
  const out = Object.create(null);
  for (const k of Object.keys(entries)) out[k] = entries[k];
  return Object.freeze(out);
}

const OBJ_FLAG = freezeNullProto({
  GLOBAL: 'Global',
  REFLECT: 'Reflect',
  STRING: 'String',
  ARRAY: 'Array',
  OBJECT: 'Object',
  JSON: 'JSON',
  DOCUMENT_CTOR: 'DocumentCtor',
  DOCUMENT: 'Document',
  FUNCTION: 'Function',
  STRING_PROTO: 'StringProto',
  ARRAY_PROTO: 'ArrayProto',
  FUNCTION_PROTO: 'FunctionProto',
  OBJECT_PROTO: 'ObjectProto',
  MAP_PROTO: 'MapProto',
  SET_PROTO: 'SetProto',
  TYPED_ARRAY_PROTO: 'TypedArrayProto',
  SYMBOL: 'Symbol',
  NAVIGATOR: 'Navigator',
  LOCATION: 'Location',
  SERVICE_WORKER: 'ServiceWorker',
  MAP_CTOR: 'MapCtor',
  MAP_INSTANCE: 'MapInstance',
  SET_CTOR: 'SetCtor',
  SET_INSTANCE: 'SetInstance',
  TEXT_DECODER_CTOR: 'TextDecoderCtor',
  TEXT_DECODER: 'TextDecoder',
  TEXT_ENCODER_CTOR: 'TextEncoderCtor',
  TEXT_ENCODER: 'TextEncoder',
  ATOMICS: 'Atomics',
  UINT8_ARRAY_CTOR: 'Uint8ArrayCtor',
  UINT16_ARRAY_CTOR: 'Uint16ArrayCtor',
  UINT32_ARRAY_CTOR: 'Uint32ArrayCtor',
  OTHER_TYPED_ARRAY_CTOR: 'OtherTypedArrayCtor',
  BYTE_ARRAY: 'ByteArray',
  PROXY_CTOR: 'ProxyCtor',
  PROMISE_CTOR: 'PromiseCtor',
  PROMISE_PROTO: 'PromiseProto',
  PROMISE_INSTANCE: 'PromiseInstance',
  URL_CTOR: 'UrlCtor',
  URL_SEARCH_PARAMS_CTOR: 'UrlSearchParamsCtor',
  DOM_EL: 'DomEl',
  DOM_EL_LIST: 'DomElList',
  DOM_EVENT: 'DomEvent',
  DOM_CTOR: 'DomCtor',
  DOM_PARSER_CTOR: 'DomParserCtor',
  DOM_PROTO: 'DomProto',
  PRIVILEGED_WEB_API: 'PrivilegedWebApi',
  BLOB_CTOR: 'BlobCtor',
  FILE_CTOR: 'FileCtor',
  BLOB_INSTANCE: 'BlobInstance',
  EXECUTABLE_BLOB: 'ExecutableBlob',
  DANGEROUS_BLOB_URL: 'DangerousBlobUrl',
  HAS_DYNAMIC_KEY: 'HasDynamicKey',
  MAP_ORDER_MUTATED: 'MapOrderMutated',
  ITERATOR_CTOR: 'IteratorCtor',
  ERROR_CTOR: 'ErrorCtor',
  DYNAMIC_STRING: 'DynamicString',
  NON_EXACT_STRING: 'NonExactString',
  LOOP_COUNTER: 'LoopCounter',
  FOLD_OVERFLOW: 'FoldOverflow',
  CALLABLE_OVERFLOW: 'CallableOverflow',
  HAS_UNRESOLVED_VALUE: 'HasUnresolvedValue',
  HAS_NON_STR_NUM_PRIMITIVE: 'HasNonStrNumPrimitive',
  BOOL_TRUE: 'BoolTrue',
  BOOL_FALSE: 'BoolFalse',
  NULL_PRIM: 'NullPrim',
  UNDEFINED_PRIM: 'UndefinedPrim',
  SPARSE_HOLE: 'SparseHole',
  HAS_DELETED_PROP: 'HasDeletedProp',
  PURE_NUMERIC: 'PureNumeric',
  LOOP_PUSHED: 'LoopPushed',
  PLAIN_OBJECT: 'PlainObject',
  PROTO_OBJ: 'ProtoObj',
  CYCLE_REF: 'CycleRef',
});

const SAFE_TUPLE_SLOT0_SYM = Symbol('safeTupleSlot0');

function isEmptyFoldOverflowOnlyRec(rec) {
  if (!rec) return false;
  if (
    rec.constVals.size > 0 ||
    rec.prefixVals.size > 0 ||
    rec.coercedVals.size > 0 ||
    rec.numVals.size > 0 ||
    rec.objProps.size > 0 ||
    (rec.metaProps && rec.metaProps.size > 0) ||
    rec.arrItems.length > 0 ||
    rec.objOverflow ||
    rec.arrOverflow ||
    rec.fnNodes.length > 0 ||
    rec.classNodes.length > 0 ||
    rec.boundFnNodes.length > 0 ||
    rec.specialTags.size > 0 ||
    rec.boundCalls.length > 0 ||
    rec.protoRefs.size > 0 ||
    rec.regexVals.length > 0 ||
    rec.deferredIds.size > 0 ||
    rec.settlerIds.size > 0 ||
    rec.cjsExportMods.size > 0 ||
    rec.cjsModuleMods.size > 0 ||
    rec.exportOriginPaths.size > 0
  ) {
    return false;
  }
  for (const f of rec.flags) {
    if (f !== OBJ_FLAG.FOLD_OVERFLOW) return false;
  }
  return rec.flags.has(OBJ_FLAG.FOLD_OVERFLOW);
}

function isCleanBenignTupleSlot0Item(item) {
  if (!item || !item.flags.has(OBJ_FLAG.ARRAY_PROTO) || item.arrItems.length < 1) return false;
  if (item.flags.has(OBJ_FLAG.FOLD_OVERFLOW) || item.arrOverflow) return false;
  const slot0 = item.arrItems[0];
  return Boolean(
    slot0 &&
      slot0.constVals.size > 0 &&
      !slot0.flags.has(OBJ_FLAG.FOLD_OVERFLOW) &&
      !slot0.flags.has(OBJ_FLAG.HAS_UNRESOLVED_VALUE) &&
      !slot0.flags.has(OBJ_FLAG.NON_EXACT_STRING) &&
      !slot0.flags.has(OBJ_FLAG.DYNAMIC_STRING) &&
      slot0.specialTags.size === 0 &&
      slot0.fnNodes.length === 0 &&
      slot0.boundFnNodes.length === 0 &&
      slot0.boundCalls.length === 0 &&
      Array.from(slot0.constVals).every(isBenignOverflowDropString)
  );
}

function isBoundBaseCallableOverflow(baseRec) {
  if (!baseRec) return false;
  if (baseRec.flags.has(OBJ_FLAG.CALLABLE_OVERFLOW)) return true;
  if (!baseRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW)) return false;
  if (baseRec.fnNodes.length === 0 && baseRec.boundFnNodes.length === 0) return true;
  return (
    baseRec.flags.has(OBJ_FLAG.HAS_UNRESOLVED_VALUE) ||
    baseRec.flags.has(OBJ_FLAG.NON_EXACT_STRING) ||
    baseRec.flags.has(OBJ_FLAG.DYNAMIC_STRING)
  );
}

const PRIVILEGED_COMPUTED_RECEIVER_FLAGS = new Set([
  OBJ_FLAG.GLOBAL,
  OBJ_FLAG.DOCUMENT,
  OBJ_FLAG.DOCUMENT_CTOR,
  OBJ_FLAG.NAVIGATOR,
  OBJ_FLAG.LOCATION,
  OBJ_FLAG.SERVICE_WORKER,
  OBJ_FLAG.REFLECT,
  OBJ_FLAG.OBJECT,
  OBJ_FLAG.URL_CTOR,
  OBJ_FLAG.FUNCTION,
  OBJ_FLAG.FUNCTION_PROTO,
  OBJ_FLAG.OBJECT_PROTO,
  OBJ_FLAG.PROXY_CTOR,
  OBJ_FLAG.DOM_EL,
  OBJ_FLAG.DOM_PROTO,
  OBJ_FLAG.DOM_CTOR,
  OBJ_FLAG.DOM_PARSER_CTOR,
  OBJ_FLAG.PRIVILEGED_WEB_API,
]);
const DOM_EL_PRODUCER_PROPS = new Set([
  'body',
  'documentElement',
  'head',
  'shadowRoot',
  'firstChild',
  'lastChild',
  'nextSibling',
  'previousSibling',
  'firstElementChild',
  'lastElementChild',
  'parentElement',
  'activeElement',
  'scrollingElement',
  'fullscreenElement',
  'pointerLockElement',
  'currentScript',
  'nextElementSibling',
  'previousElementSibling',
  'parentNode',
  'offsetParent',
  'host',
  'assignedSlot',
  'content',
  'frameElement',
  'commonAncestorContainer',
  'startContainer',
  'endContainer',
  'currentNode',
  'root',
  'target',
  'currentTarget',
  'srcElement',
  'relatedTarget',
  'form',
]);
const GLOBAL_PRODUCER_PROPS = new Set([
  'defaultView',
  'contentWindow',
  'opener',
  'view',
  'top',
  'parent',
]);
const DOM_EL_PRODUCER_CALLS = new Set([
  'createElement',
  'createElementNS',
  'querySelector',
  'getElementById',
  'attachShadow',
  'cloneNode',
  'createRange',
  'closest',
  'elementFromPoint',
  'importNode',
  'adoptNode',
  'getRootNode',
  'createDocumentFragment',
  'createTreeWalker',
  'createNodeIterator',
  'assignedElements',
  'assignedNodes',
  'nextNode',
  'previousNode',
  'parentNode',
  'firstChild',
  'lastChild',
  'previousSibling',
  'nextSibling',
  'namedItem',
]);
const DOM_EL_LIST_PRODUCER_PROPS = new Set([
  'children',
  'childNodes',
  'forms',
  'scripts',
  'links',
  'images',
  'frames',
  'all',
  'anchors',
  'embeds',
  'plugins',
]);
const DOM_EL_LIST_PRODUCER_CALLS = new Set([
  'querySelectorAll',
  'getElementsByTagName',
  'getElementsByTagNameNS',
  'getElementsByClassName',
  'getElementsByName',
  'elementsFromPoint',
]);

const SCOPE_KIND = freezeNullProto({
  PROGRAM: 'program',
  FUNCTION: 'function',
  CLASS: 'class',
  DEFERRED: 'deferred',
  CATCH: 'catch',
  STATIC_BLOCK: 'static-block',
  BLOCK: 'block',
  LOOP: 'loop',
});

const TAG_PREFIX = freezeNullProto({
  GLOBAL: 'Global.',
  STRING: 'String.',
  ARRAY: 'Array.',
  REFLECT: 'Reflect.',
  OBJECT: 'Object.',
  JSON: 'JSON.',
  DOCUMENT: 'Document.',
  DOM: 'DOM.',
  TIMER: 'Timer.',
  STR_PROTO: 'StrProto.',
  ARR_PROTO: 'ArrProto.',
  MAP_PROTO: 'MapProto.',
  SET_PROTO: 'SetProto.',
  TYPED_ARRAY_PROTO: 'TypedArrayProto.',
  MAP_CTOR: 'MapCtor.',
  PROMISE: 'Promise.',
  META: 'Meta.',
  LOCATION: 'Location.',
  SERVICE_WORKER: 'ServiceWorker.',
  URL: 'Url.',
  PROXY: 'Proxy.',
  TEXT_ENCODER: 'TextEncoder.',
  ATOMICS: 'Atomics.',
  WELL_KNOWN_SYM: 'WellKnownSym:',
});

const INTERNAL_SENTINEL_KEYS = freezeNullProto({
  WEAK_MAP_ANY: '__wm_any',
  WEAK_MAP_IDENT_PREFIX: '__wm_ident:',
  YIELDED: '__yielded',
  TYPED_ARRAY_BPE: '__taBpe',
  TEXT_DECODER_ENCODING: '__tdEncoding',
  SETTER_PREFIX: '__setter:',
  GETTER_PREFIX: '__getter:',
  PROXY_SET_TRAP: '__proxy_set_trap',
  PROXY_GET_TRAP: '__proxy_get_trap',
  PROXY_DEFINE_PROP_TRAP: '__proxy_define_prop_trap',
  PROXY_SET_PROTO_TRAP: '__proxy_set_proto_trap',
  PROXY_ANY_TRAPS: '__proxy_any_traps',
  PROXY_HANDLER_REF: '__proxy_handler_ref:',
  PROXY_TARGET_REF: '__proxy_target_ref:',
  PROXY_TARGET_REC: '__proxy_target_rec',
  PROTO_INHERITED_KEYS: '__proto_inherited_keys',
  NON_ENUMERABLE_KEYS: '__non_enumerable_keys',
  CONTAINER_ALIAS_REF: '__container_alias_ref:',
  BOUND_OVERFLOW_CALL: '__bound_overflow__',
  TO_PRIMITIVE: '@@toPrimitive',
  SYMBOL_REPLACE: '@@replace',
  SYMBOL_SPLIT: '@@split',
  SYMBOL_MATCH: '@@match',
  SYMBOL_MATCH_ALL: '@@matchAll',
  SYMBOL_SEARCH: '@@search',
  SYMBOL_ITERATOR: '@@iterator',
  SYMBOL_ASYNC_ITERATOR: '@@asyncIterator',
  SYMBOL_IS_CONCAT_SPREADABLE: '@@isConcatSpreadable',
});

const ALL_PROXY_TRAP_NAMES = Object.freeze([
  'get',
  'set',
  'has',
  'deleteProperty',
  'ownKeys',
  'getPrototypeOf',
  'setPrototypeOf',
  'getOwnPropertyDescriptor',
  'defineProperty',
  'isExtensible',
  'preventExtensions',
  'apply',
  'construct',
]);

const ATOMICS_MUTATION_METHODS = new Set([
  'store',
  'add',
  'sub',
  'and',
  'or',
  'xor',
  'exchange',
  'compareExchange',
]);

const SPECIAL_TAG = freezeNullProto({
  OBJECT_VALUES: `${TAG_PREFIX.OBJECT}values`,
  OBJECT_KEYS: `${TAG_PREFIX.OBJECT}keys`,
  OBJECT_ENTRIES: `${TAG_PREFIX.OBJECT}entries`,
  OBJECT_FROM_ENTRIES: `${TAG_PREFIX.OBJECT}fromEntries`,
  OBJECT_ASSIGN: `${TAG_PREFIX.OBJECT}assign`,
  OBJECT_CREATE: `${TAG_PREFIX.OBJECT}create`,
  OBJECT_GROUP_BY: `${TAG_PREFIX.OBJECT}groupBy`,
  OBJECT_GET_PROTO: `${TAG_PREFIX.OBJECT}getPrototypeOf`,
  OBJECT_SET_PROTO: `${TAG_PREFIX.OBJECT}setPrototypeOf`,
  OBJECT_DEFINE_PROP: `${TAG_PREFIX.OBJECT}defineProperty`,
  OBJECT_DEFINE_PROPS: `${TAG_PREFIX.OBJECT}defineProperties`,
  REFLECT_GET: `${TAG_PREFIX.REFLECT}get`,
  REFLECT_SET: `${TAG_PREFIX.REFLECT}set`,
  REFLECT_APPLY: `${TAG_PREFIX.REFLECT}apply`,
  REFLECT_CONSTRUCT: `${TAG_PREFIX.REFLECT}construct`,
  REFLECT_GET_PROTO: `${TAG_PREFIX.REFLECT}getPrototypeOf`,
  REFLECT_SET_PROTO: `${TAG_PREFIX.REFLECT}setPrototypeOf`,
  REFLECT_DEFINE_PROP: `${TAG_PREFIX.REFLECT}defineProperty`,
  ARRAY_FROM: `${TAG_PREFIX.ARRAY}from`,
  ARRAY_FROM_ASYNC: `${TAG_PREFIX.ARRAY}fromAsync`,
  ARRAY_OF: `${TAG_PREFIX.ARRAY}of`,
  MAP_GROUP_BY: `${TAG_PREFIX.MAP_CTOR}groupBy`,
  PROMISE_TRY: `${TAG_PREFIX.PROMISE}try`,
  PROMISE_RESOLVE: `${TAG_PREFIX.PROMISE}resolve`,
  PROMISE_REJECT: `${TAG_PREFIX.PROMISE}reject`,
  JSON_PARSE: `${TAG_PREFIX.JSON}parse`,
  JSON_STRINGIFY: `${TAG_PREFIX.JSON}stringify`,
  META_BIND: `${TAG_PREFIX.META}bind`,
  META_CALL: `${TAG_PREFIX.META}call`,
  META_APPLY: `${TAG_PREFIX.META}apply`,
  STRING_RAW: `${TAG_PREFIX.STRING}raw`,
  STRING_FROM_CHAR_CODE: `${TAG_PREFIX.STRING}fromCharCode`,
  STRING_FROM_CODE_POINT: `${TAG_PREFIX.STRING}fromCodePoint`,
  URL_PARSE: `${TAG_PREFIX.URL}parse`,
  PROXY_REVOCABLE: `${TAG_PREFIX.PROXY}revocable`,
  STR_PROTO_SPLIT: `${TAG_PREFIX.STR_PROTO}split`,
  STR_PROTO_MATCH: `${TAG_PREFIX.STR_PROTO}match`,
  STR_PROTO_MATCH_ALL: `${TAG_PREFIX.STR_PROTO}matchAll`,
  ARR_PROTO_JOIN: `${TAG_PREFIX.ARR_PROTO}join`,
  MAP_PROTO_SET: `${TAG_PREFIX.MAP_PROTO}set`,
  SET_PROTO_ADD: `${TAG_PREFIX.SET_PROTO}add`,
  TYPED_ARRAY_BUFFER_GETTER: `${TAG_PREFIX.TYPED_ARRAY_PROTO}get:buffer`,
  TYPED_ARRAY_SUBARRAY: `${TAG_PREFIX.TYPED_ARRAY_PROTO}subarray`,
  URL_CREATE_OBJECT_URL: `${TAG_PREFIX.URL}createObjectURL`,
  GLOBAL_ATOB: `${TAG_PREFIX.GLOBAL}atob`,
  GLOBAL_DECODE_URI_COMPONENT: `${TAG_PREFIX.GLOBAL}decodeURIComponent`,
  GLOBAL_DECODE_URI: `${TAG_PREFIX.GLOBAL}decodeURI`,
  GLOBAL_UNESCAPE: `${TAG_PREFIX.GLOBAL}unescape`,
  GLOBAL_ENCODE_URI_COMPONENT: `${TAG_PREFIX.GLOBAL}encodeURIComponent`,
  GLOBAL_ENCODE_URI: `${TAG_PREFIX.GLOBAL}encodeURI`,
  GLOBAL_ESCAPE: `${TAG_PREFIX.GLOBAL}escape`,
});

const OVERFLOW_SLOT = freezeNullProto({
  OBJ: 'objOverflow',
  ARR: 'arrOverflow',
});

const MEMO_SLOT = freezeNullProto({
  STR: 'str',
  ARR: 'arr',
  RHS: 'rhs',
  FLAGS: 'flags',
  OBJ_MAP: 'objMap',
  MEMBER: 'member',
});

const CONTAINER_KIND = freezeNullProto({
  MAP: 'map',
  SET: 'set',
  ARRAY: 'array',
});

const FORBIDDEN_DOM_PROPS = new Set([
  'innerHTML',
  'outerHTML',
  'insertAdjacentHTML',
  'srcdoc',
  'setHTMLUnsafe',
  'parseHTMLUnsafe',
  'createContextualFragment',
  'parseFromString',
  'serviceWorker',
  'createPolicy',
]);
const FORBIDDEN_DOC_METHODS = new Set(['write', 'writeln']);
const FORBIDDEN_CALL_NAMES = new Set(['eval', 'Function']);
const FORBIDDEN_WORKER_NAMES = new Set(['Worker', 'SharedWorker', 'importScripts']);
const FORBIDDEN_CREATE_TAGS = new Set(['script', 'iframe', 'object', 'embed']);
const TIMER_CALL_NAMES = new Set(['setTimeout', 'setInterval']);
const COLLECTION_ITER_CB_METHODS = new Set([
  'forEach',
  'map',
  'filter',
  'find',
  'findLast',
  'findIndex',
  'findLastIndex',
  'some',
  'every',
  'flatMap',
]);
const META_CALL_NAMES = new Set(['call', 'apply', 'bind']);
const REFLECT_DANGEROUS_METHODS = new Set([
  'get',
  'set',
  'apply',
  'construct',
  'getOwnPropertyDescriptor',
  'defineProperty',
  'getPrototypeOf',
  'setPrototypeOf',
]);
const DESCRIPTOR_CALL_NAMES = new Set(['getOwnPropertyDescriptor', 'defineProperty']);
const OBJECT_SPECIAL_METHODS = new Set([
  'defineProperty',
  'defineProperties',
  'getOwnPropertyDescriptor',
  'getOwnPropertyDescriptors',
  'getPrototypeOf',
  'assign',
  'fromEntries',
  'create',
  'setPrototypeOf',
  'keys',
  'values',
  'entries',
  'groupBy',
  '__defineGetter__',
  '__defineSetter__',
  '__lookupGetter__',
  '__lookupSetter__',
]);
const ARRAY_SPECIAL_METHODS = new Set(['from', 'fromAsync', 'of']);
const DOM_CALL_METHODS = new Set([
  'createElement',
  'createElementNS',
  'setAttribute',
  'setAttributeNS',
  'createAttribute',
  'createAttributeNS',
  'setAttributeNode',
  'setAttributeNodeNS',
  'execCommand',
]);
const URL_ATTR_NAMES = new Set([
  'href',
  'src',
  'xlink:href',
  'action',
  'formaction',
  'data',
  'poster',
  'codebase',
  'background',
  'cite',
  'longdesc',
  'location',
]);
const URL_PROP_NAMES = new Set(['href', 'src', 'action', 'formAction', 'formaction', 'data', 'protocol']);
const LOCATION_NAV_METHODS = new Set(['assign', 'replace']);
const STRING_SPECIAL_METHODS = new Set(['fromCharCode', 'fromCodePoint', 'raw']);
const GLOBAL_OBJ_NAMES = new Set(['globalThis', 'window', 'self', 'global', 'frames', 'top', 'parent']);
const DOCUMENT_CTOR_NAMES = new Set(['Document', 'HTMLDocument']);
const GLOBAL_DECODER_NAMES = new Set([
  'atob',
  'btoa',
  'decodeURIComponent',
  'decodeURI',
  'unescape',
  'encodeURIComponent',
  'encodeURI',
  'escape',
]);
const STR_PROTO_METHODS = new Set([
  'concat',
  'slice',
  'substring',
  'substr',
  'replace',
  'replaceAll',
  'toLowerCase',
  'toLocaleLowerCase',
  'toUpperCase',
  'toLocaleUpperCase',
  'trim',
  'trimStart',
  'trimLeft',
  'trimEnd',
  'trimRight',
  'repeat',
  'padStart',
  'padEnd',
  'charAt',
  'at',
  'toString',
  'valueOf',
  'normalize',
  'split',
  'match',
  'matchAll',
]);
const ARR_PROTO_METHODS = new Set([
  'join',
  'reverse',
  'toReversed',
  'sort',
  'toSorted',
  'slice',
  'concat',
  'flat',
  'flatMap',
  'filter',
  'find',
  'findLast',
  'toSpliced',
  'with',
  'at',
  'pop',
  'shift',
  'push',
  'unshift',
  'splice',
  'fill',
  'copyWithin',
  'toString',
  'map',
  'reduce',
  'reduceRight',
  'forEach',
  'findIndex',
  'findLastIndex',
  'some',
  'every',
]);

const MAX_CONST_CANDIDATES = 24;
const MAX_NUM_CANDIDATES = 8;
const MAX_OBJ_KEYS = 48;
const MAX_ARR_ITEMS = 48;
const MAX_ARR_CANDIDATES = 12;
const MAX_BOUND_CALLS = 24;
const MAX_REGEX_VALS = 4;
const MAX_FN_NODES = 12;
const MAX_REC_STRUCT_DEPTH = 9;
const MAX_GRAPH_NODES = 64;
const MAX_FIXED_POINT_ROUNDS = 7;
const MAX_FOLD_STRING_LEN = 4096;
const MAX_EXPAND_DEPTH = 32;
const MAX_EVAL_STRING_DEPTH = 48;
const MAX_SAFE_REGEX_LEN = 64;
const MAX_SAFE_QUANT_REPEAT = 32;
const {
  POLICY_VERSION,
  POLICY_REVISION,
  isSafeNonExecutableBlobMime,
  buildDiagnosticsFromEntries,
} = require('./analyzer-policy');
const DANGEROUS_URI_SCHEME_RE =
  /^(?:javascript|vbscript):|^data:(?:text\/html|image\/svg\+xml|application\/xhtml\+xml|text\/xml|application\/xml|text\/xsl|application\/xslt\+xml|application\/rdf\+xml|text\/javascript|application\/javascript|application\/x-javascript|text\/ecmascript|application\/ecmascript)\b/i;
const DANGEROUS_PROTOCOL_ONLY_RE = /^(?:javascript|vbscript):?$/i;
const ASCII_CONTROL_OR_SPACE_RE = /[\x00-\x20]+/g;

let nextRecId = 1;

function stripAsciiControlAndSpace(val) {
  return val.replace(ASCII_CONTROL_OR_SPACE_RE, '');
}

function isDangerousUriString(val, { allowBareProtocol = false } = {}) {
  if (typeof val !== 'string' || !val) return false;
  const cleaned = stripAsciiControlAndSpace(val);
  if (DANGEROUS_URI_SCHEME_RE.test(cleaned)) return true;
  return allowBareProtocol && DANGEROUS_PROTOCOL_ONLY_RE.test(cleaned);
}

function bumpEvalMemoEpoch(state) {
  if (!state || typeof state !== 'object') return;
  const root = getRootEvalState(state);
  if (root) {
    root.memoEpoch = (root.memoEpoch || 0) + 1;
    root.callRetCache = new WeakMap();
  }
  state._evalMemo = null;
}

function markFoldOverflow(state) {
  if (!state || typeof state !== 'object') return;
  const seen = new Set();
  let cur = state;
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    let root = cur;
    while (root.parent && !seen.has(root.parent)) {
      seen.add(root);
      root = root.parent;
    }
    root.foldOverflow = true;
    cur = root.overflowSink || null;
  }
}

const DANGEROUS_LOWER_TOKENS = Array.from(
  new Set([
    ...Array.from(FORBIDDEN_DOM_PROPS, (s) => s.toLowerCase()),
    ...Array.from(FORBIDDEN_DOC_METHODS, (s) => s.toLowerCase()),
    ...Array.from(FORBIDDEN_CALL_NAMES, (s) => s.toLowerCase()),
    ...Array.from(FORBIDDEN_WORKER_NAMES, (s) => s.toLowerCase()),
    ...Array.from(FORBIDDEN_CREATE_TAGS, (s) => s.toLowerCase()),
    ...Array.from(TIMER_CALL_NAMES, (s) => s.toLowerCase()),
    ...Array.from(DOM_CALL_METHODS, (s) => s.toLowerCase()),
    'constructor',
    'onclick',
    'onerror',
    'onload',
    'onfocus',
    'onmouseover',
    'onanimationstart',
    'ontoggle',
    'onpointerover',
  ])
);

const AST_FUNCTION_TYPES = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression']);
const AST_BLOCK_SCOPE_TYPES = new Set([
  'BlockStatement',
  'SwitchStatement',
  'ForStatement',
  'ForInStatement',
  'ForOfStatement',
  'StaticBlock',
]);
const AST_LOOP_TYPES = new Set([
  'ForStatement',
  'ForInStatement',
  'ForOfStatement',
  'WhileStatement',
  'DoWhileStatement',
]);
const TRACKED_ASSIGN_OPS = new Set(['=', '+=', '||=', '??=', '&&=']);
const NON_VALUE_SKIP_KEYS = new Set(['start', 'end', 'loc', 'type']);

// ============================================================================
// 1. Abstract Value Lattice & Binding State
// ============================================================================

function isForbiddenSinkName(name) {
  return (
    FORBIDDEN_CALL_NAMES.has(name) ||
    FORBIDDEN_WORKER_NAMES.has(name) ||
    FORBIDDEN_DOM_PROPS.has(name) ||
    FORBIDDEN_DOC_METHODS.has(name) ||
    TIMER_CALL_NAMES.has(name) ||
    DOM_CALL_METHODS.has(name) ||
    name === 'constructor'
  );
}

const EXTRA_DANGEROUS_DESCRIPTOR_PROPS = new Set([
  '__proto__',
  'prototype',
]);

const EXTRA_RETAINED_SECURITY_KEYS = new Set([
  '__proto__',
  'prototype',
  'then',
  'toString',
  'valueOf',
  'href',
  'src',
  'action',
  'formaction',
  'data',
  'location',
]);

function isDangerousDescriptorProp(name) {
  if (typeof name !== 'string' || !name) return false;
  const trimmed = name.trim();
  if (!trimmed) return false;
  return (
    isForbiddenSinkName(trimmed) ||
    EXTRA_DANGEROUS_DESCRIPTOR_PROPS.has(trimmed) ||
    trimmed.toLowerCase() === 'srcdoc' ||
    /^on[a-z]+$/.test(trimmed)
  );
}

function isSecurityRelevantObjKey(name) {
  if (typeof name !== 'string' || !name) return false;
  if (isPreservedInternalPropKey(name)) return true;
  const trimmed = name.trim();
  if (!trimmed) return false;
  return isDangerousDescriptorProp(trimmed) || EXTRA_RETAINED_SECURITY_KEYS.has(trimmed);
}

const MAX_CJS_MOD_REFS = 4;
const MAX_EXPORT_ORIGIN_PATHS = 8;

function createEmptyRec() {
  const id = nextRecId;
  nextRecId += 1;
  return {
    _id: id,
    constVals: new Set(),
    prefixVals: new Set(),
    coercedVals: new Set(),
    numVals: new Set(),
    flags: new Set(),
    specialTags: new Set(),
    protoRefs: new Set(),
    deferredIds: new Set(),
    settlerIds: new Set(),
    cjsExportMods: new Set(),
    cjsModuleMods: new Set(),
    exportOriginPaths: new Set(),
    boundCalls: [],
    regexVals: [],
    fnNodes: [],
    classNodes: [],
    boundFnNodes: [],
    objProps: new Map(),
    metaProps: new Map(),
    arrItems: [],
    objOverflow: null,
    arrOverflow: null,
  };
}

const MAX_META_KEYS = 128;

function isInternalMetaKey(key) {
  if (typeof key !== 'string') return false;
  return (
    key === INTERNAL_SENTINEL_KEYS.WEAK_MAP_ANY ||
    key === INTERNAL_SENTINEL_KEYS.YIELDED ||
    key === INTERNAL_SENTINEL_KEYS.TYPED_ARRAY_BPE ||
    key === INTERNAL_SENTINEL_KEYS.TEXT_DECODER_ENCODING ||
    key === INTERNAL_SENTINEL_KEYS.PROTO_INHERITED_KEYS ||
    key === INTERNAL_SENTINEL_KEYS.NON_ENUMERABLE_KEYS ||
    key.startsWith(INTERNAL_SENTINEL_KEYS.WEAK_MAP_IDENT_PREFIX) ||
    key.startsWith(INTERNAL_SENTINEL_KEYS.SETTER_PREFIX) ||
    key.startsWith(INTERNAL_SENTINEL_KEYS.GETTER_PREFIX) ||
    key.startsWith(INTERNAL_SENTINEL_KEYS.CONTAINER_ALIAS_REF) ||
    key.startsWith('__proxy_') ||
    key.startsWith('@@') ||
    key.startsWith('UserSym:')
  );
}

function getMetaProp(rec, key) {
  return rec && rec.metaProps ? rec.metaProps.get(key) : undefined;
}

function hasMetaProp(rec, key) {
  return Boolean(rec && rec.metaProps && rec.metaProps.has(key));
}

function setMetaProp(targetRec, key, valRec) {
  if (!targetRec || !valRec) return;
  if (!targetRec.metaProps) targetRec.metaProps = new Map();
  if (!targetRec.metaProps.has(key)) {
    if (targetRec.metaProps.size >= MAX_META_KEYS) {
      targetRec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
      targetRec.flags.add(OBJ_FLAG.CALLABLE_OVERFLOW);
      return;
    }
    targetRec.metaProps.set(key, cloneRec(valRec, 0, new Map([[targetRec, targetRec]])));
  } else {
    mergeRecInto(targetRec.metaProps.get(key), valRec, 0);
  }
}

function mergeMetaPropMap(targetMap, key, valRec, ownerRec = null) {
  if (!targetMap || !valRec) return;
  if (!targetMap.has(key)) {
    if (targetMap.size >= MAX_META_KEYS && ownerRec) {
      ownerRec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
      ownerRec.flags.add(OBJ_FLAG.CALLABLE_OVERFLOW);
      return;
    }
    targetMap.set(key, ownerRec ? cloneRec(valRec, 0, new Map([[ownerRec, ownerRec]])) : cloneRec(valRec, 0));
  } else {
    mergeRecInto(targetMap.get(key), valRec, 0);
  }
}

function isDefinitelyFalsyRec(rec) {
  if (!rec || isRecEmpty(rec)) return false;
  if (
    hasRecOverflowOrNonExactIndex(rec) ||
    recHasNonPrimitiveBranch(rec) ||
    rec.flags.has(OBJ_FLAG.BOOL_TRUE) ||
    rec.flags.has(OBJ_FLAG.DYNAMIC_STRING)
  ) {
    return false;
  }
  const hasFalsy =
    rec.flags.has(OBJ_FLAG.BOOL_FALSE) ||
    rec.flags.has(OBJ_FLAG.NULL_PRIM) ||
    rec.flags.has(OBJ_FLAG.UNDEFINED_PRIM) ||
    rec.constVals.has('') ||
    rec.numVals.has(0) ||
    rec.numVals.has(-0);
  if (!hasFalsy) return false;
  for (const s of rec.constVals) {
    if (s !== '') return false;
  }
  for (const n of rec.numVals) {
    if (n !== 0) return false;
  }
  if (rec.flags.has(OBJ_FLAG.HAS_NON_STR_NUM_PRIMITIVE)) {
    if (!rec.flags.has(OBJ_FLAG.BOOL_FALSE) && !rec.flags.has(OBJ_FLAG.NULL_PRIM) && !rec.flags.has(OBJ_FLAG.UNDEFINED_PRIM)) {
      return false;
    }
  }
  return true;
}

function isDefinitelyTruthyRec(rec) {
  if (!rec || isRecEmpty(rec)) return false;
  if (
    hasRecOverflowOrNonExactIndex(rec) ||
    rec.flags.has(OBJ_FLAG.BOOL_FALSE) ||
    rec.flags.has(OBJ_FLAG.NULL_PRIM) ||
    rec.flags.has(OBJ_FLAG.UNDEFINED_PRIM) ||
    rec.flags.has(OBJ_FLAG.DYNAMIC_STRING)
  ) {
    return false;
  }
  for (const s of rec.constVals) {
    if (s === '') return false;
  }
  for (const n of rec.numVals) {
    if (n === 0 || Number.isNaN(n)) return false;
  }
  if (rec.flags.has(OBJ_FLAG.BOOL_TRUE)) return true;
  if (rec.constVals.size > 0 || rec.numVals.size > 0 || recHasNonPrimitiveBranch(rec)) {
    return !rec.flags.has(OBJ_FLAG.HAS_NON_STR_NUM_PRIMITIVE);
  }
  return false;
}

function makeStringRec(str) {
  const rec = createEmptyRec();
  if (typeof str === 'string' && str.length <= MAX_FOLD_STRING_LEN) rec.constVals.add(str);
  return rec;
}

function makeNumRec(num) {
  const rec = createEmptyRec();
  if (typeof num === 'number' && Number.isFinite(num)) rec.numVals.add(num);
  return rec;
}

function isRecEmpty(rec, seen = null) {
  if (!rec) return true;
  if (
    rec.constVals.size > 0 ||
    rec.prefixVals.size > 0 ||
    rec.coercedVals.size > 0 ||
    rec.numVals.size > 0 ||
    rec.flags.size > 0 ||
    rec.specialTags.size > 0 ||
    rec.protoRefs.size > 0 ||
    rec.deferredIds.size > 0 ||
    rec.settlerIds.size > 0 ||
    rec.cjsExportMods.size > 0 ||
    rec.cjsModuleMods.size > 0 ||
    rec.exportOriginPaths.size > 0 ||
    rec.boundCalls.length > 0 ||
    rec.regexVals.length > 0 ||
    rec.fnNodes.length > 0 ||
    rec.classNodes.length > 0 ||
    rec.boundFnNodes.length > 0 ||
    rec.objProps.size > 0 ||
    (rec.metaProps && rec.metaProps.size > 0) ||
    rec.arrItems.length > 0
  ) {
    return false;
  }
  if (!rec.objOverflow && !rec.arrOverflow) return true;
  const visited = seen || new Set();
  if (visited.has(rec)) return true;
  visited.add(rec);
  return isRecEmpty(rec.objOverflow, visited) && isRecEmpty(rec.arrOverflow, visited);
}

const NON_PRIMITIVE_INSTANCE_FLAGS = [
  OBJ_FLAG.MAP_INSTANCE,
  OBJ_FLAG.SET_INSTANCE,
  OBJ_FLAG.BYTE_ARRAY,
  OBJ_FLAG.BLOB_INSTANCE,
  OBJ_FLAG.DOM_EL,
  OBJ_FLAG.DOM_EL_LIST,
  OBJ_FLAG.DOM_EVENT,
  OBJ_FLAG.TEXT_DECODER,
  OBJ_FLAG.PRIVILEGED_WEB_API,
  OBJ_FLAG.PLAIN_OBJECT,
  OBJ_FLAG.PROTO_OBJ,
];

function recHasNonPrimitiveBranch(rec) {
  if (!rec) return false;
  if (
    rec.objProps.size > 0 ||
    Boolean(rec.objOverflow) ||
    rec.fnNodes.length > 0 ||
    rec.boundFnNodes.length > 0 ||
    rec.classNodes.length > 0 ||
    rec.regexVals.length > 0 ||
    rec.specialTags.size > 0 ||
    rec.boundCalls.length > 0 ||
    rec.protoRefs.size > 0
  ) {
    return true;
  }
  if (!rec.flags) return false;
  for (let i = 0; i < NON_PRIMITIVE_INSTANCE_FLAGS.length; i += 1) {
    if (rec.flags.has(NON_PRIMITIVE_INSTANCE_FLAGS[i])) return true;
  }
  return false;
}

function cloneBoundCall(bc, depth, memo, budget) {
  return {
    tag: bc.tag,
    thisArg: bc.thisArg ? cloneRec(bc.thisArg, depth + 1, memo, budget) : null,
    thisNode: bc.thisNode || null,
    thisNodes: Array.isArray(bc.thisNodes) ? bc.thisNodes.slice() : bc.thisNode ? [bc.thisNode] : [],
    argNodes: Array.isArray(bc.argNodes) ? bc.argNodes.slice() : [],
    args: bc.args.map((a) => cloneRec(a, depth + 1, memo, budget)),
  };
}

function cloneRecMetaCollections(rec, out, depth, memo, budget) {
  for (let i = 0; i < rec.boundCalls.length && i < MAX_BOUND_CALLS; i += 1) {
    out.boundCalls.push(cloneBoundCall(rec.boundCalls[i], depth, memo, budget));
  }
  for (let i = 0; i < rec.regexVals.length && i < MAX_REGEX_VALS; i += 1) {
    out.regexVals.push({ pattern: rec.regexVals[i].pattern, flags: rec.regexVals[i].flags });
  }
  for (let i = 0; i < rec.fnNodes.length && i < MAX_FN_NODES; i += 1) out.fnNodes.push(rec.fnNodes[i]);
  for (let i = 0; i < rec.classNodes.length && i < MAX_FN_NODES; i += 1) out.classNodes.push(rec.classNodes[i]);
  for (let i = 0; i < rec.boundFnNodes.length && i < MAX_FN_NODES; i += 1) {
    const bf = rec.boundFnNodes[i];
    out.boundFnNodes.push({
      fnNode: bf.fnNode,
      args: bf.args.map((a) => cloneRec(a, depth + 1, memo, budget)),
      boundThisRec: bf.boundThisRec ? cloneRec(bf.boundThisRec, depth + 1, memo, budget) : null,
    });
  }
}

function makeOverflowRec() {
  const out = createEmptyRec();
  out.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
  return out;
}

function makeUnresolvedRec() {
  const out = createEmptyRec();
  out.flags.add(OBJ_FLAG.NON_EXACT_STRING);
  out.flags.add(OBJ_FLAG.HAS_UNRESOLVED_VALUE);
  return out;
}

function hasRecStructChildren(rec) {
  return Boolean(
    rec &&
      (rec.objProps.size > 0 ||
        (rec.metaProps && rec.metaProps.size > 0) ||
        rec.arrItems.length > 0 ||
        rec.objOverflow ||
        rec.arrOverflow)
  );
}

function copyRecScalars(rec, out) {
  for (const s of rec.constVals) out.constVals.add(s);
  for (const p of rec.prefixVals) out.prefixVals.add(p);
  for (const c of rec.coercedVals) out.coercedVals.add(c);
  for (const n of rec.numVals) out.numVals.add(n);
  for (const f of rec.flags) out.flags.add(f);
  for (const t of rec.specialTags) out.specialTags.add(t);
  for (const r of rec.protoRefs) out.protoRefs.add(r);
  for (const d of rec.deferredIds) out.deferredIds.add(d);
  for (const s of rec.settlerIds) out.settlerIds.add(s);
  for (const m of rec.cjsExportMods) out.cjsExportMods.add(m);
  for (const m of rec.cjsModuleMods) out.cjsModuleMods.add(m);
  for (const p of rec.exportOriginPaths) out.exportOriginPaths.add(p);
}

function copyRecLeafLists(rec, out) {
  for (let i = 0; i < rec.regexVals.length && i < MAX_REGEX_VALS; i += 1) out.regexVals.push(rec.regexVals[i]);
  for (let i = 0; i < rec.fnNodes.length && i < MAX_FN_NODES; i += 1) out.fnNodes.push(rec.fnNodes[i]);
  for (let i = 0; i < rec.classNodes.length && i < MAX_FN_NODES; i += 1) out.classNodes.push(rec.classNodes[i]);
}

function isFlatLeafRec(rec) {
  return (
    rec.objProps.size === 0 &&
    (!rec.metaProps || rec.metaProps.size === 0) &&
    rec.arrItems.length === 0 &&
    !rec.objOverflow &&
    !rec.arrOverflow &&
    rec.boundCalls.length === 0 &&
    rec.boundFnNodes.length === 0
  );
}

function markOverflowSlotTruncated(target, fieldName) {
  if (!target[fieldName]) {
    target[fieldName] = makeOverflowRec();
    return true;
  }
  if (!target[fieldName].flags.has(OBJ_FLAG.FOLD_OVERFLOW)) {
    target[fieldName].flags.add(OBJ_FLAG.FOLD_OVERFLOW);
    return true;
  }
  return false;
}

function cloneRecStructChildren(rec, out, depth, seen, tracker) {
  for (const [k, v] of rec.objProps.entries()) {
    if (tracker.count >= MAX_GRAPH_NODES && !seen.has(v)) {
      markOverflowSlotTruncated(out, OVERFLOW_SLOT.OBJ);
      break;
    }
    out.objProps.set(k, cloneRec(v, depth + 1, seen, tracker));
  }
  if (rec.metaProps && rec.metaProps.size > 0) {
    for (const [mk, mv] of rec.metaProps.entries()) {
      if (tracker.count >= MAX_GRAPH_NODES && !seen.has(mv)) {
        out.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
        if (
          mk.startsWith('__proxy_') ||
          (mv && (mv.specialTags.size > 0 || mv.boundCalls.length > 0 || mv.flags.has(OBJ_FLAG.CALLABLE_OVERFLOW)))
        ) {
          out.flags.add(OBJ_FLAG.CALLABLE_OVERFLOW);
        }
        break;
      }
      out.metaProps.set(mk, cloneRec(mv, depth + 1, seen, tracker));
    }
  }
  for (let i = 0; i < rec.arrItems.length && i < MAX_ARR_ITEMS; i += 1) {
    if (tracker.count >= MAX_GRAPH_NODES && !seen.has(rec.arrItems[i])) {
      markOverflowSlotTruncated(out, OVERFLOW_SLOT.ARR);
      out.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
      break;
    }
    out.arrItems.push(cloneRec(rec.arrItems[i], depth + 1, seen, tracker));
  }
  if (rec.arrItems.length > MAX_ARR_ITEMS) {
    markOverflowSlotTruncated(out, OVERFLOW_SLOT.ARR);
    out.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
  }
  if (rec.objOverflow) {
    out.objOverflow = tracker.count < MAX_GRAPH_NODES ? cloneRec(rec.objOverflow, depth + 1, seen, tracker) : makeOverflowRec();
    if (tracker.count >= MAX_GRAPH_NODES) {
      markOverflowSlotTruncated(out, OVERFLOW_SLOT.OBJ);
      out.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
    }
  }
  if (rec.arrOverflow) {
    out.arrOverflow = tracker.count < MAX_GRAPH_NODES ? cloneRec(rec.arrOverflow, depth + 1, seen, tracker) : makeOverflowRec();
    if (tracker.count >= MAX_GRAPH_NODES) {
      markOverflowSlotTruncated(out, OVERFLOW_SLOT.ARR);
      out.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
    }
  }
}

function clonePlusOrigins(srcOrigins) {
  if (!srcOrigins || srcOrigins.size === 0) return undefined;
  const out = new Map();
  for (const [str, sites] of srcOrigins.entries()) out.set(str, new Set(sites));
  return out;
}

function mergePlusOrigins(target, source) {
  if (!target._plusOrigins && !source._plusOrigins) return;
  if (!target._plusOrigins) target._plusOrigins = new Map();
  for (const str of source.constVals) {
    const srcSites = source._plusOrigins ? source._plusOrigins.get(str) : null;
    if (!target.constVals.has(str)) {
      if (srcSites && srcSites.size > 0) target._plusOrigins.set(str, new Set(srcSites));
      continue;
    }
    const tgtSites = target._plusOrigins.get(str);
    if (!tgtSites) continue;
    if (!srcSites || srcSites.size === 0) {
      target._plusOrigins.delete(str);
      continue;
    }
    for (const site of Array.from(tgtSites)) {
      if (!srcSites.has(site)) tgtSites.delete(site);
    }
    if (tgtSites.size === 0) target._plusOrigins.delete(str);
  }
  if (target._plusOrigins.size === 0) target._plusOrigins = undefined;
}

function cloneRec(rec, depth = 0, memo = null, budget = null) {
  if (!rec) return createEmptyRec();
  if (depth > MAX_REC_STRUCT_DEPTH) return makeOverflowRec();
  if (isFlatLeafRec(rec)) {
    if (memo && memo.has(rec)) return memo.get(rec);
    const out = createEmptyRec();
    if (memo) memo.set(rec, out);
    copyRecScalars(rec, out);
    copyRecLeafLists(rec, out);
    if (rec._plusOrigins) out._plusOrigins = clonePlusOrigins(rec._plusOrigins);
    if (rec._initArrayNodes) out._initArrayNodes = rec._initArrayNodes;
    return out;
  }
  const seen = memo || new Map();
  if (seen.has(rec)) return seen.get(rec);
  const tracker = budget || { count: 0 };
  if (tracker.count >= MAX_GRAPH_NODES) return makeOverflowRec();
  tracker.count += 1;
  const out = createEmptyRec();
  seen.set(rec, out);
  copyRecScalars(rec, out);
  if (rec[SAFE_TUPLE_SLOT0_SYM]) out[SAFE_TUPLE_SLOT0_SYM] = true;
  if (rec._plusOrigins) out._plusOrigins = clonePlusOrigins(rec._plusOrigins);
  if (rec._initArrayNodes) out._initArrayNodes = rec._initArrayNodes;
  cloneRecMetaCollections(rec, out, depth, seen, tracker);
  if (depth < MAX_REC_STRUCT_DEPTH) cloneRecStructChildren(rec, out, depth, seen, tracker);
  else if (hasRecStructChildren(rec)) out.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
  return out;
}

function isDangerousConstString(val) {
  if (typeof val !== 'string' || !val || val.length > 32) return false;
  return isSecurityRelevantObjKey(val) || FORBIDDEN_CREATE_TAGS.has(val.trim().toLowerCase());
}

const DANGEROUS_LOWER_SUBSTRINGS = (() => {
  const subs = new Set();
  for (let i = 0; i < DANGEROUS_LOWER_TOKENS.length; i += 1) {
    const tok = DANGEROUS_LOWER_TOKENS[i];
    for (let s = 0; s < tok.length; s += 1) {
      for (let e = s + 2; e <= tok.length; e += 1) {
        subs.add(tok.slice(s, e));
      }
    }
  }
  return subs;
})();

const SINK_RELEVANT_STRING_CACHE = new Map();
const MAX_SINK_RELEVANT_STRING_CACHE = 4096;

function isDangerousTokenFragment(lower) {
  if (!lower || lower.length < 2) return false;
  return DANGEROUS_LOWER_SUBSTRINGS.has(lower);
}

function isDecodedSinkRelevant(decoded, original) {
  if (!decoded || decoded === original) return false;
  return isDangerousConstString(decoded) || isDangerousTokenFragment(decoded.trim().toLowerCase());
}

function isSinkRelevantConstString(val) {
  if (typeof val !== 'string' || !val || val.length > 64) return false;
  const cached = SINK_RELEVANT_STRING_CACHE.get(val);
  if (cached !== undefined) return cached;
  let result = false;
  if (isDangerousConstString(val)) {
    result = true;
  } else {
    const trimmed = val.trim();
    if (trimmed.length >= 2) {
      const lower = trimmed.toLowerCase();
      if (isDangerousTokenFragment(lower) || isDangerousTokenFragment(lower.split('').reverse().join(''))) {
        result = true;
      } else if (
        trimmed.length >= 4 &&
        /^[A-Za-z0-9+/]+={0,2}$/.test(trimmed) &&
        isDecodedSinkRelevant(decodeBase64Latin1(trimmed), trimmed)
      ) {
        result = true;
      } else if (trimmed.includes('%') && isDecodedSinkRelevant(safeDecodeUri(trimmed, true), trimmed)) {
        result = true;
      }
    }
  }
  if (SINK_RELEVANT_STRING_CACHE.size >= MAX_SINK_RELEVANT_STRING_CACHE) {
    SINK_RELEVANT_STRING_CACHE.clear();
  }
  SINK_RELEVANT_STRING_CACHE.set(val, result);
  return result;
}

const DROP_SAFE_DANGEROUS_EXACT_LOWER = new Set([
  ...DANGEROUS_LOWER_TOKENS,
  '__proto__',
  'prototype',
]);

const DROP_SAFE_DANGEROUS_SUBSTR_LOWER = Array.from(DROP_SAFE_DANGEROUS_EXACT_LOWER).filter((t) => t.length >= 4);

function hasDangerousSubstrLower(lower) {
  for (let i = 0; i < DROP_SAFE_DANGEROUS_SUBSTR_LOWER.length; i += 1) {
    if (lower.includes(DROP_SAFE_DANGEROUS_SUBSTR_LOWER[i])) return true;
  }
  return false;
}

function isBenignOverflowDropString(val) {
  if (typeof val !== 'string' || val.length < 2 || val.length > MAX_FOLD_STRING_LEN) return false;
  if (isDangerousUriString(val, { allowBareProtocol: true })) return false;
  const cleaned = stripAsciiControlAndSpace(val);
  if (EMBEDDED_DANGEROUS_URI_RE.test(cleaned) || /%[0-9a-f]{2}/i.test(val)) return false;
  if (hasDangerousSubstrLower(cleaned.toLowerCase())) return false;
  if (val.length <= 64 && isSinkRelevantConstString(val)) return false;
  const tokens = val.split(/[^A-Za-z0-9_$:-]+/);
  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    if (!tok) continue;
    if (isDangerousUriString(tok, { allowBareProtocol: true }) || DROP_SAFE_DANGEROUS_EXACT_LOWER.has(tok.toLowerCase())) {
      return false;
    }
  }
  return true;
}

const MAX_BENIGN_LONG_LITERAL_LEN = 65536;
const EMBEDDED_DANGEROUS_URI_RE =
  /(?:javascript|vbscript):|data:(?:text\/html|image\/svg\+xml|application\/xhtml\+xml|text\/xml|application\/xml|text\/xsl|application\/xslt\+xml|application\/rdf\+xml|text\/javascript|application\/javascript|application\/x-javascript|text\/ecmascript|application\/ecmascript)\b/i;

function isBenignLongLiteralString(val) {
  if (typeof val !== 'string' || val.length > MAX_BENIGN_LONG_LITERAL_LEN) return false;
  if (isDangerousUriString(val, { allowBareProtocol: true })) return false;
  const cleaned = stripAsciiControlAndSpace(val);
  if (EMBEDDED_DANGEROUS_URI_RE.test(cleaned) || /%[0-9a-f]{2}/i.test(val)) return false;
  const tokens = val.split(/[^A-Za-z0-9_$:-]+/);
  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    if (!tok) continue;
    if (DROP_SAFE_DANGEROUS_EXACT_LOWER.has(tok.toLowerCase())) return false;
  }
  return true;
}

function markOwnerFoldOverflow(ownerTarget) {
  if (ownerTarget && !ownerTarget.flags.has(OBJ_FLAG.FOLD_OVERFLOW)) {
    ownerTarget.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
    return true;
  }
  return false;
}

function addSetItems(target, source, limit, ownerTarget = null) {
  let changed = false;
  let overflowed = false;
  for (const item of source) {
    if (target.has(item)) continue;
    if (target.size >= limit) {
      overflowed = true;
      continue;
    }
    target.add(item);
    changed = true;
  }
  if (overflowed && markOwnerFoldOverflow(ownerTarget)) changed = true;
  return changed;
}

function addConstValItems(target, source, limit, ownerTarget = null) {
  let changed = false;
  let overflowed = false;
  const hardLimit = limit * 4;
  for (const item of source) {
    if (target.has(item)) continue;
    if (target.size >= limit && !(isSinkRelevantConstString(item) && target.size < hardLimit)) {
      overflowed = true;
      continue;
    }
    target.add(item);
    changed = true;
  }
  if (overflowed && ownerTarget) {
    if (markOwnerFoldOverflow(ownerTarget)) changed = true;
    if (!ownerTarget.flags.has(OBJ_FLAG.NON_EXACT_STRING)) {
      ownerTarget.flags.add(OBJ_FLAG.NON_EXACT_STRING);
      changed = true;
    }
    if (!ownerTarget.flags.has(OBJ_FLAG.HAS_UNRESOLVED_VALUE)) {
      ownerTarget.flags.add(OBJ_FLAG.HAS_UNRESOLVED_VALUE);
      changed = true;
    }
  }
  return changed;
}

function buildPreseededPairSeen(srcToTarget) {
  const subSeen = new Set();
  if (!srcToTarget) return subSeen;
  for (const [src, tgt] of srcToTarget.entries()) {
    if (src && tgt) subSeen.add(`${src._id}:${tgt._id}`);
  }
  return subSeen;
}

function mergeSlotRecWithOwnBudget(dstRec, srcRec, ownerTarget, mergeCtx) {
  if (!dstRec || !srcRec || dstRec === srcRec) return false;
  const slotBudget = { count: 0 };
  const changed = mergeRecIntoWithCtx(dstRec, srcRec, 0, {
    ...mergeCtx,
    budget: slotBudget,
  });
  if (slotBudget.count >= MAX_GRAPH_NODES && ownerTarget && !ownerTarget.flags.has(OBJ_FLAG.FOLD_OVERFLOW)) {
    ownerTarget.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
    return true;
  }
  return changed;
}

function cloneRecWithOwnerMemo(srcRec, depth, ownerTarget, srcToTarget, budget) {
  if (!srcRec) return null;
  const memo = srcToTarget || new Map();
  const hadOwner = ownerTarget ? memo.has(ownerTarget) : true;
  if (ownerTarget && !hadOwner) memo.set(ownerTarget, ownerTarget);
  const cloneBudget = budget || { count: 0 };
  try {
    const cloned = memo.has(srcRec) ? memo.get(srcRec) : cloneRec(srcRec, depth + 1, memo, cloneBudget);
    if (cloneBudget.count >= MAX_GRAPH_NODES && ownerTarget) {
      ownerTarget.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
    }
    return cloned;
  } finally {
    if (ownerTarget && !hadOwner) memo.delete(ownerTarget);
  }
}

function joinBoundEntriesInPlace(dst, src, spec, activeMap, ownerTarget, mergeCtx) {
  const keyVal = src[spec.keyProp];
  const prev = activeMap.get(keyVal);
  activeMap.set(keyVal, dst);
  let changed = false;
  try {
    if (dst[spec.thisProp] && src[spec.thisProp]) {
      changed = mergeSlotRecWithOwnBudget(dst[spec.thisProp], src[spec.thisProp], ownerTarget, mergeCtx) || changed;
    }
    if (spec === BOUND_CALL_MERGE_SPEC) {
      if (!dst.thisNode && src.thisNode) {
        dst.thisNode = src.thisNode;
        changed = true;
      }
      const srcNodes = Array.isArray(src.thisNodes) && src.thisNodes.length > 0 ? src.thisNodes : src.thisNode ? [src.thisNode] : [];
      if (srcNodes.length > 0) {
        if (!Array.isArray(dst.thisNodes)) dst.thisNodes = dst.thisNode ? [dst.thisNode] : [];
        for (const tn of srcNodes) {
          if (!tn || dst.thisNodes.includes(tn)) continue;
          if (dst.thisNodes.length < MAX_BOUND_CALLS) {
            dst.thisNodes.push(tn);
            changed = true;
          } else if (ownerTarget) {
            if (!ownerTarget.flags.has(OBJ_FLAG.FOLD_OVERFLOW)) {
              ownerTarget.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
              changed = true;
            }
            if (!ownerTarget.flags.has(OBJ_FLAG.CALLABLE_OVERFLOW)) {
              ownerTarget.flags.add(OBJ_FLAG.CALLABLE_OVERFLOW);
              changed = true;
            }
          }
        }
      }
      if (Array.isArray(src.argNodes) && src.argNodes.length > 0) {
        if (!Array.isArray(dst.argNodes) || dst.argNodes.length === 0) {
          dst.argNodes = src.argNodes.slice();
          changed = true;
        } else {
          const sameArgs =
            dst.argNodes.length === src.argNodes.length &&
            dst.argNodes.every((an, idx) => an === src.argNodes[idx]);
          if (!sameArgs && ownerTarget && markOwnerFoldOverflow(ownerTarget)) {
            changed = true;
          }
        }
      }
    }
    const len = Math.min(dst.args.length, src.args.length);
    for (let k = 0; k < len; k += 1) {
      changed = mergeSlotRecWithOwnBudget(dst.args[k], src.args[k], ownerTarget, mergeCtx) || changed;
    }
  } finally {
    if (prev === undefined) activeMap.delete(keyVal);
    else activeMap.set(keyVal, prev);
  }
  return changed;
}

function mergeSingleBoundEntry(target, src, depth, ownerTarget, mergeCtx, spec) {
  const { srcToTarget, budget } = mergeCtx;
  const activeMap = mergeCtx[spec.activeMapProp];
  const keyVal = src[spec.keyProp];
  if (activeMap.has(keyVal)) {
    return joinBoundEntriesInPlace(activeMap.get(keyVal), src, spec, activeMap, ownerTarget, mergeCtx);
  }
  const subSeen = buildPreseededPairSeen(srcToTarget);
  if (target.some((t) => spec.isSubset(src, t, 0, new Set(subSeen), { count: 0 }, true))) {
    return false;
  }
  const hasThis = Boolean(src[spec.thisProp]);
  const matching = target.filter(
    (t) => t[spec.keyProp] === keyVal && t.args.length === src.args.length && Boolean(t[spec.thisProp]) === hasThis
  );
  if (src.args.length === 0 && matching.length > 0) {
    return joinBoundEntriesInPlace(matching[0], src, spec, activeMap, ownerTarget, mergeCtx);
  }
  const sameArgs = matching.find(
    (t) =>
      isArgRecListSubset(src.args, t.args, 0, new Set(subSeen), { count: 0 }, true) &&
      isArgRecListSubset(t.args, src.args, 0, new Set(subSeen), { count: 0 }, true)
  );
  if (sameArgs) {
    return joinBoundEntriesInPlace(sameArgs, src, spec, activeMap, ownerTarget, mergeCtx);
  }
  if ((matching.length >= 2 || target.length >= spec.maxCount) && matching.length > 0) {
    return joinBoundEntriesInPlace(matching[0], src, spec, activeMap, ownerTarget, mergeCtx);
  }
  if (target.length < spec.maxCount) {
    const entry = {
      [spec.keyProp]: keyVal,
      [spec.thisProp]: src[spec.thisProp] ? cloneRecWithOwnerMemo(src[spec.thisProp], depth, ownerTarget, srcToTarget, budget) : null,
      args: src.args.map((a) => cloneRecWithOwnerMemo(a, depth, ownerTarget, srcToTarget, budget)),
    };
    if (spec === BOUND_CALL_MERGE_SPEC) {
      entry.thisNode = src.thisNode || null;
      entry.thisNodes = Array.isArray(src.thisNodes) && src.thisNodes.length > 0 ? src.thisNodes.slice() : src.thisNode ? [src.thisNode] : [];
      entry.argNodes = Array.isArray(src.argNodes) ? src.argNodes.slice() : [];
    }
    target.push(entry);
    return true;
  }
  if (ownerTarget) {
    let ovChanged = false;
    if (!ownerTarget.flags.has(OBJ_FLAG.FOLD_OVERFLOW)) {
      ownerTarget.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
      ovChanged = true;
    }
    const isDroppedDistinctFn =
      spec === BOUND_FN_MERGE_SPEC && !target.some((t) => t[spec.keyProp] === keyVal);
    if (isDroppedDistinctFn && !ownerTarget.flags.has(OBJ_FLAG.CALLABLE_OVERFLOW)) {
      ownerTarget.flags.add(OBJ_FLAG.CALLABLE_OVERFLOW);
      ovChanged = true;
    }
    return ovChanged;
  }
  return false;
}

function createDefaultMergeCtx() {
  return {
    seen: new Set(),
    srcToTarget: null,
    budget: { count: 0 },
    activeFnEntries: new Map(),
    activeCallEntries: new Map(),
  };
}

const BOUND_CALL_MERGE_SPEC = Object.freeze({
  keyProp: 'tag',
  thisProp: 'thisArg',
  activeMapProp: 'activeCallEntries',
  maxCount: MAX_BOUND_CALLS,
  isSubset: (a, b, d, s, bg, p) => isBoundCallEntrySubset(a, b, d, s, bg, p),
});

const BOUND_FN_MERGE_SPEC = Object.freeze({
  keyProp: 'fnNode',
  thisProp: 'boundThisRec',
  activeMapProp: 'activeFnEntries',
  maxCount: MAX_FN_NODES,
  isSubset: (a, b, d, s, bg, p) => isBoundFnEntrySubset(a, b, d, s, bg, p),
});

function mergeBoundEntryList(target, source, depth, ownerTarget, mergeCtx, spec) {
  if (!source || source.length === 0) return false;
  const ctx = mergeCtx || createDefaultMergeCtx();
  let changed = false;
  for (let i = 0; i < source.length; i += 1) {
    changed = mergeSingleBoundEntry(target, source[i], depth, ownerTarget, ctx, spec) || changed;
  }
  return changed;
}

function mergeBoundCalls(target, source, depth, ownerTarget, mergeCtx) {
  return mergeBoundEntryList(target, source, depth, ownerTarget, mergeCtx, BOUND_CALL_MERGE_SPEC);
}

function mergeRegexVals(target, source, ownerTarget = null) {
  if (source.length === 0) return false;
  const seen = new Set(target.map((r) => `${r.pattern}/${r.flags}`));
  let changed = false;
  let overflowed = false;
  for (let i = 0; i < source.length; i += 1) {
    const key = `${source[i].pattern}/${source[i].flags}`;
    if (seen.has(key)) continue;
    if (target.length < MAX_REGEX_VALS) {
      seen.add(key);
      target.push({ pattern: source[i].pattern, flags: source[i].flags });
      changed = true;
    } else {
      overflowed = true;
    }
  }
  if (overflowed && ownerTarget && !ownerTarget.flags.has(OBJ_FLAG.FOLD_OVERFLOW)) {
    ownerTarget.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
    changed = true;
  }
  return changed;
}

function mergeFnNodes(target, source, ownerTarget = null, onOverflow = null) {
  if (source.length === 0) return false;
  let changed = false;
  let overflowed = false;
  for (let i = 0; i < source.length; i += 1) {
    if (target.includes(source[i])) continue;
    if (target.length < MAX_FN_NODES) {
      target.push(source[i]);
      changed = true;
    } else {
      overflowed = true;
    }
  }
  if (overflowed) {
    if (typeof onOverflow === 'function') onOverflow();
    if (ownerTarget) {
      if (!ownerTarget.flags.has(OBJ_FLAG.FOLD_OVERFLOW)) {
        ownerTarget.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
        changed = true;
      }
      if (!ownerTarget.flags.has(OBJ_FLAG.CALLABLE_OVERFLOW)) {
        ownerTarget.flags.add(OBJ_FLAG.CALLABLE_OVERFLOW);
        changed = true;
      }
    }
  }
  return changed;
}

function mergeBoundFnNodes(target, source, depth, ownerTarget, mergeCtx) {
  return mergeBoundEntryList(target, source, depth, ownerTarget, mergeCtx, BOUND_FN_MERGE_SPEC);
}

function mergeIntoOverflowSlot(target, fieldName, valRec, depth, mergeCtx = null) {
  if (isRecEmpty(valRec)) return false;
  const srcToTarget = mergeCtx ? mergeCtx.srcToTarget : null;
  const budget = mergeCtx ? mergeCtx.budget : null;
  if (!target[fieldName]) {
    target[fieldName] = srcToTarget && srcToTarget.has(valRec) ? srcToTarget.get(valRec) : cloneRec(valRec, depth + 1, srcToTarget, budget);
    return true;
  }
  return mergeRecIntoWithCtx(target[fieldName], valRec, depth + 1, mergeCtx);
}

function mapOrCloneRec(item, depth, srcToTarget, budget) {
  return srcToTarget && srcToTarget.has(item) ? srcToTarget.get(item) : cloneRec(item, depth + 1, srcToTarget, budget);
}

function mergeRecObjProps(target, source, depth, mergeCtx) {
  const { srcToTarget, budget } = mergeCtx;
  let changed = false;
  for (const [k, v] of source.objProps.entries()) {
    if (budget.count >= MAX_GRAPH_NODES) {
      if (target.objProps.has(k)) {
        const existing = target.objProps.get(k);
        if (!existing.flags.has(OBJ_FLAG.FOLD_OVERFLOW)) {
          existing.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
          changed = true;
        }
      } else if (markOverflowSlotTruncated(target, OVERFLOW_SLOT.OBJ)) {
        changed = true;
      }
      if (markOwnerFoldOverflow(target)) changed = true;
      continue;
    }
    if (target.objProps.has(k)) {
      changed = mergeRecIntoWithCtx(target.objProps.get(k), v, depth + 1, mergeCtx) || changed;
      continue;
    }
    if (target.objProps.size >= MAX_OBJ_KEYS && !isSecurityRelevantObjKey(k)) {
      changed = mergeIntoOverflowSlot(target, OVERFLOW_SLOT.OBJ, v, depth, mergeCtx) || changed;
      continue;
    }
    target.objProps.set(k, mapOrCloneRec(v, depth, srcToTarget, budget));
    changed = true;
  }
  return changed;
}

function mergeRecArrItems(target, source, depth, mergeCtx) {
  const { srcToTarget, budget } = mergeCtx;
  let changed = false;
  const maxLen = Math.min(source.arrItems.length, MAX_ARR_ITEMS);
  for (let i = 0; i < maxLen; i += 1) {
    if (budget.count >= MAX_GRAPH_NODES) {
      if (markOverflowSlotTruncated(target, OVERFLOW_SLOT.ARR)) changed = true;
      if (markOwnerFoldOverflow(target)) changed = true;
      break;
    }
    if (i < target.arrItems.length) {
      changed = mergeRecIntoWithCtx(target.arrItems[i], source.arrItems[i], depth + 1, mergeCtx) || changed;
      continue;
    }
    target.arrItems.push(mapOrCloneRec(source.arrItems[i], depth, srcToTarget, budget));
    changed = true;
  }
  if (source.arrItems.length > MAX_ARR_ITEMS) {
    for (let i = MAX_ARR_ITEMS; i < source.arrItems.length; i += 1) {
      if (budget.count >= MAX_GRAPH_NODES) {
        if (markOverflowSlotTruncated(target, OVERFLOW_SLOT.ARR)) changed = true;
        break;
      }
      changed = mergeIntoOverflowSlot(target, OVERFLOW_SLOT.ARR, source.arrItems[i], depth, mergeCtx) || changed;
    }
    if (markOwnerFoldOverflow(target)) changed = true;
  }
  return changed;
}

function mergeRecMetaProps(target, source, depth, mergeCtx) {
  if (!source.metaProps || source.metaProps.size === 0) return false;
  if (!target.metaProps) target.metaProps = new Map();
  const { srcToTarget, budget } = mergeCtx;
  let changed = false;
  for (const [mk, mv] of source.metaProps.entries()) {
    const isCallableMeta =
      mk.startsWith('__proxy_') ||
      (mv && (mv.specialTags.size > 0 || mv.boundCalls.length > 0 || mv.flags.has(OBJ_FLAG.CALLABLE_OVERFLOW)));
    const isSetterOrProxyMeta =
      isCallableMeta || mk.startsWith(INTERNAL_SENTINEL_KEYS.SETTER_PREFIX);
    if (budget.count >= MAX_GRAPH_NODES) {
      if (!target.flags.has(OBJ_FLAG.FOLD_OVERFLOW)) {
        target.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
        changed = true;
      }
      if (isCallableMeta && !target.flags.has(OBJ_FLAG.CALLABLE_OVERFLOW)) {
        target.flags.add(OBJ_FLAG.CALLABLE_OVERFLOW);
        changed = true;
      }
      break;
    }
    if (target.metaProps.has(mk)) {
      changed = mergeRecIntoWithCtx(target.metaProps.get(mk), mv, depth + 1, mergeCtx) || changed;
      continue;
    }
    if (target.metaProps.size >= MAX_META_KEYS) {
      if (!target.flags.has(OBJ_FLAG.FOLD_OVERFLOW)) {
        target.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
        changed = true;
      }
      if (isSetterOrProxyMeta && !target.flags.has(OBJ_FLAG.CALLABLE_OVERFLOW)) {
        target.flags.add(OBJ_FLAG.CALLABLE_OVERFLOW);
        changed = true;
      }
      break;
    }
    target.metaProps.set(mk, mapOrCloneRec(mv, depth, srcToTarget, budget));
    changed = true;
  }
  return changed;
}

function mergeRecStructChildren(target, source, depth, mergeCtx) {
  let changed = mergeRecObjProps(target, source, depth, mergeCtx);
  changed = mergeRecMetaProps(target, source, depth, mergeCtx) || changed;
  if (source.objOverflow) {
    if (mergeCtx.budget.count < MAX_GRAPH_NODES) {
      changed = mergeIntoOverflowSlot(target, OVERFLOW_SLOT.OBJ, source.objOverflow, depth, mergeCtx) || changed;
    } else if (markOverflowSlotTruncated(target, OVERFLOW_SLOT.OBJ)) {
      changed = true;
    }
  }
  changed = mergeRecArrItems(target, source, depth, mergeCtx) || changed;
  if (source.arrOverflow) {
    if (mergeCtx.budget.count < MAX_GRAPH_NODES) {
      changed = mergeIntoOverflowSlot(target, OVERFLOW_SLOT.ARR, source.arrOverflow, depth, mergeCtx) || changed;
    } else if (markOverflowSlotTruncated(target, OVERFLOW_SLOT.ARR)) {
      changed = true;
    }
  }
  return changed;
}

function mergeRecScalarFields(target, source, depth, mergeCtx) {
  if (source.constVals.size > 0 && (target._plusOrigins || source._plusOrigins)) {
    mergePlusOrigins(target, source);
  }
  const results = [
    addConstValItems(target.constVals, source.constVals, MAX_CONST_CANDIDATES, target),
    addSetItems(target.prefixVals, source.prefixVals, MAX_CONST_CANDIDATES, target),
    addConstValItems(target.coercedVals, source.coercedVals, MAX_CONST_CANDIDATES, target),
    addSetItems(target.numVals, source.numVals, MAX_NUM_CANDIDATES, target),
    addSetItems(target.flags, source.flags, 128, target),
    addSetItems(target.specialTags, source.specialTags, MAX_CONST_CANDIDATES, target),
    addSetItems(target.protoRefs, source.protoRefs, 8, target),
    addSetItems(target.deferredIds, source.deferredIds, 8, target),
    addSetItems(target.settlerIds, source.settlerIds, 8, target),
    addSetItems(target.cjsExportMods, source.cjsExportMods, MAX_CJS_MOD_REFS, target),
    addSetItems(target.cjsModuleMods, source.cjsModuleMods, MAX_CJS_MOD_REFS, target),
    addSetItems(target.exportOriginPaths, source.exportOriginPaths, MAX_EXPORT_ORIGIN_PATHS, target),
    mergeBoundCalls(target.boundCalls, source.boundCalls, depth, target, mergeCtx),
    mergeRegexVals(target.regexVals, source.regexVals, target),
    mergeFnNodes(target.fnNodes, source.fnNodes, target),
    mergeFnNodes(target.classNodes, source.classNodes, target),
    mergeBoundFnNodes(target.boundFnNodes, source.boundFnNodes, depth, target, mergeCtx),
  ];
  return results.some(Boolean);
}

function mergeRecIntoWithCtx(target, source, depth, mergeCtx) {
  if (!target || !source || target === source || depth > MAX_REC_STRUCT_DEPTH) return false;
  const ctx = mergeCtx || {
    seen: new Set(),
    srcToTarget: new Map(),
    budget: { count: 0 },
    activeFnEntries: new Map(),
    activeCallEntries: new Map(),
  };
  const pairKey = `${target._id}:${source._id}`;
  if (ctx.seen.has(pairKey)) return false;
  if (ctx.budget.count >= MAX_GRAPH_NODES) {
    if (!target.flags.has(OBJ_FLAG.FOLD_OVERFLOW)) {
      target.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
      return true;
    }
    return false;
  }
  ctx.seen.add(pairKey);
  if (!isFlatLeafRec(source)) ctx.budget.count += 1;
  if (!ctx.srcToTarget.has(source)) ctx.srcToTarget.set(source, target);
  if (target[SAFE_TUPLE_SLOT0_SYM] && !source[SAFE_TUPLE_SLOT0_SYM]) {
    if (
      source.flags.has(OBJ_FLAG.FOLD_OVERFLOW) ||
      source.flags.has(OBJ_FLAG.CALLABLE_OVERFLOW) ||
      source.flags.has(OBJ_FLAG.HAS_UNRESOLVED_VALUE) ||
      Boolean(source.arrOverflow) ||
      (source.arrItems.length > 0 && !isCleanBenignTupleSlot0Item(source) && source.arrItems.some((it) => !isCleanBenignTupleSlot0Item(it)))
    ) {
      delete target[SAFE_TUPLE_SLOT0_SYM];
    }
  } else if (
    source[SAFE_TUPLE_SLOT0_SYM] &&
    !target[SAFE_TUPLE_SLOT0_SYM] &&
    !target.flags.has(OBJ_FLAG.CALLABLE_OVERFLOW) &&
    !target.flags.has(OBJ_FLAG.HAS_UNRESOLVED_VALUE) &&
    (!target.arrOverflow || isEmptyFoldOverflowOnlyRec(target.arrOverflow) || isCleanBenignTupleSlot0Item(target.arrOverflow)) &&
    ((!target.flags.has(OBJ_FLAG.FOLD_OVERFLOW) &&
      target.arrItems.length === 0 &&
      target.constVals.size === 0 &&
      target.objProps.size === 0 &&
      !target.objOverflow) ||
      (target.arrItems.length > 0 && target.arrItems.every(isCleanBenignTupleSlot0Item)) ||
      (target.flags.has(OBJ_FLAG.ARRAY_PROTO) && target.arrItems.length >= 1 && !target.arrOverflow && (() => {
        const s0 = target.arrItems[0];
        return Boolean(
          s0 &&
            s0.constVals.size > 0 &&
            !s0.flags.has(OBJ_FLAG.FOLD_OVERFLOW) &&
            !s0.flags.has(OBJ_FLAG.HAS_UNRESOLVED_VALUE) &&
            !s0.flags.has(OBJ_FLAG.NON_EXACT_STRING) &&
            !s0.flags.has(OBJ_FLAG.DYNAMIC_STRING) &&
            Array.from(s0.constVals).every(isBenignOverflowDropString)
        );
      })()))
  ) {
    target[SAFE_TUPLE_SLOT0_SYM] = true;
  }
  let changed = mergeRecScalarFields(target, source, depth, ctx);
  if (depth < MAX_REC_STRUCT_DEPTH) {
    return mergeRecStructChildren(target, source, depth, ctx) || changed;
  }
  if (hasRecStructChildren(source) && !target.flags.has(OBJ_FLAG.FOLD_OVERFLOW)) {
    target.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
    changed = true;
  }
  return changed;
}

function mergeRecInto(target, source, depth = 0, seen = null, srcToTarget = null, budget = null) {
  if (!target || !source || target === source || depth > MAX_REC_STRUCT_DEPTH) return false;
  return mergeRecIntoWithCtx(target, source, depth, {
    seen: seen || new Set(),
    srcToTarget: srcToTarget || new Map(),
    budget: budget || { count: 0 },
    activeFnEntries: new Map(),
    activeCallEntries: new Map(),
  });
}

let scopeBindingMutationSeq = 0;

function mergeRecIntoMap(map, name, rec) {
  if (!name || isRecEmpty(rec)) return false;
  let existing = map.get(name);
  if (!existing) {
    existing = createEmptyRec();
    map.set(name, existing);
  }
  const changed = mergeRecInto(existing, rec, 0);
  if (changed) scopeBindingMutationSeq += 1;
  return changed;
}

function isSetSubset(sub, sup) {
  if (sub.size === 0) return true;
  if (sub.size > sup.size) return false;
  return sub.isSubsetOf(sup);
}

function isArgRecListSubset(subArgs, supArgs, depth, seen, budget, strict = false) {
  if (subArgs.length !== supArgs.length) return false;
  for (let i = 0; i < subArgs.length; i += 1) {
    if (!isRecSubset(subArgs[i], supArgs[i], depth + 1, seen, budget, strict)) return false;
  }
  return true;
}

function isBoundCallEntrySubset(subBc, supBc, depth, seen, budget, strict = false) {
  if (supBc.tag !== subBc.tag) return false;
  if (Boolean(subBc.thisArg) !== Boolean(supBc.thisArg)) return false;
  const subNodes = Array.isArray(subBc.thisNodes) && subBc.thisNodes.length > 0 ? subBc.thisNodes : subBc.thisNode ? [subBc.thisNode] : [];
  const supNodes = Array.isArray(supBc.thisNodes) && supBc.thisNodes.length > 0 ? supBc.thisNodes : supBc.thisNode ? [supBc.thisNode] : [];
  for (const tn of subNodes) {
    if (!supNodes.includes(tn)) return false;
  }
  if (subBc.thisArg && !isRecSubset(subBc.thisArg, supBc.thisArg, depth + 1, seen, budget, strict)) return false;
  return isArgRecListSubset(subBc.args, supBc.args, depth, seen, budget, strict);
}

function isBoundCallListSubset(subList, supList, depth = 0, seen = null, budget = null, strict = false) {
  if (subList.length === 0) return true;
  if (supList.length === 0) return false;
  return subList.every((subBc) => supList.some((supBc) => isBoundCallEntrySubset(subBc, supBc, depth, seen, budget, strict)));
}

function isBoundFnEntrySubset(subBf, supBf, depth, seen, budget, strict = false) {
  if (supBf.fnNode !== subBf.fnNode) return false;
  if (Boolean(subBf.boundThisRec) !== Boolean(supBf.boundThisRec)) return false;
  if (subBf.boundThisRec && !isRecSubset(subBf.boundThisRec, supBf.boundThisRec, depth + 1, seen, budget, strict)) return false;
  return isArgRecListSubset(subBf.args, supBf.args, depth, seen, budget, strict);
}

function isBoundFnListSubset(subList, supList, depth = 0, seen = null, budget = null, strict = false) {
  if (subList.length === 0) return true;
  if (supList.length === 0) return false;
  return subList.every((subBf) => supList.some((supBf) => isBoundFnEntrySubset(subBf, supBf, depth, seen, budget, strict)));
}

function isRegexListSubset(subList, supList) {
  if (subList.length === 0) return true;
  if (subList.length > supList.length) return false;
  const supKeys = new Set(supList.map((r) => `${r.pattern}/${r.flags}`));
  return subList.every((r) => supKeys.has(`${r.pattern}/${r.flags}`));
}

function isRecChildrenSubset(sub, sup, depth, seen, budget, strict = false) {
  for (const [k, v] of sub.objProps.entries()) {
    if (!sup.objProps.has(k) || !isRecSubset(v, sup.objProps.get(k), depth + 1, seen, budget, strict)) return false;
  }
  if (sub.metaProps && sub.metaProps.size > 0) {
    if (!sup.metaProps) return false;
    for (const [mk, mv] of sub.metaProps.entries()) {
      if (!sup.metaProps.has(mk) || !isRecSubset(mv, sup.metaProps.get(mk), depth + 1, seen, budget, strict)) return false;
    }
  }
  if (!isRecSubset(sub.objOverflow, sup.objOverflow, depth + 1, seen, budget, strict)) return false;
  if (sub.arrItems.length > sup.arrItems.length) return false;
  for (let i = 0; i < sub.arrItems.length; i += 1) {
    if (!isRecSubset(sub.arrItems[i], sup.arrItems[i], depth + 1, seen, budget, strict)) return false;
  }
  return isRecSubset(sub.arrOverflow, sup.arrOverflow, depth + 1, seen, budget, strict);
}

function isRecScalarsSubset(sub, sup) {
  return (
    isSetSubset(sub.constVals, sup.constVals) &&
    isSetSubset(sub.prefixVals, sup.prefixVals) &&
    isSetSubset(sub.coercedVals, sup.coercedVals) &&
    isSetSubset(sub.numVals, sup.numVals) &&
    isSetSubset(sub.flags, sup.flags) &&
    isSetSubset(sub.specialTags, sup.specialTags) &&
    isSetSubset(sub.protoRefs, sup.protoRefs) &&
    isSetSubset(sub.deferredIds, sup.deferredIds) &&
    isSetSubset(sub.settlerIds, sup.settlerIds) &&
    isSetSubset(sub.cjsExportMods, sup.cjsExportMods) &&
    isSetSubset(sub.cjsModuleMods, sup.cjsModuleMods) &&
    isSetSubset(sub.exportOriginPaths, sup.exportOriginPaths) &&
    isRegexListSubset(sub.regexVals, sup.regexVals) &&
    sub.fnNodes.every((fn) => sup.fnNodes.includes(fn)) &&
    sub.classNodes.every((cn) => sup.classNodes.includes(cn))
  );
}

function isRecSubset(sub, sup, depth = 0, seen = null, budget = null, strict = false) {
  if (!sub || sub === sup) return true;
  if (depth > MAX_REC_STRUCT_DEPTH) return !strict;
  if (!sup) return isRecEmpty(sub);
  if (depth === 0 && !seen && isFlatLeafRec(sub)) {
    return isRecScalarsSubset(sub, sup);
  }
  const visited = seen || new Set();
  const pairKey = `${sub._id}:${sup._id}`;
  if (visited.has(pairKey)) return true;
  const tracker = budget || { count: 0 };
  if (tracker.count >= MAX_GRAPH_NODES) return !strict;
  visited.add(pairKey);
  tracker.count += 1;
  if (!isRecScalarsSubset(sub, sup)) return false;
  if (!isBoundCallListSubset(sub.boundCalls, sup.boundCalls, depth, visited, tracker, strict)) return false;
  if (!isBoundFnListSubset(sub.boundFnNodes, sup.boundFnNodes, depth, visited, tracker, strict)) return false;
  if (depth >= MAX_REC_STRUCT_DEPTH) return !strict;
  return isRecChildrenSubset(sub, sup, depth, visited, tracker, strict);
}

/**
 * @param {Map<string, object>} bindings
 * @param {string} name
 * @param {{ flag?: string | null, tag?: string | null }} [opts]
 */
function seedBuiltinBinding(bindings, name, { flag = null, tag = null } = {}) {
  const rec = bindings.get(name) || createEmptyRec();
  if (flag) rec.flags.add(flag);
  if (tag) rec.specialTags.add(tag);
  bindings.set(name, rec);
}

const BUILTIN_PROP_TO_FLAG = new Map([
  ['Reflect', OBJ_FLAG.REFLECT],
  ['String', OBJ_FLAG.STRING],
  ['Array', OBJ_FLAG.ARRAY],
  ['Object', OBJ_FLAG.OBJECT],
  ['JSON', OBJ_FLAG.JSON],
  ['document', OBJ_FLAG.DOCUMENT],
  ['Function', OBJ_FLAG.FUNCTION],
  ['navigator', OBJ_FLAG.NAVIGATOR],
  ['location', OBJ_FLAG.LOCATION],
  ['serviceWorker', OBJ_FLAG.SERVICE_WORKER],
  ['trustedTypes', OBJ_FLAG.PRIVILEGED_WEB_API],
  ['customElements', OBJ_FLAG.PRIVILEGED_WEB_API],
  ['navigation', OBJ_FLAG.PRIVILEGED_WEB_API],
  ['history', OBJ_FLAG.PRIVILEGED_WEB_API],
  ['indexedDB', OBJ_FLAG.PRIVILEGED_WEB_API],
  ['caches', OBJ_FLAG.PRIVILEGED_WEB_API],
  ['cookieStore', OBJ_FLAG.PRIVILEGED_WEB_API],
  ['credentials', OBJ_FLAG.PRIVILEGED_WEB_API],
  ['localStorage', OBJ_FLAG.PRIVILEGED_WEB_API],
  ['sessionStorage', OBJ_FLAG.PRIVILEGED_WEB_API],
  ['speechSynthesis', OBJ_FLAG.PRIVILEGED_WEB_API],
  ['visualViewport', OBJ_FLAG.PRIVILEGED_WEB_API],
  ['performance', OBJ_FLAG.PRIVILEGED_WEB_API],
  ['crypto', OBJ_FLAG.PRIVILEGED_WEB_API],
  ['chrome', OBJ_FLAG.PRIVILEGED_WEB_API],
  ['external', OBJ_FLAG.PRIVILEGED_WEB_API],
  ['Map', OBJ_FLAG.MAP_CTOR],
  ['WeakMap', OBJ_FLAG.MAP_CTOR],
  ['Set', OBJ_FLAG.SET_CTOR],
  ['WeakSet', OBJ_FLAG.SET_CTOR],
  ['Proxy', OBJ_FLAG.PROXY_CTOR],
  ['Promise', OBJ_FLAG.PROMISE_CTOR],
  ['TextDecoder', OBJ_FLAG.TEXT_DECODER_CTOR],
  ['TextEncoder', OBJ_FLAG.TEXT_ENCODER_CTOR],
  ['Atomics', OBJ_FLAG.ATOMICS],
  ['Uint8Array', OBJ_FLAG.UINT8_ARRAY_CTOR],
  ['Int8Array', OBJ_FLAG.UINT8_ARRAY_CTOR],
  ['Uint8ClampedArray', OBJ_FLAG.UINT8_ARRAY_CTOR],
  ['Uint16Array', OBJ_FLAG.UINT16_ARRAY_CTOR],
  ['Int16Array', OBJ_FLAG.UINT16_ARRAY_CTOR],
  ['Uint32Array', OBJ_FLAG.UINT32_ARRAY_CTOR],
  ['Int32Array', OBJ_FLAG.UINT32_ARRAY_CTOR],
  ['Float32Array', OBJ_FLAG.OTHER_TYPED_ARRAY_CTOR],
  ['Float64Array', OBJ_FLAG.OTHER_TYPED_ARRAY_CTOR],
  ['BigInt64Array', OBJ_FLAG.OTHER_TYPED_ARRAY_CTOR],
  ['BigUint64Array', OBJ_FLAG.OTHER_TYPED_ARRAY_CTOR],
  ['DataView', OBJ_FLAG.OTHER_TYPED_ARRAY_CTOR],
  ['URL', OBJ_FLAG.URL_CTOR],
  ['webkitURL', OBJ_FLAG.URL_CTOR],
  ['URLSearchParams', OBJ_FLAG.URL_SEARCH_PARAMS_CTOR],
  ['Blob', OBJ_FLAG.BLOB_CTOR],
  ['File', OBJ_FLAG.FILE_CTOR],
  ['DOMParser', OBJ_FLAG.DOM_PARSER_CTOR],
  ['Range', OBJ_FLAG.DOM_PARSER_CTOR],
  ['Element', OBJ_FLAG.DOM_CTOR],
  ['HTMLElement', OBJ_FLAG.DOM_CTOR],
  ['SVGElement', OBJ_FLAG.DOM_CTOR],
  ['Node', OBJ_FLAG.DOM_CTOR],
  ['ShadowRoot', OBJ_FLAG.DOM_CTOR],
  ['Window', OBJ_FLAG.DOM_CTOR],
  ['Location', OBJ_FLAG.DOM_CTOR],
  ['Navigator', OBJ_FLAG.DOM_CTOR],
  ['ServiceWorkerContainer', OBJ_FLAG.DOM_CTOR],
  ['HTMLIFrameElement', OBJ_FLAG.DOM_CTOR],
  ['HTMLScriptElement', OBJ_FLAG.DOM_CTOR],
  ['HTMLAnchorElement', OBJ_FLAG.DOM_CTOR],
  ['HTMLObjectElement', OBJ_FLAG.DOM_CTOR],
  ['HTMLEmbedElement', OBJ_FLAG.DOM_CTOR],
  ['HTMLFormElement', OBJ_FLAG.DOM_CTOR],
  ['HTMLButtonElement', OBJ_FLAG.DOM_CTOR],
  ['HTMLInputElement', OBJ_FLAG.DOM_CTOR],
  ['Image', OBJ_FLAG.DOM_CTOR],
  ['Audio', OBJ_FLAG.DOM_CTOR],
  ['Option', OBJ_FLAG.DOM_CTOR],
  ['CustomElementRegistry', OBJ_FLAG.DOM_CTOR],
  ['TrustedTypes', OBJ_FLAG.DOM_CTOR],
  ['TrustedTypePolicy', OBJ_FLAG.DOM_CTOR],
  ['TrustedTypePolicyFactory', OBJ_FLAG.DOM_CTOR],
  ['TrustedHTML', OBJ_FLAG.DOM_CTOR],
  ['TrustedScript', OBJ_FLAG.DOM_CTOR],
  ['TrustedScriptURL', OBJ_FLAG.DOM_CTOR],
  ['Event', OBJ_FLAG.DOM_CTOR],
  ['CustomEvent', OBJ_FLAG.DOM_CTOR],
  ['MessageEvent', OBJ_FLAG.DOM_CTOR],
  ['ErrorEvent', OBJ_FLAG.DOM_CTOR],
  ['Iterator', OBJ_FLAG.ITERATOR_CTOR],
  ['Error', OBJ_FLAG.ERROR_CTOR],
  ['TypeError', OBJ_FLAG.ERROR_CTOR],
  ['RangeError', OBJ_FLAG.ERROR_CTOR],
  ['SyntaxError', OBJ_FLAG.ERROR_CTOR],
  ['ReferenceError', OBJ_FLAG.ERROR_CTOR],
  ['Symbol', OBJ_FLAG.SYMBOL],
]);

function seedSharedGlobalBindings(bindings, sharedGlobalRec) {
  for (const g of GLOBAL_OBJ_NAMES) {
    if (sharedGlobalRec) {
      bindings.set(g, sharedGlobalRec);
    } else {
      seedBuiltinBinding(bindings, g, { flag: OBJ_FLAG.GLOBAL });
    }
  }
}

let cachedDefaultBuiltinBindings = null;

function buildBuiltinBindingsMap(sharedGlobalRec) {
  const bindings = new Map();
  seedSharedGlobalBindings(bindings, sharedGlobalRec);
  for (const dc of DOCUMENT_CTOR_NAMES) seedBuiltinBinding(bindings, dc, { flag: OBJ_FLAG.DOCUMENT_CTOR });
  for (const dec of GLOBAL_DECODER_NAMES) seedBuiltinBinding(bindings, dec, { tag: `${TAG_PREFIX.GLOBAL}${dec}` });
  for (const [name, flag] of BUILTIN_PROP_TO_FLAG.entries()) {
    if (name !== 'serviceWorker') seedBuiltinBinding(bindings, name, { flag });
  }
  seedBuiltinBinding(bindings, 'setTimeout', { tag: `${TAG_PREFIX.TIMER}setTimeout` });
  seedBuiltinBinding(bindings, 'setInterval', { tag: `${TAG_PREFIX.TIMER}setInterval` });
  seedBuiltinBinding(bindings, 'eval', { tag: `${TAG_PREFIX.GLOBAL}eval` });
  seedBuiltinBinding(bindings, 'Function', { flag: OBJ_FLAG.FUNCTION, tag: `${TAG_PREFIX.GLOBAL}Function` });
  seedBuiltinBinding(bindings, 'Worker', { tag: `${TAG_PREFIX.GLOBAL}Worker` });
  seedBuiltinBinding(bindings, 'SharedWorker', { tag: `${TAG_PREFIX.GLOBAL}SharedWorker` });
  return bindings;
}

function getBuiltinBindingsTemplate(bundleCtx = null) {
  const sharedGlobalRec = bundleCtx && bundleCtx.sharedGlobalRec ? bundleCtx.sharedGlobalRec : null;
  if (!sharedGlobalRec) {
    if (!cachedDefaultBuiltinBindings) {
      cachedDefaultBuiltinBindings = buildBuiltinBindingsMap(null);
    }
    return cachedDefaultBuiltinBindings;
  }
  if (!bundleCtx._builtinBindings) {
    bundleCtx._builtinBindings = buildBuiltinBindingsMap(sharedGlobalRec);
  }
  return bundleCtx._builtinBindings;
}

function createScannerState(bundleCtx = null) {
  const tpl = getBuiltinBindingsTemplate(bundleCtx);
  const sharedGlobalRec =
    bundleCtx && bundleCtx.sharedGlobalRec
      ? bundleCtx.sharedGlobalRec
      : (() => {
          const g = createEmptyRec();
          g.flags.add(OBJ_FLAG.GLOBAL);
          return g;
        })();
  const bindings = new Map();
  for (const [k, v] of tpl.entries()) {
    if (GLOBAL_OBJ_NAMES.has(k)) bindings.set(k, sharedGlobalRec);
    else bindings.set(k, cloneRec(v, 0));
  }
  return {
    bindings,
    sharedGlobalRec,
    parent: null,
    activeFnCalls: new Set(),
    foldOverflow: false,
    callRetCache: new WeakMap(),
    deferredChannels: bundleCtx && bundleCtx.deferredChannels ? bundleCtx.deferredChannels : new Map(),
    bundleCtx: bundleCtx || null,
    evalScopeInfo: null,
    thisRec: null,
    moduleThisRec: null,
    moduleKey: null,
    memoEpoch: 0,
  };
}

function getBindingRec(state, name) {
  if (!state || typeof name !== 'string') return null;
  let cur = state;
  let root = state;
  while (cur) {
    if (cur.staticScope) {
      const hasB = cur.staticScope.bindings && cur.staticScope.bindings.has(name);
      const hasP = cur.staticScope.paramArgs && cur.staticScope.paramArgs.has(name);
      if (hasB && hasP) {
        const merged = cloneRec(cur.staticScope.bindings.get(name), 0);
        mergeRecInto(merged, cur.staticScope.paramArgs.get(name), 0);
        return merged;
      }
      if (hasB) return cur.staticScope.bindings.get(name) || null;
      if (hasP) return cur.staticScope.paramArgs.get(name) || null;
      if (cur.staticScope.declared && cur.staticScope.declared.has(name)) return null;
    } else if (cur.readOnlyBindings && cur.readOnlyBindings.has(name)) {
      return cur.readOnlyBindings.get(name) || null;
    } else if (cur.bindings && cur.bindings.has(name)) {
      return cur.bindings.get(name) || null;
    } else if (
      (cur.shadowedNames && cur.shadowedNames.has(name)) ||
      (cur.parent && cur.evalScopeInfo && cur.evalScopeInfo.declared && cur.evalScopeInfo.declared.has(name))
    ) {
      return null;
    }
    root = cur;
    cur = cur.parent || null;
  }
  const activeScope = state.evalScopeInfo || null;
  if (
    activeScope &&
    !state._hasStaticScopeChain &&
    (activeScope.kind === SCOPE_KIND.FUNCTION || activeScope.kind === SCOPE_KIND.DEFERRED)
  ) {
    let s = activeScope;
    if (s.declared && s.declared.has(name)) return null;
    s = s.parent;
    while (s) {
      const hasB = s.bindings && s.bindings.has(name);
      const hasP = s.paramArgs && s.paramArgs.has(name);
      if (hasB && hasP) {
        const merged = cloneRec(s.bindings.get(name), 0);
        mergeRecInto(merged, s.paramArgs.get(name), 0);
        return merged;
      }
      if (hasB) return s.bindings.get(name) || null;
      if (hasP) return s.paramArgs.get(name) || null;
      if (s.declared && s.declared.has(name)) return null;
      s = s.parent;
    }
  }
  const sharedGlobal = root && root.bundleCtx ? root.bundleCtx.sharedGlobalRec : null;
  if (sharedGlobal) {
    if (sharedGlobal.objProps.has(name)) return sharedGlobal.objProps.get(name);
    if (sharedGlobal.objOverflow) return sharedGlobal.objOverflow;
    if (sharedGlobal.flags.has(OBJ_FLAG.FOLD_OVERFLOW)) return makeOverflowRec();
  }
  return null;
}

function createChildEvalState(parentState) {
  return {
    bindings: new Map(),
    parent: parentState || null,
    activeFnCalls: parentState && parentState.activeFnCalls ? parentState.activeFnCalls : new Set(),
    foldOverflow: false,
    callRetCache: new WeakMap(),
    deferredChannels: parentState && parentState.deferredChannels ? parentState.deferredChannels : new Map(),
    thisRec: parentState && parentState.thisRec ? parentState.thisRec : null,
    evalScopeInfo: parentState && parentState.evalScopeInfo ? parentState.evalScopeInfo : null,
  };
}

function isLexicalAncestorScope(candidate, target) {
  if (!candidate || !target) return false;
  let cur = target.parent;
  while (cur) {
    if (cur === candidate) return true;
    cur = cur.parent;
  }
  return false;
}

function isThisOwningScopeInfo(scopeInfo) {
  if (!scopeInfo) return false;
  if (scopeInfo.kind === SCOPE_KIND.PROGRAM || scopeInfo.kind === SCOPE_KIND.STATIC_BLOCK || scopeInfo.kind === SCOPE_KIND.DEFERRED) {
    return true;
  }
  return Boolean(scopeInfo.kind === SCOPE_KIND.FUNCTION && scopeInfo.node && scopeInfo.node.type !== 'ArrowFunctionExpression');
}

function findNearestThisOwningScope(scopeInfo) {
  let cur = scopeInfo ? scopeInfo.parent : null;
  while (cur) {
    if (isThisOwningScopeInfo(cur)) return cur;
    cur = cur.parent;
  }
  return null;
}

const ANCESTOR_CHAIN_CACHE = new WeakMap();

function collectAncestorChainOldestFirst(scopeInfo) {
  if (!scopeInfo) return [];
  const cached = ANCESTOR_CHAIN_CACHE.get(scopeInfo);
  if (cached) return cached;
  const chain = [];
  let cur = scopeInfo.parent;
  while (cur) {
    chain.push(cur);
    cur = cur.parent;
  }
  chain.reverse();
  ANCESTOR_CHAIN_CACHE.set(scopeInfo, chain);
  return chain;
}

function resolveArrowLexicalThisRec(fnNode, calleeScopeInfo, filteredFrames, rootState, recvThisRec, capturedBoundThisRec) {
  const thisOwner = findNearestThisOwningScope(calleeScopeInfo);
  if (thisOwner) {
    for (let i = filteredFrames.length - 1; i >= 0; i -= 1) {
      if (filteredFrames[i].evalScopeInfo === thisOwner) {
        return filteredFrames[i].thisRec || null;
      }
    }
    if (thisOwner.kind === SCOPE_KIND.PROGRAM) {
      const bCtx = rootState ? rootState.bundleCtx : null;
      const ownerMod = bCtx && bCtx.nodeOwnerModule ? bCtx.nodeOwnerModule.get(fnNode) : null;
      if (ownerMod && bCtx.moduleInitialExportsRecs && bCtx.moduleInitialExportsRecs.has(ownerMod)) {
        return bCtx.moduleInitialExportsRecs.get(ownerMod);
      }
      if (rootState && rootState.moduleThisRec) return rootState.moduleThisRec;
      return null;
    }
  }
  if (capturedBoundThisRec) return capturedBoundThisRec;
  return recvThisRec || null;
}

function createLexicalCalleeEvalState(fnNode, callerState, recvThisRec = null, capturedBoundThisRec = null) {
  const rootState = getRootEvalState(callerState);
  const bCtx = rootState ? rootState.bundleCtx : null;
  const scopeMap = bCtx && bCtx.sharedScopeByNode ? bCtx.sharedScopeByNode : null;
  const calleeScopeInfo = scopeMap && fnNode ? scopeMap.get(fnNode) || null : null;
  if (!calleeScopeInfo) {
    const child = createChildEvalState(callerState);
    if (fnNode && fnNode.type === 'ArrowFunctionExpression') {
      child.thisRec = capturedBoundThisRec || (callerState ? callerState.thisRec : null) || recvThisRec || null;
    } else if (capturedBoundThisRec || recvThisRec) {
      child.thisRec = capturedBoundThisRec || recvThisRec;
    }
    return child;
  }

  // Build O(1)-allocation read-only static-link chain rooted at builtin globals (no Map copy per callback).
  const baseState = {
    bindings: getBuiltinBindingsTemplate(bCtx),
    parent: null,
    activeFnCalls: callerState && callerState.activeFnCalls ? callerState.activeFnCalls : new Set(),
    foldOverflow: false,
    callRetCache: new WeakMap(),
    deferredChannels:
      callerState && callerState.deferredChannels
        ? callerState.deferredChannels
        : bCtx && bCtx.deferredChannels
          ? bCtx.deferredChannels
          : new Map(),
    bundleCtx: bCtx || null,
    evalScopeInfo: null,
    thisRec: null,
    moduleThisRec: null,
    moduleKey: null,
    overflowSink: rootState || null,
    memoEpoch: 0,
  };
  let staticLink = baseState;
  for (const anc of collectAncestorChainOldestFirst(calleeScopeInfo)) {
    staticLink = { staticScope: anc, parent: staticLink, evalScopeInfo: anc, bundleCtx: bCtx || null };
  }

  // Filter dynamic caller frames to ONLY genuine lexical ancestors of calleeScopeInfo (static link).
  const callerChain = [];
  let cur = callerState;
  while (cur) {
    callerChain.push(cur);
    cur = cur.parent || null;
  }
  callerChain.reverse();
  const filteredFrames = [];
  let linkParent = staticLink;
  for (let i = 0; i < callerChain.length; i += 1) {
    const f = callerChain[i];
    if (!f.evalScopeInfo || !isLexicalAncestorScope(f.evalScopeInfo, calleeScopeInfo)) continue;
    const roFrame = {
      readOnlyBindings: f.bindings || f.readOnlyBindings || null,
      shadowedNames: f.shadowedNames || null,
      parent: linkParent,
      evalScopeInfo: f.evalScopeInfo,
      thisRec: f.thisRec || null,
      bundleCtx: bCtx || null,
    };
    filteredFrames.push(roFrame);
    linkParent = roFrame;
  }

  const childState = createChildEvalState(linkParent);
  childState._hasStaticScopeChain = true;
  childState.evalScopeInfo = calleeScopeInfo;
  childState.activeFnCalls = baseState.activeFnCalls;
  childState.deferredChannels = baseState.deferredChannels;
  if (fnNode.type === 'ArrowFunctionExpression') {
    childState.thisRec = resolveArrowLexicalThisRec(
      fnNode,
      calleeScopeInfo,
      filteredFrames,
      rootState,
      recvThisRec,
      capturedBoundThisRec
    );
  } else {
    childState.thisRec = capturedBoundThisRec || recvThisRec || null;
  }
  return childState;
}

const UNSET_BINDING = Symbol('UNSET_BINDING');

function recordBranchUndo(state, name) {
  const stack = state && state._branchUndoStack;
  if (!stack || stack.length === 0) return;
  const top = stack[stack.length - 1];
  if (!top.has(name)) {
    top.set(name, state.bindings.has(name) ? state.bindings.get(name) : UNSET_BINDING);
  }
}

function seedOuterBranchUndo(state, name, preVal) {
  const stack = state && state._branchUndoStack;
  if (!stack || stack.length === 0) return;
  const top = stack[stack.length - 1];
  if (!top.has(name)) top.set(name, preVal);
}

function restoreBranchUndo(state, undoMap) {
  if (!state || !state.bindings || !undoMap || undoMap.size === 0) return;
  for (const [k, prev] of undoMap.entries()) {
    seedOuterBranchUndo(state, k, prev);
    if (prev === UNSET_BINDING) state.bindings.delete(k);
    else state.bindings.set(k, prev);
  }
  state.callRetCache = new WeakMap();
}

function runBranchingBindings(state, runConsequent, runAlternate) {
  const hasBindings = Boolean(state && state.bindings);
  if (hasBindings && !state._branchUndoStack) state._branchUndoStack = [];
  const consUndo = hasBindings ? new Map() : null;
  if (consUndo) state._branchUndoStack.push(consUndo);
  try {
    runConsequent();
  } finally {
    if (consUndo) state._branchUndoStack.pop();
  }
  if (typeof runAlternate === 'function') {
    const consWrites = consUndo && consUndo.size > 0 ? new Map() : null;
    if (consWrites) {
      for (const k of consUndo.keys()) {
        consWrites.set(k, state.bindings.has(k) ? state.bindings.get(k) : UNSET_BINDING);
      }
      restoreBranchUndo(state, consUndo);
    }
    const altUndo = hasBindings ? new Map() : null;
    if (altUndo) state._branchUndoStack.push(altUndo);
    try {
      runAlternate();
    } finally {
      if (altUndo) state._branchUndoStack.pop();
    }
    if (consWrites) {
      for (const [k, consVal] of consWrites.entries()) {
        if (consVal !== UNSET_BINDING) applyBindingRec(k, consVal, state, true);
      }
    }
    if (altUndo && altUndo.size > 0) {
      for (const [k, preVal] of altUndo.entries()) {
        if ((!consWrites || !consWrites.has(k)) && preVal !== UNSET_BINDING) {
          seedOuterBranchUndo(state, k, preVal);
          applyBindingRec(k, preVal, state, true);
        }
      }
    }
    return;
  }
  if (consUndo && consUndo.size > 0) {
    for (const [k, preVal] of consUndo.entries()) {
      seedOuterBranchUndo(state, k, preVal);
      if (preVal !== UNSET_BINDING) applyBindingRec(k, preVal, state, true);
    }
  }
}

function applyBindingRec(name, rec, state, preserveExisting = false) {
  if (!name || !state || !state.bindings) return;
  if (preserveExisting) {
    if (isRecEmpty(rec)) return;
    const prev = state.bindings.get(name);
    if (!prev) {
      recordBranchUndo(state, name);
      state.bindings.set(name, rec);
      bumpEvalMemoEpoch(state);
      return;
    }
    if (prev === rec || isRecSubset(rec, prev, 0)) return;
    recordBranchUndo(state, name);
    const merged = cloneRec(prev);
    mergeRecInto(merged, rec, 0);
    state.bindings.set(name, merged);
    bumpEvalMemoEpoch(state);
    return;
  }
  if (isRecEmpty(rec)) {
    if (state.bindings.has(name)) {
      recordBranchUndo(state, name);
      state.bindings.delete(name);
      bumpEvalMemoEpoch(state);
    }
  } else {
    if (state.bindings.get(name) !== rec) {
      recordBranchUndo(state, name);
      state.bindings.set(name, rec);
      bumpEvalMemoEpoch(state);
    }
  }
}

function dedupeStrings(arr, limit = MAX_CONST_CANDIDATES, state = null) {
  const out = [];
  const seen = new Set();
  const hardLimit = limit * 4;
  let overflowed = false;
  for (let i = 0; i < arr.length; i += 1) {
    const v = arr[i];
    if (typeof v !== 'string') continue;
    if (v.length > MAX_FOLD_STRING_LEN) {
      overflowed = true;
      continue;
    }
    if (seen.has(v)) continue;
    if (out.length >= limit && !isSinkRelevantConstString(v)) {
      overflowed = true;
      continue;
    }
    if (out.length >= hardLimit) {
      overflowed = true;
      break;
    }
    seen.add(v);
    out.push(v);
  }
  if (overflowed) markFoldOverflow(state);
  return out;
}

function dedupeNumbers(arr, limit = MAX_NUM_CANDIDATES, state = null) {
  const out = [];
  const seen = new Set();
  let overflowed = false;
  for (let i = 0; i < arr.length; i += 1) {
    const v = arr[i];
    if (typeof v !== 'number') continue;
    if (!Number.isFinite(v)) {
      overflowed = true;
      continue;
    }
    if (seen.has(v)) continue;
    if (out.length >= limit) {
      overflowed = true;
      continue;
    }
    seen.add(v);
    out.push(v);
  }
  if (overflowed) markFoldOverflow(state);
  return out;
}

function appendCombinedCandidate(out, seen, val, limit, state) {
  if (val.length > MAX_FOLD_STRING_LEN) {
    markFoldOverflow(state);
    return;
  }
  if (seen.has(val)) return;
  if (out.length >= limit && !isSinkRelevantConstString(val)) {
    markFoldOverflow(state);
    return;
  }
  seen.add(val);
  out.push(val);
}

function combineCandidateLists(leftList, rightList, limit = MAX_CONST_CANDIDATES, state = null) {
  if (!leftList.length || !rightList.length) return [];
  const out = [];
  const seen = new Set();
  const hardLimit = limit * 4;
  for (const left of leftList) {
    for (const right of rightList) {
      if (out.length >= hardLimit) {
        markFoldOverflow(state);
        return out;
      }
      appendCombinedCandidate(out, seen, left + right, limit, state);
    }
  }
  return out;
}

// ============================================================================
// 2. Linear-Time Safe Regex Validator (ReDoS Prevention)
// ============================================================================

const MAX_SAFE_REGEX_BRANCHES = 6;

function parseBraceQuantifier(pattern, pos) {
  const close = pattern.indexOf('}', pos + 1);
  if (close === -1) return null;
  const body = pattern.slice(pos + 1, close);
  const m = /^(\d+)(?:,(\d*))?$/.exec(body);
  if (!m) return null;
  const min = Number.parseInt(m[1], 10);
  const hasComma = m[2] !== undefined;
  let max = min;
  if (hasComma) {
    max = m[2] === '' ? Number.POSITIVE_INFINITY : Number.parseInt(m[2], 10);
  }
  const tooLarge = min > MAX_SAFE_QUANT_REPEAT || (Number.isFinite(max) && max > MAX_SAFE_QUANT_REPEAT);
  const invalidRange = Number.isFinite(max) && max < min;
  return { end: close + 1, repeating: max > 1, optional: min < max, tooLarge: tooLarge || invalidRange };
}

function readRegexQuantifier(pattern, pos) {
  const ch = pattern[pos];
  if (ch === '*' || ch === '+' || ch === '?') {
    const next = pattern[pos + 1] === '?' ? pos + 2 : pos + 1;
    return { end: next, repeating: ch !== '?', optional: ch === '?' || ch === '*', tooLarge: false };
  }
  if (ch === '{') {
    const parsed = parseBraceQuantifier(pattern, pos);
    if (!parsed) return null;
    const end = pattern[parsed.end] === '?' ? parsed.end + 1 : parsed.end;
    return { end, repeating: parsed.repeating, optional: parsed.optional, tooLarge: parsed.tooLarge };
  }
  return null;
}

function skipRegexCharClass(pattern, start) {
  let i = start + 1;
  while (i < pattern.length) {
    if (pattern[i] === '\\' && i + 1 < pattern.length) {
      i += 2;
      continue;
    }
    if (pattern[i] === ']') return i + 1;
    i += 1;
  }
  return -1;
}

function isDangerousRegexEscape(pattern, idx) {
  const next = pattern[idx + 1];
  if (!next) return true;
  if (next >= '1' && next <= '9') return true;
  return next === 'k' && pattern[idx + 2] === '<';
}

function isLookaroundGroupStart(pattern, idx) {
  if (pattern[idx + 1] !== '?') return false;
  const c2 = pattern[idx + 2];
  return c2 === '=' || c2 === '!' || c2 === '<';
}

function applyQuantifierToFrame(frame, quant, budget) {
  if (quant.tooLarge) return false;
  frame.hasQuant = true;
  if (quant.optional) {
    budget.branches += 1;
    if (budget.branches > MAX_SAFE_REGEX_BRANCHES) return false;
  }
  if (quant.repeating) {
    frame.branchRepeats += 1;
    if (frame.branchRepeats > 1) return false;
    if (frame.branchRepeats > frame.maxBranchRepeats) frame.maxBranchRepeats = frame.branchRepeats;
  }
  return true;
}

function handleRegexCloseParen(pattern, idx, stack, budget) {
  if (stack.length <= 1) return -1;
  const closed = stack.pop();
  const parent = stack[stack.length - 1];
  const closedMaxRepeats = Math.max(closed.maxBranchRepeats, closed.branchRepeats);
  const q = readRegexQuantifier(pattern, idx + 1);
  if (q) {
    if (closed.hasQuant || closed.hasAlt || closedMaxRepeats > 0 || !applyQuantifierToFrame(parent, q, budget)) return -1;
    return q.end;
  }
  if (closed.hasQuant) parent.hasQuant = true;
  if (closed.hasAlt) parent.hasAlt = true;
  if (closedMaxRepeats > 0) {
    parent.branchRepeats += closedMaxRepeats;
    if (parent.branchRepeats > 1) return -1;
    if (parent.branchRepeats > parent.maxBranchRepeats) parent.maxBranchRepeats = parent.branchRepeats;
  }
  return idx + 1;
}

function handleRegexOpenParen(pattern, i, stack) {
  if (isLookaroundGroupStart(pattern, i)) return -1;
  stack.push({ hasQuant: false, hasAlt: false, branchRepeats: 0, maxBranchRepeats: 0 });
  return pattern[i + 1] === '?' && pattern[i + 2] === ':' ? i + 3 : i + 1;
}

function handleRegexAlternation(i, frame, budget) {
  frame.hasAlt = true;
  budget.branches += 1;
  if (budget.branches >= MAX_SAFE_REGEX_BRANCHES) return -1;
  if (frame.branchRepeats > frame.maxBranchRepeats) frame.maxBranchRepeats = frame.branchRepeats;
  frame.branchRepeats = 0;
  return i + 1;
}

function stepRegexSafetyToken(pattern, i, stack, budget) {
  const ch = pattern[i];
  const frame = stack[stack.length - 1];
  if (ch === '\\') {
    if (isDangerousRegexEscape(pattern, i)) return -1;
    const next = pattern[i + 1];
    if ((next === 'u' || next === 'p' || next === 'P') && pattern[i + 2] === '{') {
      const closeIdx = pattern.indexOf('}', i + 3);
      if (closeIdx === -1) return -1;
      const body = pattern.slice(i + 3, closeIdx);
      if (next === 'u' && !/^[0-9a-fA-F]{1,6}$/.test(body)) return -1;
      if ((next === 'p' || next === 'P') && !/^[A-Za-z0-9_=]+$/.test(body)) return -1;
      return closeIdx + 1;
    }
    if (next === 'u') {
      if (i + 5 < pattern.length && /^[0-9a-fA-F]{4}$/.test(pattern.slice(i + 2, i + 6))) return i + 6;
    } else if (next === 'x') {
      if (i + 3 < pattern.length && /^[0-9a-fA-F]{2}$/.test(pattern.slice(i + 2, i + 4))) return i + 4;
    }
    return i + 2;
  }
  if (ch === '[') return skipRegexCharClass(pattern, i);
  if (ch === '(') return handleRegexOpenParen(pattern, i, stack);
  if (ch === ')') return handleRegexCloseParen(pattern, i, stack, budget);
  if (ch === '|') return handleRegexAlternation(i, frame, budget);
  const q = readRegexQuantifier(pattern, i);
  if (!q) return i + 1;
  return applyQuantifierToFrame(frame, q, budget) ? q.end : -1;
}

/**
 * Verifies that a regular expression pattern and flags are restricted to linear-time constructs
 * (rejecting nested quantifiers, overlapping alternation repeats, backreferences, lookarounds, and excessive bounds).
 *
 * @param {string} pattern
 * @param {string} flags
 * @returns {boolean}
 */
function isLinearTimeSafeRegex(pattern, flags) {
  if (typeof pattern !== 'string' || pattern.length === 0 || pattern.length > MAX_SAFE_REGEX_LEN) return false;
  if (typeof flags !== 'string' || !/^[dgimsuy]*$/.test(flags)) return false;
  const stack = [{ hasQuant: false, hasAlt: false, branchRepeats: 0, maxBranchRepeats: 0 }];
  const budget = { branches: 0 };
  let i = 0;
  while (i < pattern.length) {
    i = stepRegexSafetyToken(pattern, i, stack, budget);
    if (i < 0) return false;
  }
  return stack.length === 1;
}

// ============================================================================
// 3. Candidate Expansion, Identity Resolution, and Pure Built-in Folding
// ============================================================================

function capExpandedCandidates(merged, state) {
  if (merged.length > MAX_CONST_CANDIDATES) markFoldOverflow(state);
  return merged.slice(0, MAX_CONST_CANDIDATES);
}

function expandAssignmentCandidates(node, depth, state = null) {
  if (node.operator === '=') return expandAstCandidates(node.right, depth + 1, state);
  if (node.operator === '||=' || node.operator === '??=' || node.operator === '&&=') {
    return capExpandedCandidates(
      [...expandAstCandidates(node.left, depth + 1, state), ...expandAstCandidates(node.right, depth + 1, state)],
      state
    );
  }
  return [node];
}

function expandAstCandidates(node, depth = 0, state = null) {
  if (!node || typeof node !== 'object') return [];
  if (depth > MAX_EXPAND_DEPTH) {
    markFoldOverflow(state);
    return [];
  }
  if (node.type === 'ChainExpression' && node.expression) return expandAstCandidates(node.expression, depth + 1, state);
  if (node.type === 'AwaitExpression' && node.argument) return expandAstCandidates(node.argument, depth + 1, state);
  if (node.type === 'SequenceExpression' && Array.isArray(node.expressions) && node.expressions.length > 0) {
    return expandAstCandidates(node.expressions[node.expressions.length - 1], depth + 1, state);
  }
  if (node.type === 'ConditionalExpression') {
    return capExpandedCandidates(
      [...expandAstCandidates(node.consequent, depth + 1, state), ...expandAstCandidates(node.alternate, depth + 1, state)],
      state
    );
  }
  if (node.type === 'LogicalExpression' && (node.operator === '||' || node.operator === '&&' || node.operator === '??')) {
    return capExpandedCandidates(
      [...expandAstCandidates(node.left, depth + 1, state), ...expandAstCandidates(node.right, depth + 1, state)],
      state
    );
  }
  if (node.type === 'AssignmentExpression' && node.right) return expandAssignmentCandidates(node, depth, state);
  return [node];
}

const IN_PLACE_ARR_MUTATION_METHODS = new Set([
  'reverse',
  'sort',
  'push',
  'unshift',
  'splice',
  'fill',
  'pop',
  'shift',
  'copyWithin',
  'set',
]);
const DIRECT_ARR_STR_METHODS = new Set(['join', 'toString', 'at', 'pop', 'shift', 'reduce', 'reduceRight', 'find', 'findLast']);
const DIRECT_ARR_TRANSFORM_METHODS = new Set([
  'reverse',
  'toReversed',
  'sort',
  'toSorted',
  'slice',
  'concat',
  'flat',
  'flatMap',
  'filter',
  'toSpliced',
  'with',
  'map',
]);

const DOM_INTERFACE_CTOR_NAME_RE =
  /^(?:HTML|SVG|MathML|XML|DOM|CSS|Shadow|Document|Element|Node|CharacterData|Event(?:Target|Source)?|CustomEvent|Message(?:Event|Channel|Port)|BroadcastChannel|WebSocket|FileReader|XMLHttpRequest|ErrorEvent|CustomElement|Trusted(?:Type|HTML|Script)|Image|Audio|Option|Range|Text|Comment|Attr|TreeWalker|NodeIterator|Window|Location|Navigator|Navigation|History|ServiceWorker|Worker|CookieStore|Clipboard|Notification|Cache|IDB|RTC|ReadableStream|WritableStream|TransformStream|Storage|Crypto|SubtleCrypto)[A-Za-z0-9]*$/;

function addBuiltinPropFlags(prop, out) {
  if (GLOBAL_OBJ_NAMES.has(prop)) out.add(OBJ_FLAG.GLOBAL);
  else if (DOCUMENT_CTOR_NAMES.has(prop)) out.add(OBJ_FLAG.DOCUMENT_CTOR);
  else if (BUILTIN_PROP_TO_FLAG.has(prop)) out.add(BUILTIN_PROP_TO_FLAG.get(prop));
  else if (typeof prop === 'string' && DOM_INTERFACE_CTOR_NAME_RE.test(prop)) out.add(OBJ_FLAG.DOM_CTOR);
}

function addProtoFlagsFromBase(baseFlags, out) {
  if (baseFlags.has(OBJ_FLAG.DOCUMENT_CTOR)) out.add(OBJ_FLAG.DOCUMENT);
  if (baseFlags.has(OBJ_FLAG.STRING)) out.add(OBJ_FLAG.STRING_PROTO);
  if (baseFlags.has(OBJ_FLAG.ARRAY)) out.add(OBJ_FLAG.ARRAY_PROTO);
  if (baseFlags.has(OBJ_FLAG.FUNCTION)) out.add(OBJ_FLAG.FUNCTION_PROTO);
  if (baseFlags.has(OBJ_FLAG.OBJECT)) out.add(OBJ_FLAG.OBJECT_PROTO);
  if (baseFlags.has(OBJ_FLAG.MAP_CTOR)) out.add(OBJ_FLAG.MAP_PROTO);
  if (baseFlags.has(OBJ_FLAG.SET_CTOR)) out.add(OBJ_FLAG.SET_PROTO);
  if (baseFlags.has(OBJ_FLAG.PROMISE_CTOR)) out.add(OBJ_FLAG.PROMISE_PROTO);
  if (
    baseFlags.has(OBJ_FLAG.UINT8_ARRAY_CTOR) ||
    baseFlags.has(OBJ_FLAG.UINT16_ARRAY_CTOR) ||
    baseFlags.has(OBJ_FLAG.UINT32_ARRAY_CTOR) ||
    baseFlags.has(OBJ_FLAG.OTHER_TYPED_ARRAY_CTOR)
  ) {
    out.add(OBJ_FLAG.TYPED_ARRAY_PROTO);
  }
  if (baseFlags.has(OBJ_FLAG.DOM_CTOR) || baseFlags.has(OBJ_FLAG.DOM_PARSER_CTOR) || baseFlags.has(OBJ_FLAG.GLOBAL)) {
    out.add(OBJ_FLAG.DOM_PROTO);
  }
}

function collectMemberObjectFlags(memberNode, state, out, depth) {
  const props = extractMemberPropertyCandidates(memberNode, state);
  for (const p of props) addBuiltinPropFlags(p, out);
  const baseFlags = collectObjectFlags(memberNode.object, state, depth + 1);
  if (props.includes('prototype')) {
    out.add(OBJ_FLAG.PROTO_OBJ);
    addProtoFlagsFromBase(baseFlags, out);
  }
  if (props.includes('__proto__')) {
    out.add(OBJ_FLAG.PROTO_OBJ);
    collectGetPrototypeOfFlags(memberNode.object, state, out, depth + 1);
  }
  const isDocOrEl = baseFlags.has(OBJ_FLAG.DOCUMENT) || baseFlags.has(OBJ_FLAG.DOM_EL);
  const isEvent = baseFlags.has(OBJ_FLAG.DOM_EVENT);
  if ((isDocOrEl || isEvent) && props.some((p) => DOM_EL_PRODUCER_PROPS.has(p))) {
    out.add(OBJ_FLAG.DOM_EL);
  }
  if (baseFlags.has(OBJ_FLAG.GLOBAL) && props.includes('frameElement')) {
    out.add(OBJ_FLAG.DOM_EL);
  }
  if (isDocOrEl && props.some((p) => p === 'ownerDocument' || p === 'contentDocument' || p === 'implementation')) {
    out.add(OBJ_FLAG.DOCUMENT);
  }
  if ((isDocOrEl || isEvent || baseFlags.has(OBJ_FLAG.GLOBAL)) && props.some((p) => GLOBAL_PRODUCER_PROPS.has(p))) {
    out.add(OBJ_FLAG.GLOBAL);
  }
  if (isDocOrEl && props.some((p) => DOM_EL_LIST_PRODUCER_PROPS.has(p))) {
    out.add(OBJ_FLAG.DOM_EL_LIST);
  }
  if (baseFlags.has(OBJ_FLAG.DOM_EL_LIST)) {
    out.add(OBJ_FLAG.DOM_EL);
  }
  const subRec = evalMemberAccessRec(memberNode, state, depth + 1);
  if (subRec) {
    for (const f of subRec.flags) out.add(f);
  }
}

const CTOR_FLAG_TO_INSTANCE_FLAG = [
  [OBJ_FLAG.TEXT_DECODER_CTOR, OBJ_FLAG.TEXT_DECODER],
  [OBJ_FLAG.TEXT_ENCODER_CTOR, OBJ_FLAG.TEXT_ENCODER],
  [OBJ_FLAG.MAP_CTOR, OBJ_FLAG.MAP_INSTANCE],
  [OBJ_FLAG.SET_CTOR, OBJ_FLAG.SET_INSTANCE],
  [OBJ_FLAG.UINT8_ARRAY_CTOR, OBJ_FLAG.BYTE_ARRAY],
  [OBJ_FLAG.UINT16_ARRAY_CTOR, OBJ_FLAG.BYTE_ARRAY],
  [OBJ_FLAG.UINT32_ARRAY_CTOR, OBJ_FLAG.BYTE_ARRAY],
  [OBJ_FLAG.OTHER_TYPED_ARRAY_CTOR, OBJ_FLAG.BYTE_ARRAY],
  [OBJ_FLAG.DOM_PARSER_CTOR, OBJ_FLAG.DOM_EL],
  [OBJ_FLAG.DOM_CTOR, OBJ_FLAG.DOM_EL],
  [OBJ_FLAG.BLOB_CTOR, OBJ_FLAG.BLOB_INSTANCE],
  [OBJ_FLAG.FILE_CTOR, OBJ_FLAG.BLOB_INSTANCE],
];

const CTOR_FUNCTION_PROTO_FLAGS = [
  OBJ_FLAG.FUNCTION,
  OBJ_FLAG.FUNCTION_PROTO,
  OBJ_FLAG.DOM_CTOR,
  OBJ_FLAG.DOCUMENT_CTOR,
  OBJ_FLAG.DOM_PARSER_CTOR,
  OBJ_FLAG.OBJECT,
  OBJ_FLAG.STRING,
  OBJ_FLAG.ARRAY,
  OBJ_FLAG.MAP_CTOR,
  OBJ_FLAG.SET_CTOR,
  OBJ_FLAG.URL_CTOR,
  OBJ_FLAG.PROXY_CTOR,
  OBJ_FLAG.PROMISE_CTOR,
];

const DOM_INSTANCE_PROTO_FLAGS = [
  OBJ_FLAG.DOM_EL,
  OBJ_FLAG.DOM_EL_LIST,
  OBJ_FLAG.DOM_EVENT,
  OBJ_FLAG.DOCUMENT,
  OBJ_FLAG.DOM_PROTO,
  OBJ_FLAG.DOM_CTOR,
  OBJ_FLAG.DOCUMENT_CTOR,
  OBJ_FLAG.DOM_PARSER_CTOR,
  OBJ_FLAG.GLOBAL,
  OBJ_FLAG.LOCATION,
  OBJ_FLAG.NAVIGATOR,
  OBJ_FLAG.SERVICE_WORKER,
  OBJ_FLAG.PRIVILEGED_WEB_API,
];

function collectGetPrototypeOfFlags(targetArg, state, out, depth) {
  if (!targetArg) return;
  const cands = expandAstCandidates(targetArg, 0, state);
  if (cands.some((c) => AST_FUNCTION_TYPES.has(c.type))) {
    out.add(OBJ_FLAG.FUNCTION_PROTO);
  }
  const argFlags = collectObjectFlags(targetArg, state, depth + 1);
  if (CTOR_FUNCTION_PROTO_FLAGS.some((f) => argFlags.has(f))) out.add(OBJ_FLAG.FUNCTION_PROTO);
  if (DOM_INSTANCE_PROTO_FLAGS.some((f) => argFlags.has(f))) out.add(OBJ_FLAG.DOM_PROTO);
  if (argFlags.has(OBJ_FLAG.TYPED_ARRAY_PROTO) || argFlags.has(OBJ_FLAG.BYTE_ARRAY)) {
    out.add(OBJ_FLAG.TYPED_ARRAY_PROTO);
  }
  if (
    argFlags.has(OBJ_FLAG.UINT8_ARRAY_CTOR) ||
    argFlags.has(OBJ_FLAG.UINT16_ARRAY_CTOR) ||
    argFlags.has(OBJ_FLAG.UINT32_ARRAY_CTOR) ||
    argFlags.has(OBJ_FLAG.OTHER_TYPED_ARRAY_CTOR)
  ) {
    out.add(OBJ_FLAG.OTHER_TYPED_ARRAY_CTOR);
  }
  if (argFlags.has(OBJ_FLAG.ARRAY_PROTO) || cands.some((c) => c.type === 'ArrayExpression')) {
    out.add(OBJ_FLAG.ARRAY_PROTO);
  }
  const argRec = extractAstRhsRec(targetArg, state, depth + 1);
  if (argRec && (argRec.fnNodes.length > 0 || argRec.boundFnNodes.length > 0)) {
    out.add(OBJ_FLAG.FUNCTION_PROTO);
  }
  if (out.size === 0) out.add(OBJ_FLAG.OBJECT_PROTO);
}

function collectDomCallFlags(props, baseFlags, out) {
  const isDocOrEl = baseFlags.has(OBJ_FLAG.DOCUMENT) || baseFlags.has(OBJ_FLAG.DOM_EL);
  if (isDocOrEl && props.some((p) => DOM_EL_PRODUCER_CALLS.has(p))) {
    out.add(OBJ_FLAG.DOM_EL);
  }
  if (isDocOrEl && props.some((p) => p === 'createHTMLDocument' || p === 'createDocument' || p === 'parseFromString')) {
    out.add(OBJ_FLAG.DOCUMENT);
    out.add(OBJ_FLAG.DOM_EL);
  }
  if (isDocOrEl && props.some((p) => DOM_EL_LIST_PRODUCER_CALLS.has(p))) {
    out.add(OBJ_FLAG.DOM_EL_LIST);
  }
  if (baseFlags.has(OBJ_FLAG.DOM_EL_LIST) && (props.includes('item') || props.includes('at') || props.includes('namedItem'))) {
    out.add(OBJ_FLAG.DOM_EL);
  }
  if (baseFlags.has(OBJ_FLAG.DOM_EVENT) && props.includes('composedPath')) {
    out.add(OBJ_FLAG.DOM_EL_LIST);
  }
}

function collectCallExprObjectFlags(node, state, out, depth) {
  const callee = node.callee;
  if (!callee) return;
  const args = Array.isArray(node.arguments) ? node.arguments : [];
  if (callee.type === 'MemberExpression') {
    const props = extractMemberPropertyCandidates(callee, state);
    const baseFlags = collectObjectFlags(callee.object, state, depth + 1);
    collectDomCallFlags(props, baseFlags, out);
    if (baseFlags.has(OBJ_FLAG.MAP_INSTANCE) && props.includes('get') && args.length > 0) {
      const tmp = createEmptyRec();
      applyMapGetToRec(tmp, extractAstRhsRec(callee.object, state, depth + 1), args[0], state, depth + 1);
      for (const f of tmp.flags) out.add(f);
    }
  }
  const calleeTags = resolveAstSpecialFnTags(callee, state, depth + 1);
  if ((calleeTags.includes(SPECIAL_TAG.OBJECT_GET_PROTO) || calleeTags.includes(SPECIAL_TAG.REFLECT_GET_PROTO)) && args[0]) {
    out.add(OBJ_FLAG.PROTO_OBJ);
    collectGetPrototypeOfFlags(args[0], state, out, depth);
  }
  if ((calleeTags.includes(SPECIAL_TAG.OBJECT_SET_PROTO) || calleeTags.includes(SPECIAL_TAG.OBJECT_CREATE)) && args.length > 0) {
    for (let i = 0; i < Math.min(args.length, 2); i += 1) {
      if (args[i]) {
        for (const f of collectObjectFlags(args[i], state, depth + 1)) out.add(f);
      }
    }
  }
  if (calleeTags.includes(SPECIAL_TAG.OBJECT_ASSIGN)) {
    for (const arg of args) {
      if (!arg) continue;
      for (const f of collectObjectFlags(arg, state, depth + 1)) out.add(f);
    }
  }
  if (calleeTags.includes(SPECIAL_TAG.REFLECT_GET) && args.length >= 2) {
    const tmp = createEmptyRec();
    populateReflectGetHelperFlags(tmp, args, state, depth + 1);
    for (const f of tmp.flags) out.add(f);
  }
  if (calleeTags.includes(SPECIAL_TAG.REFLECT_CONSTRUCT) && args[0]) {
    const ctorFlags = collectObjectFlags(args[0], state, depth + 1);
    for (const [ctorFlag, instFlag] of CTOR_FLAG_TO_INSTANCE_FLAG) {
      if (ctorFlags.has(ctorFlag)) out.add(instFlag);
    }
  }
}

function collectNewExprObjectFlags(node, state, out, depth) {
  const calleeFlags = collectObjectFlags(node.callee, state, depth + 1);
  for (const [ctorFlag, instFlag] of CTOR_FLAG_TO_INSTANCE_FLAG) {
    if (calleeFlags.has(ctorFlag)) out.add(instFlag);
  }
}

function runWithTransientMemoSlot(slotName, node, state, maxDepth, depth, cloneVal, computeFn) {
  if (!state || typeof state !== 'object') {
    return computeFn();
  }
  const rootState = getRootEvalState(state);
  const curEpoch = rootState ? rootState.memoEpoch || 0 : 0;
  let store = state._evalMemo;
  if (!store || store.epoch !== curEpoch) {
    store = { epoch: curEpoch, slots: Object.create(null) };
    state._evalMemo = store;
  }
  let memo = store.slots[slotName];
  if (!memo) {
    memo = new WeakMap();
    store.slots[slotName] = memo;
  }
  if (memo.has(node)) {
    const hit = memo.get(node);
    if (hit.depth <= depth) {
      if (hit.overflow) markFoldOverflow(state);
      return cloneVal(hit.val);
    }
  }
  const prevOverflow = rootState ? rootState.foldOverflow : false;
  if (rootState) rootState.foldOverflow = false;
  const val = computeFn();
  const localOverflow = rootState ? rootState.foldOverflow : false;
  if (rootState) rootState.foldOverflow = prevOverflow || localOverflow;
  if (
    node.type !== 'AssignmentExpression' &&
    (!rootState || (rootState.memoEpoch || 0) === curEpoch)
  ) {
    const prev = memo.get(node);
    if (!prev || depth < prev.depth) {
      memo.set(node, { val: cloneVal(val), overflow: localOverflow, depth });
    }
  }
  return val;
}

function collectObjectFlags(node, state, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 10) return new Set();
  return runWithTransientMemoSlot(MEMO_SLOT.FLAGS, node, state, 10, depth, (s) => new Set(s), () => {
    const out = new Set();
    for (const c of expandAstCandidates(node, 0, state)) {
      if (c.type === 'Identifier') {
        const rec = getBindingRec(state, c.name);
        if (rec) addSetItems(out, rec.flags, 64);
        else if (DOM_INTERFACE_CTOR_NAME_RE.test(c.name)) out.add(OBJ_FLAG.DOM_CTOR);
      } else if (c.type === 'MemberExpression') {
        collectMemberObjectFlags(c, state, out, depth);
      } else if (c.type === 'NewExpression') {
        collectNewExprObjectFlags(c, state, out, depth);
      } else if (c.type === 'ArrayExpression') {
        out.add(OBJ_FLAG.ARRAY_PROTO);
      } else if (c.type === 'ObjectExpression') {
        out.add(OBJ_FLAG.PLAIN_OBJECT);
      } else if (c.type === 'CallExpression') {
        collectCallExprObjectFlags(c, state, out, depth);
      }
    }
    return out;
  });
}

function isStringCtorNode(node, state) {
  return collectObjectFlags(node, state).has(OBJ_FLAG.STRING);
}
function isDocumentNode(node, state) {
  return collectObjectFlags(node, state).has(OBJ_FLAG.DOCUMENT);
}

const TYPED_ARRAY_MUTATION_METHODS = new Set(['set', 'reverse', 'sort', 'fill', 'copyWithin']);
const TYPED_ARRAY_ALIAS_METHODS = new Set([...TYPED_ARRAY_MUTATION_METHODS, 'subarray']);

const PROTO_FLAG_TAG_RULES = [
  [OBJ_FLAG.OBJECT_PROTO, new Set(['__defineGetter__', '__defineSetter__', '__lookupGetter__', '__lookupSetter__']), TAG_PREFIX.OBJECT],
  [OBJ_FLAG.MAP_PROTO, new Set(['set', 'get', 'forEach', 'delete', 'clear']), TAG_PREFIX.MAP_PROTO],
  [OBJ_FLAG.MAP_INSTANCE, new Set(['set', 'get', 'forEach', 'delete', 'clear']), TAG_PREFIX.MAP_PROTO],
  [OBJ_FLAG.SET_PROTO, new Set(['add', 'forEach', 'delete', 'clear']), TAG_PREFIX.SET_PROTO],
  [OBJ_FLAG.SET_INSTANCE, new Set(['add', 'forEach', 'delete', 'clear']), TAG_PREFIX.SET_PROTO],
  [OBJ_FLAG.PROMISE_PROTO, new Set(['then', 'catch', 'finally']), TAG_PREFIX.PROMISE],
  [OBJ_FLAG.PROMISE_INSTANCE, new Set(['then', 'catch', 'finally']), TAG_PREFIX.PROMISE],
  [OBJ_FLAG.TYPED_ARRAY_PROTO, TYPED_ARRAY_ALIAS_METHODS, TAG_PREFIX.TYPED_ARRAY_PROTO],
  [OBJ_FLAG.BYTE_ARRAY, TYPED_ARRAY_ALIAS_METHODS, TAG_PREFIX.TYPED_ARRAY_PROTO],
  [OBJ_FLAG.TEXT_ENCODER, new Set(['encodeInto']), TAG_PREFIX.TEXT_ENCODER],
  [OBJ_FLAG.ATOMICS, ATOMICS_MUTATION_METHODS, TAG_PREFIX.ATOMICS],
];

function collectProtoMemberTag(prop, objFlags, isLitStrProto, isLitArrProto, isMetaReceiver, out) {
  const hasFlags = objFlags.size > 0;
  if ((isLitStrProto || (hasFlags && objFlags.has(OBJ_FLAG.STRING_PROTO))) && STR_PROTO_METHODS.has(prop)) {
    out.push(`${TAG_PREFIX.STR_PROTO}${prop}`);
  }
  if ((isLitArrProto || (hasFlags && objFlags.has(OBJ_FLAG.ARRAY_PROTO))) && ARR_PROTO_METHODS.has(prop)) {
    out.push(`${TAG_PREFIX.ARR_PROTO}${prop}`);
  }
  if ((isMetaReceiver || (hasFlags && objFlags.has(OBJ_FLAG.FUNCTION_PROTO))) && META_CALL_NAMES.has(prop)) {
    out.push(`${TAG_PREFIX.META}${prop}`);
  }
  if (hasFlags) {
    for (const [flag, methods, prefix] of PROTO_FLAG_TAG_RULES) {
      if (objFlags.has(flag) && methods.has(prop)) out.push(`${prefix}${prop}`);
    }
  }
}

const JSON_SPECIAL_METHODS = new Set(['parse', 'stringify']);
const SERVICE_WORKER_METHODS = new Set(['register']);
const MAP_STATIC_METHODS = new Set(['groupBy']);
const PROMISE_STATIC_METHODS = new Set(['try', 'resolve', 'reject', 'all', 'allSettled', 'race', 'any', 'withResolvers']);
const FLAG_MEMBER_TAG_RULES = [
  [OBJ_FLAG.STRING, STRING_SPECIAL_METHODS, TAG_PREFIX.STRING],
  [OBJ_FLAG.ARRAY, ARRAY_SPECIAL_METHODS, TAG_PREFIX.ARRAY],
  [OBJ_FLAG.MAP_CTOR, MAP_STATIC_METHODS, TAG_PREFIX.MAP_CTOR],
  [OBJ_FLAG.PROMISE_CTOR, PROMISE_STATIC_METHODS, TAG_PREFIX.PROMISE],
  [OBJ_FLAG.REFLECT, REFLECT_DANGEROUS_METHODS, TAG_PREFIX.REFLECT],
  [OBJ_FLAG.OBJECT, OBJECT_SPECIAL_METHODS, TAG_PREFIX.OBJECT],
  [OBJ_FLAG.JSON, JSON_SPECIAL_METHODS, TAG_PREFIX.JSON],
  [OBJ_FLAG.DOCUMENT, FORBIDDEN_DOC_METHODS, TAG_PREFIX.DOCUMENT],
  [OBJ_FLAG.LOCATION, LOCATION_NAV_METHODS, TAG_PREFIX.LOCATION],
  [OBJ_FLAG.SERVICE_WORKER, SERVICE_WORKER_METHODS, TAG_PREFIX.SERVICE_WORKER],
  [OBJ_FLAG.URL_CTOR, new Set(['createObjectURL', 'parse']), TAG_PREFIX.URL],
  [OBJ_FLAG.PROXY_CTOR, new Set(['revocable']), TAG_PREFIX.PROXY],
];

const LEGACY_ACCESSOR_NAMES = new Set(['__defineGetter__', '__defineSetter__', '__lookupGetter__', '__lookupSetter__']);

function isGlobalTaggedProp(prop) {
  return GLOBAL_DECODER_NAMES.has(prop) || FORBIDDEN_CALL_NAMES.has(prop) || FORBIDDEN_WORKER_NAMES.has(prop) || prop === 'open';
}

function collectMemberTagForProp(prop, objFlags, isLitStrProto, isLitArrProto, isMetaReceiver, out) {
  const hasFlags = objFlags.size > 0;
  if (hasFlags) {
    for (const [flag, methods, prefix] of FLAG_MEMBER_TAG_RULES) {
      if (objFlags.has(flag) && methods.has(prop)) out.push(`${prefix}${prop}`);
    }
  }
  if (DOM_CALL_METHODS.has(prop)) out.push(`${TAG_PREFIX.DOM}${prop}`);
  if (TIMER_CALL_NAMES.has(prop)) out.push(`${TAG_PREFIX.TIMER}${prop}`);
  if (LEGACY_ACCESSOR_NAMES.has(prop)) out.push(`${TAG_PREFIX.OBJECT}${prop}`);
  if (hasFlags && objFlags.has(OBJ_FLAG.GLOBAL) && isGlobalTaggedProp(prop)) out.push(`${TAG_PREFIX.GLOBAL}${prop}`);
  if (hasFlags && objFlags.has(OBJ_FLAG.SYMBOL) && Object.hasOwn(WELL_KNOWN_SYMBOL_KEY_MAP, prop)) {
    out.push(`${TAG_PREFIX.WELL_KNOWN_SYM}${WELL_KNOWN_SYMBOL_KEY_MAP[prop]}`);
  }
  collectProtoMemberTag(prop, objFlags, isLitStrProto, isLitArrProto, isMetaReceiver, out);
}

function isFunctionMetaReceiver(obj, state, depth) {
  if (depth >= 6) return false;
  for (const c of expandAstCandidates(obj, 0, state)) {
    if (AST_FUNCTION_TYPES.has(c.type)) return true;
    if (c.type === 'Identifier') {
      const rec = getBindingRec(state, c.name);
      if (rec && rec.specialTags) {
        for (const t of rec.specialTags) {
          if (!t.startsWith(TAG_PREFIX.WELL_KNOWN_SYM)) return true;
        }
      }
    } else if (c.type === 'MemberExpression') {
      const props = extractMemberPropertyCandidates(c, state);
      if (props.some((p) => META_CALL_NAMES.has(p))) return true;
      if (resolveMemberSpecialTags(c, state, depth + 1, false).some((t) => !t.startsWith(TAG_PREFIX.WELL_KNOWN_SYM))) {
        return true;
      }
    }
  }
  return false;
}

function resolveMemberSpecialTags(memberNode, state, depth = 0, allowMetaCheck = true) {
  const props = extractMemberPropertyCandidates(memberNode, state);
  const obj = memberNode.object;
  const out = [];
  if (props.length > 0) {
    const objFlags = collectObjectFlags(obj, state, 0);
    const isLitStrProto = obj.type === 'Literal' && typeof obj.value === 'string';
    const isLitArrProto = obj.type === 'ArrayExpression';
    const hasMetaProp = props.some((p) => META_CALL_NAMES.has(p));
    const isMetaReceiver = allowMetaCheck && hasMetaProp && isFunctionMetaReceiver(obj, state, depth);
    for (const prop of props) collectMemberTagForProp(prop, objFlags, isLitStrProto, isLitArrProto, isMetaReceiver, out);
  }
  if (allowMetaCheck) {
    const subRec = evalMemberAccessRec(memberNode, state, 0);
    if (subRec) out.push(...subRec.specialTags);
  }
  return dedupeStrings(out, MAX_CONST_CANDIDATES, state);
}

function resolveAstSpecialFnTags(node, state, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 10) return [];
  const out = [];
  for (const c of expandAstCandidates(node, 0, state)) {
    if (c.type === 'Identifier') {
      const rec = getBindingRec(state, c.name);
      if (rec) out.push(...rec.specialTags);
    } else if (c.type === 'MemberExpression') {
      out.push(...resolveMemberSpecialTags(c, state, depth + 1));
    } else if (c.type === 'CallExpression' && depth <= 6 && state) {
      const callRec = extractAstRhsRec(c, state, depth + 1);
      if (callRec) out.push(...callRec.specialTags);
    }
  }
  return dedupeStrings(out, MAX_CONST_CANDIDATES, state);
}

function pushBoundTargetsForRecOrNode(targetRec, targetNode, thisArgRec, bindArgRecs, state, depth, out, thisNode = null, bindArgNodes = []) {
  const safeArgNodes = Array.isArray(bindArgNodes) ? bindArgNodes.slice() : [];
  const tags = targetNode ? resolveAstSpecialFnTags(targetNode, state, depth + 1) : targetRec ? Array.from(targetRec.specialTags) : [];
  for (const tag of tags) {
    out.push({
      tag,
      thisArg: thisArgRec,
      thisNode: thisNode || null,
      thisNodes: thisNode ? [thisNode] : [],
      argNodes: safeArgNodes,
      args: bindArgRecs,
    });
  }
  const bcs = targetNode ? resolveAstBoundCalls(targetNode, state, depth + 1) : targetRec ? targetRec.boundCalls : [];
  for (const nb of bcs) {
    const mergedThisNodes = Array.isArray(nb.thisNodes) && nb.thisNodes.length > 0 ? nb.thisNodes.slice() : nb.thisNode ? [nb.thisNode] : [];
    if (thisNode && !mergedThisNodes.includes(thisNode)) mergedThisNodes.push(thisNode);
    out.push({
      tag: nb.tag,
      thisArg: nb.thisArg || thisArgRec,
      thisNode: nb.thisNode || thisNode || null,
      thisNodes: mergedThisNodes,
      argNodes: (Array.isArray(nb.argNodes) ? nb.argNodes : []).concat(safeArgNodes),
      args: nb.args.concat(bindArgRecs),
    });
  }
}

function pushBoundTargetsForNode(targetNode, thisArgRec, bindArgRecs, state, depth, out, thisNode = null, bindArgNodes = []) {
  if (!targetNode) return;
  pushBoundTargetsForRecOrNode(null, targetNode, thisArgRec, bindArgRecs, state, depth, out, thisNode, bindArgNodes);
}

function expandMetaOpArgs(rawArgs, skipCount, state, depth) {
  const safeArgs = Array.isArray(rawArgs) ? rawArgs : [];
  const hasSpread = safeArgs.some((a) => a && a.type === 'SpreadElement');
  if (!hasSpread) {
    const leading = [];
    for (let i = 0; i < skipCount; i += 1) {
      leading.push(safeArgs[i] ? evalIsolatedArgRec(safeArgs[i], state, depth + 1) : null);
    }
    return {
      leading,
      rest: expandCallArgRecsBestEffort(safeArgs.slice(skipCount), state, depth + 1),
      overflow: false,
      leadingNodes: safeArgs.slice(0, skipCount),
      restNodes: safeArgs.slice(skipCount),
      hasSpread: false,
    };
  }
  const expanded = expandCallArgRecs(safeArgs, state, depth + 1);
  if (!expanded) {
    markFoldOverflow(state);
    const ov = makeOverflowRec();
    return {
      leading: Array.from({ length: skipCount }, () => ov),
      rest: [ov],
      overflow: true,
      leadingNodes: [],
      restNodes: [],
      hasSpread: true,
    };
  }
  const leading = [];
  for (let i = 0; i < skipCount; i += 1) leading.push(expanded[i] || null);
  const rest = expanded.slice(skipCount);
  if (expanded[CALL_ARGS_OVERFLOW_SYM]) rest[CALL_ARGS_OVERFLOW_SYM] = expanded[CALL_ARGS_OVERFLOW_SYM];
  return {
    leading,
    rest,
    overflow: false,
    leadingNodes: [],
    restNodes: [],
    hasSpread: true,
  };
}

function collectMetaBindViaCallOrApply(cc, props, rawArgs, state, depth, out) {
  if (!resolveAstSpecialFnTags(cc.object, state, depth + 1).includes(SPECIAL_TAG.META_BIND)) return;
  const hasSpread = rawArgs.some((a) => a && a.type === 'SpreadElement');
  if (props.includes('apply')) {
    if (hasSpread) {
      const exp = expandMetaOpArgs(rawArgs, 2, state, depth);
      const targetRec = exp.leading[0];
      const arrRec = exp.leading[1];
      const applied = arrRec && arrRec.arrItems.length > 0 ? arrRec.arrItems : exp.overflow ? [makeOverflowRec()] : [];
      if (exp.overflow || (arrRec && arrRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW))) markFoldOverflow(state);
      if (targetRec) pushBoundTargetsForRecOrNode(targetRec, null, applied[0] || null, applied.slice(1), state, depth, out, null, []);
      if (
        exp.overflow &&
        out.length < MAX_BOUND_CALLS &&
        (!rawArgs[0] ||
          rawArgs[0].type === 'SpreadElement' ||
          !targetRec ||
          (targetRec.specialTags.size === 0 && targetRec.boundCalls.length === 0))
      ) {
        const ov = makeOverflowRec();
        out.push({
          tag: INTERNAL_SENTINEL_KEYS.BOUND_OVERFLOW_CALL,
          thisArg: ov,
          thisNode: null,
          thisNodes: [],
          argNodes: [],
          args: [ov],
        });
      }
      return;
    }
    const targetNode = rawArgs[0];
    if (!targetNode) return;
    const applied = rawArgs[1] ? evalStaticArrayItemRecs(rawArgs[1], state, depth + 1) || [] : [];
    const argVariants = rawArgs[1] ? extractAppliedArgNodeVariants(rawArgs[1], state) : null;
    if (argVariants && argVariants.length > 0) {
      for (const appliedNodes of argVariants) {
        pushBoundTargetsForNode(
          targetNode,
          applied[0] || null,
          applied.slice(1),
          state,
          depth,
          out,
          appliedNodes[0] || null,
          appliedNodes.slice(1)
        );
      }
    } else {
      pushBoundTargetsForNode(targetNode, applied[0] || null, applied.slice(1), state, depth, out, null, []);
    }
    return;
  }
  if (hasSpread) {
    const exp = expandMetaOpArgs(rawArgs, 2, state, depth);
    const targetRec = exp.leading[0];
    const innerThis = exp.leading[1];
    if (exp.overflow) {
      const ov = makeOverflowRec();
      const targetNode = rawArgs[0] && rawArgs[0].type !== 'SpreadElement' ? rawArgs[0] : null;
      if (targetNode || targetRec) {
        pushBoundTargetsForRecOrNode(targetRec, targetNode, ov, [ov], state, depth, out, null, []);
      }
      if (
        out.length < MAX_BOUND_CALLS &&
        (!targetNode ||
          !targetRec ||
          (targetRec.specialTags.size === 0 && targetRec.boundCalls.length === 0))
      ) {
        out.push({
          tag: INTERNAL_SENTINEL_KEYS.BOUND_OVERFLOW_CALL,
          thisArg: ov,
          thisNode: null,
          thisNodes: [],
          argNodes: [],
          args: [ov],
        });
      }
      return;
    }
    const targetNode = rawArgs[0] && rawArgs[0].type !== 'SpreadElement' ? rawArgs[0] : null;
    if (targetNode || targetRec) {
      pushBoundTargetsForRecOrNode(targetRec, targetNode, innerThis, exp.rest, state, depth, out, null, []);
    }
    return;
  }
  const targetNode = rawArgs[0];
  if (!targetNode) return;
  const innerThis = rawArgs[1] ? extractAstRhsRec(rawArgs[1], state, depth + 1) : null;
  const innerArgs = expandCallArgRecsBestEffort(rawArgs.slice(2), state, depth + 1);
  pushBoundTargetsForNode(targetNode, innerThis, innerArgs, state, depth, out, rawArgs[1] || null, rawArgs.slice(2));
}

function collectReflectApplyMetaBind(rawArgs, state, depth, out) {
  if (rawArgs.length < 2) return;
  if (!resolveAstSpecialFnTags(rawArgs[0], state, depth + 1).includes(SPECIAL_TAG.META_BIND)) return;
  const applied = rawArgs[2] ? evalStaticArrayItemRecs(rawArgs[2], state, depth + 1) || [] : [];
  const argVariants = rawArgs[2] ? extractAppliedArgNodeVariants(rawArgs[2], state) : null;
  if (argVariants && argVariants.length > 0) {
    for (const appliedNodes of argVariants) {
      pushBoundTargetsForNode(
        rawArgs[1],
        applied[0] || null,
        applied.slice(1),
        state,
        depth,
        out,
        appliedNodes[0] || null,
        appliedNodes.slice(1)
      );
    }
  } else {
    pushBoundTargetsForNode(rawArgs[1], applied[0] || null, applied.slice(1), state, depth, out, null, []);
  }
}

function collectBindCallFromCallExpr(callNode, state, depth, out) {
  const rawArgs = Array.isArray(callNode.arguments) ? callNode.arguments : [];
  if (resolveAstSpecialFnTags(callNode.callee, state, depth + 1).includes(SPECIAL_TAG.REFLECT_APPLY)) {
    collectReflectApplyMetaBind(rawArgs, state, depth, out);
  }
  const exp = expandMetaOpArgs(rawArgs, 1, state, depth);
  const thisArgRec = exp.leading[0] || null;
  const bindArgRecs = exp.rest;
  for (const cc of expandAstCandidates(callNode.callee, 0, state)) {
    if (cc.type !== 'MemberExpression') continue;
    const props = extractMemberPropertyCandidates(cc, state);
    if (props.includes('bind')) {
      pushBoundTargetsForNode(
        cc.object,
        thisArgRec,
        bindArgRecs,
        state,
        depth,
        out,
        exp.leadingNodes[0] || null,
        exp.restNodes
      );
      if (hasCallableOverflowTarget(cc.object, state, depth + 1) && out.length < MAX_BOUND_CALLS) {
        out.push({
          tag: INTERNAL_SENTINEL_KEYS.BOUND_OVERFLOW_CALL,
          thisArg: thisArgRec,
          thisNode: exp.leadingNodes[0] || null,
          thisNodes: exp.leadingNodes[0] ? [exp.leadingNodes[0]] : [],
          argNodes: exp.restNodes,
          args: bindArgRecs,
        });
      }
    }
    if (props.includes('call') || props.includes('apply')) collectMetaBindViaCallOrApply(cc, props, rawArgs, state, depth, out);
  }
}

function resolveAstBoundCalls(node, state, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 8) return [];
  const out = [];
  for (const c of expandAstCandidates(node, 0, state)) {
    if (c.type === 'Identifier') {
      const rec = getBindingRec(state, c.name);
      if (rec) out.push(...rec.boundCalls);
    } else if (c.type === 'CallExpression') {
      collectBindCallFromCallExpr(c, state, depth, out);
      if (depth <= 6 && state) {
        const callRec = extractAstRhsRec(c, state, depth + 1);
        if (callRec && callRec.boundCalls.length > 0) out.push(...callRec.boundCalls);
      }
    } else if (c.type === 'MemberExpression') {
      const subRec = evalMemberAccessRec(c, state, depth + 1);
      if (subRec) out.push(...subRec.boundCalls);
    }
  }
  if (out.length > MAX_BOUND_CALLS) {
    markFoldOverflow(state);
    const trimmed = out.slice(0, Math.max(0, MAX_BOUND_CALLS - 1));
    trimmed.push({
      tag: INTERNAL_SENTINEL_KEYS.BOUND_OVERFLOW_CALL,
      thisArg: makeOverflowRec(),
      thisNode: null,
      thisNodes: [],
      argNodes: [],
      args: [makeOverflowRec()],
    });
    return trimmed;
  }
  return out;
}

function evalBinaryNumberOp(op, a, b) {
  switch (op) {
    case '+':
      return a + b;
    case '-':
      return a - b;
    case '*':
      return a * b;
    case '/':
      return b !== 0 ? a / b : Number.NaN;
    case '%':
      return b !== 0 ? a % b : Number.NaN;
    case '|':
      return a | b;
    case '&':
      return a & b;
    case '^':
      return a ^ b;
    case '<<':
      return a << b;
    case '>>':
      return a >> b;
    case '>>>':
      return a >>> b;
    case '**':
      return a ** b;
    default:
      return Number.NaN;
  }
}

function evalUnaryNumberCandidate(unaryNode, state, depth) {
  const sub = evalStaticNumberCandidates(unaryNode.argument, state, depth + 1, true);
  if (unaryNode.operator === '+') return sub.map((n) => +n);
  if (unaryNode.operator === '-') return sub.map((n) => -n);
  if (unaryNode.operator === '~') return sub.map((n) => ~n);
  markFoldOverflow(state);
  return [];
}

function evalBinaryNumberCandidate(binNode, state, depth, strictNumeric = true, nonExactRef = null) {
  const opStrict = strictNumeric || PURE_NUMERIC_BINARY_OPS.has(binNode.operator);
  const leftRef = opStrict ? null : { hit: false };
  const rightRef = opStrict ? null : { hit: false };
  const left = evalStaticNumberCandidates(binNode.left, state, depth + 1, opStrict, leftRef);
  const right = evalStaticNumberCandidates(binNode.right, state, depth + 1, opStrict, rightRef);
  if (!opStrict && binNode.operator === '+') {
    if (left.length > 0 && rightRef.hit && !isStringProducingExpr(binNode.right, state, 0)) {
      markFoldOverflow(state);
    }
    if (right.length > 0 && leftRef.hit && !isStringProducingExpr(binNode.left, state, 0)) {
      markFoldOverflow(state);
    }
    if (nonExactRef && (leftRef.hit || rightRef.hit)) nonExactRef.hit = true;
  }
  const out = [];
  for (const l of left) {
    for (const r of right) {
      const val = evalBinaryNumberOp(binNode.operator, l, r);
      if (!Number.isFinite(val)) markFoldOverflow(state);
      out.push(val);
    }
  }
  return out;
}

function recHasStrictNumericCoercionRisk(rec) {
  if (!rec) return false;
  return (
    rec.constVals.size > 0 ||
    rec.coercedVals.size > 0 ||
    rec.arrItems.length > 0 ||
    rec.flags.has(OBJ_FLAG.ARRAY_PROTO) ||
    recHasNonPrimitiveBranch(rec)
  );
}

function evalMemberNumberCandidate(c, state, depth, strictNumeric = true, nonExactRef = null) {
  const out = [];
  const subRec = evalMemberAccessRec(c, state, depth + 1);
  if (subRec) {
    if (subRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW)) {
      markFoldOverflow(state);
    } else if (
      subRec.flags.has(OBJ_FLAG.NON_EXACT_STRING) ||
      subRec.flags.has(OBJ_FLAG.HAS_NON_STR_NUM_PRIMITIVE) ||
      subRec.flags.has(OBJ_FLAG.HAS_UNRESOLVED_VALUE)
    ) {
      if (strictNumeric) markFoldOverflow(state);
      else if (nonExactRef) nonExactRef.hit = true;
    } else if (strictNumeric && recHasStrictNumericCoercionRisk(subRec)) {
      markFoldOverflow(state);
    }
    out.push(...subRec.numVals);
  }
  if (extractMemberPropertyCandidates(c, state).includes('length')) {
    const objRec = extractAstRhsRec(c.object, state, depth + 1);
    let missingLengthBranch = false;
    if (objRec && hasRecOverflowOrNonExactIndex(objRec)) {
      missingLengthBranch = true;
    }
    if (objRec && (objRec.fnNodes.length > 0 || objRec.boundFnNodes.length > 0 || objRec.flags.has(OBJ_FLAG.BYTE_ARRAY))) {
      missingLengthBranch = true;
    }
    if (
      objRec &&
      recHasNonPrimitiveBranch(objRec) &&
      !objRec.flags.has(OBJ_FLAG.ARRAY_PROTO) &&
      !(subRec && subRec.numVals.size > 0)
    ) {
      missingLengthBranch = true;
    }
    const rootState = getRootEvalState(state);
    const prevOverflow = rootState ? rootState.foldOverflow : false;
    if (rootState) rootState.foldOverflow = false;
    for (const s of evalStaticStringCandidates(c.object, state, depth + 1)) out.push(s.length);
    for (const arr of evalStaticArrayCandidates(c.object, state, depth + 1)) out.push(arr.length);
    const hitOverflow = Boolean(rootState && rootState.foldOverflow);
    if (rootState) rootState.foldOverflow = prevOverflow || hitOverflow;
    if (missingLengthBranch) {
      if (strictNumeric || out.length > 0) markFoldOverflow(state);
      else if (nonExactRef) nonExactRef.hit = true;
    }
  }
  return out;
}

function evalSingleNumberCandidate(c, state, depth, strictNumeric = true, nonExactRef = null) {
  if (c.type === 'Literal') {
    if (typeof c.value !== 'number') {
      if (strictNumeric) markFoldOverflow(state);
      return [];
    }
    if (!Number.isFinite(c.value)) {
      markFoldOverflow(state);
      return [];
    }
    return [c.value];
  }
  if (c.type === 'Identifier') {
    const rec = getBindingRec(state, c.name);
    if (!rec) {
      if (strictNumeric) markFoldOverflow(state);
      return [];
    }
    if (rec.flags.has(OBJ_FLAG.FOLD_OVERFLOW)) {
      markFoldOverflow(state);
    } else if (
      rec.flags.has(OBJ_FLAG.NON_EXACT_STRING) ||
      rec.flags.has(OBJ_FLAG.HAS_NON_STR_NUM_PRIMITIVE) ||
      rec.flags.has(OBJ_FLAG.HAS_UNRESOLVED_VALUE)
    ) {
      if (strictNumeric) markFoldOverflow(state);
      else if (nonExactRef) nonExactRef.hit = true;
    } else if (strictNumeric && recHasStrictNumericCoercionRisk(rec)) {
      markFoldOverflow(state);
    }
    return Array.from(rec.numVals);
  }
  if (c.type === 'UnaryExpression') return evalUnaryNumberCandidate(c, state, depth);
  if (c.type === 'BinaryExpression') return evalBinaryNumberCandidate(c, state, depth, strictNumeric, nonExactRef);
  if (c.type === 'MemberExpression') return evalMemberNumberCandidate(c, state, depth, strictNumeric, nonExactRef);
  if (strictNumeric) markFoldOverflow(state);
  return [];
}

function evalStaticNumberCandidates(node, state, depth = 0, strictNumeric = true, nonExactRef = null) {
  if (!node || typeof node !== 'object') return [];
  if (depth > 24) {
    markFoldOverflow(state);
    return [];
  }
  const out = [];
  for (const c of expandAstCandidates(node, 0, state)) {
    out.push(...evalSingleNumberCandidate(c, state, depth, strictNumeric, nonExactRef));
  }
  return dedupeNumbers(out, MAX_NUM_CANDIDATES, state);
}

function hasRecOverflowOrUnresolved(rec) {
  if (!rec || !rec.flags) return false;
  return (
    rec.flags.has(OBJ_FLAG.FOLD_OVERFLOW) ||
    rec.flags.has(OBJ_FLAG.CALLABLE_OVERFLOW) ||
    rec.flags.has(OBJ_FLAG.NON_EXACT_STRING) ||
    rec.flags.has(OBJ_FLAG.HAS_UNRESOLVED_VALUE)
  );
}

function hasRecOverflowOrNonExactIndex(rec) {
  return hasRecOverflowOrUnresolved(rec) || Boolean(rec && rec.flags && rec.flags.has(OBJ_FLAG.HAS_NON_STR_NUM_PRIMITIVE));
}

function toIntegerIndexOrNull(raw) {
  if (typeof raw !== 'number') return null;
  if (Number.isNaN(raw)) return 0;
  if (!Number.isFinite(raw)) return null;
  return Math.trunc(raw) || 0;
}

function toUint16(n) {
  return ((Math.trunc(n) % 0x10000) + 0x10000) % 0x10000;
}

function recHasNonFiniteCoercibleNumber(rec, state = null) {
  if (!rec) return false;
  for (const s of recToCoercibleStrings(rec, null, state)) {
    const trimmed = s.trim();
    const coerced = trimmed === '' ? 0 : Number(trimmed);
    if (!Number.isFinite(coerced)) return true;
  }
  return false;
}

function recToCoercibleNumbers(rec, state = null) {
  if (!rec) return [];
  if (recHasNonPrimitiveBranch(rec)) markFoldOverflow(state);
  const nums = Array.from(rec.numVals);
  for (const s of recToCoercibleStrings(rec, null, state)) {
    const trimmed = s.trim();
    const coerced = trimmed === '' ? 0 : Number(trimmed);
    if (Number.isFinite(coerced)) nums.push(coerced);
    else markFoldOverflow(state);
  }
  return dedupeNumbers(nums, MAX_NUM_CANDIDATES, state);
}

function decodeNumericCharCandidates(argRec, isCharCode, state = null) {
  const nums = recToCoercibleNumbers(argRec, state);
  const chars = [];
  for (const n of nums) {
    if (!Number.isFinite(n)) {
      markFoldOverflow(state);
      continue;
    }
    if (isCharCode) chars.push(String.fromCharCode(toUint16(n)));
    else if (Number.isInteger(n) && n >= 0 && n <= 0x10ffff) chars.push(String.fromCodePoint(n));
    else markFoldOverflow(state);
  }
  return dedupeStrings(chars, MAX_CONST_CANDIDATES, state);
}

function foldCharCodesFromRecs(argRecs, isCharCode, state = null) {
  if (!Array.isArray(argRecs) || argRecs.length === 0) return [''];
  let acc = [''];
  for (const argRec of argRecs) {
    if (argRec && hasRecOverflowOrNonExactIndex(argRec)) markFoldOverflow(state);
    const chars = decodeNumericCharCandidates(argRec, isCharCode, state);
    if (chars.length === 0) return [];
    acc = combineCandidateLists(acc, chars, MAX_CONST_CANDIDATES, state);
  }
  return acc;
}

function recHasCoercibleNonPrimitiveRisk(rec, { ignoreFn = false, ignoreRegex = false } = {}) {
  if (!rec) return false;
  if (
    rec.objProps.size > 0 ||
    hasMetaProp(rec, INTERNAL_SENTINEL_KEYS.TO_PRIMITIVE) ||
    Boolean(rec.objOverflow) ||
    (!ignoreFn && (rec.fnNodes.length > 0 || rec.boundFnNodes.length > 0)) ||
    rec.classNodes.length > 0 ||
    (!ignoreRegex && rec.regexVals.length > 0) ||
    rec.specialTags.size > 0 ||
    rec.boundCalls.length > 0 ||
    rec.protoRefs.size > 0
  ) {
    return true;
  }
  if (!rec.flags) return false;
  for (let i = 0; i < NON_PRIMITIVE_INSTANCE_FLAGS.length; i += 1) {
    if (rec.flags.has(NON_PRIMITIVE_INSTANCE_FLAGS[i])) return true;
  }
  return false;
}

function recToCoercibleStrings(rec, seen = null, state = null, opts = null) {
  if (!rec) return [];
  const visited = seen instanceof Set ? seen : new Set();
  if (visited.has(rec)) return [];
  visited.add(rec);
  try {
    const out = Array.from(rec.constVals);
    for (const c of rec.coercedVals) out.push(c);
    for (const n of rec.numVals) out.push(String(n));
    if (recHasCoercibleNonPrimitiveRisk(rec, opts || undefined)) markFoldOverflow(state);
    if (rec.flags.has(OBJ_FLAG.FOLD_OVERFLOW)) markFoldOverflow(state);
    if (!rec.flags.has(OBJ_FLAG.FOLD_OVERFLOW) && !(rec.arrOverflow && !isRecEmpty(rec.arrOverflow))) {
      if (rec.arrItems.length > 0) {
        out.push(...joinStaticPartCandidateLists(rec.arrItems.map((it) => recToCoercibleStrings(it, visited, state, opts)), [','], state));
      } else if (rec.flags.has(OBJ_FLAG.ARRAY_PROTO)) {
        out.push('');
      }
    }
    return dedupeStrings(out, MAX_CONST_CANDIDATES, state);
  } finally {
    visited.delete(rec);
  }
}

function recToUriStrings(rec, state = null) {
  if (!rec) return [];
  const out = recToCoercibleStrings(rec, null, state);
  for (const p of rec.prefixVals) out.push(p);
  return dedupeStrings(out, MAX_CONST_CANDIDATES, state);
}

function foldSingleStringRawParts(rawParts, argRecs, state = null) {
  if (!rawParts || rawParts.length === 0) return [];
  let acc = [''];
  for (let i = 0; i < rawParts.length; i += 1) {
    if (rawParts[i].length === 0) return [];
    acc = combineCandidateLists(acc, rawParts[i], MAX_CONST_CANDIDATES, state);
    if (i < rawParts.length - 1 && i + 1 < argRecs.length) {
      if (hasRecOverflowOrNonExactIndex(argRecs[i + 1])) markFoldOverflow(state);
      const subParts = recToCoercibleStrings(argRecs[i + 1], null, state);
      if (subParts.length === 0) return [];
      acc = combineCandidateLists(acc, subParts, MAX_CONST_CANDIDATES, state);
    }
  }
  return acc;
}

function foldStringRawCall(argRecs, state = null) {
  if (!Array.isArray(argRecs) || argRecs.length === 0) return [];
  if (argRecs[0] && hasRecOverflowOrNonExactIndex(argRecs[0])) markFoldOverflow(state);
  const rawProp = argRecs[0].objProps.get('raw');
  if (!rawProp) return [];
  if (hasRecOverflowOrNonExactIndex(rawProp) || (rawProp.arrOverflow && !isRecEmpty(rawProp.arrOverflow))) {
    markFoldOverflow(state);
  }
  for (let i = 1; i < argRecs.length; i += 1) {
    if (argRecs[i] && hasRecOverflowOrNonExactIndex(argRecs[i])) markFoldOverflow(state);
  }
  const out = [];
  if (rawProp.arrItems.length > 0) {
    const itemParts = rawProp.arrItems.map((it) => {
      if (!it || hasRecOverflowOrNonExactIndex(it)) markFoldOverflow(state);
      return recToCoercibleStrings(it, null, state);
    });
    out.push(...foldSingleStringRawParts(itemParts, argRecs, state));
  }
  if (rawProp.objProps.size > 0 || rawProp.objOverflow || rawProp.protoRefs.size > 0 || recHasNonPrimitiveBranch(rawProp)) {
    const arrLikeList = buildArrayLikeItemsFromRec(rawProp, state);
    for (const items of arrLikeList) {
      const itemParts = items.map((it) => {
        if (!it || hasRecOverflowOrNonExactIndex(it)) markFoldOverflow(state);
        return recToCoercibleStrings(it, null, state);
      });
      out.push(...foldSingleStringRawParts(itemParts, argRecs, state));
    }
    if (arrLikeList.length === 0 || hasRecOverflowOrNonExactIndex(rawProp) || rawProp.objOverflow || rawProp.protoRefs.size > 0) {
      markFoldOverflow(state);
    }
  }
  for (const rawStr of rawProp.constVals) {
    if (rawStr.length > MAX_ARR_ITEMS) markFoldOverflow(state);
    const charParts = Array.from(rawStr.slice(0, MAX_ARR_ITEMS), (ch) => [ch]);
    out.push(...foldSingleStringRawParts(charParts, argRecs, state));
  }
  return dedupeStrings(out, MAX_CONST_CANDIDATES, state);
}

function evalIsolatedArgRec(argNode, state, depth) {
  const rootState = getRootEvalState(state);
  const prevOv = rootState ? rootState.foldOverflow : false;
  if (rootState) rootState.foldOverflow = false;
  const rec = extractAstRhsRec(argNode, state, depth);
  const localOv = Boolean(rootState && rootState.foldOverflow);
  if (rootState) rootState.foldOverflow = prevOv || localOv;
  return rec;
}

const MAX_CALL_ARGS_OVERFLOW_SCAN = 256;
const CALL_ARGS_OVERFLOW_SYM = Symbol('callArgsOverflow');

function mergeCallArgOverflow(target, rec) {
  if (!rec || isRecEmpty(rec)) return target;
  const next = target || createEmptyRec();
  mergeRecInto(next, rec, 0);
  return next;
}

function concatCallArgRecs(left, right) {
  const merged = left.concat(right);
  let ov = mergeCallArgOverflow(null, left[CALL_ARGS_OVERFLOW_SYM]);
  ov = mergeCallArgOverflow(ov, right[CALL_ARGS_OVERFLOW_SYM]);
  if (ov) merged[CALL_ARGS_OVERFLOW_SYM] = ov;
  return merged;
}

function appendOverflowCallArg(arg, state, depth, overflowRec) {
  if (arg.type === 'SpreadElement') {
    const items = evalStaticArrayItemRecs(arg.argument, state, depth + 1);
    const spreadOv = collectArrOverflowRec(arg.argument, state, depth + 1);
    let next = overflowRec;
    if (!items) {
      next = mergeCallArgOverflow(next, makeOverflowRec());
    } else {
      for (let j = 0; j < items.length; j += 1) {
        next = mergeCallArgOverflow(next, items[j]);
      }
      if (items[BENIGN_ARR_OVERFLOW_SYM]) {
        next = mergeCallArgOverflow(next, makeUnresolvedRec());
      }
    }
    return spreadOv ? mergeCallArgOverflow(next, spreadOv) : next;
  }
  return mergeCallArgOverflow(overflowRec, evalIsolatedArgRec(arg, state, depth + 1));
}

function expandCallArgRecs(rawArgs, state, depth) {
  const out = [];
  let overflowRec = null;
  let overflowed = false;
  let scannedExcess = 0;
  for (let i = 0; i < rawArgs.length; i += 1) {
    const arg = rawArgs[i];
    if (!arg) continue;
    if (out.length >= MAX_ARR_ITEMS) {
      if (!overflowed) {
        markFoldOverflow(state);
        overflowed = true;
      }
      scannedExcess += 1;
      if (scannedExcess > MAX_CALL_ARGS_OVERFLOW_SCAN) {
        overflowRec = mergeCallArgOverflow(overflowRec, makeOverflowRec());
        break;
      }
      overflowRec = appendOverflowCallArg(arg, state, depth, overflowRec);
      continue;
    }
    if (arg.type === 'SpreadElement') {
      const items = evalStaticArrayItemRecs(arg.argument, state, depth + 1);
      if (!items) return null;
      const spreadOv = collectArrOverflowRec(arg.argument, state, depth + 1);
      for (let j = 0; j < items.length; j += 1) {
        if (out.length >= MAX_ARR_ITEMS) {
          if (!overflowed) {
            markFoldOverflow(state);
            overflowed = true;
          }
          overflowRec = mergeCallArgOverflow(overflowRec, items[j]);
        } else {
          out.push(items[j]);
        }
      }
      if (spreadOv) {
        if (spreadOv.flags.has(OBJ_FLAG.FOLD_OVERFLOW) && !overflowed) {
          markFoldOverflow(state);
          overflowed = true;
        }
        overflowRec = mergeCallArgOverflow(overflowRec, spreadOv);
      }
      if (items[BENIGN_ARR_OVERFLOW_SYM]) {
        overflowRec = mergeCallArgOverflow(overflowRec, makeUnresolvedRec());
      }
    } else {
      out.push(evalIsolatedArgRec(arg, state, depth + 1));
    }
  }
  if (overflowed) {
    overflowRec = overflowRec || createEmptyRec();
    overflowRec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
  }
  if (overflowRec) out[CALL_ARGS_OVERFLOW_SYM] = overflowRec;
  return out;
}

function expandCallArgRecsBestEffort(rawArgs, state, depth) {
  return expandCallArgRecs(rawArgs, state, depth) || rawArgs.map((a) => evalIsolatedArgRec(a, state, depth + 1));
}

function decodeBase64Latin1(rawStr) {
  const cleaned = rawStr.replace(/[\t\n\f\r ]+/g, '');
  if (!cleaned || cleaned.length % 4 === 1 || !/^[A-Za-z0-9+/]+={0,2}$/.test(cleaned)) return null;
  let buf;
  try {
    buf = Buffer.from(cleaned, 'base64');
  } catch (err) {
    if (err instanceof TypeError || err instanceof RangeError) return null;
    throw err;
  }
  const decoded = buf.toString('latin1');
  return decoded.length <= MAX_FOLD_STRING_LEN ? decoded : null;
}

function safeDecodeUri(rawStr, isComponent) {
  let decoded;
  try {
    decoded = isComponent ? decodeURIComponent(rawStr) : decodeURI(rawStr);
  } catch (err) {
    if (err instanceof URIError) return null;
    throw err;
  }
  return decoded.length <= MAX_FOLD_STRING_LEN ? decoded : null;
}

function safeEncodeUri(rawStr, isComponent) {
  let encoded;
  try {
    encoded = isComponent ? encodeURIComponent(rawStr) : encodeURI(rawStr);
  } catch (err) {
    if (err instanceof URIError) return null;
    throw err;
  }
  return encoded.length <= MAX_FOLD_STRING_LEN ? encoded : null;
}

const LEGACY_ESCAPE_SAFE_RE = /^[A-Za-z0-9@*_+\-./]$/;

function encodeLegacyEscape(rawStr) {
  let out = '';
  for (let i = 0; i < rawStr.length && out.length <= MAX_FOLD_STRING_LEN; i += 1) {
    const ch = rawStr[i];
    if (LEGACY_ESCAPE_SAFE_RE.test(ch)) {
      out += ch;
    } else {
      const code = rawStr.charCodeAt(i);
      if (code < 256) {
        out += `%${code.toString(16).toUpperCase().padStart(2, '0')}`;
      } else {
        out += `%u${code.toString(16).toUpperCase().padStart(4, '0')}`;
      }
    }
  }
  return out.length <= MAX_FOLD_STRING_LEN ? out : null;
}

function recArrToConstJson(arrItems, depth, visited, state) {
  if (arrItems.length === 0) return [];
  if (arrItems.length > 8) {
    markFoldOverflow(state);
    return null;
  }
  const arr = [];
  for (const itemRec of arrItems) {
    const itemVals = recToConstJsonValues(itemRec, depth + 1, visited, state);
    if (itemVals.length === 0) {
      markFoldOverflow(state);
      return null;
    }
    if (itemVals.length > 1) markFoldOverflow(state);
    arr.push(itemVals[0]);
  }
  return arr;
}

function recObjToConstJson(rec, depth, visited, state) {
  if (rec.flags.has(OBJ_FLAG.HAS_DELETED_PROP) || rec.protoRefs.size > 0) {
    markFoldOverflow(state);
    return null;
  }
  if (rec.objProps.size === 0) return rec.flags.has(OBJ_FLAG.PLAIN_OBJECT) ? Object.create(null) : null;
  if (rec.objProps.size > 8 || rec.objOverflow) {
    markFoldOverflow(state);
    return null;
  }
  const nonEnum = getMetaProp(rec, INTERNAL_SENTINEL_KEYS.NON_ENUMERABLE_KEYS);
  const protoInh = getMetaProp(rec, INTERNAL_SENTINEL_KEYS.PROTO_INHERITED_KEYS);
  const obj = Object.create(null);
  for (const [k, vRec] of rec.objProps.entries()) {
    if (nonEnum && nonEnum.constVals.has(k)) continue;
    if (protoInh && protoInh.constVals.has(k)) continue;
    const propVals = recToConstJsonValues(vRec, depth + 1, visited, state);
    if (propVals.length === 0) {
      markFoldOverflow(state);
      return null;
    }
    if (propVals.length > 1) markFoldOverflow(state);
    obj[k] = propVals[0];
  }
  return obj;
}

function hasJsonNonSerializableBranch(rec) {
  return Boolean(
    rec.fnNodes.length > 0 ||
      rec.boundFnNodes.length > 0 ||
      rec.classNodes.length > 0 ||
      rec.regexVals.length > 0 ||
      rec.specialTags.size > 0 ||
      rec.boundCalls.length > 0 ||
      rec.protoRefs.size > 0 ||
      rec.objProps.has('toJSON') ||
      rec.flags.has(OBJ_FLAG.MAP_INSTANCE) ||
      rec.flags.has(OBJ_FLAG.SET_INSTANCE) ||
      rec.flags.has(OBJ_FLAG.BYTE_ARRAY) ||
      rec.flags.has(OBJ_FLAG.BLOB_INSTANCE) ||
      rec.flags.has(OBJ_FLAG.DOM_EL) ||
      rec.flags.has(OBJ_FLAG.CYCLE_REF)
  );
}

function recToConstJsonValues(rec, depth = 0, seen = null, state = null) {
  if (!rec) return [];
  if (depth > 3) {
    markFoldOverflow(state);
    return [];
  }
  const visited = seen || new Set();
  if (visited.has(rec)) {
    markFoldOverflow(state);
    return [];
  }
  const hasExactBoolOrNull =
    rec.flags.has(OBJ_FLAG.BOOL_TRUE) ||
    rec.flags.has(OBJ_FLAG.BOOL_FALSE) ||
    rec.flags.has(OBJ_FLAG.NULL_PRIM);
  const hasOtherNonStrNum =
    rec.flags.has(OBJ_FLAG.HAS_NON_STR_NUM_PRIMITIVE) &&
    !hasExactBoolOrNull;
  const hasRecIssue = Boolean(
    hasRecOverflowOrNonExactIndex(rec) ||
      rec.flags.has(OBJ_FLAG.HAS_DYNAMIC_KEY) ||
      rec.flags.has(OBJ_FLAG.HAS_DELETED_PROP) ||
      rec.flags.has(OBJ_FLAG.PROTO_OBJ) ||
      hasOtherNonStrNum ||
      rec.flags.has(OBJ_FLAG.UNDEFINED_PRIM) ||
      hasJsonNonSerializableBranch(rec) ||
      rec.objOverflow ||
      (rec.arrOverflow && !isRecEmpty(rec.arrOverflow))
  );
  visited.add(rec);
  try {
    const strVals = Array.from(rec.constVals);
    const numVals = Array.from(rec.numVals);
    const primExtras = [];
    if (rec.flags.has(OBJ_FLAG.BOOL_TRUE)) primExtras.push(true);
    if (rec.flags.has(OBJ_FLAG.BOOL_FALSE)) primExtras.push(false);
    if (rec.flags.has(OBJ_FLAG.NULL_PRIM)) primExtras.push(null);
    const totalPrim = strVals.length + numVals.length + primExtras.length;
    if (totalPrim > 4) markFoldOverflow(state);
    const out = [...strVals.slice(0, 4), ...numVals.slice(0, 4), ...primExtras].slice(0, 4);
    if (out.length >= 4) {
      if (rec.arrItems.length > 0 || rec.objProps.size > 0 || hasRecIssue) markFoldOverflow(state);
      return out;
    }
    if (rec.arrItems.length > 0 || rec.flags.has(OBJ_FLAG.ARRAY_PROTO)) {
      const arr = recArrToConstJson(rec.arrItems, depth, visited, state);
      if (arr) out.push(arr);
    }
    const obj = recObjToConstJson(rec, depth, visited, state);
    if (obj) out.push(obj);
    if (
      hasRecIssue &&
      (depth > 0 ||
        out.length > 0 ||
        rec.flags.has(OBJ_FLAG.FOLD_OVERFLOW) ||
        rec.flags.has(OBJ_FLAG.HAS_DELETED_PROP) ||
        rec.flags.has(OBJ_FLAG.HAS_DYNAMIC_KEY) ||
        hasOtherNonStrNum ||
        rec.flags.has(OBJ_FLAG.UNDEFINED_PRIM) ||
        hasJsonNonSerializableBranch(rec))
    ) {
      markFoldOverflow(state);
    }
    return out;
  } finally {
    visited.delete(rec);
  }
}

function isIgnoredJsonReplacer(rec) {
  if (!rec) return true;
  if (isRecEmpty(rec)) return false;
  if (
    hasRecOverflowOrUnresolved(rec) ||
    recHasNonPrimitiveBranch(rec) ||
    rec.arrItems.length > 0 ||
    rec.flags.has(OBJ_FLAG.ARRAY_PROTO) ||
    Boolean(rec.arrOverflow) ||
    rec.prefixVals.size > 0 ||
    rec.coercedVals.size > 0
  ) {
    return false;
  }
  const isPureNullBoolUndef =
    rec.flags.has(OBJ_FLAG.NULL_PRIM) ||
    rec.flags.has(OBJ_FLAG.UNDEFINED_PRIM) ||
    rec.flags.has(OBJ_FLAG.BOOL_TRUE) ||
    rec.flags.has(OBJ_FLAG.BOOL_FALSE);
  if (isPureNullBoolUndef) return true;
  if (rec.flags.has(OBJ_FLAG.HAS_NON_STR_NUM_PRIMITIVE)) return false;
  return rec.constVals.size > 0 || rec.numVals.size > 0;
}

function evalJsonStringifyStrings(argRecs, state = null) {
  if (!Array.isArray(argRecs) || argRecs.length === 0) return [];
  const hasReplacer = argRecs.length >= 2 && (!argRecs[1] || !isIgnoredJsonReplacer(argRecs[1]));
  if (hasReplacer) {
    markFoldOverflow(state);
    return [];
  }
  let spaces = [undefined];
  if (argRecs.length >= 3) {
    const spRec = argRecs[2];
    if (!spRec || isRecEmpty(spRec)) {
      markFoldOverflow(state);
      return [];
    }
    const onlyIgnoredSpace =
      spRec.numVals.size === 0 &&
      spRec.constVals.size === 0 &&
      !hasRecOverflowOrUnresolved(spRec) &&
      !spRec.flags.has(OBJ_FLAG.ARRAY_PROTO) &&
      !recHasNonPrimitiveBranch(spRec) &&
      (spRec.flags.has(OBJ_FLAG.NULL_PRIM) ||
        spRec.flags.has(OBJ_FLAG.UNDEFINED_PRIM) ||
        spRec.flags.has(OBJ_FLAG.BOOL_TRUE) ||
        spRec.flags.has(OBJ_FLAG.BOOL_FALSE));
    if (!onlyIgnoredSpace) {
      const numSpaces = Array.from(spRec.numVals || []).filter((n) => Number.isFinite(n));
      const strSpaces = Array.from(spRec.constVals || []);
      const mergedSpaces = numSpaces.concat(strSpaces);
      if (
        mergedSpaces.length === 0 ||
        hasRecOverflowOrNonExactIndex(spRec) ||
        spRec.flags.has(OBJ_FLAG.ARRAY_PROTO) ||
        recHasNonPrimitiveBranch(spRec)
      ) {
        markFoldOverflow(state);
        return [];
      }
      spaces = mergedSpaces;
    }
  }
  if (argRecs[0] && argRecs[0].flags.has(OBJ_FLAG.FOLD_OVERFLOW)) {
    markFoldOverflow(state);
  }
  const vals = recToConstJsonValues(argRecs[0], 0, null, state);
  const out = [];
  for (let i = 0; i < vals.length; i += 1) {
    for (let si = 0; si < spaces.length; si += 1) {
      let s;
      try {
        s = JSON.stringify(vals[i], null, spaces[si]);
      } catch (err) {
        if (err instanceof TypeError) {
          markFoldOverflow(state);
          continue;
        }
        throw err;
      }
      if (typeof s === 'string') {
        if (s.length <= MAX_FOLD_STRING_LEN) out.push(s);
        else markFoldOverflow(state);
      }
    }
  }
  return dedupeStrings(out, MAX_CONST_CANDIDATES, state);
}

function decodeLegacyUnescape(rawStr) {
  let out = '';
  let i = 0;
  while (i < rawStr.length && out.length <= MAX_FOLD_STRING_LEN) {
    if (rawStr[i] === '%') {
      if (rawStr[i + 1] === 'u' && /^[0-9a-fA-F]{4}$/.test(rawStr.slice(i + 2, i + 6))) {
        out += String.fromCharCode(Number.parseInt(rawStr.slice(i + 2, i + 6), 16));
        i += 6;
        continue;
      }
      if (/^[0-9a-fA-F]{2}$/.test(rawStr.slice(i + 1, i + 3))) {
        out += String.fromCharCode(Number.parseInt(rawStr.slice(i + 1, i + 3), 16));
        i += 3;
        continue;
      }
    }
    out += rawStr[i];
    i += 1;
  }
  return out.length <= MAX_FOLD_STRING_LEN ? out : null;
}

function populateJsonObjectRec(rec, val, depth) {
  for (const k of Object.keys(val)) {
    const childRec = jsonValueToRec(val[k], depth + 1);
    if (rec.objProps.size < MAX_OBJ_KEYS || isSecurityRelevantObjKey(k)) {
      rec.objProps.set(k, childRec);
    } else {
      mergeIntoOverflowSlot(rec, OVERFLOW_SLOT.OBJ, childRec, 0);
      if (rec.objOverflow) rec.objOverflow.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
    }
    if (childRec && childRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW)) {
      rec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
    }
  }
}

function jsonValueToRec(val, depth = 0) {
  const rec = createEmptyRec();
  if (depth > 4) {
    rec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
    return rec;
  }
  if (val === null || val === undefined || typeof val === 'boolean') {
    rec.flags.add(OBJ_FLAG.HAS_NON_STR_NUM_PRIMITIVE);
    if (val === null) rec.flags.add(OBJ_FLAG.NULL_PRIM);
    else if (val === undefined) rec.flags.add(OBJ_FLAG.UNDEFINED_PRIM);
    else if (val === true) rec.flags.add(OBJ_FLAG.BOOL_TRUE);
    else rec.flags.add(OBJ_FLAG.BOOL_FALSE);
    return rec;
  }
  if (typeof val === 'string') {
    if (val.length <= MAX_FOLD_STRING_LEN) rec.constVals.add(val);
    else rec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
    return rec;
  }
  if (typeof val === 'number') {
    if (Number.isFinite(val)) rec.numVals.add(val);
    else rec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
    return rec;
  }
  if (Array.isArray(val)) {
    rec.flags.add(OBJ_FLAG.ARRAY_PROTO);
    const limit = Math.min(val.length, MAX_ARR_ITEMS);
    for (let i = 0; i < limit; i += 1) {
      const childRec = jsonValueToRec(val[i], depth + 1);
      if (childRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW)) rec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
      rec.arrItems.push(childRec);
    }
    if (val.length > MAX_ARR_ITEMS) {
      rec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
      for (let i = MAX_ARR_ITEMS; i < val.length; i += 1) {
        mergeIntoOverflowSlot(rec, OVERFLOW_SLOT.ARR, jsonValueToRec(val[i], depth + 1), 0);
      }
    }
    return rec;
  }
  if (typeof val === 'object') {
    rec.flags.add(OBJ_FLAG.PLAIN_OBJECT);
    populateJsonObjectRec(rec, val, depth);
  }
  return rec;
}

function evalJsonParseRec(argRecs, state = null) {
  const out = createEmptyRec();
  if (!Array.isArray(argRecs) || argRecs.length === 0) return out;
  if (argRecs.length >= 2) {
    markFoldOverflow(state);
    out.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
    out.flags.add(OBJ_FLAG.NON_EXACT_STRING);
    return out;
  }
  if (argRecs[0] && argRecs[0].flags.has(OBJ_FLAG.FOLD_OVERFLOW)) {
    markFoldOverflow(state);
    out.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
  }
  if (
    argRecs[0] &&
    (argRecs[0].flags.has(OBJ_FLAG.NON_EXACT_STRING) ||
      argRecs[0].flags.has(OBJ_FLAG.HAS_UNRESOLVED_VALUE) ||
      argRecs[0].flags.has(OBJ_FLAG.HAS_NON_STR_NUM_PRIMITIVE))
  ) {
    out.flags.add(OBJ_FLAG.NON_EXACT_STRING);
    out.flags.add(OBJ_FLAG.HAS_UNRESOLVED_VALUE);
    if (argRecs[0].flags.has(OBJ_FLAG.HAS_NON_STR_NUM_PRIMITIVE)) {
      out.flags.add(OBJ_FLAG.HAS_NON_STR_NUM_PRIMITIVE);
    }
  }
  const parseInputs = argRecs[0] ? recToCoercibleStrings(argRecs[0], null, state) : [];
  for (const s of parseInputs) {
    let parsed;
    try {
      parsed = JSON.parse(s);
    } catch (err) {
      if (err instanceof SyntaxError) continue;
      throw err;
    }
    mergeRecInto(out, jsonValueToRec(parsed, 0), 0);
  }
  if (out.flags.has(OBJ_FLAG.FOLD_OVERFLOW)) markFoldOverflow(state);
  return out;
}

function applyStringZeroArgMethod(prop, str) {
  switch (prop) {
    case 'toLowerCase':
    case 'toLocaleLowerCase':
      return str.toLowerCase();
    case 'toUpperCase':
    case 'toLocaleUpperCase':
      return str.toUpperCase();
    case 'trim':
      return str.trim();
    case 'trimStart':
    case 'trimLeft':
      return str.trimStart();
    case 'trimEnd':
    case 'trimRight':
      return str.trimEnd();
    case 'toString':
    case 'valueOf':
      return str;
    case 'normalize':
      return str.normalize('NFC');
    default:
      return null;
  }
}

function emulateGuestSubstr(str, start, length) {
  const len = str.length;
  let intStart = Number.isFinite(start) ? Math.trunc(start) : 0;
  if (intStart < 0) intStart = Math.max(len + intStart, 0);
  else if (intStart >= len) return '';
  if (length === undefined) return str.slice(intStart);
  const intLen = Number.isFinite(length) ? Math.trunc(length) : 0;
  if (intLen <= 0) return '';
  return str.slice(intStart, Math.min(len, intStart + intLen));
}

function applySliceOp(prop, str, s, e) {
  if (prop === 'slice') return str.slice(s, e);
  if (prop === 'substring') return str.substring(s, e);
  return emulateGuestSubstr(str, s, e);
}

function evalStringSliceLikeFromRecs(prop, baseVals, argRecs, state = null) {
  if (
    (argRecs.length >= 1 && (hasRecOverflowOrNonExactIndex(argRecs[0]) || recHasNonFiniteCoercibleNumber(argRecs[0]))) ||
    (argRecs.length >= 2 && (hasRecOverflowOrNonExactIndex(argRecs[1]) || recHasNonFiniteCoercibleNumber(argRecs[1])))
  ) {
    markFoldOverflow(state);
    return [];
  }
  const startNums = argRecs.length >= 1 && argRecs[0] ? recToCoercibleNumbers(argRecs[0], state) : [];
  if (argRecs.length >= 1 && startNums.length === 0) {
    markFoldOverflow(state);
    return [];
  }
  const endNums = argRecs.length >= 2 && argRecs[1] ? recToCoercibleNumbers(argRecs[1], state) : [];
  if (argRecs.length >= 2 && endNums.length === 0) {
    markFoldOverflow(state);
    return [];
  }
  const starts = argRecs.length >= 1 ? startNums : [0];
  const ends = argRecs.length >= 2 ? endNums : [undefined];
  const out = [];
  for (const base of baseVals) {
    for (const s of starts) {
      for (const e of ends) out.push(applySliceOp(prop, base, s, e));
    }
  }
  return dedupeStrings(out, MAX_CONST_CANDIDATES, state);
}

function expandDollarReplacement(repl, matchText, offset, source, captures) {
  let out = '';
  for (let i = 0; i < repl.length; i += 1) {
    if (repl[i] !== '$' || i + 1 >= repl.length) {
      out += repl[i];
      if (out.length > MAX_FOLD_STRING_LEN) return null;
      continue;
    }
    const next = repl[i + 1];
    let piece = '';
    if (next === '$') {
      piece = '$';
      i += 1;
    } else if (next === '&') {
      piece = matchText;
      i += 1;
    } else if (next === '`') {
      piece = source.slice(0, offset);
      i += 1;
    } else if (next === "'") {
      piece = source.slice(offset + matchText.length);
      i += 1;
    } else if (captures && next >= '0' && next <= '9') {
      const two = i + 2 < repl.length && repl[i + 2] >= '0' && repl[i + 2] <= '9' ? Number.parseInt(repl.slice(i + 1, i + 3), 10) : -1;
      if (two >= 1 && two < captures.length) {
        piece = captures[two] || '';
        i += 2;
      } else {
        const one = Number.parseInt(next, 10);
        if (one >= 1 && one < captures.length) {
          piece = captures[one] || '';
          i += 1;
        } else {
          piece = '$';
        }
      }
    } else {
      piece = '$';
    }
    if (out.length + piece.length > MAX_FOLD_STRING_LEN) return null;
    out += piece;
  }
  return out;
}

function boundedReplaceByString(base, pat, r, isAll, asLiteral) {
  const useDollar = !asLiteral && r.includes('$');
  if (!isAll) {
    const idx = base.indexOf(pat);
    if (idx === -1) return base;
    if (!useDollar) {
      if (base.length - pat.length + r.length > MAX_FOLD_STRING_LEN) return null;
      return base.slice(0, idx) + r + base.slice(idx + pat.length);
    }
    const rep = expandDollarReplacement(r, pat, idx, base, null);
    if (rep === null || base.length - pat.length + rep.length > MAX_FOLD_STRING_LEN) return null;
    return base.slice(0, idx) + rep + base.slice(idx + pat.length);
  }
  if (pat === '') {
    if (!useDollar && base.length + (base.length + 1) * r.length > MAX_FOLD_STRING_LEN) return null;
    let out = '';
    for (let i = 0; i <= base.length; i += 1) {
      const rep = useDollar ? expandDollarReplacement(r, '', i, base, null) : r;
      if (rep === null || out.length + rep.length > MAX_FOLD_STRING_LEN) return null;
      out += rep;
      if (i < base.length) {
        if (out.length + 1 > MAX_FOLD_STRING_LEN) return null;
        out += base[i];
      }
    }
    return out;
  }
  let out = '';
  let pos = 0;
  while (pos <= base.length) {
    const idx = base.indexOf(pat, pos);
    if (idx === -1) {
      const tailLen = base.length - pos;
      if (out.length + tailLen > MAX_FOLD_STRING_LEN) return null;
      return out + base.slice(pos);
    }
    const prefixLen = idx - pos;
    const rep = useDollar ? expandDollarReplacement(r, pat, idx, base, null) : r;
    if (rep === null || out.length + prefixLen + rep.length > MAX_FOLD_STRING_LEN) return null;
    out += base.slice(pos, idx) + rep;
    pos = idx + pat.length;
  }
  return out;
}

function boundedReplaceByRegex(base, pat, r, asLiteral) {
  const useDollar = !asLiteral && r.includes('$');
  const re = new RegExp(pat.source, pat.flags);
  let out = '';
  let pos = 0;
  let guard = 0;
  while (guard <= MAX_FOLD_STRING_LEN + 2) {
    guard += 1;
    const m = re.exec(base);
    if (!m) {
      const tailLen = base.length - pos;
      if (out.length + tailLen > MAX_FOLD_STRING_LEN) return null;
      return out + base.slice(pos);
    }
    const idx = m.index;
    const matchText = m[0];
    const rep = useDollar ? expandDollarReplacement(r, matchText, idx, base, m) : r;
    const prefixLen = idx - pos;
    if (rep === null || out.length + prefixLen + rep.length > MAX_FOLD_STRING_LEN) return null;
    out += base.slice(pos, idx) + rep;
    pos = idx + matchText.length;
    if (!re.global) {
      const tailLen = base.length - pos;
      if (out.length + tailLen > MAX_FOLD_STRING_LEN) return null;
      return out + base.slice(pos);
    }
    if (matchText.length === 0) {
      if (re.lastIndex >= base.length) {
        const tailLen = base.length - pos;
        if (out.length + tailLen > MAX_FOLD_STRING_LEN) return null;
        return out + base.slice(pos);
      }
      if (re.unicode && re.lastIndex + 1 < base.length) {
        const hi = base.charCodeAt(re.lastIndex);
        const lo = base.charCodeAt(re.lastIndex + 1);
        re.lastIndex += hi >= 0xd800 && hi <= 0xdbff && lo >= 0xdc00 && lo <= 0xdfff ? 2 : 1;
      } else {
        re.lastIndex += 1;
      }
    }
  }
  return null;
}

function applyReplaceAcrossBases(prop, baseVals, pat, repls, out, asLiteral = false, state = null) {
  for (const base of baseVals) {
    if (base.length > MAX_FOLD_STRING_LEN) {
      markFoldOverflow(state);
      continue;
    }
    for (const r of repls) {
      const res =
        typeof pat === 'string'
          ? boundedReplaceByString(base, pat, r, prop === 'replaceAll', asLiteral)
          : boundedReplaceByRegex(base, pat, r, asLiteral);
      if (res !== null && res.length <= MAX_FOLD_STRING_LEN) out.push(res);
      else markFoldOverflow(state);
    }
  }
}

const STATEFUL_CALLBACK_NODE_TYPES = new Set([
  'UpdateExpression',
  'AssignmentExpression',
  'YieldExpression',
  'AwaitExpression',
]);

function isStatefulCallbackAstNode(node, disallowCalls) {
  if (STATEFUL_CALLBACK_NODE_TYPES.has(node.type)) return true;
  if (node.type === 'UnaryExpression' && node.operator === 'delete') return true;
  if (node.type === 'Identifier' && node.name === 'arguments') return true;
  return disallowCalls && (node.type === 'CallExpression' || node.type === 'NewExpression' || node.type === 'MemberExpression');
}

function astSubtreeHasStatefulCallbackNode(node, disallowCalls, depth = 0) {
  if (!node || typeof node !== 'object') return false;
  if (depth > 24) return true;
  if (isStatefulCallbackAstNode(node, disallowCalls)) return true;
  if (depth > 0 && AST_FUNCTION_TYPES.has(node.type)) return false;
  for (const key of Object.keys(node)) {
    if (key === 'loc' || key === 'start' || key === 'end' || key === 'range') continue;
    const val = node[key];
    if (Array.isArray(val)) {
      if (val.some((item) => astSubtreeHasStatefulCallbackNode(item, disallowCalls, depth + 1))) return true;
    } else if (val && typeof val.type === 'string' && astSubtreeHasStatefulCallbackNode(val, disallowCalls, depth + 1)) {
      return true;
    }
  }
  return false;
}

function isReplaceCallbackUnsafeToFold(fnNode, isMultiMatch) {
  const params = Array.isArray(fnNode.params) ? fnNode.params : [];
  if (params.length > 1 || params.some((p) => p && p.type === 'RestElement')) return true;
  if (params.some((p) => astSubtreeHasStatefulCallbackNode(p, isMultiMatch, 0))) return true;
  return astSubtreeHasStatefulCallbackNode(fnNode.body, isMultiMatch, 0);
}

function isMultiMatchStringPattern(prop, baseVals, pat) {
  if (prop !== 'replaceAll') return false;
  if (pat === '') return true;
  return baseVals.some((b) => {
    const first = b.indexOf(pat);
    return first >= 0 && b.indexOf(pat, first + pat.length) >= 0;
  });
}

function resolveReplaceCallbackStrings(replRec, matchStr, state, isMultiMatch = false) {
  if (!replRec || !state) return [];
  const out = [];
  const argRecs = [makeStringRec(matchStr)];
  const evalFn = (fnNode, callArgs, boundThisRec = null) => {
    if (isReplaceCallbackUnsafeToFold(fnNode, isMultiMatch)) {
      markFoldOverflow(state);
      return;
    }
    const retRec = evalUserFnCallReturnRec(fnNode, callArgs, state, 1, null, boundThisRec);
    if (hasRecOverflowOrNonExactIndex(retRec)) {
      markFoldOverflow(state);
    }
    const strs = recToCoercibleStrings(retRec, null, state);
    if (strs.length === 0) markFoldOverflow(state);
    out.push(...strs);
  };
  for (const fnNode of replRec.fnNodes) {
    evalFn(fnNode, argRecs, null);
  }
  for (const bf of replRec.boundFnNodes) {
    evalFn(bf.fnNode, bf.args.concat(argRecs), bf.boundThisRec || null);
  }
  if (replRec.specialTags.size > 0 || replRec.boundCalls.length > 0) {
    markFoldOverflow(state);
  }
  const deduped = dedupeStrings(out, MAX_CONST_CANDIDATES, state);
  if (isMultiMatch && (deduped.length >= 2 || replRec.fnNodes.length + replRec.boundFnNodes.length >= 2)) {
    markFoldOverflow(state);
  }
  return deduped;
}

function applyReplaceRegexPatterns(prop, baseVals, regexVals, staticRepls, hasCallback, state, out) {
  if (regexVals.length > 0 && hasCallback) {
    markFoldOverflow(state);
    return;
  }
  for (const rx of regexVals) {
    if (!isLinearTimeSafeRegex(rx.pattern, rx.flags)) {
      markFoldOverflow(state);
      continue;
    }
    let re;
    try {
      re = new RegExp(rx.pattern, rx.flags);
    } catch (err) {
      if (err instanceof SyntaxError) {
        markFoldOverflow(state);
        continue;
      }
      throw err;
    }
    if (staticRepls.length > 0 && (prop !== 'replaceAll' || re.global)) {
      applyReplaceAcrossBases(prop, baseVals, re, staticRepls, out, false, state);
    }
  }
}

function evalStringReplaceLikeFromRecs(prop, baseVals, argRecs, state = null) {
  if (argRecs.length < 2) {
    markFoldOverflow(state);
    return [];
  }
  const patRec = argRecs[0];
  const replRec = argRecs[1];
  if (
    (patRec &&
      ((patRec.metaProps && lookupMetaProp(patRec, INTERNAL_SENTINEL_KEYS.SYMBOL_REPLACE, state)) ||
        patRec.flags.has(OBJ_FLAG.HAS_DYNAMIC_KEY) ||
        hasRecOverflowOrNonExactIndex(patRec))) ||
    hasRecOverflowOrNonExactIndex(replRec)
  ) {
    markFoldOverflow(state);
    return [];
  }
  const hasCallback = Boolean(
    replRec &&
      (replRec.fnNodes.length > 0 ||
        replRec.boundFnNodes.length > 0 ||
        replRec.specialTags.size > 0 ||
        replRec.boundCalls.length > 0)
  );
  const staticRepls = recToCoercibleStrings(replRec, null, state, { ignoreFn: true });
  if (staticRepls.length === 0 && !hasCallback) {
    markFoldOverflow(state);
    return [];
  }
  const patStrings = recToCoercibleStrings(patRec, null, state, { ignoreRegex: true });
  if (patRec.regexVals.length === 0 && patStrings.length === 0) {
    markFoldOverflow(state);
    return [];
  }
  const out = [];
  applyReplaceRegexPatterns(prop, baseVals, patRec.regexVals, staticRepls, hasCallback, state, out);
  for (const pat of patStrings) {
    if (staticRepls.length > 0) applyReplaceAcrossBases(prop, baseVals, pat, staticRepls, out, false, state);
    if (hasCallback) {
      const multiMatch = isMultiMatchStringPattern(prop, baseVals, pat);
      const cbRepls = resolveReplaceCallbackStrings(replRec, pat, state, multiMatch);
      if (cbRepls.length > 0) applyReplaceAcrossBases(prop, baseVals, pat, cbRepls, out, true, state);
    }
  }
  return dedupeStrings(out, MAX_CONST_CANDIDATES, state);
}

function applyStringCharOrRepeatSingle(prop, base, n, state) {
  if (prop === 'charAt') return base.charAt(n);
  if (prop === 'at') {
    const ch = base.at(n);
    if (typeof ch === 'string') return ch;
    markFoldOverflow(state);
    return null;
  }
  const intN = toIntegerIndexOrNull(n);
  if (intN === null || intN < 0) return null;
  if (intN <= MAX_FOLD_STRING_LEN && base.length * intN <= MAX_FOLD_STRING_LEN) return base.repeat(intN);
  if (base.length > 0) markFoldOverflow(state);
  return null;
}

function evalStringCharOrRepeat(prop, baseVals, nums, state = null) {
  const out = [];
  for (const base of baseVals) {
    for (const n of nums) {
      const val = applyStringCharOrRepeatSingle(prop, base, n, state);
      if (val !== null) out.push(val);
    }
  }
  return dedupeStrings(out, MAX_CONST_CANDIDATES, state);
}

function evalStringPadMethod(prop, baseVals, nums, fills, state = null) {
  const out = [];
  for (const base of baseVals) {
    for (const n of nums) {
      const intN = toIntegerIndexOrNull(n);
      if (intN === null) {
        markFoldOverflow(state);
        continue;
      }
      if (intN < 0) {
        out.push(base);
        continue;
      }
      if (intN > MAX_FOLD_STRING_LEN) {
        markFoldOverflow(state);
        continue;
      }
      for (const f of fills) out.push(prop === 'padStart' ? base.padStart(intN, f) : base.padEnd(intN, f));
    }
  }
  return dedupeStrings(out, MAX_CONST_CANDIDATES, state);
}

function evalStringNormalizeMethod(baseVals, argRecs, state = null) {
  const hasExplicitForm = Array.isArray(argRecs) && argRecs.length >= 1;
  let forms;
  if (!hasExplicitForm) {
    forms = ['NFC'];
  } else {
    const formRec = argRecs[0];
    if (
      !formRec ||
      hasRecOverflowOrNonExactIndex(formRec)
    ) {
      markFoldOverflow(state);
      return [];
    }
    forms = recToCoercibleStrings(formRec, null, state);
    if (forms.length === 0) {
      markFoldOverflow(state);
      return [];
    }
  }
  const validForms = new Set(['NFC', 'NFD', 'NFKC', 'NFKD']);
  const out = [];
  for (const base of baseVals) {
    for (const f of forms) {
      if (validForms.has(f)) out.push(base.normalize(f));
    }
  }
  return dedupeStrings(out, MAX_CONST_CANDIDATES, state);
}

function evalStringConcatFromRecs(baseVals, argRecs, state) {
  let acc = baseVals;
  for (const aRec of argRecs) {
    if (hasRecOverflowOrNonExactIndex(aRec)) markFoldOverflow(state);
    const part = recToCoercibleStrings(aRec, null, state);
    if (part.length === 0) {
      markFoldOverflow(state);
      return acc.filter((s) => isDangerousUriString(s));
    }
    acc = combineCandidateLists(acc, part, MAX_CONST_CANDIDATES, state);
  }
  return acc;
}

function resolveDefaultNumbers(argRec, hasArg = false, state = null) {
  if (!hasArg) return [0];
  if (hasRecOverflowOrNonExactIndex(argRec) || recHasNonFiniteCoercibleNumber(argRec, state)) {
    markFoldOverflow(state);
    return null;
  }
  const parsed = argRec ? recToCoercibleNumbers(argRec, state) : [];
  if (parsed.length === 0) {
    markFoldOverflow(state);
    return null;
  }
  return parsed;
}

function evalStringPadFromRecs(prop, baseVals, argRecs, state = null) {
  const nums = resolveDefaultNumbers(argRecs[0], argRecs.length >= 1, state);
  if (!nums) return [];
  if (argRecs.length >= 2 && hasRecOverflowOrNonExactIndex(argRecs[1])) {
    markFoldOverflow(state);
    return [];
  }
  const fills = argRecs.length >= 2 && argRecs[1] ? recToCoercibleStrings(argRecs[1], null, state) : [' '];
  if (argRecs.length >= 2 && fills.length === 0) {
    markFoldOverflow(state);
    return [];
  }
  return evalStringPadMethod(prop, baseVals, nums, fills, state);
}

function evalStringCharOrRepeatFromRecs(prop, baseVals, argRecs, state) {
  const nums = resolveDefaultNumbers(argRecs[0], argRecs.length >= 1, state);
  return nums ? evalStringCharOrRepeat(prop, baseVals, nums, state) : [];
}

function evalStringLocaleCaseMethod(prop, baseVals, argRecs, state = null) {
  const out = [];
  const hasExplicitLoc = Array.isArray(argRecs) && argRecs.length >= 1;
  if (hasExplicitLoc) {
    const locRec = argRecs[0];
    if (!locRec || hasRecOverflowOrNonExactIndex(locRec)) {
      markFoldOverflow(state);
      return [];
    }
    const locs = recToCoercibleStrings(locRec, null, state);
    if (locs.length === 0) {
      markFoldOverflow(state);
      return [];
    }
    for (const base of baseVals) {
      for (const loc of locs) {
        try {
          out.push(prop === 'toLocaleLowerCase' ? base.toLocaleLowerCase(loc) : base.toLocaleUpperCase(loc));
        } catch (err) {
          if (err instanceof RangeError) {
            markFoldOverflow(state);
            continue;
          }
          throw err;
        }
      }
    }
    return dedupeStrings(out, MAX_CONST_CANDIDATES, state);
  }
  for (const base of baseVals) {
    if (/[^\x00-\x7f]/.test(base)) {
      markFoldOverflow(state);
      continue;
    }
    out.push(prop === 'toLocaleLowerCase' ? base.toLowerCase() : base.toUpperCase());
  }
  return dedupeStrings(out, MAX_CONST_CANDIDATES, state);
}

const STRING_PROTO_HANDLERS = freezeNullProto({
  concat: (_prop, baseVals, argRecs, state) => evalStringConcatFromRecs(baseVals, argRecs, state),
  slice: (prop, baseVals, argRecs, state) => evalStringSliceLikeFromRecs(prop, baseVals, argRecs, state),
  substring: (prop, baseVals, argRecs, state) => evalStringSliceLikeFromRecs(prop, baseVals, argRecs, state),
  substr: (prop, baseVals, argRecs, state) => evalStringSliceLikeFromRecs(prop, baseVals, argRecs, state),
  replace: (prop, baseVals, argRecs, state) => evalStringReplaceLikeFromRecs(prop, baseVals, argRecs, state),
  replaceAll: (prop, baseVals, argRecs, state) => evalStringReplaceLikeFromRecs(prop, baseVals, argRecs, state),
  charAt: (prop, baseVals, argRecs, state) => evalStringCharOrRepeatFromRecs(prop, baseVals, argRecs, state),
  at: (prop, baseVals, argRecs, state) => evalStringCharOrRepeatFromRecs(prop, baseVals, argRecs, state),
  repeat: (prop, baseVals, argRecs, state) => evalStringCharOrRepeatFromRecs(prop, baseVals, argRecs, state),
  padStart: (prop, baseVals, argRecs, state) => evalStringPadFromRecs(prop, baseVals, argRecs, state),
  padEnd: (prop, baseVals, argRecs, state) => evalStringPadFromRecs(prop, baseVals, argRecs, state),
  normalize: (_prop, baseVals, argRecs, state) => evalStringNormalizeMethod(baseVals, argRecs, state),
  toLocaleLowerCase: (prop, baseVals, argRecs, state) => evalStringLocaleCaseMethod(prop, baseVals, argRecs, state),
  toLocaleUpperCase: (prop, baseVals, argRecs, state) => evalStringLocaleCaseMethod(prop, baseVals, argRecs, state),
});

function evalStringPrototypeMethodFromRecs(prop, baseVals, argRecs, state = null) {
  if (baseVals.length === 0) return [];
  const handler = Object.hasOwn(STRING_PROTO_HANDLERS, prop) ? STRING_PROTO_HANDLERS[prop] : null;
  if (handler) return handler(prop, baseVals, argRecs, state);
  return dedupeStrings(baseVals.map((s) => applyStringZeroArgMethod(prop, s)).filter((v) => v !== null), MAX_CONST_CANDIDATES, state);
}

function concatArrayCandidatePairs(accArrays, subArrays, state = null) {
  const next = [];
  for (const a of accArrays) {
    for (const s of subArrays) {
      if (next.length >= MAX_ARR_CANDIDATES) {
        markFoldOverflow(state);
        return next;
      }
      const joined = a.concat(s);
      if (joined.length > MAX_ARR_ITEMS) markFoldOverflow(state);
      next.push(joined.slice(0, MAX_ARR_ITEMS));
    }
  }
  return next;
}

function evalArrayConcatTransform(baseItems, safeArgs, state, depth, baseRec = null) {
  if (
    baseRec &&
    (lookupMetaProp(baseRec, INTERNAL_SENTINEL_KEYS.SYMBOL_IS_CONCAT_SPREADABLE, state) ||
      baseRec.flags.has(OBJ_FLAG.HAS_DYNAMIC_KEY))
  ) {
    markFoldOverflow(state);
  }
  let accArrays = [baseItems.slice()];
  for (const arg of safeArgs) {
    const argRec = extractAstRhsRec(arg, state, depth + 1);
    const subArrays = evalStaticArrayCandidates(arg, state, depth + 1);
    const argOv = collectArrOverflowRec(arg, state, depth + 1);
    if (argOv && !isRecEmpty(argOv)) markFoldOverflow(state);
    const hasScalarBranch = Boolean(
      argRec &&
        (argRec.constVals.size > 0 ||
          argRec.coercedVals.size > 0 ||
          argRec.numVals.size > 0 ||
          recHasNonPrimitiveBranch(argRec) ||
          argRec.flags.has(OBJ_FLAG.HAS_NON_STR_NUM_PRIMITIVE) ||
          argRec.flags.has(OBJ_FLAG.HAS_UNRESOLVED_VALUE) ||
          argRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW))
    );
    if (
      argRec &&
      (lookupMetaProp(argRec, INTERNAL_SENTINEL_KEYS.SYMBOL_IS_CONCAT_SPREADABLE, state) ||
        argRec.flags.has(OBJ_FLAG.HAS_DYNAMIC_KEY))
    ) {
      markFoldOverflow(state);
    }
    if (subArrays.length > 0) {
      if (hasScalarBranch) markFoldOverflow(state);
      const prevAccArrays = accArrays;
      accArrays = concatArrayCandidatePairs(prevAccArrays, subArrays, state);
      if (hasScalarBranch) {
        const scalarArrays = prevAccArrays.map((a) => {
          if (a.length + 1 > MAX_ARR_ITEMS) markFoldOverflow(state);
          return a.concat([argRec]).slice(0, MAX_ARR_ITEMS);
        });
        accArrays = accArrays.concat(scalarArrays).slice(0, MAX_ARR_CANDIDATES);
      }
    } else {
      if (
        argRec &&
        (lookupMetaProp(argRec, INTERNAL_SENTINEL_KEYS.SYMBOL_IS_CONCAT_SPREADABLE, state) ||
          argRec.flags.has(OBJ_FLAG.HAS_DYNAMIC_KEY) ||
          argRec.protoRefs.size > 0 ||
          Boolean(argRec.objOverflow) ||
          argRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW))
      ) {
        markFoldOverflow(state);
      }
      accArrays = accArrays.map((a) => {
        if (a.length + 1 > MAX_ARR_ITEMS) markFoldOverflow(state);
        return a.concat([argRec]).slice(0, MAX_ARR_ITEMS);
      });
    }
  }
  return accArrays;
}

function evalArrayFlatTransform(baseItems, safeArgs = null, state = null, depth = 0) {
  if (safeArgs && safeArgs.length > 0) {
    const depthNums = evalStaticNumberCandidates(safeArgs[0], state, depth + 1);
    if (depthNums.length !== 1 || depthNums[0] !== 1) {
      markFoldOverflow(state);
      return [makeOverflowRec()];
    }
  }
  const flat = [];
  for (const item of baseItems) {
    if (item && item.flags.has(OBJ_FLAG.SPARSE_HOLE)) {
      const hasOtherVal =
        item.constVals.size > 0 ||
        item.numVals.size > 0 ||
        item.arrItems.length > 0 ||
        item.objProps.size > 0 ||
        item.flags.has(OBJ_FLAG.ARRAY_PROTO);
      if (!hasOtherVal) continue;
      markFoldOverflow(state);
    }
    if (item && item.flags.has(OBJ_FLAG.FOLD_OVERFLOW)) markFoldOverflow(state);
    const isArr = Boolean(item && (item.flags.has(OBJ_FLAG.ARRAY_PROTO) || item.arrItems.length > 0));
    const hasScalarBranch = Boolean(
      item &&
        (item.constVals.size > 0 ||
          item.coercedVals.size > 0 ||
          item.numVals.size > 0 ||
          recHasNonPrimitiveBranch(item) ||
          item.flags.has(OBJ_FLAG.HAS_NON_STR_NUM_PRIMITIVE) ||
          item.flags.has(OBJ_FLAG.HAS_UNRESOLVED_VALUE))
    );
    if (isArr) {
      if (item.flags.has(OBJ_FLAG.HAS_DELETED_PROP)) markFoldOverflow(state);
      if (hasScalarBranch) markFoldOverflow(state);
      for (const nested of item.arrItems) {
        if (nested && nested.flags.has(OBJ_FLAG.SPARSE_HOLE)) {
          const nestedHasOther = nested.constVals.size > 0 || nested.numVals.size > 0 || nested.arrItems.length > 0 || nested.objProps.size > 0;
          if (!nestedHasOther) continue;
          markFoldOverflow(state);
        }
        flat.push(nested);
      }
      if (item.arrOverflow && !isRecEmpty(item.arrOverflow)) {
        markFoldOverflow(state);
        flat.push(item.arrOverflow);
      }
      if (hasScalarBranch) flat.push(item);
    } else {
      flat.push(item);
    }
  }
  if (flat.length > MAX_ARR_ITEMS) markFoldOverflow(state);
  return flat.slice(0, MAX_ARR_ITEMS);
}

function evalArraySpliceCopies(baseItems, argRecs, state = null) {
  if (argRecs.length === 0) return [baseItems.slice(0, MAX_ARR_ITEMS)];
  if (
    hasRecOverflowOrNonExactIndex(argRecs[0]) ||
    recHasNonFiniteCoercibleNumber(argRecs[0]) ||
    (argRecs.length >= 2 && (hasRecOverflowOrNonExactIndex(argRecs[1]) || recHasNonFiniteCoercibleNumber(argRecs[1])))
  ) {
    markFoldOverflow(state);
    return [[makeOverflowRec()]];
  }
  const starts = recToCoercibleNumbers(argRecs[0], state);
  if (starts.length === 0) {
    markFoldOverflow(state);
    return [[makeOverflowRec()]];
  }
  let delList;
  if (argRecs.length === 1) delList = [baseItems.length];
  else {
    const dels = recToCoercibleNumbers(argRecs[1], state);
    if (dels.length === 0) {
      markFoldOverflow(state);
      return [[makeOverflowRec()]];
    }
    delList = dels;
  }
  const inserted = argRecs.slice(2);
  const out = [];
  for (const start of starts) {
    for (const delCount of delList) {
      if (out.length >= MAX_ARR_CANDIDATES) {
        markFoldOverflow(state);
        return out;
      }
      const copy = baseItems.slice();
      copy.splice(start, delCount, ...inserted);
      if (copy.length > MAX_ARR_ITEMS) markFoldOverflow(state);
      out.push(copy.slice(0, MAX_ARR_ITEMS));
    }
  }
  return out;
}

function evalArrayWithCopies(baseItems, argRecs, state = null) {
  if (!argRecs[0] || !argRecs[1]) {
    markFoldOverflow(state);
    return [[makeOverflowRec()]];
  }
  const hasIdxOverflow = hasRecOverflowOrNonExactIndex(argRecs[0]) || recHasNonFiniteCoercibleNumber(argRecs[0]);
  if (hasIdxOverflow) {
    markFoldOverflow(state);
    return [[makeOverflowRec()]];
  }
  const idxs = recToCoercibleNumbers(argRecs[0], state);
  if (idxs.length === 0) {
    markFoldOverflow(state);
    return [[makeOverflowRec()]];
  }
  const out = [];
  for (const idx of idxs) {
    const intIdx = toIntegerIndexOrNull(idx);
    if (intIdx === null) {
      markFoldOverflow(state);
      continue;
    }
    const norm = intIdx < 0 ? baseItems.length + intIdx : intIdx;
    if (norm < 0 || norm >= baseItems.length) continue;
    if (out.length >= MAX_ARR_CANDIDATES) {
      markFoldOverflow(state);
      break;
    }
    const copy = baseItems.slice();
    copy[norm] = argRecs[1];
    out.push(copy);
  }
  return out;
}

function evalArraySliceCopies(baseItems, startArgRec, endArgRec, argCount = 0, state = null) {
  const effectiveCount = argCount || (endArgRec ? 2 : startArgRec ? 1 : 0);
  if (
    (effectiveCount >= 1 && (hasRecOverflowOrNonExactIndex(startArgRec) || recHasNonFiniteCoercibleNumber(startArgRec))) ||
    (effectiveCount >= 2 && (hasRecOverflowOrNonExactIndex(endArgRec) || recHasNonFiniteCoercibleNumber(endArgRec)))
  ) {
    markFoldOverflow(state);
    return [[makeOverflowRec()]];
  }
  const sNums = effectiveCount >= 1 && startArgRec ? recToCoercibleNumbers(startArgRec, state) : [];
  if (effectiveCount >= 1 && sNums.length === 0) {
    markFoldOverflow(state);
    return [[makeOverflowRec()]];
  }
  const eNums = effectiveCount >= 2 && endArgRec ? recToCoercibleNumbers(endArgRec, state) : [];
  if (effectiveCount >= 2 && eNums.length === 0) {
    markFoldOverflow(state);
    return [[makeOverflowRec()]];
  }
  const starts = effectiveCount >= 1 ? sNums : [0];
  const ends = effectiveCount >= 2 ? eNums : [undefined];
  const out = [];
  for (const s of starts) {
    for (const e of ends) {
      if (out.length >= MAX_ARR_CANDIDATES) {
        markFoldOverflow(state);
        return out;
      }
      const sliced = baseItems.slice(s, e);
      if (sliced.length > MAX_ARR_ITEMS) markFoldOverflow(state);
      out.push(sliced.slice(0, MAX_ARR_ITEMS));
    }
  }
  return out;
}

function compareSortEntries(a, b) {
  if (a.key < b.key) return -1;
  if (a.key > b.key) return 1;
  return a.idx - b.idx;
}

function buildOverflowSortUnion(baseItems) {
  const unionOv = makeOverflowRec();
  for (const item of baseItems) {
    if (item && !isRecEmpty(item)) mergeRecInto(unionOv, item, 0);
  }
  const len = Math.max(1, Math.min(baseItems.length, MAX_ARR_ITEMS));
  return Array.from({ length: len }, () => cloneRec(unionOv, 0));
}

function evalArraySortCopy(baseItems, state = null) {
  const keyed = [];
  for (let idx = 0; idx < baseItems.length; idx += 1) {
    const rec = baseItems[idx];
    if (
      !rec ||
      hasRecOverflowOrNonExactIndex(rec) ||
      recHasNonPrimitiveBranch(rec) ||
      rec.flags.has(OBJ_FLAG.ARRAY_PROTO) ||
      (rec.arrOverflow && !isRecEmpty(rec.arrOverflow))
    ) {
      markFoldOverflow(state);
      return buildOverflowSortUnion(baseItems);
    }
    const strs = recToCoercibleStrings(rec, null, state);
    if (strs.length !== 1) {
      markFoldOverflow(state);
      return buildOverflowSortUnion(baseItems);
    }
    keyed.push({ rec, key: strs[0], idx });
  }
  keyed.sort(compareSortEntries);
  return keyed.map((entry) => entry.rec);
}

function collectDirectLexicalNames(body) {
  const names = new Set();
  if (!Array.isArray(body)) return names;
  for (const s of body) {
    if (!s) continue;
    if (s.type === 'VariableDeclaration' && (s.kind === 'let' || s.kind === 'const') && Array.isArray(s.declarations)) {
      for (const d of s.declarations) {
        if (d && d.id) {
          for (const n of collectPatternBindingNames(d.id)) names.add(n);
        }
      }
    } else if (s.type === 'ClassDeclaration' && s.id && s.id.type === 'Identifier') {
      names.add(s.id.name);
    }
  }
  return names;
}

function withIsolatedLexicalBlock(state, lexicalNames, safeUrlVars, fn) {
  if (!state || !state.bindings || !lexicalNames || lexicalNames.size === 0) {
    fn();
    return;
  }
  const stack = state._branchUndoStack;
  const topUndo = stack && stack.length > 0 ? stack[stack.length - 1] : null;
  const savedBindings = new Map();
  const undoHad = new Set();
  const savedSafeUrls = new Map();
  for (const name of lexicalNames) {
    savedBindings.set(name, state.bindings.has(name) ? state.bindings.get(name) : UNSET_BINDING);
    if (topUndo && topUndo.has(name)) undoHad.add(name);
    state.bindings.set(name, createEmptyRec());
    if (safeUrlVars) {
      savedSafeUrls.set(name, safeUrlVars.has(name));
      safeUrlVars.delete(name);
    }
  }
  bumpEvalMemoEpoch(state);
  try {
    fn();
  } finally {
    for (const [name, prev] of savedBindings.entries()) {
      if (prev === UNSET_BINDING) state.bindings.delete(name);
      else state.bindings.set(name, prev);
      if (topUndo && !undoHad.has(name)) topUndo.delete(name);
    }
    if (safeUrlVars) {
      for (const [name, had] of savedSafeUrls.entries()) {
        if (had) safeUrlVars.add(name);
        else safeUrlVars.delete(name);
      }
    }
    bumpEvalMemoEpoch(state);
  }
}

function emitLocalBranchBinding(name, rec, state, preserve) {
  applyBindingRec(name, rec, state, preserve || (state && state._preserveBranchDepth > 0));
}

function collectReturnFromBlock(body, childState, retRec, depth, budget, isRootFnBody = false) {
  const runStmts = () => {
    for (const s of body) {
      collectReturnExprsFromStmt(s, childState, retRec, depth, budget);
      if (budget.steps >= 128) {
        budget.overflow = true;
        break;
      }
    }
  };
  if (isRootFnBody) {
    runStmts();
    return;
  }
  const lexicals = collectDirectLexicalNames(body);
  withIsolatedLexicalBlock(childState, lexicals, budget && budget.safeUrlVars ? budget.safeUrlVars : null, runStmts);
}

function collectNestedYieldsFromExpr(node, childState, retRec, depth, budget) {
  if (!node || typeof node !== 'object' || !retRec || !budget || !budget.isGenerator || budget.steps >= 128) return;
  if (Array.isArray(node)) {
    for (const item of node) collectNestedYieldsFromExpr(item, childState, retRec, depth, budget);
    return;
  }
  if (AST_FUNCTION_TYPES.has(node.type) || node.type === 'ClassExpression' || node.type === 'ClassDeclaration') return;
  if (node.type === 'YieldExpression') {
    recordYieldedRec(node, childState, retRec, depth);
  }
  for (const key of Object.keys(node)) {
    if (!NON_VALUE_SKIP_KEYS.has(key)) {
      collectNestedYieldsFromExpr(node[key], childState, retRec, depth, budget);
    }
  }
}

const SAFE_HTTP_PROTOCOLS = new Set(['https:', 'http:']);

function isPureNativeUrlCtorRec(rec) {
  if (!rec || !rec.flags.has(OBJ_FLAG.URL_CTOR)) return false;
  return !(
    rec.flags.has(OBJ_FLAG.HAS_UNRESOLVED_VALUE) ||
    rec.flags.has(OBJ_FLAG.FOLD_OVERFLOW) ||
    rec.flags.has(OBJ_FLAG.CALLABLE_OVERFLOW) ||
    rec.flags.has(OBJ_FLAG.DYNAMIC_STRING) ||
    rec.flags.has(OBJ_FLAG.NON_EXACT_STRING) ||
    rec.fnNodes.length > 0 ||
    rec.classNodes.length > 0 ||
    rec.boundFnNodes.length > 0 ||
    rec.objProps.size > 0 ||
    rec.constVals.size > 0 ||
    rec.numVals.size > 0 ||
    rec.arrItems.length > 0 ||
    Boolean(rec.objOverflow) ||
    Boolean(rec.arrOverflow) ||
    rec.protoRefs.size > 0
  );
}

function isGlobalCtorMutated(state, name) {
  const root = getRootEvalState(state);
  const sharedGlobal = (root && root.bundleCtx && root.bundleCtx.sharedGlobalRec) || (root ? root.sharedGlobalRec : null);
  if (sharedGlobal) {
    if (sharedGlobal.objProps.has(name) || sharedGlobal.objOverflow || sharedGlobal.flags.has(OBJ_FLAG.HAS_DYNAMIC_KEY)) {
      return true;
    }
  }
  for (const gName of GLOBAL_OBJ_NAMES) {
    const gRec = getBindingRec(state, gName);
    if (!gRec) continue;
    if (gRec.objProps.has(name) || gRec.objOverflow || gRec.flags.has(OBJ_FLAG.HAS_DYNAMIC_KEY)) {
      return true;
    }
  }
  return false;
}

function isProvenPureGlobalObjectNode(node, state, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 6) return false;
  const cands = expandAstCandidates(node, 0, state);
  if (cands.length === 0) return false;
  for (const c of cands) {
    if (c.type === 'ChainExpression') {
      if (!isProvenPureGlobalObjectNode(c.expression, state, depth + 1)) return false;
      continue;
    }
    if (c.type !== 'Identifier') return false;
    const rec = getBindingRec(state, c.name);
    if (GLOBAL_OBJ_NAMES.has(c.name)) {
      if (isDeclaredInLexicalChain(state && state.evalScopeInfo, c.name)) return false;
      if (rec && (rec.flags.has(OBJ_FLAG.PLAIN_OBJECT) || rec.fnNodes.length > 0 || rec.classNodes.length > 0 || rec.arrItems.length > 0 || rec.constVals.size > 0 || rec.numVals.size > 0 || rec.protoRefs.size > 0 || rec.flags.has(OBJ_FLAG.HAS_UNRESOLVED_VALUE) || rec.flags.has(OBJ_FLAG.FOLD_OVERFLOW))) {
        return false;
      }
      continue;
    }
    if (!rec || !rec.flags.has(OBJ_FLAG.GLOBAL)) return false;
    if (
      rec.flags.has(OBJ_FLAG.PLAIN_OBJECT) ||
      rec.flags.has(OBJ_FLAG.HAS_UNRESOLVED_VALUE) ||
      rec.flags.has(OBJ_FLAG.FOLD_OVERFLOW) ||
      rec.flags.has(OBJ_FLAG.NON_EXACT_STRING) ||
      rec.fnNodes.length > 0 ||
      rec.boundFnNodes.length > 0 ||
      rec.classNodes.length > 0 ||
      rec.arrItems.length > 0 ||
      rec.constVals.size > 0 ||
      rec.numVals.size > 0 ||
      rec.protoRefs.size > 0
    ) {
      return false;
    }
  }
  return true;
}

function isProvenNativeUrlCtorNode(node, state, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 6) return false;
  if (node.type === 'ChainExpression') return isProvenNativeUrlCtorNode(node.expression, state, depth + 1);
  if (node.type === 'Identifier') {
    if (node.name === 'URL') {
      if (isGlobalCtorMutated(state, 'URL')) return false;
      const rec = getBindingRec(state, 'URL');
      if (!rec) return !isDeclaredInLexicalChain(state && state.evalScopeInfo, 'URL');
      return isPureNativeUrlCtorRec(rec);
    }
    const cands = expandAstCandidates(node, 0, state);
    if (cands.length === 0) return false;
    return cands.every((c) => c !== node && isProvenNativeUrlCtorNode(c, state, depth + 1));
  }
  if (node.type === 'MemberExpression') {
    const props = extractMemberPropertyCandidates(node, state);
    if (props.length !== 1 || props[0] !== 'URL') return false;
    if (!isProvenPureGlobalObjectNode(node.object, state, depth + 1)) return false;
    if (isGlobalCtorMutated(state, 'URL')) return false;
    return true;
  }
  return false;
}

function isVerifiedUrlParseOrNewExpr(expr, state) {
  if (!expr || typeof expr !== 'object') return false;
  if (expr.type === 'NewExpression' && expr.callee) {
    return isProvenNativeUrlCtorNode(expr.callee, state, 0);
  }
  if (expr.type === 'CallExpression' && expr.callee && expr.callee.type === 'MemberExpression') {
    const props = extractMemberPropertyCandidates(expr.callee, state);
    return props.length === 1 && props[0] === 'parse' && isProvenNativeUrlCtorNode(expr.callee.object, state, 0);
  }
  return false;
}

function extractUrlProtocolEqualityGuard(expr, safeUrlVars) {
  if (!expr || expr.type !== 'BinaryExpression' || expr.operator !== '===') return null;
  const checkPair = (mem, lit) => {
    if (
      !mem ||
      mem.type !== 'MemberExpression' ||
      mem.computed ||
      !mem.object ||
      mem.object.type !== 'Identifier' ||
      !mem.property ||
      mem.property.type !== 'Identifier' ||
      mem.property.name !== 'protocol' ||
      !safeUrlVars.has(mem.object.name)
    ) {
      return null;
    }
    if (!lit || lit.type !== 'Literal' || typeof lit.value !== 'string' || !SAFE_HTTP_PROTOCOLS.has(lit.value)) {
      return null;
    }
    return { varName: mem.object.name, protocols: [lit.value] };
  };
  return checkPair(expr.left, expr.right) || checkPair(expr.right, expr.left);
}

function extractSafeUrlProtocolGuard(testExpr, safeUrlVars) {
  if (!testExpr || !safeUrlVars || safeUrlVars.size === 0) return null;
  const direct = extractUrlProtocolEqualityGuard(testExpr, safeUrlVars);
  if (direct) return direct;
  if (testExpr.type === 'LogicalExpression' && testExpr.operator === '&&') {
    return extractSafeUrlProtocolGuard(testExpr.left, safeUrlVars) || extractSafeUrlProtocolGuard(testExpr.right, safeUrlVars);
  }
  if (testExpr.type === 'LogicalExpression' && testExpr.operator === '||') {
    const left = extractSafeUrlProtocolGuard(testExpr.left, safeUrlVars);
    const right = extractSafeUrlProtocolGuard(testExpr.right, safeUrlVars);
    if (left && right && left.varName === right.varName) {
      return { varName: left.varName, protocols: dedupeStrings([...left.protocols, ...right.protocols]) };
    }
  }
  return null;
}

function patternMutatesIdent(pat, identName, depth = 0) {
  if (!pat || typeof pat !== 'object' || depth > 16) return true;
  if (pat.type === 'Identifier') return pat.name === identName;
  if (pat.type === 'MemberExpression') {
    let cur = pat;
    while (cur && cur.type === 'MemberExpression') cur = cur.object;
    return Boolean(cur && cur.type === 'Identifier' && cur.name === identName);
  }
  if (pat.type === 'ObjectPattern' && Array.isArray(pat.properties)) {
    return pat.properties.some((p) => {
      if (!p) return false;
      if (p.type === 'RestElement') return patternMutatesIdent(p.argument, identName, depth + 1);
      return p.type === 'Property' && patternMutatesIdent(p.value, identName, depth + 1);
    });
  }
  if (pat.type === 'ArrayPattern' && Array.isArray(pat.elements)) {
    return pat.elements.some((el) => el && patternMutatesIdent(el, identName, depth + 1));
  }
  if (pat.type === 'AssignmentPattern') return patternMutatesIdent(pat.left, identName, depth + 1);
  if (pat.type === 'RestElement') return patternMutatesIdent(pat.argument, identName, depth + 1);
  return false;
}

function astSubtreeMutatesIdent(node, identName, depth = 0, parent = null, parentKey = null) {
  if (!node || typeof node !== 'object' || depth > 16) return true;
  if (AST_FUNCTION_TYPES.has(node.type)) {
    return astSubtreeReferencesIdent(node.body, identName, depth + 1);
  }
  if (node.type === 'Identifier' && node.name === identName) {
    if (parent && parent.type === 'VariableDeclarator' && parentKey === 'id') return false;
    const isDirectPropRead =
      parent &&
      parent.type === 'MemberExpression' &&
      parentKey === 'object' &&
      !parent.computed &&
      parent.property &&
      parent.property.type === 'Identifier' &&
      (parent.property.name === 'href' || parent.property.name === 'protocol' || parent.property.name === 'origin' || parent.property.name === 'pathname' || parent.property.name === 'search' || parent.property.name === 'hash' || parent.property.name === 'host' || parent.property.name === 'hostname' || parent.property.name === 'port');
    const isTruthyOrNullishGuardRead = Boolean(
      parent &&
        ((parent.type === 'LogicalExpression' && parent.operator === '&&' && parentKey === 'left') ||
          (parent.type === 'UnaryExpression' && (parent.operator === '!' || parent.operator === 'typeof')) ||
          (parent.type === 'IfStatement' && parentKey === 'test') ||
          (parent.type === 'BinaryExpression' &&
            (parent.operator === '===' || parent.operator === '!==' || parent.operator === '==' || parent.operator === '!=') &&
            ((parentKey === 'left' && parent.right && (parent.right.type === 'Literal' || (parent.right.type === 'Identifier' && parent.right.name === 'undefined'))) ||
              (parentKey === 'right' && parent.left && (parent.left.type === 'Literal' || (parent.left.type === 'Identifier' && parent.left.name === 'undefined'))))))
    );
    if (!isDirectPropRead && !isTruthyOrNullishGuardRead) return true;
  }
  if (node.type === 'UpdateExpression' && node.argument) {
    if (patternMutatesIdent(node.argument, identName, depth + 1)) return true;
  }
  if (node.type === 'UnaryExpression' && node.operator === 'delete' && node.argument) {
    if (patternMutatesIdent(node.argument, identName, depth + 1)) return true;
  }
  if (node.type === 'AssignmentExpression' && node.left) {
    if (patternMutatesIdent(node.left, identName, depth + 1)) return true;
  }
  if ((node.type === 'ForOfStatement' || node.type === 'ForInStatement') && node.left) {
    if (node.left.type !== 'VariableDeclaration' && patternMutatesIdent(node.left, identName, depth + 1)) return true;
  }
  if (node.type === 'CallExpression' && Array.isArray(node.arguments)) {
    for (const arg of node.arguments) {
      if (arg && arg.type === 'Identifier' && arg.name === identName) return true;
    }
  }
  for (const key of Object.keys(node)) {
    if (NON_VALUE_SKIP_KEYS.has(key)) continue;
    const val = node[key];
    if (Array.isArray(val)) {
      if (val.some((it) => astSubtreeMutatesIdent(it, identName, depth + 1, node, key))) return true;
    } else if (val && typeof val.type === 'string' && astSubtreeMutatesIdent(val, identName, depth + 1, node, key)) {
      return true;
    }
  }
  return false;
}

function astSubtreeReferencesIdent(node, identName, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 16) return true;
  if (node.type === 'Identifier' && node.name === identName) return true;
  for (const key of Object.keys(node)) {
    if (NON_VALUE_SKIP_KEYS.has(key)) continue;
    const val = node[key];
    if (Array.isArray(val)) {
      if (val.some((it) => astSubtreeReferencesIdent(it, identName, depth + 1))) return true;
    } else if (val && typeof val.type === 'string' && astSubtreeReferencesIdent(val, identName, depth + 1)) {
      return true;
    }
  }
  return false;
}

function collectReturnFromVarDecl(declarations, childState, retRec, depth, budget, declKind = 'let') {
  for (const d of declarations) {
    if (!d || !d.id || !d.init) continue;
    collectReturnEffectsInExpr(d.init, childState, retRec, depth, budget);
    applyAstPatternBindings(d.id, d.init, childState, (n, r, preserve) => emitLocalBranchBinding(n, r, childState, preserve));
    if (d.id.type === 'Identifier') recordLocalContainerAlias(d.id.name, d.init, childState);
    if (budget && budget.safeUrlVars && d.id.type === 'Identifier') {
      if (declKind === 'const' && isVerifiedUrlParseOrNewExpr(d.init, childState)) {
        budget.safeUrlVars.add(d.id.name);
      } else {
        budget.safeUrlVars.delete(d.id.name);
      }
    }
  }
}

function recordYieldedRec(yieldExpr, childState, retRec, depth) {
  if (!yieldExpr || !yieldExpr.argument) return;
  const valRec = extractAstRhsRec(yieldExpr.argument, childState, depth + 1);
  if (yieldExpr.delegate) {
    for (const item of valRec.arrItems) {
      if (retRec.arrItems.length < MAX_ARR_ITEMS) retRec.arrItems.push(cloneRec(item, 0));
      else {
        mergeIntoOverflowSlot(retRec, OVERFLOW_SLOT.ARR, item, 0);
        retRec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
      }
    }
    if (valRec.arrOverflow && !isRecEmpty(valRec.arrOverflow)) {
      mergeIntoOverflowSlot(retRec, OVERFLOW_SLOT.ARR, valRec.arrOverflow, 0);
      retRec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
    }
    const innerYielded = getMetaProp(valRec, INTERNAL_SENTINEL_KEYS.YIELDED);
    if (innerYielded) setMetaProp(retRec, INTERNAL_SENTINEL_KEYS.YIELDED, innerYielded);
    return;
  }
  if (retRec.arrItems.length < MAX_ARR_ITEMS) retRec.arrItems.push(cloneRec(valRec, 0));
  else {
    mergeIntoOverflowSlot(retRec, OVERFLOW_SLOT.ARR, valRec, 0);
    retRec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
  }
  setMetaProp(retRec, INTERNAL_SENTINEL_KEYS.YIELDED, valRec);
}

function widenReturnTargetPattern(pat, childState, budget, addLoopCounter = false) {
  if (!pat || typeof pat !== 'object') return;
  const ov = makeOverflowRec();
  if (addLoopCounter) ov.flags.add(OBJ_FLAG.LOOP_COUNTER);
  if (pat.type === 'Identifier') {
    if (budget && budget.safeUrlVars) budget.safeUrlVars.delete(pat.name);
    emitLocalBranchBinding(pat.name, ov, childState, true);
    propagateContainerAliasMutation(pat.name, ov, childState, (n, r, fp) => emitLocalBranchBinding(n, r, childState, fp), false);
    return;
  }
  if (pat.type === 'MemberExpression') {
    const pathInfo = extractContainerAccessPath(pat.object, childState);
    if (pathInfo) {
      if (budget && budget.safeUrlVars && pathInfo.rootName) budget.safeUrlVars.delete(pathInfo.rootName);
      const prevRoot = resolveContainerRootRec(pathInfo, childState);
      const nextRoot = prevRoot ? cloneRec(prevRoot, 0) : createEmptyRec();
      mutateAtContainerPath(nextRoot, pathInfo.segments, 0, (leafRec) => {
        applyMemberWriteToRec(leafRec, pat, ov, childState, '=', null, false, false, null);
        return true;
      });
      const fin = finalizeContainerMutation(pathInfo, nextRoot, childState);
      if (fin && fin.name) {
        emitLocalBranchBinding(fin.name, fin.rec, childState, true);
        propagateContainerAliasMutation(fin.name, fin.rec, childState, (n, r, fp) => emitLocalBranchBinding(n, r, childState, fp), false);
      }
    }
    return;
  }
  for (const name of collectPatternBindingNames(pat, [], 0, childState)) {
    if (budget && budget.safeUrlVars) budget.safeUrlVars.delete(name);
    emitLocalBranchBinding(name, ov, childState, true);
  }
}

function collectReturnEffectsInExpr(expr, childState, retRec, depth, budget, exprDepth = 0) {
  if (!expr || typeof expr !== 'object' || exprDepth > 20) return;
  if (budget) {
    if (budget.steps >= 256) {
      budget.overflow = true;
      return;
    }
    budget.steps += 1;
  }
  if (Array.isArray(expr)) {
    for (const item of expr) collectReturnEffectsInExpr(item, childState, retRec, depth, budget, exprDepth + 1);
    return;
  }
  if (AST_FUNCTION_TYPES.has(expr.type) || expr.type === 'ClassDeclaration' || expr.type === 'ClassExpression') return;
  if (expr.type === 'YieldExpression' && retRec) {
    if (expr.argument) collectReturnEffectsInExpr(expr.argument, childState, retRec, depth, budget, exprDepth + 1);
    recordYieldedRec(expr, childState, retRec, depth);
    return;
  }
  if (expr.type === 'AssignmentExpression' && expr.left && expr.right) {
    collectReturnEffectsInExpr(expr.right, childState, retRec, depth, budget, exprDepth + 1);
    if (expr.left.type === 'MemberExpression') {
      collectReturnEffectsInExpr(expr.left.object, childState, retRec, depth, budget, exprDepth + 1);
      if (expr.left.computed) collectReturnEffectsInExpr(expr.left.property, childState, retRec, depth, budget, exprDepth + 1);
    }
    if (budget && budget.safeUrlVars && budget.safeUrlVars.size > 0) {
      let rootLeft = expr.left;
      while (rootLeft && rootLeft.type === 'MemberExpression') rootLeft = rootLeft.object;
      if (rootLeft && rootLeft.type === 'Identifier') budget.safeUrlVars.delete(rootLeft.name);
    }
    if (TRACKED_ASSIGN_OPS.has(expr.operator)) {
      applyAstPatternBindings(expr.left, expr.right, childState, (n, r, preserve) => emitLocalBranchBinding(n, r, childState, preserve), {
        operator: expr.operator,
      });
      if (expr.operator === '=' && expr.left.type === 'Identifier') {
        recordLocalContainerAlias(expr.left.name, expr.right, childState);
      }
    } else {
      widenReturnTargetPattern(expr.left, childState, budget, false);
    }
    return;
  }
  if (expr.type === 'UpdateExpression' && expr.argument) {
    widenReturnTargetPattern(expr.argument, childState, budget, true);
    return;
  }
  if (expr.type === 'UnaryExpression' && expr.operator === 'delete' && expr.argument) {
    applyDeleteMemberMutation(expr, childState, (n, r, fp) => emitLocalBranchBinding(n, r, childState, fp), false);
    collectReturnEffectsInExpr(expr.argument, childState, retRec, depth, budget, exprDepth + 1);
    return;
  }
  if (expr.type === 'CallExpression') {
    collectReturnEffectsInExpr(expr.callee, childState, retRec, depth, budget, exprDepth + 1);
    collectReturnEffectsInExpr(expr.arguments, childState, retRec, depth, budget, exprDepth + 1);
    for (const mut of getInPlaceContainerMutations(expr, childState)) {
      if (budget && budget.safeUrlVars && mut.name) budget.safeUrlVars.delete(mut.name);
      if (mut.name) {
        applyBindingRec(mut.name, mut.rec, childState, true);
        propagateContainerAliasMutation(mut.name, mut.rec, childState, (n, r, fp) => applyBindingRec(n, r, childState, fp), false);
      }
    }
    return;
  }
  if (expr.type === 'SequenceExpression' && Array.isArray(expr.expressions)) {
    for (const sub of expr.expressions) collectReturnEffectsInExpr(sub, childState, retRec, depth, budget, exprDepth + 1);
    return;
  }
  if (expr.type === 'LogicalExpression' || expr.type === 'BinaryExpression') {
    collectReturnEffectsInExpr(expr.left, childState, retRec, depth, budget, exprDepth + 1);
    collectReturnEffectsInExpr(expr.right, childState, retRec, depth, budget, exprDepth + 1);
    return;
  }
  if (expr.type === 'ConditionalExpression') {
    collectReturnEffectsInExpr(expr.test, childState, retRec, depth, budget, exprDepth + 1);
    collectReturnEffectsInExpr(expr.consequent, childState, retRec, depth, budget, exprDepth + 1);
    collectReturnEffectsInExpr(expr.alternate, childState, retRec, depth, budget, exprDepth + 1);
    return;
  }
  for (const key of Object.keys(expr)) {
    if (!NON_VALUE_SKIP_KEYS.has(key)) {
      collectReturnEffectsInExpr(expr[key], childState, retRec, depth, budget, exprDepth + 1);
    }
  }
}

function collectReturnFromExprStmt(expr, childState, retRec = null, depth = 0, budget = null) {
  if (retRec && budget) {
    collectReturnEffectsInExpr(expr, childState, retRec, depth, budget, 0);
  } else if (expr.type === 'YieldExpression' && retRec) {
    recordYieldedRec(expr, childState, retRec, depth);
  } else {
    collectReturnEffectsInExpr(expr, childState, retRec, depth, budget || { steps: 0, overflow: false }, 0);
  }
}

function collectReturnFromSwitch(stmt, childState, retRec, depth, budget) {
  if (stmt.discriminant) collectReturnEffectsInExpr(stmt.discriminant, childState, retRec, depth, budget);
  const caseStmts = [];
  for (const c of stmt.cases) {
    if (c && Array.isArray(c.consequent)) caseStmts.push(...c.consequent);
  }
  const lexicals = collectDirectLexicalNames(caseStmts);
  childState._preserveBranchDepth = (childState._preserveBranchDepth || 0) + 1;
  try {
    withIsolatedLexicalBlock(childState, lexicals, budget && budget.safeUrlVars ? budget.safeUrlVars : null, () => {
      for (const c of stmt.cases) {
        if (!c) continue;
        if (c.test) collectReturnEffectsInExpr(c.test, childState, retRec, depth, budget);
        if (!Array.isArray(c.consequent)) continue;
        for (const s of c.consequent) collectReturnExprsFromStmt(s, childState, retRec, depth, budget);
      }
    });
  } finally {
    childState._preserveBranchDepth -= 1;
  }
}

function collectReturnFromTry(stmt, childState, retRec, depth, budget) {
  childState._preserveBranchDepth = (childState._preserveBranchDepth || 0) + 1;
  try {
    collectReturnExprsFromStmt(stmt.block, childState, retRec, depth, budget);
    if (stmt.handler && stmt.handler.body) {
      const paramNames = stmt.handler.param ? collectPatternBindingNames(stmt.handler.param, [], 0, childState) : [];
      const handlerLexicals = new Set(paramNames);
      withIsolatedLexicalBlock(childState, handlerLexicals, budget && budget.safeUrlVars ? budget.safeUrlVars : null, () => {
        if (stmt.handler.param) {
          const thrownRec = createEmptyRec();
          const meta = { steps: 0, hasUnknownThrow: false };
          collectThrownRecFromTryBlock(stmt.block, childState, depth, thrownRec, meta);
          if (meta.hasUnknownThrow || isRecEmpty(thrownRec)) {
            thrownRec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
            thrownRec.flags.add(OBJ_FLAG.CALLABLE_OVERFLOW);
            thrownRec.flags.add(OBJ_FLAG.HAS_UNRESOLVED_VALUE);
            markFoldOverflow(childState);
          }
          applyPatternFromRec(stmt.handler.param, thrownRec, childState, (n, r, p) => emitLocalBranchBinding(n, r, childState, p));
        }
        collectReturnExprsFromStmt(stmt.handler.body, childState, retRec, depth, budget);
      });
    }
    if (stmt.finalizer) collectReturnExprsFromStmt(stmt.finalizer, childState, retRec, depth, budget);
  } finally {
    childState._preserveBranchDepth -= 1;
  }
}

function collectReturnFromLoopStmt(stmt, childState, retRec, depth, budget) {
  childState._preserveBranchDepth = (childState._preserveBranchDepth || 0) + 1;
  try {
    if (stmt.init) {
      if (stmt.init.type === 'VariableDeclaration' && Array.isArray(stmt.init.declarations)) {
        collectReturnFromVarDecl(stmt.init.declarations, childState, retRec, depth, budget);
      } else {
        collectReturnEffectsInExpr(stmt.init, childState, retRec, depth, budget);
      }
    }
    if (stmt.right) collectReturnEffectsInExpr(stmt.right, childState, retRec, depth, budget);
    if (stmt.type === 'ForOfStatement' || stmt.type === 'ForInStatement') {
      const iterPattern = getAstForIterTargetPattern(stmt);
      if (iterPattern) {
        const iterSources = extractAstForIterSourceRecs(stmt, childState);
        const sourcesToBind = iterSources.length > 0 ? iterSources : [makeOverflowRec()];
        for (const srcRec of sourcesToBind) {
          applyPatternFromRec(iterPattern, srcRec, childState, (n, r, p) => emitLocalBranchBinding(n, r, childState, p));
        }
      }
    }
    if (stmt.test) collectReturnEffectsInExpr(stmt.test, childState, retRec, depth, budget);
    if (stmt.update) collectReturnEffectsInExpr(stmt.update, childState, retRec, depth, budget);
    if (stmt.body) collectReturnExprsFromStmt(stmt.body, childState, retRec, depth, budget);
    if (stmt.update) collectReturnEffectsInExpr(stmt.update, childState, retRec, depth, budget);
  } finally {
    childState._preserveBranchDepth -= 1;
  }
}

function collectReturnFromThrowStmt(stmt, childState, retRec, depth, budget) {
  if (!stmt.argument) return;
  collectReturnEffectsInExpr(stmt.argument, childState, retRec, depth, budget);
  if (budget && budget.isAsync) {
    mergeRecInto(retRec, extractAstRhsRec(stmt.argument, childState, depth + 1), 0);
  }
}

function collectReturnFromControlStmt(stmt, childState, retRec, depth, budget) {
  if (stmt.type === 'IfStatement') {
    if (stmt.test) collectReturnEffectsInExpr(stmt.test, childState, retRec, depth, budget);
    const urlGuard = budget && budget.safeUrlVars ? extractSafeUrlProtocolGuard(stmt.test, budget.safeUrlVars) : null;
    const runConsequent = () => {
      const urlEscaped =
        urlGuard &&
        (astSubtreeMutatesIdent(stmt.test, urlGuard.varName) ||
          astSubtreeMutatesIdent(stmt.consequent, urlGuard.varName) ||
          (budget && budget.enclosingBody && astSubtreeMutatesIdent(budget.enclosingBody, urlGuard.varName)));
      if (urlGuard && !urlEscaped) {
        const prevRec = childState.bindings.get(urlGuard.varName);
        const narrowed = createEmptyRec();
        if (prevRec) {
          for (const [k, v] of prevRec.objProps.entries()) {
            if (k !== 'href') narrowed.objProps.set(k, v);
          }
        }
        const safeHrefRec = createEmptyRec();
        for (const proto of urlGuard.protocols) safeHrefRec.prefixVals.add(`${proto}//`);
        narrowed.objProps.set('href', safeHrefRec);
        childState.bindings.set(urlGuard.varName, narrowed);
        bumpEvalMemoEpoch(childState);
        try {
          collectReturnExprsFromStmt(stmt.consequent, childState, retRec, depth, budget);
        } finally {
          if (prevRec === undefined) childState.bindings.delete(urlGuard.varName);
          else childState.bindings.set(urlGuard.varName, prevRec);
          bumpEvalMemoEpoch(childState);
        }
      } else if (urlGuard) {
        const prevRec = childState.bindings.get(urlGuard.varName);
        const poisoned = prevRec ? cloneRec(prevRec, 0) : createEmptyRec();
        poisoned.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
        poisoned.flags.add(OBJ_FLAG.HAS_UNRESOLVED_VALUE);
        const ovHref = makeOverflowRec();
        ovHref.flags.add(OBJ_FLAG.HAS_UNRESOLVED_VALUE);
        setPropOnTargetRec(poisoned, 'href', ovHref);
        childState.bindings.set(urlGuard.varName, poisoned);
        bumpEvalMemoEpoch(childState);
        try {
          collectReturnExprsFromStmt(stmt.consequent, childState, retRec, depth, budget);
        } finally {
          if (prevRec === undefined) childState.bindings.delete(urlGuard.varName);
          else childState.bindings.set(urlGuard.varName, prevRec);
          bumpEvalMemoEpoch(childState);
        }
      } else {
        collectReturnExprsFromStmt(stmt.consequent, childState, retRec, depth, budget);
      }
    };
    const savedUrls = budget && budget.safeUrlVars ? new Set(budget.safeUrlVars) : null;
    runBranchingBindings(
      childState,
      runConsequent,
      stmt.alternate
        ? () => {
            const afterConsUrls = budget && budget.safeUrlVars ? new Set(budget.safeUrlVars) : null;
            if (savedUrls && budget.safeUrlVars) {
              budget.safeUrlVars = new Set(savedUrls);
            }
            collectReturnExprsFromStmt(stmt.alternate, childState, retRec, depth, budget);
            if (afterConsUrls && budget.safeUrlVars) {
              for (const v of Array.from(budget.safeUrlVars)) {
                if (!afterConsUrls.has(v)) budget.safeUrlVars.delete(v);
              }
            }
          }
        : null
    );
    return;
  }
  if (stmt.type === 'SwitchStatement' && Array.isArray(stmt.cases)) {
    collectReturnFromSwitch(stmt, childState, retRec, depth, budget);
    return;
  }
  if (stmt.type === 'TryStatement') {
    collectReturnFromTry(stmt, childState, retRec, depth, budget);
    return;
  }
  if (AST_LOOP_TYPES.has(stmt.type)) {
    collectReturnFromLoopStmt(stmt, childState, retRec, depth, budget);
    return;
  }
  if (stmt.type === 'ThrowStatement') {
    collectReturnFromThrowStmt(stmt, childState, retRec, depth, budget);
    return;
  }
  if (stmt.type === 'LabeledStatement' && stmt.body) {
    collectReturnExprsFromStmt(stmt.body, childState, retRec, depth, budget);
  }
}

function collectReturnExprsFromStmt(stmt, childState, retRec, depth, budget, isRootFnBody = false) {
  if (!stmt || typeof stmt !== 'object' || budget.steps >= 128) {
    if (budget && budget.steps >= 128) budget.overflow = true;
    return;
  }
  const isNoCostWrapperOrHoisted =
    stmt.type === 'BlockStatement' || stmt.type === 'FunctionDeclaration' || stmt.type === 'ThrowStatement';
  if (isNoCostWrapperOrHoisted) {
    budget.metaSteps = (budget.metaSteps || 0) + 1;
    if (budget.metaSteps >= 1024) {
      budget.overflow = true;
      return;
    }
  } else {
    budget.steps += 1;
  }
  if (stmt.type === 'BlockStatement' && Array.isArray(stmt.body)) {
    collectReturnFromBlock(stmt.body, childState, retRec, depth, budget, isRootFnBody);
  } else if (stmt.type === 'ReturnStatement') {
    if (stmt.argument) {
      collectReturnEffectsInExpr(stmt.argument, childState, retRec, depth, budget);
      const retVal = extractAstRhsRec(stmt.argument, childState, depth + 1);
      mergeRecInto(retRec, retVal, 0);
      if (budget && budget.isGenerator && !isRecEmpty(retVal)) {
        setMetaProp(retRec, INTERNAL_SENTINEL_KEYS.YIELDED, retVal);
      }
    }
  } else if (stmt.type === 'VariableDeclaration' && Array.isArray(stmt.declarations)) {
    collectReturnFromVarDecl(stmt.declarations, childState, retRec, depth, budget, stmt.kind || 'let');
  } else if (stmt.type === 'ExpressionStatement' && stmt.expression) {
    collectReturnFromExprStmt(stmt.expression, childState, retRec, depth, budget);
  } else {
    collectReturnFromControlStmt(stmt, childState, retRec, depth, budget);
  }
}

function bindFnParamsToChildState(fnNode, argRecs, childState) {
  const params = Array.isArray(fnNode.params) ? fnNode.params : [];
  if (!childState.shadowedNames) childState.shadowedNames = new Set();
  if (fnNode.type !== 'FunctionDeclaration' && fnNode.id && fnNode.id.type === 'Identifier') {
    childState.shadowedNames.add(fnNode.id.name);
  }
  for (let i = 0; i < params.length; i += 1) {
    if (!params[i]) continue;
    for (const name of collectPatternBindingNames(params[i], [], 0, childState)) childState.shadowedNames.add(name);
  }
  const bindFn = (n, r, p) => applyBindingRec(n, r, childState, p);
  for (let i = 0; i < params.length; i += 1) {
    const param = params[i];
    if (!param) continue;
    if (param.type === 'RestElement') {
      const restRec = createEmptyRec();
      restRec.flags.add(OBJ_FLAG.ARRAY_PROTO);
      restRec.arrItems = argRecs.slice(i, i + MAX_ARR_ITEMS).map((r) => cloneRec(r));
      if (argRecs.length > i + MAX_ARR_ITEMS) {
        for (let j = i + MAX_ARR_ITEMS; j < argRecs.length; j += 1) {
          mergeIntoOverflowSlot(restRec, OVERFLOW_SLOT.ARR, argRecs[j], 0);
        }
        restRec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
      }
      const callArgsOv = argRecs[CALL_ARGS_OVERFLOW_SYM];
      if (callArgsOv) {
        mergeIntoOverflowSlot(restRec, OVERFLOW_SLOT.ARR, callArgsOv, 0);
        if (callArgsOv.flags.has(OBJ_FLAG.FOLD_OVERFLOW)) {
          restRec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
        }
      }
      applyPatternFromRec(param.argument, restRec, childState, bindFn);
      break;
    }
    const argRec = i < argRecs.length ? argRecs[i] : createEmptyRec();
    applyPatternFromRec(param, argRec, childState, bindFn);
  }
}

function evalUserFnCallReturnRec(fnNode, argRecs, state, depth = 0, thisRec = null, boundThisRec = null) {
  if (!fnNode || !AST_FUNCTION_TYPES.has(fnNode.type) || !fnNode.body) return createEmptyRec();
  const active = state && state.activeFnCalls ? state.activeFnCalls : new Set();
  if (active.has(fnNode)) {
    markFoldOverflow(state);
    return makeOverflowRec();
  }
  if (depth > 8 || active.size >= 6) {
    markFoldOverflow(state);
    return makeOverflowRec();
  }
  const childState = createLexicalCalleeEvalState(fnNode, state, thisRec, boundThisRec);
  childState.activeFnCalls = active;
  bindFnParamsToChildState(fnNode, argRecs, childState);
  active.add(fnNode);
  const rootState = getRootEvalState(state);
  const prevRootOv = rootState ? rootState.foldOverflow : false;
  if (rootState) rootState.foldOverflow = false;
  try {
    let resultRec;
    if (fnNode.body.type !== 'BlockStatement') {
      resultRec = extractAstRhsRec(fnNode.body, childState, depth + 1);
    } else {
      const retRec = createEmptyRec();
      const stmtBudget = {
        steps: 0,
        overflow: false,
        isAsync: Boolean(fnNode.async),
        isGenerator: Boolean(fnNode.generator),
        safeUrlVars: new Set(),
        enclosingBody: fnNode.body,
      };
      collectReturnExprsFromStmt(fnNode.body, childState, retRec, depth, stmtBudget, true);
      if (stmtBudget.overflow) retRec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
      resultRec = retRec;
    }
    const bodyOv = Boolean(rootState && rootState.foldOverflow);
    if (rootState) rootState.foldOverflow = prevRootOv || bodyOv || resultRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW);
    return resultRec;
  } finally {
    active.delete(fnNode);
  }
}

function mergeRecFnTargets(rec, out) {
  if (!rec) return;
  if (rec.flags.has(OBJ_FLAG.FOLD_OVERFLOW)) out.overflow = true;
  mergeFnNodes(out.fnNodes, rec.fnNodes, null, () => {
    out.overflow = true;
  });
  for (const bf of rec.boundFnNodes) {
    if (out.boundFns.length < MAX_BOUND_CALLS) out.boundFns.push(bf);
    else out.overflow = true;
  }
}

function collectSingleUserCallTarget(c, state, depth, out) {
  if (AST_FUNCTION_TYPES.has(c.type)) {
    if (out.fnNodes.length < MAX_FN_NODES) out.fnNodes.push(c);
    else out.overflow = true;
  } else if (c.type === 'Identifier') {
    mergeRecFnTargets(getBindingRec(state, c.name), out);
  } else if (c.type === 'MemberExpression') {
    mergeRecFnTargets(evalMemberAccessRec(c, state, depth + 1), out);
  } else if (c.type === 'CallExpression') {
    if (collectBoundUserFnCalls(c, state, depth + 1, out.boundFns)) out.overflow = true;
    mergeRecFnTargets(extractAstRhsRec(c, state, depth + 1), out);
  }
}

function resolveUserCallTargets(callee, state, depth = 0) {
  const out = { fnNodes: [], boundFns: [], overflow: false };
  if (!callee) return out;
  if (AST_FUNCTION_TYPES.has(callee.type)) {
    out.fnNodes.push(callee);
    return out;
  }
  if (depth > 8) {
    out.overflow = true;
    return out;
  }
  for (const c of expandAstCandidates(callee, 0, state)) collectSingleUserCallTarget(c, state, depth, out);
  return out;
}

function extractCallReceiverRec(callee, state, depth) {
  if (callee.type !== 'MemberExpression' || !callee.object) return null;
  const recv = extractAstRhsRec(callee.object, state, depth + 1);
  return isRecEmpty(recv) ? null : recv;
}

function isPureBuiltinIteratorMemberCall(callee, state) {
  if (!callee || callee.type !== 'MemberExpression' || !callee.object) return false;
  const props = extractMemberPropertyCandidates(callee, state);
  if (props.length === 0) return false;
  if (!props.every((p) => p === 'entries' || p === 'keys' || p === 'values' || p === 'toArray')) return false;
  const objFlags = collectObjectFlags(callee.object, state, 0);
  if (
    !objFlags.has(OBJ_FLAG.MAP_INSTANCE) &&
    !objFlags.has(OBJ_FLAG.SET_INSTANCE) &&
    !objFlags.has(OBJ_FLAG.ARRAY_PROTO)
  ) {
    return false;
  }
  const baseRec =
    callee.object.type === 'Identifier'
      ? getBindingRec(state, callee.object.name)
      : extractAstRhsRec(callee.object, state, 1);
  if (baseRec) {
    if (
      baseRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW) ||
      baseRec.flags.has(OBJ_FLAG.HAS_DYNAMIC_KEY) ||
      baseRec.flags.has(OBJ_FLAG.MAP_ORDER_MUTATED) ||
      Boolean(baseRec.objOverflow)
    ) {
      return false;
    }
    for (const p of props) {
      if (baseRec.objProps.has(p)) return false;
    }
  }
  return true;
}

function isPureBuiltinNonUserMemberCall(callee, state) {
  if (!callee || callee.type !== 'MemberExpression' || callee.computed || !callee.object || !callee.property) return false;
  if (callee.object.type !== 'Identifier' || callee.property.type !== 'Identifier') return false;
  const objRec = getBindingRec(state, callee.object.name);
  if (!objRec) return false;
  if (
    !objRec.flags.has(OBJ_FLAG.OBJECT) &&
    !objRec.flags.has(OBJ_FLAG.ARRAY) &&
    !objRec.flags.has(OBJ_FLAG.STRING) &&
    !objRec.flags.has(OBJ_FLAG.JSON) &&
    !objRec.flags.has(OBJ_FLAG.URL_CTOR)
  ) {
    return false;
  }
  if (objRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW) || objRec.protoRefs.size > 0) return false;
  return !objRec.objProps.has(callee.property.name);
}

function evalUserCallCombinedRec(callee, safeArgs, state, depth = 0, cacheKeyNode = null) {
  const cache = cacheKeyNode && state ? state.callRetCache : null;
  const curThisRec = state ? state.thisRec || null : null;
  if (cache && cache.has(cacheKeyNode)) {
    const cached = cache.get(cacheKeyNode);
    if (cached && cached.thisRec === curThisRec) {
      if (cached.overflow) markFoldOverflow(state);
      return cached.rec;
    }
  }
  const out = createEmptyRec();
  if (!callee) return out;
  if (isPureBuiltinIteratorMemberCall(callee, state) || isPureBuiltinNonUserMemberCall(callee, state)) return out;
  if (depth > 8) {
    const isUnboundNonUserIdent =
      callee.type === 'Identifier' &&
      !getBindingRec(state, callee.name) &&
      (!state || !state.evalScopeInfo || lookupVisibleFnNodes(state.evalScopeInfo, callee.name).length === 0);
    if (isUnboundNonUserIdent) return out;
    markFoldOverflow(state);
    out.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
    return out;
  }
  const { fnNodes, boundFns, overflow } = resolveUserCallTargets(callee, state, depth + 1);
  if (overflow) {
    out.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
    markFoldOverflow(state);
  }
  let argsOv = false;
  let callsOv = false;
  if (fnNodes.length > 0 || boundFns.length > 0) {
    const rootState = getRootEvalState(state);
    const prevRootOv = rootState ? rootState.foldOverflow : false;
    if (rootState) rootState.foldOverflow = false;
    const recvThisRec = extractCallReceiverRec(callee, state, depth);
    const argRecs = expandCallArgRecsBestEffort(safeArgs, state, depth + 1);
    argsOv = Boolean(rootState && rootState.foldOverflow);
    if (rootState) rootState.foldOverflow = false;
    for (const fnNode of fnNodes) mergeRecInto(out, evalUserFnCallReturnRec(fnNode, argRecs, state, depth + 1, recvThisRec), 0);
    for (const bf of boundFns) {
      mergeRecInto(
        out,
        evalUserFnCallReturnRec(bf.fnNode, concatCallArgRecs(bf.args, argRecs), state, depth + 1, recvThisRec, bf.boundThisRec || null),
        0
      );
    }
    callsOv = Boolean(rootState && rootState.foldOverflow);
    if (rootState) rootState.foldOverflow = prevRootOv || argsOv || callsOv || out.flags.has(OBJ_FLAG.FOLD_OVERFLOW);
  }
  if (cache) {
    cache.set(cacheKeyNode, {
      rec: out,
      thisRec: curThisRec,
      overflow: out.flags.has(OBJ_FLAG.FOLD_OVERFLOW) || argsOv || callsOv,
    });
  }
  return out;
}

function extractClassMemberKeys(member, state, depth) {
  if (!member || !member.key) return [];
  if (!member.computed && member.key.type === 'Identifier') return [member.key.name];
  if (!member.computed && member.key.type === 'PrivateIdentifier') return [`#${member.key.name}`];
  const keys = evalCoercibleStringCandidates(member.key, state, depth + 1);
  for (const symKey of extractSymbolPropKeys(member.key, state)) {
    if (!keys.includes(symKey)) keys.push(symKey);
  }
  return keys;
}

function isThisOrAliasNode(node, thisAliases, aliasProps = null) {
  if (!node || typeof node !== 'object') return false;
  if (node.type === 'ThisExpression') return true;
  if (node.type === 'Identifier') return Boolean(thisAliases && thisAliases.has(node.name));
  if (node.type === 'MemberExpression' && aliasProps && node.object && node.object.type === 'Identifier') {
    const propSet = aliasProps.get(node.object.name);
    if (!propSet) return false;
    if (propSet.has('*')) return true;
    if (!node.computed && node.property && node.property.type === 'Identifier') return propSet.has(node.property.name);
    if (node.computed && node.property && node.property.type === 'Literal') return propSet.has(String(node.property.value));
  }
  return false;
}

function nodeExprYieldsThisAlias(node, aliases, aliasProps = null, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 8) return false;
  if (isThisOrAliasNode(node, aliases, aliasProps)) return true;
  if (node.type === 'LogicalExpression') {
    return (
      nodeExprYieldsThisAlias(node.left, aliases, aliasProps, depth + 1) ||
      nodeExprYieldsThisAlias(node.right, aliases, aliasProps, depth + 1)
    );
  }
  if (node.type === 'ConditionalExpression') {
    return (
      nodeExprYieldsThisAlias(node.consequent, aliases, aliasProps, depth + 1) ||
      nodeExprYieldsThisAlias(node.alternate, aliases, aliasProps, depth + 1)
    );
  }
  if (node.type === 'SequenceExpression' && Array.isArray(node.expressions) && node.expressions.length > 0) {
    return nodeExprYieldsThisAlias(node.expressions[node.expressions.length - 1], aliases, aliasProps, depth + 1);
  }
  return false;
}

function recordAliasContainerProp(aliasProps, containerName, propKey) {
  if (!aliasProps || !containerName || !propKey) return;
  let set = aliasProps.get(containerName);
  if (!set) {
    set = new Set();
    aliasProps.set(containerName, set);
  }
  set.add(propKey);
}

function collectThisAliasContainerProps(containerName, initNode, aliases, aliasProps) {
  if (!containerName || !initNode || !aliasProps) return;
  if (initNode.type === 'ObjectExpression' && Array.isArray(initNode.properties)) {
    for (const p of initNode.properties) {
      const k = readStaticPropKeyName(p);
      if (k && p.value && nodeExprYieldsThisAlias(p.value, aliases, aliasProps)) {
        recordAliasContainerProp(aliasProps, containerName, k);
      }
    }
  } else if (initNode.type === 'ArrayExpression' && Array.isArray(initNode.elements)) {
    for (let i = 0; i < initNode.elements.length; i += 1) {
      if (initNode.elements[i] && nodeExprYieldsThisAlias(initNode.elements[i], aliases, aliasProps)) {
        recordAliasContainerProp(aliasProps, containerName, String(i));
      }
    }
  }
}

function collectThisAliasesFromArrayPattern(pattern, initCand, aliases, childState, aliasProps = null) {
  if (!initCand) return;
  if (initCand.type === 'Identifier' && aliasProps && aliasProps.has(initCand.name)) {
    const propSet = aliasProps.get(initCand.name);
    for (let i = 0; i < pattern.elements.length; i += 1) {
      const el = pattern.elements[i];
      if (el && el.type === 'Identifier' && (propSet.has('*') || propSet.has(String(i)))) aliases.add(el.name);
    }
    return;
  }
  if (initCand.type !== 'ArrayExpression' || !Array.isArray(initCand.elements)) return;
  for (let i = 0; i < pattern.elements.length; i += 1) {
    const el = pattern.elements[i];
    const rhsEl = initCand.elements[i] || null;
    if (el) collectThisAliasesFromPattern(el, rhsEl, aliases, childState, aliasProps);
  }
}

function readStaticPropKeyName(prop) {
  if (!prop || prop.type !== 'Property' || prop.computed || !prop.key) return null;
  if (prop.key.type === 'Identifier') return prop.key.name;
  if (prop.key.type === 'Literal') return String(prop.key.value);
  return null;
}

function collectThisAliasesFromObjectPattern(pattern, initCand, aliases, childState, aliasProps = null) {
  if (!initCand) return;
  if (initCand.type === 'Identifier' && aliasProps && aliasProps.has(initCand.name)) {
    const propSet = aliasProps.get(initCand.name);
    for (const prop of pattern.properties) {
      const keyName = readStaticPropKeyName(prop);
      if (keyName && prop.value && prop.value.type === 'Identifier' && (propSet.has('*') || propSet.has(keyName))) {
        aliases.add(prop.value.name);
      }
    }
    return;
  }
  if (initCand.type !== 'ObjectExpression' || !Array.isArray(initCand.properties)) return;
  for (const prop of pattern.properties) {
    const keyName = readStaticPropKeyName(prop);
    if (!keyName) continue;
    const match = initCand.properties.find((p) => readStaticPropKeyName(p) === keyName);
    if (match && match.value) collectThisAliasesFromPattern(prop.value, match.value, aliases, childState, aliasProps);
  }
}

function collectThisAliasesFromPattern(pattern, initNode, aliases, childState, aliasProps = null) {
  if (!pattern || typeof pattern !== 'object' || !aliases) return;
  const cands = initNode ? expandAstCandidates(initNode, 0, childState) : [];
  const initCand = cands[0] || initNode;
  if (pattern.type === 'Identifier') {
    if (cands.some((c) => nodeExprYieldsThisAlias(c, aliases, aliasProps)) || nodeExprYieldsThisAlias(initNode, aliases, aliasProps)) {
      aliases.add(pattern.name);
    }
    if (aliasProps) {
      for (const c of cands) collectThisAliasContainerProps(pattern.name, c, aliases, aliasProps);
      collectThisAliasContainerProps(pattern.name, initNode, aliases, aliasProps);
    }
    return;
  }
  if (pattern.type === 'AssignmentPattern') {
    const targetInit = initCand || pattern.right;
    collectThisAliasesFromPattern(pattern.left, targetInit, aliases, childState, aliasProps);
    return;
  }
  if (pattern.type === 'ArrayPattern' && Array.isArray(pattern.elements)) {
    collectThisAliasesFromArrayPattern(pattern, initCand, aliases, childState, aliasProps);
    return;
  }
  if (pattern.type === 'ObjectPattern' && Array.isArray(pattern.properties)) {
    collectThisAliasesFromObjectPattern(pattern, initCand, aliases, childState, aliasProps);
  }
}

function applySuperCallToTarget(callNode, ctx) {
  if (!Array.isArray(ctx.superClassNodes) || ctx.superClassNodes.length === 0) return;
  const superArgRecs = expandCallArgRecsBestEffort(
    Array.isArray(callNode.arguments) ? callNode.arguments : [],
    ctx.childState,
    ctx.depth + 1
  );
  for (const superNode of ctx.superClassNodes) {
    mergeRecInto(
      ctx.targetRec,
      evalClassInstanceRec(superNode, superArgRecs, ctx.outerState || ctx.childState, ctx.depth + 1),
      0
    );
  }
}

function collectSuperCallsFromList(list, ctx) {
  if (!Array.isArray(list)) return;
  for (const item of list) {
    if (item) collectSuperCallsFromExpr(item, ctx);
  }
}

const SUPER_WALK_BINARY_TYPES = new Set(['AssignmentExpression', 'BinaryExpression', 'LogicalExpression']);

function collectSuperCallsFromCompoundExpr(expr, ctx) {
  if (SUPER_WALK_BINARY_TYPES.has(expr.type)) {
    collectSuperCallsFromExpr(expr.left, ctx);
    collectSuperCallsFromExpr(expr.right, ctx);
    return;
  }
  if (expr.type === 'ConditionalExpression') {
    collectSuperCallsFromList([expr.test, expr.consequent, expr.alternate], ctx);
    return;
  }
  if (expr.type === 'UnaryExpression' || expr.type === 'AwaitExpression') {
    collectSuperCallsFromExpr(expr.argument, ctx);
    return;
  }
  if (expr.type === 'MemberExpression') {
    collectSuperCallsFromExpr(expr.object, ctx);
    if (expr.computed) collectSuperCallsFromExpr(expr.property, ctx);
  }
}

function collectSuperCallsFromExpr(expr, ctx) {
  if (!expr || typeof expr !== 'object' || ctx.budget.steps >= 128) return;
  if (expr.type === 'CallExpression') {
    if (expr.callee && expr.callee.type === 'Super') applySuperCallToTarget(expr, ctx);
    else collectSuperCallsFromExpr(expr.callee, ctx);
    collectSuperCallsFromList(expr.arguments, ctx);
    return;
  }
  if (expr.type === 'SequenceExpression') {
    collectSuperCallsFromList(expr.expressions, ctx);
    return;
  }
  if (expr.type === 'ArrayExpression') {
    collectSuperCallsFromList(expr.elements, ctx);
    return;
  }
  collectSuperCallsFromCompoundExpr(expr, ctx);
}

function applyThisObjectAssign(safeArgs, ctx) {
  if (safeArgs.length < 2 || !isThisOrAliasNode(safeArgs[0], ctx.aliases, ctx.aliasProps)) return false;
  for (let i = 1; i < safeArgs.length; i += 1) {
    const srcRec = extractAstRhsRec(safeArgs[i], ctx.childState, ctx.depth + 1);
    if (
      !srcRec ||
      isRecEmpty(srcRec) ||
      hasRecOverflowOrNonExactIndex(srcRec) ||
      srcRec.flags.has(OBJ_FLAG.HAS_DYNAMIC_KEY)
    ) {
      ctx.targetRec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
      markFoldOverflow(ctx.childState);
    }
    for (const [k, v] of srcRec.objProps.entries()) setPropOnTargetRec(ctx.targetRec, k, v);
    copyEnumerableIndexPropsFromRec(
      srcRec,
      (k, v) => setPropOnTargetRec(ctx.targetRec, k, v),
      () => {
        ctx.targetRec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
        markFoldOverflow(ctx.childState);
      }
    );
    if (srcRec.objOverflow) mergeIntoOverflowSlot(ctx.targetRec, OVERFLOW_SLOT.OBJ, srcRec.objOverflow, 0);
  }
  return true;
}

function applyThisReflectSet(safeArgs, ctx) {
  if (safeArgs.length < 3 || !isThisOrAliasNode(safeArgs[0], ctx.aliases, ctx.aliasProps)) return false;
  const keys = evalCoercibleStringCandidates(safeArgs[1], ctx.childState, ctx.depth + 1);
  const valRec = extractAstRhsRec(safeArgs[2], ctx.childState, ctx.depth + 1);
  if (keys.length === 0) {
    ctx.targetRec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
    ctx.targetRec.flags.add(OBJ_FLAG.HAS_DYNAMIC_KEY);
    mergeIntoOverflowSlot(ctx.targetRec, OVERFLOW_SLOT.OBJ, valRec, 0);
    markFoldOverflow(ctx.childState);
    return true;
  }
  for (const k of keys) setPropOnTargetRec(ctx.targetRec, k, valRec);
  return true;
}

function extractDescriptorValueFromRec(descRec, ctx) {
  if (!descRec || !descRec.objProps) return null;
  const valProp = descRec.objProps.get('value');
  if (valProp) return valProp;
  const getProp = descRec.objProps.get('get');
  if (!getProp) return null;
  const out = createEmptyRec();
  if (getProp.flags.has(OBJ_FLAG.FOLD_OVERFLOW)) {
    out.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
    markFoldOverflow(ctx.childState);
  }
  for (const fn of getProp.fnNodes) {
    mergeRecInto(out, evalUserFnCallReturnRec(fn, [], ctx.childState, ctx.depth + 1, ctx.targetRec), 0);
  }
  for (const bf of getProp.boundFnNodes) {
    mergeRecInto(
      out,
      evalUserFnCallReturnRec(bf.fnNode, bf.args, ctx.childState, ctx.depth + 1, ctx.targetRec, bf.boundThisRec || null),
      0
    );
  }
  return isRecEmpty(out) ? null : out;
}

function applyThisDefineProperty(safeArgs, ctx) {
  if (safeArgs.length < 3 || !isThisOrAliasNode(safeArgs[0], ctx.aliases, ctx.aliasProps)) return false;
  const keys = evalCoercibleStringCandidates(safeArgs[1], ctx.childState, ctx.depth + 1);
  const descRec = extractAstRhsRec(safeArgs[2], ctx.childState, ctx.depth + 1);
  if (keys.length === 0) {
    ctx.targetRec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
    ctx.targetRec.flags.add(OBJ_FLAG.HAS_DYNAMIC_KEY);
    const setFn = descRec ? lookupDirectObjProp(descRec, 'set', ctx.childState) : null;
    if (setFn) {
      ctx.targetRec.flags.add(OBJ_FLAG.CALLABLE_OVERFLOW);
      setMetaProp(ctx.targetRec, `${INTERNAL_SENTINEL_KEYS.SETTER_PREFIX}*`, setFn);
    }
    markFoldOverflow(ctx.childState);
    return true;
  }
  const valRec = extractDescriptorValueFromRec(descRec, ctx);
  if (valRec) {
    for (const k of keys) setPropOnTargetRec(ctx.targetRec, k, valRec);
  }
  registerDescriptorSetterOnLeaf(ctx.targetRec, keys, descRec, ctx.childState);
  return true;
}

function applyThisDefineProperties(safeArgs, ctx) {
  if (safeArgs.length < 2 || !isThisOrAliasNode(safeArgs[0], ctx.aliases, ctx.aliasProps)) return false;
  applyMultiDefinePropsToLeaf(ctx.targetRec, safeArgs[1], ctx.childState);
  return true;
}

function resolveLegacyAccessorCall(callee, props, safeArgs, state) {
  const isCall = props.includes('call');
  const isApply = props.includes('apply');
  if (!isCall && !isApply) {
    const isGetter = props.includes('__defineGetter__');
    const isSetter = props.includes('__defineSetter__');
    if ((!isGetter && !isSetter) || safeArgs.length < 2) return null;
    const keyRec = extractAstRhsRec(safeArgs[0], state, 1);
    const fnRec = extractAstRhsRec(safeArgs[1], state, 1);
    return { isGetter, isSetter, targetNode: callee.object, keyNode: safeArgs[0], keyRec, fnRec };
  }
  const isReflect = isApply && collectObjectFlags(callee.object, state, 1).has(OBJ_FLAG.REFLECT);
  const fnNode = isReflect ? safeArgs[0] : callee.object;
  if (!fnNode) return null;
  let isGetter = false;
  let isSetter = false;
  for (const tag of resolveAstSpecialFnTags(fnNode, state, 1)) {
    if (tag === `${TAG_PREFIX.OBJECT}__defineGetter__`) isGetter = true;
    if (tag === `${TAG_PREFIX.OBJECT}__defineSetter__`) isSetter = true;
  }
  for (const c of expandAstCandidates(fnNode, 0, state)) {
    if (c.type !== 'MemberExpression') continue;
    const innerProps = extractMemberPropertyCandidates(c, state);
    if (innerProps.includes('__defineGetter__')) isGetter = true;
    if (innerProps.includes('__defineSetter__')) isSetter = true;
  }
  if (!isGetter && !isSetter) return null;
  const targetNode = isReflect ? safeArgs[1] : safeArgs[0];
  if (!targetNode) return null;
  if (isApply) {
    const argListNode = isReflect ? safeArgs[2] : safeArgs[1];
    const argRecs = argListNode ? evalStaticArrayItemRecs(argListNode, state, 1) : null;
    if (!argRecs || argRecs.length < 2) {
      return { isGetter, isSetter, targetNode, keyNode: null, keyRec: makeOverflowRec(), fnRec: makeOverflowRec() };
    }
    return { isGetter, isSetter, targetNode, keyNode: null, keyRec: argRecs[0], fnRec: argRecs[1] };
  }
  if (safeArgs.length < 3) return null;
  return {
    isGetter,
    isSetter,
    targetNode,
    keyNode: safeArgs[1],
    keyRec: extractAstRhsRec(safeArgs[1], state, 1),
    fnRec: extractAstRhsRec(safeArgs[2], state, 1),
  };
}

function applyThisLegacyAccessor(callee, props, safeArgs, ctx) {
  const resolved = resolveLegacyAccessorCall(callee, props, safeArgs, ctx.childState);
  if (!resolved || !isThisOrAliasNode(resolved.targetNode, ctx.aliases, ctx.aliasProps)) return false;
  const keys = resolved.keyNode
    ? evalCoercibleStringCandidates(resolved.keyNode, ctx.childState, ctx.depth + 1)
    : recToCoercibleStrings(resolved.keyRec, null, ctx.childState);
  if (keys.length === 0) {
    if (hasRecOverflowOrUnresolved(resolved.keyRec)) ctx.targetRec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
    return true;
  }
  const fnRec = resolved.fnRec;
  if (resolved.isGetter) {
    const synthDesc = createEmptyRec();
    setPropOnTargetRec(synthDesc, 'get', fnRec);
    const valRec = extractDescriptorValueFromRec(synthDesc, ctx);
    if (valRec) {
      for (const k of keys) setPropOnTargetRec(ctx.targetRec, k, valRec);
    }
  }
  if (resolved.isSetter && !isRecEmpty(fnRec)) {
    for (const k of keys) setMetaProp(ctx.targetRec, `${INTERNAL_SENTINEL_KEYS.SETTER_PREFIX}${k}`, fnRec);
  }
  return true;
}

function collectFromArrowOrBoundBody(fnNode, ctx) {
  if (!fnNode || !fnNode.body) return;
  if (fnNode.body.type === 'BlockStatement') {
    collectThisAssignmentsFromStmt(fnNode.body, ctx);
    return;
  }
  collectThisAssignmentsFromStmt({ type: 'ExpressionStatement', expression: fnNode.body }, ctx);
}

function bindIifeArgsIntoChild(fnNode, rawArgs, ctx, skipThisArg = false, useApplyArray = false) {
  const fnState = createChildEvalState(ctx.childState);
  if (useApplyArray) {
    const applied = rawArgs[0] ? evalStaticArrayItemRecs(rawArgs[0], ctx.childState, ctx.depth + 1) : null;
    if (!applied) {
      ctx.targetRec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
      return fnState;
    }
    bindFnParamsToChildState(fnNode, skipThisArg ? applied.slice(1) : applied, fnState);
    return fnState;
  }
  const argRecs = expandCallArgRecsBestEffort(skipThisArg ? rawArgs.slice(1) : rawArgs, ctx.childState, ctx.depth + 1);
  if (argRecs.some((r) => !r)) ctx.targetRec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
  bindFnParamsToChildState(fnNode, argRecs, fnState);
  return fnState;
}

function runIifeWithSelfAndArgs(fnNode, rawArgs, ctx, opts = {}) {
  const prevState = ctx.childState;
  const prevAliases = new Set(ctx.aliases);
  const fnState = bindIifeArgsIntoChild(fnNode, rawArgs, ctx, Boolean(opts.skipThisArg), Boolean(opts.useApplyArray));
  ctx.childState = fnState;
  if (opts.selfParamName) ctx.aliases.add(opts.selfParamName);
  try {
    collectFromArrowOrBoundBody(fnNode, ctx);
  } finally {
    ctx.childState = prevState;
    ctx.aliases = prevAliases;
  }
}

function applyThisIifeCall(callNode, safeArgs, ctx) {
  let matched = false;
  for (const callee of expandAstCandidates(callNode.callee, 0, ctx.childState)) {
    if (!callee) continue;
    if (callee.type === 'ArrowFunctionExpression') {
      runIifeWithSelfAndArgs(callee, safeArgs, ctx, {});
      matched = true;
      continue;
    }
    if (AST_FUNCTION_TYPES.has(callee.type) && Array.isArray(callee.params)) {
      const selfIdx = safeArgs.findIndex((a) => isThisOrAliasNode(a, ctx.aliases, ctx.aliasProps));
      if (selfIdx !== -1 && callee.params[selfIdx]) {
        if (callee.params[selfIdx].type === 'Identifier') {
          runIifeWithSelfAndArgs(callee, safeArgs, ctx, { selfParamName: callee.params[selfIdx].name });
        } else {
          ctx.targetRec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
          runIifeWithSelfAndArgs(callee, safeArgs, ctx, {});
        }
        matched = true;
      }
      continue;
    }
    if (callee.type === 'MemberExpression') {
      const props = extractMemberPropertyCandidates(callee, ctx.childState);
      if ((props.includes('call') || props.includes('apply')) && safeArgs[0] && isThisOrAliasNode(safeArgs[0], ctx.aliases, ctx.aliasProps)) {
        const isApply = props.includes('apply');
        for (const targetFn of expandAstCandidates(callee.object, 0, ctx.childState)) {
          if (targetFn && AST_FUNCTION_TYPES.has(targetFn.type)) {
            runIifeWithSelfAndArgs(targetFn, isApply ? safeArgs.slice(1) : safeArgs, ctx, { skipThisArg: !isApply, useApplyArray: isApply });
            matched = true;
          }
        }
      } else if (props.includes('apply') && collectObjectFlags(callee.object, ctx.childState, ctx.depth + 1).has(OBJ_FLAG.REFLECT) && safeArgs[1] && isThisOrAliasNode(safeArgs[1], ctx.aliases, ctx.aliasProps)) {
        for (const targetFn of expandAstCandidates(safeArgs[0], 0, ctx.childState)) {
          if (targetFn && AST_FUNCTION_TYPES.has(targetFn.type)) {
            runIifeWithSelfAndArgs(targetFn, safeArgs.slice(2), ctx, { useApplyArray: true });
            matched = true;
          }
        }
      } else if (callee.object && callee.object.type === 'CallExpression' && callee.object.callee && callee.object.callee.type === 'MemberExpression') {
        const innerProps = extractMemberPropertyCandidates(callee.object.callee, ctx.childState);
        const bindArgs = Array.isArray(callee.object.arguments) ? callee.object.arguments : [];
        if (innerProps.includes('bind') && bindArgs[0] && isThisOrAliasNode(bindArgs[0], ctx.aliases, ctx.aliasProps)) {
          const isApply = props.includes('apply');
          const combined = bindArgs.slice(1).concat(isApply ? [] : safeArgs.slice(1));
          for (const targetFn of expandAstCandidates(callee.object.callee.object, 0, ctx.childState)) {
            if (targetFn && AST_FUNCTION_TYPES.has(targetFn.type)) {
              if (isApply) {
                const applied = safeArgs[1] ? evalStaticArrayItemRecs(safeArgs[1], ctx.childState, ctx.depth + 1) : null;
                if (!applied) ctx.targetRec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
                const prevState = ctx.childState;
                const fnState = createChildEvalState(ctx.childState);
                bindFnParamsToChildState(targetFn, expandCallArgRecsBestEffort(bindArgs.slice(1), ctx.childState, ctx.depth + 1).concat(applied || []), fnState);
                ctx.childState = fnState;
                try {
                  collectFromArrowOrBoundBody(targetFn, ctx);
                } finally {
                  ctx.childState = prevState;
                }
              } else {
                runIifeWithSelfAndArgs(targetFn, combined, ctx, {});
              }
              matched = true;
            }
          }
        }
      }
    } else if (callee.type === 'CallExpression' && callee.callee && callee.callee.type === 'MemberExpression') {
      const innerProps = extractMemberPropertyCandidates(callee.callee, ctx.childState);
      const bindArgs = Array.isArray(callee.arguments) ? callee.arguments : [];
      if (innerProps.includes('bind') && bindArgs[0] && isThisOrAliasNode(bindArgs[0], ctx.aliases, ctx.aliasProps)) {
        for (const targetFn of expandAstCandidates(callee.callee.object, 0, ctx.childState)) {
          if (targetFn && AST_FUNCTION_TYPES.has(targetFn.type)) {
            runIifeWithSelfAndArgs(targetFn, bindArgs.slice(1).concat(safeArgs), ctx, {});
            matched = true;
          }
        }
      }
    }
  }
  return matched;
}

function applyThisTaggedMutation(expr, safeArgs, ctx) {
  const calleeTags = resolveAstSpecialFnTags(expr.callee, ctx.childState, ctx.depth + 1);
  if (calleeTags.includes(SPECIAL_TAG.OBJECT_ASSIGN) && applyThisObjectAssign(safeArgs, ctx)) return true;
  if (calleeTags.includes(SPECIAL_TAG.REFLECT_SET) && applyThisReflectSet(safeArgs, ctx)) return true;
  if (
    (calleeTags.includes(SPECIAL_TAG.OBJECT_DEFINE_PROP) || calleeTags.includes(SPECIAL_TAG.REFLECT_DEFINE_PROP)) &&
    applyThisDefineProperty(safeArgs, ctx)
  ) {
    return true;
  }
  return calleeTags.includes(SPECIAL_TAG.OBJECT_DEFINE_PROPS) && applyThisDefineProperties(safeArgs, ctx);
}

function applyThisMemberMutation(expr, safeArgs, ctx) {
  let matched = false;
  for (const callee of expandAstCandidates(expr.callee, 0, ctx.childState)) {
    if (!callee || callee.type !== 'MemberExpression') continue;
    const props = extractMemberPropertyCandidates(callee, ctx.childState);
    if (applyThisLegacyAccessor(callee, props, safeArgs, ctx)) {
      matched = true;
      continue;
    }
    const objFlags = collectObjectFlags(callee.object, ctx.childState, ctx.depth + 1);
    if (props.includes('assign') && objFlags.has(OBJ_FLAG.OBJECT) && applyThisObjectAssign(safeArgs, ctx)) matched = true;
    if (props.includes('set') && objFlags.has(OBJ_FLAG.REFLECT) && applyThisReflectSet(safeArgs, ctx)) matched = true;
    if (
      props.includes('defineProperty') &&
      (objFlags.has(OBJ_FLAG.OBJECT) || objFlags.has(OBJ_FLAG.REFLECT)) &&
      applyThisDefineProperty(safeArgs, ctx)
    ) {
      matched = true;
    }
    if (props.includes('defineProperties') && objFlags.has(OBJ_FLAG.OBJECT) && applyThisDefineProperties(safeArgs, ctx)) {
      matched = true;
    }
  }
  return matched;
}

function tryInlineThisMethodCall(expr, safeArgs, ctx) {
  if (!expr || !expr.callee || expr.callee.type !== 'MemberExpression' || !ctx.targetRec) return false;
  if (!isThisOrAliasNode(expr.callee.object, ctx.aliases, ctx.aliasProps || null)) return false;
  if (ctx.depth > 6) {
    ctx.budget.overflow = true;
    return false;
  }
  const props = extractMemberPropertyCandidates(expr.callee, ctx.childState);
  if (props.length === 0) return false;
  const visited = ctx.visitedMethods || new Set();
  let matched = false;
  for (const prop of props) {
    if (visited.has(prop)) continue;
    const mRec = lookupDirectObjProp(ctx.targetRec, prop, ctx.childState);
    if (!mRec || mRec.fnNodes.length === 0) continue;
    const nextVisited = new Set(visited);
    nextVisited.add(prop);
    const argRecs = expandCallArgRecsBestEffort(safeArgs, ctx.childState, ctx.depth + 1);
    for (const fnNode of mRec.fnNodes) {
      if (!fnNode || !fnNode.body) continue;
      const mState = createChildEvalState(ctx.childState);
      mState.thisRec = ctx.targetRec;
      const scopeMap = getSharedScopeMap(ctx.childState);
      if (scopeMap && scopeMap.has(fnNode)) mState.evalScopeInfo = scopeMap.get(fnNode);
      bindFnParamsToChildState(fnNode, argRecs, mState);
      collectFromArrowOrBoundBody(fnNode, {
        ...ctx,
        childState: mState,
        depth: ctx.depth + 1,
        visitedMethods: nextVisited,
        aliases: new Set(),
        aliasProps: new Map(),
      });
      matched = true;
    }
  }
  return matched;
}

function handleThisCallExpression(expr, ctx) {
  if (expr.callee && expr.callee.type === 'Super') collectSuperCallsFromExpr(expr, ctx);
  else {
    collectThisEffectsInExpr(expr.callee, ctx);
    collectThisEffectsInExpr(expr.arguments, ctx);
  }
  const safeArgs = Array.isArray(expr.arguments) ? expr.arguments : [];
  if (applyThisIifeCall(expr, safeArgs, ctx)) return;
  if (applyThisTaggedMutation(expr, safeArgs, ctx)) return;
  if (applyThisMemberMutation(expr, safeArgs, ctx)) return;
  if (tryInlineThisMethodCall(expr, safeArgs, ctx)) return;
  const aliasProps = ensureThisAliasProps(ctx);
  if (safeArgs.some((a) => a && isThisOrAliasNode(a, ctx.aliases, aliasProps))) {
    const { fnNodes, boundFns, overflow } = resolveUserCallTargets(expr.callee, ctx.childState, 1);
    for (let i = 0; i < safeArgs.length; i += 1) {
      if (!safeArgs[i] || !isThisOrAliasNode(safeArgs[i], ctx.aliases, aliasProps)) continue;
      const mayMutate =
        overflow ||
        fnNodes.some((fn) => astFnMayMutateParam(fn, i)) ||
        boundFns.some((bf) => astFnMayMutateParam(bf.fnNode, (Array.isArray(bf.args) ? bf.args.length : 0) + i));
      if (mayMutate) {
        poisonContainerRecForAlias(ctx.targetRec);
        markFoldOverflow(ctx.childState);
        break;
      }
    }
  }
  for (const mut of getInPlaceContainerMutations(expr, ctx.childState)) {
    if (mut.name) {
      applyBindingRec(mut.name, mut.rec, ctx.childState, true);
      propagateContainerAliasMutation(mut.name, mut.rec, ctx.childState, (n, r, fp) => applyBindingRec(n, r, ctx.childState, fp), false);
    }
  }
}

function applyThisPatternWrite(pat, rhsRec, ctx, operator, depth = 0) {
  if (!pat || typeof pat !== 'object' || depth > 12) return false;
  const aliasProps = ensureThisAliasProps(ctx);
  if (pat.type === 'MemberExpression' && pat.object && isThisOrAliasNode(pat.object, ctx.aliases, aliasProps)) {
    applyMemberWriteToRec(ctx.targetRec, pat, rhsRec || makeOverflowRec(), ctx.childState, operator);
    return true;
  }
  if (pat.type === 'ArrayPattern' && Array.isArray(pat.elements)) {
    let hit = false;
    for (let i = 0; i < pat.elements.length; i += 1) {
      const el = pat.elements[i];
      if (!el) continue;
      const itemRec =
        el.type === 'RestElement'
          ? makeOverflowRec()
          : rhsRec && rhsRec.arrItems[i]
            ? rhsRec.arrItems[i]
            : rhsRec && rhsRec.arrOverflow
              ? rhsRec.arrOverflow
              : makeOverflowRec();
      if (applyThisPatternWrite(el.type === 'RestElement' ? el.argument : el, itemRec, ctx, operator, depth + 1)) {
        hit = true;
      }
    }
    return hit;
  }
  if (pat.type === 'ObjectPattern' && Array.isArray(pat.properties)) {
    let hit = false;
    for (const p of pat.properties) {
      if (!p) continue;
      if (p.type === 'RestElement') {
        if (applyThisPatternWrite(p.argument, makeOverflowRec(), ctx, operator, depth + 1)) hit = true;
        continue;
      }
      if (p.type !== 'Property') continue;
      const keys = extractPatternPropKeys(p, ctx.childState);
      const valRec = createEmptyRec();
      if (keys.length === 0 || !rhsRec) {
        mergeRecInto(valRec, makeOverflowRec(), 0);
      } else {
        for (const k of keys) {
          const propRec = lookupDirectObjProp(rhsRec, k, ctx.childState);
          if (propRec) mergeRecInto(valRec, propRec, 0);
        }
        if (isRecEmpty(valRec)) mergeRecInto(valRec, rhsRec.objOverflow || makeOverflowRec(), 0);
      }
      if (applyThisPatternWrite(p.value, valRec, ctx, operator, depth + 1)) hit = true;
    }
    return hit;
  }
  if (pat.type === 'AssignmentPattern') {
    const defRec = pat.right ? extractAstRhsRec(pat.right, ctx.childState, ctx.depth + 1) : null;
    const merged = rhsRec ? cloneRec(rhsRec, 0) : createEmptyRec();
    if (defRec) mergeRecInto(merged, defRec, 0);
    return applyThisPatternWrite(pat.left, merged, ctx, operator, depth + 1);
  }
  return false;
}

function ensureThisAliasProps(ctx) {
  if (!ctx.aliasProps) ctx.aliasProps = new Map();
  return ctx.aliasProps;
}

function handleThisAssignmentExpr(expr, ctx) {
  collectThisEffectsInExpr(expr.right, ctx);
  const aliasProps = ensureThisAliasProps(ctx);
  if (expr.operator === '=') {
    if (expr.left.type === 'Identifier') {
      const rhsCands = expandAstCandidates(expr.right, 0, ctx.childState);
      if (rhsCands.some((c) => nodeExprYieldsThisAlias(c, ctx.aliases, aliasProps)) || nodeExprYieldsThisAlias(expr.right, ctx.aliases, aliasProps)) {
        ctx.aliases.add(expr.left.name);
      } else if (expr.left.name !== ctx.selfClassName) {
        ctx.aliases.delete(expr.left.name);
      }
      for (const c of rhsCands) collectThisAliasContainerProps(expr.left.name, c, ctx.aliases, aliasProps);
      collectThisAliasContainerProps(expr.left.name, expr.right, ctx.aliases, aliasProps);
    } else if (expr.left.type === 'ArrayPattern' || expr.left.type === 'ObjectPattern') {
      collectThisAliasesFromPattern(expr.left, expr.right, ctx.aliases, ctx.childState, aliasProps);
    } else if (
      expr.left.type === 'MemberExpression' &&
      expr.left.object &&
      expr.left.object.type === 'Identifier' &&
      nodeExprYieldsThisAlias(expr.right, ctx.aliases, aliasProps)
    ) {
      const pKeys = extractMemberPropertyCandidates(expr.left, ctx.childState);
      if (pKeys.length > 0) {
        for (const pk of pKeys) recordAliasContainerProp(aliasProps, expr.left.object.name, pk);
      } else {
        recordAliasContainerProp(aliasProps, expr.left.object.name, '*');
      }
    }
  }
  if (expr.left.type === 'MemberExpression' && expr.left.object && isThisOrAliasNode(expr.left.object, ctx.aliases, aliasProps)) {
    const rhsRec = TRACKED_ASSIGN_OPS.has(expr.operator)
      ? extractAstRhsRec(expr.right, ctx.childState, ctx.depth + 1)
      : makeOverflowRec();
    applyMemberWriteToRec(ctx.targetRec, expr.left, rhsRec, ctx.childState, expr.operator);
    return;
  }
  if (expr.left.type === 'ArrayPattern' || expr.left.type === 'ObjectPattern') {
    const rhsRec = extractAstRhsRec(expr.right, ctx.childState, ctx.depth + 1);
    applyThisPatternWrite(expr.left, rhsRec, ctx, expr.operator);
  }
  if (TRACKED_ASSIGN_OPS.has(expr.operator)) {
    applyAstPatternBindings(
      expr.left,
      expr.right,
      ctx.childState,
      (n, r, preserve) => emitLocalBranchBinding(n, r, ctx.childState, preserve),
      { operator: expr.operator }
    );
    if (expr.operator === '=' && expr.left.type === 'Identifier') {
      recordLocalContainerAlias(expr.left.name, expr.right, ctx.childState);
    }
  } else {
    widenReturnTargetPattern(expr.left, ctx.childState, null, false);
  }
}

function handleThisExprStmt(expr, ctx) {
  if (expr.type === 'SequenceExpression' && Array.isArray(expr.expressions)) {
    for (const sub of expr.expressions) handleThisExprStmt(sub, ctx);
    return;
  }
  if (expr.type === 'AssignmentExpression' && expr.left && expr.right && TRACKED_ASSIGN_OPS.has(expr.operator)) {
    handleThisAssignmentExpr(expr, ctx);
    return;
  }
  if (expr.type === 'CallExpression') {
    handleThisCallExpression(expr, ctx);
    return;
  }
  collectThisEffectsInExpr(expr, ctx);
}

function handleThisVarDeclaration(stmt, ctx) {
  if (!Array.isArray(stmt.declarations)) return;
  const aliasProps = ensureThisAliasProps(ctx);
  for (const d of stmt.declarations) {
    if (!d || !d.id || !d.init) continue;
    collectThisEffectsInExpr(d.init, ctx);
    collectThisAliasesFromPattern(d.id, d.init, ctx.aliases, ctx.childState, aliasProps);
    applyAstPatternBindings(d.id, d.init, ctx.childState, (n, r, preserve) => emitLocalBranchBinding(n, r, ctx.childState, preserve));
  }
}

const LOOP_OR_LABELED_STMT_TYPES = new Set([
  'ForStatement',
  'WhileStatement',
  'DoWhileStatement',
  'ForInStatement',
  'ForOfStatement',
  'LabeledStatement',
]);

function handleThisStmtList(list, ctx) {
  if (!Array.isArray(list)) return;
  for (const s of list) {
    collectThisAssignmentsFromStmt(s, ctx);
    if (ctx.budget.steps >= 128) {
      ctx.budget.overflow = true;
      break;
    }
  }
}

function collectThrownRecFromTryBlock(node, childState, depth, thrownRec, meta) {
  if (!node || typeof node !== 'object' || meta.steps >= 128) {
    if (meta.steps >= 128) meta.hasUnknownThrow = true;
    return;
  }
  if (Array.isArray(node)) {
    for (const item of node) collectThrownRecFromTryBlock(item, childState, depth, thrownRec, meta);
    return;
  }
  if (AST_FUNCTION_TYPES.has(node.type) || node.type === 'ClassDeclaration' || node.type === 'ClassExpression') return;
  meta.steps += 1;
  if (node.type === 'ThrowStatement') {
    if (!node.argument) {
      meta.hasUnknownThrow = true;
      return;
    }
    const argRec = extractAstRhsRec(node.argument, childState, depth + 1);
    if (isRecEmpty(argRec) || hasRecOverflowOrUnresolved(argRec)) meta.hasUnknownThrow = true;
    mergeRecInto(thrownRec, argRec, 0);
    collectThrownRecFromTryBlock(node.argument, childState, depth, thrownRec, meta);
    return;
  }
  if (node.type === 'CallExpression' || node.type === 'NewExpression' || node.type === 'MemberExpression' || node.type === 'TaggedTemplateExpression') {
    meta.hasUnknownThrow = true;
  }
  for (const key of Object.keys(node)) {
    if (!NON_VALUE_SKIP_KEYS.has(key)) {
      collectThrownRecFromTryBlock(node[key], childState, depth, thrownRec, meta);
    }
  }
}

function collectThisEffectsInExpr(expr, ctx) {
  if (!expr || typeof expr !== 'object' || ctx.budget.steps >= 128) {
    if (expr && ctx.budget.steps >= 128) ctx.budget.overflow = true;
    return;
  }
  if (Array.isArray(expr)) {
    for (const item of expr) collectThisEffectsInExpr(item, ctx);
    return;
  }
  if (AST_FUNCTION_TYPES.has(expr.type) || expr.type === 'ClassDeclaration' || expr.type === 'ClassExpression') return;
  ctx.budget.steps += 1;
  if (expr.type === 'AssignmentExpression' && expr.left && expr.right) {
    handleThisAssignmentExpr(expr, ctx);
    return;
  }
  if (expr.type === 'UpdateExpression' && expr.argument) {
    const aliasProps = ensureThisAliasProps(ctx);
    if (expr.argument.type === 'MemberExpression' && isThisOrAliasNode(expr.argument.object, ctx.aliases, aliasProps)) {
      const ov = makeOverflowRec();
      ov.flags.add(OBJ_FLAG.LOOP_COUNTER);
      applyMemberWriteToRec(ctx.targetRec, expr.argument, ov, ctx.childState, '=');
    } else {
      widenReturnTargetPattern(expr.argument, ctx.childState, null, true);
    }
    return;
  }
  if (expr.type === 'UnaryExpression' && expr.operator === 'delete' && expr.argument) {
    const aliasProps = ensureThisAliasProps(ctx);
    if (expr.argument.type === 'MemberExpression' && isThisOrAliasNode(expr.argument.object, ctx.aliases, aliasProps)) {
      ctx.targetRec.flags.add(OBJ_FLAG.HAS_DELETED_PROP);
      ctx.targetRec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
    }
    applyDeleteMemberMutation(expr, ctx.childState, (n, r, fp) => emitLocalBranchBinding(n, r, ctx.childState, fp), false);
    collectThisEffectsInExpr(expr.argument, ctx);
    return;
  }
  if (expr.type === 'CallExpression') {
    handleThisCallExpression(expr, ctx);
    return;
  }
  for (const key of Object.keys(expr)) {
    if (!NON_VALUE_SKIP_KEYS.has(key)) collectThisEffectsInExpr(expr[key], ctx);
  }
}

function handleThisTryOrSwitchStmt(stmt, ctx) {
  if (stmt.type === 'SwitchStatement' && Array.isArray(stmt.cases)) {
    if (stmt.discriminant) collectThisEffectsInExpr(stmt.discriminant, ctx);
    const caseStmts = [];
    for (const c of stmt.cases) {
      if (c && Array.isArray(c.consequent)) caseStmts.push(...c.consequent);
    }
    const lexicals = collectDirectLexicalNames(caseStmts);
    ctx.childState._preserveBranchDepth = (ctx.childState._preserveBranchDepth || 0) + 1;
    try {
      withIsolatedLexicalBlock(ctx.childState, lexicals, null, () => {
        for (const c of stmt.cases) {
          if (!c) continue;
          if (c.test) collectThisEffectsInExpr(c.test, ctx);
          handleThisStmtList(c.consequent, ctx);
        }
      });
    } finally {
      ctx.childState._preserveBranchDepth -= 1;
    }
    return;
  }
  if (stmt.type === 'TryStatement') {
    ctx.childState._preserveBranchDepth = (ctx.childState._preserveBranchDepth || 0) + 1;
    try {
      collectThisAssignmentsFromStmt(stmt.block, ctx);
      if (stmt.handler && stmt.handler.body) {
        const saved = new Map();
        if (stmt.handler.param) {
          const thrownRec = createEmptyRec();
          const meta = { steps: 0, hasUnknownThrow: false };
          collectThrownRecFromTryBlock(stmt.block, ctx.childState, ctx.depth, thrownRec, meta);
          if (meta.hasUnknownThrow || isRecEmpty(thrownRec)) {
            thrownRec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
            thrownRec.flags.add(OBJ_FLAG.CALLABLE_OVERFLOW);
            thrownRec.flags.add(OBJ_FLAG.HAS_UNRESOLVED_VALUE);
            markFoldOverflow(ctx.childState);
          }
          for (const name of collectPatternBindingNames(stmt.handler.param, [], 0, ctx.childState)) {
            saved.set(name, ctx.childState.bindings.has(name) ? ctx.childState.bindings.get(name) : UNSET_BINDING);
          }
          applyPatternFromRec(stmt.handler.param, thrownRec, ctx.childState, (n, r, p) => emitLocalBranchBinding(n, r, ctx.childState, p));
        }
        try {
          collectThisAssignmentsFromStmt(stmt.handler.body, ctx);
        } finally {
          for (const [k, prev] of saved.entries()) {
            if (prev === UNSET_BINDING) ctx.childState.bindings.delete(k);
            else ctx.childState.bindings.set(k, prev);
          }
        }
      }
      if (stmt.finalizer) collectThisAssignmentsFromStmt(stmt.finalizer, ctx);
    } finally {
      ctx.childState._preserveBranchDepth -= 1;
    }
  }
}

function handleThisControlFlowStmt(stmt, ctx) {
  if (stmt.type === 'BlockStatement') {
    const lexicals = collectDirectLexicalNames(stmt.body);
    const savedAliases = lexicals.size > 0 ? new Set(ctx.aliases) : null;
    if (savedAliases) {
      for (const n of lexicals) ctx.aliases.delete(n);
    }
    try {
      withIsolatedLexicalBlock(ctx.childState, lexicals, null, () => handleThisStmtList(stmt.body, ctx));
    } finally {
      if (savedAliases) ctx.aliases = savedAliases;
    }
    return;
  }
  if (stmt.type === 'IfStatement') {
    collectThisEffectsInExpr(stmt.test, ctx);
    const savedAliases = new Set(ctx.aliases);
    let consAliases = savedAliases;
    runBranchingBindings(
      ctx.childState,
      () => {
        collectThisAssignmentsFromStmt(stmt.consequent, ctx);
        consAliases = new Set(ctx.aliases);
      },
      stmt.alternate
        ? () => {
            ctx.aliases = new Set(savedAliases);
            collectThisAssignmentsFromStmt(stmt.alternate, ctx);
            for (const a of consAliases) ctx.aliases.add(a);
          }
        : null
    );
    if (!stmt.alternate) {
      for (const a of consAliases) ctx.aliases.add(a);
    }
    return;
  }
  if (stmt.type === 'ReturnStatement') {
    collectThisEffectsInExpr(stmt.argument, ctx);
    if (ctx.isConstructor && stmt.argument && ctx.ctorReturnRec) {
      const retVal = extractAstRhsRec(stmt.argument, ctx.childState, ctx.depth + 1);
      if (recHasNonPrimitiveBranch(retVal) || hasRecOverflowOrUnresolved(retVal) || isRecEmpty(retVal)) {
        mergeRecInto(ctx.ctorReturnRec, isRecEmpty(retVal) ? makeOverflowRec() : retVal, 0);
      }
    }
    return;
  }
  if (LOOP_OR_LABELED_STMT_TYPES.has(stmt.type)) {
    ctx.childState._preserveBranchDepth = (ctx.childState._preserveBranchDepth || 0) + 1;
    try {
      if (stmt.init) {
        if (stmt.init.type === 'VariableDeclaration') handleThisVarDeclaration(stmt.init, ctx);
        else collectThisEffectsInExpr(stmt.init, ctx);
      }
      if (stmt.right) collectThisEffectsInExpr(stmt.right, ctx);
      if (stmt.type === 'ForOfStatement' || stmt.type === 'ForInStatement') {
        const iterPattern = getAstForIterTargetPattern(stmt);
        if (iterPattern) {
          const iterSources = extractAstForIterSourceRecs(stmt, ctx.childState);
          const sourcesToBind = iterSources.length > 0 ? iterSources : [makeOverflowRec()];
          if (iterPattern.type === 'MemberExpression' && isThisOrAliasNode(iterPattern.object, ctx.aliases, ctx.aliasProps)) {
            const props = extractMemberPropertyCandidates(iterPattern, ctx.childState);
            for (const srcRec of sourcesToBind) {
              if (props.length === 0) ctx.targetRec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
              for (const k of props) setPropOnTargetRec(ctx.targetRec, k, srcRec);
            }
          } else {
            for (const srcRec of sourcesToBind) {
              applyPatternFromRec(iterPattern, srcRec, ctx.childState, (n, r, p) => emitLocalBranchBinding(n, r, ctx.childState, p));
            }
          }
        }
      } else if (stmt.left && stmt.left.type === 'VariableDeclaration') {
        handleThisVarDeclaration(stmt.left, ctx);
      }
      if (stmt.test) collectThisEffectsInExpr(stmt.test, ctx);
      if (stmt.update) collectThisEffectsInExpr(stmt.update, ctx);
      if (stmt.body) collectThisAssignmentsFromStmt(stmt.body, ctx);
    } finally {
      ctx.childState._preserveBranchDepth -= 1;
    }
    return;
  }
  handleThisTryOrSwitchStmt(stmt, ctx);
}

function collectThisAssignmentsFromStmt(stmt, ctx) {
  if (!stmt || typeof stmt !== 'object') return;
  if (ctx.budget.steps >= 128) {
    ctx.budget.overflow = true;
    return;
  }
  ctx.budget.steps += 1;
  if (stmt.type === 'VariableDeclaration') {
    handleThisVarDeclaration(stmt, ctx);
    return;
  }
  if (stmt.type === 'ExpressionStatement' && stmt.expression) {
    handleThisExprStmt(stmt.expression, ctx);
    return;
  }
  if (stmt.type === 'ThrowStatement') {
    collectThisEffectsInExpr(stmt.argument, ctx);
    return;
  }
  handleThisControlFlowStmt(stmt, ctx);
}

function resolveSuperClassNodes(classNode, state, depth, targetOut = null) {
  if (!classNode || !classNode.superClass || depth > 8) return [];
  const superRec = extractAstRhsRec(classNode.superClass, state, depth + 1);
  if (!superRec || !Array.isArray(superRec.classNodes)) return [];
  if (
    superRec.classNodes.length > 4 ||
    superRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW) ||
    superRec.flags.has(OBJ_FLAG.CALLABLE_OVERFLOW)
  ) {
    markFoldOverflow(state);
    if (targetOut) targetOut.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
  }
  return superRec.classNodes.slice(0, 4);
}

function getSharedScopeMap(state) {
  const root = getRootEvalState(state);
  return root && root.bundleCtx && root.bundleCtx.sharedScopeByNode ? root.bundleCtx.sharedScopeByNode : null;
}

function buildClassMemberOwnerSet(classNode, isStatic) {
  const owners = new Set();
  const body = classNode && classNode.body && Array.isArray(classNode.body.body) ? classNode.body.body : [];
  for (const m of body) {
    if (!m) continue;
    const memberIsStatic = Boolean(m.static || m.type === 'StaticBlock');
    if (memberIsStatic !== isStatic) continue;
    if (m.type === 'PropertyDefinition' || m.type === 'StaticBlock') owners.add(m);
    else if (m.type === 'MethodDefinition' && m.value) owners.add(m.value);
  }
  return owners;
}

function isArrowOwnedByClassMembers(fnNode, memberOwners, scopeMap) {
  if (!fnNode || fnNode.type !== 'ArrowFunctionExpression' || !scopeMap) return false;
  const fnScope = scopeMap.get(fnNode);
  const ownerScope = findNearestThisOwningScope(fnScope);
  return Boolean(ownerScope && memberOwners.has(ownerScope.node));
}

function promoteArrowsInSingleRec(rec, out, memberOwners, scopeMap) {
  // Step 1: In-place promote pre-bound arrows (bf.boundThisRec == null) first to avoid duplicate entries.
  for (let i = 0; i < rec.boundFnNodes.length; i += 1) {
    const bf = rec.boundFnNodes[i];
    if (bf.boundThisRec == null && isArrowOwnedByClassMembers(bf.fnNode, memberOwners, scopeMap)) {
      bf.boundThisRec = out;
    }
  }
  // Step 2: Promote matching fnNodes arrows -> boundFnNodes, preserving fnNodes + FOLD_OVERFLOW on saturation.
  const remainingFnNodes = [];
  for (let i = 0; i < rec.fnNodes.length; i += 1) {
    const fnNode = rec.fnNodes[i];
    if (!isArrowOwnedByClassMembers(fnNode, memberOwners, scopeMap)) {
      remainingFnNodes.push(fnNode);
      continue;
    }
    const alreadyExists = rec.boundFnNodes.some(
      (bf) => bf.fnNode === fnNode && bf.args.length === 0 && bf.boundThisRec === out
    );
    if (alreadyExists) continue;
    if (rec.boundFnNodes.length < MAX_FN_NODES) {
      rec.boundFnNodes.push({ fnNode, args: [], boundThisRec: out });
      continue;
    }
    remainingFnNodes.push(fnNode);
    rec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
  }
  rec.fnNodes = remainingFnNodes;
}

function collectClassPromoteChildren(rec) {
  const children = [];
  for (const v of rec.objProps.values()) children.push(v);
  if (rec.objOverflow) children.push(rec.objOverflow);
  for (let i = 0; i < rec.arrItems.length; i += 1) children.push(rec.arrItems[i]);
  if (rec.arrOverflow) children.push(rec.arrOverflow);
  for (let i = 0; i < rec.boundFnNodes.length; i += 1) {
    const bf = rec.boundFnNodes[i];
    for (let j = 0; j < bf.args.length; j += 1) children.push(bf.args[j]);
    if (bf.boundThisRec) children.push(bf.boundThisRec);
  }
  for (let i = 0; i < rec.boundCalls.length; i += 1) {
    const bc = rec.boundCalls[i];
    if (bc.thisArg) children.push(bc.thisArg);
    for (let j = 0; j < bc.args.length; j += 1) children.push(bc.args[j]);
  }
  return children;
}

function promoteClassArrowsOnTarget(classNode, out, isStatic, state) {
  const scopeMap = getSharedScopeMap(state);
  if (!scopeMap || !out) return;
  const memberOwners = buildClassMemberOwnerSet(classNode, isStatic);
  if (memberOwners.size === 0) return;
  const seen = new Set();
  const stack = [{ rec: out, depth: 0 }];
  let visited = 0;
  let truncated = false;
  while (stack.length > 0) {
    const { rec, depth } = stack.pop();
    if (!rec || seen.has(rec)) continue;
    if (depth > MAX_REC_STRUCT_DEPTH || visited >= MAX_GRAPH_NODES) {
      truncated = true;
      continue;
    }
    seen.add(rec);
    visited += 1;
    promoteArrowsInSingleRec(rec, out, memberOwners, scopeMap);
    const children = collectClassPromoteChildren(rec);
    for (let i = 0; i < children.length; i += 1) {
      const child = children[i];
      if (child && !seen.has(child)) stack.push({ rec: child, depth: depth + 1 });
    }
  }
  if (truncated) out.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
}

function applyClassMemberValue(member, out, deferredGetters, state, depth, className = null) {
  // Evaluate member keys strictly in outer `state` BEFORE binding class-member `fieldState`.
  const keys = extractClassMemberKeys(member, state, depth);
  let valRec = null;
  if (member.type === 'PropertyDefinition' && member.value) {
    const fieldState = createChildEvalState(state);
    fieldState.thisRec = out;
    const scopeMap = getSharedScopeMap(state);
    if (scopeMap && scopeMap.has(member)) fieldState.evalScopeInfo = scopeMap.get(member);
    if (member.static === true && className) applyBindingRec(className, out, fieldState, false);
    collectThisEffectsInExpr(member.value, {
      targetRec: out,
      aliases: new Set(member.static === true && className ? ['this', className] : ['this']),
      aliasProps: new Map(),
      childState: fieldState,
      depth: depth + 1,
      budget: { steps: 0, overflow: false },
    });
    valRec = extractAstRhsRec(member.value, fieldState, depth + 1);
  } else if (member.type === 'MethodDefinition' && member.value && AST_FUNCTION_TYPES.has(member.value.type)) {
    if (member.kind === 'get') {
      if (keys.length === 0) {
        out.flags.add(OBJ_FLAG.HAS_DYNAMIC_KEY);
        out.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
        mergeIntoOverflowSlot(out, OVERFLOW_SLOT.OBJ, makeOverflowRec(), 0);
        markFoldOverflow(state);
        return;
      }
      deferredGetters.push({ keys, fn: member.value });
      return;
    }
    if (member.kind === 'set') {
      const setterRec = createEmptyRec();
      setterRec.fnNodes.push(member.value);
      if (keys.length === 0) {
        out.flags.add(OBJ_FLAG.HAS_DYNAMIC_KEY);
        out.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
        out.flags.add(OBJ_FLAG.CALLABLE_OVERFLOW);
        setMetaProp(out, `${INTERNAL_SENTINEL_KEYS.SETTER_PREFIX}*`, setterRec);
        mergeIntoOverflowSlot(out, OVERFLOW_SLOT.OBJ, setterRec, 0);
        markFoldOverflow(state);
        return;
      }
      for (const k of keys) setMetaProp(out, `${INTERNAL_SENTINEL_KEYS.SETTER_PREFIX}${k}`, setterRec);
      return;
    }
    if (member.kind === 'method') {
      valRec = createEmptyRec();
      valRec.fnNodes.push(member.value);
    }
  }
  if (keys.length === 0) {
    out.flags.add(OBJ_FLAG.HAS_DYNAMIC_KEY);
    out.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
    mergeIntoOverflowSlot(out, OVERFLOW_SLOT.OBJ, valRec && !isRecEmpty(valRec) ? valRec : makeOverflowRec(), 0);
    markFoldOverflow(state);
    return;
  }
  if (!valRec || isRecEmpty(valRec)) return;
  for (const k of keys) {
    if (isInternalMetaKey(k) && (k.startsWith('@@') || k.startsWith('UserSym:'))) setMetaProp(out, k, valRec);
    else setPropOnTargetRec(out, k, valRec);
  }
}

function applyDeferredClassGetters(deferredGetters, out, className, state, depth, classNode = null) {
  if (deferredGetters.length === 0) return;
  const getterState = createChildEvalState(state);
  getterState.thisRec = out;
  const scopeMap = getSharedScopeMap(state);
  if (scopeMap && classNode && scopeMap.has(classNode)) getterState.evalScopeInfo = scopeMap.get(classNode);
  if (className) applyBindingRec(className, out, getterState, false);
  for (const { keys, fn } of deferredGetters) {
    const valRec = evalUserFnCallReturnRec(fn, [], getterState, depth + 1, out);
    if (!valRec || isRecEmpty(valRec)) continue;
    for (const k of keys) setPropOnTargetRec(out, k, valRec);
  }
}

function applyClassStaticBlock(member, out, className, state, depth) {
  const staticState = createChildEvalState(state);
  staticState.thisRec = out;
  const scopeMap = getSharedScopeMap(state);
  if (scopeMap && scopeMap.has(member)) staticState.evalScopeInfo = scopeMap.get(member);
  if (className) applyBindingRec(className, out, staticState, false);
  const budget = { steps: 0, overflow: false };
  const staticCtx = {
    childState: staticState,
    targetRec: out,
    depth: depth + 1,
    budget,
    selfClassName: className,
    aliases: new Set(className ? [className] : []),
    superClassNodes: null,
    outerState: state,
  };
  for (const stmt of member.body) collectThisAssignmentsFromStmt(stmt, staticCtx);
  if (budget.overflow) out.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
}

function applyClassConstructor(ctorMember, out, argRecs, superClassNodes, state, depth) {
  if (!ctorMember || !ctorMember.value || !ctorMember.value.body || !Array.isArray(ctorMember.value.body.body)) return;
  const childState = createChildEvalState(state);
  childState.thisRec = out;
  const scopeMap = getSharedScopeMap(state);
  if (scopeMap && scopeMap.has(ctorMember.value)) childState.evalScopeInfo = scopeMap.get(ctorMember.value);
  const params = Array.isArray(ctorMember.value.params) ? ctorMember.value.params : [];
  bindFnParamsToChildState({ params }, argRecs, childState);
  const budget = { steps: 0, overflow: false };
  const ctorReturnRec = createEmptyRec();
  const ctorCtx = {
    childState,
    targetRec: out,
    depth: depth + 1,
    budget,
    selfClassName: null,
    aliases: new Set(),
    superClassNodes,
    outerState: state,
    isConstructor: true,
    ctorReturnRec,
  };
  for (const stmt of ctorMember.value.body.body) collectThisAssignmentsFromStmt(stmt, ctorCtx);
  if (!isRecEmpty(ctorReturnRec)) mergeRecInto(out, ctorReturnRec, 0);
  if (budget.overflow) out.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
}

function mergeSuperClassStaticRec(classNode, out, state, depth) {
  if (classNode && classNode.superClass) {
    addProtoRefsFromNode(classNode.superClass, out, state);
    const superRec = extractAstRhsRec(classNode.superClass, state, depth + 1);
    if (superRec) {
      for (const [k, v] of superRec.objProps.entries()) setPropOnTargetRec(out, k, v);
      if (superRec.objOverflow && !isRecEmpty(superRec.objOverflow)) {
        mergeIntoOverflowSlot(out, OVERFLOW_SLOT.OBJ, superRec.objOverflow, 0);
        out.flags.add(OBJ_FLAG.CALLABLE_OVERFLOW);
        out.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
      }
      if (superRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW)) out.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
      if (superRec.flags.has(OBJ_FLAG.CALLABLE_OVERFLOW)) out.flags.add(OBJ_FLAG.CALLABLE_OVERFLOW);
    }
  }
  for (const superNode of resolveSuperClassNodes(classNode, state, depth + 1, out)) {
    if (superNode === classNode) continue;
    const superStatic = evalClassStaticRec(superNode, state, depth + 1);
    for (const [k, v] of superStatic.objProps.entries()) setPropOnTargetRec(out, k, v);
    if (superStatic.objOverflow && !isRecEmpty(superStatic.objOverflow)) {
      mergeIntoOverflowSlot(out, OVERFLOW_SLOT.OBJ, superStatic.objOverflow, 0);
      out.flags.add(OBJ_FLAG.CALLABLE_OVERFLOW);
      out.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
    }
    if (superStatic.flags.has(OBJ_FLAG.FOLD_OVERFLOW)) out.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
    if (superStatic.flags.has(OBJ_FLAG.CALLABLE_OVERFLOW)) out.flags.add(OBJ_FLAG.CALLABLE_OVERFLOW);
  }
}

function markNonEnumerableKey(targetRec, key) {
  if (!targetRec || typeof key !== 'string') return;
  let nonEnum = getMetaProp(targetRec, INTERNAL_SENTINEL_KEYS.NON_ENUMERABLE_KEYS);
  if (!nonEnum) {
    nonEnum = createEmptyRec();
    if (!targetRec.metaProps) targetRec.metaProps = new Map();
    targetRec.metaProps.set(INTERNAL_SENTINEL_KEYS.NON_ENUMERABLE_KEYS, nonEnum);
  }
  nonEnum.constVals.add(key);
}

function evalClassStaticRec(classNode, state, depth = 0) {
  const out = createEmptyRec();
  if (!classNode || !classNode.body || !Array.isArray(classNode.body.body)) return out;
  if (depth > 8) {
    out.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
    markFoldOverflow(state);
    return out;
  }
  mergeSuperClassStaticRec(classNode, out, state, depth);
  out.classNodes.push(classNode);
  const className = classNode.id && classNode.id.type === 'Identifier' ? classNode.id.name : null;
  if (className) {
    setPropOnTargetRec(out, 'name', makeStringRec(className));
    markNonEnumerableKey(out, 'name');
  }
  const deferredGetters = [];
  for (const member of classNode.body.body) {
    if (member && member.static && member.type === 'MethodDefinition' && member.kind === 'method') {
      applyClassMemberValue(member, out, deferredGetters, state, depth, className);
      for (const mk of extractClassMemberKeys(member, state, depth)) markNonEnumerableKey(out, mk);
    }
  }
  for (const member of classNode.body.body) {
    if (!member) continue;
    if (member.type === 'StaticBlock' && Array.isArray(member.body)) {
      applyClassStaticBlock(member, out, className, state, depth);
    } else if (member.static && !(member.type === 'MethodDefinition' && member.kind === 'method')) {
      applyClassMemberValue(member, out, deferredGetters, state, depth, className);
    }
  }
  markMutatedClassFieldsInMethods(classNode, out, true, state);
  applyDeferredClassGetters(deferredGetters, out, className, state, depth, classNode);
  promoteClassArrowsOnTarget(classNode, out, true, state);
  return out;
}

function markClassFieldWriteTarget(target, out, isStatic, className, methodState, rhsNode, operator, depth = 0) {
  if (!target || typeof target !== 'object' || depth > 8) return;
  if (target.type === 'MemberExpression') {
    const isPrivate = !target.computed && target.property && target.property.type === 'PrivateIdentifier';
    if (isPrivate) {
      setPropOnTargetRec(out, `#${target.property.name}`, makeOverflowRec());
      return;
    }
    const objIsReceiver =
      target.object &&
      (target.object.type === 'ThisExpression' ||
        (isStatic && className && target.object.type === 'Identifier' && target.object.name === className));
    if (objIsReceiver) {
      if (!target.computed && target.property && target.property.type === 'Identifier') {
        const key = target.property.name;
        if (operator === '=' && rhsNode && methodState) {
          const rhsRec = extractAstRhsRec(rhsNode, methodState, 1);
          setPropOnTargetRec(out, key, rhsRec && !isRecEmpty(rhsRec) ? rhsRec : makeOverflowRec());
        } else {
          setPropOnTargetRec(out, key, makeOverflowRec());
        }
      } else {
        out.flags.add(OBJ_FLAG.HAS_DYNAMIC_KEY);
        out.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
        mergeIntoOverflowSlot(out, OVERFLOW_SLOT.OBJ, makeOverflowRec(), 0);
      }
      return;
    }
  }
  if (target.type === 'ArrayPattern' && Array.isArray(target.elements)) {
    for (const el of target.elements) markClassFieldWriteTarget(el, out, isStatic, className, methodState, null, operator, depth + 1);
  } else if (target.type === 'ObjectPattern' && Array.isArray(target.properties)) {
    for (const p of target.properties) {
      if (p && p.type === 'Property') markClassFieldWriteTarget(p.value, out, isStatic, className, methodState, null, operator, depth + 1);
      else if (p && p.type === 'RestElement') markClassFieldWriteTarget(p.argument, out, isStatic, className, methodState, null, operator, depth + 1);
    }
  } else if (target.type === 'AssignmentPattern') {
    markClassFieldWriteTarget(target.left, out, isStatic, className, methodState, null, operator, depth + 1);
  } else if (target.type === 'RestElement') {
    markClassFieldWriteTarget(target.argument, out, isStatic, className, methodState, null, operator, depth + 1);
  }
}

function markMutatedClassFieldsInMethods(classNode, out, isStatic = false, state = null) {
  const body = classNode && classNode.body && Array.isArray(classNode.body.body) ? classNode.body.body : [];
  const className = classNode && classNode.id && classNode.id.type === 'Identifier' ? classNode.id.name : null;
  const scopeMap = state ? getSharedScopeMap(state) : null;
  const walk = (node, methodState, depth) => {
    if (!node || typeof node !== 'object' || depth > 12) return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item, methodState, depth + 1);
      return;
    }
    if (node.type === 'AssignmentExpression' && node.left) {
      markClassFieldWriteTarget(node.left, out, isStatic, className, methodState, node.right || null, node.operator || '=', 0);
    } else if (node.type === 'UpdateExpression' && node.argument) {
      markClassFieldWriteTarget(node.argument, out, isStatic, className, methodState, null, '++', 0);
    } else if ((node.type === 'ForOfStatement' || node.type === 'ForInStatement') && node.left) {
      markClassFieldWriteTarget(node.left, out, isStatic, className, methodState, null, 'for', 0);
    }
    for (const key of Object.keys(node)) {
      if (!NON_VALUE_SKIP_KEYS.has(key)) walk(node[key], methodState, depth + 1);
    }
  };
  for (const m of body) {
    if (!m) continue;
    if (m.type === 'MethodDefinition' && (m.kind === 'method' || m.kind === 'set' || m.kind === 'get') && m.value && m.value.body) {
      const includePublic = Boolean(m.static) === Boolean(isStatic);
      const methodState = includePublic && state ? createChildEvalState(state) : null;
      if (methodState && scopeMap && scopeMap.has(m.value)) methodState.evalScopeInfo = scopeMap.get(m.value);
      walk(m.value.body, methodState, 0);
    } else if (m.type === 'PropertyDefinition' && m.value) {
      walk(m.value, null, 0);
    }
  }
}

function evalClassInstanceRec(classNode, argRecs, state, depth = 0) {
  const out = createEmptyRec();
  if (!classNode || !classNode.body || !Array.isArray(classNode.body.body)) return out;
  if (depth > 8) {
    out.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
    markFoldOverflow(state);
    return out;
  }
  const superClassNodes = resolveSuperClassNodes(classNode, state, depth + 1, out).filter((sn) => sn !== classNode);
  for (const superNode of superClassNodes) {
    mergeRecInto(out, evalClassInstanceRec(superNode, argRecs, state, depth + 1), 0);
  }
  const deferredGetters = [];
  let ctorMember = null;
  for (const member of classNode.body.body) {
    if (!member || member.static || member.type === 'StaticBlock') continue;
    if (member.type === 'MethodDefinition' && member.kind === 'method') {
      applyClassMemberValue(member, out, deferredGetters, state, depth, null);
    } else if (member.type === 'MethodDefinition' && member.kind === 'set') {
      applyClassMemberValue(member, out, deferredGetters, state, depth, null);
    }
  }
  for (const member of classNode.body.body) {
    if (!member || member.static || member.type === 'StaticBlock') continue;
    if (member.type === 'MethodDefinition' && member.kind === 'constructor') ctorMember = member;
    else if (!(member.type === 'MethodDefinition' && (member.kind === 'method' || member.kind === 'set'))) {
      applyClassMemberValue(member, out, deferredGetters, state, depth, null);
    }
  }
  applyClassConstructor(ctorMember, out, argRecs, superClassNodes, state, depth);
  markMutatedClassFieldsInMethods(classNode, out, false, state);
  applyDeferredClassGetters(deferredGetters, out, null, state, depth, classNode);
  promoteClassArrowsOnTarget(classNode, out, false, state);
  return out;
}

function resolveTextDecoderEncodings(decoderRec, state) {
  if (!decoderRec || !decoderRec.metaProps) {
    markFoldOverflow(state);
    return null;
  }
  const encRec = getMetaProp(decoderRec, INTERNAL_SENTINEL_KEYS.TEXT_DECODER_ENCODING);
  if (
    !encRec ||
    encRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW) ||
    hasRecOverflowOrNonExactIndex(encRec) ||
    recHasCoercibleNonPrimitiveRisk(encRec)
  ) {
    markFoldOverflow(state);
    return null;
  }
  const encs = recToCoercibleStrings(encRec, null, state);
  if (encs.length === 0) {
    markFoldOverflow(state);
    return null;
  }
  return encs;
}

function getTypedArrayBytesPerElement(argRec) {
  if (!argRec || !argRec.metaProps) return -1;
  const bpeRec = getMetaProp(argRec, INTERNAL_SENTINEL_KEYS.TYPED_ARRAY_BPE);
  if (!bpeRec) return -1;
  const nums = recToCoercibleNumbers(bpeRec);
  return nums.length === 1 && Number.isInteger(nums[0]) ? nums[0] : -1;
}

function appendTypedElementBytes(bytes, raw, bpe) {
  if (!Number.isInteger(raw)) return false;
  if (bpe === 1) {
    if (raw < -128 || raw > 255) return false;
    bytes.push(raw & 0xff);
    return true;
  }
  if (bpe === 2) {
    if (raw < -32768 || raw > 65535) return false;
    bytes.push(raw & 0xff, (raw >>> 8) & 0xff);
    return true;
  }
  if (bpe === 4) {
    if (raw < -2147483648 || raw > 4294967295) return false;
    bytes.push(raw & 0xff, (raw >>> 8) & 0xff, (raw >>> 16) & 0xff, (raw >>> 24) & 0xff);
    return true;
  }
  return false;
}

function extractByteArrayFromRec(argRec, state = null) {
  const bpe = getTypedArrayBytesPerElement(argRec);
  if (bpe !== 1 && bpe !== 2 && bpe !== 4) {
    markFoldOverflow(state);
    return null;
  }
  const bytes = [];
  for (let i = 0; i < argRec.arrItems.length && bytes.length < MAX_FOLD_STRING_LEN; i += 1) {
    const item = argRec.arrItems[i];
    if (!item || item.flags.has(OBJ_FLAG.FOLD_OVERFLOW) || item.flags.has(OBJ_FLAG.NON_EXACT_STRING)) {
      markFoldOverflow(state);
      return null;
    }
    const nums = recToCoercibleNumbers(item);
    if (nums.length !== 1 || !appendTypedElementBytes(bytes, nums[0], bpe)) {
      markFoldOverflow(state);
      return null;
    }
  }
  if (bytes.length === 0) {
    markFoldOverflow(state);
    return null;
  }
  return bytes;
}

function decodeTextDecoderBytes(argRec, decoderRec = null, state = null) {
  if (!argRec) return [];
  if (argRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW) || (argRec.arrOverflow && !isRecEmpty(argRec.arrOverflow))) {
    markFoldOverflow(state);
    return [];
  }
  const bytes = extractByteArrayFromRec(argRec, state);
  if (!bytes) return [];
  const encodings = resolveTextDecoderEncodings(decoderRec, state);
  if (!encodings) return [];
  const out = [];
  const u8 = Uint8Array.from(bytes);
  for (const enc of encodings) {
    let decoder;
    let decoded;
    try {
      decoder = new TextDecoder(enc);
      decoded = decoder.decode(u8);
    } catch (err) {
      if (err instanceof RangeError || err instanceof TypeError) {
        markFoldOverflow(state);
        return [];
      }
      throw err;
    }
    if (decoded.length <= MAX_FOLD_STRING_LEN) out.push(decoded);
    else markFoldOverflow(state);
  }
  return dedupeStrings(out);
}

function makeArrayCallbackRec(baseItems) {
  const arrRec = createEmptyRec();
  arrRec.flags.add(OBJ_FLAG.ARRAY_PROTO);
  for (let i = 0; i < baseItems.length && i < MAX_ARR_ITEMS; i += 1) {
    arrRec.arrItems.push(baseItems[i] ? cloneRec(baseItems[i], 0) : createEmptyRec());
  }
  if (baseItems.length > MAX_ARR_ITEMS) arrRec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
  return arrRec;
}

function evalArrayMapTransform(baseItems, safeArgs, state, depth) {
  if (!safeArgs || safeArgs.length === 0) return [];
  const { fnNodes, boundFns, overflow } = resolveUserCallTargets(safeArgs[0], state, 0);
  const directTags = resolveAstSpecialFnTags(safeArgs[0], state, depth + 1);
  if (overflow) {
    markFoldOverflow(state);
    if (fnNodes.length === 0 && boundFns.length === 0 && directTags.length === 0) {
      return [[makeOverflowRec()]];
    }
  }
  if (fnNodes.length === 0 && boundFns.length === 0 && directTags.length === 0) return [];
  const arrArgRec = makeArrayCallbackRec(baseItems);
  const mapped = [];
  for (let i = 0; i < baseItems.length && i < MAX_ARR_ITEMS; i += 1) {
    const slot = createEmptyRec();
    if (overflow) slot.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
    const callArgs = [baseItems[i], makeNumRec(i), arrArgRec];
    for (const fnNode of fnNodes) {
      mergeRecInto(slot, evalUserFnCallReturnRec(fnNode, callArgs, state, depth + 1), 0);
    }
    for (const bf of boundFns) {
      mergeRecInto(slot, evalUserFnCallReturnRec(bf.fnNode, bf.args.concat(callArgs), state, depth + 1, null, bf.boundThisRec || null), 0);
    }
    for (const tag of directTags) {
      for (const s of evalTaggedStringCall(tag, [baseItems[i]], null, depth + 1, state)) slot.constVals.add(s);
    }
    mapped.push(slot);
  }
  if (baseItems.length > MAX_ARR_ITEMS) {
    markFoldOverflow(state);
    return [mapped, [makeOverflowRec()]];
  }
  return [mapped];
}

function evalArrayMapTransformFromRec(baseItems, mapperRec, state, depth) {
  if (!mapperRec) return [baseItems];
  const hasOv = hasRecOverflowOrUnresolved(mapperRec);
  const fnNodes = mapperRec.fnNodes || [];
  const boundFns = mapperRec.boundFnNodes || [];
  const directTags = Array.from(mapperRec.specialTags || []);
  if (hasOv) {
    markFoldOverflow(state);
    if (fnNodes.length === 0 && boundFns.length === 0 && directTags.length === 0) return [[makeOverflowRec()]];
  }
  if (fnNodes.length === 0 && boundFns.length === 0 && directTags.length === 0) {
    markFoldOverflow(state);
    return [[makeOverflowRec()]];
  }
  const arrArgRec = makeArrayCallbackRec(baseItems);
  const mapped = [];
  for (let i = 0; i < baseItems.length && i < MAX_ARR_ITEMS; i += 1) {
    const slot = createEmptyRec();
    if (hasOv) slot.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
    const callArgs = [baseItems[i], makeNumRec(i), arrArgRec];
    for (const fnNode of fnNodes) mergeRecInto(slot, evalUserFnCallReturnRec(fnNode, callArgs, state, depth + 1), 0);
    for (const bf of boundFns) {
      mergeRecInto(slot, evalUserFnCallReturnRec(bf.fnNode, bf.args.concat(callArgs), state, depth + 1, null, bf.boundThisRec || null), 0);
    }
    for (const tag of directTags) {
      for (const s of evalTaggedStringCall(tag, [baseItems[i]], null, depth + 1, state)) slot.constVals.add(s);
    }
    mapped.push(slot);
  }
  if (baseItems.length > MAX_ARR_ITEMS) {
    markFoldOverflow(state);
    return [mapped, [makeOverflowRec()]];
  }
  return [mapped];
}

function evalSingleReduceStep(targets, stepArgs, state, depth) {
  const nextAcc = createEmptyRec();
  if (targets.overflow) {
    nextAcc.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
    markFoldOverflow(state);
  }
  for (const fnNode of targets.fnNodes) {
    mergeRecInto(nextAcc, evalUserFnCallReturnRec(fnNode, stepArgs, state, depth + 1), 0);
  }
  for (const bf of targets.boundFns) {
    mergeRecInto(nextAcc, evalUserFnCallReturnRec(bf.fnNode, bf.args.concat(stepArgs), state, depth + 1, null, bf.boundThisRec || null), 0);
  }
  return nextAcc;
}

function reduceSingleArrayRec(baseItems, initRec, targets, state, depth, hasOverflow = false) {
  if (hasOverflow || baseItems.length > MAX_ARR_ITEMS || baseItems.some((it) => it && it.flags.has(OBJ_FLAG.FOLD_OVERFLOW))) {
    markFoldOverflow(state);
    return makeOverflowRec();
  }
  if (baseItems.length === 0) return initRec || createEmptyRec();
  let acc = initRec ? cloneRec(initRec) : cloneRec(baseItems[0]);
  const startIdx = initRec ? 0 : 1;
  const limit = Math.min(baseItems.length, MAX_ARR_ITEMS);
  const arrArgRec = makeArrayCallbackRec(baseItems);
  for (let i = startIdx; i < limit; i += 1) {
    const nextAcc = evalSingleReduceStep(targets, [acc, baseItems[i], makeNumRec(i), arrArgRec], state, depth);
    if (isRecEmpty(nextAcc)) {
      if (acc && acc.flags.has(OBJ_FLAG.FOLD_OVERFLOW)) {
        markFoldOverflow(state);
        return makeOverflowRec();
      }
      return createEmptyRec();
    }
    acc = nextAcc;
  }
  return acc;
}

function evalArrayReduceRec(baseArrays, safeArgs, state, depth, { rightToLeft = false, hasOverflow = false } = {}) {
  const out = createEmptyRec();
  if (!safeArgs || safeArgs.length === 0) return out;
  if (depth > 8) {
    markFoldOverflow(state);
    return makeOverflowRec();
  }
  if (hasOverflow) {
    markFoldOverflow(state);
    return makeOverflowRec();
  }
  const targets = resolveUserCallTargets(safeArgs[0], state, 0);
  if (targets.overflow) {
    out.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
    markFoldOverflow(state);
    if (targets.fnNodes.length === 0 && targets.boundFns.length === 0) return out;
  }
  if (targets.fnNodes.length === 0 && targets.boundFns.length === 0) return out;
  const initRec = safeArgs.length >= 2 && safeArgs[1] ? extractAstRhsRec(safeArgs[1], state, depth + 1) : null;
  for (const rawItems of baseArrays) {
    const baseItems = rightToLeft ? rawItems.toReversed() : rawItems;
    mergeRecInto(out, reduceSingleArrayRec(baseItems, initRec, targets, state, depth, hasOverflow), 0);
  }
  return out;
}

function evalFilterNumericCompare(op, left, right) {
  if (op === '>') return left > right;
  if (op === '>=') return left >= right;
  if (op === '<') return left < right;
  if (op === '<=') return left <= right;
  return null;
}

function isRecNonPrimitiveForFilter(rec) {
  return (
    rec.arrItems.length > 0 ||
    Boolean(rec.arrOverflow) ||
    rec.objProps.size > 0 ||
    Boolean(rec.objOverflow) ||
    rec.fnNodes.length > 0 ||
    rec.boundFnNodes.length > 0 ||
    rec.classNodes.length > 0 ||
    rec.regexVals.length > 0 ||
    rec.specialTags.size > 0 ||
    rec.boundCalls.length > 0 ||
    rec.coercedVals.size > 0 ||
    rec.prefixVals.size > 0 ||
    rec.protoRefs.size > 0 ||
    rec.flags.size > 0
  );
}

function extractExactFilterPrimitive(node, state) {
  if (!node || typeof node !== 'object') return null;
  if (node.type === 'Literal') {
    if (typeof node.value === 'string') return { kind: 'string', value: node.value };
    if (typeof node.value === 'number' && !Number.isNaN(node.value)) return { kind: 'number', value: node.value };
    if (typeof node.value === 'boolean') return { kind: 'boolean', value: node.value };
    if (node.value === null) return { kind: 'null', value: null };
    return null;
  }
  if (node.type === 'UnaryExpression' && (node.operator === '-' || node.operator === '+')) {
    const inner = extractExactFilterPrimitive(node.argument, state);
    if (inner && inner.kind === 'number') {
      return { kind: 'number', value: node.operator === '-' ? -inner.value : +inner.value };
    }
    return null;
  }
  if (node.type === 'Identifier') {
    const rec = getBindingRec(state, node.name);
    if (!rec) return node.name === 'undefined' ? { kind: 'undefined', value: undefined } : null;
    if (hasRecOverflowOrUnresolved(rec) || isRecNonPrimitiveForFilter(rec)) return null;
    if (rec.constVals.size === 1 && rec.numVals.size === 0) {
      return { kind: 'string', value: Array.from(rec.constVals)[0] };
    }
    if (rec.numVals.size === 1 && rec.constVals.size === 0) {
      return { kind: 'number', value: Array.from(rec.numVals)[0] };
    }
    return null;
  }
  if (node.type === 'MemberExpression') {
    const lenProps = extractMemberPropertyCandidates(node, state);
    if (lenProps.length === 1 && lenProps[0] === 'length' && !hasNonExactPropertyFlag(node.property, state)) {
      const objRec = extractAstRhsRec(node.object, state, 1);
      if (!objRec || hasRecOverflowOrNonExactIndex(objRec)) return null;
      if (
        objRec.constVals.size === 1 &&
        objRec.numVals.size === 0 &&
        objRec.arrItems.length === 0 &&
        !isRecNonPrimitiveForFilter(objRec)
      ) {
        return { kind: 'number', value: Array.from(objRec.constVals)[0].length };
      }
      if (
        objRec.arrItems.length > 0 &&
        !(objRec.arrOverflow && !isRecEmpty(objRec.arrOverflow)) &&
        objRec.constVals.size === 0 &&
        objRec.numVals.size === 0 &&
        objRec.coercedVals.size === 0 &&
        objRec.objProps.size === 0 &&
        !objRec.objOverflow &&
        objRec.fnNodes.length === 0 &&
        objRec.classNodes.length === 0 &&
        objRec.protoRefs.size === 0 &&
        (objRec.flags.has(OBJ_FLAG.ARRAY_PROTO) || hasMetaProp(objRec, INTERNAL_SENTINEL_KEYS.TYPED_ARRAY_BPE)) &&
        !objRec.flags.has(OBJ_FLAG.PLAIN_OBJECT) &&
        !objRec.flags.has(OBJ_FLAG.PROMISE_INSTANCE) &&
        !objRec.flags.has(OBJ_FLAG.SET_INSTANCE) &&
        !objRec.flags.has(OBJ_FLAG.MAP_INSTANCE)
      ) {
        return { kind: 'number', value: objRec.arrItems.length };
      }
    }
    const memRec = evalMemberAccessRec(node, state, 1);
    if (!memRec || hasRecOverflowOrUnresolved(memRec) || isRecNonPrimitiveForFilter(memRec)) return null;
    if (memRec.constVals.size === 1 && memRec.numVals.size === 0) {
      return { kind: 'string', value: Array.from(memRec.constVals)[0] };
    }
    if (memRec.numVals.size === 1 && memRec.constVals.size === 0) {
      return { kind: 'number', value: Array.from(memRec.numVals)[0] };
    }
    return null;
  }
  return null;
}

function evalFilterBinaryExpr(expr, state) {
  const op = expr.operator;
  const left = extractExactFilterPrimitive(expr.left, state);
  const right = extractExactFilterPrimitive(expr.right, state);
  if (!left || !right) return null;
  if (op === '===' || op === '!==') {
    const eq = left.kind === right.kind && left.value === right.value;
    return op === '===' ? eq : !eq;
  }
  if (op === '==' || op === '!=') {
    if (left.kind !== right.kind) return null;
    const eq = left.value === right.value;
    return op === '==' ? eq : !eq;
  }
  if (left.kind !== 'number' || right.kind !== 'number' || !Number.isFinite(left.value) || !Number.isFinite(right.value)) {
    return null;
  }
  return evalFilterNumericCompare(op, left.value, right.value);
}

function evalSimpleFilterPredicate(fnNode, itemRec, idx, state, boundArgs = [], boundThisRec = null, arrArgRec = null) {
  if (!fnNode || !fnNode.body) return null;
  if (fnNode.async || fnNode.generator) return true;
  let expr = fnNode.body;
  if (expr.type === 'BlockStatement') {
    if (expr.body.length !== 1 || expr.body[0].type !== 'ReturnStatement' || !expr.body[0].argument) return null;
    expr = expr.body[0].argument;
  }
  const childState = createLexicalCalleeEvalState(fnNode, state, null, boundThisRec);
  const cbArgs = arrArgRec ? [itemRec, makeNumRec(idx), arrArgRec] : [itemRec, makeNumRec(idx)];
  bindFnParamsToChildState(fnNode, boundArgs.concat(cbArgs), childState);
  if (expr.type === 'BinaryExpression') return evalFilterBinaryExpr(expr, childState);
  if (expr.type === 'Identifier') {
    const prim = extractExactFilterPrimitive(expr, childState);
    return prim ? Boolean(prim.value) : null;
  }
  return null;
}

function evalSingleFilterFn(fnNode, baseItems, state, boundArgs = [], boundThisRec = null) {
  const kept = [];
  let decidedAny = false;
  let hasIndeterminate = false;
  const hasExtraOverflow = baseItems.length > MAX_ARR_ITEMS;
  const arrArgRec = makeArrayCallbackRec(baseItems);
  for (let i = 0; i < baseItems.length && i < MAX_ARR_ITEMS; i += 1) {
    const res = evalSimpleFilterPredicate(fnNode, baseItems[i], i, state, boundArgs, boundThisRec, arrArgRec);
    if (res === false) {
      decidedAny = true;
      continue;
    }
    if (res === true) decidedAny = true;
    else hasIndeterminate = true;
    kept.push(baseItems[i]);
  }
  if (hasIndeterminate) return null;
  if (hasExtraOverflow) {
    markFoldOverflow(state);
    return null;
  }
  return decidedAny ? kept : null;
}

function evalArrayFilterTransform(baseItems, safeArgs, state, depth) {
  const out = [];
  let hasTargetOverflow = false;
  let hasFailedCandidate = false;
  if (safeArgs && safeArgs[0]) {
    const { fnNodes, boundFns, overflow } = resolveUserCallTargets(safeArgs[0], state, 0);
    hasTargetOverflow = overflow;
    for (const fnNode of fnNodes) {
      const filtered = evalSingleFilterFn(fnNode, baseItems, state);
      if (filtered) out.push(filtered);
      else hasFailedCandidate = true;
    }
    for (const bf of boundFns) {
      const filtered = evalSingleFilterFn(bf.fnNode, baseItems, state, bf.args, bf.boundThisRec || null);
      if (filtered) out.push(filtered);
      else hasFailedCandidate = true;
    }
  }
  if (hasTargetOverflow || hasFailedCandidate) {
    markFoldOverflow(state);
    out.push([makeOverflowRec()]);
  }
  if (out.length > 0) return out.slice(0, MAX_ARR_CANDIDATES);
  markFoldOverflow(state);
  out.push([makeOverflowRec()]);
  for (const item of baseItems) {
    if (out.length >= MAX_ARR_CANDIDATES) break;
    if (recToCoercibleStrings(item).some(isSinkRelevantConstString)) out.push([item]);
  }
  return out.slice(0, MAX_ARR_CANDIDATES);
}

function evalArrayFlatMapTransform(baseItems, safeArgs, state, depth) {
  const mapped = evalArrayMapTransform(baseItems, safeArgs, state, depth);
  return mapped.map((items) => evalArrayFlatTransform(items, null, state, depth + 1));
}

function appendArrOverflowIfPresent(arr, arrOverflow, atStart = false) {
  if (!arrOverflow || isRecEmpty(arrOverflow)) return arr;
  return atStart ? [arrOverflow, ...arr] : arr.concat([arrOverflow]);
}

function evalArraySliceWithOverflow(baseItems, safeArgs, state, depth, arrOverflow) {
  const argRecs = expandCallArgRecsBestEffort(safeArgs, state, depth + 1);
  const sliced = evalArraySliceCopies(baseItems, argRecs[0], argRecs[1], argRecs.length, state);
  if (!arrOverflow || isRecEmpty(arrOverflow)) return sliced;
  const withOv = [];
  for (const s of sliced) {
    withOv.push(appendArrOverflowIfPresent(s, arrOverflow, true));
    if (withOv.length < MAX_ARR_CANDIDATES) withOv.push(appendArrOverflowIfPresent(s, arrOverflow, false));
  }
  return withOv.slice(0, MAX_ARR_CANDIDATES);
}

function evalArrayMethodTransformSingle(props, baseItems, safeArgs, state, depth, arrOverflow = null, baseRec = null) {
  if (props.includes('reverse') || props.includes('toReversed')) {
    if (arrOverflow && !isRecEmpty(arrOverflow)) {
      markFoldOverflow(state);
      return [[makeOverflowRec()]];
    }
    return [appendArrOverflowIfPresent(baseItems.toReversed(), arrOverflow, true)];
  }
  if (props.includes('sort') || props.includes('toSorted')) {
    if ((safeArgs && safeArgs.length > 0) || (arrOverflow && !isRecEmpty(arrOverflow))) {
      markFoldOverflow(state);
      return [buildOverflowSortUnion(baseItems)];
    }
    return [evalArraySortCopy(baseItems, state)];
  }
  if (props.includes('slice')) return evalArraySliceWithOverflow(baseItems, safeArgs, state, depth, arrOverflow);
  const withOv = appendArrOverflowIfPresent(baseItems, arrOverflow);
  if (props.includes('concat')) return evalArrayConcatTransform(withOv, safeArgs, state, depth, baseRec);
  if (props.includes('flat')) return [evalArrayFlatTransform(withOv, safeArgs, state, depth)];
  if (props.includes('flatMap')) return evalArrayFlatMapTransform(withOv, safeArgs, state, depth);
  if (props.includes('filter')) return evalArrayFilterTransform(withOv, safeArgs, state, depth);
  if (props.includes('toSpliced')) {
    return evalArraySpliceCopies(withOv, expandCallArgRecsBestEffort(safeArgs, state, depth + 1), state);
  }
  if (props.includes('with')) {
    if (arrOverflow && !isRecEmpty(arrOverflow)) {
      markFoldOverflow(state);
      return [[makeOverflowRec()]];
    }
    return evalArrayWithCopies(withOv, expandCallArgRecsBestEffort(safeArgs, state, depth + 1), state);
  }
  if (props.includes('map')) return evalArrayMapTransform(withOv, safeArgs, state, depth);
  return [];
}

function splitBaseByRegexSeps(base, regexSeps, out, state = null, limits = null) {
  for (const rx of regexSeps) {
    if (!isLinearTimeSafeRegex(rx.pattern, rx.flags)) {
      markFoldOverflow(state);
      out.push([makeOverflowRec()]);
      if (out.length >= MAX_ARR_CANDIDATES) return true;
      continue;
    }
    let re;
    try {
      re = new RegExp(rx.pattern, rx.flags);
    } catch (err) {
      if (err instanceof SyntaxError) {
        markFoldOverflow(state);
        out.push([makeOverflowRec()]);
        if (out.length >= MAX_ARR_CANDIDATES) return true;
        continue;
      }
      throw err;
    }
    const limList = limits && limits.length > 0 ? limits : [undefined];
    for (const lim of limList) {
      const parts = lim === undefined ? base.split(re) : base.split(re, lim);
      if (parts.length > MAX_ARR_ITEMS) {
        markFoldOverflow(state);
        out.push([makeOverflowRec()]);
        out.push(parts.slice(0, MAX_ARR_ITEMS).map(makeStringRec));
      } else {
        out.push(parts.slice(0, MAX_ARR_ITEMS).map(makeStringRec));
      }
      if (out.length >= MAX_ARR_CANDIDATES) {
        markFoldOverflow(state);
        return true;
      }
    }
  }
  return false;
}

function evalStringSplitToArrays(baseVals, seps, regexSeps = [], state = null, limits = null) {
  const out = [];
  const orderedBases =
    baseVals.length > MAX_ARR_CANDIDATES
      ? baseVals.filter(isSinkRelevantConstString).concat(baseVals.filter((s) => !isSinkRelevantConstString(s)))
      : baseVals;
  const limList = limits && limits.length > 0 ? limits : [undefined];
  for (let bi = 0; bi < orderedBases.length; bi += 1) {
    const base = orderedBases[bi];
    for (let si = 0; si < seps.length; si += 1) {
      const sep = seps[si];
      for (let li = 0; li < limList.length; li += 1) {
        const lim = limList[li];
        const parts = sep === undefined ? [base] : lim === undefined ? base.split(sep) : base.split(sep, lim);
        if (parts.length > MAX_ARR_ITEMS) {
          markFoldOverflow(state);
          out.push([makeOverflowRec()]);
          out.push(parts.slice(0, MAX_ARR_ITEMS).map(makeStringRec));
        } else {
          out.push(parts.slice(0, MAX_ARR_ITEMS).map(makeStringRec));
        }
        if (out.length >= MAX_ARR_CANDIDATES) {
          const hasMore =
            li + 1 < limList.length || si + 1 < seps.length || bi + 1 < orderedBases.length || regexSeps.length > 0;
          if (hasMore) markFoldOverflow(state);
          return out;
        }
      }
    }
    if (splitBaseByRegexSeps(base, regexSeps, out, state, limits)) return out;
  }
  return out;
}

function evalArrProtoConcatMeta(baseArrays, fwdRecs, out, state = null) {
  for (const ba of baseArrays) {
    if (out.length >= MAX_ARR_CANDIDATES) {
      markFoldOverflow(state);
      return;
    }
    const merged = ba.slice();
    let sawOverflow = false;
    for (const r of fwdRecs) {
      if (r && (r.flags.has(OBJ_FLAG.FOLD_OVERFLOW) || (r.arrOverflow && !isRecEmpty(r.arrOverflow)))) {
        markFoldOverflow(state);
        sawOverflow = true;
      }
      if (
        r &&
        (lookupMetaProp(r, INTERNAL_SENTINEL_KEYS.SYMBOL_IS_CONCAT_SPREADABLE, state) ||
          r.flags.has(OBJ_FLAG.HAS_DYNAMIC_KEY))
      ) {
        markFoldOverflow(state);
        sawOverflow = true;
      }
      const isArrLike = Boolean(r && r.flags.has(OBJ_FLAG.ARRAY_PROTO));
      if (isArrLike) {
        const hasScalarBranch =
          r.constVals.size > 0 ||
          r.coercedVals.size > 0 ||
          r.numVals.size > 0 ||
          r.flags.has(OBJ_FLAG.HAS_NON_STR_NUM_PRIMITIVE) ||
          r.flags.has(OBJ_FLAG.HAS_UNRESOLVED_VALUE);
        if (hasScalarBranch) {
          markFoldOverflow(state);
          sawOverflow = true;
        }
        merged.push(...r.arrItems);
      } else {
        merged.push(r);
      }
    }
    if (merged.length > MAX_ARR_ITEMS || sawOverflow) {
      markFoldOverflow(state);
      out.push([makeOverflowRec()]);
    } else {
      out.push(merged);
    }
  }
}

function applyArrProtoMetaTag(method, baseArrays, fwdRecs, out, state = null, arrOv = null) {
  const hasArrOv = Boolean(arrOv && !isRecEmpty(arrOv));
  if (hasArrOv) markFoldOverflow(state);
  if (!fwdRecs && (method === 'slice' || method === 'toSpliced' || method === 'with' || method === 'concat' || method === 'map' || method === 'filter' || method === 'flatMap')) {
    markFoldOverflow(state);
    out.push([makeOverflowRec()]);
    return;
  }
  for (const ba of baseArrays) {
    if (method === 'reverse' || method === 'toReversed') {
      if (hasArrOv) {
        out.push([makeOverflowRec()]);
      } else {
        out.push(ba.toReversed().map((r) => cloneRec(r)));
      }
    } else if (method === 'sort' || method === 'toSorted') {
      if ((fwdRecs && fwdRecs.length > 0) || hasArrOv) {
        markFoldOverflow(state);
        out.push(buildOverflowSortUnion(hasArrOv ? ba.concat([arrOv]) : ba));
      } else {
        out.push(evalArraySortCopy(ba, state));
      }
    } else if (method === 'flat') {
      out.push(evalArrayFlatTransform(hasArrOv ? ba.concat([arrOv]) : ba, null, state));
    } else if (method === 'slice' && fwdRecs) {
      if (hasArrOv) out.push([makeOverflowRec()]);
      else out.push(...evalArraySliceCopies(ba, fwdRecs[0], fwdRecs[1], fwdRecs.length, state));
    } else if (method === 'toSpliced' && fwdRecs) {
      if (hasArrOv) out.push([makeOverflowRec()]);
      else out.push(...evalArraySpliceCopies(ba, fwdRecs, state));
    } else if (method === 'with' && fwdRecs) {
      if (hasArrOv) out.push([makeOverflowRec()]);
      else out.push(...evalArrayWithCopies(ba, fwdRecs, state));
    }
  }
  if (method === 'concat' && fwdRecs) {
    if (hasArrOv) out.push([makeOverflowRec()]);
    evalArrProtoConcatMeta(baseArrays, fwdRecs, out, state);
  }
}

function stringToArrayLikeItems(s, methodName, state) {
  if (methodName === 'concat') return [makeStringRec(s)];
  if (s.length > MAX_ARR_ITEMS) {
    markFoldOverflow(state);
    return [makeOverflowRec()];
  }
  const items = [];
  for (let i = 0; i < s.length; i += 1) items.push(makeStringRec(s[i]));
  return items;
}

function collectThisArgArrayLike(thisArgNode, state, depth, methodName = '') {
  const arrays = evalStaticArrayCandidates(thisArgNode, state, depth + 1);
  if (arrays.length > 0) return arrays;
  const strs = evalStaticStringCandidates(thisArgNode, state, depth + 1);
  return strs.map((s) => stringToArrayLikeItems(s, methodName, state));
}

function evalSplitFromRecs(bases, sepRec, hasSepArg, limitRec, hasLimitArg, sepNode, state, out) {
  if (bases.length === 0) return;
  if (
    sepRec &&
    ((sepRec.metaProps && lookupMetaProp(sepRec, INTERNAL_SENTINEL_KEYS.SYMBOL_SPLIT, state)) ||
      sepRec.flags.has(OBJ_FLAG.HAS_DYNAMIC_KEY) ||
      sepRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW) ||
      sepRec.flags.has(OBJ_FLAG.NON_EXACT_STRING) ||
      sepRec.flags.has(OBJ_FLAG.HAS_UNRESOLVED_VALUE))
  ) {
    markFoldOverflow(state);
    out.push([makeOverflowRec()]);
    return;
  }
  const seps = hasSepArg ? (sepRec ? recToCoercibleStrings(sepRec) : []) : [undefined];
  const regexSeps = sepRec ? sepRec.regexVals : [];
  if (hasSepArg && seps.length === 0 && regexSeps.length === 0) {
    markFoldOverflow(state);
    out.push([makeOverflowRec()]);
    return;
  }
  if (sepNode && state) {
    for (const c of expandAstCandidates(sepNode, 0, state)) {
      const cRec = extractAstRhsRec(c, state, 2);
      if (
        cRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW) ||
        cRec.flags.has(OBJ_FLAG.NON_EXACT_STRING) ||
        (recToCoercibleStrings(cRec).length === 0 && cRec.regexVals.length === 0)
      ) {
        markFoldOverflow(state);
        out.push([makeOverflowRec()]);
        return;
      }
    }
  }
  let limits = null;
  if (hasLimitArg) {
    if (!limitRec || limitRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW) || limitRec.flags.has(OBJ_FLAG.NON_EXACT_STRING)) {
      markFoldOverflow(state);
      out.push([makeOverflowRec()]);
      return;
    }
    limits = recToCoercibleNumbers(limitRec);
    if (limits.length === 0) {
      markFoldOverflow(state);
      out.push([makeOverflowRec()]);
      return;
    }
  }
  out.push(...evalStringSplitToArrays(bases, seps, regexSeps, state, limits));
}

function evalStringMatchFromRecs(baseStrs, rxRec, state, out) {
  if (
    rxRec &&
    (lookupMetaProp(rxRec, INTERNAL_SENTINEL_KEYS.SYMBOL_MATCH, state) ||
      rxRec.flags.has(OBJ_FLAG.HAS_DYNAMIC_KEY) ||
      rxRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW) ||
      rxRec.flags.has(OBJ_FLAG.NON_EXACT_STRING) ||
      rxRec.flags.has(OBJ_FLAG.HAS_UNRESOLVED_VALUE))
  ) {
    markFoldOverflow(state);
    out.push([makeOverflowRec()]);
  }
  if (baseStrs.length === 0 || !rxRec) return;
  const combinedRegexVals = rxRec.regexVals.slice();
  for (const s of recToCoercibleStrings(rxRec)) {
    combinedRegexVals.push({ pattern: s, flags: '' });
  }
  if (combinedRegexVals.length > 0) evalRegexMatchOrExecToArrays(baseStrs, combinedRegexVals, out, state, false);
}

function evalSingleMatchAllRegex(base, rx, state, out) {
  if (!rx.flags.includes('g') || rx.flags.includes('y') || !isLinearTimeSafeRegex(rx.pattern, rx.flags)) {
    markFoldOverflow(state);
    out.push([makeOverflowRec()]);
    return;
  }
  let re;
  try {
    re = new RegExp(rx.pattern, rx.flags);
  } catch (err) {
    if (err instanceof SyntaxError) {
      markFoldOverflow(state);
      out.push([makeOverflowRec()]);
      return;
    }
    throw err;
  }
  const matches = [];
  let overflowed = false;
  for (const m of base.matchAll(re)) {
    if (matches.length >= MAX_ARR_ITEMS) {
      overflowed = true;
      break;
    }
    const matchRec = createEmptyRec();
    for (let i = 0; i < m.length && i < MAX_ARR_ITEMS; i += 1) {
      matchRec.arrItems.push(typeof m[i] === 'string' ? makeStringRec(m[i]) : createEmptyRec());
    }
    if (m.length > MAX_ARR_ITEMS) {
      markFoldOverflow(state);
      mergeIntoOverflowSlot(matchRec, OVERFLOW_SLOT.ARR, makeOverflowRec(), 0);
    }
    matches.push(matchRec);
  }
  if (overflowed) {
    markFoldOverflow(state);
    matches.push(makeOverflowRec());
  }
  if (matches.length > 0) out.push(matches);
}

function evalStringMatchAllFromRecs(baseStrs, rxRec, state, out) {
  const hasBadRx =
    !rxRec ||
    lookupMetaProp(rxRec, INTERNAL_SENTINEL_KEYS.SYMBOL_MATCH_ALL, state) ||
    rxRec.flags.has(OBJ_FLAG.HAS_DYNAMIC_KEY) ||
    rxRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW) ||
    rxRec.flags.has(OBJ_FLAG.NON_EXACT_STRING) ||
    rxRec.flags.has(OBJ_FLAG.HAS_UNRESOLVED_VALUE);
  if (hasBadRx || baseStrs.length === 0) {
    markFoldOverflow(state);
    out.push([makeOverflowRec()]);
    return;
  }
  const combinedRegexVals = rxRec.regexVals.slice();
  for (const s of recToCoercibleStrings(rxRec)) {
    combinedRegexVals.push({ pattern: s, flags: 'g' });
  }
  if (combinedRegexVals.length === 0) {
    markFoldOverflow(state);
    out.push([makeOverflowRec()]);
    return;
  }
  for (const base of baseStrs) {
    for (const rx of combinedRegexVals) {
      evalSingleMatchAllRegex(base, rx, state, out);
      if (out.length >= MAX_ARR_CANDIDATES) {
        markFoldOverflow(state);
        return;
      }
    }
  }
}

function evalArrayMetaTagSingle(tag, thisArgNode, fwdRecs, safeArgs, state, depth, out, isApply = false) {
  if (tag === SPECIAL_TAG.STR_PROTO_SPLIT) {
    const bases = evalStaticStringCandidates(thisArgNode, state, depth + 1);
    const hasSep = Boolean(fwdRecs && fwdRecs.length >= 1);
    const hasLim = Boolean(fwdRecs && fwdRecs.length >= 2);
    evalSplitFromRecs(bases, hasSep ? fwdRecs[0] : null, hasSep, hasLim ? fwdRecs[1] : null, hasLim, null, state, out);
    return;
  }
  if (tag === SPECIAL_TAG.STR_PROTO_MATCH) {
    const bases = evalStaticStringCandidates(thisArgNode, state, depth + 1);
    const rxRec = fwdRecs && fwdRecs[0] ? fwdRecs[0] : null;
    evalStringMatchFromRecs(bases, rxRec, state, out);
    return;
  }
  if (tag === SPECIAL_TAG.STR_PROTO_MATCH_ALL) {
    const bases = evalStaticStringCandidates(thisArgNode, state, depth + 1);
    const rxRec = fwdRecs && fwdRecs[0] ? fwdRecs[0] : makeStringRec('');
    evalStringMatchAllFromRecs(bases, rxRec, state, out);
    return;
  }
  if (tag.startsWith(TAG_PREFIX.ARR_PROTO)) {
    const method = tag.slice(TAG_PREFIX.ARR_PROTO.length);
    let baseArrays = collectThisArgArrayLike(thisArgNode, state, depth, method);
    if (method === 'concat' && baseArrays.length === 0 && thisArgNode) {
      baseArrays = [[extractAstRhsRec(thisArgNode, state, depth + 1)]];
    }
    const arrOv = thisArgNode ? collectArrOverflowRec(thisArgNode, state, depth + 1) : null;
    applyArrProtoMetaTag(method, baseArrays, fwdRecs, out, state, arrOv);
    return;
  }
  if (ARRAY_BUILDER_TAGS.has(tag)) {
    if (isApply && fwdRecs === null) {
      markFoldOverflow(state);
      out.push([makeOverflowRec()]);
      return;
    }
    evalTaggedArrayBuilderCall(tag, fwdRecs || [], isApply ? [] : safeArgs.slice(1), state, depth, out);
  }
}

function evalArrayMetaCallCandidates(cc, props, safeArgs, state, depth, out) {
  const thisArgNode = safeArgs[0];
  const isApply = props.includes('apply');
  const fwdRecs = isApply
    ? evalStaticArrayItemRecs(safeArgs[1], state, depth + 1)
    : expandCallArgRecsBestEffort(safeArgs.slice(1), state, depth + 1);
  for (const tag of resolveAstSpecialFnTags(cc.object, state, depth + 1)) {
    evalArrayMetaTagSingle(tag, thisArgNode, fwdRecs, safeArgs, state, depth, out, isApply);
  }
}

function evalStringSplitMemberCall(cc, safeArgs, state, depth, out) {
  const bases = evalStaticStringCandidates(cc.object, state, depth + 1);
  if (bases.length === 0) return;
  const hasSep = safeArgs.length >= 1 && Boolean(safeArgs[0]);
  const hasLim = safeArgs.length >= 2 && Boolean(safeArgs[1]);
  const sepRec = hasSep ? extractAstRhsRec(safeArgs[0], state, depth + 1) : null;
  const limRec = hasLim ? extractAstRhsRec(safeArgs[1], state, depth + 1) : null;
  evalSplitFromRecs(bases, sepRec, hasSep, limRec, hasLim, hasSep ? safeArgs[0] : null, state, out);
}

function evalSetAddMemberCall(cc, safeArgs, state, depth, out) {
  const recvRec = extractAstRhsRec(cc.object, state, depth + 1);
  if (!recvRec.flags.has(OBJ_FLAG.SET_INSTANCE)) return;
  if (
    recvRec.arrItems.length >= MAX_ARR_ITEMS ||
    recvRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW) ||
    (recvRec.arrOverflow && !isRecEmpty(recvRec.arrOverflow))
  ) {
    markFoldOverflow(state);
    out.push([makeOverflowRec()]);
    return;
  }
  const nextItems = recvRec.arrItems.map((item) => cloneRec(item, 0));
  nextItems.push(extractAstRhsRec(safeArgs[0], state, depth + 1));
  out.push(nextItems);
}

function execSingleSafeRegex(base, rx, state = null, isExec = false) {
  if (rx.flags.includes('y') || (isExec && rx.flags.includes('g'))) {
    markFoldOverflow(state);
    return [makeOverflowRec()];
  }
  if (!isLinearTimeSafeRegex(rx.pattern, rx.flags)) {
    markFoldOverflow(state);
    return [makeOverflowRec()];
  }
  let re;
  try {
    re = new RegExp(rx.pattern, rx.flags);
  } catch (err) {
    if (err instanceof SyntaxError) {
      markFoldOverflow(state);
      return [makeOverflowRec()];
    }
    throw err;
  }
  const res = !isExec && rx.flags.includes('g') ? base.match(re) : re.exec(base);
  if (!Array.isArray(res) || res.length === 0) return null;
  if (res.length > MAX_ARR_ITEMS) {
    markFoldOverflow(state);
    return [makeOverflowRec()];
  }
  return res.slice(0, MAX_ARR_ITEMS).map((s) => (typeof s === 'string' ? makeStringRec(s) : createEmptyRec()));
}

function evalRegexMatchOrExecToArrays(baseStrs, regexVals, out, state = null, isExec = false) {
  for (const base of baseStrs) {
    for (const rx of regexVals) {
      const matched = execSingleSafeRegex(base, rx, state, isExec);
      if (matched) out.push(matched);
      if (out.length >= MAX_ARR_CANDIDATES) {
        markFoldOverflow(state);
        return;
      }
    }
  }
}

function makeEntryTupleRec(firstRec, secondRec) {
  const pair = createEmptyRec();
  pair.arrItems.push(firstRec, secondRec);
  return pair;
}

function pushMapIteratorArrays(recvRec, props, state, out) {
  const hasOverflow =
    recvRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW) ||
    recvRec.flags.has(OBJ_FLAG.HAS_DYNAMIC_KEY) ||
    recvRec.flags.has(OBJ_FLAG.MAP_ORDER_MUTATED) ||
    hasMetaProp(recvRec, INTERNAL_SENTINEL_KEYS.WEAK_MAP_ANY) ||
    Boolean(recvRec.objOverflow && !isRecEmpty(recvRec.objOverflow)) ||
    recvRec.objProps.size > MAX_ARR_ITEMS;
  if (hasOverflow) {
    markFoldOverflow(state);
    out.push([makeOverflowRec()]);
    return;
  }
  const entries = Array.from(recvRec.objProps.entries()).filter(
    ([k]) => typeof k === 'string' && !k.startsWith(INTERNAL_SENTINEL_KEYS.WEAK_MAP_IDENT_PREFIX)
  );
  if (entries.length === 0) return;
  const makeMapKeyRec = (k) => {
    const kr = makeStringRec(k);
    if (
      recvRec.flags.has(OBJ_FLAG.HAS_NON_STR_NUM_PRIMITIVE) ||
      /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(k)
    ) {
      kr.flags.add(OBJ_FLAG.NON_EXACT_STRING);
      kr.flags.add(OBJ_FLAG.HAS_NON_STR_NUM_PRIMITIVE);
    }
    return kr;
  };
  if (props.includes('keys')) out.push(entries.map(([k]) => makeMapKeyRec(k)));
  if (props.includes('values') || props.includes('toArray')) out.push(entries.map(([, v]) => cloneRec(v, 0)));
  if (props.includes('entries')) out.push(entries.map(([k, v]) => makeEntryTupleRec(makeMapKeyRec(k), cloneRec(v, 0))));
}

function pushSetOrArrayIteratorArrays(baseArrays, isSet, props, out) {
  for (const arr of baseArrays) {
    if (props.includes('values') || props.includes('toArray') || (isSet && props.includes('keys'))) {
      out.push(arr);
    }
    if (!isSet && props.includes('keys')) {
      out.push(arr.map((_item, idx) => makeNumRec(idx)));
    }
    if (props.includes('entries')) {
      out.push(
        arr.map((item, idx) =>
          makeEntryTupleRec(isSet ? cloneRec(item, 0) : makeNumRec(idx), cloneRec(item, 0))
        )
      );
    }
  }
}

function evalIteratorPassThroughCall(cc, props, safeArgs, state, depth, out) {
  const iterMethods = props.some((p) => p === 'values' || p === 'keys' || p === 'entries' || p === 'toArray');
  if (iterMethods) {
    const recvRec = extractAstRhsRec(cc.object, state, depth + 1);
    if (
      recvRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW) ||
      recvRec.flags.has(OBJ_FLAG.HAS_DYNAMIC_KEY) ||
      recvRec.flags.has(OBJ_FLAG.MAP_ORDER_MUTATED) ||
      Boolean(recvRec.objOverflow) ||
      props.some((p) => (p === 'values' || p === 'keys' || p === 'entries' || p === 'toArray') && recvRec.objProps.has(p))
    ) {
      markFoldOverflow(state);
      out.push([makeOverflowRec()]);
      return;
    }
    if (recvRec.flags.has(OBJ_FLAG.MAP_INSTANCE)) {
      pushMapIteratorArrays(recvRec, props, state, out);
      return;
    }
    const isSet = recvRec.flags.has(OBJ_FLAG.SET_INSTANCE);
    const arrOv = collectArrOverflowRec(cc.object, state, depth + 1);
    if (recvRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW) || (arrOv && !isRecEmpty(arrOv))) {
      markFoldOverflow(state);
      out.push([makeOverflowRec()]);
      return;
    }
    let baseArrays = evalStaticArrayCandidates(cc.object, state, depth + 1);
    if (baseArrays.length === 0 && isSet && recvRec.arrItems.length > 0) {
      baseArrays = [recvRec.arrItems];
    }
    if (baseArrays.length > 0) {
      pushSetOrArrayIteratorArrays(baseArrays, isSet, props, out);
    }
    return;
  }
  if (props.includes('from') && collectObjectFlags(cc.object, state, depth + 1).has(OBJ_FLAG.ITERATOR_CTOR) && safeArgs[0]) {
    out.push(...evalSpreadIterableCandidates(safeArgs[0], state, depth + 1));
  }
}

function evalArrayMemberCallCand(cc, safeArgs, state, depth, out) {
  const props = extractMemberPropertyCandidates(cc, state);
  if (props.includes('split')) evalStringSplitMemberCall(cc, safeArgs, state, depth, out);
  if (props.includes('match') && safeArgs[0]) {
    const baseStrs = evalStaticStringCandidates(cc.object, state, depth + 1);
    const rxRec = extractAstRhsRec(safeArgs[0], state, depth + 1);
    evalStringMatchFromRecs(baseStrs, rxRec, state, out);
  }
  if (props.includes('matchAll')) {
    const baseStrs = evalStaticStringCandidates(cc.object, state, depth + 1);
    const rxRec = safeArgs[0] ? extractAstRhsRec(safeArgs[0], state, depth + 1) : makeStringRec('');
    evalStringMatchAllFromRecs(baseStrs, rxRec, state, out);
  }
  if (props.includes('exec') && safeArgs[0]) {
    const rxRec = extractAstRhsRec(cc.object, state, depth + 1);
    if (rxRec && (rxRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW) || rxRec.flags.has(OBJ_FLAG.NON_EXACT_STRING))) {
      markFoldOverflow(state);
      out.push([makeOverflowRec()]);
    }
    const argStrs = evalStaticStringCandidates(safeArgs[0], state, depth + 1);
    if (rxRec.regexVals.length > 0 && argStrs.length > 0) evalRegexMatchOrExecToArrays(argStrs, rxRec.regexVals, out, state, true);
  }
  if (props.includes('subarray')) {
    const recvRec = extractAstRhsRec(cc.object, state, depth + 1);
    if (recvRec.arrItems.length > 0) {
      const argRecs = expandCallArgRecsBestEffort(safeArgs, state, depth + 1);
      out.push(...evalArraySliceCopies(recvRec.arrItems, argRecs[0], argRecs[1], argRecs.length, state));
    }
  }
  evalIteratorPassThroughCall(cc, props, safeArgs, state, depth, out);
  if (props.includes('call') || props.includes('apply')) evalArrayMetaCallCandidates(cc, props, safeArgs, state, depth, out);
  if (props.some((p) => DIRECT_ARR_TRANSFORM_METHODS.has(p))) {
    const arrOv = collectArrOverflowRec(cc.object, state, depth + 1);
    const recvRec = props.includes('concat') ? extractAstRhsRec(cc.object, state, depth + 1) : null;
    for (const baseItems of evalStaticArrayCandidates(cc.object, state, depth + 1)) {
      out.push(...evalArrayMethodTransformSingle(props, baseItems, safeArgs, state, depth, arrOv, recvRec));
    }
  }
  if (props.includes('add') && safeArgs.length > 0) evalSetAddMemberCall(cc, safeArgs, state, depth, out);
}

const CANONICAL_ARRAY_INDEX_RE = /^(?:0|[1-9]\d*)$/;

function sortOrdinaryOwnPropertyEntries(entries) {
  const indexEntries = [];
  const otherEntries = [];
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    const k = entry[0];
    if (CANONICAL_ARRAY_INDEX_RE.test(k)) {
      const idx = Number(k);
      if (idx >= 0 && idx <= 0xfffffffe) {
        indexEntries.push([idx, entry]);
        continue;
      }
    }
    otherEntries.push(entry);
  }
  indexEntries.sort((a, b) => a[0] - b[0]);
  return indexEntries.map((pair) => pair[1]).concat(otherEntries);
}

function evalObjectArrayBuilderTag(tag, argRecs, rawArgs, state, depth, out) {
  const objMap = rawArgs && rawArgs[0] ? evalStaticObjPropMap(rawArgs[0], state, depth + 1) : null;
  const srcProps = objMap || (argRecs[0] ? argRecs[0].objProps : null);
  const srcRec = argRecs[0] || null;
  const arrItems =
    srcRec && srcRec.arrItems.length > 0
      ? srcRec.arrItems
      : rawArgs && rawArgs[0]
        ? evalStaticArrayItemRecs(rawArgs[0], state, depth + 1)
        : null;
  const hasArrOv = Boolean(
    (srcRec && (srcRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW) || (srcRec.arrOverflow && !isRecEmpty(srcRec.arrOverflow)))) ||
      (rawArgs && rawArgs[0] && collectArrOverflowRec(rawArgs[0], state, depth + 1))
  );
  if (hasArrOv || (arrItems && arrItems.length > MAX_ARR_ITEMS)) {
    markFoldOverflow(state);
    out.push([makeOverflowRec()]);
    return;
  }
  const inhRec =
    (objMap && objMap[META_MAP_SYM] && objMap[META_MAP_SYM].get(INTERNAL_SENTINEL_KEYS.PROTO_INHERITED_KEYS)) ||
    getMetaProp(srcRec, INTERNAL_SENTINEL_KEYS.PROTO_INHERITED_KEYS) ||
    null;
  const nonEnumRec =
    (objMap && objMap[META_MAP_SYM] && objMap[META_MAP_SYM].get(INTERNAL_SENTINEL_KEYS.NON_ENUMERABLE_KEYS)) ||
    getMetaProp(srcRec, INTERNAL_SENTINEL_KEYS.NON_ENUMERABLE_KEYS) ||
    null;
  const combinedEntriesMap = new Map();
  if (arrItems && arrItems.length > 0) {
    for (let i = 0; i < arrItems.length; i += 1) {
      combinedEntriesMap.set(String(i), arrItems[i]);
    }
  }
  if (srcProps && srcProps.size > 0) {
    for (const [k, v] of srcProps.entries()) {
      if (
        typeof k !== 'string' ||
        isPreservedInternalPropKey(k) ||
        k.startsWith('@@') ||
        (inhRec && inhRec.constVals.has(k)) ||
        (nonEnumRec && nonEnumRec.constVals.has(k))
      ) {
        continue;
      }
      combinedEntriesMap.set(k, v);
    }
  }
  const entries = sortOrdinaryOwnPropertyEntries(Array.from(combinedEntriesMap.entries()));
  if (entries.length === 0 && (!srcProps || srcProps.size === 0)) return;
  const ov = (objMap && objMap.get(OBJ_OVERFLOW_KEY)) || (srcRec && srcRec.objOverflow);
  const objHasFoldOv = Boolean(
    srcRec &&
      (srcRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW) ||
        srcRec.flags.has(OBJ_FLAG.HAS_DYNAMIC_KEY) ||
        srcRec.flags.has(OBJ_FLAG.NON_EXACT_STRING) ||
        srcRec.flags.has(OBJ_FLAG.HAS_UNRESOLVED_VALUE) ||
        srcRec.protoRefs.size > 0)
  );
  const truncated =
    entries.length > MAX_ARR_ITEMS ||
    (ov && entries.length >= MAX_ARR_ITEMS) ||
    objHasFoldOv ||
    (tag !== SPECIAL_TAG.OBJECT_ENTRIES && Boolean(ov && ov.flags.has(OBJ_FLAG.FOLD_OVERFLOW)));
  if (truncated) {
    markFoldOverflow(state);
    out.push([makeOverflowRec()]);
    return;
  }
  if (tag === SPECIAL_TAG.OBJECT_KEYS) {
    const list = entries.map(([k]) => makeStringRec(k));
    if (ov) list.push(cloneRec(ov, 0));
    out.push(list);
    return;
  }
  if (tag === SPECIAL_TAG.OBJECT_VALUES) {
    const list = entries.map(([, v]) => cloneRec(v, 0));
    if (ov) list.push(cloneRec(ov, 0));
    out.push(list);
    return;
  }
  const list = entries.map(([k, v]) => makeEntryTupleRec(makeStringRec(k), cloneRec(v, 0)));
  if (ov) {
    const pair = createEmptyRec();
    pair.arrItems.push(objHasFoldOv ? cloneRec(ov, 0) : makeUnresolvedRec(), cloneRec(ov, 0));
    list.push(pair);
  }
  out.push(list);
}

function buildArrayLikeItemsFromRec(srcRec, state = null) {
  if (!srcRec || !srcRec.objProps.has('length')) return [];
  const lenRec = srcRec.objProps.get('length');
  if (hasRecOverflowOrNonExactIndex(lenRec) || recHasNonFiniteCoercibleNumber(lenRec)) {
    markFoldOverflow(state);
    return [[makeOverflowRec()]];
  }
  const lenNums = recToCoercibleNumbers(lenRec, state);
  const out = [];
  for (const rawLen of lenNums) {
    if (!Number.isFinite(rawLen)) {
      markFoldOverflow(state);
      out.push([makeOverflowRec()]);
      continue;
    }
    const len = rawLen <= 0 ? 0 : Math.trunc(rawLen);
    if (len <= 0) continue;
    if (len > MAX_ARR_ITEMS) {
      markFoldOverflow(state);
      out.push([makeOverflowRec()]);
      continue;
    }
    const items = [];
    for (let i = 0; i < len; i += 1) {
      const propRec = srcRec.objProps.get(String(i));
      items.push(propRec ? cloneRec(propRec, 0) : createEmptyRec());
    }
    out.push(items);
  }
  return out;
}

function evalArrayFromBuilder(srcRec, rawArgs, state, depth, out, mapperArgRec = null) {
  const baseArrays = [];
  if (rawArgs && rawArgs[0]) {
    baseArrays.push(...evalStaticArrayCandidates(rawArgs[0], state, depth + 1));
  } else if (srcRec && srcRec.arrItems.length > 0) {
    baseArrays.push(srcRec.arrItems);
  }
  const rawArrOv = rawArgs && rawArgs[0] ? collectArrOverflowRec(rawArgs[0], state, depth + 1) : null;
  const hasCustomIter = Boolean(
    (srcRec &&
      (lookupMetaProp(srcRec, INTERNAL_SENTINEL_KEYS.SYMBOL_ITERATOR, state) ||
        lookupMetaProp(srcRec, INTERNAL_SENTINEL_KEYS.SYMBOL_ASYNC_ITERATOR, state) ||
        srcRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW) ||
        srcRec.flags.has(OBJ_FLAG.MAP_ORDER_MUTATED) ||
        (srcRec.arrOverflow && !isRecEmpty(srcRec.arrOverflow)))) ||
      (rawArrOv && !isRecEmpty(rawArrOv))
  );
  if (srcRec) {
    for (const s of srcRec.constVals) {
      const chars = Array.from(s);
      if (chars.length > MAX_ARR_ITEMS) {
        markFoldOverflow(state);
        baseArrays.push([makeOverflowRec()]);
      } else {
        baseArrays.push(chars.map(makeStringRec));
      }
    }
    if (baseArrays.length === 0) baseArrays.push(...buildArrayLikeItemsFromRec(srcRec, state));
  }
  if (rawArgs && rawArgs[0] && collectObjectFlags(rawArgs[0], state, depth + 1).has(OBJ_FLAG.DOM_EL_LIST)) {
    const domElRec = createEmptyRec();
    domElRec.flags.add(OBJ_FLAG.DOM_EL);
    baseArrays.push([domElRec]);
  }
  if (hasCustomIter || (baseArrays.length === 0 && rawArgs && rawArgs[0])) {
    markFoldOverflow(state);
    baseArrays.push([makeOverflowRec()]);
  }
  if (rawArgs && rawArgs[1]) {
    for (const arr of baseArrays) {
      out.push(...evalArrayMapTransform(arr, [rawArgs[1]], state, depth));
    }
    return;
  }
  if (mapperArgRec) {
    for (const arr of baseArrays) {
      out.push(...evalArrayMapTransformFromRec(arr, mapperArgRec, state, depth));
    }
    return;
  }
  out.push(...baseArrays);
}

function evalTaggedArrayBuilderCall(tag, argRecs, rawArgs, state, depth, out) {
  if (tag === SPECIAL_TAG.ARRAY_OF) {
    if (argRecs.length > MAX_ARR_ITEMS) {
      markFoldOverflow(state);
      out.push([makeOverflowRec()]);
    } else if (argRecs.length > 0) {
      out.push(argRecs);
    }
    return;
  }
  if (tag === SPECIAL_TAG.ARRAY_FROM || tag === SPECIAL_TAG.ARRAY_FROM_ASYNC) {
    evalArrayFromBuilder(argRecs[0], rawArgs, state, depth, out, argRecs[1] || null);
    return;
  }
  evalObjectArrayBuilderTag(tag, argRecs, rawArgs, state, depth, out);
}

function evalArrayCtorCall(safeArgs, state, depth, out) {
  if (safeArgs.length === 0) return;
  const argRecs = expandCallArgRecsBestEffort(safeArgs, state, depth + 1);
  if (safeArgs.length === 1 && argRecs[0] && argRecs[0].numVals.size > 0 && argRecs[0].constVals.size === 0) return;
  if (argRecs.length > MAX_ARR_ITEMS) {
    markFoldOverflow(state);
    out.push([makeOverflowRec()]);
  } else if (argRecs.length > 0) {
    out.push(argRecs);
  }
}

const ARRAY_BUILDER_TAGS = new Set([
  SPECIAL_TAG.ARRAY_FROM,
  SPECIAL_TAG.ARRAY_FROM_ASYNC,
  SPECIAL_TAG.ARRAY_OF,
  SPECIAL_TAG.OBJECT_KEYS,
  SPECIAL_TAG.OBJECT_VALUES,
  SPECIAL_TAG.OBJECT_ENTRIES,
]);

function evalTaggedArrayBuildersForCall(callNode, tags, safeArgs, state, depth, out) {
  const builderTags = tags.filter((t) => ARRAY_BUILDER_TAGS.has(t));
  const bcs = resolveAstBoundCalls(callNode.callee, state, depth + 1).filter((bc) => ARRAY_BUILDER_TAGS.has(bc.tag));
  if (builderTags.length === 0 && bcs.length === 0) return;
  const argRecs = expandCallArgRecsBestEffort(safeArgs, state, depth + 1);
  for (const bt of builderTags) evalTaggedArrayBuilderCall(bt, argRecs, safeArgs, state, depth, out);
  for (const bc of bcs) evalTaggedArrayBuilderCall(bc.tag, bc.args.concat(argRecs), [], state, depth, out);
}

function evalArrayCallCandidates(callNode, state, depth) {
  const safeArgs = Array.isArray(callNode.arguments) ? callNode.arguments : [];
  const out = [];
  if (
    callNode.callee &&
    ((callNode.callee.type === 'Identifier' && callNode.callee.name === 'structuredClone') ||
      (callNode.callee.type === 'MemberExpression' && extractMemberPropertyCandidates(callNode.callee, state).includes('structuredClone'))) &&
    safeArgs[0]
  ) {
    out.push(...evalStaticArrayCandidates(safeArgs[0], state, depth + 1));
  }
  if (collectObjectFlags(callNode.callee, state, depth + 1).has(OBJ_FLAG.ARRAY)) evalArrayCtorCall(safeArgs, state, depth, out);
  const tags = resolveAstSpecialFnTags(callNode.callee, state, depth + 1);
  if (safeArgs.length > 0 && isPotentialJsonParseCallee(callNode.callee, state) && tags.includes(SPECIAL_TAG.JSON_PARSE)) {
    const parsed = evalJsonParseRec(expandCallArgRecsBestEffort(safeArgs, state, depth + 1), state);
    if (parsed.arrItems.length > 0) out.push(parsed.arrItems);
  }
  evalTaggedArrayBuildersForCall(callNode, tags, safeArgs, state, depth, out);
  for (const cc of expandAstCandidates(callNode.callee, 0, state)) {
    if (cc.type === 'MemberExpression') evalArrayMemberCallCand(cc, safeArgs, state, depth, out);
  }
  const userRet = evalUserCallCombinedRec(callNode.callee, safeArgs, state, depth, callNode);
  if (userRet.arrItems.length > 0) out.push(userRet.arrItems);
  if (out.length === 0 && depth < 18) {
    const callRec = createEmptyRec();
    populateCallResultRec(callRec, callNode, state, depth + 1);
    if (callRec.arrItems.length > 0) out.push(callRec.arrItems);
  }
  if (out.length > MAX_ARR_CANDIDATES) {
    markFoldOverflow(state);
    return out.slice(0, MAX_ARR_CANDIDATES);
  }
  return out;
}

function evalSpreadIterableWithStatus(argNode, state, depth) {
  const srcRec = argNode ? extractAstRhsRec(argNode, state, depth + 1) : null;
  const preserveTupleSlot0 = Boolean(srcRec && srcRec[SAFE_TUPLE_SLOT0_SYM]);
  const hasCustomIter = Boolean(
    srcRec &&
      (lookupMetaProp(srcRec, INTERNAL_SENTINEL_KEYS.SYMBOL_ITERATOR, state) ||
        lookupMetaProp(srcRec, INTERNAL_SENTINEL_KEYS.SYMBOL_ASYNC_ITERATOR, state) ||
        srcRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW) ||
        srcRec.flags.has(OBJ_FLAG.MAP_ORDER_MUTATED) ||
        (srcRec.arrOverflow && !isRecEmpty(srcRec.arrOverflow)))
  );
  const arrays = evalStaticArrayCandidates(argNode, state, depth + 1);
  if (arrays.length > 0) {
    if (hasCustomIter) {
      markFoldOverflow(state);
      return { variants: arrays.concat([[makeOverflowRec()]]), exactLength: false, safeTupleSlot0: preserveTupleSlot0 };
    }
    return { variants: arrays, exactLength: true, safeTupleSlot0: preserveTupleSlot0 };
  }
  const strs = evalStaticStringCandidates(argNode, state, depth + 1);
  if (strs.length > 0) {
    const strOverflow = strs.some((s) => Array.from(s).length > MAX_ARR_ITEMS);
    if (hasCustomIter || strOverflow) {
      markFoldOverflow(state);
      return { variants: strs.map((s) => Array.from(s.slice(0, MAX_ARR_ITEMS), makeStringRec)).concat([[makeOverflowRec()]]), exactLength: false };
    }
    return { variants: strs.map((s) => Array.from(s, makeStringRec)), exactLength: true };
  }
  markFoldOverflow(state);
  return { variants: [[makeOverflowRec()]], exactLength: false };
}

function evalSpreadIterableCandidates(argNode, state, depth) {
  return evalSpreadIterableWithStatus(argNode, state, depth).variants;
}

function appendRecToCandidateArrays(accArrays, itemRec, state = null) {
  return accArrays.map((a) => {
    if (a.length < MAX_ARR_ITEMS) return a.concat([itemRec]);
    markFoldOverflow(state);
    return a;
  });
}

function evalArrayExprCandidates(arrNode, state, depth) {
  let accArrays = [[]];
  let sawUnresolvedSpread = false;
  const exceeded = arrNode.elements.length > MAX_ARR_ITEMS;
  if (exceeded) markFoldOverflow(state);
  const limit = Math.min(arrNode.elements.length, MAX_ARR_ITEMS);
  for (let j = 0; j < limit; j += 1) {
    const el = arrNode.elements[j];
    if (!el) {
      const emptyRec = sawUnresolvedSpread ? makeOverflowRec() : createEmptyRec();
      emptyRec.flags.add(OBJ_FLAG.HAS_NON_STR_NUM_PRIMITIVE);
      emptyRec.flags.add(OBJ_FLAG.SPARSE_HOLE);
      accArrays = appendRecToCandidateArrays(accArrays, emptyRec, state);
    } else if (el.type === 'SpreadElement') {
      const { variants, exactLength, safeTupleSlot0 } = evalSpreadIterableWithStatus(el.argument, state, depth);
      if (safeTupleSlot0 && arrNode.elements.length === 1) {
        arrNode[SAFE_TUPLE_SLOT0_SYM] = true;
      }
      if (!exactLength || variants.length === 0) {
        markFoldOverflow(state);
        sawUnresolvedSpread = true;
        const safeVariants = variants.length > 0 ? variants : [[makeOverflowRec()]];
        accArrays = concatArrayCandidatePairs(accArrays, safeVariants, state);
      } else {
        accArrays = concatArrayCandidatePairs(accArrays, variants, state);
      }
    } else {
      let itemRec = extractAstRhsRec(el, state, depth + 1);
      if (sawUnresolvedSpread) {
        itemRec = cloneRec(itemRec, 0);
        itemRec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
      }
      accArrays = appendRecToCandidateArrays(accArrays, itemRec, state);
    }
  }
  return accArrays;
}

function collectNewExprArrayCand(c, state, depth, out) {
  const flags = collectObjectFlags(c.callee, state, depth + 1);
  const safeArgs = Array.isArray(c.arguments) ? c.arguments : [];
  if (flags.has(OBJ_FLAG.ARRAY)) evalArrayCtorCall(safeArgs, state, depth, out);
  else if (flags.has(OBJ_FLAG.SET_CTOR) && safeArgs[0]) out.push(...evalSpreadIterableCandidates(safeArgs[0], state, depth + 1));
}

function pushRecArrayOrOverflow(rec, state, out) {
  if (!rec) return;
  if (rec.flags.has(OBJ_FLAG.FOLD_OVERFLOW)) markFoldOverflow(state);
  if (rec.arrItems.length > 0) out.push(rec.arrItems);
  else if (rec.flags.has(OBJ_FLAG.FOLD_OVERFLOW)) out.push([makeOverflowRec()]);
}

function collectSingleArrayCand(c, state, depth, out) {
  if (c.type === 'ArrayExpression' && Array.isArray(c.elements)) {
    out.push(...evalArrayExprCandidates(c, state, depth));
  } else if (c.type === 'Identifier') {
    pushRecArrayOrOverflow(getBindingRec(state, c.name), state, out);
  } else if (c.type === 'MemberExpression') {
    pushRecArrayOrOverflow(evalMemberAccessRec(c, state, depth + 1), state, out);
  } else if (c.type === 'CallExpression') {
    out.push(...evalArrayCallCandidates(c, state, depth));
  } else if (c.type === 'NewExpression') {
    collectNewExprArrayCand(c, state, depth, out);
  }
}

function evalStaticArrayCandidates(node, state, depth = 0) {
  if (!node || typeof node !== 'object') return [];
  if (depth > 24) {
    markFoldOverflow(state);
    return [[makeOverflowRec()]];
  }
  return runWithTransientMemoSlot(MEMO_SLOT.ARR, node, state, 10, depth, (a) => a.slice(), () => {
    const out = [];
    const cands = expandAstCandidates(node, 0, state);
    for (let i = 0; i < cands.length; i += 1) {
      collectSingleArrayCand(cands[i], state, depth, out);
      if (out.length > MAX_ARR_CANDIDATES || (out.length >= MAX_ARR_CANDIDATES && i + 1 < cands.length)) {
        markFoldOverflow(state);
        return out.slice(0, MAX_ARR_CANDIDATES);
      }
    }
    return out;
  });
}

function mergeArrayCandidatesToRecs(arrays, state = null) {
  if (!arrays || arrays.length === 0) return null;
  if (arrays.length === 1) return arrays[0];
  let minLen = arrays[0].length;
  let maxLen = arrays[0].length;
  for (const arr of arrays) {
    if (arr.length < minLen) minLen = arr.length;
    if (arr.length > maxLen) maxLen = arr.length;
  }
  if (minLen !== maxLen) {
    markFoldOverflow(state);
    return [makeOverflowRec()];
  }
  if (maxLen > MAX_ARR_ITEMS) {
    markFoldOverflow(state);
    return [makeOverflowRec()];
  }
  const merged = [];
  let hasBenignOv = false;
  let hasBenignCandOv = false;
  for (let i = 0; i < maxLen && i < MAX_ARR_ITEMS; i += 1) {
    const slot = createEmptyRec();
    for (const arr of arrays) {
      if (arr[BENIGN_ARR_OVERFLOW_SYM]) hasBenignOv = true;
      if (arr[BENIGN_CAND_OVERFLOW_SYM]) hasBenignCandOv = true;
      mergeRecInto(slot, arr[i], 0);
    }
    if (hasBenignCandOv) {
      slot.flags.add(OBJ_FLAG.NON_EXACT_STRING);
      slot.flags.add(OBJ_FLAG.HAS_UNRESOLVED_VALUE);
    }
    merged.push(slot);
  }
  if (hasBenignOv) merged[BENIGN_ARR_OVERFLOW_SYM] = true;
  if (hasBenignCandOv) merged[BENIGN_CAND_OVERFLOW_SYM] = true;
  return merged;
}

function evalStaticArrayItemRecs(node, state, depth = 0) {
  return mergeArrayCandidatesToRecs(evalStaticArrayCandidates(node, state, depth), state);
}

function mergeArrayAtIndices(arr, idxs, out, state = null) {
  for (const idx of idxs) {
    const intIdx = toIntegerIndexOrNull(idx);
    if (intIdx === null) {
      markFoldOverflow(state);
      out.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
      continue;
    }
    const norm = intIdx < 0 ? arr.length + intIdx : intIdx;
    if (norm >= 0 && norm < arr.length) mergeRecInto(out, arr[norm], 0);
  }
}

function shouldMergeAtOverflow(parsedIdxs) {
  return (
    parsedIdxs.length === 0 ||
    parsedIdxs.some((raw) => {
      const i = toIntegerIndexOrNull(raw);
      return i === null || i < 0 || i >= MAX_ARR_ITEMS;
    })
  );
}

function mergeArraySelectSingle(arr, opts, out, state = null) {
  const { prop, idxs, parsedIdxs, arrOverflow, hasOverflow } = opts;
  if (prop === 'pop') {
    mergeRecInto(out, arr[arr.length - 1], 0);
    if (hasOverflow) mergeRecInto(out, arrOverflow, 0);
  } else if (prop === 'shift') {
    mergeRecInto(out, arr[0], 0);
  } else if (prop === 'at') {
    mergeArrayAtIndices(arr, idxs, out, state);
    if (hasOverflow && shouldMergeAtOverflow(parsedIdxs)) mergeRecInto(out, arrOverflow, 0);
  } else if (prop === 'find' || prop === 'findLast') {
    for (const item of arr) mergeRecInto(out, item, 0);
    if (hasOverflow) mergeRecInto(out, arrOverflow, 0);
  }
}

function evalArrayElementSelectRec(prop, baseArrays, argRecs, arrOverflow = null, state = null) {
  let indexOverflow = false;
  let parsedIdxs = [];
  if (prop === 'at' && argRecs.length > 0) {
    if (hasRecOverflowOrNonExactIndex(argRecs[0])) {
      markFoldOverflow(state);
      indexOverflow = true;
    }
    const rootState = getRootEvalState(state);
    const prevOv = Boolean(rootState && rootState.foldOverflow);
    if (rootState) rootState.foldOverflow = false;
    parsedIdxs = argRecs[0] ? recToCoercibleNumbers(argRecs[0], state) : [];
    const coercedOv = Boolean(rootState && rootState.foldOverflow);
    if (rootState) rootState.foldOverflow = prevOv || coercedOv;
    if (coercedOv) indexOverflow = true;
    if (parsedIdxs.length === 0) {
      markFoldOverflow(state);
      return makeOverflowRec();
    }
  }
  const out = createEmptyRec();
  if (indexOverflow) out.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
  const opts = {
    prop,
    idxs: parsedIdxs.length > 0 ? parsedIdxs : [0],
    parsedIdxs,
    arrOverflow,
    hasOverflow: Boolean(arrOverflow && !isRecEmpty(arrOverflow)),
  };
  for (const arr of baseArrays) {
    if (arr.length > 0) mergeArraySelectSingle(arr, opts, out, state);
  }
  return out;
}

function hasArrayCandidateOverflow(baseArrays, arrOverflow) {
  if (arrOverflow && !isRecEmpty(arrOverflow)) return true;
  for (const arr of baseArrays) {
    for (const item of arr) {
      if (item && hasRecOverflowOrUnresolved(item)) return true;
    }
  }
  return false;
}

function hasArrayCandidateFoldOverflow(baseArrays, arrOverflow) {
  if (arrOverflow && arrOverflow.flags.has(OBJ_FLAG.FOLD_OVERFLOW)) return true;
  for (const arr of baseArrays) {
    for (const item of arr) {
      if (item && item.flags.has(OBJ_FLAG.FOLD_OVERFLOW)) return true;
    }
  }
  return false;
}

function evalArrayProtoStringMethod(prop, baseArrays, argRecs, state = null, arrOverflow = null) {
  if (baseArrays.length === 0) return [];
  const out = [];
  if (prop === 'join' || prop === 'toString') {
    if (hasArrayCandidateOverflow(baseArrays, arrOverflow)) {
      if (prop === 'join' || hasArrayCandidateFoldOverflow(baseArrays, arrOverflow)) {
        markFoldOverflow(state);
      }
      return [];
    }
    if (prop === 'join' && argRecs.length > 0 && hasRecOverflowOrUnresolved(argRecs[0])) {
      markFoldOverflow(state);
      return [];
    }
    const seps = prop === 'join' && argRecs.length > 0 ? recToCoercibleStrings(argRecs[0]) : [','];
    if (prop === 'join' && argRecs.length > 0 && seps.length === 0) {
      markFoldOverflow(state);
      return [];
    }
    for (const arr of baseArrays) {
      out.push(...joinStaticPartCandidateLists(arr.map((it) => recToCoercibleStrings(it)), seps, state));
    }
    return dedupeStrings(out);
  }
  if (prop === 'at' || prop === 'pop' || prop === 'shift' || prop === 'find' || prop === 'findLast') {
    const selRec = evalArrayElementSelectRec(prop, baseArrays, argRecs, arrOverflow, state);
    if (selRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW)) markFoldOverflow(state);
    return recToCoercibleStrings(selRec);
  }
  return [];
}

const OBJ_OVERFLOW_KEY = Symbol('objOverflow');
const META_MAP_SYM = Symbol('metaMap');
const BENIGN_ARR_OVERFLOW_SYM = Symbol('benignArrOverflow');
const BENIGN_CAND_OVERFLOW_SYM = Symbol('benignCandOverflow');

function getOrCreateMetaMap(merged) {
  let m = merged[META_MAP_SYM];
  if (!m) {
    m = new Map();
    merged[META_MAP_SYM] = m;
  }
  return m;
}

function mergeIntoMetaMap(merged, key, valRec, ownerRec = null) {
  if (!merged || !valRec) return;
  mergeMetaPropMap(getOrCreateMetaMap(merged), key, valRec, ownerRec);
}

function mergeObjPropKeyPreserving(merged, key, valRec, ownerRec = null) {
  if (key === OBJ_OVERFLOW_KEY) {
    if (isRecEmpty(valRec)) return;
    if (!merged.has(OBJ_OVERFLOW_KEY)) {
      merged.set(OBJ_OVERFLOW_KEY, ownerRec ? cloneRec(valRec, 0, new Map([[ownerRec, ownerRec]])) : cloneRec(valRec, 0));
    } else {
      mergeRecInto(merged.get(OBJ_OVERFLOW_KEY), valRec, 0);
    }
    return;
  }
  if (!merged.has(key)) {
    if (merged.size < MAX_OBJ_KEYS || isSecurityRelevantObjKey(key)) {
      merged.set(key, ownerRec ? cloneRec(valRec, 0, new Map([[ownerRec, ownerRec]])) : cloneRec(valRec, 0));
    } else if (!isRecEmpty(valRec)) {
      mergeObjPropKeyPreserving(merged, OBJ_OVERFLOW_KEY, valRec, ownerRec);
    }
  } else {
    mergeRecInto(merged.get(key), valRec, 0);
  }
}

function applyKeysToObjPropMap(merged, keys, valRec) {
  if (keys.length === 0) {
    if (!isRecEmpty(valRec)) mergeObjPropKeyPreserving(merged, OBJ_OVERFLOW_KEY, valRec);
    return;
  }
  const inhRec = merged[META_MAP_SYM] ? merged[META_MAP_SYM].get(INTERNAL_SENTINEL_KEYS.PROTO_INHERITED_KEYS) : null;
  if (inhRec) {
    for (const k of keys) inhRec.constVals.delete(k);
  }
  if (keys.length > 1) {
    for (const k of keys) mergeObjPropKeyPreserving(merged, k, valRec);
    return;
  }
  for (const k of keys) {
    if (merged.has(k) || merged.size < MAX_OBJ_KEYS || isSecurityRelevantObjKey(k)) {
      merged.set(k, cloneRec(valRec, 0));
    } else if (!isRecEmpty(valRec)) {
      mergeObjPropKeyPreserving(merged, OBJ_OVERFLOW_KEY, valRec);
    }
  }
}

function collectObjectGetterOrSetter(p, keys, merged, state, depth, deferredGetters) {
  if (p.kind === 'set') {
    const setterRec = createEmptyRec();
    setterRec.fnNodes.push(p.value);
    for (const k of keys) mergeIntoMetaMap(merged, `${INTERNAL_SENTINEL_KEYS.SETTER_PREFIX}${k}`, setterRec);
    return true;
  }
  if (p.kind === 'get') {
    const getterRec = createEmptyRec();
    getterRec.fnNodes.push(p.value);
    for (const k of keys) mergeIntoMetaMap(merged, `${INTERNAL_SENTINEL_KEYS.GETTER_PREFIX}${k}`, getterRec);
    if (deferredGetters) {
      deferredGetters.push({ keys, fnNode: p.value });
      return true;
    }
    applyKeysToObjPropMap(merged, keys, evalUserFnCallReturnRec(p.value, [], state, depth + 1));
    return true;
  }
  return false;
}

function copyEnumerableIndexPropsFromRec(srcRec, copyPropFn, onOverflowFn) {
  let copied = false;
  if (srcRec.arrItems.length > 0) {
    const limit = Math.min(srcRec.arrItems.length, MAX_ARR_ITEMS);
    for (let j = 0; j < limit; j += 1) {
      if (srcRec.arrItems[j]) {
        copyPropFn(String(j), srcRec.arrItems[j]);
        copied = true;
      }
    }
    if (srcRec.arrItems.length > MAX_ARR_ITEMS || (srcRec.arrOverflow && !isRecEmpty(srcRec.arrOverflow))) {
      onOverflowFn();
      copied = true;
    }
  }
  if (srcRec.constVals.size > 0) {
    if (srcRec.constVals.size > 1) onOverflowFn();
    for (const s of srcRec.constVals) {
      const limit = Math.min(s.length, MAX_ARR_ITEMS);
      for (let j = 0; j < limit; j += 1) {
        copyPropFn(String(j), makeStringRec(s[j]));
        copied = true;
      }
      if (s.length > MAX_ARR_ITEMS) {
        onOverflowFn();
        copied = true;
      }
    }
  }
  return copied;
}

function collectSingleObjectExprProp(p, merged, state, depth, deferredGetters = null) {
  if (!p) return;
  if (p.type === 'SpreadElement') {
    const rootState = getRootEvalState(state);
    const prevOv = rootState ? rootState.foldOverflow : false;
    if (rootState) rootState.foldOverflow = false;
    const spreadMap = evalStaticObjPropMap(p.argument, state, depth + 1);
    const spreadOv = Boolean(rootState && rootState.foldOverflow);
    if (rootState) rootState.foldOverflow = prevOv || spreadOv;
    const argRec = extractAstRhsRec(p.argument, state, depth + 1);
    if (spreadMap) {
      for (const [sk, sv] of spreadMap.entries()) mergeObjPropKeyPreserving(merged, sk, sv);
      if (spreadMap[META_MAP_SYM]) {
        for (const [mk, mv] of spreadMap[META_MAP_SYM].entries()) mergeIntoMetaMap(merged, mk, mv);
      }
    }
    const copiedIndexProps = argRec
      ? copyEnumerableIndexPropsFromRec(
          argRec,
          (k, v) => mergeObjPropKeyPreserving(merged, k, v),
          () => {
            mergeObjPropKeyPreserving(merged, OBJ_OVERFLOW_KEY, makeOverflowRec());
            markFoldOverflow(state);
          }
        )
      : false;
    if (!spreadMap) {
      const isTrueOverflow = Boolean(
        spreadOv ||
          (argRec &&
            (argRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW) ||
              (argRec.objOverflow && argRec.objOverflow.flags.has(OBJ_FLAG.FOLD_OVERFLOW)) ||
              (argRec.arrOverflow && argRec.arrOverflow.flags.has(OBJ_FLAG.FOLD_OVERFLOW))))
      );
      if (isTrueOverflow) {
        mergeObjPropKeyPreserving(merged, OBJ_OVERFLOW_KEY, makeOverflowRec());
        markFoldOverflow(state);
      } else if (!copiedIndexProps) {
        mergeObjPropKeyPreserving(merged, OBJ_OVERFLOW_KEY, makeUnresolvedRec());
      }
    }
    return;
  }
  if (p.type !== 'Property') return;
  const symKeys = p.computed ? extractSymbolPropKeys(p.key, state) : [];
  const keys = extractPatternPropKeys(p, state);
  const strKeys = symKeys.length > 0 ? keys.filter((k) => !symKeys.includes(k)) : keys;
  if (p.value && AST_FUNCTION_TYPES.has(p.value.type) && collectObjectGetterOrSetter(p, keys, merged, state, depth, deferredGetters)) {
    return;
  }
  const rootState = getRootEvalState(state);
  const prevOv = rootState ? rootState.foldOverflow : false;
  if (rootState) rootState.foldOverflow = false;
  const valRec = extractAstRhsRec(p.value, state, depth + 1);
  const localOv = Boolean(rootState && rootState.foldOverflow);
  if (rootState) rootState.foldOverflow = prevOv || localOv;
  if (!p.computed && strKeys.includes('__proto__') && !(p.value && p.value.type === 'Identifier')) {
    if (valRec) {
      if (valRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW) || valRec.protoRefs.size > 0 || (valRec.objOverflow && !isRecEmpty(valRec.objOverflow))) {
        mergeObjPropKeyPreserving(merged, OBJ_OVERFLOW_KEY, makeOverflowRec());
      }
      if (valRec.metaProps && valRec.metaProps.size > 0) {
        for (const [mk, mv] of valRec.metaProps.entries()) mergeIntoMetaMap(merged, mk, mv);
      }
      if (valRec.objProps.size > 0) {
        const meta = getOrCreateMetaMap(merged);
        let inhRec = meta.get(INTERNAL_SENTINEL_KEYS.PROTO_INHERITED_KEYS);
        if (!inhRec) {
          inhRec = createEmptyRec();
          meta.set(INTERNAL_SENTINEL_KEYS.PROTO_INHERITED_KEYS, inhRec);
        }
        for (const [sk, sv] of valRec.objProps.entries()) {
          if (!merged.has(sk)) {
            mergeObjPropKeyPreserving(merged, sk, sv);
            inhRec.constVals.add(sk);
          }
        }
      }
    }
  }
  for (const sk of symKeys) mergeIntoMetaMap(merged, sk, valRec);
  if (strKeys.length > 0 || symKeys.length === 0) applyKeysToObjPropMap(merged, strKeys, valRec);
}

function applyDeferredObjectGetters(deferredGetters, merged, state, depth) {
  if (deferredGetters.length === 0) return;
  const thisObjRec = createEmptyRec();
  copyObjMapIntoRec(merged, thisObjRec);
  for (const entry of deferredGetters) {
    const getterVal = evalUserFnCallReturnRec(entry.fnNode, [], state, depth + 1, thisObjRec);
    applyKeysToObjPropMap(merged, entry.keys, getterVal);
  }
}

function evalObjectFromEntriesCall(entriesArgRec, merged, state = null) {
  if (!entriesArgRec) return false;
  let found = false;
  if (
    entriesArgRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW) ||
    entriesArgRec.flags.has(OBJ_FLAG.HAS_UNRESOLVED_VALUE) ||
    (entriesArgRec.arrOverflow && !isRecEmpty(entriesArgRec.arrOverflow))
  ) {
    mergeObjPropKeyPreserving(merged, OBJ_OVERFLOW_KEY, makeOverflowRec());
    markFoldOverflow(state);
    found = true;
  }
  if (entriesArgRec.flags.has(OBJ_FLAG.MAP_INSTANCE)) {
    if (mergeRecObjPropsIntoMap(entriesArgRec, merged, { skipSetters: true })) found = true;
    if (entriesArgRec.flags.has(OBJ_FLAG.HAS_DYNAMIC_KEY) || entriesArgRec.flags.has(OBJ_FLAG.MAP_ORDER_MUTATED)) {
      mergeObjPropKeyPreserving(merged, OBJ_OVERFLOW_KEY, makeOverflowRec());
      markFoldOverflow(state);
      found = true;
    }
    return found;
  }
  if (entriesArgRec.arrItems.length === 0) return found;
  for (const pairRec of entriesArgRec.arrItems) {
    if (!pairRec || pairRec.arrItems.length < 1) {
      const isEmptyLiteralTuple = Boolean(
        pairRec &&
          pairRec.flags.has(OBJ_FLAG.ARRAY_PROTO) &&
          pairRec.arrItems.length === 0 &&
          !pairRec.arrOverflow &&
          pairRec.objProps.size === 0 &&
          !pairRec.objOverflow &&
          pairRec.constVals.size === 0 &&
          pairRec.prefixVals.size === 0 &&
          pairRec.coercedVals.size === 0 &&
          pairRec.numVals.size === 0 &&
          !hasRecOverflowOrNonExactIndex(pairRec)
      );
      if (isEmptyLiteralTuple) {
        mergeObjPropKeyPreserving(merged, 'undefined', createEmptyRec());
        found = true;
        continue;
      }
      mergeObjPropKeyPreserving(merged, OBJ_OVERFLOW_KEY, makeOverflowRec());
      markFoldOverflow(state);
      found = true;
      continue;
    }
    const keyRec = pairRec.arrItems[0];
    const valRec = pairRec.arrItems[1] || createEmptyRec();
    const keys = recToCoercibleStrings(keyRec);
    if (keys.length === 0 || hasRecOverflowOrNonExactIndex(keyRec)) {
      mergeObjPropKeyPreserving(merged, OBJ_OVERFLOW_KEY, makeOverflowRec());
      markFoldOverflow(state);
      found = true;
      continue;
    }
    for (const k of keys) {
      mergeObjPropKeyPreserving(merged, k, valRec);
      found = true;
    }
  }
  return found;
}

function mergeRecObjPropsIntoMap(srcRec, merged, { skipSetters = false } = {}) {
  let found = false;
  for (const [k, v] of srcRec.objProps.entries()) {
    mergeObjPropKeyPreserving(merged, k, v);
    found = true;
  }
  if (srcRec.metaProps && srcRec.metaProps.size > 0) {
    for (const [mk, mv] of srcRec.metaProps.entries()) {
      if (skipSetters && typeof mk === 'string' && mk.startsWith(INTERNAL_SENTINEL_KEYS.SETTER_PREFIX)) continue;
      mergeIntoMetaMap(merged, mk, mv);
      found = true;
    }
  }
  if (srcRec.objOverflow && !isRecEmpty(srcRec.objOverflow)) {
    mergeObjPropKeyPreserving(merged, OBJ_OVERFLOW_KEY, srcRec.objOverflow);
    found = true;
  }
  return found;
}

function evalObjectMetaFromEntriesCall(callNode, safeArgs, merged, state, depth) {
  let found = false;
  for (const cc of expandAstCandidates(callNode.callee, 0, state)) {
    if (cc.type !== 'MemberExpression') continue;
    const props = extractMemberPropertyCandidates(cc, state);
    if (!props.includes('call') && !props.includes('apply')) continue;
    if (!resolveAstSpecialFnTags(cc.object, state, depth + 1).includes(SPECIAL_TAG.OBJECT_FROM_ENTRIES)) continue;
    const fwdRecs = props.includes('apply')
      ? evalStaticArrayItemRecs(safeArgs[1], state, depth + 1)
      : expandCallArgRecsBestEffort(safeArgs.slice(1), state, depth + 1);
    if (fwdRecs && evalObjectFromEntriesCall(fwdRecs[0], merged, state)) found = true;
    else if (!fwdRecs) {
      mergeObjPropKeyPreserving(merged, OBJ_OVERFLOW_KEY, makeOverflowRec());
      markFoldOverflow(state);
      found = true;
    }
  }
  return found;
}

function evalObjectFromEntriesCallee(tags, bcs, safeArgs, merged, state, depth) {
  let found = false;
  const argRecs = expandCallArgRecsBestEffort(safeArgs, state, depth + 1);
  if (tags.includes(SPECIAL_TAG.OBJECT_FROM_ENTRIES)) {
    if (argRecs[0] && evalObjectFromEntriesCall(argRecs[0], merged, state)) {
      found = true;
    } else if (
      safeArgs[0] &&
      (!argRecs[0] || isRecEmpty(argRecs[0])) &&
      !(safeArgs[0].type === 'ArrayExpression' && Array.isArray(safeArgs[0].elements) && safeArgs[0].elements.length === 0) &&
      !(safeArgs[0].type === 'Literal' && safeArgs[0].value === null) &&
      !(safeArgs[0].type === 'Identifier' && safeArgs[0].name === 'undefined')
    ) {
      mergeObjPropKeyPreserving(merged, OBJ_OVERFLOW_KEY, makeOverflowRec());
      markFoldOverflow(state);
      found = true;
    }
  }
  for (const bc of bcs) {
    if (bc.tag === SPECIAL_TAG.OBJECT_FROM_ENTRIES && evalObjectFromEntriesCall(bc.args[0] || argRecs[0] || null, merged, state)) {
      found = true;
    }
  }
  return found;
}

function evalObjectCreatePropMap(safeArgs, merged, state, depth) {
  if (safeArgs.length < 1) return false;
  const protoCands = expandAstCandidates(safeArgs[0], 0, state);
  const isLiveProtoRef = protoCands.length > 0 && protoCands.every((c) => c && c.type === 'Identifier');
  let found = false;
  if (!isLiveProtoRef) {
    const protoRec = extractAstRhsRec(safeArgs[0], state, depth + 1);
    if (protoRec && protoRec.objProps.size > 0) {
      const meta = getOrCreateMetaMap(merged);
      const inh = meta.get(INTERNAL_SENTINEL_KEYS.PROTO_INHERITED_KEYS) || createEmptyRec();
      for (const [k, v] of protoRec.objProps.entries()) {
        if (typeof k === 'string') {
          inh.constVals.add(k);
          merged.set(k, v);
          found = true;
        }
      }
      if (inh.constVals.size > 0) meta.set(INTERNAL_SENTINEL_KEYS.PROTO_INHERITED_KEYS, inh);
    }
    if (protoRec && protoRec.metaProps && protoRec.metaProps.size > 0) {
      for (const [mk, mv] of protoRec.metaProps.entries()) {
        mergeIntoMetaMap(merged, mk, mv);
        found = true;
      }
    }
  }
  if (!safeArgs[1]) return found;
  const descTarget = createEmptyRec();
  if (applyMultiDefinePropsToLeaf(descTarget, safeArgs[1], state) && mergeRecPropsIfPresent(descTarget, merged, state)) {
    found = true;
  }
  return found;
}

function evalGeneratorNextPropMap(callee, merged, state, depth) {
  if (!callee || callee.type !== 'MemberExpression') return false;
  if (!extractMemberPropertyCandidates(callee, state).includes('next')) return false;
  const genRec = extractAstRhsRec(callee.object, state, depth + 1);
  const yielded = getMetaProp(genRec, INTERNAL_SENTINEL_KEYS.YIELDED);
  if (!yielded) return false;
  mergeObjPropKeyPreserving(merged, 'value', yielded);
  return true;
}

function evalObjectAssignPropMap(safeArgs, merged, state, depth) {
  let found = false;
  const argRecs = expandCallArgRecsBestEffort(safeArgs, state, depth + 1);
  for (let i = 0; i < argRecs.length; i += 1) {
    const aRec = argRecs[i];
    if (!aRec) continue;
    if (mergeRecObjPropsIntoMap(aRec, merged, { skipSetters: i >= 1 })) found = true;
    if (
      i >= 1 &&
      copyEnumerableIndexPropsFromRec(
        aRec,
        (k, v) => mergeObjPropKeyPreserving(merged, k, v),
        () => {
          mergeObjPropKeyPreserving(merged, OBJ_OVERFLOW_KEY, makeOverflowRec());
          markFoldOverflow(state);
        }
      )
    ) {
      found = true;
    }
    if (i >= 1 && aRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW)) {
      mergeObjPropKeyPreserving(merged, OBJ_OVERFLOW_KEY, makeOverflowRec());
      markFoldOverflow(state);
      found = true;
    } else if (i >= 1 && (aRec.flags.has(OBJ_FLAG.HAS_UNRESOLVED_VALUE) || aRec.flags.has(OBJ_FLAG.HAS_DYNAMIC_KEY))) {
      mergeObjPropKeyPreserving(merged, OBJ_OVERFLOW_KEY, makeUnresolvedRec());
      found = true;
    } else if (
      i >= 1 &&
      isRecEmpty(aRec) &&
      safeArgs[i] &&
      !(safeArgs[i].type === 'Literal' && (safeArgs[i].value === null || typeof safeArgs[i].value !== 'object')) &&
      !(safeArgs[i].type === 'ObjectExpression' && Array.isArray(safeArgs[i].properties) && safeArgs[i].properties.length === 0) &&
      !(safeArgs[i].type === 'ArrayExpression' && Array.isArray(safeArgs[i].elements) && safeArgs[i].elements.length === 0)
    ) {
      if (!(safeArgs[i].type === 'Identifier' && safeArgs[i].name === 'undefined')) {
        mergeObjPropKeyPreserving(merged, OBJ_OVERFLOW_KEY, makeUnresolvedRec());
        found = true;
      }
    }
  }
  return found;
}

function evalObjectCallPropMap(callNode, merged, state, depth) {
  const safeArgs = Array.isArray(callNode.arguments) ? callNode.arguments : [];
  const tags = resolveAstSpecialFnTags(callNode.callee, state, depth + 1);
  const bcs = resolveAstBoundCalls(callNode.callee, state, depth + 1);
  const hasTag = (t) => tags.includes(t) || bcs.some((bc) => bc.tag === t);
  let found = hasTag(SPECIAL_TAG.OBJECT_FROM_ENTRIES) && evalObjectFromEntriesCallee(tags, bcs, safeArgs, merged, state, depth);
  if (hasTag(SPECIAL_TAG.OBJECT_ASSIGN) && evalObjectAssignPropMap(safeArgs, merged, state, depth)) found = true;
  if (hasTag(SPECIAL_TAG.OBJECT_CREATE) && evalObjectCreatePropMap(safeArgs, merged, state, depth)) found = true;
  if (hasTag(SPECIAL_TAG.OBJECT_SET_PROTO) && safeArgs.length >= 1) {
    if (evalObjectAssignPropMap(safeArgs.slice(0, 1), merged, state, depth)) found = true;
    if (safeArgs[1]) {
      const protoRec = extractAstRhsRec(safeArgs[1], state, depth + 1);
      if (protoRec && protoRec.objProps.size > 0) {
        const meta = getOrCreateMetaMap(merged);
        const inh = meta.get(INTERNAL_SENTINEL_KEYS.PROTO_INHERITED_KEYS) || createEmptyRec();
        for (const [k, v] of protoRec.objProps.entries()) {
          if (typeof k === 'string' && !merged.has(k)) {
            inh.constVals.add(k);
            merged.set(k, v);
            found = true;
          }
        }
        if (inh.constVals.size > 0) meta.set(INTERNAL_SENTINEL_KEYS.PROTO_INHERITED_KEYS, inh);
      }
      if (protoRec && protoRec.metaProps && protoRec.metaProps.size > 0) {
        for (const [mk, mv] of protoRec.metaProps.entries()) {
          mergeIntoMetaMap(merged, mk, mv);
          found = true;
        }
      }
    }
  }
  if (hasTag(SPECIAL_TAG.JSON_PARSE) && mergeRecObjPropsIntoMap(evalJsonParseRec(expandCallArgRecsBestEffort(safeArgs, state, depth + 1), state), merged)) {
    found = true;
  }
  if (evalGeneratorNextPropMap(callNode.callee, merged, state, depth)) found = true;
  if (
    callNode.callee &&
    ((callNode.callee.type === 'Identifier' && callNode.callee.name === 'structuredClone') ||
      (callNode.callee.type === 'MemberExpression' && extractMemberPropertyCandidates(callNode.callee, state).includes('structuredClone'))) &&
    safeArgs[0]
  ) {
    if (mergeRecObjPropsIntoMap(extractAstRhsRec(safeArgs[0], state, depth + 1), merged)) found = true;
  }
  const userRet = evalUserCallCombinedRec(callNode.callee, safeArgs, state, depth, callNode);
  if (mergeRecObjPropsIntoMap(userRet, merged)) found = true;
  if (!found && depth < 18 && !hasTag(SPECIAL_TAG.OBJECT_CREATE)) {
    const callRec = createEmptyRec();
    populateCallResultRec(callRec, callNode, state, depth + 1);
    if (mergeRecPropsIfPresent(callRec, merged, state)) found = true;
  }
  return evalObjectMetaFromEntriesCall(callNode, safeArgs, merged, state, depth) || found;
}

function mergeProtoRefsIntoMap(rec, merged, state, seen) {
  if (!rec || !state || rec.protoRefs.size === 0) return false;
  let found = false;
  for (const protoName of rec.protoRefs) {
    const pRec = getBindingRec(state, protoName);
    if (pRec && !seen.has(pRec) && mergeRecPropsIfPresent(pRec, merged, state, seen)) found = true;
  }
  return found;
}

function mergeRecPropsIfPresent(rec, merged, state = null, seen = null) {
  if (!rec) return false;
  const visited = seen || new Set();
  if (visited.has(rec)) return false;
  visited.add(rec);
  if (rec.flags.has(OBJ_FLAG.FOLD_OVERFLOW)) {
    merged.set(OBJ_OVERFLOW_KEY, makeOverflowRec());
    return true;
  }
  let found = Boolean((rec.objProps.size > 0 || !isRecEmpty(rec.objOverflow)) && mergeRecObjPropsIntoMap(rec, merged));
  if (mergeProtoRefsIntoMap(rec, merged, state, visited)) found = true;
  return found;
}

function collectObjPropMapCandidate(c, merged, state, depth) {
  if (c.type === 'ObjectExpression' && Array.isArray(c.properties)) {
    const objMap = new Map();
    const deferredGetters = [];
    for (const p of c.properties) collectSingleObjectExprProp(p, objMap, state, depth, deferredGetters);
    applyDeferredObjectGetters(deferredGetters, objMap, state, depth);
    for (const [k, v] of objMap.entries()) mergeObjPropKeyPreserving(merged, k, v);
    if (objMap[META_MAP_SYM]) {
      for (const [mk, mv] of objMap[META_MAP_SYM].entries()) mergeIntoMetaMap(merged, mk, mv);
    }
    return true;
  }
  if (c.type === 'Identifier') return mergeRecPropsIfPresent(resolveDeferredRec(getBindingRec(state, c.name), state), merged, state);
  if (c.type === 'MemberExpression') return mergeRecPropsIfPresent(evalMemberAccessRec(c, state, depth + 1), merged, state);
  if (c.type === 'NewExpression') {
    const newRec = createEmptyRec();
    populateNewMapOrTypedArrayRec(newRec, c, state, depth + 1);
    return mergeRecPropsIfPresent(newRec, merged, state);
  }
  if (c.type === 'ClassExpression') return mergeRecPropsIfPresent(evalClassStaticRec(c, state, depth + 1), merged, state);
  return c.type === 'CallExpression' && evalObjectCallPropMap(c, merged, state, depth);
}

function clonePropMap(m) {
  if (!m) return null;
  const out = new Map();
  for (const [k, v] of m.entries()) out.set(k, cloneRec(v, 0));
  if (m[META_MAP_SYM]) {
    const metaOut = new Map();
    for (const [mk, mv] of m[META_MAP_SYM].entries()) metaOut.set(mk, cloneRec(mv, 0));
    out[META_MAP_SYM] = metaOut;
  }
  return out;
}

function evalStaticObjPropMap(node, state, depth = 0) {
  if (!node || typeof node !== 'object') return null;
  if (depth > 24) {
    markFoldOverflow(state);
    return null;
  }
  return runWithTransientMemoSlot(MEMO_SLOT.OBJ_MAP, node, state, 6, depth, clonePropMap, () => {
    const merged = new Map();
    let foundAny = false;
    const rootState = getRootEvalState(state);
    const prevOv = Boolean(rootState && rootState.foldOverflow);
    if (rootState) rootState.foldOverflow = false;
    const cands = expandAstCandidates(node, 0, state);
    const candOverflow = Boolean(rootState && rootState.foldOverflow);
    if (rootState) rootState.foldOverflow = prevOv || candOverflow;
    for (const c of cands) {
      if (collectObjPropMapCandidate(c, merged, state, depth)) foundAny = true;
    }
    if (candOverflow) {
      mergeObjPropKeyPreserving(merged, OBJ_OVERFLOW_KEY, makeOverflowRec());
      foundAny = true;
    }
    return foundAny ? merged : null;
  });
}

function collectNumericIndexCandidates(propNode, state, depth) {
  const nonExactRef = { hit: false };
  const nums = evalStaticNumberCandidates(propNode, state, depth + 1, false, nonExactRef);
  if (nonExactRef.hit && nums.length > 0 && !collectObjectFlags(propNode, state, depth + 1).has(OBJ_FLAG.LOOP_COUNTER)) {
    markFoldOverflow(state);
  }
  for (const s of evalStaticStringCandidates(propNode, state, depth + 1)) {
    if (/^\d+$/.test(s)) nums.push(Number.parseInt(s, 10));
  }
  return dedupeNumbers(nums, MAX_CONST_CANDIDATES);
}

function collectArrayExprOverflowRec(elements, state, depth) {
  const ov = createEmptyRec();
  for (let i = MAX_ARR_ITEMS; i < elements.length; i += 1) {
    if (elements[i]) mergeRecInto(ov, extractAstRhsRec(elements[i], state, depth + 1), 0);
  }
  return isRecEmpty(ov) ? null : ov;
}

function collectObjectValuesOverflowRec(c, state, depth) {
  if (!Array.isArray(c.arguments) || !c.arguments[0]) return null;
  if (!resolveAstSpecialFnTags(c.callee, state, depth + 1).includes(SPECIAL_TAG.OBJECT_VALUES)) return null;
  const objMap = evalStaticObjPropMap(c.arguments[0], state, depth + 1);
  const ov = objMap ? objMap.get(OBJ_OVERFLOW_KEY) : null;
  return ov && !isRecEmpty(ov) ? ov : null;
}

function collectSingleArrOverflowCand(c, state, depth, skipNode = null) {
  if (depth > 20) return makeOverflowRec();
  if (c === skipNode && c.type === 'CallExpression') return null;
  if (c.type === 'Identifier') {
    const r = getBindingRec(state, c.name);
    if (!r) return null;
    if (r.arrOverflow && !isRecEmpty(r.arrOverflow)) return r.arrOverflow;
    return r.flags.has(OBJ_FLAG.FOLD_OVERFLOW) ? makeOverflowRec() : null;
  }
  if (c.type === 'MemberExpression') {
    const sub = evalMemberAccessRec(c, state, depth + 1);
    if (!sub) return null;
    if (sub.arrOverflow && !isRecEmpty(sub.arrOverflow)) return sub.arrOverflow;
    return sub.flags.has(OBJ_FLAG.FOLD_OVERFLOW) ? makeOverflowRec() : null;
  }
  if (c.type === 'ArrayExpression' && Array.isArray(c.elements) && c.elements.length > MAX_ARR_ITEMS) {
    return collectArrayExprOverflowRec(c.elements, state, depth);
  }
  if (c.type === 'CallExpression') {
    const ov = collectObjectValuesOverflowRec(c, state, depth);
    if (ov) return ov;
    if (state) {
      const active = state._arrOvActive || (state._arrOvActive = new WeakSet());
      if (active.has(c)) return null;
      active.add(c);
      try {
        const callRec = extractAstRhsRec(c, state, depth + 1);
        if (callRec) {
          if (callRec.arrOverflow && !isRecEmpty(callRec.arrOverflow)) return callRec.arrOverflow;
          if (callRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW)) return makeOverflowRec();
        }
      } finally {
        active.delete(c);
      }
      return null;
    }
    const callRec = extractAstRhsRec(c, state, depth + 1);
    if (callRec) {
      if (callRec.arrOverflow && !isRecEmpty(callRec.arrOverflow)) return callRec.arrOverflow;
      if (callRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW)) return makeOverflowRec();
    }
    return null;
  }
  return null;
}

function collectArrOverflowRec(obj, state, depth, skipNode = null) {
  for (const c of expandAstCandidates(obj, 0, state)) {
    const ov = collectSingleArrOverflowCand(c, state, depth, skipNode);
    if (ov) return ov;
  }
  return null;
}

function mergeArrayIdxsIntoRec(arr, validIdxs, out) {
  for (const idx of validIdxs) if (idx < arr.length) mergeRecInto(out, arr[idx], 0);
}

function mergeStringIdxsIntoRec(str, validIdxs, out) {
  for (const idx of validIdxs) if (idx < str.length) out.constVals.add(str[idx]);
}

function mergeComputedIndexIntoRec(obj, idxs, state, depth, out) {
  const validIdxs = idxs.filter((idx) => Number.isInteger(idx) && idx >= 0);
  const arrCands = evalStaticArrayCandidates(obj, state, depth + 1);
  for (const arr of arrCands) mergeArrayIdxsIntoRec(arr, validIdxs, out);
  if (validIdxs.some((idx) => idx >= MAX_ARR_ITEMS)) {
    const ov = collectArrOverflowRec(obj, state, depth);
    if (ov) mergeRecInto(out, ov, 0);
  }
  if (arrCands.length === 0 && !out.flags.has(OBJ_FLAG.FOLD_OVERFLOW)) {
    for (const str of evalStaticStringCandidates(obj, state, depth + 1)) mergeStringIdxsIntoRec(str, validIdxs, out);
  }
}

function attachParentFoldOverflow(rec, state) {
  const merged = cloneRec(rec, 0);
  merged.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
  markFoldOverflow(state);
  return merged;
}

function lookupDynamicProxyTrapFromHandlerRef(parentRec, key, state, visited) {
  if (!state || !parentRec.metaProps) return null;
  const trapProp =
    key === INTERNAL_SENTINEL_KEYS.PROXY_SET_TRAP
      ? 'set'
      : key === INTERNAL_SENTINEL_KEYS.PROXY_DEFINE_PROP_TRAP
        ? 'defineProperty'
        : key === INTERNAL_SENTINEL_KEYS.PROXY_GET_TRAP
          ? 'get'
          : key === INTERNAL_SENTINEL_KEYS.PROXY_SET_PROTO_TRAP
            ? 'setPrototypeOf'
            : null;
  if (!trapProp) return null;
  for (const pk of parentRec.metaProps.keys()) {
    if (typeof pk !== 'string' || !pk.startsWith(INTERNAL_SENTINEL_KEYS.PROXY_HANDLER_REF)) continue;
    const hRef = pk.slice(INTERNAL_SENTINEL_KEYS.PROXY_HANDLER_REF.length);
    const candidates = [];
    const nulIdx = hRef.indexOf('\0');
    if (nulIdx !== -1) {
      const modKey = hRef.slice(0, nulIdx);
      const varName = hRef.slice(nulIdx + 1);
      const root = getRootEvalState(state);
      const bCtx = root && root.bundleCtx ? root.bundleCtx : null;
      const modScope = bCtx && bCtx.moduleProgramScopes ? bCtx.moduleProgramScopes.get(modKey) : null;
      const scopeRec = modScope && modScope.bindings ? modScope.bindings.get(varName) || null : null;
      if (scopeRec) candidates.push(scopeRec);
      const modExp = bCtx && bCtx.moduleExportRecs ? bCtx.moduleExportRecs.get(modKey) : null;
      if (modExp && modExp.objProps) {
        const expRec = modExp.objProps.get(varName);
        if (expRec) candidates.push(expRec);
      }
      if (scopeRec && scopeRec.exportOriginPaths && bCtx && bCtx.moduleExportRecs) {
        for (const orig of scopeRec.exportOriginPaths) {
          const parts = orig.split('\0');
          const om = bCtx.moduleExportRecs.get(parts[0]);
          if (om && parts[1] && om.objProps.has(parts[1])) candidates.push(om.objProps.get(parts[1]));
        }
      }
    } else {
      const localRec = getBindingRec(state, hRef);
      if (localRec) candidates.push(localRec);
    }
    for (const hRec of candidates) {
      if (!hRec || visited.has(hRec)) continue;
      const trap = lookupDirectObjProp(hRec, trapProp, state, visited);
      if (hasProxyHandlerOverflow(hRec, state)) {
        const ov = makeOverflowRec();
        ov.flags.add(OBJ_FLAG.CALLABLE_OVERFLOW);
        if (trap && !isRecEmpty(trap)) mergeRecInto(ov, trap, 0);
        return ov;
      }
      if (trap && !isRecEmpty(trap)) return trap;
    }
  }
  return null;
}

function lookupMetaProp(parentRec, key, state = null, seen = null) {
  if (!parentRec) return null;
  const visited = seen || new Set();
  if (visited.has(parentRec)) return null;
  visited.add(parentRec);
  const dynamicTrap = lookupDynamicProxyTrapFromHandlerRef(parentRec, key, state, visited);
  const hasParentFoldOv = parentRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW);
  if (parentRec.metaProps && parentRec.metaProps.has(key)) {
    const direct = parentRec.metaProps.get(key);
    const hasParentCallableOv = parentRec.flags.has(OBJ_FLAG.CALLABLE_OVERFLOW);
    if (!hasParentCallableOv && !hasParentFoldOv && !dynamicTrap) return direct;
    const merged = cloneRec(direct, 0);
    if (dynamicTrap) mergeRecInto(merged, dynamicTrap, 0);
    if (hasParentFoldOv) {
      merged.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
      markFoldOverflow(state);
    }
    if (hasParentCallableOv) {
      merged.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
      merged.flags.add(OBJ_FLAG.CALLABLE_OVERFLOW);
    }
    return merged;
  }
  if (dynamicTrap) return dynamicTrap;
  if (state && parentRec.protoRefs.size > 0) {
    for (const protoName of parentRec.protoRefs) {
      const hit = lookupMetaProp(getBindingRec(state, protoName), key, state, visited);
      if (hit) {
        const hasParentCallableOv = parentRec.flags.has(OBJ_FLAG.CALLABLE_OVERFLOW);
        if (!hasParentFoldOv && !hasParentCallableOv) return hit;
        const merged = cloneRec(hit, 0);
        if (hasParentFoldOv) {
          merged.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
          markFoldOverflow(state);
        }
        if (hasParentCallableOv) {
          merged.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
          merged.flags.add(OBJ_FLAG.CALLABLE_OVERFLOW);
        }
        return merged;
      }
    }
  }
  return null;
}

function lookupDirectObjProp(parentRec, key, state = null, seen = null) {
  if (!parentRec) return null;
  if (isInternalMetaKey(key)) return lookupMetaProp(parentRec, key, state, seen);
  const visited = seen || new Set();
  if (visited.has(parentRec)) return null;
  visited.add(parentRec);
  const dynamicTrap = lookupDynamicProxyTrapFromHandlerRef(parentRec, key, state, visited);
  const hasParentFoldOv = parentRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW);
  if (parentRec.objProps.has(key)) {
    const direct = parentRec.objProps.get(key);
    const hasParentCallableOv = parentRec.flags.has(OBJ_FLAG.CALLABLE_OVERFLOW);
    const hasParentObjOv = Boolean(parentRec.objOverflow && !isRecEmpty(parentRec.objOverflow));
    if (!hasParentObjOv && !hasParentCallableOv && !hasParentFoldOv && !dynamicTrap) return direct;
    const merged = cloneRec(direct, 0);
    if (dynamicTrap) mergeRecInto(merged, dynamicTrap, 0);
    if (hasParentObjOv) mergeRecInto(merged, parentRec.objOverflow, 0);
    if (hasParentFoldOv) {
      merged.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
      markFoldOverflow(state);
    }
    if (hasParentCallableOv) {
      merged.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
      merged.flags.add(OBJ_FLAG.CALLABLE_OVERFLOW);
    }
    return merged;
  }
  if (dynamicTrap) return dynamicTrap;
  if (state && parentRec.protoRefs.size > 0) {
    for (const protoName of parentRec.protoRefs) {
      const hit = lookupDirectObjProp(getBindingRec(state, protoName), key, state, visited);
      if (hit) {
        const hasParentObjOv = Boolean(parentRec.objOverflow && !isRecEmpty(parentRec.objOverflow));
        const hasParentCallableOv = parentRec.flags.has(OBJ_FLAG.CALLABLE_OVERFLOW);
        if (!hasParentObjOv && !hasParentFoldOv && !hasParentCallableOv) return hit;
        const merged = cloneRec(hit, 0);
        if (hasParentObjOv) mergeRecInto(merged, parentRec.objOverflow, 0);
        if (hasParentFoldOv) {
          merged.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
          markFoldOverflow(state);
        }
        if (hasParentCallableOv) {
          merged.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
          merged.flags.add(OBJ_FLAG.CALLABLE_OVERFLOW);
        }
        return merged;
      }
    }
  }
  if (
    key === INTERNAL_SENTINEL_KEYS.PROXY_GET_TRAP ||
    key === INTERNAL_SENTINEL_KEYS.PROXY_SET_TRAP ||
    key === INTERNAL_SENTINEL_KEYS.PROXY_DEFINE_PROP_TRAP
  ) {
    return null;
  }
  if (parentRec.objOverflow) {
    const ov = hasParentFoldOv ? attachParentFoldOverflow(parentRec.objOverflow, state) : parentRec.objOverflow;
    if (parentRec.flags.has(OBJ_FLAG.CALLABLE_OVERFLOW)) {
      const copy = cloneRec(ov, 0);
      copy.flags.add(OBJ_FLAG.CALLABLE_OVERFLOW);
      return copy;
    }
    return ov;
  }
  if (hasParentFoldOv) {
    markFoldOverflow(state);
    const ov = makeOverflowRec();
    if (parentRec.flags.has(OBJ_FLAG.CALLABLE_OVERFLOW)) ov.flags.add(OBJ_FLAG.CALLABLE_OVERFLOW);
    return ov;
  }
  return null;
}

function propagateExportOriginPath(parentRec, childRec, segOrIdx) {
  if (!parentRec || !parentRec.exportOriginPaths || parentRec.exportOriginPaths.size === 0) {
    return childRec;
  }
  const out = childRec ? cloneRec(childRec, 0) : createEmptyRec();
  for (const originPath of parentRec.exportOriginPaths) {
    const segCount = originPath.split('\0').length;
    if (segOrIdx === null || segOrIdx === undefined || segCount >= MAX_REC_STRUCT_DEPTH) {
      const modKey = originPath.split('\0')[0];
      if (out.exportOriginPaths.size < MAX_EXPORT_ORIGIN_PATHS) {
        out.exportOriginPaths.add(modKey);
      } else if (!out.exportOriginPaths.has(modKey)) {
        out.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
      }
      out.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
      continue;
    }
    const nextPath = `${originPath}\0${String(segOrIdx)}`;
    if (out.exportOriginPaths.size < MAX_EXPORT_ORIGIN_PATHS) {
      out.exportOriginPaths.add(nextPath);
    } else if (!out.exportOriginPaths.has(nextPath)) {
      out.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
    }
  }
  return out;
}

function evalDirectNonComputedMember(memberNode, state) {
  if (memberNode.computed || !memberNode.property) return undefined;
  const obj = memberNode.object;
  const prop = memberNode.property;
  if ((obj.type === 'ThisExpression' || obj.type === 'Super') && (prop.type === 'Identifier' || prop.type === 'PrivateIdentifier')) {
    const key = prop.type === 'PrivateIdentifier' ? `#${prop.name}` : prop.name;
    const base = state && state.thisRec ? state.thisRec : null;
    const hit = lookupDirectObjProp(base, key, state);
    return base && base.exportOriginPaths.size > 0 ? propagateExportOriginPath(base, hit, key) : hit;
  }
  if (obj.type === 'Identifier' && prop.type === 'Identifier') {
    const base = resolveDeferredRec(getBindingRec(state, obj.name), state);
    const hit = lookupDirectObjProp(base, prop.name, state);
    return base && base.exportOriginPaths.size > 0 ? propagateExportOriginPath(base, hit, prop.name) : hit;
  }
  return undefined;
}

function mergeParentObjPropsIntoRec(memberNode, parentObj, state, out, depth = 0) {
  const ov = parentObj.get(OBJ_OVERFLOW_KEY) || null;
  if (memberNode.computed && collectObjectFlags(memberNode.property, state, depth + 1).has(OBJ_FLAG.FOLD_OVERFLOW)) {
    out.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
    markFoldOverflow(state);
  }
  for (const prop of extractMemberPropertyCandidates(memberNode, state)) {
    const sub = parentObj.get(prop);
    if (sub) mergeRecInto(out, sub, 0);
    if (ov) mergeRecInto(out, ov, 0);
  }
}

function mergeAllArrayItemsIntoRec(objNode, state, depth, out) {
  const arrays = evalStaticArrayCandidates(objNode, state, depth + 1);
  for (const arr of arrays) {
    for (const item of arr) mergeRecInto(out, item, 0);
  }
  const ov = collectArrOverflowRec(objNode, state, depth + 1);
  if (ov && !isRecEmpty(ov)) mergeRecInto(out, ov, 0);
}

function resolveMemberBaseRecForOrigin(objNode, state, depth) {
  if (!objNode || !state) return null;
  if (objNode.type === 'Identifier') return resolveDeferredRec(getBindingRec(state, objNode.name), state) || null;
  if (objNode.type === 'ThisExpression') return state.thisRec || null;
  if (objNode.type === 'MemberExpression') return evalMemberAccessRec(objNode, state, depth + 1);
  return extractAstRhsRec(objNode, state, depth + 1);
}

function hasUnresolvedNonPrimitiveKeyRec(r) {
  if (!r) return false;
  return Boolean(
    (r.objProps.size > 0 && r.coercedVals.size === 0) ||
      r.objOverflow ||
      r.arrOverflow ||
      (r.arrItems.length > 0 && r.coercedVals.size === 0) ||
      r.fnNodes.length > 0 ||
      r.classNodes.length > 0 ||
      r.boundFnNodes.length > 0 ||
      r.specialTags.size > 0 ||
      r.boundCalls.length > 0 ||
      r.protoRefs.size > 0
  );
}

function inspectComputedPropPrecision(propNode, state, depth) {
  if (!propNode || propNode.type === 'Literal') {
    const isNonStrNumLit = Boolean(
      propNode &&
        propNode.type === 'Literal' &&
        (typeof propNode.value === 'boolean' || propNode.value === null)
    );
    return { overflow: false, unresolved: isNonStrNumLit, loopCounter: false };
  }
  const propFlags = collectObjectFlags(propNode, state, depth + 1);
  const propRec = extractAstRhsRec(propNode, state, depth + 1);
  const overflow = Boolean(
    propFlags.has(OBJ_FLAG.FOLD_OVERFLOW) || (propRec && propRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW))
  );
  let hasUnresolvedBranch = false;
  for (const c of expandAstCandidates(propNode, 0, state)) {
    if (!c) {
      hasUnresolvedBranch = true;
      break;
    }
    if (c.type === 'Literal' || (c.type === 'Identifier' && c.name === 'undefined')) {
      if (c.type === 'Identifier' || typeof c.value === 'boolean' || c.value === null || typeof c.value === 'bigint') {
        hasUnresolvedBranch = true;
        break;
      }
      continue;
    }
    if (c.type === 'Identifier') {
      const bRec = getBindingRec(state, c.name);
      if (!bRec || isRecEmpty(bRec) || hasRecOverflowOrUnresolved(bRec) || hasUnresolvedNonPrimitiveKeyRec(bRec)) {
        hasUnresolvedBranch = true;
        break;
      }
    } else if (isPotentiallyDynamicUnknownExpr(c)) {
      const cRec = extractAstRhsRec(c, state, depth + 1);
      if (isRecEmpty(cRec) || hasRecOverflowOrUnresolved(cRec) || hasUnresolvedNonPrimitiveKeyRec(cRec)) {
        hasUnresolvedBranch = true;
        break;
      }
    }
  }
  const unresolved = Boolean(
    overflow ||
      propFlags.has(OBJ_FLAG.NON_EXACT_STRING) ||
      propFlags.has(OBJ_FLAG.HAS_UNRESOLVED_VALUE) ||
      propFlags.has(OBJ_FLAG.HAS_NON_STR_NUM_PRIMITIVE) ||
      hasRecOverflowOrNonExactIndex(propRec) ||
      hasUnresolvedNonPrimitiveKeyRec(propRec) ||
      hasUnresolvedBranch
  );
  return { overflow, unresolved, loopCounter: propFlags.has(OBJ_FLAG.LOOP_COUNTER) };
}

function evalMemberAccessRec(memberNode, state, depth = 0) {
  if (!memberNode || memberNode.type !== 'MemberExpression') return null;
  if (depth > 22) {
    markFoldOverflow(state);
    return makeOverflowRec();
  }
  return runWithTransientMemoSlot(MEMO_SLOT.MEMBER, memberNode, state, 20, depth, (r) => (r ? cloneRec(r, 0) : r), () => {
    const direct = evalDirectNonComputedMember(memberNode, state);
    if (direct !== undefined) {
      const resolved = direct ? resolveDeferredRec(direct, state) : direct;
      const baseDirectRec = resolveMemberBaseRecForOrigin(memberNode.object, state, depth);
      const directProxyGet = baseDirectRec ? lookupMetaProp(baseDirectRec, INTERNAL_SENTINEL_KEYS.PROXY_GET_TRAP, state) : null;
      if (directProxyGet) {
        const copy = resolved ? cloneRec(resolved, 0) : createEmptyRec();
        copy.flags.add(OBJ_FLAG.CALLABLE_OVERFLOW);
        copy.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
        markFoldOverflow(state);
        return copy;
      }
      return resolved;
    }
    const out = createEmptyRec();
    const baseRec = resolveMemberBaseRecForOrigin(memberNode.object, state, depth);
    const hasOrigin = Boolean(baseRec && baseRec.exportOriginPaths.size > 0);
    const propInfo = memberNode.computed
      ? inspectComputedPropPrecision(memberNode.property, state, depth)
      : { overflow: false, unresolved: false, loopCounter: false };
    if (propInfo.loopCounter || propInfo.unresolved) {
      mergeAllArrayItemsIntoRec(memberNode.object, state, depth, out);
    }
    const idxs = memberNode.computed ? collectNumericIndexCandidates(memberNode.property, state, depth) : [];
    if (idxs.length > 0) {
      mergeComputedIndexIntoRec(memberNode.object, idxs, state, depth, out);
      if (hasOrigin) {
        for (const idx of idxs) mergeRecInto(out, propagateExportOriginPath(baseRec, null, idx), 0);
      }
    }
    const propCands = extractMemberPropertyCandidates(memberNode, state);
    const hasNonNumericPropCand = propCands.some((p) => !/^\d+$/.test(p));
    if (isRecEmpty(out) || hasOrigin || hasNonNumericPropCand || propInfo.unresolved) {
      const parentObj =
        baseRec && (baseRec.objProps.size > 0 || baseRec.objOverflow || (baseRec.protoRefs && baseRec.protoRefs.size > 0))
          ? mergeRecPropsMapFromRec(baseRec, state)
          : evalStaticObjPropMap(memberNode.object, state, depth + 1);
      if (parentObj) {
        mergeParentObjPropsIntoRec(memberNode, parentObj, state, out, depth);
        if (propInfo.unresolved) {
          for (const v of parentObj.values()) mergeRecInto(out, v, 0);
        }
      }
      if (hasOrigin) {
        if (propCands.length === 0 && idxs.length === 0) {
          mergeRecInto(out, propagateExportOriginPath(baseRec, null, null), 0);
        } else {
          for (const p of propCands) mergeRecInto(out, propagateExportOriginPath(baseRec, null, p), 0);
        }
      }
    }
    const baseHasOverflow = Boolean(
      (baseRec && baseRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW)) ||
        collectObjectFlags(memberNode.object, state, depth + 1).has(OBJ_FLAG.FOLD_OVERFLOW)
    );
    const proxyGetTrap = baseRec ? lookupMetaProp(baseRec, INTERNAL_SENTINEL_KEYS.PROXY_GET_TRAP, state) : null;
    if (proxyGetTrap) {
      out.flags.add(OBJ_FLAG.CALLABLE_OVERFLOW);
      out.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
      markFoldOverflow(state);
      const proxyTargetRec = lookupMetaProp(baseRec, INTERNAL_SENTINEL_KEYS.PROXY_TARGET_REC, state) || baseRec;
      for (const fnNode of proxyGetTrap.fnNodes) {
        mergeRecInto(out, evalUserFnCallReturnRec(fnNode, [proxyTargetRec, createEmptyRec(), baseRec], state, depth + 1), 0);
      }
    }
    if ((!memberNode.computed && baseHasOverflow && !isRecEmpty(out)) || propInfo.overflow || (propInfo.unresolved && (baseHasOverflow || out.flags.has(OBJ_FLAG.FOLD_OVERFLOW)))) {
      out.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
      markFoldOverflow(state);
    } else if (propInfo.unresolved && !propInfo.loopCounter && !isRecEmpty(out)) {
      out.flags.add(OBJ_FLAG.NON_EXACT_STRING);
      out.flags.add(OBJ_FLAG.HAS_UNRESOLVED_VALUE);
    }
    const isExactSafeTupleSlot0Read = Boolean(
      memberNode.computed &&
        baseRec &&
        baseRec[SAFE_TUPLE_SLOT0_SYM] &&
        isCleanBenignTupleSlot0Item(baseRec) &&
        idxs.length === 1 &&
        idxs[0] === 0 &&
        !propInfo.unresolved &&
        !propInfo.overflow
    );
    if (
      memberNode.computed &&
      baseRec &&
      baseRec.flags.has(OBJ_FLAG.LOOP_PUSHED) &&
      !isRecEmpty(out) &&
      !isExactSafeTupleSlot0Read
    ) {
      out.flags.add(OBJ_FLAG.NON_EXACT_STRING);
      out.flags.add(OBJ_FLAG.LOOP_PUSHED);
    }
    if (
      memberNode.computed &&
      baseRec &&
      baseRec[SAFE_TUPLE_SLOT0_SYM] &&
      !propInfo.overflow &&
      baseRec.arrItems.length > 0 &&
      baseRec.arrItems.every(isCleanBenignTupleSlot0Item) &&
      (!baseRec.arrOverflow || isCleanBenignTupleSlot0Item(baseRec.arrOverflow)) &&
      out.arrItems.length >= 1 &&
      out.flags.has(OBJ_FLAG.ARRAY_PROTO)
    ) {
      out[SAFE_TUPLE_SLOT0_SYM] = true;
    }
    if (isRecEmpty(out)) return null;
    return resolveDeferredRec(out, state);
  });
}

function mergeRecPropsMapFromRec(rec, state = null, seen = null) {
  const m = new Map();
  if (state && rec.protoRefs && rec.protoRefs.size > 0) {
    const visited = seen || new Set([rec]);
    mergeProtoRefsIntoMap(rec, m, state, visited);
  }
  for (const [k, v] of rec.objProps.entries()) m.set(k, v);
  if (rec.objOverflow) mergeObjPropKeyPreserving(m, OBJ_OVERFLOW_KEY, rec.objOverflow);
  return m;
}

function readQuasiText(quasiElem, useRaw) {
  const qVal = quasiElem.value || {};
  return String((useRaw ? qVal.raw : qVal.cooked) || '');
}

function evalAstTemplateQuasis(quasi, state, depth, useRaw = false) {
  if (!quasi || !Array.isArray(quasi.quasis)) return [];
  const exprs = Array.isArray(quasi.expressions) ? quasi.expressions : [];
  if (exprs.length === 0 && quasi.quasis.length === 1) {
    const raw = readQuasiText(quasi.quasis[0], useRaw);
    if (raw.length > MAX_FOLD_STRING_LEN) {
      if (!isBenignLongLiteralString(raw)) markFoldOverflow(state);
      return [];
    }
    return [raw];
  }
  let acc = [''];
  for (let i = 0; i < quasi.quasis.length; i += 1) {
    acc = combineCandidateLists(acc, [readQuasiText(quasi.quasis[i], useRaw)], MAX_CONST_CANDIDATES, state);
    if (i >= exprs.length) continue;
    const parts = evalCoercibleStringCandidates(exprs[i], state, depth + 1, { includeNumbers: true });
    if (hasUnresolvedCoercedBranch(exprs[i], state, depth + 1)) markFoldOverflow(state);
    if (parts.length === 0) return acc.filter((s) => isDangerousUriString(s));
    acc = combineCandidateLists(acc, parts, MAX_CONST_CANDIDATES, state);
  }
  return acc;
}

function joinSingleSepCandidateList(partLists, sep, state, out) {
  let sepAcc = [''];
  for (let i = 0; i < partLists.length; i += 1) {
    if (i > 0) sepAcc = combineCandidateLists(sepAcc, [sep], MAX_CONST_CANDIDATES, state);
    if (!Array.isArray(partLists[i]) || partLists[i].length === 0) {
      out.push(...sepAcc.filter((s) => isDangerousUriString(s)));
      return;
    }
    sepAcc = combineCandidateLists(sepAcc, partLists[i], MAX_CONST_CANDIDATES, state);
  }
  out.push(...sepAcc);
}

function joinStaticPartCandidateLists(partLists, seps, state = null) {
  if (!Array.isArray(seps) || seps.length === 0) return [];
  const out = [];
  for (const sep of seps) joinSingleSepCandidateList(partLists, sep, state, out);
  return dedupeStrings(out, MAX_CONST_CANDIDATES, state);
}

const DECODER_TAG_HANDLERS = freezeNullProto({
  [SPECIAL_TAG.GLOBAL_ATOB]: (s) => decodeBase64Latin1(s),
  [SPECIAL_TAG.GLOBAL_DECODE_URI_COMPONENT]: (s) => safeDecodeUri(s, true),
  [SPECIAL_TAG.GLOBAL_DECODE_URI]: (s) => safeDecodeUri(s, false),
  [SPECIAL_TAG.GLOBAL_UNESCAPE]: (s) => decodeLegacyUnescape(s),
  [SPECIAL_TAG.GLOBAL_ENCODE_URI_COMPONENT]: (s) => safeEncodeUri(s, true),
  [SPECIAL_TAG.GLOBAL_ENCODE_URI]: (s) => safeEncodeUri(s, false),
  [SPECIAL_TAG.GLOBAL_ESCAPE]: (s) => encodeLegacyEscape(s),
});

function evalDecoderStringTag(tag, argRecs, state = null) {
  if (argRecs.length === 0) return [];
  if (hasRecOverflowOrNonExactIndex(argRecs[0])) markFoldOverflow(state);
  const decoder = Object.hasOwn(DECODER_TAG_HANDLERS, tag) ? DECODER_TAG_HANDLERS[tag] : null;
  if (!decoder) return [];
  const inputs = recToCoercibleStrings(argRecs[0], null, state);
  const decoded = [];
  for (let i = 0; i < inputs.length; i += 1) {
    const val = decoder(inputs[i]);
    if (val === null) {
      markFoldOverflow(state);
      continue;
    }
    decoded.push(val);
  }
  return dedupeStrings(decoded, MAX_CONST_CANDIDATES, state);
}

function evalReflectApplyStringCall(argRecs, depth, state = null) {
  if (argRecs.length < 3) return [];
  if (hasRecOverflowOrUnresolved(argRecs[0]) || hasRecOverflowOrUnresolved(argRecs[2])) {
    markFoldOverflow(state);
  }
  if (argRecs[2].arrOverflow && !isRecEmpty(argRecs[2].arrOverflow)) markFoldOverflow(state);
  const out = [];
  const fwdRecs = argRecs[2].arrItems;
  for (const innerTag of argRecs[0].specialTags) {
    out.push(...evalTaggedStringCall(innerTag, fwdRecs, argRecs[1], depth + 1, state));
  }
  for (const bc of argRecs[0].boundCalls) {
    out.push(...evalTaggedStringCall(bc.tag, bc.args.concat(fwdRecs), bc.thisArg || argRecs[1], depth + 1, state));
  }
  return dedupeStrings(out);
}

function getDeferredChannels(state) {
  const root = getRootEvalState(state);
  return root && root.deferredChannels ? root.deferredChannels : null;
}

function resolveDeferredRec(rec, state) {
  if (!rec || !state || rec.deferredIds.size === 0) return rec;
  const channels = getDeferredChannels(state);
  if (!channels || channels.size === 0) return rec;
  const out = cloneRec(rec, 0);
  for (const chId of rec.deferredIds) {
    const chRec = channels.get(chId);
    if (chRec) mergeRecInto(out, chRec, 0);
  }
  return out;
}

function capPrefixStrings(list) {
  const out = [];
  const seen = new Set();
  for (const raw of list) {
    if (typeof raw !== 'string' || !raw) continue;
    const clipped = raw.length > 64 ? raw.slice(0, 64) : raw;
    if (seen.has(clipped)) continue;
    seen.add(clipped);
    out.push(clipped);
    if (out.length >= MAX_CONST_CANDIDATES) break;
  }
  return out;
}

function concatPrefixMonoid(left, right, state = null) {
  const exact = combineCandidateLists(left.exact, right.exact, MAX_CONST_CANDIDATES, state);
  const prefixes = [];
  for (const lp of left.prefixes) prefixes.push(lp);
  for (const le of left.exact) {
    for (const rp of right.prefixes) prefixes.push(le + rp);
  }
  if (right.exact.length === 0 && right.prefixes.length === 0 && left.exact.length > 0) {
    for (const le of left.exact) prefixes.push(le);
  }
  return { exact, prefixes: capPrefixStrings(prefixes) };
}

function joinArrayRecsWithSepPrefix(arr, sep, state) {
  let acc = { exact: [''], prefixes: [] };
  for (let i = 0; i < arr.length; i += 1) {
    if (i > 0) acc = concatPrefixMonoid(acc, { exact: [sep], prefixes: [] }, state);
    const item = arr[i];
    const part = { exact: recToCoercibleStrings(item), prefixes: item ? Array.from(item.prefixVals) : [] };
    acc = concatPrefixMonoid(acc, part, state);
  }
  return acc;
}

function evalArrayJoinPrefixParts(callNode, state, depth) {
  const cc = callNode.callee;
  if (!cc || cc.type !== 'MemberExpression') return null;
  if (!extractMemberPropertyCandidates(cc, state).includes('join')) return null;
  const recvFlags = collectObjectFlags(cc.object, state, depth + 1);
  if (recvFlags.has(OBJ_FLAG.NON_EXACT_STRING) || recvFlags.has(OBJ_FLAG.FOLD_OVERFLOW)) {
    markFoldOverflow(state);
    return { exact: [], prefixes: [] };
  }
  const safeArgs = Array.isArray(callNode.arguments) ? callNode.arguments : [];
  if (safeArgs.length > 0 && hasRecOverflowOrUnresolved(extractAstRhsRec(safeArgs[0], state, depth + 1))) {
    markFoldOverflow(state);
    return { exact: [], prefixes: [] };
  }
  const seps = safeArgs.length > 0 ? evalCoercibleStringCandidates(safeArgs[0], state, depth + 1, { includeNumbers: true }) : [','];
  if (safeArgs.length > 0 && seps.length === 0) {
    markFoldOverflow(state);
    return { exact: [], prefixes: [] };
  }
  const baseArrays = evalStaticArrayCandidates(cc.object, state, depth + 1);
  if (baseArrays.length === 0) return null;
  const exactOut = [];
  const prefixOut = [];
  for (const arr of baseArrays) {
    for (const sep of seps) {
      const acc = joinArrayRecsWithSepPrefix(arr, sep, state);
      exactOut.push(...acc.exact);
      prefixOut.push(...acc.prefixes);
    }
  }
  return { exact: dedupeStrings(exactOut), prefixes: capPrefixStrings(prefixOut) };
}

function evalStrConcatPrefixParts(callNode, state, depth) {
  const cc = callNode.callee;
  if (!cc || cc.type !== 'MemberExpression') return null;
  if (!extractMemberPropertyCandidates(cc, state).includes('concat')) return null;
  const safeArgs = Array.isArray(callNode.arguments) ? callNode.arguments : [];
  let acc = evalStringPrefixParts(cc.object, state, depth + 1);
  if (acc.exact.length === 0 && acc.prefixes.length === 0) return null;
  for (const arg of safeArgs) {
    acc = concatPrefixMonoid(acc, evalStringPrefixParts(arg, state, depth + 1), state);
  }
  return acc;
}

function evalTemplatePrefixParts(tplNode, state, depth) {
  const quasis = Array.isArray(tplNode.quasis) ? tplNode.quasis : [];
  const exprs = Array.isArray(tplNode.expressions) ? tplNode.expressions : [];
  if (exprs.length === 0 && quasis.length === 1) {
    const raw = readQuasiText(quasis[0], false);
    if (raw.length > MAX_FOLD_STRING_LEN) {
      if (!isBenignLongLiteralString(raw)) markFoldOverflow(state);
      return { exact: [], prefixes: [] };
    }
    return { exact: [raw], prefixes: [] };
  }
  let acc = { exact: [''], prefixes: [] };
  for (let i = 0; i < quasis.length; i += 1) {
    acc = concatPrefixMonoid(acc, { exact: [readQuasiText(quasis[i], false)], prefixes: [] }, state);
    if (i < exprs.length) {
      acc = concatPrefixMonoid(acc, evalStringPrefixParts(exprs[i], state, depth + 1), state);
    }
  }
  return acc;
}

function evalLiteralPrefixParts(c) {
  if (typeof c.value === 'string' && c.value.length <= MAX_FOLD_STRING_LEN) return { exact: [c.value], prefixes: [] };
  if (typeof c.value === 'number' && Number.isFinite(c.value)) return { exact: [String(c.value)], prefixes: [] };
  if (typeof c.value === 'bigint') {
    const str = String(c.value);
    if (str.length <= MAX_FOLD_STRING_LEN) return { exact: [str], prefixes: [] };
  }
  return { exact: [], prefixes: [] };
}

function evalStrUnaryPrefixTransform(callNode, state, depth) {
  const cc = callNode.callee;
  if (!cc || cc.type !== 'MemberExpression') return null;
  const props = extractMemberPropertyCandidates(cc, state);
  const method = props.find((p) => p === 'trim' || p === 'trimStart' || p === 'trimLeft' || p === 'toLowerCase' || p === 'toUpperCase');
  if (!method) return null;
  const inner = evalStringPrefixParts(cc.object, state, depth + 1);
  if (inner.exact.length === 0 && inner.prefixes.length === 0) return null;
  const apply = (s) => applyStringZeroArgMethod(method, s) ?? s;
  return { exact: dedupeStrings(inner.exact.map(apply)), prefixes: capPrefixStrings(inner.prefixes.map(apply)) };
}

function evalStrProtoConcatMetaPrefix(callNode, state, depth) {
  const cc = callNode.callee;
  if (!cc || cc.type !== 'MemberExpression') return null;
  const props = extractMemberPropertyCandidates(cc, state);
  const isCall = props.includes('call');
  const isApply = props.includes('apply');
  if (!isCall && !isApply) return null;
  if (!resolveAstSpecialFnTags(cc.object, state, depth + 1).includes(`${TAG_PREFIX.STR_PROTO}concat`)) return null;
  const safeArgs = Array.isArray(callNode.arguments) ? callNode.arguments : [];
  if (safeArgs.length === 0) return null;
  let acc = evalStringPrefixParts(safeArgs[0], state, depth + 1);
  if (isCall) {
    for (let i = 1; i < safeArgs.length; i += 1) {
      acc = concatPrefixMonoid(acc, evalStringPrefixParts(safeArgs[i], state, depth + 1), state);
    }
    return acc;
  }
  const applied = safeArgs[1] ? evalStaticArrayItemRecs(safeArgs[1], state, depth + 1) : null;
  if (applied) {
    for (const item of applied) {
      acc = concatPrefixMonoid(acc, { exact: recToCoercibleStrings(item), prefixes: Array.from(item.prefixVals) }, state);
    }
  }
  return acc;
}

function evalCallPrefixParts(c, state, depth) {
  const joinRes = evalArrayJoinPrefixParts(c, state, depth);
  if (joinRes) return joinRes;
  const concatRes = evalStrConcatPrefixParts(c, state, depth);
  if (concatRes) return concatRes;
  const metaConcatRes = evalStrProtoConcatMetaPrefix(c, state, depth);
  if (metaConcatRes) return metaConcatRes;
  return evalStrUnaryPrefixTransform(c, state, depth);
}

function evalSinglePrefixCand(c, state, depth) {
  if (c.type === 'Literal') return evalLiteralPrefixParts(c);
  if (c.type === 'Identifier') {
    const rec = resolveDeferredRec(getBindingRec(state, c.name), state);
    return rec ? { exact: recToCoercibleStrings(rec), prefixes: Array.from(rec.prefixVals) } : { exact: [], prefixes: [] };
  }
  if (c.type === 'MemberExpression') {
    const sub = evalMemberAccessRec(c, state, depth + 1);
    if (sub) return { exact: recToCoercibleStrings(sub), prefixes: Array.from(sub.prefixVals) };
  }
  if (c.type === 'BinaryExpression' && c.operator === '+') {
    return concatPrefixMonoid(evalStringPrefixParts(c.left, state, depth + 1), evalStringPrefixParts(c.right, state, depth + 1), state);
  }
  if (c.type === 'TemplateLiteral') return evalTemplatePrefixParts(c, state, depth);
  if (c.type === 'CallExpression') {
    const callRes = evalCallPrefixParts(c, state, depth);
    if (callRes) return callRes;
  }
  if (c.type === 'NewExpression') {
    const newRec = extractAstRhsRec(c, state, depth + 1);
    return { exact: recToCoercibleStrings(newRec), prefixes: Array.from(newRec.prefixVals) };
  }
  return { exact: evalCoercibleStringCandidates(c, state, depth + 1, { includeNumbers: true }), prefixes: [] };
}

function evalStringPrefixParts(node, state, depth = 0) {
  if (!node || typeof node !== 'object') return { exact: [], prefixes: [] };
  if (depth > 24) {
    markFoldOverflow(state);
    return { exact: [], prefixes: [] };
  }
  const exact = [];
  const prefixes = [];
  for (const c of expandAstCandidates(node, 0, state)) {
    const res = evalSinglePrefixCand(c, state, depth);
    exact.push(...res.exact);
    prefixes.push(...res.prefixes);
  }
  return { exact: dedupeStrings(exact), prefixes: capPrefixStrings(prefixes) };
}

function evalMetaTaggedStringCall(op, argRecs, thisArgRec, depth, state = null) {
  if (!thisArgRec) return [];
  if (hasRecOverflowOrUnresolved(thisArgRec)) markFoldOverflow(state);
  const innerThis = argRecs[0] || null;
  let innerArgs = argRecs.slice(1);
  if (op === 'apply') {
    if (argRecs[1] && (hasRecOverflowOrUnresolved(argRecs[1]) || (argRecs[1].arrOverflow && !isRecEmpty(argRecs[1].arrOverflow)))) {
      markFoldOverflow(state);
    }
    innerArgs = argRecs[1] ? argRecs[1].arrItems : [];
  }
  const out = [];
  for (const t of thisArgRec.specialTags) out.push(...evalTaggedStringCall(t, innerArgs, innerThis, depth + 1, state));
  for (const bc of thisArgRec.boundCalls) {
    out.push(...evalTaggedStringCall(bc.tag, bc.args.concat(innerArgs), bc.thisArg || innerThis, depth + 1, state));
  }
  return dedupeStrings(out);
}

function evalArrProtoTaggedStringCall(methodName, thisArgRec, argRecs, state) {
  if (hasRecOverflowOrUnresolved(thisArgRec)) markFoldOverflow(state);
  const baseArrays = [];
  if (thisArgRec.arrItems.length > 0) baseArrays.push(thisArgRec.arrItems);
  for (const s of thisArgRec.constVals) {
    if (baseArrays.length >= MAX_ARR_CANDIDATES) {
      markFoldOverflow(state);
      break;
    }
    baseArrays.push(stringToArrayLikeItems(s, methodName, state));
  }
  return baseArrays.length > 0 ? evalArrayProtoStringMethod(methodName, baseArrays, argRecs, state, thisArgRec.arrOverflow) : [];
}

const DIRECT_STRING_TAG_HANDLERS = freezeNullProto({
  [SPECIAL_TAG.META_CALL]: (argRecs, thisArgRec, depth, state) => evalMetaTaggedStringCall('call', argRecs, thisArgRec, depth, state),
  [SPECIAL_TAG.META_APPLY]: (argRecs, thisArgRec, depth, state) => evalMetaTaggedStringCall('apply', argRecs, thisArgRec, depth, state),
  [SPECIAL_TAG.STRING_FROM_CHAR_CODE]: (argRecs, _thisArgRec, _depth, state) => foldCharCodesFromRecs(argRecs, true, state),
  [SPECIAL_TAG.STRING_FROM_CODE_POINT]: (argRecs, _thisArgRec, _depth, state) => foldCharCodesFromRecs(argRecs, false, state),
  [SPECIAL_TAG.STRING_RAW]: (argRecs, _thisArgRec, _depth, state) => foldStringRawCall(argRecs, state),
  [SPECIAL_TAG.JSON_PARSE]: (argRecs, _thisArgRec, _depth, state) => {
    const parsed = evalJsonParseRec(argRecs, state);
    if (parsed.flags.has(OBJ_FLAG.FOLD_OVERFLOW)) markFoldOverflow(state);
    return Array.from(parsed.constVals);
  },
  [SPECIAL_TAG.JSON_STRINGIFY]: (argRecs, _thisArgRec, _depth, state) => evalJsonStringifyStrings(argRecs, state),
  [SPECIAL_TAG.REFLECT_APPLY]: (argRecs, _thisArgRec, depth, state) => evalReflectApplyStringCall(argRecs, depth, state),
});

function evalTaggedStringCall(tag, argRecs, thisArgRec = null, depth = 0, state = null) {
  if (depth > 6) {
    markFoldOverflow(state);
    return [];
  }
  const direct = Object.hasOwn(DIRECT_STRING_TAG_HANDLERS, tag) ? DIRECT_STRING_TAG_HANDLERS[tag] : null;
  if (direct) return direct(argRecs, thisArgRec, depth, state);
  if (tag.startsWith(TAG_PREFIX.GLOBAL)) return evalDecoderStringTag(tag, argRecs, state);
  if (!thisArgRec) return [];
  if (tag.startsWith(TAG_PREFIX.STR_PROTO)) {
    if (hasRecOverflowOrUnresolved(thisArgRec)) markFoldOverflow(state);
    return evalStringPrototypeMethodFromRecs(tag.slice(9), recToCoercibleStrings(thisArgRec), argRecs, state);
  }
  if (tag.startsWith(TAG_PREFIX.ARR_PROTO)) {
    return evalArrProtoTaggedStringCall(tag.slice(9), thisArgRec, argRecs, state);
  }
  return [];
}

function evalMemberMetaStringCall(cc, props, safeArgs, state, depth, out) {
  if (!props.includes('call') && !props.includes('apply')) return;
  const thisArgRec = safeArgs[0] ? extractAstRhsRec(safeArgs[0], state, depth + 1) : null;
  const fwdRecs = props.includes('apply')
    ? evalStaticArrayItemRecs(safeArgs[1], state, depth + 1)
    : expandCallArgRecs(safeArgs.slice(1), state, depth + 1);
  if (!fwdRecs) return;
  for (const tag of resolveAstSpecialFnTags(cc.object, state, depth + 1)) {
    out.push(...evalTaggedStringCall(tag, fwdRecs, thisArgRec, 0, state));
  }
  for (const bc of resolveAstBoundCalls(cc.object, state, depth + 1)) {
    out.push(...evalTaggedStringCall(bc.tag, bc.args.concat(fwdRecs), bc.thisArg || thisArgRec, 0, state));
  }
}

function evalArrMemberStringCall(cc, props, safeArgs, state, depth, out) {
  const baseArrays = evalStaticArrayCandidates(cc.object, state, depth + 1);
  if (baseArrays.length === 0) return null;
  const arrOv = collectArrOverflowRec(cc.object, state, depth + 1);
  const recvFlags = collectObjectFlags(cc.object, state, depth + 1);
  const hasOverflow = Boolean(
    recvFlags.has(OBJ_FLAG.FOLD_OVERFLOW) || recvFlags.has(OBJ_FLAG.NON_EXACT_STRING) || hasArrayCandidateOverflow(baseArrays, arrOv)
  );
  if (props.includes('reduce')) {
    out.push(...recToCoercibleStrings(evalArrayReduceRec(baseArrays, safeArgs, state, depth + 1, { rightToLeft: false, hasOverflow })));
  }
  if (props.includes('reduceRight')) {
    out.push(...recToCoercibleStrings(evalArrayReduceRec(baseArrays, safeArgs, state, depth + 1, { rightToLeft: true, hasOverflow })));
  }
  const argRecs = expandCallArgRecsBestEffort(safeArgs, state, depth + 1);
  for (const prop of props) {
    if (prop !== 'reduce' && prop !== 'reduceRight') {
      const effectiveOv =
        prop === 'join' || prop === 'toString'
          ? hasOverflow
            ? makeOverflowRec()
            : arrOv
          : recvFlags.has(OBJ_FLAG.FOLD_OVERFLOW)
            ? arrOv && !isRecEmpty(arrOv)
              ? arrOv.flags.has(OBJ_FLAG.FOLD_OVERFLOW)
                ? arrOv
                : attachParentFoldOverflow(arrOv, state)
              : makeOverflowRec()
            : arrOv;
      out.push(...evalArrayProtoStringMethod(prop, baseArrays, argRecs, state, effectiveOv));
    }
  }
  return argRecs;
}

function evalMapGetStringCall(cc, safeArgs, argRecs, state, depth, out) {
  const recvRec = extractAstRhsRec(cc.object, state, depth + 1);
  if (!recvRec.flags.has(OBJ_FLAG.MAP_INSTANCE)) return argRecs;
  const resolved = argRecs || expandCallArgRecsBestEffort(safeArgs, state, depth + 1);
  if (!safeArgs[0]) return resolved;
  if (
    recvRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW) ||
    recvRec.flags.has(OBJ_FLAG.HAS_DYNAMIC_KEY) ||
    (recvRec.objOverflow && !isRecEmpty(recvRec.objOverflow))
  ) {
    markFoldOverflow(state);
  }
  if (resolved[0] && resolved[0].flags.has(OBJ_FLAG.FOLD_OVERFLOW)) markFoldOverflow(state);
  const keyUnresolved = Boolean(
    resolved[0] &&
      (resolved[0].flags.has(OBJ_FLAG.NON_EXACT_STRING) || resolved[0].flags.has(OBJ_FLAG.HAS_UNRESOLVED_VALUE))
  );
  const anyEntry = getMetaProp(recvRec, INTERNAL_SENTINEL_KEYS.WEAK_MAP_ANY);
  if (anyEntry) {
    out.push(...recToCoercibleStrings(anyEntry));
    if (anyEntry.flags.has(OBJ_FLAG.FOLD_OVERFLOW)) markFoldOverflow(state);
  }
  if (recvRec.objOverflow && !isRecEmpty(recvRec.objOverflow)) {
    out.push(...recToCoercibleStrings(recvRec.objOverflow));
  }
  if (keyUnresolved) {
    for (const entry of recvRec.objProps.values()) {
      out.push(...recToCoercibleStrings(entry));
      if (entry && entry.flags.has(OBJ_FLAG.FOLD_OVERFLOW)) markFoldOverflow(state);
    }
    return resolved;
  }
  for (const k of resolveMapKeyCandidates(safeArgs[0], state, depth)) {
    const entry = recvRec.objProps.get(k);
    if (entry) {
      out.push(...recToCoercibleStrings(entry));
      if (entry.flags.has(OBJ_FLAG.FOLD_OVERFLOW)) markFoldOverflow(state);
    }
  }
  return resolved;
}

function evalStrProtoMemberCall(cc, props, safeArgs, argRecs, state, depth, out) {
  const baseStrings = evalStaticStringCandidates(cc.object, state, depth + 1);
  if (baseStrings.length === 0) return argRecs;
  const resolved = argRecs || expandCallArgRecsBestEffort(safeArgs, state, depth + 1);
  for (const prop of props) out.push(...evalStringPrototypeMethodFromRecs(prop, baseStrings, resolved, state));
  return resolved;
}

function evalTextDecoderMemberCall(cc, safeArgs, argRecs, state, depth, out) {
  if (!collectObjectFlags(cc.object, state, depth + 1).has(OBJ_FLAG.TEXT_DECODER)) return;
  const resolved = argRecs || expandCallArgRecsBestEffort(safeArgs, state, depth + 1);
  if (!resolved[0]) return;
  const decoderRec = extractAstRhsRec(cc.object, state, depth + 1);
  out.push(...decodeTextDecoderBytes(resolved[0], decoderRec, state));
}

function collectBigIntCallCandidates(argNode, state, depth, out) {
  const argRec = extractAstRhsRec(argNode, state, depth + 1);
  if (
    argRec &&
    (hasRecOverflowOrUnresolved(argRec) ||
      recHasNonPrimitiveBranch(argRec) ||
      argRec.flags.has(OBJ_FLAG.HAS_NON_STR_NUM_PRIMITIVE))
  ) {
    markFoldOverflow(state);
  }
  for (const bi of evalStaticBigIntCandidates(argNode, state, depth + 1)) {
    out.push(bi);
  }
  for (const n of evalStaticNumberCandidates(argNode, state, depth + 1, false)) {
    if (Number.isInteger(n)) out.push(BigInt(n));
  }
  for (const s of evalStaticStringCandidates(argNode, state, depth + 1)) {
    let bi;
    try {
      bi = BigInt(s);
    } catch (err) {
      if (err instanceof SyntaxError || err instanceof RangeError) {
        markFoldOverflow(state);
        continue;
      }
      throw err;
    }
    out.push(bi);
  }
}

function evalBigIntBinaryOp(op, a, b, state) {
  if (op === '+') return a + b;
  if (op === '-') return a - b;
  if (op === '*') return a * b;
  if (op === '/') return b === 0n ? null : a / b;
  if (op === '%') return b === 0n ? null : a % b;
  if (op === '**') {
    if (b < 0n || b > 1000n) {
      markFoldOverflow(state);
      return null;
    }
    if (b > 1n && a !== 0n && a !== 1n && a !== -1n) {
      const absA = a < 0n ? -a : a;
      const decLen = absA.toString(10).length;
      const expNum = Number(b);
      const estDigits = decLen === 1 ? Math.log10(Number(absA)) * expNum : (decLen - 1) * expNum;
      if (estDigits > MAX_FOLD_STRING_LEN) {
        markFoldOverflow(state);
        return null;
      }
    }
    return a ** b;
  }
  if (op === '<<' || op === '>>') {
    if (b < -1000n || b > 1000n) {
      markFoldOverflow(state);
      return null;
    }
    if (op === '<<' && b > 0n && a !== 0n) {
      const absA = a < 0n ? -a : a;
      if (absA.toString(16).length * 4 + Number(b) > MAX_FOLD_STRING_LEN * 4) {
        markFoldOverflow(state);
        return null;
      }
    }
    return op === '<<' ? a << b : a >> b;
  }
  if (op === '&') return a & b;
  if (op === '^') return a ^ b;
  if (op === '|') return a | b;
  return null;
}

function evalBigIntBinaryExpr(expr, state, depth, out) {
  const lefts = evalStaticBigIntCandidates(expr.left, state, depth + 1);
  const rights = evalStaticBigIntCandidates(expr.right, state, depth + 1);
  for (const a of lefts) {
    for (const b of rights) {
      if (out.length >= MAX_NUM_CANDIDATES) {
        markFoldOverflow(state);
        return;
      }
      const res = evalBigIntBinaryOp(expr.operator, a, b, state);
      if (res === null) continue;
      if (String(res).length > MAX_FOLD_STRING_LEN) {
        markFoldOverflow(state);
        continue;
      }
      out.push(res);
    }
  }
}

function evalStaticBigIntCandidates(node, state, depth = 0) {
  if (!node || typeof node !== 'object') return [];
  if (depth > 12) {
    markFoldOverflow(state);
    return [];
  }
  const out = [];
  for (const c of expandAstCandidates(node, 0, state)) {
    if (c.type === 'Literal' && typeof c.value === 'bigint') {
      out.push(c.value);
    } else if (c.type === 'Identifier') {
      const rec = getBindingRec(state, c.name);
      if (rec && hasRecOverflowOrUnresolved(rec)) markFoldOverflow(state);
    } else if (c.type === 'UnaryExpression' && c.operator === '-') {
      for (const bi of evalStaticBigIntCandidates(c.argument, state, depth + 1)) out.push(-bi);
    } else if (c.type === 'UnaryExpression' && c.operator === '~') {
      for (const bi of evalStaticBigIntCandidates(c.argument, state, depth + 1)) out.push(~bi);
    } else if (c.type === 'UnaryExpression' && c.operator === '+') {
      markFoldOverflow(state);
    } else if (c.type === 'BinaryExpression') {
      evalBigIntBinaryExpr(c, state, depth, out);
    } else if (
      c.type === 'CallExpression' &&
      c.callee &&
      c.callee.type === 'Identifier' &&
      c.callee.name === 'BigInt' &&
      Array.isArray(c.arguments) &&
      c.arguments[0]
    ) {
      collectBigIntCallCandidates(c.arguments[0], state, depth, out);
    }
  }
  return out;
}

function evalNumericToStringCandidates(objNode, safeArgs, state, depth) {
  const nonExactRef = { hit: false };
  const nums = evalStaticNumberCandidates(objNode, state, depth + 1, false, nonExactRef);
  const bigs = evalStaticBigIntCandidates(objNode, state, depth + 1);
  if (nums.length === 0 && bigs.length === 0) return [];
  if (nonExactRef.hit) markFoldOverflow(state);
  let radices = [10];
  if (safeArgs.length > 0) {
    const radixRec = extractAstRhsRec(safeArgs[0], state, depth + 1);
    if (radixRec && (hasRecOverflowOrNonExactIndex(radixRec) || recHasNonFiniteCoercibleNumber(radixRec))) {
      markFoldOverflow(state);
    }
    const rawRadices = radixRec ? recToCoercibleNumbers(radixRec, state) : [];
    const seenRad = new Set();
    radices = [];
    for (const rawR of rawRadices) {
      if (!Number.isFinite(rawR)) {
        markFoldOverflow(state);
        continue;
      }
      const r = Math.trunc(rawR);
      if (r >= 2 && r <= 36 && !seenRad.has(r)) {
        seenRad.add(r);
        radices.push(r);
      }
    }
    if (radices.length === 0) markFoldOverflow(state);
  }
  if (radices.length === 0) return [];
  const out = [];
  for (const n of nums) {
    for (const r of radices) out.push(n.toString(r));
  }
  for (const bi of bigs) {
    for (const r of radices) out.push(bi.toString(r));
  }
  return dedupeStrings(out);
}

function evalMemberStringCall(cc, safeArgs, state, depth, out) {
  const props = extractMemberPropertyCandidates(cc, state);
  const hasMeta = props.includes('call') || props.includes('apply');
  const hasArrStr = props.some((p) => DIRECT_ARR_STR_METHODS.has(p));
  const hasStrProto = props.some((p) => STR_PROTO_METHODS.has(p));
  const hasMapGet = props.includes('get');
  const hasDecode = props.includes('decode');
  if (hasMeta) evalMemberMetaStringCall(cc, props, safeArgs, state, depth, out);
  let argRecs = hasArrStr ? evalArrMemberStringCall(cc, props, safeArgs, state, depth, out) : null;
  if (hasStrProto) argRecs = evalStrProtoMemberCall(cc, props, safeArgs, argRecs, state, depth, out);
  if (hasMapGet && safeArgs.length > 0) argRecs = evalMapGetStringCall(cc, safeArgs, argRecs, state, depth, out);
  if (hasDecode && safeArgs.length > 0) evalTextDecoderMemberCall(cc, safeArgs, argRecs, state, depth, out);
  if (props.includes('toString')) {
    out.push(...collectRegexToStringsFromNode(cc.object, state, depth + 1));
    out.push(...evalNumericToStringCandidates(cc.object, safeArgs, state, depth + 1));
  }
}

function evalTaggedAndBoundStringCalls(callee, safeArgs, state, depth, out) {
  const directTags = resolveAstSpecialFnTags(callee, state, depth + 1);
  const boundCalls = resolveAstBoundCalls(callee, state, depth + 1);
  if (directTags.length === 0 && boundCalls.length === 0) return;
  const argRecs = expandCallArgRecs(safeArgs, state, depth + 1);
  if (!argRecs) return;
  for (const tag of directTags) out.push(...evalTaggedStringCall(tag, argRecs, null, 0, state));
  for (const bc of boundCalls) out.push(...evalTaggedStringCall(bc.tag, bc.args.concat(argRecs), bc.thisArg, 0, state));
}

function evalAstStringCallCandidates(node, state, depth) {
  const safeArgs = Array.isArray(node.arguments) ? node.arguments : [];
  const out = [];
  if (isStringCtorNode(node.callee, state)) {
    out.push(...(safeArgs.length === 0 ? [''] : evalCoercibleStringCandidates(safeArgs[0], state, depth + 1, { includeNumbers: true })));
  }
  evalTaggedAndBoundStringCalls(node.callee, safeArgs, state, depth, out);
  for (const cc of expandAstCandidates(node.callee, 0, state)) {
    if (cc.type === 'MemberExpression') evalMemberStringCall(cc, safeArgs, state, depth, out);
  }
  const userRet = resolveDeferredRec(evalUserCallCombinedRec(node.callee, safeArgs, state, depth, node), state);
  if (!isRecEmpty(userRet)) {
    out.push(...recToCoercibleStrings(userRet));
    if (userRet.flags.has(OBJ_FLAG.FOLD_OVERFLOW)) markFoldOverflow(state);
  }
  return dedupeStrings(out);
}

function evalBinaryAddStrings(binNode, state, depth) {
  const lStr = evalStaticStringCandidates(binNode.left, state, depth + 1);
  const rStr = evalStaticStringCandidates(binNode.right, state, depth + 1);
  const lArr = evalArrayProtoStringMethod('toString', evalStaticArrayCandidates(binNode.left, state, depth + 1), [], state);
  const rArr = evalArrayProtoStringMethod('toString', evalStaticArrayCandidates(binNode.right, state, depth + 1), [], state);
  const lReg = collectRegexToStringsFromNode(binNode.left, state, depth + 1);
  const rReg = collectRegexToStringsFromNode(binNode.right, state, depth + 1);
  const lCoerced = evalCoercedObjPropStrings(binNode.left, state, depth + 1);
  const rCoerced = evalCoercedObjPropStrings(binNode.right, state, depth + 1);
  if (
    lStr.length === 0 && rStr.length === 0 &&
    lArr.length === 0 && rArr.length === 0 &&
    lReg.length === 0 && rReg.length === 0 &&
    lCoerced.length === 0 && rCoerced.length === 0
  ) {
    return [];
  }
  const lNum = evalStaticNumberCandidates(binNode.left, state, depth + 1, false).map(String);
  const rNum = evalStaticNumberCandidates(binNode.right, state, depth + 1, false).map(String);
  const leftList = dedupeStrings([...lStr, ...lArr, ...lReg, ...lCoerced, ...lNum]);
  const rightList = dedupeStrings([...rStr, ...rArr, ...rReg, ...rCoerced, ...rNum]);
  if (
    (lStr.length > 0 || lCoerced.length > 0 || lArr.length > 0 || lReg.length > 0 || lNum.length > 0) &&
    hasUnresolvedCoercedBranch(binNode.right, state, depth + 1)
  ) {
    markFoldOverflow(state);
  }
  if (
    (rStr.length > 0 || rCoerced.length > 0 || rArr.length > 0 || rReg.length > 0 || rNum.length > 0) &&
    hasUnresolvedCoercedBranch(binNode.left, state, depth + 1)
  ) {
    markFoldOverflow(state);
  }
  if (rightList.length === 0 && leftList.length > 0) {
    const uriPrefixes = leftList.filter((s) => isDangerousUriString(s));
    if (uriPrefixes.length > 0) return uriPrefixes;
  }
  return combineCandidateLists(leftList, rightList, MAX_CONST_CANDIDATES, state);
}

function recOrProtoHasCoercionHook(rec, state, visited = null) {
  if (!rec) return false;
  const seen = visited || new Set();
  if (seen.has(rec)) return false;
  seen.add(rec);
  if (
    rec.coercedVals.size > 0 ||
    rec.classNodes.length > 0 ||
    (rec.objProps &&
      (rec.objProps.has('toString') ||
        rec.objProps.has('valueOf') ||
        hasMetaProp(rec, INTERNAL_SENTINEL_KEYS.TO_PRIMITIVE)))
  ) {
    return true;
  }
  if (state && rec.protoRefs && rec.protoRefs.size > 0) {
    for (const pName of rec.protoRefs) {
      if (recOrProtoHasCoercionHook(getBindingRec(state, pName), state, seen)) return true;
    }
  }
  return false;
}

function hasUnresolvedCoercedBranch(node, state, depth) {
  if (!node || typeof node !== 'object') return false;
  if (depth > 8) return true;
  for (const c of expandAstCandidates(node, 0, state)) {
    if (!c) continue;
    const rec =
      c.type === 'Identifier'
        ? resolveDeferredRec(getBindingRec(state, c.name), state)
        : c.type === 'NewExpression' || c.type === 'CallExpression' || c.type === 'ObjectExpression'
          ? extractAstRhsRec(c, state, depth + 1)
          : c.type === 'MemberExpression'
            ? evalMemberAccessRec(c, state, depth + 1)
            : null;
    if (rec && recOrProtoHasCoercionHook(rec, state)) return true;
  }
  return false;
}

function hasPotentialCoercionProp(objExpr) {
  if (!objExpr || !Array.isArray(objExpr.properties)) return false;
  for (const p of objExpr.properties) {
    if (!p || p.type === 'SpreadElement' || p.computed) return true;
    let keyName = null;
    if (p.key && p.key.type === 'Identifier') keyName = p.key.name;
    else if (p.key && p.key.type === 'Literal') keyName = String(p.key.value);
    if (keyName === 'toString' || keyName === 'valueOf' || keyName === '__proto__') return true;
  }
  return false;
}

function resolveCandCoercedRec(c, state, depth) {
  if (c.type === 'Identifier') return resolveDeferredRec(getBindingRec(state, c.name), state);
  if (c.type === 'ObjectExpression') {
    return hasPotentialCoercionProp(c) ? extractAstRhsRec(c, state, depth + 1) : null;
  }
  if (c.type === 'MemberExpression') return evalMemberAccessRec(c, state, depth + 1);
  if (c.type === 'NewExpression' || c.type === 'CallExpression') return extractAstRhsRec(c, state, depth + 1);
  return null;
}

function collectCoercedValsWithProto(rec, state, out, visited = null) {
  if (!rec) return;
  const seen = visited || new Set();
  if (seen.has(rec)) return;
  seen.add(rec);
  if (rec.coercedVals.size > 0) out.push(...rec.coercedVals);
  if (state && rec.protoRefs && rec.protoRefs.size > 0) {
    for (const pName of rec.protoRefs) {
      collectCoercedValsWithProto(getBindingRec(state, pName), state, out, seen);
    }
  }
}

function evalCoercedObjPropStrings(objNode, state, depth) {
  if (!objNode || depth > 12) return [];
  const out = [];
  for (const c of expandAstCandidates(objNode, 0, state)) {
    const rec = resolveCandCoercedRec(c, state, depth);
    if (rec) collectCoercedValsWithProto(rec, state, out);
  }
  return out;
}

function evalCoercibleStringCandidates(node, state, depth, { includeNumbers = false } = {}) {
  const out = evalStaticStringCandidates(node, state, depth);
  const arrStrs = evalArrayProtoStringMethod('toString', evalStaticArrayCandidates(node, state, depth), [], state);
  out.push(...arrStrs);
  out.push(...collectRegexToStringsFromNode(node, state, depth));
  out.push(...evalCoercedObjPropStrings(node, state, depth));
  if (includeNumbers) {
    for (const n of evalStaticNumberCandidates(node, state, depth, false)) out.push(String(n));
  }
  return dedupeStrings(out);
}

function pushBoundedRegexVals(regexVals, out) {
  for (const rx of regexVals) {
    if (typeof rx.pattern === 'string' && rx.pattern.length <= MAX_FOLD_STRING_LEN) {
      out.push({ pattern: rx.pattern, flags: typeof rx.flags === 'string' ? rx.flags : '' });
    }
  }
}

function collectSingleRegexCand(cand, state, depth, out) {
  if (cand.type === 'Literal' && cand.regex && typeof cand.regex.pattern === 'string') {
    pushBoundedRegexVals([cand.regex], out);
  } else if (cand.type === 'Identifier') {
    const rec = getBindingRec(state, cand.name);
    if (rec) pushBoundedRegexVals(rec.regexVals, out);
  } else if (cand.type === 'NewExpression' || cand.type === 'CallExpression') {
    const tmp = createEmptyRec();
    populateNewRegExpRec(tmp, cand, state, depth + 1);
    pushBoundedRegexVals(tmp.regexVals, out);
  } else if (cand.type === 'MemberExpression') {
    const sub = evalMemberAccessRec(cand, state, depth + 1);
    if (sub) pushBoundedRegexVals(sub.regexVals, out);
  }
}

function collectRegexEntriesFromNode(objNode, state, depth) {
  if (!objNode || typeof objNode !== 'object' || depth > 12) return [];
  const out = [];
  for (const cand of expandAstCandidates(objNode, 0, state)) collectSingleRegexCand(cand, state, depth, out);
  return out;
}

function collectRegexPatternsFromNode(objNode, state, depth) {
  return collectRegexEntriesFromNode(objNode, state, depth).map((rx) => rx.pattern);
}

function collectRegexToStringsFromNode(objNode, state, depth) {
  const out = [];
  for (const rx of collectRegexEntriesFromNode(objNode, state, depth)) {
    const pat = rx.pattern.length === 0 ? '(?:)' : rx.pattern;
    const formatted = `/${pat}/${rx.flags}`;
    if (formatted.length <= MAX_FOLD_STRING_LEN) out.push(formatted);
  }
  return out;
}

function pushRecStringsWithOverflow(rec, state, out) {
  if (!rec) return;
  out.push(...rec.constVals);
  if (rec.flags.has(OBJ_FLAG.FOLD_OVERFLOW)) markFoldOverflow(state);
}

function evalMemberStringCandidate(c, state, depth, out) {
  pushRecStringsWithOverflow(evalMemberAccessRec(c, state, depth + 1), state, out);
  if (extractMemberPropertyCandidates(c, state).includes('source')) {
    out.push(...collectRegexPatternsFromNode(c.object, state, depth + 1));
  }
}

function evalNewStringCandidate(c, state, depth, out) {
  if (!isStringCtorNode(c.callee, state)) return;
  const safeArgs = Array.isArray(c.arguments) ? c.arguments : [];
  out.push(...(safeArgs.length === 0 ? [''] : evalCoercibleStringCandidates(safeArgs[0], state, depth + 1, { includeNumbers: true })));
}

const STRING_CANDIDATE_HANDLERS = freezeNullProto({
  Literal: (c, state, _depth, out) => {
    if (typeof c.value !== 'string') return;
    if (c.value.length > MAX_FOLD_STRING_LEN) {
      if (!isBenignLongLiteralString(c.value)) markFoldOverflow(state);
    }
    else out.push(c.value);
  },
  Identifier: (c, state, _depth, out) => pushRecStringsWithOverflow(resolveDeferredRec(getBindingRec(state, c.name), state), state, out),
  TemplateLiteral: (c, state, depth, out) => out.push(...evalAstTemplateQuasis(c, state, depth + 1, false)),
  TaggedTemplateExpression: (c, state, depth, out) => {
    if (resolveAstSpecialFnTags(c.tag, state, depth + 1).includes(SPECIAL_TAG.STRING_RAW)) {
      out.push(...evalAstTemplateQuasis(c.quasi, state, depth + 1, true));
      return;
    }
    const argRecs = buildTaggedTemplateArgRecs(c.quasi, state);
    const { fnNodes, boundFns, overflow } = resolveUserCallTargets(c.tag, state, depth + 1);
    if (overflow) markFoldOverflow(state);
    for (const fnNode of fnNodes) {
      const ret = evalUserFnCallReturnRec(fnNode, argRecs, state, depth + 1);
      if (ret.flags.has(OBJ_FLAG.FOLD_OVERFLOW)) markFoldOverflow(state);
      out.push(...recToCoercibleStrings(ret));
    }
    for (const bf of boundFns) {
      const ret = evalUserFnCallReturnRec(bf.fnNode, bf.args.concat(argRecs), state, depth + 1, null, bf.boundThisRec || null);
      if (ret.flags.has(OBJ_FLAG.FOLD_OVERFLOW)) markFoldOverflow(state);
      out.push(...recToCoercibleStrings(ret));
    }
  },
  BinaryExpression: (c, state, depth, out) => {
    if (c.operator === '+') out.push(...evalBinaryAddStrings(c, state, depth));
  },
  CallExpression: (c, state, depth, out) => out.push(...evalAstStringCallCandidates(c, state, depth + 1)),
  NewExpression: evalNewStringCandidate,
  MemberExpression: evalMemberStringCandidate
});

function evalSingleStringCandidate(c, state, depth, out) {
  const handler = Object.hasOwn(STRING_CANDIDATE_HANDLERS, c.type) ? STRING_CANDIDATE_HANDLERS[c.type] : null;
  if (handler) handler(c, state, depth, out);
}

function evalStaticStringCandidates(node, state = null, depth = 0) {
  if (!node || typeof node !== 'object') return [];
  if (depth > MAX_EVAL_STRING_DEPTH) {
    markFoldOverflow(state);
    return [];
  }
  if (node.type === 'AssignmentExpression' && node.operator === '+=' && node.left && node.left.type === 'Identifier') {
    const rec = getBindingRec(state, node.left.name);
    if (rec && rec.flags.has(OBJ_FLAG.FOLD_OVERFLOW)) markFoldOverflow(state);
    return combineCandidateLists(
      rec ? Array.from(rec.constVals) : [],
      evalCoercibleStringCandidates(node.right, state, depth + 1, { includeNumbers: true }),
      MAX_CONST_CANDIDATES,
      state
    );
  }
  return runWithTransientMemoSlot(MEMO_SLOT.STR, node, state, 10, depth, (a) => a.slice(), () => {
    const out = [];
    for (const c of expandAstCandidates(node, 0, state)) evalSingleStringCandidate(c, state, depth, out);
    return dedupeStrings(out);
  });
}

function extractMemberPropertyCandidates(node, state = null) {
  if (!node || node.type !== 'MemberExpression') return [];
  if (!node.computed && node.property && node.property.type === 'Identifier') return [node.property.name];
  if (!node.computed && node.property && node.property.type === 'PrivateIdentifier') return [`#${node.property.name}`];
  if (!node.computed) return [];
  const keys = evalCoercibleStringCandidates(node.property, state, 0, { includeNumbers: true });
  for (const symKey of extractSymbolPropKeys(node.property, state)) {
    if (!keys.includes(symKey)) keys.push(symKey);
  }
  return keys;
}

const WELL_KNOWN_SYMBOL_KEY_MAP = freezeNullProto({
  toPrimitive: INTERNAL_SENTINEL_KEYS.TO_PRIMITIVE,
  replace: INTERNAL_SENTINEL_KEYS.SYMBOL_REPLACE,
  split: INTERNAL_SENTINEL_KEYS.SYMBOL_SPLIT,
  match: INTERNAL_SENTINEL_KEYS.SYMBOL_MATCH,
  matchAll: INTERNAL_SENTINEL_KEYS.SYMBOL_MATCH_ALL,
  search: INTERNAL_SENTINEL_KEYS.SYMBOL_SEARCH,
  iterator: INTERNAL_SENTINEL_KEYS.SYMBOL_ITERATOR,
  asyncIterator: INTERNAL_SENTINEL_KEYS.SYMBOL_ASYNC_ITERATOR,
  isConcatSpreadable: INTERNAL_SENTINEL_KEYS.SYMBOL_IS_CONCAT_SPREADABLE,
});

function extractSymbolPropKeys(keyNode, state) {
  if (!keyNode || typeof keyNode !== 'object') return [];
  const out = [];
  const addFromTags = (tags) => {
    for (const t of tags) {
      if (t.startsWith(TAG_PREFIX.WELL_KNOWN_SYM)) {
        const symKey = t.slice(TAG_PREFIX.WELL_KNOWN_SYM.length);
        if (!out.includes(symKey)) out.push(symKey);
      }
    }
  };
  for (const c of expandAstCandidates(keyNode, 0, state)) {
    if (c.type === 'MemberExpression') {
      const objFlags = collectObjectFlags(c.object, state, 1);
      if (objFlags.has(OBJ_FLAG.SYMBOL)) {
        for (const p of extractMemberPropertyCandidates(c, state)) {
          if (Object.hasOwn(WELL_KNOWN_SYMBOL_KEY_MAP, p) && !out.includes(WELL_KNOWN_SYMBOL_KEY_MAP[p])) {
            out.push(WELL_KNOWN_SYMBOL_KEY_MAP[p]);
          }
        }
      }
    }
    if (state) {
      addFromTags(resolveAstSpecialFnTags(c, state, 1));
      if (c.type === 'Identifier') {
        const r = getBindingRec(state, c.name);
        if (r) addFromTags(r.specialTags);
      }
    }
  }
  return out;
}

function extractPatternPropKeys(prop, state = null) {
  if (!prop || prop.type !== 'Property') return [];
  if (!prop.computed && prop.key && prop.key.type === 'Identifier') return [prop.key.name];
  if (!prop.key) return [];
  const keys = evalCoercibleStringCandidates(prop.key, state, 0, { includeNumbers: true });
  if (prop.computed) {
    for (const symKey of extractSymbolPropKeys(prop.key, state)) {
      if (!keys.includes(symKey)) keys.push(symKey);
    }
  }
  return keys;
}

function populateRecObjectFlags(rec, rhsNode, state) {
  for (const f of collectObjectFlags(rhsNode, state)) rec.flags.add(f);
}

function pushBoundFnNodes(baseRec, bindArgRecs, out, boundThisRec = null) {
  if (!baseRec) return false;
  for (const fnNode of baseRec.fnNodes) out.push({ fnNode, args: bindArgRecs, boundThisRec: boundThisRec || null });
  for (const bf of baseRec.boundFnNodes) {
    out.push({ fnNode: bf.fnNode, args: bf.args.concat(bindArgRecs), boundThisRec: bf.boundThisRec || boundThisRec || null });
  }
  return isBoundBaseCallableOverflow(baseRec);
}

function collectMetaBindUserFnCall(cc, props, rawArgs, state, depth, out) {
  if (!resolveAstSpecialFnTags(cc.object, state, depth + 1).includes(SPECIAL_TAG.META_BIND)) return false;
  const baseRec = rawArgs[0] ? extractAstRhsRec(rawArgs[0], state, depth + 1) : null;
  let bindArgRecs;
  let boundThisRec = null;
  if (props.includes('apply')) {
    const applied = rawArgs[1] ? evalStaticArrayItemRecs(rawArgs[1], state, depth + 1) || [] : [];
    boundThisRec = applied[0] || null;
    bindArgRecs = applied.slice(1);
  } else {
    boundThisRec = rawArgs[1] ? extractAstRhsRec(rawArgs[1], state, depth + 1) : null;
    bindArgRecs = expandCallArgRecsBestEffort(rawArgs.slice(2), state, depth + 1);
  }
  return pushBoundFnNodes(baseRec, bindArgRecs, out, boundThisRec);
}

function collectBoundUserFnCalls(rhsNode, state, depth, out) {
  if (rhsNode.type !== 'CallExpression') return false;
  let overflow = false;
  const rawArgs = Array.isArray(rhsNode.arguments) ? rhsNode.arguments : [];
  for (const cc of expandAstCandidates(rhsNode.callee, 0, state)) {
    if (cc.type !== 'MemberExpression') continue;
    const props = extractMemberPropertyCandidates(cc, state);
    if (props.includes('bind')) {
      const baseRec = extractAstRhsRec(cc.object, state, depth + 1);
      if (isBoundBaseCallableOverflow(baseRec)) overflow = true;
      if (baseRec.fnNodes.length > 0 || baseRec.boundFnNodes.length > 0) {
        const boundThisRec = rawArgs[0] ? extractAstRhsRec(rawArgs[0], state, depth + 1) : null;
        if (pushBoundFnNodes(baseRec, expandCallArgRecsBestEffort(rawArgs.slice(1), state, depth + 1), out, boundThisRec)) {
          overflow = true;
        }
      }
      continue;
    }
    if (props.includes('call') || props.includes('apply')) {
      if (collectMetaBindUserFnCall(cc, props, rawArgs, state, depth, out)) overflow = true;
    }
  }
  return overflow;
}

function isPotentialJsonParseCallee(callee, state) {
  if (!callee) return false;
  if (callee.type === 'Identifier') {
    const r = getBindingRec(state, callee.name);
    return Boolean(r && r.specialTags.has(SPECIAL_TAG.JSON_PARSE));
  }
  if (callee.type === 'MemberExpression' && !callee.computed && callee.property && callee.property.type === 'Identifier') {
    return callee.property.name === 'parse';
  }
  return true;
}

function populateMapEntriesFromArg(rec, argNode, state, depth) {
  if (!argNode) return;
  const rootState = getRootEvalState(state);
  const prevOv = rootState ? rootState.foldOverflow : false;
  if (rootState) rootState.foldOverflow = false;
  const entriesRec = extractAstRhsRec(argNode, state, depth + 1);
  const localOv = Boolean(rootState && rootState.foldOverflow);
  if (rootState) rootState.foldOverflow = prevOv || localOv;
  const arrOv = collectArrOverflowRec(argNode, state, depth + 1);
  if (entriesRec.flags.has(OBJ_FLAG.MAP_INSTANCE)) {
    for (const [k, v] of entriesRec.objProps.entries()) {
      setPropOnTargetRec(rec, k, v);
    }
    if (entriesRec.objOverflow) {
      mergeIntoOverflowSlot(rec, OVERFLOW_SLOT.OBJ, entriesRec.objOverflow, 0);
      rec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
      markFoldOverflow(state);
    }
    if (entriesRec.flags.has(OBJ_FLAG.HAS_DYNAMIC_KEY)) rec.flags.add(OBJ_FLAG.HAS_DYNAMIC_KEY);
    if (entriesRec.flags.has(OBJ_FLAG.MAP_ORDER_MUTATED)) rec.flags.add(OBJ_FLAG.MAP_ORDER_MUTATED);
  }
  const hasSparseHole = entriesRec.arrItems.some((it) => !it);
  const hasOverflow =
    localOv ||
    hasSparseHole ||
    entriesRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW) ||
    entriesRec.flags.has(OBJ_FLAG.HAS_UNRESOLVED_VALUE) ||
    Boolean(entriesRec.arrOverflow && (entriesRec.arrOverflow.flags.has(OBJ_FLAG.FOLD_OVERFLOW) || !isRecEmpty(entriesRec.arrOverflow))) ||
    Boolean(arrOv && (arrOv.flags.has(OBJ_FLAG.FOLD_OVERFLOW) || !isRecEmpty(arrOv)));
  if (hasOverflow) {
    rec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
    markFoldOverflow(state);
    const ovVal = makeOverflowRec();
    if (entriesRec.arrOverflow) mergeRecInto(ovVal, entriesRec.arrOverflow, 0);
    if (arrOv) mergeRecInto(ovVal, arrOv, 0);
    mergeIntoOverflowSlot(rec, OVERFLOW_SLOT.OBJ, ovVal, 0);
    setMetaProp(rec, INTERNAL_SENTINEL_KEYS.WEAK_MAP_ANY, ovVal);
  }
  for (const pairRec of entriesRec.arrItems) {
    if (
      !pairRec ||
      pairRec.arrItems.length < 1 ||
      pairRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW) ||
      (pairRec.arrOverflow && !isRecEmpty(pairRec.arrOverflow))
    ) {
      if (!pairRec || isRecEmpty(pairRec) || hasRecOverflowOrUnresolved(pairRec) || (pairRec.arrOverflow && !isRecEmpty(pairRec.arrOverflow))) {
        rec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
        markFoldOverflow(state);
        setMetaProp(rec, INTERNAL_SENTINEL_KEYS.WEAK_MAP_ANY, makeOverflowRec());
      }
      if (!pairRec || pairRec.arrItems.length < 1) continue;
    }
    const rawValRec = pairRec.arrItems[1];
    const valRec =
      pairRec.arrItems.length >= 2 && isRecEmpty(rawValRec)
        ? makeUnresolvedRec()
        : rawValRec || createEmptyRec();
    const keys = recToCoercibleStrings(pairRec.arrItems[0], null, state);
    const keyRec = pairRec.arrItems[0];
    if (
      !keyRec ||
      keyRec.numVals.size > 0 ||
      keyRec.flags.has(OBJ_FLAG.HAS_NON_STR_NUM_PRIMITIVE) ||
      keyRec.flags.has(OBJ_FLAG.HAS_UNRESOLVED_VALUE) ||
      recHasNonPrimitiveBranch(keyRec)
    ) {
      rec.flags.add(OBJ_FLAG.HAS_NON_STR_NUM_PRIMITIVE);
    }
    if (keys.length === 0 || hasRecOverflowOrUnresolved(pairRec.arrItems[0])) {
      setMetaProp(rec, INTERNAL_SENTINEL_KEYS.WEAK_MAP_ANY, valRec);
    } else {
      for (const k of keys) setPropOnTargetRec(rec, k, valRec);
    }
  }
}

function makeDeferredSettlerRec(channelId) {
  const rec = createEmptyRec();
  rec.settlerIds.add(channelId);
  return rec;
}

function makeDeferredPromiseRec(channelId) {
  const rec = createEmptyRec();
  rec.deferredIds.add(channelId);
  return rec;
}

function bindExecutorSettlerParams(fnNode, childState, channelId) {
  const params = Array.isArray(fnNode.params) ? fnNode.params : [];
  const settler = makeDeferredSettlerRec(channelId);
  const emit = (n, r, p) => applyBindingRec(n, r, childState, p);
  for (let i = 0; i < params.length && i < 2; i += 1) {
    const param = params[i];
    if (!param) continue;
    if (param.type === 'RestElement') {
      const restRec = createEmptyRec();
      restRec.arrItems = [cloneRec(settler, 0), cloneRec(settler, 0)];
      applyPatternFromRec(param.argument, restRec, childState, emit);
      return;
    }
    applyPatternFromRec(param, cloneRec(settler, 0), childState, emit);
  }
}

function makeOwnedChannelId(prefix, astNode, state) {
  const pos = astNode && Number.isInteger(astNode.start) ? astNode.start : nextRecId;
  const root = getRootEvalState(state);
  const bCtx = root ? root.bundleCtx : null;
  const ownerMod = bCtx && bCtx.nodeOwnerModule && astNode ? bCtx.nodeOwnerModule.get(astNode) : null;
  return ownerMod ? `${prefix}:${ownerMod}:${pos}` : `${prefix}:${pos}`;
}

function forwardExecutorSettlerToHelper(node, channelId, childState, out, depth, budget) {
  const safeArgs = Array.isArray(node.arguments) ? node.arguments : [];
  if (safeArgs.length === 0) return;
  if (depth > 4) {
    out.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
    markFoldOverflow(childState);
    return;
  }
  const argRecs = safeArgs.map((a) => extractAstRhsRec(a, childState, depth + 1));
  if (!argRecs.some((r) => r && r.settlerIds.has(channelId))) return;
  const { fnNodes, boundFns, overflow } = resolveUserCallTargets(node.callee, childState, depth + 1);
  if (overflow) {
    out.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
    markFoldOverflow(childState);
  }
  for (const fnNode of fnNodes) {
    if (!fnNode.body) continue;
    const nested = createLexicalCalleeEvalState(fnNode, childState, null, null);
    bindFnParamsToChildState(fnNode, argRecs, nested);
    collectPromiseResolveCalls(fnNode.body, channelId, nested, out, depth + 1, budget);
  }
  for (const bf of boundFns) {
    if (!bf.fnNode || !bf.fnNode.body) continue;
    const nested = createLexicalCalleeEvalState(bf.fnNode, childState, null, bf.boundThisRec || null);
    bindFnParamsToChildState(bf.fnNode, bf.args.concat(argRecs), nested);
    collectPromiseResolveCalls(bf.fnNode.body, channelId, nested, out, depth + 1, budget);
  }
}

function handleExecutorCallExpr(node, channelId, childState, out, depth, budget) {
  const calleeRec = extractAstRhsRec(node.callee, childState, depth + 1);
  if (calleeRec && calleeRec.settlerIds.has(channelId)) {
    if (calleeRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW)) {
      out.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
      markFoldOverflow(childState);
    }
    const firstArg = Array.isArray(node.arguments) ? node.arguments[0] : null;
    if (firstArg) mergeRecInto(out, extractAstRhsRec(firstArg, childState, depth + 1), 0);
    return;
  }
  const safeArgs = Array.isArray(node.arguments) ? node.arguments : [];
  const calleeTags = resolveAstSpecialFnTags(node.callee, childState, depth + 1);
  if (calleeTags.includes(SPECIAL_TAG.REFLECT_APPLY) && safeArgs[0]) {
    const firstArgRec = extractAstRhsRec(safeArgs[0], childState, depth + 1);
    if (firstArgRec && firstArgRec.settlerIds.has(channelId)) {
      out.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
      markFoldOverflow(childState);
      return;
    }
  }
  if (calleeTags.includes(SPECIAL_TAG.META_CALL) || calleeTags.includes(SPECIAL_TAG.META_APPLY)) {
    for (const bc of resolveAstBoundCalls(node.callee, childState, depth + 1)) {
      if (bc.thisArg && bc.thisArg.settlerIds.has(channelId)) {
        out.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
        markFoldOverflow(childState);
        return;
      }
    }
  }
  if (node.callee && node.callee.type === 'MemberExpression') {
    const props = extractMemberPropertyCandidates(node.callee, childState);
    const isMeta = props.includes('call') || props.includes('apply');
    if (isMeta) {
      const targetRec = extractAstRhsRec(node.callee.object, childState, depth + 1);
      if (targetRec && targetRec.settlerIds.has(channelId)) {
        out.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
        markFoldOverflow(childState);
        return;
      }
      if (collectObjectFlags(node.callee.object, childState, depth + 1).has(OBJ_FLAG.REFLECT)) {
        const arg0 = safeArgs[0] || null;
        const firstArgRec = arg0 ? extractAstRhsRec(arg0, childState, depth + 1) : null;
        if (firstArgRec && firstArgRec.settlerIds.has(channelId)) {
          out.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
          markFoldOverflow(childState);
          return;
        }
      }
    }
  }
  forwardExecutorSettlerToHelper(node, channelId, childState, out, depth, budget);
}

function collectPromiseResolveCalls(node, channelId, childState, out, depth, budget) {
  if (!node || typeof node !== 'object') return;
  if (budget.steps >= 128) {
    out.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
    markFoldOverflow(childState);
    return;
  }
  if (Array.isArray(node)) {
    for (const item of node) collectPromiseResolveCalls(item, channelId, childState, out, depth, budget);
    return;
  }
  budget.steps += 1;
  if (node.type === 'VariableDeclarator' && node.id && node.init) {
    applyAstPatternBindings(node.id, node.init, childState, (n, r, p) => applyBindingRec(n, r, childState, p));
  } else if (node.type === 'AssignmentExpression' && node.left && node.right && TRACKED_ASSIGN_OPS.has(node.operator)) {
    applyAstPatternBindings(node.left, node.right, childState, (n, r, p) => applyBindingRec(n, r, childState, p), { operator: node.operator });
  } else if (node.type === 'CallExpression') {
    handleExecutorCallExpr(node, channelId, childState, out, depth, budget);
  }
  for (const key of Object.keys(node)) {
    if (!NON_VALUE_SKIP_KEYS.has(key)) collectPromiseResolveCalls(node[key], channelId, childState, out, depth, budget);
  }
}

function evalPromiseExecutorRec(execArg, state, depth, newNode = null) {
  const out = createEmptyRec();
  if (!execArg) return out;
  if (depth > 8) {
    out.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
    markFoldOverflow(state);
    return out;
  }
  const channelId = makeOwnedChannelId('exec', newNode, state);
  out.deferredIds.add(channelId);
  const { fnNodes, boundFns, overflow } = resolveUserCallTargets(execArg, state, depth + 1);
  if (overflow) {
    out.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
    markFoldOverflow(state);
  }
  const settler = makeDeferredSettlerRec(channelId);
  for (const fnNode of fnNodes) {
    if (!fnNode.body) continue;
    const childState = createLexicalCalleeEvalState(fnNode, state, null, null);
    bindExecutorSettlerParams(fnNode, childState, channelId);
    collectPromiseResolveCalls(fnNode.body, channelId, childState, out, depth + 1, { steps: 0 });
  }
  for (const bf of boundFns) {
    if (!bf.fnNode || !bf.fnNode.body) continue;
    const childState = createLexicalCalleeEvalState(bf.fnNode, state, null, bf.boundThisRec || null);
    bindFnParamsToChildState(bf.fnNode, bf.args.concat([cloneRec(settler, 0), cloneRec(settler, 0)]), childState);
    collectPromiseResolveCalls(bf.fnNode.body, channelId, childState, out, depth + 1, { steps: 0 });
  }
  return out;
}

function populateClassInstanceFromNew(rec, newNode, safeArgs, state, depth) {
  const calleeRec = extractAstRhsRec(newNode.callee, state, depth + 1);
  if (!calleeRec) return;
  if (calleeRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW) || calleeRec.flags.has(OBJ_FLAG.CALLABLE_OVERFLOW)) {
    rec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
    if (calleeRec.flags.has(OBJ_FLAG.CALLABLE_OVERFLOW)) rec.flags.add(OBJ_FLAG.CALLABLE_OVERFLOW);
    markFoldOverflow(state);
  }
  if (calleeRec.classNodes.length === 0) return;
  const argRecs = expandCallArgRecsBestEffort(safeArgs, state, depth + 1);
  for (const clsNode of calleeRec.classNodes) {
    mergeRecInto(rec, evalClassInstanceRec(clsNode, argRecs, state, depth + 1), 0);
  }
  const protoProp = calleeRec.objProps.get('prototype');
  if (protoProp) mergeProtoRecIntoTarget(protoProp, rec);
}

function populateUrlSearchParamsFromStrings(rec, rawStrings, state = null) {
  rec.flags.add(OBJ_FLAG.MAP_INSTANCE);
  for (const raw of rawStrings) {
    let sp;
    try {
      sp = new URLSearchParams(raw);
    } catch (err) {
      if (err instanceof TypeError || err instanceof RangeError) {
        rec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
        markFoldOverflow(state);
        continue;
      }
      throw err;
    }
    for (const [k, v] of sp.entries()) setPropOnTargetRec(rec, k, makeStringRec(v));
  }
}

function populateNewUrlRec(rec, safeArgs, state, depth) {
  if (!safeArgs[0]) return;
  const srcRec = extractAstRhsRec(safeArgs[0], state, depth + 1);
  const parts = evalStringPrefixParts(safeArgs[0], state, depth + 1);
  const rawStrs = dedupeStrings([...recToCoercibleStrings(srcRec), ...parts.exact]);
  let allStrs = rawStrs;
  const hrefRec = createEmptyRec();
  if (srcRec.flags.has(OBJ_FLAG.DANGEROUS_BLOB_URL)) {
    rec.flags.add(OBJ_FLAG.DANGEROUS_BLOB_URL);
    hrefRec.flags.add(OBJ_FLAG.DANGEROUS_BLOB_URL);
  }
  if (safeArgs[1]) {
    const baseRec = extractAstRhsRec(safeArgs[1], state, depth + 1);
    const baseParts = evalStringPrefixParts(safeArgs[1], state, depth + 1);
    const baseStrs = dedupeStrings([...recToCoercibleStrings(baseRec), ...baseParts.exact]);
    if (
      baseRec.flags.has(OBJ_FLAG.DANGEROUS_BLOB_URL) ||
      baseRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW) ||
      baseRec.flags.has(OBJ_FLAG.NON_EXACT_STRING) ||
      baseRec.flags.has(OBJ_FLAG.HAS_UNRESOLVED_VALUE)
    ) {
      rec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
      hrefRec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
    }
    if (baseRec.flags.has(OBJ_FLAG.DANGEROUS_BLOB_URL)) {
      rec.flags.add(OBJ_FLAG.DANGEROUS_BLOB_URL);
      hrefRec.flags.add(OBJ_FLAG.DANGEROUS_BLOB_URL);
    }
    const resolved = [];
    for (const s of rawStrs) {
      for (const b of baseStrs) {
        try {
          resolved.push(new URL(s, b).href);
        } catch (err) {
          if (!(err instanceof TypeError)) throw err;
          rec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
          hrefRec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
        }
      }
    }
    if (resolved.length > 0) allStrs = dedupeStrings(resolved);
    else if (baseStrs.some((b) => isDangerousUriString(b))) {
      for (const b of baseStrs) {
        if (isDangerousUriString(b)) hrefRec.constVals.add(b);
      }
      rec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
      hrefRec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
    } else if (baseRec.prefixVals.size > 0 || baseParts.prefixes.length > 0) {
      for (const p of dedupeStrings([...Array.from(baseRec.prefixVals), ...baseParts.prefixes])) {
        rec.prefixVals.add(p);
        hrefRec.prefixVals.add(p);
      }
    } else {
      rec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
      hrefRec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
    }
  }
  for (const s of allStrs) {
    rec.constVals.add(s);
    rec.coercedVals.add(s);
    hrefRec.constVals.add(s);
  }
  for (const p of dedupeStrings([...Array.from(srcRec.prefixVals), ...parts.prefixes])) {
    rec.prefixVals.add(p);
    hrefRec.prefixVals.add(p);
  }
  if (
    srcRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW) ||
    srcRec.flags.has(OBJ_FLAG.NON_EXACT_STRING) ||
    srcRec.flags.has(OBJ_FLAG.HAS_UNRESOLVED_VALUE)
  ) {
    rec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
    hrefRec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
  }
  setPropOnTargetRec(rec, 'href', hrefRec);
  const spRec = createEmptyRec();
  for (const s of allStrs) {
    const qIdx = s.indexOf('?');
    if (qIdx >= 0) populateUrlSearchParamsFromStrings(spRec, [s.slice(qIdx + 1)], state);
  }
  if (spRec.objProps.size > 0) setPropOnTargetRec(rec, 'searchParams', spRec);
}

function isDeclaredInLexicalChain(scopeInfo, name) {
  let s = scopeInfo;
  while (s) {
    if (s.declared && s.declared.has(name)) return true;
    s = s.parent;
  }
  return false;
}

function markSawBlobUrl(state) {
  const root = getRootEvalState(state);
  if (!root) return;
  root.sawBlobUrl = true;
  if (root.bundleCtx && !root.bundleCtx.sawBlobUrl) {
    root.bundleCtx.sawBlobUrl = true;
    root.bundleCtx.sawBlobUrlFlipped = true;
  }
}

function isPureNativeBlobOrFileBindingRec(rec, expectedFlag) {
  if (!rec || !rec.flags.has(expectedFlag)) return false;
  return !(
    rec.flags.has(OBJ_FLAG.HAS_UNRESOLVED_VALUE) ||
    rec.flags.has(OBJ_FLAG.FOLD_OVERFLOW) ||
    rec.flags.has(OBJ_FLAG.CALLABLE_OVERFLOW) ||
    rec.flags.has(OBJ_FLAG.DYNAMIC_STRING) ||
    rec.flags.has(OBJ_FLAG.NON_EXACT_STRING) ||
    rec.fnNodes.length > 0 ||
    rec.classNodes.length > 0 ||
    rec.boundFnNodes.length > 0 ||
    rec.objProps.size > 0 ||
    rec.constVals.size > 0 ||
    rec.numVals.size > 0 ||
    rec.arrItems.length > 0 ||
    Boolean(rec.objOverflow) ||
    Boolean(rec.arrOverflow) ||
    rec.protoRefs.size > 0
  );
}

function isProvenNativeBlobCalleeNode(node, state, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 6) return false;
  if (node.type === 'ChainExpression') return isProvenNativeBlobCalleeNode(node.expression, state, depth + 1);
  if (node.type === 'Identifier') {
    const rec = getBindingRec(state, node.name);
    if (node.name === 'Blob' || node.name === 'File') {
      if (isGlobalCtorMutated(state, node.name)) return false;
      const expectedFlag = node.name === 'Blob' ? OBJ_FLAG.BLOB_CTOR : OBJ_FLAG.FILE_CTOR;
      if (!rec) {
        return !isDeclaredInLexicalChain(state && state.evalScopeInfo, node.name);
      }
      return isPureNativeBlobOrFileBindingRec(rec, expectedFlag);
    }
    const cands = expandAstCandidates(node, 0, state);
    if (cands.length === 0) return false;
    return cands.every((c) => c !== node && isProvenNativeBlobCalleeNode(c, state, depth + 1));
  }
  if (node.type === 'MemberExpression') {
    const props = extractMemberPropertyCandidates(node, state);
    if (props.length === 0 || props.some((p) => p !== 'Blob' && p !== 'File')) return false;
    if (!isProvenPureGlobalObjectNode(node.object, state, depth + 1)) return false;
    for (const p of props) {
      if (isGlobalCtorMutated(state, p)) return false;
    }
    const objRec = extractAstRhsRec(node.object, state, depth + 1);
    for (const p of props) {
      if (objRec && objRec.objProps && objRec.objProps.has(p)) {
        const expectedFlag = p === 'Blob' ? OBJ_FLAG.BLOB_CTOR : OBJ_FLAG.FILE_CTOR;
        if (!isPureNativeBlobOrFileBindingRec(objRec.objProps.get(p), expectedFlag)) return false;
      }
    }
    return true;
  }
  return false;
}

function populateNewBlobRec(rec, newNode, safeArgs, state, depth, calleeFlags = null) {
  markSawBlobUrl(state);
  rec.flags.add(OBJ_FLAG.BLOB_INSTANCE);
  if (!isProvenNativeBlobCalleeNode(newNode.callee, state, 0)) {
    rec.flags.add(OBJ_FLAG.EXECUTABLE_BLOB);
    return;
  }
  if (Array.isArray(newNode.arguments) && newNode.arguments.some((a) => a && a.type === 'SpreadElement')) {
    rec.flags.add(OBJ_FLAG.EXECUTABLE_BLOB);
    return;
  }
  const isBlobCtor = Boolean(
    (calleeFlags && calleeFlags.has(OBJ_FLAG.BLOB_CTOR)) ||
      (newNode.callee && newNode.callee.type === 'Identifier' && newNode.callee.name === 'Blob')
  );
  const isFileCtor = Boolean(
    (calleeFlags && calleeFlags.has(OBJ_FLAG.FILE_CTOR)) ||
      (newNode.callee && newNode.callee.type === 'Identifier' && newNode.callee.name === 'File')
  );
  if (isBlobCtor && isFileCtor) {
    rec.flags.add(OBJ_FLAG.EXECUTABLE_BLOB);
    return;
  }
  const optsArg = isFileCtor ? safeArgs[2] : safeArgs[1];
  if (!optsArg) {
    rec.flags.add(OBJ_FLAG.EXECUTABLE_BLOB);
    return;
  }
  const optsRec = extractAstRhsRec(optsArg, state, depth + 1);
  if (
    !optsRec ||
    optsRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW) ||
    optsRec.flags.has(OBJ_FLAG.HAS_UNRESOLVED_VALUE) ||
    optsRec.flags.has(OBJ_FLAG.HAS_DYNAMIC_KEY) ||
    Boolean(optsRec.objOverflow) ||
    hasMetaProp(optsRec, INTERNAL_SENTINEL_KEYS.PROXY_GET_TRAP)
  ) {
    rec.flags.add(OBJ_FLAG.EXECUTABLE_BLOB);
    return;
  }
  const typeRec = optsRec.objProps ? optsRec.objProps.get('type') : null;
  if (
    !typeRec ||
    typeRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW) ||
    typeRec.flags.has(OBJ_FLAG.NON_EXACT_STRING) ||
    typeRec.flags.has(OBJ_FLAG.HAS_UNRESOLVED_VALUE) ||
    typeRec.flags.has(OBJ_FLAG.DYNAMIC_STRING)
  ) {
    rec.flags.add(OBJ_FLAG.EXECUTABLE_BLOB);
    return;
  }
  const mimes = recToCoercibleStrings(typeRec);
  if (mimes.length === 0 || mimes.some((m) => !isSafeNonExecutableBlobMime(m))) {
    rec.flags.add(OBJ_FLAG.EXECUTABLE_BLOB);
  }
}

function resolveTypedArrayBpeFromFlags(flags) {
  if (flags.has(OBJ_FLAG.UINT8_ARRAY_CTOR)) return 1;
  if (flags.has(OBJ_FLAG.UINT16_ARRAY_CTOR)) return 2;
  if (flags.has(OBJ_FLAG.UINT32_ARRAY_CTOR)) return 4;
  if (flags.has(OBJ_FLAG.OTHER_TYPED_ARRAY_CTOR)) return -1;
  return 0;
}

function populateNewTypedArrayRec(rec, firstArg, bpe, state, depth) {
  rec.flags.add(OBJ_FLAG.BYTE_ARRAY);
  setMetaProp(rec, INTERNAL_SENTINEL_KEYS.TYPED_ARRAY_BPE, makeNumRec(bpe));
  if (bpe < 0) {
    rec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
    markFoldOverflow(state);
    return;
  }
  if (!firstArg) return;
  const items = evalStaticArrayItemRecs(firstArg, state, depth + 1);
  if (items) {
    rec.arrItems.push(...items.slice(0, MAX_ARR_ITEMS));
    if (items.length > MAX_ARR_ITEMS) {
      rec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
      markFoldOverflow(state);
    }
  }
  const byteOv = collectArrOverflowRec(firstArg, state, depth + 1);
  if (byteOv && !isRecEmpty(byteOv)) {
    mergeIntoOverflowSlot(rec, OVERFLOW_SLOT.ARR, byteOv, 0);
    rec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
  }
}

function populateNewWebUtilityRec(rec, newNode, calleeFlags, safeArgs, state, depth) {
  if (calleeFlags.has(OBJ_FLAG.TEXT_DECODER_CTOR)) {
    rec.flags.add(OBJ_FLAG.TEXT_DECODER);
    const encRec = safeArgs.length > 0 ? extractAstRhsRec(safeArgs[0], state, depth + 1) : makeStringRec('utf-8');
    setMetaProp(rec, INTERNAL_SENTINEL_KEYS.TEXT_DECODER_ENCODING, encRec);
  }
  if (calleeFlags.has(OBJ_FLAG.URL_CTOR)) populateNewUrlRec(rec, safeArgs, state, depth);
  if (calleeFlags.has(OBJ_FLAG.BLOB_CTOR) || calleeFlags.has(OBJ_FLAG.FILE_CTOR)) {
    populateNewBlobRec(rec, newNode, safeArgs, state, depth, calleeFlags);
  }
  if (calleeFlags.has(OBJ_FLAG.DOM_PARSER_CTOR)) rec.flags.add(OBJ_FLAG.DOM_EL);
  if (calleeFlags.has(OBJ_FLAG.URL_SEARCH_PARAMS_CTOR) && safeArgs[0]) {
    populateUrlSearchParamsFromStrings(rec, evalCoercibleStringCandidates(safeArgs[0], state, depth + 1), state);
    populateMapEntriesFromArg(rec, safeArgs[0], state, depth);
  }
}

function hasProxyHandlerOverflow(handlerRec, state, visited = null) {
  if (!handlerRec) return false;
  const seen = visited || new Set();
  if (seen.has(handlerRec)) return false;
  seen.add(handlerRec);
  if (handlerRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW) || Boolean(handlerRec.objOverflow && !isRecEmpty(handlerRec.objOverflow))) {
    return true;
  }
  if (state && handlerRec.protoRefs && handlerRec.protoRefs.size > 0) {
    for (const protoName of handlerRec.protoRefs) {
      if (hasProxyHandlerOverflow(getBindingRec(state, protoName), state, seen)) return true;
    }
  }
  return false;
}

function attachProxyHandlerTrapsFromRec(rec, handlerRec, handlerNode, state) {
  if (!handlerRec) return;
  if (handlerNode && handlerNode.type === 'Identifier') {
    const root = getRootEvalState(state);
    const modKey = (state && state.moduleKey) || (root && root.moduleKey) || null;
    const refKey = modKey ? `${modKey}\0${handlerNode.name}` : handlerNode.name;
    setMetaProp(rec, `${INTERNAL_SENTINEL_KEYS.PROXY_HANDLER_REF}${refKey}`, makeStringRec(handlerNode.name));
  }
  const setTrap = lookupDirectObjProp(handlerRec, 'set', state);
  const definePropTrap = lookupDirectObjProp(handlerRec, 'defineProperty', state);
  const getTrap = lookupDirectObjProp(handlerRec, 'get', state);
  const setProtoTrap = lookupDirectObjProp(handlerRec, 'setPrototypeOf', state);
  const applyTrap = lookupDirectObjProp(handlerRec, 'apply', state);
  const constructTrap = lookupDirectObjProp(handlerRec, 'construct', state);
  const anyTrapsRec = createEmptyRec();
  let sawAnyTrap = false;
  for (const trapName of ALL_PROXY_TRAP_NAMES) {
    const trapRec = lookupDirectObjProp(handlerRec, trapName, state);
    if (trapRec && !isRecEmpty(trapRec)) {
      mergeRecInto(anyTrapsRec, trapRec, 0);
      sawAnyTrap = true;
    }
  }
  if (sawAnyTrap) {
    setMetaProp(rec, INTERNAL_SENTINEL_KEYS.PROXY_ANY_TRAPS, anyTrapsRec);
    rec.flags.add(OBJ_FLAG.CALLABLE_OVERFLOW);
  }
  const handlerOverflow = hasProxyHandlerOverflow(handlerRec, state);
  const isUntrackedHandlerRef = !handlerNode || (handlerNode.type !== 'ObjectExpression' && handlerNode.type !== 'Identifier');
  if (isUntrackedHandlerRef || (handlerNode && handlerNode.type === 'Identifier')) {
    rec.flags.add(OBJ_FLAG.CALLABLE_OVERFLOW);
  }
  if (handlerOverflow || isUntrackedHandlerRef || (handlerNode && handlerNode.type === 'Identifier')) {
    const ovTrap = makeOverflowRec();
    ovTrap.flags.add(OBJ_FLAG.CALLABLE_OVERFLOW);
    if (setTrap && !isRecEmpty(setTrap)) mergeRecInto(ovTrap, setTrap, 0);
    if (definePropTrap && !isRecEmpty(definePropTrap)) mergeRecInto(ovTrap, definePropTrap, 0);
    if (handlerRec.objOverflow) mergeRecInto(ovTrap, handlerRec.objOverflow, 0);
    setMetaProp(rec, INTERNAL_SENTINEL_KEYS.PROXY_SET_TRAP, ovTrap);
    setMetaProp(rec, INTERNAL_SENTINEL_KEYS.PROXY_DEFINE_PROP_TRAP, ovTrap);
    rec.flags.add(OBJ_FLAG.CALLABLE_OVERFLOW);
  } else {
    if (setTrap && !isRecEmpty(setTrap)) {
      setMetaProp(rec, INTERNAL_SENTINEL_KEYS.PROXY_SET_TRAP, setTrap);
    }
    if (definePropTrap && !isRecEmpty(definePropTrap)) {
      setMetaProp(rec, INTERNAL_SENTINEL_KEYS.PROXY_DEFINE_PROP_TRAP, definePropTrap);
    }
  }
  if (setProtoTrap && !isRecEmpty(setProtoTrap)) {
    setMetaProp(rec, INTERNAL_SENTINEL_KEYS.PROXY_SET_PROTO_TRAP, setProtoTrap);
    rec.flags.add(OBJ_FLAG.CALLABLE_OVERFLOW);
  }
  if (getTrap && !isRecEmpty(getTrap)) {
    setMetaProp(rec, INTERNAL_SENTINEL_KEYS.PROXY_GET_TRAP, getTrap);
    rec.flags.add(OBJ_FLAG.CALLABLE_OVERFLOW);
  }
  if ((applyTrap && !isRecEmpty(applyTrap)) || (constructTrap && !isRecEmpty(constructTrap))) {
    rec.flags.add(OBJ_FLAG.CALLABLE_OVERFLOW);
    markFoldOverflow(state);
  }
}

function attachProxyHandlerTraps(rec, handlerNode, state, depth) {
  if (!handlerNode) return;
  const handlerRec = extractAstRhsRec(handlerNode, state, depth + 1);
  attachProxyHandlerTrapsFromRec(rec, handlerRec, handlerNode, state);
}

function serializeProxyTargetPath(targetNode, state) {
  if (!targetNode) return null;
  if (targetNode.type === 'Identifier') return targetNode.name;
  const pathInfo = extractContainerAccessPath(targetNode, state);
  if (!pathInfo || pathInfo.rootKind !== 'ident' || !pathInfo.rootName) return null;
  const segParts = [pathInfo.rootName];
  for (const seg of pathInfo.segments) {
    if (!seg || seg.props.length !== 1 || seg.idxs.length > 0) return pathInfo.rootName;
    segParts.push(seg.props[0]);
  }
  return segParts.join('\0');
}

function buildProxyRec(targetNode, targetRec, handlerNode, handlerRec, state, depth, outRec = null) {
  const rec = outRec || createEmptyRec();
  const resolvedTargetRec = targetRec || (targetNode ? extractAstRhsRec(targetNode, state, depth + 1) : null);
  if (resolvedTargetRec && !isRecEmpty(resolvedTargetRec)) {
    mergeRecInto(rec, resolvedTargetRec, 0);
    setMetaProp(rec, INTERNAL_SENTINEL_KEYS.PROXY_TARGET_REC, resolvedTargetRec);
  }
  const targetRefKey = serializeProxyTargetPath(targetNode, state);
  if (targetRefKey) {
    setMetaProp(rec, `${INTERNAL_SENTINEL_KEYS.PROXY_TARGET_REF}${targetRefKey}`, makeStringRec(targetRefKey));
  }
  if (handlerNode) attachProxyHandlerTraps(rec, handlerNode, state, depth);
  else if (handlerRec) attachProxyHandlerTrapsFromRec(rec, handlerRec, null, state);
  markProxyRecOverflow(rec, state);
  return rec;
}

function markProxyRecOverflow(rec, state) {
  rec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
  rec.flags.add(OBJ_FLAG.HAS_UNRESOLVED_VALUE);
  if (!rec.arrOverflow) rec.arrOverflow = makeOverflowRec();
  else rec.arrOverflow.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
  markFoldOverflow(state);
}

function populateNewMapOrTypedArrayRec(rec, newNode, state, depth) {
  const calleeFlags = collectObjectFlags(newNode.callee, state, 0);
  const safeArgs = Array.isArray(newNode.arguments) ? newNode.arguments : [];
  if (calleeFlags.has(OBJ_FLAG.MAP_CTOR)) {
    rec.flags.add(OBJ_FLAG.MAP_INSTANCE);
    populateMapEntriesFromArg(rec, safeArgs[0], state, depth);
  }
  if (calleeFlags.has(OBJ_FLAG.SET_CTOR)) rec.flags.add(OBJ_FLAG.SET_INSTANCE);
  const taBpe = resolveTypedArrayBpeFromFlags(calleeFlags);
  if (taBpe !== 0) populateNewTypedArrayRec(rec, safeArgs[0], taBpe, state, depth);
  populateNewWebUtilityRec(rec, newNode, calleeFlags, safeArgs, state, depth);
  if (calleeFlags.has(OBJ_FLAG.ERROR_CTOR) && safeArgs[0]) {
    setPropOnTargetRec(rec, 'message', extractAstRhsRec(safeArgs[0], state, depth + 1));
  }
  if (calleeFlags.has(OBJ_FLAG.PROXY_CTOR)) {
    buildProxyRec(safeArgs[0] || null, null, safeArgs[1] || null, null, state, depth, rec);
  }
  if (calleeFlags.has(OBJ_FLAG.PROMISE_CTOR) && safeArgs[0]) {
    mergeRecInto(rec, evalPromiseExecutorRec(safeArgs[0], state, depth + 1, newNode), 0);
  }
  populateClassInstanceFromNew(rec, newNode, safeArgs, state, depth);
}

function populateArrayMethodCallRec(rec, cc, props, safeArgs, state, depth) {
  if (props.some((p) => p === 'at' || p === 'pop' || p === 'shift' || p === 'find' || p === 'findLast')) {
    const baseArrays = evalStaticArrayCandidates(cc.object, state, depth + 1);
    const argRecs = expandCallArgRecsBestEffort(safeArgs, state, depth + 1);
    const arrOv = collectArrOverflowRec(cc.object, state, depth + 1);
    for (const prop of props) {
      if (prop === 'at' || prop === 'pop' || prop === 'shift' || prop === 'find' || prop === 'findLast') {
        mergeRecInto(rec, evalArrayElementSelectRec(prop, baseArrays, argRecs, arrOv, state), 0);
      }
    }
  }
  if (!props.includes('reduce') && !props.includes('reduceRight')) return;
  const baseArrays = evalStaticArrayCandidates(cc.object, state, depth + 1);
  if (baseArrays.length === 0) return;
  const arrOv = collectArrOverflowRec(cc.object, state, depth + 1);
  const hasOverflow = Boolean(
    collectObjectFlags(cc.object, state, depth + 1).has(OBJ_FLAG.FOLD_OVERFLOW) ||
      hasArrayCandidateOverflow(baseArrays, arrOv)
  );
  if (props.includes('reduce')) mergeRecInto(rec, evalArrayReduceRec(baseArrays, safeArgs, state, depth + 1, { rightToLeft: false, hasOverflow }), 0);
  if (props.includes('reduceRight')) mergeRecInto(rec, evalArrayReduceRec(baseArrays, safeArgs, state, depth + 1, { rightToLeft: true, hasOverflow }), 0);
}

function resolveMapKeyCandidates(keyArg, state, depth) {
  const keys = recToCoercibleStrings(extractAstRhsRec(keyArg, state, depth + 1));
  if (keys.length > 0) return keys;
  const cand = keyArg ? expandAstCandidates(keyArg, 0, state)[0] || keyArg : null;
  if (cand && cand.type === 'Identifier') return [`${INTERNAL_SENTINEL_KEYS.WEAK_MAP_IDENT_PREFIX}${cand.name}`, INTERNAL_SENTINEL_KEYS.WEAK_MAP_ANY];
  return [INTERNAL_SENTINEL_KEYS.WEAK_MAP_ANY];
}

function applyMapSetToRec(rec, recvRec, safeArgs, state, depth) {
  if (!recvRec.flags.has(OBJ_FLAG.MAP_INSTANCE)) return;
  const nextMapRec = cloneRec(recvRec, 0);
  const keyRec = safeArgs[0] ? extractAstRhsRec(safeArgs[0], state, depth + 1) : null;
  if (
    !keyRec ||
    keyRec.numVals.size > 0 ||
    keyRec.flags.has(OBJ_FLAG.HAS_NON_STR_NUM_PRIMITIVE) ||
    keyRec.flags.has(OBJ_FLAG.HAS_UNRESOLVED_VALUE) ||
    recHasNonPrimitiveBranch(keyRec)
  ) {
    nextMapRec.flags.add(OBJ_FLAG.HAS_NON_STR_NUM_PRIMITIVE);
  }
  const valRec = extractAstRhsRec(safeArgs[1], state, depth + 1);
  for (const k of resolveMapKeyCandidates(safeArgs[0], state, depth)) {
    if (isInternalMetaKey(k)) setMetaProp(nextMapRec, k, valRec);
    else setPropOnTargetRec(nextMapRec, k, valRec);
  }
  mergeRecInto(rec, nextMapRec, 0);
}

function applyMapGetToRec(rec, recvRec, keyArg, state, depth) {
  if (!recvRec.flags.has(OBJ_FLAG.MAP_INSTANCE)) return;
  if (
    recvRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW) ||
    recvRec.flags.has(OBJ_FLAG.HAS_DYNAMIC_KEY) ||
    (recvRec.objOverflow && !isRecEmpty(recvRec.objOverflow))
  ) {
    rec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
    markFoldOverflow(state);
  }
  if (recvRec.flags.has(OBJ_FLAG.MAP_ORDER_MUTATED)) rec.coercedVals.add('undefined');
  const keyRec = extractAstRhsRec(keyArg, state, depth + 1);
  if (keyRec && keyRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW)) {
    rec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
    markFoldOverflow(state);
  }
  const anyEntry = getMetaProp(recvRec, INTERNAL_SENTINEL_KEYS.WEAK_MAP_ANY);
  if (anyEntry) {
    mergeRecInto(rec, anyEntry, 0);
    if (isRecEmpty(anyEntry)) {
      rec.flags.add(OBJ_FLAG.NON_EXACT_STRING);
      rec.flags.add(OBJ_FLAG.HAS_UNRESOLVED_VALUE);
    }
  }
  if (recvRec.objOverflow && !isRecEmpty(recvRec.objOverflow)) mergeRecInto(rec, recvRec.objOverflow, 0);
  if (
    keyRec &&
    (keyRec.flags.has(OBJ_FLAG.NON_EXACT_STRING) || keyRec.flags.has(OBJ_FLAG.HAS_UNRESOLVED_VALUE))
  ) {
    for (const entry of recvRec.objProps.values()) mergeRecInto(rec, entry, 0);
    return;
  }
  for (const k of resolveMapKeyCandidates(keyArg, state, depth)) {
    const entry = isInternalMetaKey(k) ? getMetaProp(recvRec, k) : recvRec.objProps.get(k);
    if (entry) mergeRecInto(rec, entry, 0);
  }
}

function populatePromiseWithResolversRec(rec, callNode, state) {
  const channelId = makeOwnedChannelId('wr', callNode, state);
  setPropOnTargetRec(rec, 'promise', makeDeferredPromiseRec(channelId));
  setPropOnTargetRec(rec, 'resolve', makeDeferredSettlerRec(channelId));
  setPropOnTargetRec(rec, 'reject', makeDeferredSettlerRec(channelId));
}

function unwrapPromiseCombinatorItem(item, state, depth) {
  const resolved = resolveDeferredRec(item, state);
  const copy = resolved ? cloneRec(resolved, 0) : createEmptyRec();
  if (copy.objProps.has('then')) {
    populateAwaitThenableRec(copy, state, depth + 1);
  }
  return copy;
}

function makeSettledOutcomeRec(item) {
  const settled = createEmptyRec();
  setPropOnTargetRec(settled, 'value', item);
  setPropOnTargetRec(settled, 'reason', item);
  return settled;
}

function populatePromiseAllSettledItems(rec, items, state) {
  for (let i = 0; i < items.length; i += 1) {
    const settled = makeSettledOutcomeRec(items[i]);
    if (i < MAX_ARR_ITEMS) {
      rec.arrItems.push(settled);
    } else {
      rec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
      markFoldOverflow(state);
      mergeIntoOverflowSlot(rec, OVERFLOW_SLOT.ARR, settled, 0);
    }
  }
}

function populatePromiseCombinatorCall(rec, props, safeArgs, state, depth) {
  const argRec = extractAstRhsRec(safeArgs[0], state, depth + 1);
  const arrOv = collectArrOverflowRec(safeArgs[0], state, depth + 1);
  const items = evalStaticArrayItemRecs(safeArgs[0], state, depth + 1);
  const hasOv = Boolean(
    (argRec && argRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW)) ||
      (arrOv && !isRecEmpty(arrOv)) ||
      (Array.isArray(items) && (items.length > MAX_ARR_ITEMS || items.some((it) => it && it.flags.has(OBJ_FLAG.FOLD_OVERFLOW))))
  );
  if (items === null) {
    markFoldOverflow(state);
    rec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
    const fallback = makeOverflowRec();
    if (argRec) mergeRecInto(fallback, unwrapPromiseCombinatorItem(argRec, state, depth), 0);
    if (arrOv) mergeRecInto(fallback, unwrapPromiseCombinatorItem(arrOv, state, depth), 0);
    if (props.includes('all')) {
      mergeRecInto(rec, fallback, 0);
      mergeIntoOverflowSlot(rec, OVERFLOW_SLOT.ARR, fallback, 0);
    }
    if (props.includes('allSettled')) {
      const settled = makeSettledOutcomeRec(fallback);
      rec.arrItems.push(settled);
      mergeIntoOverflowSlot(rec, OVERFLOW_SLOT.ARR, settled, 0);
    }
    if (props.includes('race') || props.includes('any')) {
      mergeRecInto(rec, fallback, 0);
    }
    return;
  }
  const unwrapped = items.map((it) => unwrapPromiseCombinatorItem(it, state, depth));
  if (hasOv) {
    markFoldOverflow(state);
    rec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
  }
  if (props.includes('all')) {
    rec.arrItems.push(...unwrapped.slice(0, MAX_ARR_ITEMS));
    if (hasOv) {
      const ovItem = arrOv && !isRecEmpty(arrOv) ? unwrapPromiseCombinatorItem(arrOv, state, depth) : makeOverflowRec();
      mergeIntoOverflowSlot(rec, OVERFLOW_SLOT.ARR, ovItem, 0);
    }
  }
  if (props.includes('allSettled')) {
    populatePromiseAllSettledItems(rec, unwrapped, state);
    if (hasOv) {
      const ovItem = arrOv && !isRecEmpty(arrOv) ? unwrapPromiseCombinatorItem(arrOv, state, depth) : makeOverflowRec();
      mergeIntoOverflowSlot(rec, OVERFLOW_SLOT.ARR, makeSettledOutcomeRec(ovItem), 0);
    }
  }
  if (props.includes('race') || props.includes('any')) {
    for (const item of unwrapped) mergeRecInto(rec, item, 0);
    if (hasOv) {
      const ovItem = arrOv && !isRecEmpty(arrOv) ? unwrapPromiseCombinatorItem(arrOv, state, depth) : makeOverflowRec();
      mergeRecInto(rec, ovItem, 0);
    }
  }
}

function populatePromiseStaticCallRec(rec, props, safeArgs, state, depth, callNode = null) {
  rec.flags.add(OBJ_FLAG.PROMISE_INSTANCE);
  if (props.includes('withResolvers')) populatePromiseWithResolversRec(rec, callNode, state);
  if (safeArgs.length === 0) return;
  if (props.includes('try')) {
    mergeRecInto(rec, evalUserCallCombinedRec(safeArgs[0], safeArgs.slice(1), state, depth + 1, null), 0);
  }
  if (props.includes('resolve') || props.includes('reject')) {
    mergeRecInto(rec, extractAstRhsRec(safeArgs[0], state, depth + 1), 0);
  }
  if (props.some((p) => p === 'all' || p === 'allSettled' || p === 'race' || p === 'any')) {
    populatePromiseCombinatorCall(rec, props, safeArgs, state, depth);
  }
}

function evalPromiseHandlerCallback(cbNode, recvRec, rec, state, depth) {
  if (!cbNode) return false;
  const { fnNodes, boundFns, overflow } = resolveUserCallTargets(cbNode, state, depth + 1);
  if (overflow) {
    rec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
    markFoldOverflow(state);
  }
  if (fnNodes.length === 0 && boundFns.length === 0) return overflow;
  for (const fnNode of fnNodes) {
    mergeRecInto(rec, evalUserFnCallReturnRec(fnNode, [recvRec], state, depth + 1), 0);
  }
  for (const bf of boundFns) {
    mergeRecInto(rec, evalUserFnCallReturnRec(bf.fnNode, bf.args.concat([recvRec]), state, depth + 1, null, bf.boundThisRec || null), 0);
  }
  return true;
}

function populatePromiseThenCallRec(rec, recvRec, props, safeArgs, state, depth) {
  rec.flags.add(OBJ_FLAG.PROMISE_INSTANCE);
  const effectiveRecv = resolveDeferredRec(recvRec, state);
  if (props.includes('finally')) {
    mergeRecInto(rec, effectiveRecv, 0);
    return;
  }
  const invokedFirst = evalPromiseHandlerCallback(safeArgs[0], effectiveRecv, rec, state, depth);
  if (props.includes('then')) evalPromiseHandlerCallback(safeArgs[1], effectiveRecv, rec, state, depth);
  if (props.includes('catch') || !invokedFirst) {
    mergeRecInto(rec, effectiveRecv, 0);
  }
}

function addProtoRefsFromNode(node, targetRec, state) {
  if (!node || !targetRec) return;
  for (const c of expandAstCandidates(node, 0, state)) {
    if (c.type === 'Identifier' && targetRec.protoRefs.size < 8) targetRec.protoRefs.add(c.name);
  }
}

function populateReflectGetHelperFlags(rec, safeArgs, state, depth, includeObjProps = false) {
  if (safeArgs.length < 2) return;
  const targetFlags = collectObjectFlags(safeArgs[0], state, depth + 1);
  const keys = evalCoercibleStringCandidates(safeArgs[1], state, depth + 1, { includeNumbers: true });
  if (targetFlags.has(OBJ_FLAG.GLOBAL)) {
    for (const key of keys) {
      populateGlobalDestructKey(key, rec);
      if (key === 'frameElement') rec.flags.add(OBJ_FLAG.DOM_EL);
      if (GLOBAL_PRODUCER_PROPS.has(key)) rec.flags.add(OBJ_FLAG.GLOBAL);
    }
  }
  const isDocOrEl = targetFlags.has(OBJ_FLAG.DOCUMENT) || targetFlags.has(OBJ_FLAG.DOM_EL);
  if (isDocOrEl || targetFlags.has(OBJ_FLAG.DOM_EVENT)) {
    for (const key of keys) {
      if (key === 'location') rec.flags.add(OBJ_FLAG.LOCATION);
      if (DOM_EL_PRODUCER_PROPS.has(key)) rec.flags.add(OBJ_FLAG.DOM_EL);
      if (DOM_EL_LIST_PRODUCER_PROPS.has(key)) rec.flags.add(OBJ_FLAG.DOM_EL_LIST);
      if (GLOBAL_PRODUCER_PROPS.has(key)) rec.flags.add(OBJ_FLAG.GLOBAL);
      if (key === 'ownerDocument' || key === 'contentDocument' || key === 'implementation') {
        rec.flags.add(OBJ_FLAG.DOCUMENT);
      }
    }
  }
  if (targetFlags.has(OBJ_FLAG.DOM_EL_LIST)) {
    rec.flags.add(OBJ_FLAG.DOM_EL);
  }
  if (targetFlags.has(OBJ_FLAG.NAVIGATOR) && keys.includes('serviceWorker')) {
    rec.flags.add(OBJ_FLAG.SERVICE_WORKER);
  }
  if (keys.includes('prototype')) {
    addProtoFlagsFromBase(targetFlags, rec.flags);
  }
  if (keys.includes('__proto__')) {
    collectGetPrototypeOfFlags(safeArgs[0], state, rec.flags, depth + 1);
  }
  if (targetFlags.has(OBJ_FLAG.URL_CTOR) && keys.includes('createObjectURL')) {
    markSawBlobUrl(state);
    rec.specialTags.add(`${TAG_PREFIX.URL}createObjectURL`);
  }
  for (const [flag, methods, prefix] of FLAG_MEMBER_TAG_RULES) {
    if (!targetFlags.has(flag)) continue;
    for (const key of keys) {
      if (methods.has(key)) rec.specialTags.add(`${prefix}${key}`);
    }
  }
  if (safeArgs.length >= 3) {
    rec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
    rec.flags.add(OBJ_FLAG.CALLABLE_OVERFLOW);
    markFoldOverflow(state);
  }
  if (includeObjProps && depth <= 6) {
    const targetRec = extractAstRhsRec(safeArgs[0], state, depth + 1);
    if (targetRec) {
      if (keys.length === 0) {
        rec.flags.add(OBJ_FLAG.HAS_UNRESOLVED_VALUE);
        rec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
        markFoldOverflow(state);
        for (const [pk, pv] of targetRec.objProps.entries()) {
          if (!isPreservedInternalPropKey(pk)) mergeRecInto(rec, pv, 0);
        }
        if (targetRec.objOverflow) mergeRecInto(rec, targetRec.objOverflow, 0);
        for (const it of targetRec.arrItems) mergeRecInto(rec, it, 0);
        if (targetRec.arrOverflow) mergeRecInto(rec, targetRec.arrOverflow, 0);
      } else {
        for (const key of keys) {
          if (targetRec.objProps.size > 0) {
            const propRec = lookupDirectObjProp(targetRec, key, state);
            if (propRec) mergeRecInto(rec, propRec, 0);
          }
          if (CANONICAL_ARRAY_INDEX_RE.test(key) && targetRec.arrItems.length > 0) {
            const idx = Number(key);
            if (idx < targetRec.arrItems.length && targetRec.arrItems[idx]) {
              mergeRecInto(rec, targetRec.arrItems[idx], 0);
            } else if (targetRec.arrOverflow && !isRecEmpty(targetRec.arrOverflow)) {
              mergeRecInto(rec, targetRec.arrOverflow, 0);
            }
          }
        }
      }
    }
  }
}

function applyGroupByItem(rec, item, idx, targets, state, depth, isMap = false) {
  const keyRec = createEmptyRec();
  const numRec = makeNumRec(idx);
  for (const fnNode of targets.fnNodes) {
    mergeRecInto(keyRec, evalUserFnCallReturnRec(fnNode, [item, numRec], state, depth + 1), 0);
  }
  for (const bf of targets.boundFns) {
    mergeRecInto(keyRec, evalUserFnCallReturnRec(bf.fnNode, bf.args.concat([item, numRec]), state, depth + 1, null, bf.boundThisRec || null), 0);
  }
  const groupKeys = recToCoercibleStrings(keyRec);
  const keyOverflow = Boolean(targets.overflow || groupKeys.length === 0 || hasRecOverflowOrNonExactIndex(keyRec));
  if (keyOverflow) {
    rec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
    markFoldOverflow(state);
  }
  const keysToSet = groupKeys.length > 0 ? groupKeys : [INTERNAL_SENTINEL_KEYS.WEAK_MAP_ANY];
  for (const gk of keysToSet) {
    const isMeta = isInternalMetaKey(gk);
    const bucket = (isMeta ? getMetaProp(rec, gk) : rec.objProps.get(gk)) || createEmptyRec();
    if (bucket.arrItems.length < MAX_ARR_ITEMS) bucket.arrItems.push(cloneRec(item, 0));
    else {
      bucket.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
      rec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
      markFoldOverflow(state);
      mergeIntoOverflowSlot(bucket, OVERFLOW_SLOT.ARR, item, 0);
    }
    if (keyOverflow) {
      bucket.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
      mergeIntoOverflowSlot(bucket, OVERFLOW_SLOT.ARR, item, 0);
    }
    if (isMeta) setMetaProp(rec, gk, bucket);
    else setPropOnTargetRec(rec, gk, bucket);
    if (!isMap && keyOverflow) {
      mergeIntoOverflowSlot(rec, OVERFLOW_SLOT.OBJ, bucket, 0);
    }
  }
}

function populateGroupByRec(rec, safeArgs, isMap, state, depth) {
  if (safeArgs.length < 2) return;
  if (isMap) rec.flags.add(OBJ_FLAG.MAP_INSTANCE);
  const srcRec = extractAstRhsRec(safeArgs[0], state, depth + 1);
  const arrOv = collectArrOverflowRec(safeArgs[0], state, depth + 1);
  const items = evalStaticArrayItemRecs(safeArgs[0], state, depth + 1);
  const srcHasOv = Boolean(
    (srcRec && (srcRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW) || srcRec.flags.has(OBJ_FLAG.HAS_UNRESOLVED_VALUE))) ||
      (arrOv && !isRecEmpty(arrOv))
  );
  if (!items || (items.length === 0 && srcHasOv)) {
    rec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
    markFoldOverflow(state);
    const ov = makeOverflowRec();
    if (arrOv) mergeIntoOverflowSlot(ov, OVERFLOW_SLOT.ARR, arrOv, 0);
    mergeIntoOverflowSlot(rec, OVERFLOW_SLOT.OBJ, ov, 0);
    setMetaProp(rec, INTERNAL_SENTINEL_KEYS.WEAK_MAP_ANY, ov);
    return;
  }
  if (items.length === 0) return;
  if (items.length > MAX_ARR_ITEMS || srcHasOv) {
    rec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
    markFoldOverflow(state);
    const ovBucket = createEmptyRec();
    ovBucket.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
    if (arrOv) mergeIntoOverflowSlot(ovBucket, OVERFLOW_SLOT.ARR, arrOv, 0);
    for (let i = MAX_ARR_ITEMS; i < items.length; i += 1) {
      mergeIntoOverflowSlot(ovBucket, OVERFLOW_SLOT.ARR, items[i], 0);
    }
    mergeIntoOverflowSlot(rec, OVERFLOW_SLOT.OBJ, ovBucket, 0);
    if (isMap) setMetaProp(rec, INTERNAL_SENTINEL_KEYS.WEAK_MAP_ANY, ovBucket);
  }
  const targets = resolveUserCallTargets(safeArgs[1], state, depth + 1);
  if (targets.overflow) {
    rec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
    rec.flags.add(OBJ_FLAG.CALLABLE_OVERFLOW);
    markFoldOverflow(state);
    const overflowBucket = createEmptyRec();
    overflowBucket.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
    for (let i = 0; i < items.length && i < MAX_ARR_ITEMS; i += 1) {
      overflowBucket.arrItems.push(cloneRec(items[i], 0));
      mergeIntoOverflowSlot(overflowBucket, OVERFLOW_SLOT.ARR, items[i], 0);
    }
    mergeIntoOverflowSlot(rec, OVERFLOW_SLOT.OBJ, overflowBucket, 0);
  }
  for (let i = 0; i < items.length && i < MAX_ARR_ITEMS; i += 1) {
    applyGroupByItem(rec, items[i], i, targets, state, depth, isMap);
  }
}

function markDangerousBlobUrlFromBlobRec(rec, blobRec, state = null) {
  markSawBlobUrl(state);
  const isProvenSafeBlob = Boolean(
    blobRec &&
      blobRec.flags.has(OBJ_FLAG.BLOB_INSTANCE) &&
      !blobRec.flags.has(OBJ_FLAG.EXECUTABLE_BLOB) &&
      !blobRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW)
  );
  if (!isProvenSafeBlob) rec.flags.add(OBJ_FLAG.DANGEROUS_BLOB_URL);
}

function populateUrlStaticHelperRec(rec, props, safeArgs, state, depth) {
  if (props.includes('parse')) {
    populateNewUrlRec(rec, safeArgs, state, depth);
  }
  if (!props.includes('createObjectURL')) return;
  markSawBlobUrl(state);
  const blobRec = safeArgs[0] ? extractAstRhsRec(safeArgs[0], state, depth + 1) : null;
  markDangerousBlobUrlFromBlobRec(rec, blobRec, state);
}

function hasCreateObjectUrlTag(node, state, depth) {
  const tags = resolveAstSpecialFnTags(node, state, depth + 1);
  if (tags.includes(`${TAG_PREFIX.URL}createObjectURL`)) return true;
  return resolveAstBoundCalls(node, state, depth + 1).some((bc) => bc.tag === `${TAG_PREFIX.URL}createObjectURL`);
}

function resolveIndirectCreateObjectUrlArg(callNode, safeArgs, state, depth) {
  const callee = callNode.callee;
  if (!callee) return { matched: false, blobRec: null };
  const bcs = resolveAstBoundCalls(callee, state, depth + 1);
  const metaBc = bcs.find(
    (bc) =>
      (bc.tag === SPECIAL_TAG.META_CALL || bc.tag === SPECIAL_TAG.META_APPLY) &&
      ((bc.thisArg && bc.thisArg.specialTags.has(`${TAG_PREFIX.URL}createObjectURL`)) ||
        (bc.thisNode && hasCreateObjectUrlTag(bc.thisNode, state, depth + 1)))
  );
  if (metaBc) {
    if (metaBc.tag === SPECIAL_TAG.META_APPLY) {
      const arrNode = safeArgs[1] || (metaBc.argNodes && metaBc.argNodes[1]);
      const items = arrNode ? evalStaticArrayItemRecs(arrNode, state, depth + 1) : null;
      return { matched: true, blobRec: items && items[0] ? items[0] : null };
    }
    const blobNode = metaBc.args.length >= 2 ? null : (metaBc.args.length === 1 ? safeArgs[0] : safeArgs[1]);
    const blobRec = metaBc.args.length >= 2 ? metaBc.args[1] : blobNode ? extractAstRhsRec(blobNode, state, depth + 1) : null;
    return { matched: true, blobRec };
  }
  if (hasCreateObjectUrlTag(callee, state, depth)) {
    const bound = bcs.find((bc) => bc.tag === `${TAG_PREFIX.URL}createObjectURL`);
    const blobRec = bound && bound.args.length > 0 ? bound.args[0] : safeArgs[0] ? extractAstRhsRec(safeArgs[0], state, depth + 1) : null;
    return { matched: true, blobRec };
  }
  const calleeTags = resolveAstSpecialFnTags(callee, state, depth + 1);
  if (calleeTags.includes(`${TAG_PREFIX.REFLECT}apply`) && safeArgs[0] && hasCreateObjectUrlTag(safeArgs[0], state, depth)) {
    const argItems = safeArgs[2] ? evalStaticArrayItemRecs(safeArgs[2], state, depth + 1) : null;
    return { matched: true, blobRec: argItems && argItems[0] ? argItems[0] : null };
  }
  if (callee.type === 'MemberExpression') {
    const props = extractMemberPropertyCandidates(callee, state);
    if ((props.includes('call') || props.includes('apply')) && hasCreateObjectUrlTag(callee.object, state, depth)) {
      if (props.includes('apply')) {
        const argItems = safeArgs[1] ? evalStaticArrayItemRecs(safeArgs[1], state, depth + 1) : null;
        return { matched: true, blobRec: argItems && argItems[0] ? argItems[0] : null };
      }
      return { matched: true, blobRec: safeArgs[1] ? extractAstRhsRec(safeArgs[1], state, depth + 1) : null };
    }
  }
  return { matched: false, blobRec: null };
}

function populateObjectStaticHelperRec(rec, props, safeArgs, objFlags, state, depth) {
  if (props.includes('getPrototypeOf') && safeArgs[0] && (objFlags.has(OBJ_FLAG.OBJECT) || objFlags.has(OBJ_FLAG.REFLECT))) {
    collectGetPrototypeOfFlags(safeArgs[0], state, rec.flags, depth);
    const argRec = extractAstRhsRec(safeArgs[0], state, depth + 1);
    for (const protoName of argRec.protoRefs) {
      const pr = getBindingRec(state, protoName);
      if (pr) mergeRecInto(rec, pr, 0);
    }
  }
  if (props.includes('create') && safeArgs.length > 0 && objFlags.has(OBJ_FLAG.OBJECT)) {
    const protoRec = extractAstRhsRec(safeArgs[0], state, depth + 1);
    for (const f of protoRec.flags) rec.flags.add(f);
    if (protoRec.objOverflow) mergeIntoOverflowSlot(rec, OVERFLOW_SLOT.OBJ, protoRec.objOverflow, 0);
    addProtoRefsFromNode(safeArgs[0], rec, state);
    if (safeArgs.length >= 2 && safeArgs[1]) applyMultiDefinePropsToLeaf(rec, safeArgs[1], state);
  }
  if (props.includes('getOwnPropertyDescriptor') && safeArgs.length >= 2 && (objFlags.has(OBJ_FLAG.OBJECT) || objFlags.has(OBJ_FLAG.REFLECT))) {
    const descTargetFlags = collectObjectFlags(safeArgs[0], state, depth + 1);
    const descKeys = evalCoercibleStringCandidates(safeArgs[1], state, depth + 1);
    const valRec = createEmptyRec();
    for (const k of descKeys) {
      populateNamespaceDestructKey(k, descTargetFlags, valRec);
      if (descTargetFlags.has(OBJ_FLAG.URL_CTOR) && k === 'createObjectURL') {
        valRec.specialTags.add(`${TAG_PREFIX.URL}createObjectURL`);
      }
      if (k === 'buffer' && (descTargetFlags.has(OBJ_FLAG.TYPED_ARRAY_PROTO) || descTargetFlags.has(OBJ_FLAG.BYTE_ARRAY))) {
        const getRec = createEmptyRec();
        getRec.specialTags.add(SPECIAL_TAG.TYPED_ARRAY_BUFFER_GETTER);
        setPropOnTargetRec(rec, 'get', getRec);
      }
    }
    if (!isRecEmpty(valRec)) setPropOnTargetRec(rec, 'value', valRec);
  }
  if (props.includes('setPrototypeOf') && safeArgs.length >= 2 && objFlags.has(OBJ_FLAG.OBJECT)) {
    mergeRecInto(rec, extractAstRhsRec(safeArgs[0], state, depth + 1), 0);
    mergeRecInto(rec, extractAstRhsRec(safeArgs[1], state, depth + 1), 0);
    addProtoRefsFromNode(safeArgs[1], rec, state);
  }
}

function populateReflectConstructHelperRec(rec, safeArgs, state, depth) {
  const ctorFlags = collectObjectFlags(safeArgs[0], state, depth + 1);
  for (const [ctorFlag, instFlag] of CTOR_FLAG_TO_INSTANCE_FLAG) {
    if (ctorFlags.has(ctorFlag)) rec.flags.add(instFlag);
  }
  const argRecs = safeArgs[1] ? evalStaticArrayItemRecs(safeArgs[1], state, depth + 1) || [] : [];
  if (ctorFlags.has(OBJ_FLAG.BLOB_CTOR) || ctorFlags.has(OBJ_FLAG.FILE_CTOR)) {
    markSawBlobUrl(state);
    rec.flags.add(OBJ_FLAG.BLOB_INSTANCE);
    rec.flags.add(OBJ_FLAG.EXECUTABLE_BLOB);
  }
  if (ctorFlags.has(OBJ_FLAG.URL_CTOR)) {
    const urlArgNodes = safeArgs[1] && safeArgs[1].type === 'ArrayExpression' ? safeArgs[1].elements || [] : [];
    if (urlArgNodes.length > 0) {
      populateNewUrlRec(rec, urlArgNodes, state, depth);
    } else {
      rec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
      markFoldOverflow(state);
    }
  }
  if (ctorFlags.has(OBJ_FLAG.PROMISE_CTOR)) {
    const pArgNodes = safeArgs[1] && safeArgs[1].type === 'ArrayExpression' ? safeArgs[1].elements || [] : [];
    if (pArgNodes[0]) {
      mergeRecInto(rec, evalPromiseExecutorRec(pArgNodes[0], state, depth + 1, safeArgs[0]), 0);
    } else {
      rec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
      markFoldOverflow(state);
    }
  }
  if (ctorFlags.has(OBJ_FLAG.PROXY_CTOR)) {
    let targetNode = null;
    let handlerNode = null;
    if (safeArgs[1]) {
      for (const c of expandAstCandidates(safeArgs[1], 0, state)) {
        if (c && c.type === 'ArrayExpression' && Array.isArray(c.elements)) {
          if (!targetNode && c.elements[0]) targetNode = c.elements[0];
          if (!handlerNode && c.elements[1]) handlerNode = c.elements[1];
        }
      }
    }
    buildProxyRec(targetNode, argRecs[0] || null, handlerNode, argRecs[1] || null, state, depth, rec);
  }
  const clsRec = extractAstRhsRec(safeArgs[0], state, depth + 1);
  if (clsRec && (clsRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW) || clsRec.flags.has(OBJ_FLAG.CALLABLE_OVERFLOW))) {
    rec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
    if (clsRec.flags.has(OBJ_FLAG.CALLABLE_OVERFLOW)) rec.flags.add(OBJ_FLAG.CALLABLE_OVERFLOW);
    markFoldOverflow(state);
  }
  for (const clsNode of clsRec.classNodes) {
    mergeRecInto(rec, evalClassInstanceRec(clsNode, argRecs, state, depth + 1), 0);
  }
}

function populateSpecialStaticHelperCallRec(rec, cc, props, safeArgs, state, depth, callNode = null) {
  const objFlags = collectObjectFlags(cc.object, state, depth + 1);
  if (props.includes('get') && objFlags.has(OBJ_FLAG.REFLECT)) {
    populateReflectGetHelperFlags(rec, safeArgs, state, depth, true);
  }
  if (props.includes('construct') && objFlags.has(OBJ_FLAG.REFLECT) && safeArgs[0]) {
    populateReflectConstructHelperRec(rec, safeArgs, state, depth);
  }
  if (objFlags.has(OBJ_FLAG.URL_CTOR)) populateUrlStaticHelperRec(rec, props, safeArgs, state, depth);
  if (props.includes('groupBy') && (objFlags.has(OBJ_FLAG.OBJECT) || objFlags.has(OBJ_FLAG.MAP_CTOR))) {
    populateGroupByRec(rec, safeArgs, objFlags.has(OBJ_FLAG.MAP_CTOR), state, depth);
  }
  populateObjectStaticHelperRec(rec, props, safeArgs, objFlags, state, depth);
  if (props.includes('revocable') && objFlags.has(OBJ_FLAG.PROXY_CTOR)) {
    const proxyRec = buildProxyRec(safeArgs[0] || null, null, safeArgs[1] || null, null, state, depth, makeOverflowRec());
    setPropOnTargetRec(rec, 'proxy', proxyRec);
  }
  if (objFlags.has(OBJ_FLAG.PROMISE_CTOR)) {
    populatePromiseStaticCallRec(rec, props, safeArgs, state, depth, callNode);
  }
}

function populateMapSetCallRec(rec, cc, props, safeArgs, state, depth, callNode = null) {
  const recvRec = extractAstRhsRec(cc.object, state, depth + 1);
  if (props.includes('set') || props.includes('add')) {
    if (cc.object && cc.object.type === 'Identifier') {
      setMetaProp(rec, `${INTERNAL_SENTINEL_KEYS.CONTAINER_ALIAS_REF}${cc.object.name}`, makeStringRec(cc.object.name));
    }
    if (recvRec && recvRec.metaProps) {
      for (const [k, v] of recvRec.metaProps.entries()) {
        if (typeof k === 'string' && k.startsWith(INTERNAL_SENTINEL_KEYS.CONTAINER_ALIAS_REF)) {
          setMetaProp(rec, k, v);
        }
      }
    }
  }
  if (props.includes('set') && safeArgs.length >= 2) applyMapSetToRec(rec, recvRec, safeArgs, state, depth);
  if (props.includes('add') && safeArgs.length >= 1 && recvRec.flags.has(OBJ_FLAG.SET_INSTANCE)) rec.flags.add(OBJ_FLAG.SET_INSTANCE);
  if (props.includes('get') && safeArgs.length > 0) applyMapGetToRec(rec, recvRec, safeArgs[0], state, depth);
  if (props.includes('next') && hasMetaProp(recvRec, INTERNAL_SENTINEL_KEYS.YIELDED)) {
    setPropOnTargetRec(rec, 'value', getMetaProp(recvRec, INTERNAL_SENTINEL_KEYS.YIELDED));
  }
  if (props.includes('then') || props.includes('catch') || props.includes('finally')) {
    populatePromiseThenCallRec(rec, recvRec, props, safeArgs, state, depth);
  }
  populateSpecialStaticHelperCallRec(rec, cc, props, safeArgs, state, depth, callNode);
}

function populateFromBase64Bytes(rec, argNode, state, depth) {
  rec.flags.add(OBJ_FLAG.BYTE_ARRAY);
  setMetaProp(rec, INTERNAL_SENTINEL_KEYS.TYPED_ARRAY_BPE, makeNumRec(1));
  const cands = evalCoercibleStringCandidates(argNode, state, depth + 1);
  if (cands.length === 0) {
    rec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
    markFoldOverflow(state);
    return;
  }
  let sawValid = false;
  for (const b64 of cands) {
    const dec = decodeBase64Latin1(b64);
    if (typeof dec !== 'string' || dec.length > MAX_ARR_ITEMS) {
      rec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
      markFoldOverflow(state);
      continue;
    }
    sawValid = true;
    for (let i = 0; i < dec.length; i += 1) {
      const byteRec = makeNumRec(dec.charCodeAt(i));
      if (i < rec.arrItems.length) mergeRecInto(rec.arrItems[i], byteRec, 0);
      else rec.arrItems.push(byteRec);
    }
  }
  if (!sawValid) {
    rec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
    markFoldOverflow(state);
  }
}

function populateByteArrayFactory(rec, props, safeArgs, bpe, state, depth) {
  rec.flags.add(OBJ_FLAG.BYTE_ARRAY);
  setMetaProp(rec, INTERNAL_SENTINEL_KEYS.TYPED_ARRAY_BPE, makeNumRec(bpe));
  if (bpe < 0) {
    rec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
    markFoldOverflow(state);
    return;
  }
  if (props.includes('of')) {
    const args = expandCallArgRecsBestEffort(safeArgs, state, depth + 1);
    rec.arrItems.push(...args.slice(0, MAX_ARR_ITEMS));
    if (args.length > MAX_ARR_ITEMS) {
      rec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
      markFoldOverflow(state);
      for (let i = MAX_ARR_ITEMS; i < args.length; i += 1) mergeIntoOverflowSlot(rec, OVERFLOW_SLOT.ARR, args[i], 0);
    }
    return;
  }
  if (!safeArgs[0]) return;
  if (props.includes('from') && safeArgs.length >= 2) {
    rec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
    rec.flags.add(OBJ_FLAG.NON_EXACT_STRING);
    markFoldOverflow(state);
    return;
  }
  const srcRec = extractAstRhsRec(safeArgs[0], state, depth + 1);
  const arrOv = collectArrOverflowRec(safeArgs[0], state, depth + 1);
  const items = evalStaticArrayItemRecs(safeArgs[0], state, depth + 1);
  if (items) {
    rec.arrItems.push(...items.slice(0, MAX_ARR_ITEMS));
    if (items.length > MAX_ARR_ITEMS) {
      rec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
      markFoldOverflow(state);
      for (let i = MAX_ARR_ITEMS; i < items.length; i += 1) mergeIntoOverflowSlot(rec, OVERFLOW_SLOT.ARR, items[i], 0);
    }
  }
  if (
    (srcRec && hasRecOverflowOrUnresolved(srcRec)) ||
    (arrOv && !isRecEmpty(arrOv)) ||
    !items
  ) {
    rec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
    markFoldOverflow(state);
    if (arrOv) mergeIntoOverflowSlot(rec, OVERFLOW_SLOT.ARR, arrOv, 0);
  }
}

function populateTextDecoderDecodeRec(rec, cc, firstArg, state, depth) {
  rec.flags.add(OBJ_FLAG.DYNAMIC_STRING);
  const rootState = getRootEvalState(state);
  const prevOv = Boolean(rootState && rootState.foldOverflow);
  if (rootState) rootState.foldOverflow = false;
  const decoderRec = extractAstRhsRec(cc.object, state, depth + 1);
  for (const s of decodeTextDecoderBytes(extractAstRhsRec(firstArg, state, depth + 1), decoderRec, state)) {
    rec.constVals.add(s);
  }
  if (rootState && rootState.foldOverflow) rec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
  if (rootState && prevOv) rootState.foldOverflow = true;
}

function populateDecoderOrByteArrayCallRec(rec, cc, props, safeArgs, state, depth) {
  const objFlags = collectObjectFlags(cc.object, state, depth + 1);
  if (props.includes('decode') && safeArgs.length > 0 && objFlags.has(OBJ_FLAG.TEXT_DECODER)) {
    populateTextDecoderDecodeRec(rec, cc, safeArgs[0], state, depth);
  }
  if (props.includes('subarray') && objFlags.has(OBJ_FLAG.BYTE_ARRAY)) {
    rec.flags.add(OBJ_FLAG.BYTE_ARRAY);
    const recvRec = extractAstRhsRec(cc.object, state, depth + 1);
    const bpeProp = getMetaProp(recvRec, INTERNAL_SENTINEL_KEYS.TYPED_ARRAY_BPE);
    if (bpeProp) setMetaProp(rec, INTERNAL_SENTINEL_KEYS.TYPED_ARRAY_BPE, bpeProp);
    const unwrappedBase = unwrapSubarrayObjectExpr(cc.object, state);
    if (unwrappedBase && unwrappedBase.type === 'Identifier') {
      setMetaProp(rec, `${INTERNAL_SENTINEL_KEYS.CONTAINER_ALIAS_REF}${unwrappedBase.name}`, makeStringRec(unwrappedBase.name));
    }
    if (recvRec.objProps) {
      for (const [k, v] of recvRec.objProps.entries()) {
        if (typeof k === 'string' && k.startsWith(INTERNAL_SENTINEL_KEYS.CONTAINER_ALIAS_REF)) {
          setPropOnTargetRec(rec, k, v);
        }
      }
    }
    if (recvRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW) || (recvRec.arrOverflow && !isRecEmpty(recvRec.arrOverflow))) {
      rec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
      markFoldOverflow(state);
    }
    const argRecs = expandCallArgRecsBestEffort(safeArgs, state, depth + 1);
    const sliced = evalArraySliceCopies(recvRec.arrItems, argRecs[0], argRecs[1], argRecs.length, state);
    if (sliced.length > 0) {
      for (const sArr of sliced) {
        if (sArr.length > MAX_ARR_ITEMS) {
          rec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
          markFoldOverflow(state);
        }
      }
      const merged = sliced.length === 1 ? sliced[0] : mergeArrayCandidatesToRecs(sliced, state);
      if (merged) rec.arrItems.push(...merged.slice(0, MAX_ARR_ITEMS));
    }
  }
  if (
    objFlags.has(OBJ_FLAG.BYTE_ARRAY) &&
    props.some((p) => p === 'slice' || p === 'toReversed' || p === 'toSorted' || p === 'map' || p === 'filter' || p === 'with')
  ) {
    rec.flags.add(OBJ_FLAG.BYTE_ARRAY);
    const recvRec = extractAstRhsRec(cc.object, state, depth + 1);
    const bpeProp = getMetaProp(recvRec, INTERNAL_SENTINEL_KEYS.TYPED_ARRAY_BPE);
    if (bpeProp) setMetaProp(rec, INTERNAL_SENTINEL_KEYS.TYPED_ARRAY_BPE, bpeProp);
    if (recvRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW)) {
      rec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
      markFoldOverflow(state);
    }
    if (recvRec.arrOverflow && !isRecEmpty(recvRec.arrOverflow)) {
      mergeIntoOverflowSlot(rec, OVERFLOW_SLOT.ARR, recvRec.arrOverflow, 0);
      rec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
      markFoldOverflow(state);
    }
  }
  if (props.includes('fromBase64') && objFlags.has(OBJ_FLAG.UINT8_ARRAY_CTOR) && safeArgs[0]) {
    populateFromBase64Bytes(rec, safeArgs[0], state, depth);
  }
  const taBpe = resolveTypedArrayBpeFromFlags(objFlags);
  if ((props.includes('from') || props.includes('of')) && taBpe !== 0) {
    populateByteArrayFactory(rec, props, safeArgs, taBpe, state, depth);
  }
}

function populateBundleRequireCallRec(rec, callNode, safeArgs, state) {
  if (!callNode || callNode.callee?.type !== 'Identifier' || callNode.callee.name !== 'require') return false;
  const root = getRootEvalState(state);
  const bCtx = root ? root.bundleCtx : null;
  if (!bCtx || !bCtx.resolveModuleSpec || !bCtx.moduleExportRecs) return false;
  const ownerMod = (bCtx.nodeOwnerModule && bCtx.nodeOwnerModule.get(callNode)) || root.moduleKey;
  if (!ownerMod || !safeArgs[0] || safeArgs[0].type !== 'Literal' || typeof safeArgs[0].value !== 'string') {
    rec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
    markFoldOverflow(state);
    return true;
  }
  const targetKey = bCtx.resolveModuleSpec(ownerMod, safeArgs[0].value);
  if (!targetKey || !bCtx.moduleExportRecs.has(targetKey)) {
    rec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
    markFoldOverflow(state);
    return true;
  }
  mergeRecInto(rec, bCtx.moduleExportRecs.get(targetKey), 0);
  if (rec.exportOriginPaths.size < MAX_EXPORT_ORIGIN_PATHS) {
    rec.exportOriginPaths.add(targetKey);
  }
  return true;
}

function populateCallResultRec(rec, callNode, state, depth) {
  const safeArgs = Array.isArray(callNode.arguments) ? callNode.arguments : [];
  if (populateBundleRequireCallRec(rec, callNode, safeArgs, state)) return;
  populateNewRegExpRec(rec, callNode, state, depth);
  const calleeFlags = collectObjectFlags(callNode.callee, state, depth + 1);
  if (calleeFlags.has(OBJ_FLAG.SYMBOL) && safeArgs[0]) {
    setPropOnTargetRec(rec, 'description', extractAstRhsRec(safeArgs[0], state, depth + 1));
  }
  if (calleeFlags.has(OBJ_FLAG.ERROR_CTOR) && safeArgs[0]) {
    setPropOnTargetRec(rec, 'message', extractAstRhsRec(safeArgs[0], state, depth + 1));
  }
  if (
    callNode.callee &&
    ((callNode.callee.type === 'Identifier' && callNode.callee.name === 'structuredClone') ||
      (callNode.callee.type === 'MemberExpression' && extractMemberPropertyCandidates(callNode.callee, state).includes('structuredClone'))) &&
    safeArgs[0]
  ) {
    mergeRecInto(rec, extractAstRhsRec(safeArgs[0], state, depth + 1), 0);
  }
  if (
    safeArgs.length > 0 &&
    isPotentialJsonParseCallee(callNode.callee, state) &&
    resolveAstSpecialFnTags(callNode.callee, state, depth + 1).includes(SPECIAL_TAG.JSON_PARSE)
  ) {
    mergeRecInto(rec, evalJsonParseRec(expandCallArgRecsBestEffort(safeArgs, state, depth + 1), state), 0);
  }
  for (const cc of expandAstCandidates(callNode.callee, 0, state)) {
    if (cc.type !== 'MemberExpression') continue;
    const props = extractMemberPropertyCandidates(cc, state);
    populateArrayMethodCallRec(rec, cc, props, safeArgs, state, depth);
    populateMapSetCallRec(rec, cc, props, safeArgs, state, depth, callNode);
    populateDecoderOrByteArrayCallRec(rec, cc, props, safeArgs, state, depth);
  }
  const indirectBlob = resolveIndirectCreateObjectUrlArg(callNode, safeArgs, state, depth);
  if (indirectBlob.matched) {
    markDangerousBlobUrlFromBlobRec(rec, indirectBlob.blobRec, state);
  }
  const userRet = evalUserCallCombinedRec(callNode.callee, safeArgs, state, depth, callNode);
  if (!isRecEmpty(userRet)) mergeRecInto(rec, userRet, 0);
  const directCalleeTags = resolveAstSpecialFnTags(callNode.callee, state, depth + 1);
  if (directCalleeTags.includes(SPECIAL_TAG.URL_PARSE)) {
    populateNewUrlRec(rec, safeArgs, state, depth);
  }
  if (directCalleeTags.includes(SPECIAL_TAG.REFLECT_GET)) {
    populateReflectGetHelperFlags(rec, safeArgs, state, depth, true);
  }
  if (directCalleeTags.includes(SPECIAL_TAG.PROXY_REVOCABLE)) {
    const proxyRec = buildProxyRec(safeArgs[0] || null, null, safeArgs[1] || null, null, state, depth, makeOverflowRec());
    setPropOnTargetRec(rec, 'proxy', proxyRec);
  }
  if (directCalleeTags.includes(SPECIAL_TAG.REFLECT_APPLY) && safeArgs[0]) {
    const innerTags = resolveAstSpecialFnTags(safeArgs[0], state, depth + 1);
    const appliedNodes = safeArgs[2] && safeArgs[2].type === 'ArrayExpression' ? safeArgs[2].elements || [] : null;
    if (innerTags.includes(SPECIAL_TAG.URL_PARSE)) {
      if (appliedNodes) populateNewUrlRec(rec, appliedNodes, state, depth);
      else {
        rec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
        markFoldOverflow(state);
      }
    }
    if (innerTags.includes(SPECIAL_TAG.REFLECT_GET)) {
      if (appliedNodes) populateReflectGetHelperFlags(rec, appliedNodes, state, depth, true);
      else {
        rec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
        rec.flags.add(OBJ_FLAG.HAS_UNRESOLVED_VALUE);
        markFoldOverflow(state);
      }
    }
    if (
      innerTags.includes(SPECIAL_TAG.PROXY_REVOCABLE) ||
      (safeArgs[0].type === 'MemberExpression' &&
        extractMemberPropertyCandidates(safeArgs[0], state).includes('revocable') &&
        collectObjectFlags(safeArgs[0].object, state, depth + 1).has(OBJ_FLAG.PROXY_CTOR))
    ) {
      const appliedRecs = safeArgs[2] ? evalStaticArrayItemRecs(safeArgs[2], state, depth + 1) || [] : [];
      const proxyRec = buildProxyRec(
        appliedNodes && appliedNodes[0] ? appliedNodes[0] : null,
        appliedRecs[0] || null,
        appliedNodes && appliedNodes[1] ? appliedNodes[1] : null,
        appliedRecs[1] || null,
        state,
        depth,
        makeOverflowRec()
      );
      setPropOnTargetRec(rec, 'proxy', proxyRec);
    }
  }
  if (callNode.callee && callNode.callee.type === 'MemberExpression') {
    const mProps = extractMemberPropertyCandidates(callNode.callee, state);
    if (mProps.includes('call') || mProps.includes('apply')) {
      const isApply = mProps.includes('apply');
      const objTags = resolveAstSpecialFnTags(callNode.callee.object, state, depth + 1);
      if (objTags.includes(SPECIAL_TAG.PROXY_REVOCABLE)) {
        const fwdNodes = isApply
          ? safeArgs[1] && safeArgs[1].type === 'ArrayExpression' ? safeArgs[1].elements || [] : null
          : safeArgs.slice(1);
        const fwdRecs = isApply
          ? (safeArgs[1] ? evalStaticArrayItemRecs(safeArgs[1], state, depth + 1) || [] : [])
          : expandCallArgRecsBestEffort(safeArgs.slice(1), state, depth + 1);
        const proxyRec = buildProxyRec(
          fwdNodes && fwdNodes[0] ? fwdNodes[0] : null,
          fwdRecs[0] || null,
          fwdNodes && fwdNodes[1] ? fwdNodes[1] : null,
          fwdRecs[1] || null,
          state,
          depth,
          makeOverflowRec()
        );
        setPropOnTargetRec(rec, 'proxy', proxyRec);
      }
      if (objTags.includes(SPECIAL_TAG.URL_PARSE)) {
        const fwdNodes = isApply
          ? safeArgs[1] && safeArgs[1].type === 'ArrayExpression' ? safeArgs[1].elements || [] : null
          : safeArgs.slice(1);
        if (fwdNodes) populateNewUrlRec(rec, fwdNodes, state, depth);
        else {
          rec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
          markFoldOverflow(state);
        }
      }
      if (objTags.includes(SPECIAL_TAG.REFLECT_GET)) {
        const fwdNodes = isApply
          ? safeArgs[1] && safeArgs[1].type === 'ArrayExpression' ? safeArgs[1].elements || [] : null
          : safeArgs.slice(1);
        if (fwdNodes) populateReflectGetHelperFlags(rec, fwdNodes, state, depth, true);
        else {
          rec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
          rec.flags.add(OBJ_FLAG.HAS_UNRESOLVED_VALUE);
          markFoldOverflow(state);
        }
      }
    }
  }
  for (const bc of resolveAstBoundCalls(callNode.callee, state, depth + 1)) {
    if (bc.tag === SPECIAL_TAG.PROXY_REVOCABLE) {
      const mergedNodes = (Array.isArray(bc.argNodes) ? bc.argNodes : []).concat(safeArgs);
      const mergedRecs = (Array.isArray(bc.args) ? bc.args : []).concat(expandCallArgRecsBestEffort(safeArgs, state, depth + 1));
      const proxyRec = buildProxyRec(
        mergedNodes[0] || null,
        mergedRecs[0] || null,
        mergedNodes[1] || null,
        mergedRecs[1] || null,
        state,
        depth,
        makeOverflowRec()
      );
      setPropOnTargetRec(rec, 'proxy', proxyRec);
    }
    if (bc.tag === SPECIAL_TAG.URL_PARSE) {
      const mergedNodes = (Array.isArray(bc.argNodes) ? bc.argNodes : []).concat(safeArgs);
      if (mergedNodes.length > 0) populateNewUrlRec(rec, mergedNodes, state, depth);
      else {
        rec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
        markFoldOverflow(state);
      }
    }
    if (bc.tag === SPECIAL_TAG.REFLECT_GET) {
      const mergedNodes = (Array.isArray(bc.argNodes) ? bc.argNodes : []).concat(safeArgs);
      populateReflectGetHelperFlags(rec, mergedNodes, state, depth, true);
    }
  }
  if (
    calleeFlags.has(OBJ_FLAG.SYMBOL) ||
    (callNode.callee && callNode.callee.type === 'Identifier' && callNode.callee.name === 'Symbol')
  ) {
    rec.specialTags.add(`${TAG_PREFIX.WELL_KNOWN_SYM}UserSym:${makeOwnedChannelId('sym', callNode, state)}`);
  }
  if (directCalleeTags.includes(SPECIAL_TAG.OBJECT_DEFINE_PROP) && safeArgs.length >= 3) {
    mergeRecInto(rec, extractAstRhsRec(safeArgs[0], state, depth + 1), 0);
    applySingleDefinePropToLeaf(rec, safeArgs[1], safeArgs[2], state);
  }
  if (directCalleeTags.includes(SPECIAL_TAG.OBJECT_DEFINE_PROPS) && safeArgs.length >= 2) {
    mergeRecInto(rec, extractAstRhsRec(safeArgs[0], state, depth + 1), 0);
    applyMultiDefinePropsToLeaf(rec, safeArgs[1], state);
  }
  if (
    directCalleeTags.includes(SPECIAL_TAG.PROMISE_RESOLVE) ||
    directCalleeTags.includes(SPECIAL_TAG.PROMISE_REJECT) ||
    directCalleeTags.includes(SPECIAL_TAG.PROMISE_TRY)
  ) {
    const pArgs = expandCallArgRecsBestEffort(safeArgs, state, depth + 1);
    if (pArgs[0]) {
      if (directCalleeTags.includes(SPECIAL_TAG.PROMISE_RESOLVE) || directCalleeTags.includes(SPECIAL_TAG.PROMISE_REJECT)) {
        mergeRecInto(rec, pArgs[0], 0);
      }
      if (directCalleeTags.includes(SPECIAL_TAG.PROMISE_TRY)) {
        for (const fnNode of pArgs[0].fnNodes || []) mergeRecInto(rec, evalUserFnCallReturnRec(fnNode, pArgs.slice(1), state, depth + 1), 0);
        for (const bf of pArgs[0].boundFnNodes || []) mergeRecInto(rec, evalUserFnCallReturnRec(bf.fnNode, bf.args.concat(pArgs.slice(1)), state, depth + 1, null, bf.boundThisRec || null), 0);
      }
    }
  }
  for (const bc of resolveAstBoundCalls(callNode.callee, state, depth + 1)) {
    if (bc.tag === SPECIAL_TAG.PROMISE_RESOLVE || bc.tag === SPECIAL_TAG.PROMISE_REJECT || bc.tag === SPECIAL_TAG.PROMISE_TRY) {
      const pArgs = (bc.args || []).concat(expandCallArgRecsBestEffort(safeArgs, state, depth + 1));
      if (pArgs[0]) {
        if (bc.tag === SPECIAL_TAG.PROMISE_RESOLVE || bc.tag === SPECIAL_TAG.PROMISE_REJECT) {
          mergeRecInto(rec, pArgs[0], 0);
        }
        if (bc.tag === SPECIAL_TAG.PROMISE_TRY) {
          for (const fnNode of pArgs[0].fnNodes || []) mergeRecInto(rec, evalUserFnCallReturnRec(fnNode, pArgs.slice(1), state, depth + 1), 0);
          for (const bf of pArgs[0].boundFnNodes || []) mergeRecInto(rec, evalUserFnCallReturnRec(bf.fnNode, bf.args.concat(pArgs.slice(1)), state, depth + 1, null, bf.boundThisRec || null), 0);
        }
      }
    }
  }
  if (callNode.callee && callNode.callee.type === 'MemberExpression') {
    const mProps = extractMemberPropertyCandidates(callNode.callee, state);
    if (mProps.includes('call') || mProps.includes('apply')) {
      const isApply = mProps.includes('apply');
      const objTags = resolveAstSpecialFnTags(callNode.callee.object, state, depth + 1);
      if (objTags.includes(SPECIAL_TAG.PROMISE_RESOLVE) || objTags.includes(SPECIAL_TAG.PROMISE_REJECT) || objTags.includes(SPECIAL_TAG.PROMISE_TRY)) {
        const fwdRecs = isApply ? evalStaticArrayItemRecs(safeArgs[1], state, depth + 1) : expandCallArgRecsBestEffort(safeArgs.slice(1), state, depth + 1);
        if (fwdRecs === null) {
          rec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
          markFoldOverflow(state);
        } else if (fwdRecs[0]) {
          if (objTags.includes(SPECIAL_TAG.PROMISE_RESOLVE) || objTags.includes(SPECIAL_TAG.PROMISE_REJECT)) {
            mergeRecInto(rec, fwdRecs[0], 0);
          }
          if (objTags.includes(SPECIAL_TAG.PROMISE_TRY)) {
            for (const fnNode of fwdRecs[0].fnNodes || []) mergeRecInto(rec, evalUserFnCallReturnRec(fnNode, fwdRecs.slice(1), state, depth + 1), 0);
            for (const bf of fwdRecs[0].boundFnNodes || []) mergeRecInto(rec, evalUserFnCallReturnRec(bf.fnNode, bf.args.concat(fwdRecs.slice(1)), state, depth + 1, null, bf.boundThisRec || null), 0);
          }
        }
      }
    }
  }
  if (callNode.callee && callNode.callee.type === 'MemberExpression' && extractMemberPropertyCandidates(callNode.callee, state).includes('bind')) {
    const targetRec = extractAstRhsRec(callNode.callee.object, state, depth + 1);
    if (targetRec && targetRec.settlerIds.size > 0) {
      for (const sid of targetRec.settlerIds) rec.settlerIds.add(sid);
      rec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
    }
  }
  if (collectBoundUserFnCalls(callNode, state, depth, rec.boundFnNodes)) {
    rec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
    rec.flags.add(OBJ_FLAG.CALLABLE_OVERFLOW);
    const exp = expandMetaOpArgs(safeArgs, 1, state, depth);
    if (callNode.callee && callNode.callee.type === 'MemberExpression' && extractMemberPropertyCandidates(callNode.callee, state).includes('bind')) {
      const ovEntry = {
        tag: INTERNAL_SENTINEL_KEYS.BOUND_OVERFLOW_CALL,
        thisArg: exp.leading[0] || null,
        thisNode: exp.leadingNodes[0] || null,
        thisNodes: exp.leadingNodes[0] ? [exp.leadingNodes[0]] : [],
        argNodes: exp.restNodes,
        args: exp.rest,
      };
      if (rec.boundCalls.length < MAX_BOUND_CALLS) rec.boundCalls.push(ovEntry);
    }
  }
}

function populateNewRegExpRec(rec, newNode, state, depth) {
  const cands = expandAstCandidates(newNode.callee, 0, state);
  const isRegExp = cands.some(
    (c) =>
      (c.type === 'Identifier' && c.name === 'RegExp') ||
      (c.type === 'MemberExpression' && extractMemberPropertyCandidates(c, state).includes('RegExp'))
  );
  if (!isRegExp) return;
  const safeArgs = Array.isArray(newNode.arguments) ? newNode.arguments : [];
  if (safeArgs.length === 0) {
    if (rec.regexVals.length < MAX_REGEX_VALS) rec.regexVals.push({ pattern: '(?:)', flags: '' });
    else rec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
    return;
  }
  const pats = evalStaticStringCandidates(safeArgs[0], state, depth + 1);
  const flagsList = safeArgs[1] ? evalStaticStringCandidates(safeArgs[1], state, depth + 1) : [''];
  for (const pattern of pats) {
    const normPat = pattern === '' ? '(?:)' : pattern;
    for (const flags of flagsList.length > 0 ? flagsList : ['']) {
      if (rec.regexVals.length < MAX_REGEX_VALS) rec.regexVals.push({ pattern: normPat, flags });
      else rec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
    }
  }
}

function populateComplexCandidate(rec, c, state, depth) {
  if (c.type === 'Literal' && c.regex) {
    if (rec.regexVals.length < MAX_REGEX_VALS) rec.regexVals.push({ pattern: c.regex.pattern, flags: c.regex.flags });
    else rec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
  } else if (c.type === 'NewExpression') {
    populateNewRegExpRec(rec, c, state, depth);
    populateNewMapOrTypedArrayRec(rec, c, state, depth);
  } else if (c.type === 'ClassExpression') {
    mergeRecInto(rec, evalClassStaticRec(c, state, depth + 1), 0);
  } else if (AST_FUNCTION_TYPES.has(c.type)) {
    if (rec.fnNodes.length < MAX_FN_NODES) {
      rec.fnNodes.push(c);
    } else {
      rec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
    }
    if (c.id && c.id.type === 'Identifier' && c.id.name) {
      setPropOnTargetRec(rec, 'name', makeStringRec(c.id.name));
    }
  } else if (c.type === 'TaggedTemplateExpression') {
    const argRecs = buildTaggedTemplateArgRecs(c.quasi, state);
    const { fnNodes, boundFns, overflow } = resolveUserCallTargets(c.tag, state, depth + 1);
    if (overflow) {
      rec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
      markFoldOverflow(state);
    }
    for (const fnNode of fnNodes) mergeRecInto(rec, evalUserFnCallReturnRec(fnNode, argRecs, state, depth + 1), 0);
    for (const bf of boundFns) {
      mergeRecInto(rec, evalUserFnCallReturnRec(bf.fnNode, bf.args.concat(argRecs), state, depth + 1, null, bf.boundThisRec || null), 0);
    }
  } else if (c.type === 'Identifier') {
    const r = getBindingRec(state, c.name);
    if (r) {
      mergeRegexVals(rec.regexVals, r.regexVals, rec);
      mergeFnNodes(rec.fnNodes, r.fnNodes, rec);
      mergeFnNodes(rec.classNodes, r.classNodes, rec);
      mergeBoundFnNodes(rec.boundFnNodes, r.boundFnNodes, 0, rec);
      if (r.flags.has(OBJ_FLAG.FOLD_OVERFLOW)) rec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
      if (r.flags.has(OBJ_FLAG.CALLABLE_OVERFLOW)) rec.flags.add(OBJ_FLAG.CALLABLE_OVERFLOW);
      addSetItems(rec.cjsExportMods, r.cjsExportMods, MAX_CJS_MOD_REFS, rec);
      addSetItems(rec.cjsModuleMods, r.cjsModuleMods, MAX_CJS_MOD_REFS, rec);
      addSetItems(rec.exportOriginPaths, r.exportOriginPaths, MAX_EXPORT_ORIGIN_PATHS, rec);
    } else if (
      c.name !== 'undefined' &&
      !BUILTIN_PROP_TO_FLAG.has(c.name) &&
      !GLOBAL_OBJ_NAMES.has(c.name) &&
      !DOCUMENT_CTOR_NAMES.has(c.name)
    ) {
      rec.flags.add(OBJ_FLAG.HAS_UNRESOLVED_VALUE);
    }
  } else if (c.type === 'ThisExpression') {
    if (state && state.thisRec) mergeRecInto(rec, state.thisRec, 0);
  } else if (c.type === 'MemberExpression') {
    const subRec = evalMemberAccessRec(c, state, depth + 1);
    if (subRec) mergeRecInto(rec, subRec, 0);
  } else if (c.type === 'CallExpression') {
    populateCallResultRec(rec, c, state, depth);
  }
}

function copyObjMapIntoRec(objMap, targetRec) {
  for (const [k, v] of objMap.entries()) {
    if (k === OBJ_OVERFLOW_KEY) mergeIntoOverflowSlot(targetRec, OVERFLOW_SLOT.OBJ, v, 0);
    else if (!targetRec.objProps.has(k) && targetRec.objProps.size >= MAX_OBJ_KEYS && !isSecurityRelevantObjKey(k)) {
      mergeIntoOverflowSlot(targetRec, OVERFLOW_SLOT.OBJ, v, 0);
    } else {
      mergeObjPropKeyPreserving(targetRec.objProps, k, v);
    }
  }
  if (objMap[META_MAP_SYM]) {
    for (const [mk, mv] of objMap[META_MAP_SYM].entries()) {
      setMetaProp(targetRec, mk, mv);
    }
  }
}

function populateExtractedMetaMethodTags(rec, rhsNode, state, depth) {
  for (const c of expandAstCandidates(rhsNode, 0, state)) {
    if (c.type !== 'MemberExpression') continue;
    const metaProps = extractMemberPropertyCandidates(c, state).filter((p) => META_CALL_NAMES.has(p));
    if (metaProps.length === 0) continue;
    const baseRec = extractAstRhsRec(c.object, state, depth + 1);
    if (
      baseRec.fnNodes.length > 0 ||
      baseRec.boundFnNodes.length > 0 ||
      baseRec.specialTags.size > 0 ||
      baseRec.boundCalls.length > 0 ||
      baseRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW)
    ) {
      for (const mp of metaProps) rec.specialTags.add(`Meta.${mp}`);
    }
  }
}

const COERCE_METHOD_KEYS = Object.freeze([INTERNAL_SENTINEL_KEYS.TO_PRIMITIVE, 'toString', 'valueOf']);

function populateCoercedStringsFromMethodRec(methodRec, thisRec, state, depth, out, ownerRec = null) {
  if (!methodRec) return;
  if (methodRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW) || (thisRec && thisRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW))) {
    if (ownerRec) ownerRec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
    markFoldOverflow(state);
  }
  for (const fnNode of methodRec.fnNodes) {
    const ret = evalUserFnCallReturnRec(fnNode, [], state, depth + 1, thisRec);
    if (ret.flags.has(OBJ_FLAG.FOLD_OVERFLOW)) {
      if (ownerRec) ownerRec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
      markFoldOverflow(state);
    }
    for (const s of recToCoercibleStrings(ret)) out.add(s);
  }
  for (const bf of methodRec.boundFnNodes) {
    const ret = evalUserFnCallReturnRec(bf.fnNode, bf.args, state, depth + 1, thisRec, bf.boundThisRec || null);
    if (ret.flags.has(OBJ_FLAG.FOLD_OVERFLOW)) {
      if (ownerRec) ownerRec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
      markFoldOverflow(state);
    }
    for (const s of recToCoercibleStrings(ret)) out.add(s);
  }
  for (const bc of methodRec.boundCalls) {
    for (const s of evalTaggedStringCall(bc.tag, bc.args, bc.thisArg, 0, state)) out.add(s);
  }
}

function populateCoercedObjectStrings(rec, state, depth) {
  if (!rec || (rec.objProps.size === 0 && (!rec.metaProps || rec.metaProps.size === 0)) || depth > 8) return;
  for (const key of COERCE_METHOD_KEYS) {
    const methodRec = key === INTERNAL_SENTINEL_KEYS.TO_PRIMITIVE ? getMetaProp(rec, key) : rec.objProps.get(key);
    if (methodRec) populateCoercedStringsFromMethodRec(methodRec, rec, state, depth, rec.coercedVals, rec);
  }
}

function collectObjectLiteralProtoRefs(rhsNode, rec, state) {
  for (const c of expandAstCandidates(rhsNode, 0, state)) {
    if (c.type !== 'ObjectExpression' || !Array.isArray(c.properties)) continue;
    for (const p of c.properties) {
      if (!p || p.type !== 'Property' || p.computed) continue;
      if (extractPatternPropKeys(p, state).includes('__proto__')) addProtoRefsFromNode(p.value, rec, state);
    }
  }
}

function populateAwaitThenableRec(rec, state, depth) {
  const thenProp = rec.objProps.get('then');
  if (!thenProp) return;
  if (
    thenProp.flags.has(OBJ_FLAG.FOLD_OVERFLOW) ||
    thenProp.flags.has(OBJ_FLAG.CALLABLE_OVERFLOW) ||
    thenProp.specialTags.size > 0 ||
    thenProp.boundCalls.length > 0
  ) {
    rec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
    markFoldOverflow(state);
  }
  if (thenProp.fnNodes.length === 0 && thenProp.boundFnNodes.length === 0) return;
  const channelId = `thenable:${nextRecId}`;
  for (const fnNode of thenProp.fnNodes) {
    if (!fnNode.body) continue;
    const childState = createLexicalCalleeEvalState(fnNode, state, rec, null);
    bindExecutorSettlerParams(fnNode, childState, channelId);
    collectPromiseResolveCalls(fnNode.body, channelId, childState, rec, depth + 1, { steps: 0 });
  }
  for (const bf of thenProp.boundFnNodes) {
    if (!bf.fnNode || !bf.fnNode.body) continue;
    const childState = createLexicalCalleeEvalState(bf.fnNode, state, rec, bf.boundThisRec || null);
    const settler = makeDeferredSettlerRec(channelId);
    bindFnParamsToChildState(bf.fnNode, bf.args.concat([settler, cloneRec(settler, 0)]), childState);
    collectPromiseResolveCalls(bf.fnNode.body, channelId, childState, rec, depth + 1, { steps: 0 });
  }
}

function populateRecArrayFields(rec, rhsNode, state, depth) {
  if (rec.arrItems.length === 0) {
    const arrItems = evalStaticArrayItemRecs(rhsNode, state, depth + 1);
    if (arrItems) {
      rec.arrItems.push(...arrItems.slice(0, MAX_ARR_ITEMS));
      if (arrItems[BENIGN_ARR_OVERFLOW_SYM]) {
        mergeIntoOverflowSlot(rec, OVERFLOW_SLOT.ARR, makeUnresolvedRec(), 0);
      }
      if (arrItems.length > MAX_ARR_ITEMS) {
        rec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
        markFoldOverflow(state);
        for (let i = MAX_ARR_ITEMS; i < arrItems.length; i += 1) mergeIntoOverflowSlot(rec, OVERFLOW_SLOT.ARR, arrItems[i], 0);
      }
    }
  }
  const arrOv = collectArrOverflowRec(rhsNode, state, depth + 1, rhsNode);
  if (arrOv) {
    mergeIntoOverflowSlot(rec, OVERFLOW_SLOT.ARR, arrOv, 0);
    if (!isRecEmpty(arrOv) && arrOv.flags.has(OBJ_FLAG.FOLD_OVERFLOW)) rec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
    if (rhsNode && rhsNode.type === 'MemberExpression' && rhsNode.computed && isEmptyFoldOverflowOnlyRec(arrOv)) {
      const mRec = evalMemberAccessRec(rhsNode, state, depth + 1);
      if (mRec && mRec[SAFE_TUPLE_SLOT0_SYM]) rec[SAFE_TUPLE_SLOT0_SYM] = true;
    }
  }
  if (rhsNode && rhsNode[SAFE_TUPLE_SLOT0_SYM]) rec[SAFE_TUPLE_SLOT0_SYM] = true;
  if (rhsNode && rhsNode.type === 'ArrayExpression' && Array.isArray(rhsNode.elements)) {
    rec._initArrayNodes = rhsNode.elements;
    if (rhsNode.elements.length > MAX_ARR_ITEMS) rec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
  }
  if (
    !rec.flags.has(OBJ_FLAG.BYTE_ARRAY) &&
    !rec.flags.has(OBJ_FLAG.SET_INSTANCE) &&
    !rec.flags.has(OBJ_FLAG.MAP_INSTANCE) &&
    (rec.arrItems.length > 0 || (rhsNode && rhsNode.type === 'ArrayExpression'))
  ) {
    rec.flags.add(OBJ_FLAG.ARRAY_PROTO);
  }
}

function populateComplexRecFields(rec, rhsNode, state, depth) {
  populateRecObjectFlags(rec, rhsNode, state);
  for (const t of resolveAstSpecialFnTags(rhsNode, state, depth + 1)) rec.specialTags.add(t);
  populateExtractedMetaMethodTags(rec, rhsNode, state, depth);
  for (const bc of resolveAstBoundCalls(rhsNode, state, depth + 1)) {
    if (rec.boundCalls.length < MAX_BOUND_CALLS) {
      rec.boundCalls.push(bc);
    } else {
      rec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
      rec.flags.add(OBJ_FLAG.CALLABLE_OVERFLOW);
      markFoldOverflow(state);
    }
  }
  for (const c of expandAstCandidates(rhsNode, 0, state)) populateComplexCandidate(rec, c, state, depth);
  collectObjectLiteralProtoRefs(rhsNode, rec, state);
  const objMap = evalStaticObjPropMap(rhsNode, state, depth + 1);
  if (objMap) copyObjMapIntoRec(objMap, rec);
  if (rhsNode && rhsNode.type === 'AwaitExpression') populateAwaitThenableRec(rec, state, depth);
  populateCoercedObjectStrings(rec, state, depth);
  populateRecArrayFields(rec, rhsNode, state, depth);
}

const PURE_NUMERIC_BINARY_OPS = new Set(['-', '*', '/', '%', '**', '<<', '>>', '>>>', '&', '^', '|']);

function isPureNumericBindingRec(rec) {
  if (!rec || rec.numVals.size === 0) return false;
  return !(
    rec.flags.has(OBJ_FLAG.DYNAMIC_STRING) ||
    rec.flags.has(OBJ_FLAG.NON_EXACT_STRING) ||
    rec.flags.has(OBJ_FLAG.HAS_UNRESOLVED_VALUE) ||
    rec.flags.has(OBJ_FLAG.HAS_NON_STR_NUM_PRIMITIVE) ||
    rec.flags.has(OBJ_FLAG.CALLABLE_OVERFLOW) ||
    rec.constVals.size > 0 ||
    rec.prefixVals.size > 0 ||
    rec.coercedVals.size > 0 ||
    rec.objProps.size > 0 ||
    (rec.metaProps && rec.metaProps.size > 0) ||
    rec.arrItems.length > 0 ||
    Boolean(rec.objOverflow) ||
    Boolean(rec.arrOverflow) ||
    rec.fnNodes.length > 0 ||
    rec.classNodes.length > 0 ||
    rec.boundFnNodes.length > 0 ||
    rec.specialTags.size > 0 ||
    rec.boundCalls.length > 0 ||
    rec.protoRefs.size > 0
  );
}

function isPureNumericExpr(node, state = null, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 8) return false;
  if (node.type === 'Literal') return typeof node.value === 'number';
  if (node.type === 'UnaryExpression' && (node.operator === '+' || node.operator === '-' || node.operator === '~')) {
    return isPureNumericExpr(node.argument, state, depth + 1);
  }
  if (node.type === 'BinaryExpression') {
    if (PURE_NUMERIC_BINARY_OPS.has(node.operator)) return true;
    if (node.operator === '+') {
      return isPureNumericExpr(node.left, state, depth + 1) && isPureNumericExpr(node.right, state, depth + 1);
    }
  }
  if (node.type === 'Identifier' && state) {
    return isPureNumericBindingRec(getBindingRec(state, node.name));
  }
  return false;
}

function isGuaranteedNumericResultExpr(node, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 12) return false;
  if (node.type === 'ChainExpression') return isGuaranteedNumericResultExpr(node.expression, depth + 1);
  if (node.type === 'Literal') return typeof node.value === 'number' || typeof node.value === 'bigint';
  if (node.type === 'UpdateExpression') return true;
  if (node.type === 'UnaryExpression') {
    return node.operator === '+' || node.operator === '-' || node.operator === '~';
  }
  if (node.type === 'BinaryExpression') {
    return PURE_NUMERIC_BINARY_OPS.has(node.operator);
  }
  if (node.type === 'ConditionalExpression') {
    return (
      isGuaranteedNumericResultExpr(node.consequent, depth + 1) &&
      isGuaranteedNumericResultExpr(node.alternate, depth + 1)
    );
  }
  if (node.type === 'SequenceExpression' && Array.isArray(node.expressions) && node.expressions.length > 0) {
    return isGuaranteedNumericResultExpr(node.expressions[node.expressions.length - 1], depth + 1);
  }
  return false;
}

function isStringProducingTag(t) {
  if (typeof t !== 'string') return false;
  return (
    t === SPECIAL_TAG.JSON_STRINGIFY ||
    t.startsWith(TAG_PREFIX.STRING) ||
    (t.startsWith(TAG_PREFIX.GLOBAL) && GLOBAL_DECODER_NAMES.has(t.slice(TAG_PREFIX.GLOBAL.length))) ||
    (t.startsWith(TAG_PREFIX.STR_PROTO) && t !== `${TAG_PREFIX.STR_PROTO}split` && t !== `${TAG_PREFIX.STR_PROTO}match`) ||
    t === `${TAG_PREFIX.ARR_PROTO}join`
  );
}

function isTextDecoderProtoMember(cand, state, depth) {
  if (!cand || cand.type !== 'MemberExpression') return false;
  const props = extractMemberPropertyCandidates(cand, state);
  if (!props.includes('prototype')) return false;
  const objFlags = collectObjectFlags(cand.object, state, depth + 1);
  if (objFlags.has(OBJ_FLAG.TEXT_DECODER) || objFlags.has(OBJ_FLAG.TEXT_DECODER_CTOR)) return true;
  return Boolean(cand.object && cand.object.type === 'Identifier' && cand.object.name === 'TextDecoder');
}

function isTextDecoderLikeTarget(node, state, depth) {
  if (!node || typeof node !== 'object' || depth > 8) return false;
  const flags = collectObjectFlags(node, state, depth + 1);
  if (flags.has(OBJ_FLAG.TEXT_DECODER) || flags.has(OBJ_FLAG.TEXT_DECODER_CTOR)) return true;
  return expandAstCandidates(node, 0, state).some((c) => isTextDecoderProtoMember(c, state, depth));
}

function isMetaCallOrApplyTag(node, state, depth) {
  if (!node) return false;
  const tags = resolveAstSpecialFnTags(node, state, depth + 1);
  if (tags.includes(`${TAG_PREFIX.META}call`) || tags.includes(`${TAG_PREFIX.META}apply`)) return true;
  if (node.type === 'MemberExpression') {
    const props = extractMemberPropertyCandidates(node, state);
    return props.includes('call') || props.includes('apply');
  }
  return false;
}

function isMetaBindTag(node, state, depth) {
  if (!node) return false;
  if (resolveAstSpecialFnTags(node, state, depth + 1).includes(`${TAG_PREFIX.META}bind`)) return true;
  return node.type === 'MemberExpression' && extractMemberPropertyCandidates(node, state).includes('bind');
}

function isStringProducingBoundCall(bc) {
  if (!bc) return false;
  return Boolean(bc.tag && isStringProducingTag(bc.tag));
}

function isStringProducingMemberCallee(fn, state, depth) {
  const props = extractMemberPropertyCandidates(fn, state);
  const objFlags = collectObjectFlags(fn.object, state, depth + 1);
  if (props.includes('decode') && isTextDecoderLikeTarget(fn.object, state, depth + 1)) return true;
  if (props.includes('stringify') && objFlags.has(OBJ_FLAG.JSON)) return true;
  if (props.some((p) => STRING_SPECIAL_METHODS.has(p)) && objFlags.has(OBJ_FLAG.STRING)) return true;
  if (props.some((p) => GLOBAL_DECODER_NAMES.has(p)) && objFlags.has(OBJ_FLAG.GLOBAL)) return true;
  return props.some((p) => (STR_PROTO_METHODS.has(p) && p !== 'split' && p !== 'match') || p === 'toString' || p === 'join');
}

function isMemberBindMetaCall(callee, args, state, depth) {
  const props = extractMemberPropertyCandidates(callee, state);
  if (props.includes('bind') && isStringProducingCallee(callee.object, state, depth + 1)) return true;
  const isCallOrApply = props.includes('call') || props.includes('apply');
  if (isCallOrApply && isMetaBindTag(callee.object, state, depth + 1) && args[0]) {
    return isStringProducingCallee(args[0], state, depth + 1);
  }
  const isReflectApply = props.includes('apply') && collectObjectFlags(callee.object, state, depth + 1).has(OBJ_FLAG.REFLECT);
  return isReflectApply && isMetaBindTag(args[0], state, depth + 1) && Boolean(args[1] && isStringProducingCallee(args[1], state, depth + 1));
}

function isStringProducingBindMetaCall(fn, args, state, depth) {
  const callee = fn.callee;
  if (callee.type === 'MemberExpression' && isMemberBindMetaCall(callee, args, state, depth)) return true;
  const innerTags = resolveAstSpecialFnTags(callee, state, depth + 1);
  if (innerTags.includes(`${TAG_PREFIX.META}bind`) && args[0] && isStringProducingCallee(args[0], state, depth + 1)) {
    return true;
  }
  return (
    innerTags.includes(`${TAG_PREFIX.REFLECT}apply`) &&
    isMetaBindTag(args[0], state, depth + 1) &&
    Boolean(args[1] && isStringProducingCallee(args[1], state, depth + 1))
  );
}

function isStringProducingReturnedCallee(fn, state, depth) {
  if (depth > 3) return false;
  const retRec = extractAstRhsRec(fn, state, depth + 1);
  if (!retRec) return false;
  if (retRec.flags.has(OBJ_FLAG.STRING)) return true;
  for (const t of retRec.specialTags) {
    if (isStringProducingTag(t)) return true;
  }
  return retRec.boundCalls.some((bc) => isStringProducingBoundCall(bc));
}

function isStringProducingCallCallee(fn, state, depth) {
  if (!fn.callee) return false;
  const args = Array.isArray(fn.arguments) ? fn.arguments : [];
  if (isStringProducingBindMetaCall(fn, args, state, depth)) return true;
  return isStringProducingReturnedCallee(fn, state, depth);
}

function isStringProducingCalleeCandidate(fn, state, depth) {
  if (isStringCtorNode(fn, state)) return true;
  if (fn.type === 'Identifier' && GLOBAL_DECODER_NAMES.has(fn.name)) return true;
  if (resolveAstSpecialFnTags(fn, state, depth + 1).some((t) => isStringProducingTag(t))) return true;
  if (resolveAstBoundCalls(fn, state, depth + 1).some((bc) => isStringProducingBoundCall(bc))) return true;
  if (fn.type === 'MemberExpression' && isStringProducingMemberCallee(fn, state, depth)) return true;
  return fn.type === 'CallExpression' && isStringProducingCallCallee(fn, state, depth);
}

function isStringProducingCallee(calleeNode, state = null, depth = 0) {
  if (!calleeNode || typeof calleeNode !== 'object' || depth > 8) return false;
  return expandAstCandidates(calleeNode, 0, state).some((fn) => isStringProducingCalleeCandidate(fn, state, depth));
}

function isReflectApplyStringCall(args, state, depth) {
  if (args[0] && isStringProducingCallee(args[0], state, depth + 1)) return true;
  return isMetaCallOrApplyTag(args[0], state, depth + 1) && Boolean(args[1] && isStringProducingCallee(args[1], state, depth + 1));
}

function isMemberMetaStringCall(callee, args, state, depth) {
  const props = extractMemberPropertyCandidates(callee, state);
  if (!props.includes('call') && !props.includes('apply')) return false;
  if (isStringProducingCallee(callee.object, state, depth + 1)) return true;
  if (isMetaCallOrApplyTag(callee.object, state, depth + 1) && args[0] && isStringProducingCallee(args[0], state, depth + 1)) {
    return true;
  }
  const isReflectApply = props.includes('apply') && collectObjectFlags(callee.object, state, depth + 1).has(OBJ_FLAG.REFLECT);
  return isReflectApply && isReflectApplyStringCall(args, state, depth);
}

function isStringProducingCallExpr(c, state, depth) {
  if (!c.callee) return false;
  if (isStringCtorNode(c.callee, state)) return true;
  if (isStringProducingCallee(c.callee, state, depth + 1)) return true;
  const args = Array.isArray(c.arguments) ? c.arguments : [];
  const calleeTags = resolveAstSpecialFnTags(c.callee, state, depth + 1);
  if (calleeTags.includes(`${TAG_PREFIX.REFLECT}apply`) && isReflectApplyStringCall(args, state, depth)) return true;
  const isMetaCall = calleeTags.includes(`${TAG_PREFIX.META}call`) || calleeTags.includes(`${TAG_PREFIX.META}apply`);
  if (isMetaCall && args[0] && isStringProducingCallee(args[0], state, depth + 1)) return true;
  if (c.callee.type === 'MemberExpression' && isMemberMetaStringCall(c.callee, args, state, depth)) return true;
  if (depth > 3) return false;
  return evalStaticStringCandidates(c, state, depth + 1).length > 0;
}

function isStringProducingCandidate(c, state, depth) {
  if (c.type === 'Literal' && typeof c.value === 'string') return true;
  if (c.type === 'TemplateLiteral' || c.type === 'TaggedTemplateExpression') return true;
  if (c.type === 'BinaryExpression' && c.operator === '+') {
    return !(isPureNumericExpr(c.left, state, 0) && isPureNumericExpr(c.right, state, 0));
  }
  if (c.type === 'NewExpression' && isStringCtorNode(c.callee, state)) return true;
  return c.type === 'CallExpression' && isStringProducingCallExpr(c, state, depth);
}

function isStringProducingExpr(node, state = null, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 8) return false;
  return expandAstCandidates(node, 0, state).some((c) => isStringProducingCandidate(c, state, depth));
}

function getRootEvalState(state) {
  if (!state || typeof state !== 'object') return null;
  let root = state;
  while (root.parent) root = root.parent;
  return root;
}

function extractLiteralNodeRec(rhsNode) {
  const rec = createEmptyRec();
  if (typeof rhsNode.value === 'string') {
    if (rhsNode.value.length <= MAX_FOLD_STRING_LEN) rec.constVals.add(rhsNode.value);
    else if (isBenignLongLiteralString(rhsNode.value)) {
      rec.flags.add(OBJ_FLAG.NON_EXACT_STRING);
      rec.flags.add(OBJ_FLAG.HAS_UNRESOLVED_VALUE);
    }
    else rec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
  } else if (typeof rhsNode.value === 'number' && Number.isFinite(rhsNode.value)) {
    rec.numVals.add(rhsNode.value);
  } else if (rhsNode.regex) {
    rec.regexVals.push({ pattern: rhsNode.regex.pattern, flags: rhsNode.regex.flags });
  } else if (
    typeof rhsNode.value === 'boolean' ||
    rhsNode.value === null ||
    typeof rhsNode.value === 'bigint' ||
    (typeof rhsNode.value === 'number' && !Number.isFinite(rhsNode.value))
  ) {
    rec.flags.add(OBJ_FLAG.HAS_NON_STR_NUM_PRIMITIVE);
    if (rhsNode.value === true) rec.flags.add(OBJ_FLAG.BOOL_TRUE);
    else if (rhsNode.value === false) rec.flags.add(OBJ_FLAG.BOOL_FALSE);
    else if (rhsNode.value === null) rec.flags.add(OBJ_FLAG.NULL_PRIM);
  }
  return rec;
}

function extractSimpleAstRhsRec(rhsNode, state, depth) {
  if (rhsNode.type === 'Literal') return extractLiteralNodeRec(rhsNode);
  if (rhsNode.type === 'Identifier') {
    const bound = getBindingRec(state, rhsNode.name);
    if (!bound && rhsNode.name === 'undefined' && !isDeclaredInLexicalChain(state && state.evalScopeInfo, 'undefined')) {
      const undefRec = createEmptyRec();
      undefRec.flags.add(OBJ_FLAG.HAS_NON_STR_NUM_PRIMITIVE);
      undefRec.flags.add(OBJ_FLAG.UNDEFINED_PRIM);
      return undefRec;
    }
    return resolveDeferredRec(bound, state) || createEmptyRec();
  }
  if (rhsNode.type === 'FunctionExpression' || rhsNode.type === 'ArrowFunctionExpression') {
    const rec = createEmptyRec();
    rec.fnNodes.push(rhsNode);
    return rec;
  }
  if (rhsNode.type === 'ClassExpression') return evalClassStaticRec(rhsNode, state, depth + 1);
  if (rhsNode.type === 'ThisExpression') return state && state.thisRec ? cloneRec(state.thisRec) : createEmptyRec();
  return null;
}

const PREFIX_TRACKED_EXPR_TYPES = new Set(['BinaryExpression', 'TemplateLiteral', 'CallExpression']);

function populateRhsPrefixVals(rec, rhsNode, state, depth) {
  if (!PREFIX_TRACKED_EXPR_TYPES.has(rhsNode.type)) return;
  const pref = evalStringPrefixParts(rhsNode, state, depth + 1);
  for (const p of pref.prefixes) rec.prefixVals.add(p);
}

function propagateDangerousBlobUrlThroughStringExpr(rec, rhsNode, state, depth) {
  if (!rhsNode || typeof rhsNode !== 'object' || rec.flags.has(OBJ_FLAG.DANGEROUS_BLOB_URL)) return;
  const root = getRootEvalState(state);
  const hasBlobCtx = Boolean(
    (root && root.sawBlobUrl) ||
      (root && root.bundleCtx && root.bundleCtx.sawBlobUrl)
  );
  if (!hasBlobCtx) return;
  if (depth > 24) {
    rec.flags.add(OBJ_FLAG.DANGEROUS_BLOB_URL);
    markFoldOverflow(state);
    return;
  }
  const hasFlagInRec = (childRec) =>
    Boolean(
      childRec &&
        (childRec.flags.has(OBJ_FLAG.DANGEROUS_BLOB_URL) ||
          childRec.arrItems.some((it) => it && it.flags.has(OBJ_FLAG.DANGEROUS_BLOB_URL)))
    );
  const checkNode = (child) => {
    if (!child || typeof child !== 'object') return false;
    return hasFlagInRec(extractAstRhsRec(child, state, depth + 1));
  };
  if (rhsNode.type === 'ArrayExpression' && Array.isArray(rhsNode.elements)) {
    if (rhsNode.elements.some(checkNode)) rec.flags.add(OBJ_FLAG.DANGEROUS_BLOB_URL);
    return;
  }
  if (rhsNode.type === 'TemplateLiteral' && Array.isArray(rhsNode.expressions)) {
    if (rhsNode.expressions.some(checkNode)) rec.flags.add(OBJ_FLAG.DANGEROUS_BLOB_URL);
    return;
  }
  if (rhsNode.type === 'BinaryExpression' && rhsNode.operator === '+') {
    if (checkNode(rhsNode.left) || checkNode(rhsNode.right)) rec.flags.add(OBJ_FLAG.DANGEROUS_BLOB_URL);
    return;
  }
  if (rhsNode.type === 'TaggedTemplateExpression' && rhsNode.quasi && Array.isArray(rhsNode.quasi.expressions)) {
    if (rhsNode.quasi.expressions.some(checkNode)) rec.flags.add(OBJ_FLAG.DANGEROUS_BLOB_URL);
    return;
  }
  if (rhsNode.type === 'NewExpression' && rhsNode.callee && isStringCtorNode(rhsNode.callee, state)) {
    const newArgs = Array.isArray(rhsNode.arguments) ? rhsNode.arguments : [];
    if (newArgs[0] && checkNode(newArgs[0])) rec.flags.add(OBJ_FLAG.DANGEROUS_BLOB_URL);
    return;
  }
  if (rhsNode.type === 'CallExpression' && rhsNode.callee) {
    const safeArgs = Array.isArray(rhsNode.arguments) ? rhsNode.arguments : [];
    if (isStringCtorNode(rhsNode.callee, state) && safeArgs[0] && checkNode(safeArgs[0])) {
      rec.flags.add(OBJ_FLAG.DANGEROUS_BLOB_URL);
      return;
    }
    const calleeTags = resolveAstSpecialFnTags(rhsNode.callee, state, depth + 1);
    if (
      calleeTags.some((t) => t.startsWith(TAG_PREFIX.GLOBAL) && GLOBAL_DECODER_NAMES.has(t.slice(TAG_PREFIX.GLOBAL.length))) &&
      safeArgs.some(checkNode)
    ) {
      rec.flags.add(OBJ_FLAG.DANGEROUS_BLOB_URL);
      return;
    }
    for (const bc of resolveAstBoundCalls(rhsNode.callee, state, depth + 1)) {
      if (
        (bc.thisArg && hasFlagInRec(bc.thisArg)) ||
        (Array.isArray(bc.args) && bc.args.some(hasFlagInRec)) ||
        safeArgs.some(checkNode)
      ) {
        rec.flags.add(OBJ_FLAG.DANGEROUS_BLOB_URL);
        return;
      }
    }
    if (rhsNode.callee.type === 'MemberExpression') {
      const props = extractMemberPropertyCandidates(rhsNode.callee, state);
      if (props.some((p) => STR_PROTO_METHODS.has(p) || p === 'join' || p === 'raw' || p === 'toString' || p === 'valueOf' || p === 'call' || p === 'apply')) {
        if (checkNode(rhsNode.callee.object) || safeArgs.some(checkNode)) {
          rec.flags.add(OBJ_FLAG.DANGEROUS_BLOB_URL);
        }
      }
    }
  }
}

function markUnresolvedMultiBranchCandidate(rec, rhsNode, state, depth) {
  if (rhsNode.type !== 'ConditionalExpression' && rhsNode.type !== 'LogicalExpression') return;
  if (rec.flags.has(OBJ_FLAG.HAS_UNRESOLVED_VALUE) || rec.flags.has(OBJ_FLAG.FOLD_OVERFLOW)) return;
  const cands = expandAstCandidates(rhsNode, 0, state);
  if (cands.length < 2) return;
  for (const c of cands) {
    if (!c || (c.type === 'Identifier' && c.name === 'undefined')) {
      rec.flags.add(OBJ_FLAG.HAS_NON_STR_NUM_PRIMITIVE);
      continue;
    }
    if (c.type === 'Literal') {
      if (
        typeof c.value === 'boolean' ||
        c.value === null ||
        typeof c.value === 'bigint' ||
        (typeof c.value === 'number' && !Number.isFinite(c.value))
      ) {
        rec.flags.add(OBJ_FLAG.HAS_NON_STR_NUM_PRIMITIVE);
      }
      continue;
    }
    const cRec = extractAstRhsRec(c, state, depth + 1);
    if (cRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW)) rec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
    if (cRec.flags.has(OBJ_FLAG.NON_EXACT_STRING)) rec.flags.add(OBJ_FLAG.NON_EXACT_STRING);
    if (cRec.flags.has(OBJ_FLAG.HAS_NON_STR_NUM_PRIMITIVE)) rec.flags.add(OBJ_FLAG.HAS_NON_STR_NUM_PRIMITIVE);
    if (
      cRec.flags.has(OBJ_FLAG.HAS_UNRESOLVED_VALUE) ||
      (isRecEmpty(cRec) && isPotentiallyDynamicUnknownExpr(c))
    ) {
      rec.flags.add(OBJ_FLAG.HAS_UNRESOLVED_VALUE);
    }
  }
}

function extractAstRhsRec(rhsNode, state, depth = 0) {
  if (!rhsNode) return createEmptyRec();
  if (depth > 28) {
    markFoldOverflow(state);
    return makeOverflowRec();
  }
  const simple = extractSimpleAstRhsRec(rhsNode, state, depth);
  if (simple) return simple;
  return runWithTransientMemoSlot(MEMO_SLOT.RHS, rhsNode, state, 10, depth, (r) => cloneRec(r, 0), () => {
    const rootState = getRootEvalState(state);
    const prevOv = rootState ? rootState.foldOverflow : false;
    if (rootState) rootState.foldOverflow = false;
    const rec = createEmptyRec();
    for (const s of evalStaticStringCandidates(rhsNode, state, depth + 1)) rec.constVals.add(s);
    populateRhsPrefixVals(rec, rhsNode, state, depth);
    for (const n of evalStaticNumberCandidates(rhsNode, state, depth + 1, false)) rec.numVals.add(n);
    populateComplexRecFields(rec, rhsNode, state, depth);
    propagateDangerousBlobUrlThroughStringExpr(rec, rhsNode, state, depth);
    if (isStringProducingExpr(rhsNode, state, 0)) rec.flags.add(OBJ_FLAG.DYNAMIC_STRING);
    if (isGuaranteedNumericResultExpr(rhsNode)) rec.flags.add(OBJ_FLAG.PURE_NUMERIC);
    const localOv = Boolean(rootState && rootState.foldOverflow);
    if (localOv) rec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
    if (
      rec.flags.has(OBJ_FLAG.DYNAMIC_STRING) &&
      rec.constVals.size === 0 &&
      !rec.flags.has(OBJ_FLAG.FOLD_OVERFLOW)
    ) {
      rec.flags.add(OBJ_FLAG.HAS_UNRESOLVED_VALUE);
    }
    markUnresolvedMultiBranchCandidate(rec, rhsNode, state, depth);
    if (rootState) rootState.foldOverflow = prevOv || localOv;
    return rec;
  });
}

// ============================================================================
// 4. Pattern Destructuring, Member/Container Mutations & Scope Helpers
// ============================================================================

function collectPatternChildNodes(pattern) {
  if (pattern.type === 'AssignmentPattern') return [pattern.left];
  if (pattern.type === 'RestElement') return [pattern.argument];
  if (pattern.type === 'ObjectPattern') {
    return (pattern.properties || []).filter(Boolean).map((p) => (p.type === 'Property' ? p.value : p));
  }
  return pattern.type === 'ArrayPattern' ? pattern.elements || [] : [];
}

function collectPatternBindingNames(pattern, out = [], depth = 0, state = null) {
  if (!pattern || typeof pattern !== 'object') return out;
  const stack = [pattern];
  let steps = 0;
  while (stack.length > 0) {
    steps += 1;
    if (steps > 2048) {
      markFoldOverflow(state);
      break;
    }
    const cur = stack.pop();
    if (!cur || typeof cur !== 'object') continue;
    if (cur.type === 'Identifier') {
      out.push(cur.name);
      continue;
    }
    const children = collectPatternChildNodes(cur);
    for (let i = children.length - 1; i >= 0; i -= 1) {
      if (children[i]) stack.push(children[i]);
    }
  }
  return out;
}

function populateGlobalDestructKey(key, out) {
  addBuiltinPropFlags(key, out.flags);
  if (GLOBAL_DECODER_NAMES.has(key)) out.specialTags.add(`${TAG_PREFIX.GLOBAL}${key}`);
  else if (TIMER_CALL_NAMES.has(key)) out.specialTags.add(`${TAG_PREFIX.TIMER}${key}`);
  else if (FORBIDDEN_CALL_NAMES.has(key) || FORBIDDEN_WORKER_NAMES.has(key) || key === 'open') {
    out.specialTags.add(`${TAG_PREFIX.GLOBAL}${key}`);
  }
}

function populateProtoDestructKey(key, flags, out) {
  if (key === 'prototype') addProtoFlagsFromBase(flags, out.flags);
  if (flags.has(OBJ_FLAG.STRING_PROTO) && STR_PROTO_METHODS.has(key)) out.specialTags.add(`${TAG_PREFIX.STR_PROTO}${key}`);
  if (flags.has(OBJ_FLAG.ARRAY_PROTO) && ARR_PROTO_METHODS.has(key)) out.specialTags.add(`${TAG_PREFIX.ARR_PROTO}${key}`);
  for (const [flag, methods, prefix] of PROTO_FLAG_TAG_RULES) {
    if (flags.has(flag) && methods.has(key)) out.specialTags.add(`${prefix}${key}`);
  }
}

function populateNamespaceDestructKey(key, flags, out) {
  if (flags.has(OBJ_FLAG.GLOBAL)) populateGlobalDestructKey(key, out);
  for (const [flag, methods, prefix] of FLAG_MEMBER_TAG_RULES) {
    if (flags.has(flag) && methods.has(key)) out.specialTags.add(`${prefix}${key}`);
  }
  if (flags.has(OBJ_FLAG.DOCUMENT) && DOM_CALL_METHODS.has(key)) out.specialTags.add(`${TAG_PREFIX.DOM}${key}`);
  if (flags.has(OBJ_FLAG.NAVIGATOR) && key === 'serviceWorker') out.flags.add(OBJ_FLAG.SERVICE_WORKER);
  if (flags.has(OBJ_FLAG.SYMBOL) && Object.hasOwn(WELL_KNOWN_SYMBOL_KEY_MAP, key)) {
    out.specialTags.add(`${TAG_PREFIX.WELL_KNOWN_SYM}${WELL_KNOWN_SYMBOL_KEY_MAP[key]}`);
  }
  populateProtoDestructKey(key, flags, out);
}

function buildSpecialDestructRec(keys, rhsRec, state = null) {
  const out = createEmptyRec();
  if (!rhsRec) return out;
  if (keys.length === 0) {
    if (rhsRec.objOverflow) mergeRecInto(out, rhsRec.objOverflow, 0);
    if (rhsRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW)) {
      out.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
      markFoldOverflow(state);
    }
    if (rhsRec.flags.has(OBJ_FLAG.CALLABLE_OVERFLOW)) out.flags.add(OBJ_FLAG.CALLABLE_OVERFLOW);
    return out;
  }
  for (const k of keys) {
    populateNamespaceDestructKey(k, rhsRec.flags, out);
    const propRec = lookupDirectObjProp(rhsRec, k, state);
    if (propRec) {
      mergeRecInto(out, propRec, 0);
    } else {
      if (rhsRec.objOverflow) mergeRecInto(out, rhsRec.objOverflow, 0);
      if (rhsRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW)) {
        out.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
        markFoldOverflow(state);
      }
      if (rhsRec.flags.has(OBJ_FLAG.CALLABLE_OVERFLOW)) out.flags.add(OBJ_FLAG.CALLABLE_OVERFLOW);
      if (rhsRec.flags.has(OBJ_FLAG.HAS_UNRESOLVED_VALUE)) out.flags.add(OBJ_FLAG.HAS_UNRESOLVED_VALUE);
    }
    if (rhsRec.exportOriginPaths.size > 0) {
      mergeRecInto(out, propagateExportOriginPath(rhsRec, null, k), 0);
    }
  }
  return out;
}

function applyArrayPatternFromRec(lhs, safeRec, state, emitFn, depth) {
  const isDomList = Boolean(safeRec && safeRec.flags && safeRec.flags.has(OBJ_FLAG.DOM_EL_LIST));
  const hasOrigin = Boolean(safeRec && safeRec.exportOriginPaths && safeRec.exportOriginPaths.size > 0);
  for (let i = 0; i < lhs.elements.length; i += 1) {
    const el = lhs.elements[i];
    if (!el) continue;
    if (el.type === 'RestElement') {
      const restRec = createEmptyRec();
      restRec.arrItems = safeRec.arrItems.slice(i, i + MAX_ARR_ITEMS).map((item) => cloneRec(item));
      if (safeRec.arrItems.length > i + MAX_ARR_ITEMS) {
        for (let j = i + MAX_ARR_ITEMS; j < safeRec.arrItems.length; j += 1) {
          mergeIntoOverflowSlot(restRec, OVERFLOW_SLOT.ARR, safeRec.arrItems[j], 0);
        }
        restRec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
      }
      if (safeRec.arrOverflow) {
        mergeIntoOverflowSlot(restRec, OVERFLOW_SLOT.ARR, safeRec.arrOverflow, 0);
        restRec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
      }
      if (safeRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW)) restRec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
      if (safeRec.flags.has(OBJ_FLAG.CALLABLE_OVERFLOW)) restRec.flags.add(OBJ_FLAG.CALLABLE_OVERFLOW);
      if (isDomList) restRec.flags.add(OBJ_FLAG.DOM_EL_LIST);
      applyPatternFromRec(el.argument, restRec, state, emitFn, depth + 1);
    } else {
      const rawItem =
        i < safeRec.arrItems.length
          ? cloneRec(safeRec.arrItems[i])
          : safeRec.arrOverflow
            ? cloneRec(safeRec.arrOverflow)
            : createEmptyRec();
      const slot = i < safeRec.arrItems.length ? safeRec.arrItems[i] : null;
      const ovSafeForTupleSlot0 =
        !safeRec.arrOverflow ||
        (i === 0 &&
          Boolean(safeRec[SAFE_TUPLE_SLOT0_SYM]) &&
          (isEmptyFoldOverflowOnlyRec(safeRec.arrOverflow) || isCleanBenignTupleSlot0Item(safeRec.arrOverflow)));
      const isExactBenignSlot = Boolean(
        slot &&
          ovSafeForTupleSlot0 &&
          safeRec.flags.has(OBJ_FLAG.ARRAY_PROTO) &&
          slot.constVals.size > 0 &&
          !slot.flags.has(OBJ_FLAG.FOLD_OVERFLOW) &&
          !slot.flags.has(OBJ_FLAG.HAS_UNRESOLVED_VALUE) &&
          !slot.flags.has(OBJ_FLAG.NON_EXACT_STRING) &&
          !slot.flags.has(OBJ_FLAG.DYNAMIC_STRING) &&
          Array.from(slot.constVals).every(isBenignOverflowDropString)
      );
      if (safeRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW) && !isExactBenignSlot) {
        rawItem.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
      }
      const itemRec = hasOrigin ? propagateExportOriginPath(safeRec, rawItem, i) : rawItem;
      if (isDomList) itemRec.flags.add(OBJ_FLAG.DOM_EL);
      applyPatternFromRec(el, itemRec, state, emitFn, depth + 1);
    }
  }
}

function applyObjectPatternFromRec(lhs, safeRec, state, emitFn, depth) {
  const usedKeys = new Set();
  for (const lp of lhs.properties) {
    if (!lp) continue;
    if (lp.type === 'RestElement') {
      const restRec = createEmptyRec();
      for (const [k, v] of safeRec.objProps.entries()) {
        if (!usedKeys.has(k)) restRec.objProps.set(k, cloneRec(v));
      }
      if (safeRec.objOverflow) {
        restRec.objOverflow = cloneRec(safeRec.objOverflow);
        restRec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
      }
      if (safeRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW)) restRec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
      if (safeRec.flags.has(OBJ_FLAG.CALLABLE_OVERFLOW)) restRec.flags.add(OBJ_FLAG.CALLABLE_OVERFLOW);
      if (safeRec.flags.has(OBJ_FLAG.HAS_DYNAMIC_KEY)) restRec.flags.add(OBJ_FLAG.HAS_DYNAMIC_KEY);
      applyPatternFromRec(lp.argument, restRec, state, emitFn, depth + 1);
      continue;
    }
    const lKeys = extractPatternPropKeys(lp, state);
    const keyIsDefinitive =
      !lp.computed ||
      (lKeys.length === 1 &&
        !hasNonExactPropertyFlag(lp.key, state) &&
        !hasRecOverflowOrUnresolved(extractAstRhsRec(lp.key, state, 1)));
    if (keyIsDefinitive) {
      for (const k of lKeys) usedKeys.add(k);
    }
    applyPatternFromRec(lp.value, buildSpecialDestructRec(lKeys, safeRec, state), state, emitFn, depth + 1);
  }
}

function applyPatternFromRec(lhs, rec, state, emitFn, depth = 0) {
  if (!lhs || typeof lhs !== 'object') return;
  if (depth > 12) {
    markFoldOverflow(state);
    const ov = makeOverflowRec();
    for (const name of collectPatternBindingNames(lhs, [], 0, state)) emitFn(name, ov, false);
    return;
  }
  const safeRec = rec || createEmptyRec();
  if (lhs.type === 'Identifier') {
    emitFn(lhs.name, safeRec, false);
  } else if (lhs.type === 'AssignmentPattern') {
    applyPatternFromRec(lhs.left, safeRec, state, emitFn, depth + 1);
    if (lhs.right) {
      applyPatternFromRec(lhs.left, extractAstRhsRec(lhs.right, state, depth + 1), state, (n, r) => emitFn(n, r, true), depth + 1);
    }
  } else if (lhs.type === 'ArrayPattern' && Array.isArray(lhs.elements)) {
    applyArrayPatternFromRec(lhs, safeRec, state, emitFn, depth);
  } else if (lhs.type === 'ObjectPattern' && Array.isArray(lhs.properties)) {
    applyObjectPatternFromRec(lhs, safeRec, state, emitFn, depth);
  }
}

function buildMemberPlusAssignRec(prevPropRec, rhsRec, assignNode = null, inLoop = false) {
  const canDedupe = Boolean(!inLoop && assignNode);
  const rawPrevExact = Array.from(prevPropRec.constVals);
  const prevExact =
    canDedupe && prevPropRec._plusOrigins
      ? rawPrevExact.filter((s) => {
          const orig = prevPropRec._plusOrigins.get(s);
          return !orig || !orig.has(assignNode);
        })
      : rawPrevExact;
  const rhsExact = recToCoercibleStrings(rhsRec);
  const combined = createEmptyRec();
  const mono = concatPrefixMonoid(
    { exact: prevExact, prefixes: Array.from(prevPropRec.prefixVals) },
    { exact: rhsExact, prefixes: Array.from(rhsRec.prefixVals) }
  );
  for (const s of mono.exact) combined.constVals.add(s);
  for (const p of mono.prefixes) combined.prefixVals.add(p);
  if (canDedupe && mono.exact.length > 0 && rhsExact.length > 0) {
    const origins = new Map();
    for (const prevStr of prevExact) {
      const prevSet = prevPropRec._plusOrigins ? prevPropRec._plusOrigins.get(prevStr) : null;
      for (const rStr of rhsExact) {
        const outStr = prevStr + rStr;
        if (!combined.constVals.has(outStr)) continue;
        let nextSet = origins.get(outStr);
        if (!nextSet) {
          nextSet = prevSet ? new Set(prevSet) : new Set();
          nextSet.add(assignNode);
          origins.set(outStr, nextSet);
        } else {
          for (const existing of Array.from(nextSet)) {
            if (existing !== assignNode && (!prevSet || !prevSet.has(existing))) nextSet.delete(existing);
          }
        }
      }
    }
    if (origins.size > 0) combined._plusOrigins = origins;
  }
  for (const src of [prevPropRec, rhsRec]) {
    if (!src || !src.flags) continue;
    if (src.flags.has(OBJ_FLAG.FOLD_OVERFLOW)) combined.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
    if (src.flags.has(OBJ_FLAG.NON_EXACT_STRING)) combined.flags.add(OBJ_FLAG.NON_EXACT_STRING);
    if (src.flags.has(OBJ_FLAG.DYNAMIC_STRING)) combined.flags.add(OBJ_FLAG.DYNAMIC_STRING);
  }
  return combined;
}

function applyMemberIndexWrite(targetRec, propNode, rhsRec, state) {
  let mutated = false;
  targetRec._initArrayNodes = undefined;
  for (const idx of collectNumericIndexCandidates(propNode, state, 1)) {
    if (!Number.isInteger(idx) || idx < 0) continue;
    if (idx >= MAX_ARR_ITEMS) {
      if (mergeIntoOverflowSlot(targetRec, OVERFLOW_SLOT.ARR, rhsRec, 0)) mutated = true;
      continue;
    }
    while (targetRec.arrItems.length <= idx) targetRec.arrItems.push(createEmptyRec());
    mergeRecInto(targetRec.arrItems[idx], rhsRec, 0);
    mutated = true;
  }
  return mutated;
}

function isPreservedInternalPropKey(prop) {
  return (
    typeof prop === 'string' &&
    (prop === INTERNAL_SENTINEL_KEYS.PROTO_INHERITED_KEYS ||
      prop === INTERNAL_SENTINEL_KEYS.NON_ENUMERABLE_KEYS ||
      prop.startsWith(INTERNAL_SENTINEL_KEYS.CONTAINER_ALIAS_REF) ||
      prop.startsWith(INTERNAL_SENTINEL_KEYS.SETTER_PREFIX) ||
      prop.startsWith(INTERNAL_SENTINEL_KEYS.GETTER_PREFIX) ||
      prop.startsWith('__proxy_'))
  );
}

function setPropOnTargetRec(targetRec, prop, valRec) {
  if (
    !targetRec.objProps.has(prop) &&
    targetRec.objProps.size >= MAX_OBJ_KEYS &&
    !isSecurityRelevantObjKey(prop) &&
    !isPreservedInternalPropKey(prop)
  ) {
    mergeIntoOverflowSlot(targetRec, OVERFLOW_SLOT.OBJ, valRec, 0);
    return;
  }
  mergeObjPropKeyPreserving(targetRec.objProps, prop, valRec, targetRec);
}

function mergeProtoRecIntoTarget(protoRec, targetRec) {
  if (!protoRec) return;
  for (const [k, v] of protoRec.objProps.entries()) setPropOnTargetRec(targetRec, k, v);
  if (protoRec.objOverflow) mergeIntoOverflowSlot(targetRec, OVERFLOW_SLOT.OBJ, protoRec.objOverflow, 0);
  for (const f of protoRec.flags) targetRec.flags.add(f);
}

function syncArrayPropWriteToLeaf(leafRec, propKey, valRec, state) {
  const isArrLike =
    leafRec.arrItems.length > 0 ||
    leafRec.flags.has(OBJ_FLAG.ARRAY_PROTO) ||
    Boolean(leafRec.arrOverflow);
  if (!isArrLike || typeof propKey !== 'string') return false;
  if (propKey === 'length') {
    if (!valRec || hasRecOverflowOrNonExactIndex(valRec)) {
      return poisonMutatedContainerRec(leafRec, false);
    }
    const nums = recToCoercibleNumbers(valRec, state);
    if (nums.length === 0 || nums.some((n) => !Number.isInteger(n) || n < 0 || n > 0xffffffff)) {
      return poisonMutatedContainerRec(leafRec, false);
    }
    if (nums.length === 1) {
      const targetLen = nums[0];
      if (targetLen < leafRec.arrItems.length) {
        return poisonMutatedContainerRec(leafRec, false);
      }
      return false;
    }
    if (nums.some((n) => n < leafRec.arrItems.length)) {
      return poisonMutatedContainerRec(leafRec, false);
    }
    return false;
  }
  if (!CANONICAL_ARRAY_INDEX_RE.test(propKey)) return false;
  const idx = Number(propKey);
  if (idx < 0 || idx > 0xfffffffe) return false;
  if (idx < MAX_ARR_ITEMS) {
    while (leafRec.arrItems.length <= idx) leafRec.arrItems.push(createEmptyRec());
    mergeRecInto(leafRec.arrItems[idx], valRec, 0);
  } else {
    mergeIntoOverflowSlot(leafRec, OVERFLOW_SLOT.ARR, valRec, 0);
    leafRec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
  }
  return true;
}

function applyMemberWriteToRec(targetRec, memberNode, rhsRec, state, operator, rhsNode = null, inLoop = false, replaceInPass = false, assignNode = null) {
  let mutated = false;
  const effectiveRhs =
    isRecEmpty(rhsRec) && rhsNode
      ? (() => {
          const unresolved = createEmptyRec();
          unresolved.flags.add(OBJ_FLAG.HAS_UNRESOLVED_VALUE);
          return unresolved;
        })()
      : rhsRec;
  const symProps = memberNode.computed ? extractSymbolPropKeys(memberNode.property, state) : [];
  const rawProps = extractMemberPropertyCandidates(memberNode, state);
  const props = symProps.length > 0 ? rawProps.filter((p) => !symProps.includes(p)) : rawProps;
  for (const symKey of symProps) {
    setMetaProp(targetRec, symKey, effectiveRhs);
    mutated = true;
  }
  for (const prop of props) {
    if (CANONICAL_ARRAY_INDEX_RE.test(prop)) targetRec._initArrayNodes = undefined;
    const valToSet =
      operator === '+=' && targetRec.objProps.has(prop)
        ? buildMemberPlusAssignRec(targetRec.objProps.get(prop), effectiveRhs, assignNode, inLoop)
        : effectiveRhs;
    if (replaceInPass && (operator === '=' || operator === '+=')) {
      if (!targetRec.objProps.has(prop) && targetRec.objProps.size >= MAX_OBJ_KEYS && !isSecurityRelevantObjKey(prop)) {
        mergeIntoOverflowSlot(targetRec, OVERFLOW_SLOT.OBJ, valToSet, 0);
      } else {
        targetRec.objProps.set(prop, cloneRec(valToSet, 0, new Map([[targetRec, targetRec]])));
      }
    } else {
      setPropOnTargetRec(targetRec, prop, valToSet);
    }
    if (prop === 'length') {
      syncArrayPropWriteToLeaf(targetRec, prop, valToSet, state);
    }
    if (prop === '__proto__' && operator === '=') {
      mergeProtoRecIntoTarget(effectiveRhs, targetRec);
      if (rhsNode) addProtoRefsFromNode(rhsNode, targetRec, state);
    }
    mutated = true;
  }
  if (memberNode.computed) {
    const idxMutated = applyMemberIndexWrite(targetRec, memberNode.property, rhsRec, state);
    if (idxMutated) mutated = true;
    const isByteArrOrLoop = targetRec.flags.has(OBJ_FLAG.BYTE_ARRAY) || (inLoop && (targetRec.arrItems.length > 0 || idxMutated));
    if (isByteArrOrLoop) {
      targetRec.flags.add(OBJ_FLAG.NON_EXACT_STRING);
      targetRec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
      mutated = true;
    }
    const propRec = extractAstRhsRec(memberNode.property, state, 1);
    const hasUnresolvedKey =
      (props.length === 0 && symProps.length === 0) ||
      Boolean(propRec && (propRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW) || propRec.flags.has(OBJ_FLAG.NON_EXACT_STRING)));
    if (hasUnresolvedKey && !idxMutated) {
      targetRec.flags.add(OBJ_FLAG.HAS_DYNAMIC_KEY);
      mergeIntoOverflowSlot(targetRec, OVERFLOW_SLOT.OBJ, rhsRec, 0);
      if (targetRec.arrItems.length > 0 || targetRec.flags.has(OBJ_FLAG.BYTE_ARRAY)) {
        targetRec.flags.add(OBJ_FLAG.NON_EXACT_STRING);
        targetRec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
      }
      mutated = true;
    }
  }
  return mutated;
}

function hasBundleContainerMeta(rec) {
  if (!rec) return false;
  return (
    rec.exportOriginPaths.size > 0 ||
    rec.cjsExportMods.size > 0 ||
    rec.cjsModuleMods.size > 0 ||
    rec.flags.has(OBJ_FLAG.GLOBAL)
  );
}

function widenExternalExportMutation(targetRec, incomingRec, fpRound) {
  if (!targetRec || !incomingRec || fpRound < 1) return incomingRec;
  let cloned = null;
  const ensureClone = () => {
    if (!cloned) cloned = cloneRec(incomingRec, 0);
    return cloned;
  };
  const clampContainer = (tgt, inc, depth) => {
    if (!tgt || !inc || depth > 4) return;
    if (tgt.arrItems.length > 0 && inc.arrItems.length > tgt.arrItems.length) {
      for (let i = tgt.arrItems.length; i < inc.arrItems.length; i += 1) {
        mergeIntoOverflowSlot(inc, OVERFLOW_SLOT.ARR, inc.arrItems[i], 0);
      }
      inc.arrItems = inc.arrItems.slice(0, tgt.arrItems.length);
      inc.flags.add(OBJ_FLAG.NON_EXACT_STRING);
      inc.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
    }
    for (const [k, incChild] of inc.objProps.entries()) {
      const tgtChild = tgt.objProps.get(k);
      if (tgtChild) clampContainer(tgtChild, incChild, depth + 1);
    }
  };
  const needsClamp = (tgt, inc, depth) => {
    if (!tgt || !inc || depth > 4) return false;
    if (tgt.arrItems.length > 0 && inc.arrItems.length > tgt.arrItems.length) return true;
    for (const [k, incChild] of inc.objProps.entries()) {
      const tgtChild = tgt.objProps.get(k);
      if (tgtChild && needsClamp(tgtChild, incChild, depth + 1)) return true;
    }
    return false;
  };
  if (needsClamp(targetRec, incomingRec, 0)) {
    clampContainer(targetRec, ensureClone(), 0);
    return cloned;
  }
  return incomingRec;
}

function recordExportKeyMutation(bundleCtx, modKey, keyOrNull) {
  if (!bundleCtx || !modKey || !bundleCtx.roundMutatedExportKeys) return;
  let set = bundleCtx.roundMutatedExportKeys.get(modKey);
  if (!set) {
    set = new Set();
    bundleCtx.roundMutatedExportKeys.set(modKey, set);
  }
  set.add(keyOrNull);
}

function snapshotRecSizes(rec) {
  return {
    constSize: rec.constVals.size,
    prefixSize: rec.prefixVals.size,
    coercedSize: rec.coercedVals.size,
    numSize: rec.numVals.size,
    flagSize: rec.flags.size,
    tagSize: rec.specialTags.size,
    protoSize: rec.protoRefs.size,
    defSize: rec.deferredIds.size,
    setSize: rec.settlerIds.size,
    cjsExpSize: rec.cjsExportMods.size,
    cjsModSize: rec.cjsModuleMods.size,
    origSize: rec.exportOriginPaths.size,
    bcLen: rec.boundCalls.length,
    rxLen: rec.regexVals.length,
    fnLen: rec.fnNodes.length,
    clsLen: rec.classNodes.length,
    bfnLen: rec.boundFnNodes.length,
    arrLen: rec.arrItems.length,
    propSize: rec.objProps.size,
    hasArrOv: Boolean(rec.arrOverflow),
    hasObjOv: Boolean(rec.objOverflow),
  };
}

function hasRecSizesChanged(cur, prev) {
  return (
    cur.constVals.size !== prev.constSize ||
    cur.prefixVals.size !== prev.prefixSize ||
    cur.coercedVals.size !== prev.coercedSize ||
    cur.numVals.size !== prev.numSize ||
    cur.flags.size !== prev.flagSize ||
    cur.specialTags.size !== prev.tagSize ||
    cur.protoRefs.size !== prev.protoSize ||
    cur.deferredIds.size !== prev.defSize ||
    cur.settlerIds.size !== prev.setSize ||
    cur.cjsExportMods.size !== prev.cjsExpSize ||
    cur.cjsModuleMods.size !== prev.cjsModSize ||
    cur.exportOriginPaths.size !== prev.origSize ||
    cur.boundCalls.length !== prev.bcLen ||
    cur.regexVals.length !== prev.rxLen ||
    cur.fnNodes.length !== prev.fnLen ||
    cur.classNodes.length !== prev.clsLen ||
    cur.boundFnNodes.length !== prev.bfnLen ||
    cur.arrItems.length !== prev.arrLen ||
    cur.objProps.size !== prev.propSize ||
    Boolean(cur.arrOverflow) !== prev.hasArrOv ||
    Boolean(cur.objOverflow) !== prev.hasObjOv
  );
}

function mergeRecIntoExportRoot(targetRec, incomingRec, bundleCtx, modKey) {
  if (!targetRec || !incomingRec) return false;
  const prevObjPropsKeys = new Set(targetRec.objProps.keys());
  const prevSnapshot = new Map();
  for (const k of incomingRec.objProps.keys()) {
    if (targetRec.objProps.has(k)) {
      prevSnapshot.set(k, snapshotRecSizes(targetRec.objProps.get(k)));
    }
  }
  const prevRootMeta = snapshotRecSizes(targetRec);
  const changed = mergeRecInto(targetRec, incomingRec, 0);
  if (!changed) return false;
  const rootChanged = hasRecSizesChanged(targetRec, prevRootMeta);
  let recordedAnyKey = false;
  for (const k of incomingRec.objProps.keys()) {
    if (!prevObjPropsKeys.has(k)) {
      recordExportKeyMutation(bundleCtx, modKey, k);
      recordedAnyKey = true;
      continue;
    }
    const prev = prevSnapshot.get(k);
    const cur = targetRec.objProps.get(k);
    if (cur && prev && hasRecSizesChanged(cur, prev)) {
      recordExportKeyMutation(bundleCtx, modKey, k);
      recordedAnyKey = true;
    }
  }
  if (!recordedAnyKey && !rootChanged) {
    // Deep mutation inside an existing property; record each incoming property key
    for (const k of incomingRec.objProps.keys()) {
      recordExportKeyMutation(bundleCtx, modKey, k);
      recordedAnyKey = true;
    }
  }
  if (rootChanged || !recordedAnyKey) recordExportKeyMutation(bundleCtx, modKey, null);
  return true;
}

function mergeIntoExportPathTarget(rootExportRec, segs, mutatedRec, fpRound = 0, isCrossModule = false, bundleCtx = null, modKey = null) {
  if (!rootExportRec) return false;
  if (segs.length === 0) {
    const eff = isCrossModule ? widenExternalExportMutation(rootExportRec, mutatedRec, fpRound) : mutatedRec;
    return mergeRecIntoExportRoot(rootExportRec, eff, bundleCtx, modKey);
  }
  let cur = rootExportRec;
  for (let i = 0; i < segs.length; i += 1) {
    const seg = segs[i];
    if (/^\d+$/.test(seg)) {
      const idx = Number.parseInt(seg, 10);
      if (idx >= MAX_ARR_ITEMS) {
        if (!cur.arrOverflow) cur.arrOverflow = createEmptyRec();
        cur = cur.arrOverflow;
        continue;
      }
      while (cur.arrItems.length <= idx) cur.arrItems.push(createEmptyRec());
      cur = cur.arrItems[idx];
      continue;
    }
    if (!cur.objProps.has(seg)) {
      if (cur.objProps.size >= MAX_OBJ_KEYS && !isSecurityRelevantObjKey(seg)) {
        if (!cur.objOverflow) cur.objOverflow = createEmptyRec();
        cur = cur.objOverflow;
        continue;
      }
      cur.objProps.set(seg, createEmptyRec());
    }
    cur = cur.objProps.get(seg);
  }
  const effectiveMut = isCrossModule ? widenExternalExportMutation(cur, mutatedRec, fpRound) : mutatedRec;
  const changed = mergeRecInto(cur, effectiveMut, 0);
  if (changed && bundleCtx && modKey) {
    recordExportKeyMutation(bundleCtx, modKey, /^\d+$/.test(segs[0]) ? null : segs[0]);
  }
  return changed;
}

function backMergeGlobalRec(sharedGlobalRec, mutatedRec, globalWriteFilter = null) {
  let changed = false;
  for (const [k, v] of mutatedRec.objProps.entries()) {
    if (globalWriteFilter && globalWriteFilter.keys && !globalWriteFilter.keys.has(k)) continue;
    if (sharedGlobalRec.objProps.has(k)) {
      changed = mergeRecInto(sharedGlobalRec.objProps.get(k), v, 0) || changed;
    } else if (sharedGlobalRec.objProps.size >= MAX_OBJ_KEYS && !isSecurityRelevantObjKey(k)) {
      changed = mergeIntoOverflowSlot(sharedGlobalRec, OVERFLOW_SLOT.OBJ, v, 0) || changed;
    } else {
      sharedGlobalRec.objProps.set(k, cloneRec(v, 0));
      changed = true;
    }
  }
  const allowOv = !globalWriteFilter || globalWriteFilter.includeOverflow !== false;
  const allowFlags = !globalWriteFilter || globalWriteFilter.includeFlags !== false;
  if (allowOv && mutatedRec.objOverflow) {
    changed = mergeIntoOverflowSlot(sharedGlobalRec, OVERFLOW_SLOT.OBJ, mutatedRec.objOverflow, 0) || changed;
  }
  if (allowFlags && mutatedRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW) && !sharedGlobalRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW)) {
    sharedGlobalRec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
    changed = true;
  }
  if (allowFlags && mutatedRec.flags.has(OBJ_FLAG.HAS_DYNAMIC_KEY) && !sharedGlobalRec.flags.has(OBJ_FLAG.HAS_DYNAMIC_KEY)) {
    sharedGlobalRec.flags.add(OBJ_FLAG.HAS_DYNAMIC_KEY);
    changed = true;
  }
  return changed;
}

function backMergeBundleSideEffects(mutatedRec, state, { isUnconditionalModuleExportsAssign = false, globalWriteFilter = null } = {}) {
  if (!mutatedRec) return false;
  const root = getRootEvalState(state);
  const bCtx = root ? root.bundleCtx : null;
  let changed = false;
  if (!bCtx) {
    if (root && root.sharedGlobalRec && mutatedRec.flags.has(OBJ_FLAG.GLOBAL) && mutatedRec !== root.sharedGlobalRec) {
      return backMergeGlobalRec(root.sharedGlobalRec, mutatedRec, globalWriteFilter);
    }
    return false;
  }

  const fpRound = state && typeof state.fpRound === 'number' ? state.fpRound : 0;
  const curModKey = state && state.moduleKey ? state.moduleKey : null;
  for (const modKey of mutatedRec.cjsExportMods) {
    const isCrossModule = Boolean(curModKey && modKey && curModKey !== modKey);
    const initRec = bCtx.moduleInitialExportsRecs.get(modKey);
    const effForInit = isCrossModule && initRec ? widenExternalExportMutation(initRec, mutatedRec, fpRound) : mutatedRec;
    if (initRec && mergeRecIntoExportRoot(initRec, effForInit, bCtx, modKey)) {
      changed = true;
      if (bCtx.onBundleMutation) bCtx.onBundleMutation(modKey);
    }
    if (!bCtx.unconditionalModuleExportsReplaced.has(modKey)) {
      const expRec = bCtx.moduleExportRecs.get(modKey);
      const effForExp = isCrossModule && expRec ? widenExternalExportMutation(expRec, mutatedRec, fpRound) : mutatedRec;
      if (expRec && mergeRecIntoExportRoot(expRec, effForExp, bCtx, modKey)) {
        changed = true;
        if (bCtx.onBundleMutation) bCtx.onBundleMutation(modKey);
      }
    }
  }

  for (const modKey of mutatedRec.cjsModuleMods) {
    const modExports = mutatedRec.objProps.get('exports');
    if (!modExports) continue;
    if (isUnconditionalModuleExportsAssign && !bCtx.unconditionalModuleExportsReplaced.has(modKey)) {
      const nextExp = cloneRec(modExports, 0);
      nextExp.exportOriginPaths.add(modKey);
      bCtx.moduleExportRecs.set(modKey, nextExp);
      bCtx.unconditionalModuleExportsReplaced.add(modKey);
      recordExportKeyMutation(bCtx, modKey, null);
      changed = true;
      if (bCtx.onBundleMutation) bCtx.onBundleMutation(modKey);
    } else {
      const expRec = bCtx.moduleExportRecs.get(modKey);
      const isCrossModule = Boolean(curModKey && modKey && curModKey !== modKey);
      const effExports = isCrossModule && expRec ? widenExternalExportMutation(expRec, modExports, fpRound) : modExports;
      if (expRec && mergeRecIntoExportRoot(expRec, effExports, bCtx, modKey)) {
        changed = true;
        if (bCtx.onBundleMutation) bCtx.onBundleMutation(modKey);
      }
    }
  }

  for (const originPath of mutatedRec.exportOriginPaths) {
    const parts = originPath.split('\0');
    const modKey = parts[0];
    const segs = parts.slice(1);
    const isCrossModule = Boolean(curModKey && modKey && curModKey !== modKey);
    const expRec = bCtx.moduleExportRecs.get(modKey);
    if (expRec && mergeIntoExportPathTarget(expRec, segs, mutatedRec, fpRound, isCrossModule, bCtx, modKey)) {
      changed = true;
      if (bCtx.onBundleMutation) bCtx.onBundleMutation(modKey);
    }
    const initRec = bCtx.moduleInitialExportsRecs.get(modKey);
    if (initRec && initRec !== expRec && mergeIntoExportPathTarget(initRec, segs, mutatedRec, fpRound, isCrossModule, bCtx, modKey)) {
      changed = true;
      if (bCtx.onBundleMutation) bCtx.onBundleMutation(modKey);
    }
  }

  const targetGlobal = bCtx.sharedGlobalRec || (root ? root.sharedGlobalRec : null);
  if (mutatedRec.flags.has(OBJ_FLAG.GLOBAL) && targetGlobal && mutatedRec !== targetGlobal) {
    if (backMergeGlobalRec(targetGlobal, mutatedRec, globalWriteFilter)) {
      changed = true;
      if (bCtx.sharedGlobalRec && bCtx.onBundleMutation) bCtx.onBundleMutation(null);
    }
  }
  return changed;
}

const MAX_CONTAINER_PATH_DEPTH = 32;

function resolveReturnedIdentTarget(callNode, state, depth = 0) {
  if (depth > 4 || !callNode || callNode.type !== 'CallExpression' || !callNode.callee) return null;
  const { fnNodes, boundFns } = resolveUserCallTargets(callNode.callee, state, 1);
  let fn = null;
  let effectiveArgs = Array.isArray(callNode.arguments) ? callNode.arguments : [];
  if (fnNodes.length === 1 && boundFns.length === 0) {
    fn = fnNodes[0];
  } else if (fnNodes.length === 0 && boundFns.length === 1) {
    fn = boundFns[0].fnNode;
    const boundNodes = Array.isArray(boundFns[0].argNodes) ? boundFns[0].argNodes : [];
    effectiveArgs = boundNodes.concat(effectiveArgs);
  } else {
    return null;
  }
  if (!fn || !fn.body) return null;
  let retName = null;
  if (fn.body.type === 'Identifier') {
    retName = fn.body.name;
  } else if (fn.body.type === 'BlockStatement' && Array.isArray(fn.body.body) && fn.body.body.length >= 1) {
    const aliases = new Map();
    const walkStmts = (stmts, d) => {
      if (d > 4) return null;
      for (const stmt of stmts) {
        if (!stmt) continue;
        if (stmt.type === 'VariableDeclaration' && Array.isArray(stmt.declarations)) {
          for (const dd of stmt.declarations) {
            if (dd && dd.id && dd.id.type === 'Identifier' && dd.init && dd.init.type === 'Identifier') {
              aliases.set(dd.id.name, aliases.get(dd.init.name) || dd.init.name);
            }
          }
        } else if (stmt.type === 'ReturnStatement' && stmt.argument) {
          if (stmt.argument.type === 'Identifier') {
            const rn = stmt.argument.name;
            return aliases.get(rn) || rn;
          }
          if (stmt.argument.type === 'MemberExpression') {
            return null;
          }
          return null;
        } else if (stmt.type === 'IfStatement') {
          const cons = stmt.consequent && stmt.consequent.type === 'BlockStatement' ? stmt.consequent.body : stmt.consequent ? [stmt.consequent] : [];
          const hit = walkStmts(cons, d + 1);
          if (hit) return hit;
          if (stmt.alternate) {
            const alt = stmt.alternate.type === 'BlockStatement' ? stmt.alternate.body : [stmt.alternate];
            const altHit = walkStmts(alt, d + 1);
            if (altHit) return altHit;
          }
        }
      }
      return null;
    };
    retName = walkStmts(fn.body.body, 0);
  }
  if (!retName) return null;
  const params = Array.isArray(fn.params) ? fn.params : [];
  for (let pIdx = 0; pIdx < params.length; pIdx += 1) {
    const param = params[pIdx];
    if (param && param.type === 'Identifier' && param.name === retName) {
      const argNode = pIdx < effectiveArgs.length ? effectiveArgs[pIdx] : null;
      if (argNode && argNode.type === 'Identifier') return argNode.name;
      if (argNode && argNode.type === 'CallExpression') return resolveReturnedIdentTarget(argNode, state, depth + 1);
      return null;
    }
  }
  return retName;
}

function extractContainerAccessPath(expr, state) {
  const segments = [];
  let cur = expr;
  while (cur && cur.type === 'MemberExpression' && segments.length < MAX_CONTAINER_PATH_DEPTH) {
    segments.push({
      memberNode: cur,
      props: extractMemberPropertyCandidates(cur, state),
      idxs: cur.computed ? collectNumericIndexCandidates(cur.property, state, 1) : [],
    });
    cur = cur.object;
  }
  const truncated = Boolean(cur && cur.type === 'MemberExpression') || segments.length > MAX_REC_STRUCT_DEPTH;
  while (cur && cur.type === 'MemberExpression') cur = cur.object;
  if (!cur) return null;
  if (cur.type === 'Identifier') {
    segments.reverse();
    return { rootKind: 'ident', rootName: cur.name, rootRec: null, segments, truncated };
  }
  if (cur.type === 'ThisExpression') {
    segments.reverse();
    return { rootKind: 'this', rootName: null, rootRec: state && state.thisRec ? state.thisRec : null, segments, truncated };
  }
  if (cur.type === 'CallExpression') {
    const retIdent = resolveReturnedIdentTarget(cur, state);
    if (retIdent) {
      segments.reverse();
      return { rootKind: 'ident', rootName: retIdent, rootRec: null, segments, truncated };
    }
    const callRec = extractAstRhsRec(cur, state, 1);
    if (hasBundleContainerMeta(callRec)) {
      segments.reverse();
      return { rootKind: 'expr', rootName: null, rootRec: callRec, segments, truncated };
    }
  }
  return null;
}

function resolveContainerRootRec(pathInfo, state) {
  if (!pathInfo) return null;
  if (pathInfo.rootKind === 'ident') return getBindingRec(state, pathInfo.rootName);
  if (pathInfo.rootKind === 'this') return state && state.thisRec ? state.thisRec : null;
  return pathInfo.rootRec || null;
}

function linkCrossModuleOriginToTarget(srcRec, originPath, state) {
  if (!srcRec || !originPath || !state) return;
  const root = getRootEvalState(state);
  const bCtx = root ? root.bundleCtx : null;
  if (!bCtx || !bCtx.moduleExportRecs) return;
  for (const existingOrigin of srcRec.exportOriginPaths) {
    if (existingOrigin === originPath) continue;
    const parts = existingOrigin.split('\0');
    const targetModKey = parts[0];
    if (!targetModKey) continue;
    const expRec = bCtx.moduleExportRecs.get(targetModKey);
    if (!expRec) continue;
    let cur = expRec;
    for (let i = 1; i < parts.length && cur; i += 1) {
      const seg = parts[i];
      if (/^\d+$/.test(seg)) cur = cur.arrItems[Number.parseInt(seg, 10)] || null;
      else cur = cur.objProps.get(seg) || null;
    }
    if (!cur) continue;
    if (cur.exportOriginPaths.size < MAX_EXPORT_ORIGIN_PATHS && !cur.exportOriginPaths.has(originPath)) {
      cur.exportOriginPaths.add(originPath);
      state._exportOriginAdded = true;
    } else if (cur.exportOriginPaths.size >= MAX_EXPORT_ORIGIN_PATHS && !cur.exportOriginPaths.has(originPath)) {
      if (!cur.flags.has(OBJ_FLAG.FOLD_OVERFLOW)) {
        cur.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
        state._exportOriginAdded = true;
      }
    }
    const originParts = originPath.split('\0');
    const originExpRec = originParts[0] ? bCtx.moduleExportRecs.get(originParts[0]) : null;
    if (originExpRec) {
      let originCur = originExpRec;
      for (let i = 1; i < originParts.length && originCur; i += 1) {
        const seg = originParts[i];
        if (/^\d+$/.test(seg)) originCur = originCur.arrItems[Number.parseInt(seg, 10)] || null;
        else originCur = originCur.objProps.get(seg) || null;
      }
      if (originCur && originCur.exportOriginPaths.size < MAX_EXPORT_ORIGIN_PATHS && !originCur.exportOriginPaths.has(existingOrigin)) {
        originCur.exportOriginPaths.add(existingOrigin);
        state._exportOriginAdded = true;
      } else if (originCur && originCur.exportOriginPaths.size >= MAX_EXPORT_ORIGIN_PATHS && !originCur.exportOriginPaths.has(existingOrigin)) {
        if (!originCur.flags.has(OBJ_FLAG.FOLD_OVERFLOW)) {
          originCur.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
          state._exportOriginAdded = true;
        }
      }
    }
  }
}

function addOriginToRecWithOverflow(rec, originPath, state) {
  if (!rec || !originPath) return false;
  if (rec.exportOriginPaths.has(originPath)) return false;
  if (rec.exportOriginPaths.size < MAX_EXPORT_ORIGIN_PATHS) {
    rec.exportOriginPaths.add(originPath);
    return true;
  }
  if (!rec.flags.has(OBJ_FLAG.FOLD_OVERFLOW)) {
    rec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
    markFoldOverflow(state);
    return true;
  }
  return false;
}

function findExportOriginOwnerScope(curScope, name) {
  const declaredOwner = findOwnerScopeInfo(curScope, name, null);
  if (declaredOwner) return declaredOwner;
  if (name !== 'exports' && name !== 'module') return null;
  let root = curScope;
  while (root && root.parent) root = root.parent;
  return root || null;
}

function registerLocalExportOrigin(identName, originPath, state) {
  if (!identName || !originPath || !state || !state.evalScopeInfo) return false;
  if (identName === 'require') return false;
  const owner = findExportOriginOwnerScope(state.evalScopeInfo, identName);
  if (!owner || !owner.localExportOrigins) return false;
  let set = owner.localExportOrigins.get(identName);
  if (!set) {
    set = new Set();
    owner.localExportOrigins.set(identName, set);
  }
  let added = false;
  let addedToPassOnly = false;
  let overflowed = false;
  if (!set.has(originPath)) {
    if (set.size < MAX_EXPORT_ORIGIN_PATHS) {
      set.add(originPath);
      added = true;
    } else {
      overflowed = true;
      if (!owner.overflowedExportOrigins) owner.overflowedExportOrigins = new Set();
      if (!owner.overflowedExportOrigins.has(identName)) {
        owner.overflowedExportOrigins.add(identName);
        added = true;
      }
      const root = getRootEvalState(state);
      const bCtx = root ? root.bundleCtx : null;
      if (bCtx && bCtx.moduleExportRecs) {
        const markPathOv = (p) => {
          const parts = p.split('\0');
          const expRec = bCtx.moduleExportRecs.get(parts[0]);
          if (expRec && mergeIntoExportPathTarget(expRec, parts.slice(1), makeOverflowRec(), 0, false, bCtx, parts[0])) {
            added = true;
          }
        };
        markPathOv(originPath);
        for (const existingPath of set) markPathOv(existingPath);
      }
    }
  }
  const ownerRec = owner.bindings.get(identName);
  if (ownerRec) {
    if (addOriginToRecWithOverflow(ownerRec, originPath, state)) added = true;
    if (overflowed && !ownerRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW)) {
      ownerRec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
      added = true;
    }
    linkCrossModuleOriginToTarget(ownerRec, originPath, state);
  }
  const passRec = state.bindings ? state.bindings.get(identName) : null;
  if (passRec) {
    if (addOriginToRecWithOverflow(passRec, originPath, state)) addedToPassOnly = true;
    if (overflowed && !passRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW)) {
      passRec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
      addedToPassOnly = true;
    }
    linkCrossModuleOriginToTarget(passRec, originPath, state);
  }
  if (added) state._exportOriginAdded = true;
  return added || addedToPassOnly;
}

function attachOriginAtMemberPath(memberNode, baseOriginPath, state, depth) {
  const pathInfo = extractContainerAccessPath(memberNode, state);
  if (pathInfo && pathInfo.rootKind === 'ident' && pathInfo.rootName && state && state.evalScopeInfo) {
    const owner = findOwnerScopeInfo(state.evalScopeInfo, pathInfo.rootName, null);
    const walkAttach = (rootRec, isOwner) => {
      let cur = rootRec;
      for (const seg of pathInfo.segments) {
        if (!cur) return;
        if (seg.props.length === 1) cur = cur.objProps.get(seg.props[0]) || null;
        else if (seg.idxs.length === 1) cur = cur.arrItems[seg.idxs[0]] || null;
        else return;
      }
      if (cur && addOriginToRecWithOverflow(cur, baseOriginPath, state) && isOwner) {
        state._exportOriginAdded = true;
      }
      if (cur) linkCrossModuleOriginToTarget(cur, baseOriginPath, state);
    };
    if (owner && owner.bindings.has(pathInfo.rootName)) walkAttach(owner.bindings.get(pathInfo.rootName), true);
    if (state.bindings && state.bindings.has(pathInfo.rootName)) walkAttach(state.bindings.get(pathInfo.rootName), false);
  }
  const targetRec = evalMemberAccessRec(memberNode, state, depth + 1);
  if (targetRec) {
    addOriginToRecWithOverflow(targetRec, baseOriginPath, state);
    linkCrossModuleOriginToTarget(targetRec, baseOriginPath, state);
  }
}

function collectReturnedOriginExprs(fnNode, baseOriginPath, state, depth, seenFns) {
  if (!fnNode || !fnNode.body || depth > MAX_REC_STRUCT_DEPTH || seenFns.has(fnNode)) return;
  seenFns.add(fnNode);
  if (fnNode.body.type !== 'BlockStatement') {
    collectExportedLocalAliasOrigins(fnNode.body, baseOriginPath, state, depth + 1, seenFns);
    return;
  }
  const scan = (node, steps) => {
    if (!node || typeof node !== 'object' || steps.count >= 64) return;
    if (Array.isArray(node)) {
      for (const item of node) scan(item, steps);
      return;
    }
    if (AST_FUNCTION_TYPES.has(node.type) || node.type === 'ClassDeclaration' || node.type === 'ClassExpression') return;
    steps.count += 1;
    if (node.type === 'ReturnStatement' && node.argument) {
      collectExportedLocalAliasOrigins(node.argument, baseOriginPath, state, depth + 1, seenFns);
      return;
    }
    for (const k of Object.keys(node)) {
      if (!NON_VALUE_SKIP_KEYS.has(k)) scan(node[k], steps);
    }
  };
  scan(fnNode.body, { count: 0 });
}

function collectExportedLocalAliasOrigins(rhsNode, baseOriginPath, state, depth = 0, seenFns = null) {
  if (!rhsNode || !baseOriginPath || depth > MAX_REC_STRUCT_DEPTH) return;
  const visitedFns = seenFns || new Set();
  if (rhsNode.type === 'ChainExpression' && rhsNode.expression) {
    collectExportedLocalAliasOrigins(rhsNode.expression, baseOriginPath, state, depth + 1, visitedFns);
    return;
  }
  if (rhsNode.type === 'SequenceExpression' && Array.isArray(rhsNode.expressions) && rhsNode.expressions.length > 0) {
    collectExportedLocalAliasOrigins(rhsNode.expressions[rhsNode.expressions.length - 1], baseOriginPath, state, depth + 1, visitedFns);
    return;
  }
  if (rhsNode.type === 'ConditionalExpression') {
    collectExportedLocalAliasOrigins(rhsNode.consequent, baseOriginPath, state, depth + 1, visitedFns);
    collectExportedLocalAliasOrigins(rhsNode.alternate, baseOriginPath, state, depth + 1, visitedFns);
    return;
  }
  if (rhsNode.type === 'LogicalExpression') {
    collectExportedLocalAliasOrigins(rhsNode.left, baseOriginPath, state, depth + 1, visitedFns);
    collectExportedLocalAliasOrigins(rhsNode.right, baseOriginPath, state, depth + 1, visitedFns);
    return;
  }
  if (rhsNode.type === 'AssignmentExpression' && rhsNode.right) {
    if (rhsNode.operator === '||=' || rhsNode.operator === '??=' || rhsNode.operator === '&&=') {
      collectExportedLocalAliasOrigins(rhsNode.left, baseOriginPath, state, depth + 1, visitedFns);
    }
    collectExportedLocalAliasOrigins(rhsNode.right, baseOriginPath, state, depth + 1, visitedFns);
    return;
  }
  if (rhsNode.type === 'Identifier') {
    registerLocalExportOrigin(rhsNode.name, baseOriginPath, state);
    return;
  }
  if (rhsNode.type === 'MemberExpression') {
    attachOriginAtMemberPath(rhsNode, baseOriginPath, state, depth);
    return;
  }
  if (rhsNode.type === 'CallExpression') {
    const safeArgs = Array.isArray(rhsNode.arguments) ? rhsNode.arguments : [];
    if (isObjectAssignCallee(rhsNode.callee, state)) {
      for (const a of safeArgs) collectExportedLocalAliasOrigins(a, baseOriginPath, state, depth + 1, visitedFns);
    }
    const { fnNodes, boundFns } = resolveUserCallTargets(rhsNode.callee, state, depth + 1);
    for (const fnNode of fnNodes) collectReturnedOriginExprs(fnNode, baseOriginPath, state, depth + 1, visitedFns);
    for (const bf of boundFns) collectReturnedOriginExprs(bf.fnNode, baseOriginPath, state, depth + 1, visitedFns);
    return;
  }
  if (rhsNode.type === 'ObjectExpression' && Array.isArray(rhsNode.properties)) {
    for (const prop of rhsNode.properties) {
      if (!prop) continue;
      if (prop.type === 'SpreadElement') {
        collectExportedLocalAliasOrigins(prop.argument, baseOriginPath, state, depth + 1, visitedFns);
        continue;
      }
      if (prop.type !== 'Property') continue;
      for (const k of extractPatternPropKeys(prop, state)) {
        collectExportedLocalAliasOrigins(prop.value, `${baseOriginPath}\0${k}`, state, depth + 1, visitedFns);
      }
    }
    return;
  }
  if (rhsNode.type === 'ArrayExpression' && Array.isArray(rhsNode.elements)) {
    for (let i = 0; i < rhsNode.elements.length && i < MAX_ARR_ITEMS; i += 1) {
      const el = rhsNode.elements[i];
      if (!el) continue;
      if (el.type === 'SpreadElement') {
        collectExportedLocalAliasOrigins(el.argument, baseOriginPath, state, depth + 1, visitedFns);
      } else {
        collectExportedLocalAliasOrigins(el, `${baseOriginPath}\0${i}`, state, depth + 1, visitedFns);
      }
    }
  }
}

function registerExportAliasOriginsForTarget(rootRec, pathSegments, rhsNode, state, isModuleExportsDirect = false, lhsProps = []) {
  if (!rootRec || !rhsNode || !state || !state.moduleKey || !state.evalScopeInfo) return;
  const modKey = state.moduleKey;
  const segSuffixParts = [];
  if (Array.isArray(pathSegments)) {
    for (const seg of pathSegments) {
      if (seg.props.length === 1) segSuffixParts.push(seg.props[0]);
      else if (seg.idxs.length === 1) segSuffixParts.push(String(seg.idxs[0]));
      else return;
    }
  }
  if (isModuleExportsDirect && rootRec.cjsModuleMods.has(modKey)) {
    collectExportedLocalAliasOrigins(rhsNode, modKey, state, 0);
    return;
  }
  const isModuleExportBase =
    rootRec.cjsExportMods.has(modKey) ||
    Array.from(rootRec.exportOriginPaths).some((p) => p === modKey || p.startsWith(`${modKey}\0`));
  if (!isModuleExportBase) return;
  const basePaths = [];
  if (rootRec.cjsExportMods.has(modKey)) basePaths.push(modKey);
  for (const p of rootRec.exportOriginPaths) {
    if (p === modKey || p.startsWith(`${modKey}\0`)) {
      if (!basePaths.includes(p)) basePaths.push(p);
    }
  }
  const suffix = segSuffixParts.length > 0 ? `\0${segSuffixParts.join('\0')}` : '';
  const keysToBind = lhsProps.length > 0 ? lhsProps : [null];
  if (basePaths.length > MAX_EXPORT_ORIGIN_PATHS) {
    rootRec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
    markFoldOverflow(state);
  }
  for (const bp of basePaths.slice(0, MAX_EXPORT_ORIGIN_PATHS)) {
    for (const k of keysToBind) {
      const fullPath = k === null ? `${bp}${suffix}` : `${bp}${suffix}\0${k}`;
      collectExportedLocalAliasOrigins(rhsNode, fullPath, state, 0);
    }
  }
}

function attachLocalExportOrigins(rootName, targetRec, state) {
  if (!rootName || !targetRec || !state || !state.evalScopeInfo) return;
  const owner = findExportOriginOwnerScope(state.evalScopeInfo, rootName);
  if (!owner || !owner.localExportOrigins) return;
  if (owner.overflowedExportOrigins && owner.overflowedExportOrigins.has(rootName)) {
    targetRec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
    markFoldOverflow(state);
  }
  const origins = owner.localExportOrigins.get(rootName);
  if (!origins || origins.size === 0) return;
  for (const p of origins) {
    if (targetRec.exportOriginPaths.size >= MAX_EXPORT_ORIGIN_PATHS) {
      if (!targetRec.exportOriginPaths.has(p)) {
        targetRec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
        markFoldOverflow(state);
      }
      continue;
    }
    targetRec.exportOriginPaths.add(p);
  }
}

function unwrapSubarrayObjectExpr(expr, state) {
  let cur = expr;
  for (let hops = 0; hops < 16 && cur && cur.type === 'CallExpression' && cur.callee && cur.callee.type === 'MemberExpression'; hops += 1) {
    if (extractMemberPropertyCandidates(cur.callee, state).includes('subarray')) {
      cur = cur.callee.object;
      continue;
    }
    break;
  }
  return cur;
}

function addByteArrayAliasEdge(fromOwner, fromName, toOwner, toName) {
  if (!fromOwner || !fromOwner.byteArrayAliases || !toOwner || fromName === toName) return;
  let entries = fromOwner.byteArrayAliases.get(fromName);
  if (!entries) {
    entries = [];
    fromOwner.byteArrayAliases.set(fromName, entries);
  }
  if (!entries.some((e) => e.owner === toOwner && e.name === toName) && entries.length < 16) {
    entries.push({ owner: toOwner, name: toName });
  }
}

function recordLocalByteArrayAlias(aliasName, initNode, state) {
  if (!aliasName || !initNode || !state || !state.evalScopeInfo) return;
  const aliasOwner = findOwnerScopeInfo(state.evalScopeInfo, aliasName, null);
  if (!aliasOwner || !aliasOwner.byteArrayAliases) return;
  for (const rawCand of expandAstCandidates(initNode, 0, state)) {
    const cand = unwrapSubarrayObjectExpr(rawCand, state);
    if (!cand || cand.type !== 'Identifier' || cand.name === aliasName) continue;
    const srcRec = getBindingRec(state, cand.name);
    if (!srcRec || !srcRec.flags.has(OBJ_FLAG.BYTE_ARRAY)) continue;
    const srcOwner = findOwnerScopeInfo(state.evalScopeInfo, cand.name, null);
    if (!srcOwner) continue;
    addByteArrayAliasEdge(aliasOwner, aliasName, srcOwner, cand.name);
    addByteArrayAliasEdge(srcOwner, cand.name, aliasOwner, aliasName);
  }
}

function collectTransitiveByteArrayOrigins(startName, state) {
  if (!startName || !state || !state.evalScopeInfo) return [];
  const startOwner = findOwnerScopeInfo(state.evalScopeInfo, startName, null);
  if (!startOwner) return [];
  const queue = [{ owner: startOwner, name: startName }];
  let head = 0;
  const seen = new Set([`${startOwner.id}:${startName}`]);
  const out = [];
  while (head < queue.length && out.length < 16) {
    const cur = queue[head++];
    if (!cur.owner || !cur.owner.byteArrayAliases) continue;
    const linked = cur.owner.byteArrayAliases.get(cur.name);
    if (!linked) continue;
    for (const entry of linked) {
      const key = `${entry.owner.id}:${entry.name}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(entry);
      queue.push(entry);
    }
  }
  return out;
}

function isMutableContainerRec(rec) {
  if (!rec) return false;
  return Boolean(
    rec.flags.has(OBJ_FLAG.PLAIN_OBJECT) ||
      rec.flags.has(OBJ_FLAG.ARRAY_PROTO) ||
      rec.flags.has(OBJ_FLAG.MAP_INSTANCE) ||
      rec.flags.has(OBJ_FLAG.SET_INSTANCE) ||
      rec.flags.has(OBJ_FLAG.BYTE_ARRAY) ||
      rec.objProps.size > 0 ||
      rec.arrItems.length > 0
  );
}

function addContainerAliasEdge(fromOwner, fromName, toOwner, toName) {
  if (!fromOwner || !fromOwner.containerAliases || !toOwner || fromName === toName) return;
  let entries = fromOwner.containerAliases.get(fromName);
  if (!entries) {
    entries = [];
    fromOwner.containerAliases.set(fromName, entries);
  }
  if (!entries.some((e) => e.owner === toOwner && e.name === toName) && entries.length < 16) {
    entries.push({ owner: toOwner, name: toName });
  }
}

function recordLocalContainerAlias(aliasName, initNode, state) {
  if (!aliasName || !initNode || !state || !state.evalScopeInfo) return;
  const aliasOwner = findOwnerScopeInfo(state.evalScopeInfo, aliasName, null);
  if (!aliasOwner || !aliasOwner.containerAliases) return;
  for (const rawCand of expandAstCandidates(initNode, 0, state)) {
    if (!rawCand || rawCand.type !== 'Identifier' || rawCand.name === aliasName) continue;
    const srcRec = getBindingRec(state, rawCand.name);
    if (!isMutableContainerRec(srcRec)) continue;
    const srcOwner = findOwnerScopeInfo(state.evalScopeInfo, rawCand.name, null);
    if (!srcOwner) continue;
    addContainerAliasEdge(aliasOwner, aliasName, srcOwner, rawCand.name);
    addContainerAliasEdge(srcOwner, rawCand.name, aliasOwner, aliasName);
  }
}

function collectTransitiveContainerAliases(startName, state) {
  if (!startName || !state || !state.evalScopeInfo) return [];
  const startOwner = findOwnerScopeInfo(state.evalScopeInfo, startName, null);
  if (!startOwner) return [];
  const queue = [{ owner: startOwner, name: startName }];
  let head = 0;
  const seen = new Set([`${startOwner.id}:${startName}`]);
  const out = [];
  while (head < queue.length && out.length < 16) {
    const cur = queue[head++];
    if (!cur.owner || !cur.owner.containerAliases) continue;
    const linked = cur.owner.containerAliases.get(cur.name);
    if (!linked) continue;
    for (const entry of linked) {
      const key = `${entry.owner.id}:${entry.name}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(entry);
      queue.push(entry);
    }
  }
  return out;
}

function poisonContainerRecForAlias(rec) {
  if (!rec) return;
  rec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
  rec.flags.add(OBJ_FLAG.HAS_DYNAMIC_KEY);
  rec.flags.add(OBJ_FLAG.CALLABLE_OVERFLOW);
  if (rec.flags.has(OBJ_FLAG.MAP_INSTANCE) || rec.flags.has(OBJ_FLAG.SET_INSTANCE)) {
    rec.flags.add(OBJ_FLAG.MAP_ORDER_MUTATED);
  }
  mergeIntoOverflowSlot(rec, OVERFLOW_SLOT.OBJ, makeOverflowRec(), 0);
  mergeIntoOverflowSlot(rec, OVERFLOW_SLOT.ARR, makeOverflowRec(), 0);
}

function propagateContainerAliasMutation(rootName, mutRec, state, emitFn = null, inLoop = false) {
  if (!rootName || !mutRec || !state || !state.evalScopeInfo) return;
  const aliases = collectTransitiveContainerAliases(rootName, state);
  if (aliases.length === 0) return;
  for (const alias of aliases) {
    const targetRec = alias.owner.bindings.get(alias.name);
    const cloned = cloneRec(mutRec, 0);
    if (inLoop) cloned.flags.add(OBJ_FLAG.NON_EXACT_STRING);
    if (targetRec) {
      if (mergeRecInto(targetRec, cloned, 0)) {
        const root = getRootEvalState(state);
        if (root) bumpEvalMemoEpoch(root);
      }
    } else {
      alias.owner.bindings.set(alias.name, cloned);
    }
    if (emitFn && findOwnerScopeInfo(state.evalScopeInfo, alias.name, null) === alias.owner) {
      emitFn(alias.name, cloned, true);
    }
  }
}

const PARAM_CONTAINER_MUTATE_MEMO = new WeakMap();
const IN_PLACE_CONTAINER_MUTATOR_NAMES = new Set([
  'push',
  'pop',
  'shift',
  'unshift',
  'splice',
  'reverse',
  'sort',
  'fill',
  'copyWithin',
  'set',
  'add',
  'delete',
  'clear',
  '__defineGetter__',
  '__defineSetter__',
]);

function collectPatternRootIdents(pat, out, depth = 0) {
  if (!pat || typeof pat !== 'object' || depth > 12) return;
  if (pat.type === 'MemberExpression') {
    let base = pat.object;
    while (base && base.type === 'MemberExpression') base = base.object;
    if (base && base.type === 'Identifier') out.push(base.name);
  } else if (pat.type === 'ArrayPattern' && Array.isArray(pat.elements)) {
    for (const el of pat.elements) collectPatternRootIdents(el, out, depth + 1);
  } else if (pat.type === 'ObjectPattern' && Array.isArray(pat.properties)) {
    for (const p of pat.properties) {
      if (p && p.type === 'Property') collectPatternRootIdents(p.value, out, depth + 1);
      else if (p && p.type === 'RestElement') collectPatternRootIdents(p.argument, out, depth + 1);
    }
  } else if (pat.type === 'AssignmentPattern') {
    collectPatternRootIdents(pat.left, out, depth + 1);
  } else if (pat.type === 'RestElement') {
    collectPatternRootIdents(pat.argument, out, depth + 1);
  }
}

const READ_ONLY_ARG_CALL_METHODS = new Set([
  'get',
  'has',
  'isArray',
  'keys',
  'values',
  'entries',
  'indexOf',
  'lastIndexOf',
  'includes',
  'contains',
  'getAttribute',
  'hasAttribute',
  'querySelector',
  'querySelectorAll',
  'closest',
  'matches',
]);

function inspectAstFnParamMutation(fnNode, paramIdx, state = null, activeSet = null) {
  const none = { whole: false, props: null };
  const wholeRes = { whole: true, props: null };
  if (!fnNode || !fnNode.body || !Array.isArray(fnNode.params) || paramIdx < 0 || paramIdx >= fnNode.params.length) {
    return none;
  }
  const param = fnNode.params[paramIdx];
  if (!param || param.type !== 'Identifier') return param && param.type === 'RestElement' ? wholeRes : none;
  const paramName = param.name;
  let byIdx = PARAM_CONTAINER_MUTATE_MEMO.get(fnNode);
  if (byIdx && byIdx.has(paramIdx)) return byIdx.get(paramIdx);
  const visited = activeSet || new Set();
  if (visited.has(fnNode)) return none;
  visited.add(fnNode);
  try {
  const aliases = new Set([paramName]);
  const rootName = (node) => {
    let cur = node;
    while (cur && cur.type === 'MemberExpression') cur = cur.object;
    return cur && cur.type === 'Identifier' ? cur.name : null;
  };
  let whole = false;
  const props = new Set();
  let steps = 0;
  const fnSelfName = fnNode.id && fnNode.id.type === 'Identifier' ? fnNode.id.name : null;
  const scan = (node, depth) => {
    if (whole || !node || typeof node !== 'object' || depth > 24) return;
    if (++steps > 4096) {
      whole = true;
      return;
    }
    if (Array.isArray(node)) {
      for (const it of node) scan(it, depth + 1);
      return;
    }
    if (node.type === 'VariableDeclarator' && node.id && node.id.type === 'Identifier' && node.init && node.init.type === 'Identifier' && aliases.has(node.init.name)) {
      aliases.add(node.id.name);
    }
    if (node.type === 'AssignmentExpression' && node.left) {
      if (node.operator === '=' && node.left.type === 'Identifier' && node.right && node.right.type === 'Identifier' && aliases.has(node.right.name)) {
        aliases.add(node.left.name);
      }
      if (
        node.left.type === 'MemberExpression' &&
        !node.left.computed &&
        node.left.object &&
        node.left.object.type === 'Identifier' &&
        aliases.has(node.left.object.name) &&
        node.left.property &&
        node.left.property.type === 'Identifier'
      ) {
        props.add(node.left.property.name);
        scan(node.right, depth + 1);
        return;
      }
      const roots = [];
      collectPatternRootIdents(node.left, roots);
      if (roots.some((r) => aliases.has(r))) {
        whole = true;
        return;
      }
    }
    if (node.type === 'UpdateExpression' && node.argument && node.argument.type === 'MemberExpression') {
      const r = rootName(node.argument);
      if (r && aliases.has(r)) {
        whole = true;
        return;
      }
    }
    if (node.type === 'UnaryExpression' && node.operator === 'delete' && node.argument && node.argument.type === 'MemberExpression') {
      const r = rootName(node.argument);
      if (r && aliases.has(r)) {
        whole = true;
        return;
      }
    }
    if ((node.type === 'ForOfStatement' || node.type === 'ForInStatement') && node.left && node.left.type !== 'VariableDeclaration') {
      const roots = [];
      collectPatternRootIdents(node.left, roots);
      if (roots.some((r) => aliases.has(r))) {
        whole = true;
        return;
      }
    }
    if (node.type === 'CallExpression') {
      const args = Array.isArray(node.arguments) ? node.arguments : [];
      let isSafeReadOnlyArgCall = false;
      if (node.callee && node.callee.type === 'MemberExpression') {
        const propName = !node.callee.computed && node.callee.property ? node.callee.property.name : node.callee.property && node.callee.property.type === 'Literal' ? String(node.callee.property.value) : null;
        const recvRoot = rootName(node.callee.object);
        if (recvRoot && aliases.has(recvRoot) && (!propName || IN_PLACE_CONTAINER_MUTATOR_NAMES.has(propName))) {
          whole = true;
          return;
        }
        if (propName && (propName === 'assign' || propName === 'defineProperty' || propName === 'defineProperties' || propName === 'set' || propName === 'setPrototypeOf') && args[0] && args[0].type === 'Identifier' && aliases.has(args[0].name)) {
          whole = true;
          return;
        }
        if (propName && propName === 'encodeInto' && args[1] && args[1].type === 'Identifier' && aliases.has(args[1].name)) {
          whole = true;
          return;
        }
        if (propName && ATOMICS_MUTATION_METHODS.has(propName) && args[0] && args[0].type === 'Identifier' && aliases.has(args[0].name)) {
          whole = true;
          return;
        }
        if (propName && READ_ONLY_ARG_CALL_METHODS.has(propName) && (!recvRoot || !aliases.has(recvRoot))) {
          isSafeReadOnlyArgCall = true;
        }
        if (propName === 'set' && args.length === 2 && (!recvRoot || !aliases.has(recvRoot)) && args[0] && args[0].type === 'Identifier' && aliases.has(args[0].name)) {
          // WeakMap/Map.set(key, val) does not mutate its key or value arguments
          isSafeReadOnlyArgCall = true;
        }
      } else if (
        fnSelfName &&
        node.callee &&
        node.callee.type === 'Identifier' &&
        node.callee.name === fnSelfName &&
        args[paramIdx] &&
        args[paramIdx].type === 'Identifier' &&
        aliases.has(args[paramIdx].name)
      ) {
        const passedElsewhere = args.some((a, idx) => idx !== paramIdx && a && a.type === 'Identifier' && aliases.has(a.name));
        if (!passedElsewhere) isSafeReadOnlyArgCall = true;
      }
      if (!isSafeReadOnlyArgCall && args.some((a) => a && a.type === 'Identifier' && aliases.has(a.name))) {
        let resolvedSafeHelper = false;
        if (state && node.callee && node.callee.type === 'Identifier' && visited.size < 6) {
          const calleeRec = getBindingRec(state, node.callee.name);
          if (
            calleeRec &&
            calleeRec.fnNodes.length > 0 &&
            calleeRec.boundFnNodes.length === 0 &&
            !calleeRec.flags.has(OBJ_FLAG.CALLABLE_OVERFLOW) &&
            !calleeRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW)
          ) {
            resolvedSafeHelper = true;
            for (let ai = 0; ai < args.length; ai += 1) {
              if (!args[ai] || args[ai].type !== 'Identifier' || !aliases.has(args[ai].name)) continue;
              for (const subFn of calleeRec.fnNodes) {
                const subRes = inspectAstFnParamMutation(subFn, ai, state, visited);
                if (subRes.whole) {
                  whole = true;
                  return;
                }
                if (subRes.props) {
                  for (const sp of subRes.props) props.add(sp);
                }
              }
            }
          }
        }
        if (!resolvedSafeHelper) {
          whole = true;
          return;
        }
      }
    }
    if (AST_FUNCTION_TYPES.has(node.type) && node !== fnNode) {
      const shadowed = Array.isArray(node.params) && node.params.some((p) => p && p.type === 'Identifier' && aliases.has(p.name));
      if (!shadowed && astSubtreeReferencesIdent(node.body, paramName)) {
        scan(node.body, depth + 1);
      }
      return;
    }
    for (const key of Object.keys(node)) {
      if (!NON_VALUE_SKIP_KEYS.has(key)) scan(node[key], depth + 1);
    }
  };
  scan(fnNode.body, 0);
  const res = whole ? wholeRes : (props.size > 0 ? { whole: false, props } : none);
  if (!activeSet) {
    if (!byIdx) {
      byIdx = new Map();
      PARAM_CONTAINER_MUTATE_MEMO.set(fnNode, byIdx);
    }
    byIdx.set(paramIdx, res);
  }
  return res;
  } finally {
    visited.delete(fnNode);
  }
}

function astFnMayMutateParam(fnNode, paramIdx, state = null) {
  const res = inspectAstFnParamMutation(fnNode, paramIdx, state);
  return Boolean(res.whole || (res.props && res.props.size > 0));
}

function getHelperParamContainerMutations(callNode, safeArgs, state) {
  if (!safeArgs || safeArgs.length === 0) return [];
  if (
    callNode.callee &&
    callNode.callee.type === 'MemberExpression' &&
    !callNode.callee.computed &&
    callNode.callee.property &&
    callNode.callee.property.type === 'Identifier' &&
    (callNode.callee.property.name === 'push' ||
      callNode.callee.property.name === 'unshift' ||
      callNode.callee.property.name === 'add' ||
      callNode.callee.property.name === 'delete' ||
      callNode.callee.property.name === 'has' ||
      callNode.callee.property.name === 'get' ||
      (callNode.callee.property.name === 'set' && safeArgs.length === 2))
  ) {
    const recvFlags = collectObjectFlags(callNode.callee.object, state, 1);
    if (
      recvFlags.has(OBJ_FLAG.ARRAY_PROTO) ||
      recvFlags.has(OBJ_FLAG.MAP_INSTANCE) ||
      recvFlags.has(OBJ_FLAG.SET_INSTANCE)
    ) {
      return [];
    }
  }
  const { fnNodes, boundFns, overflow } = resolveUserCallTargets(callNode.callee, state, 1);
  const hasCallableOv = Boolean(overflow && (fnNodes.length > 0 || boundFns.length > 0 || hasCallableOverflowTarget(callNode.callee, state)));
  if (!hasCallableOv && fnNodes.length === 0 && boundFns.length === 0) return [];
  const out = [];
  for (let i = 0; i < safeArgs.length; i += 1) {
    const argNode = safeArgs[i];
    if (!argNode) continue;
    const argRec = extractAstRhsRec(argNode, state, 1);
    if (!isMutableContainerRec(argRec)) continue;
    let wholeMutate = hasCallableOv;
    let mutatedProps = null;
    if (!wholeMutate) {
      for (const fnNode of fnNodes) {
        const info = inspectAstFnParamMutation(fnNode, i, state);
        if (info.whole) {
          wholeMutate = true;
          break;
        }
        if (info.props) {
          if (!mutatedProps) mutatedProps = new Set();
          for (const p of info.props) mutatedProps.add(p);
        }
      }
    }
    if (!wholeMutate) {
      for (const bf of boundFns) {
        const mappedIdx = (Array.isArray(bf.args) ? bf.args.length : 0) + i;
        const info = inspectAstFnParamMutation(bf.fnNode, mappedIdx, state);
        if (info.whole) {
          wholeMutate = true;
          break;
        }
        if (info.props) {
          if (!mutatedProps) mutatedProps = new Set();
          for (const p of info.props) mutatedProps.add(p);
        }
      }
    }
    if (!wholeMutate && (!mutatedProps || mutatedProps.size === 0)) continue;
    const pathInfo = extractContainerAccessPath(argNode, state);
    if (!pathInfo) continue;
    const prevRoot = resolveContainerRootRec(pathInfo, state);
    if (!prevRoot) continue;
    const nextRoot = cloneRec(prevRoot, 0);
    const mutated = mutateAtContainerPath(nextRoot, pathInfo.segments, 0, (leafRec) => {
      if (wholeMutate) {
        poisonContainerRecForAlias(leafRec);
      } else {
        for (const prop of mutatedProps) {
          const propOv = makeOverflowRec();
          propOv.flags.add(OBJ_FLAG.CALLABLE_OVERFLOW);
          setPropOnTargetRec(leafRec, prop, propOv);
        }
      }
      return true;
    });
    if (mutated) {
      const fin = finalizeContainerMutation(pathInfo, nextRoot, state);
      if (fin) out.push(fin);
    }
  }
  return out;
}

function finalizeContainerMutation(pathInfo, nextRoot, state) {
  if (pathInfo.rootKind === 'this' && state && state.thisRec) {
    mergeRecInto(state.thisRec, nextRoot, 0);
  }
  if (pathInfo.rootKind === 'ident' && pathInfo.rootName) {
    attachLocalExportOrigins(pathInfo.rootName, nextRoot, state);
  }
  backMergeBundleSideEffects(nextRoot, state);
  return { name: pathInfo.rootName, rec: nextRoot };
}

function mutateContainerIndex(targetRec, idx, segments, segIdx, leafMutator) {
  if (!Number.isInteger(idx) || idx < 0) return false;
  if (idx >= MAX_ARR_ITEMS) {
    const child = targetRec.arrOverflow ? cloneRec(targetRec.arrOverflow) : createEmptyRec();
    if (!mutateAtContainerPath(child, segments, segIdx + 1, leafMutator)) return false;
    mergeIntoOverflowSlot(targetRec, OVERFLOW_SLOT.ARR, child, 0);
    return true;
  }
  while (targetRec.arrItems.length <= idx) targetRec.arrItems.push(createEmptyRec());
  const child = cloneRec(targetRec.arrItems[idx]);
  if (!mutateAtContainerPath(child, segments, segIdx + 1, leafMutator)) return false;
  mergeRecInto(targetRec.arrItems[idx], child, 0);
  return true;
}

function mutateAtContainerPath(targetRec, segments, segIdx, leafMutator) {
  if (segIdx >= segments.length) return leafMutator(targetRec);
  const seg = segments[segIdx];
  let mutated = false;
  for (const prop of seg.props) {
    const child = targetRec.objProps.has(prop) ? cloneRec(targetRec.objProps.get(prop)) : createEmptyRec();
    if (mutateAtContainerPath(child, segments, segIdx + 1, leafMutator)) {
      setPropOnTargetRec(targetRec, prop, child);
      mutated = true;
    }
  }
  for (const idx of seg.idxs) {
    mutated = mutateContainerIndex(targetRec, idx, segments, segIdx, leafMutator) || mutated;
  }
  return mutated;
}

function propagateProxyWriteToTargets(proxyRec, state, emitFn) {
  if (!proxyRec || !proxyRec.metaProps || !state) return;
  for (const k of proxyRec.metaProps.keys()) {
    if (typeof k !== 'string' || !k.startsWith(INTERNAL_SENTINEL_KEYS.PROXY_TARGET_REF)) continue;
    const rawPath = k.slice(INTERNAL_SENTINEL_KEYS.PROXY_TARGET_REF.length);
    if (!rawPath) continue;
    const parts = rawPath.split('\0');
    const targetName = parts[0];
    if (!targetName) continue;
    const prevTarget = getBindingRec(state, targetName);
    const poisoned = prevTarget ? cloneRec(prevTarget, 0) : createEmptyRec();
    const segments = parts.slice(1).map((p) => ({ props: [p], idxs: [], memberNode: null }));
    if (segments.length > 0) {
      mutateAtContainerPath(poisoned, segments, 0, (leafRec) => {
        poisonContainerRecForAlias(leafRec);
        return true;
      });
    } else {
      poisonContainerRecForAlias(poisoned);
    }
    markFoldOverflow(state);
    emitFn(targetName, poisoned, true);
    propagateContainerAliasMutation(targetName, poisoned, state, emitFn, false);
  }
}

function astExprEmbedsIdentAsValue(node, identName, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 8) return false;
  if (node.type === 'Identifier') return node.name === identName;
  if (node.type === 'ObjectExpression' && Array.isArray(node.properties)) {
    return node.properties.some((p) => {
      if (!p) return false;
      if (p.type === 'SpreadElement') return astExprEmbedsIdentAsValue(p.argument, identName, depth + 1);
      return p.type === 'Property' && astExprEmbedsIdentAsValue(p.value, identName, depth + 1);
    });
  }
  if (node.type === 'ArrayExpression' && Array.isArray(node.elements)) {
    return node.elements.some((el) => {
      if (!el) return false;
      if (el.type === 'SpreadElement') return astExprEmbedsIdentAsValue(el.argument, identName, depth + 1);
      return astExprEmbedsIdentAsValue(el, identName, depth + 1);
    });
  }
  if (node.type === 'ConditionalExpression') {
    return astExprEmbedsIdentAsValue(node.consequent, identName, depth + 1) || astExprEmbedsIdentAsValue(node.alternate, identName, depth + 1);
  }
  if (node.type === 'LogicalExpression') {
    return astExprEmbedsIdentAsValue(node.left, identName, depth + 1) || astExprEmbedsIdentAsValue(node.right, identName, depth + 1);
  }
  if (node.type === 'SequenceExpression' && Array.isArray(node.expressions) && node.expressions.length > 0) {
    return astExprEmbedsIdentAsValue(node.expressions[node.expressions.length - 1], identName, depth + 1);
  }
  if (node.type === 'ChainExpression') return astExprEmbedsIdentAsValue(node.expression, identName, depth + 1);
  if (node.type === 'AssignmentExpression') return astExprEmbedsIdentAsValue(node.right, identName, depth + 1);
  return false;
}

function applyDeleteMemberMutation(expr, state, emitFn, inLoop = false) {
  if (!expr || expr.type !== 'UnaryExpression' || expr.operator !== 'delete') return;
  if (!expr.argument || expr.argument.type !== 'MemberExpression' || !expr.argument.object) return;
  const pathInfo = extractContainerAccessPath(expr.argument.object, state);
  if (!pathInfo) return;
  const prevRoot = resolveContainerRootRec(pathInfo, state);
  const nextRoot = prevRoot ? cloneRec(prevRoot, 0) : createEmptyRec();
  const isDynComputed = Boolean(expr.argument.computed && hasNonExactPropertyFlag(expr.argument.property, state));
  const mutated = mutateAtContainerPath(nextRoot, pathInfo.segments, 0, (leafRec) => {
    leafRec.flags.add(OBJ_FLAG.HAS_DELETED_PROP);
    if (leafRec.flags.has(OBJ_FLAG.ARRAY_PROTO) || leafRec.arrItems.length > 0 || isDynComputed) {
      leafRec.flags.add(OBJ_FLAG.SPARSE_HOLE);
      leafRec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
      markFoldOverflow(state);
    }
    return true;
  });
  if (!mutated) return;
  const fin = finalizeContainerMutation(pathInfo, nextRoot, state);
  if (fin && fin.name) {
    emitFn(fin.name, fin.rec, true);
    propagateContainerAliasMutation(fin.name, fin.rec, state, emitFn, inLoop);
  }
}

function applyMemberAssignment(lhs, rhsNode, state, emitFn, operator, depth, inLoop = false, replaceInPass = false, assignNode = null) {
  if (!lhs || lhs.type !== 'MemberExpression' || depth > 4 || !lhs.object) return;
  const pathInfo = extractContainerAccessPath(lhs.object, state);
  if (!pathInfo) return;
  const rhsRec = extractAstRhsRec(rhsNode, state, depth + 1);
  const prevRoot = resolveContainerRootRec(pathInfo, state);
  if (prevRoot) propagateProxyWriteToTargets(prevRoot, state, emitFn);
  // Pre-seed cycle-breaking memo so self-referential assignments (`a.p1 = a`) create a compact self-loop
  // instead of exponentially duplicating object subgraphs across rounds.
  const rootMemo = new Map();
  const nextRoot = prevRoot ? cloneRec(prevRoot, 0, rootMemo, { count: 0 }) : createEmptyRec();
  const effectiveRhs =
    prevRoot && rootMemo.has(rhsRec)
      ? rootMemo.get(rhsRec)
      : prevRoot && rhsRec && !isFlatLeafRec(rhsRec)
        ? cloneRec(rhsRec, 0, rootMemo, { count: 0 })
        : rhsRec;
  const mutatedLeaves = [];
  if (pathInfo.truncated) {
    nextRoot.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
    nextRoot.flags.add(OBJ_FLAG.CALLABLE_OVERFLOW);
    markFoldOverflow(state);
  }
  const mutated = mutateAtContainerPath(nextRoot, pathInfo.segments, 0, (leafRec) => {
    const didMutate = applyMemberWriteToRec(leafRec, lhs, effectiveRhs, state, operator, rhsNode, inLoop, replaceInPass, assignNode);
    if (didMutate && leafRec !== nextRoot && leafRec.exportOriginPaths.size > 0) {
      mutatedLeaves.push(leafRec);
    }
    return didMutate || Boolean(pathInfo.truncated);
  });
  if (!mutated) return;
  if (pathInfo.rootKind === 'ident' && pathInfo.rootName && rhsNode && astExprEmbedsIdentAsValue(rhsNode, pathInfo.rootName)) {
    nextRoot.flags.add(OBJ_FLAG.CYCLE_REF);
  }
  if (pathInfo.rootKind === 'this' && state && state.thisRec) {
    mergeRecInto(state.thisRec, nextRoot, 0);
  }
  if (pathInfo.rootKind === 'ident' && pathInfo.rootName) {
    attachLocalExportOrigins(pathInfo.rootName, nextRoot, state);
  }
  const isModuleExportsDirect =
    pathInfo.rootKind === 'ident' &&
    pathInfo.segments.length === 0 &&
    operator === '=' &&
    nextRoot.cjsModuleMods.size > 0 &&
    extractMemberPropertyCandidates(lhs, state).includes('exports') &&
    !inLoop;
  let globalWriteFilter = null;
  if (nextRoot.flags.has(OBJ_FLAG.GLOBAL)) {
    if (pathInfo.segments.length === 0) {
      const lhsProps = extractMemberPropertyCandidates(lhs, state);
      const isExactLhs = !lhs.computed || (lhsProps.length > 0 && !hasNonExactPropertyFlag(lhs.property, state));
      if (isExactLhs && lhsProps.length > 0) {
        globalWriteFilter = { keys: new Set(lhsProps), includeOverflow: false, includeFlags: false };
      }
    } else if (pathInfo.segments[0].props.length > 0 && !hasNonExactPropertyFlag(pathInfo.segments[0].memberNode.property, state)) {
      globalWriteFilter = { keys: new Set(pathInfo.segments[0].props), includeOverflow: false, includeFlags: false };
    }
  }
  backMergeBundleSideEffects(nextRoot, state, { isUnconditionalModuleExportsAssign: isModuleExportsDirect, globalWriteFilter });
  for (const leafRec of mutatedLeaves) {
    backMergeBundleSideEffects(leafRec, state);
  }
  if (pathInfo.rootName) {
    emitFn(pathInfo.rootName, nextRoot, !replaceInPass);
    propagateContainerAliasMutation(pathInfo.rootName, nextRoot, state, emitFn, inLoop);
  }
  const hadFoldOv = nextRoot.flags.has(OBJ_FLAG.FOLD_OVERFLOW);
  if (isModuleExportsDirect) {
    registerExportAliasOriginsForTarget(nextRoot, null, rhsNode, state, true);
  } else if (prevRoot && !inLoop && operator === '=') {
    registerExportAliasOriginsForTarget(nextRoot, pathInfo.segments, rhsNode, state, false, extractMemberPropertyCandidates(lhs, state));
  }
  if (!hadFoldOv && nextRoot.flags.has(OBJ_FLAG.FOLD_OVERFLOW)) {
    backMergeBundleSideEffects(nextRoot, state, { isUnconditionalModuleExportsAssign: isModuleExportsDirect, globalWriteFilter });
    if (pathInfo.rootName) {
      emitFn(pathInfo.rootName, nextRoot, !replaceInPass);
      propagateContainerAliasMutation(pathInfo.rootName, nextRoot, state, emitFn, inLoop);
    }
  }
}

function applyPlusAssignBinding(name, rhsNode, state, emitFn, { assignNode = null, inLoop = false, enclosingFn = null, singleUseLocalFns = null } = {}) {
  const prevRec = getBindingRec(state, name);
  const nextRec = createEmptyRec();
  const rootState = getRootEvalState(state);
  const prevFoldOverflow = rootState ? rootState.foldOverflow : false;
  if (rootState) rootState.foldOverflow = false;
  const rhsParts = rhsNode ? evalStringPrefixParts(rhsNode, state, 0) : { exact: [], prefixes: [] };
  const rhsRec = rhsNode ? extractAstRhsRec(rhsNode, state, 1) : null;
  const canDedupeSite = Boolean(!inLoop && assignNode);
  const rawPrevExact = prevRec ? Array.from(prevRec.constVals) : [];
  const prevExact =
    canDedupeSite && prevRec && prevRec._plusOrigins
      ? rawPrevExact.filter((s) => {
          const orig = prevRec._plusOrigins.get(s);
          return !orig || !orig.has(assignNode);
        })
      : rawPrevExact;
  const prevPrefixes = prevRec ? Array.from(prevRec.prefixVals) : [];
  const mono = concatPrefixMonoid({ exact: prevExact, prefixes: prevPrefixes }, rhsParts, state);
  const rhsHitOverflow = Boolean(rootState && rootState.foldOverflow);
  if (rootState) rootState.foldOverflow = prevFoldOverflow || rhsHitOverflow;
  for (const s of mono.exact) nextRec.constVals.add(s);
  for (const p of mono.prefixes) nextRec.prefixVals.add(p);
  if (canDedupeSite && mono.exact.length > 0 && rhsParts.exact.length > 0) {
    const origins = new Map();
    for (const prevStr of prevExact) {
      const prevSet = prevRec && prevRec._plusOrigins ? prevRec._plusOrigins.get(prevStr) : null;
      for (const rStr of rhsParts.exact) {
        const outStr = prevStr + rStr;
        if (!nextRec.constVals.has(outStr)) continue;
        let nextSet = origins.get(outStr);
        if (!nextSet) {
          nextSet = prevSet ? new Set(prevSet) : new Set();
          nextSet.add(assignNode);
          origins.set(outStr, nextSet);
        } else {
          for (const existing of Array.from(nextSet)) {
            if (existing !== assignNode && (!prevSet || !prevSet.has(existing))) nextSet.delete(existing);
          }
        }
      }
    }
    if (origins.size > 0) nextRec._plusOrigins = origins;
  }
  if (prevRec) {
    if (prevRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW)) nextRec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
    if (prevRec.flags.has(OBJ_FLAG.NON_EXACT_STRING)) nextRec.flags.add(OBJ_FLAG.NON_EXACT_STRING);
    if (prevRec.flags.has(OBJ_FLAG.DYNAMIC_STRING)) nextRec.flags.add(OBJ_FLAG.DYNAMIC_STRING);
  }
  if (rhsHitOverflow || (rhsRec && rhsRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW))) {
    nextRec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
  }
  if (rhsRec) {
    if (rhsRec.flags.has(OBJ_FLAG.NON_EXACT_STRING)) nextRec.flags.add(OBJ_FLAG.NON_EXACT_STRING);
    if (rhsRec.flags.has(OBJ_FLAG.DYNAMIC_STRING)) nextRec.flags.add(OBJ_FLAG.DYNAMIC_STRING);
  }
  emitFn(name, nextRec, false);
}

function isPotentiallyDynamicUnknownExpr(rhsNode) {
  if (!rhsNode || typeof rhsNode !== 'object') return false;
  if (rhsNode.type === 'Identifier') return rhsNode.name !== 'undefined';
  return (
    rhsNode.type === 'MemberExpression' ||
    rhsNode.type === 'CallExpression' ||
    rhsNode.type === 'AwaitExpression'
  );
}

function applyAstPatternBindings(lhs, rhsNode, state, emitFn, { operator = '=', depth = 0, inLoop = false, replaceInPass = false, assignNode = null, enclosingFn = null, singleUseLocalFns = null } = {}) {
  if (!lhs || typeof lhs !== 'object' || depth > 12) return;
  if (lhs.type === 'MemberExpression') {
    applyMemberAssignment(lhs, rhsNode, state, emitFn, operator, depth, inLoop, replaceInPass, assignNode);
    return;
  }
  if (lhs.type !== 'Identifier') {
    applyPatternFromRec(lhs, extractAstRhsRec(rhsNode, state, depth + 1), state, emitFn, depth);
    return;
  }
  if (operator === '+=') {
    applyPlusAssignBinding(lhs.name, rhsNode, state, emitFn, { assignNode, inLoop, enclosingFn, singleUseLocalFns });
    return;
  }
  const forcePreserve = operator === '||=' || operator === '??=' || operator === '&&=';
  const rhsRec = extractAstRhsRec(rhsNode, state, depth + 1);
  if (isRecEmpty(rhsRec) && isPotentiallyDynamicUnknownExpr(rhsNode)) {
    rhsRec.flags.add(OBJ_FLAG.HAS_UNRESOLVED_VALUE);
  }
  emitFn(lhs.name, rhsRec, forcePreserve);
}

function getGlobalProtoSetters(state) {
  const root = getRootEvalState(state);
  if (!root) return null;
  if (root.bundleCtx) {
    if (!root.bundleCtx.globalProtoSetters) root.bundleCtx.globalProtoSetters = createEmptyRec();
    return root.bundleCtx.globalProtoSetters;
  }
  if (!root.globalProtoSetters) root.globalProtoSetters = createEmptyRec();
  return root.globalProtoSetters;
}

function recordGlobalProtoSetterIfNeeded(targetNode, targetRec, keys, setProp, state) {
  if (!state || !setProp || isRecEmpty(setProp)) return;
  const flags = collectDescriptorTargetFlags(targetRec, targetNode, state);
  const isProtoTarget =
    flags.has(OBJ_FLAG.PROTO_OBJ) ||
    flags.has(OBJ_FLAG.OBJECT_PROTO) ||
    flags.has(OBJ_FLAG.ARRAY_PROTO) ||
    flags.has(OBJ_FLAG.MAP_PROTO) ||
    flags.has(OBJ_FLAG.SET_PROTO) ||
    flags.has(OBJ_FLAG.TYPED_ARRAY_PROTO) ||
    flags.has(OBJ_FLAG.PROMISE_PROTO) ||
    flags.has(OBJ_FLAG.FUNCTION_PROTO) ||
    flags.has(OBJ_FLAG.STRING_PROTO) ||
    Boolean(
      targetNode &&
        targetNode.type === 'MemberExpression' &&
        extractMemberPropertyCandidates(targetNode, state).includes('prototype')
    );
  if (!isProtoTarget) return;
  const store = getGlobalProtoSetters(state);
  if (!store) return;
  for (const k of keys) setMetaProp(store, `${INTERNAL_SENTINEL_KEYS.SETTER_PREFIX}${k}`, setProp);
}

function applyInPlaceArrayPushOrUnshift(leafRec, all, { callNode = null, state = null, isUnshift = false, inLoop = false } = {}) {
  const slots = !isUnshift && callNode && state ? state._idempotentPushSlots : null;
  if (slots && slots.has(callNode)) {
    const info = slots.get(callNode);
    const addedCount = all.length - leafRec.arrItems.length;
    if (addedCount > 0 && info.len === addedCount && leafRec.arrItems.length >= info.baseLen + info.len) {
      for (let i = 0; i < addedCount; i += 1) {
        const slotIdx = info.baseLen + i;
        const incoming = all[leafRec.arrItems.length + i];
        if (slotIdx < MAX_ARR_ITEMS) mergeRecInto(leafRec.arrItems[slotIdx], incoming, 0);
        else {
          mergeIntoOverflowSlot(leafRec, OVERFLOW_SLOT.ARR, incoming, 0);
          leafRec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
        }
        if (inLoop) {
          const preservesSafeTupleSlot0 =
            !isUnshift &&
            all.length > 0 &&
            !leafRec.flags.has(OBJ_FLAG.CALLABLE_OVERFLOW) &&
            !leafRec.flags.has(OBJ_FLAG.HAS_UNRESOLVED_VALUE) &&
            all.every(isCleanBenignTupleSlot0Item) &&
            (!leafRec.arrOverflow || isCleanBenignTupleSlot0Item(leafRec.arrOverflow));
          if (preservesSafeTupleSlot0) leafRec[SAFE_TUPLE_SLOT0_SYM] = true;
          else delete leafRec[SAFE_TUPLE_SLOT0_SYM];
          leafRec.flags.add(OBJ_FLAG.NON_EXACT_STRING);
          leafRec.flags.add(OBJ_FLAG.LOOP_PUSHED);
          mergeIntoOverflowSlot(leafRec, OVERFLOW_SLOT.ARR, incoming, 0);
        }
      }
      return;
    }
  }
  const prevLen = leafRec.arrItems.length;
  const addedCount = all.length - prevLen;
  if (slots && addedCount > 0 && !slots.has(callNode)) {
    slots.set(callNode, { baseLen: prevLen, len: addedCount, inLoop });
  }
  if (inLoop && addedCount > 0) {
    const preservesSafeTupleSlot0 =
      !isUnshift &&
      all.length > 0 &&
      !leafRec.flags.has(OBJ_FLAG.CALLABLE_OVERFLOW) &&
      !leafRec.flags.has(OBJ_FLAG.HAS_UNRESOLVED_VALUE) &&
      all.every(isCleanBenignTupleSlot0Item) &&
      (!leafRec.arrOverflow || isCleanBenignTupleSlot0Item(leafRec.arrOverflow));
    if (preservesSafeTupleSlot0) leafRec[SAFE_TUPLE_SLOT0_SYM] = true;
    else delete leafRec[SAFE_TUPLE_SLOT0_SYM];
    leafRec.flags.add(OBJ_FLAG.NON_EXACT_STRING);
    leafRec.flags.add(OBJ_FLAG.LOOP_PUSHED);
    for (let i = prevLen; i < all.length; i += 1) {
      mergeIntoOverflowSlot(leafRec, OVERFLOW_SLOT.ARR, all[i], 0);
    }
  }
  leafRec.arrItems = all.slice(0, MAX_ARR_ITEMS);
  if (all.length > MAX_ARR_ITEMS) {
    leafRec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
    for (let i = MAX_ARR_ITEMS; i < all.length; i += 1) {
      mergeIntoOverflowSlot(leafRec, OVERFLOW_SLOT.ARR, all[i], 0);
    }
  }
}

function hasTrackedStaticPayloadInRec(rec, seen = null) {
  if (!rec || isRecEmpty(rec)) return false;
  const visited = seen || new Set();
  if (visited.has(rec)) return false;
  visited.add(rec);
  if (
    (rec.constVals && rec.constVals.size > 0) ||
    (rec.prefixVals && rec.prefixVals.size > 0) ||
    (rec.numVals && rec.numVals.size > 0) ||
    (rec.flags && (rec.flags.has(OBJ_FLAG.BYTE_ARRAY) || rec.flags.has(OBJ_FLAG.FOLD_OVERFLOW)))
  ) {
    return true;
  }
  if (rec.arrOverflow && hasTrackedStaticPayloadInRec(rec.arrOverflow, visited)) return true;
  if (Array.isArray(rec.arrItems)) {
    for (let i = 0; i < rec.arrItems.length; i += 1) {
      if (hasTrackedStaticPayloadInRec(rec.arrItems[i], visited)) return true;
    }
  }
  return false;
}

function poisonMutatedContainerRec(leafRec, requireStaticPayloadForOverflow = false) {
  const shouldOverflow = !requireStaticPayloadForOverflow || hasTrackedStaticPayloadInRec(leafRec);
  const mergedOverflow = leafRec.arrOverflow ? cloneRec(leafRec.arrOverflow) : createEmptyRec();
  for (let i = 0; i < leafRec.arrItems.length; i += 1) {
    if (leafRec.arrItems[i] && !isRecEmpty(leafRec.arrItems[i])) {
      mergeRecInto(mergedOverflow, leafRec.arrItems[i]);
    }
  }
  mergedOverflow.flags.add(OBJ_FLAG.NON_EXACT_STRING);
  if (shouldOverflow) {
    mergedOverflow.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
    leafRec.arrItems = [makeOverflowRec()];
    leafRec.arrOverflow = mergedOverflow;
    leafRec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
  } else {
    leafRec.arrItems = [];
    leafRec.arrOverflow = mergedOverflow;
  }
  leafRec.flags.add(OBJ_FLAG.NON_EXACT_STRING);
  return true;
}

function applyInPlaceArrayOpToRec(leafRec, props, safeArgs, state, preResolvedArgRecs = null, callOpts = null) {
  leafRec._initArrayNodes = undefined;
  if (leafRec.flags.has(OBJ_FLAG.BYTE_ARRAY)) {
    return poisonMutatedContainerRec(leafRec, false);
  }
  if (props.includes('copyWithin') || (props.includes('set') && (leafRec.flags.has(OBJ_FLAG.BYTE_ARRAY) || leafRec.flags.has(OBJ_FLAG.TYPED_ARRAY_PROTO)))) {
    return poisonMutatedContainerRec(leafRec, false);
  }
  if (props.includes('pop') || props.includes('shift')) {
    return poisonMutatedContainerRec(leafRec, true);
  }
  if (props.includes('reverse') && leafRec.arrItems.length > 0) {
    if (leafRec.arrOverflow && !isRecEmpty(leafRec.arrOverflow)) {
      const ovHasFlag = leafRec.arrOverflow.flags.has(OBJ_FLAG.FOLD_OVERFLOW);
      if (ovHasFlag || leafRec.arrItems.length > 1 || leafRec.arrItems.some(hasRecOverflowOrUnresolved)) {
        return poisonMutatedContainerRec(leafRec, false);
      }
      const prevZero = cloneRec(leafRec.arrItems[0], 0);
      mergeRecInto(leafRec.arrItems[0], leafRec.arrOverflow, 0);
      mergeIntoOverflowSlot(leafRec, OVERFLOW_SLOT.ARR, prevZero, 0);
      return true;
    }
    const reversed = leafRec.arrItems.toReversed().map((r) => cloneRec(r));
    leafRec.arrItems = reversed.slice(0, MAX_ARR_ITEMS);
    return true;
  }
  if (props.includes('sort') && leafRec.arrItems.length > 0) {
    const hasComparator = (preResolvedArgRecs && preResolvedArgRecs.length > 0) || (safeArgs && safeArgs.length > 0);
    if (hasComparator || (leafRec.arrOverflow && !isRecEmpty(leafRec.arrOverflow))) {
      return poisonMutatedContainerRec(leafRec, false);
    }
    const sorted = evalArraySortCopy(leafRec.arrItems, state);
    if (sorted.length > 0 && sorted[0].flags.has(OBJ_FLAG.FOLD_OVERFLOW)) {
      return poisonMutatedContainerRec(leafRec, false);
    }
    leafRec.arrItems = sorted.map((r) => cloneRec(r));
    return true;
  }
  const hasUnresolvedSpread =
    !preResolvedArgRecs &&
    Array.isArray(safeArgs) &&
    safeArgs.some((a) => a && a.type === 'SpreadElement') &&
    expandCallArgRecs(safeArgs, state, 1) === null;
  if (hasUnresolvedSpread && (props.includes('push') || props.includes('unshift') || props.includes('splice') || props.includes('fill'))) {
    return poisonMutatedContainerRec(leafRec, false);
  }
  const argRecs = preResolvedArgRecs || expandCallArgRecsBestEffort(safeArgs || [], state, 1);
  const rootMemo = callOpts && callOpts.rootMemo ? callOpts.rootMemo : null;
  const cloneArgRec = (r) => {
    if (rootMemo && rootMemo.has(r)) return rootMemo.get(r);
    return rootMemo && r && !isFlatLeafRec(r) ? cloneRec(r, 0, rootMemo, { count: 0 }) : cloneRec(r);
  };
  if (props.includes('push') && argRecs.length > 0) {
    applyInPlaceArrayPushOrUnshift(
      leafRec,
      leafRec.arrItems.concat(argRecs.map(cloneArgRec)),
      callOpts ? { ...callOpts, state, isUnshift: false } : { state, isUnshift: false }
    );
    return true;
  }
  if (props.includes('unshift') && argRecs.length > 0) {
    applyInPlaceArrayPushOrUnshift(
      leafRec,
      argRecs.map(cloneArgRec).concat(leafRec.arrItems),
      callOpts ? { ...callOpts, state, isUnshift: true } : { state, isUnshift: true }
    );
    return true;
  }
  if (props.includes('splice')) {
    if (leafRec.arrOverflow && !isRecEmpty(leafRec.arrOverflow)) {
      return poisonMutatedContainerRec(leafRec, false);
    }
    const rootState = getRootEvalState(state);
    const prevOv = rootState ? rootState.foldOverflow : false;
    if (rootState) rootState.foldOverflow = false;
    const copies = evalArraySpliceCopies(leafRec.arrItems, argRecs, state);
    const spliceOv = Boolean(rootState && rootState.foldOverflow);
    if (rootState) rootState.foldOverflow = prevOv || spliceOv;
    if (spliceOv) {
      return poisonMutatedContainerRec(leafRec, false);
    }
    leafRec.arrItems = mergeArrayCandidatesToRecs(copies);
    return true;
  }
  if (props.includes('fill') && argRecs.length > 0 && leafRec.arrItems.length > 0) {
    return poisonMutatedContainerRec(leafRec);
  }
  return false;
}

function getInPlaceArrayMutation(callee, props, safeArgs, state, callOpts = null) {
  if (!props.some((p) => IN_PLACE_ARR_MUTATION_METHODS.has(p))) return null;
  const pathInfo = extractContainerAccessPath(callee.object, state);
  if (!pathInfo) return null;
  const prevRoot = resolveContainerRootRec(pathInfo, state);
  const rootMemo = new Map();
  const nextRoot = prevRoot ? cloneRec(prevRoot, 0, rootMemo, { count: 0 }) : createEmptyRec();
  const opOpts = callOpts ? { ...callOpts, rootMemo } : { rootMemo };
  const mutated = mutateAtContainerPath(nextRoot, pathInfo.segments, 0, (leafRec) =>
    applyInPlaceArrayOpToRec(leafRec, props, safeArgs, state, null, opOpts)
  );
  if (
    mutated &&
    pathInfo.rootKind === 'ident' &&
    pathInfo.rootName &&
    (props.includes('push') || props.includes('unshift') || props.includes('splice')) &&
    Array.isArray(safeArgs) &&
    safeArgs.some((a) => astExprEmbedsIdentAsValue(a, pathInfo.rootName))
  ) {
    nextRoot.flags.add(OBJ_FLAG.CYCLE_REF);
  }
  return mutated ? finalizeContainerMutation(pathInfo, nextRoot, state) : null;
}

function applyObjectAssignSourcesToLeaf(leafRec, srcRecs, rawSrcArgs = null, state = null) {
  let changed = false;
  for (let i = 0; i < srcRecs.length; i += 1) {
    const srcRec = srcRecs[i];
    if (!srcRec) continue;
    for (const [k, v] of srcRec.objProps.entries()) {
      if (k.startsWith(INTERNAL_SENTINEL_KEYS.SETTER_PREFIX)) continue;
      setPropOnTargetRec(leafRec, k, v);
      if (k === 'length' || CANONICAL_ARRAY_INDEX_RE.test(k)) {
        syncArrayPropWriteToLeaf(leafRec, k, v, state);
      }
      changed = true;
    }
    if (
      copyEnumerableIndexPropsFromRec(
        srcRec,
        (k, v) => {
          setPropOnTargetRec(leafRec, k, v);
          syncArrayPropWriteToLeaf(leafRec, k, v, state);
        },
        () => {
          mergeIntoOverflowSlot(leafRec, OVERFLOW_SLOT.OBJ, makeOverflowRec(), 0);
          leafRec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
          markFoldOverflow(state);
        }
      )
    ) {
      changed = true;
    }
    if (srcRec.objOverflow && mergeIntoOverflowSlot(leafRec, OVERFLOW_SLOT.OBJ, srcRec.objOverflow, 0)) changed = true;
    if (srcRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW) && !leafRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW)) {
      leafRec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
      changed = true;
    }
    if (srcRec.flags.has(OBJ_FLAG.HAS_DYNAMIC_KEY) && !leafRec.flags.has(OBJ_FLAG.HAS_DYNAMIC_KEY)) {
      leafRec.flags.add(OBJ_FLAG.HAS_DYNAMIC_KEY);
      changed = true;
    }
    if (srcRec.flags.has(OBJ_FLAG.NON_EXACT_STRING) && !leafRec.flags.has(OBJ_FLAG.NON_EXACT_STRING)) {
      leafRec.flags.add(OBJ_FLAG.NON_EXACT_STRING);
      changed = true;
    }
    if (
      srcRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW) ||
      srcRec.flags.has(OBJ_FLAG.HAS_UNRESOLVED_VALUE) ||
      srcRec.flags.has(OBJ_FLAG.HAS_DYNAMIC_KEY)
    ) {
      if (mergeIntoOverflowSlot(leafRec, OVERFLOW_SLOT.OBJ, makeOverflowRec(), 0)) changed = true;
    } else if (
      rawSrcArgs &&
      rawSrcArgs[i] &&
      isRecEmpty(srcRec) &&
      !(rawSrcArgs[i].type === 'Literal' && (rawSrcArgs[i].value === null || typeof rawSrcArgs[i].value !== 'object')) &&
      !(rawSrcArgs[i].type === 'ObjectExpression' && Array.isArray(rawSrcArgs[i].properties) && rawSrcArgs[i].properties.length === 0) &&
      !(rawSrcArgs[i].type === 'ArrayExpression' && Array.isArray(rawSrcArgs[i].elements) && rawSrcArgs[i].elements.length === 0) &&
      !(rawSrcArgs[i].type === 'Identifier' && rawSrcArgs[i].name === 'undefined')
    ) {
      if (mergeIntoOverflowSlot(leafRec, OVERFLOW_SLOT.OBJ, makeOverflowRec(), 0)) changed = true;
      if (!leafRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW)) {
        leafRec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
        changed = true;
      }
    }
  }
  return changed;
}

function collectMetaStaticCallInvocations(callNode, safeArgs, state) {
  const out = [];
  const addDirect = (tags, fwdArgs, fwdRecs) => {
    if (tags.length > 0) out.push({ tags, fwdArgs, fwdRecs });
  };
  addDirect(resolveAstSpecialFnTags(callNode.callee, state), safeArgs, null);
  for (const bc of resolveAstBoundCalls(callNode.callee, state, 1)) {
    const combinedNodes = (Array.isArray(bc.argNodes) ? bc.argNodes : []).concat(safeArgs);
    if (bc.tag === SPECIAL_TAG.META_CALL || bc.tag === SPECIAL_TAG.META_APPLY) {
      if (!bc.thisNode) continue;
      const tags = resolveAstSpecialFnTags(bc.thisNode, state, 1);
      if (bc.tag === SPECIAL_TAG.META_APPLY) {
        const variants = extractAppliedArgNodeVariants(combinedNodes[1], state);
        if (variants) {
          for (const v of variants) addDirect(tags, v, null);
        } else {
          const items = combinedNodes[1] ? evalStaticArrayItemRecs(combinedNodes[1], state, 1) : null;
          addDirect(tags, [], items || [makeOverflowRec()]);
        }
      } else {
        addDirect(tags, combinedNodes.slice(1), null);
      }
    } else if (bc.tag === SPECIAL_TAG.REFLECT_APPLY && combinedNodes[0]) {
      const tags = resolveAstSpecialFnTags(combinedNodes[0], state, 1);
      const variants = extractAppliedArgNodeVariants(combinedNodes[2], state);
      if (variants) {
        for (const v of variants) addDirect(tags, v, null);
      } else {
        const items = combinedNodes[2] ? evalStaticArrayItemRecs(combinedNodes[2], state, 1) : null;
        addDirect(tags, [], items || [makeOverflowRec()]);
      }
    } else {
      addDirect([bc.tag], combinedNodes, bc.args ? bc.args.concat(expandCallArgRecsBestEffort(safeArgs, state, 1)) : null);
    }
  }
  for (const callee of expandAstCandidates(callNode.callee, 0, state)) {
    if (!callee || callee.type !== 'MemberExpression') continue;
    const props = extractMemberPropertyCandidates(callee, state);
    const isCall = props.includes('call');
    const isApply = props.includes('apply');
    if (!isCall && !isApply) continue;
    const isReflect = isApply && collectObjectFlags(callee.object, state, 1).has(OBJ_FLAG.REFLECT);
    const targetFn = isReflect ? safeArgs[0] : callee.object;
    if (!targetFn) continue;
    const tags = resolveAstSpecialFnTags(targetFn, state, 1);
    const boundTargets = tags.length === 0 ? resolveAstBoundCalls(targetFn, state, 1) : [];
    if (tags.length === 0 && boundTargets.length === 0) continue;
    if (isApply) {
      const argListNode = isReflect ? safeArgs[2] : safeArgs[1];
      const variants = extractAppliedArgNodeVariants(argListNode, state);
      if (tags.length > 0) {
        if (variants) {
          for (const v of variants) addDirect(tags, v, null);
        } else {
          const items = argListNode ? evalStaticArrayItemRecs(argListNode, state, 1) : null;
          addDirect(tags, [], items || [makeOverflowRec()]);
        }
      }
      for (const bt of boundTargets) {
        const prefixNodes = Array.isArray(bt.argNodes) ? bt.argNodes : [];
        if (variants) {
          for (const v of variants) addDirect([bt.tag], prefixNodes.concat(v), null);
        } else {
          const items = argListNode ? evalStaticArrayItemRecs(argListNode, state, 1) : null;
          const prefixRecs = Array.isArray(bt.args) ? bt.args : expandCallArgRecsBestEffort(prefixNodes, state, 1);
          addDirect([bt.tag], [], prefixRecs.concat(items || [makeOverflowRec()]));
        }
      }
    } else {
      if (tags.length > 0) addDirect(tags, safeArgs.slice(1), null);
      for (const bt of boundTargets) {
        const prefixNodes = Array.isArray(bt.argNodes) ? bt.argNodes : [];
        addDirect([bt.tag], prefixNodes.concat(safeArgs.slice(1)), null);
      }
    }
  }
  return out;
}

function isObjectAssignCallee(callee, state) {
  if (!callee) return false;
  const maybeAssign = callee.type !== 'MemberExpression' || callee.computed || (callee.property && callee.property.name === 'assign');
  return maybeAssign && resolveAstSpecialFnTags(callee, state).includes(SPECIAL_TAG.OBJECT_ASSIGN);
}

function failClosedUnresolvedMetaMutation(inv, out, state) {
  if (!inv || !Array.isArray(inv.fwdRecs) || inv.fwdRecs.length === 0) return;
  const targetRec = inv.fwdRecs[0];
  if (targetRec) {
    targetRec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
    targetRec.flags.add(OBJ_FLAG.CALLABLE_OVERFLOW);
  }
  const store = getGlobalProtoSetters(state);
  if (store) {
    const ov = makeOverflowRec();
    ov.flags.add(OBJ_FLAG.CALLABLE_OVERFLOW);
    setMetaProp(store, `${INTERNAL_SENTINEL_KEYS.SETTER_PREFIX}*`, ov);
  }
  markFoldOverflow(state);
  out.push({ name: null, rec: makeOverflowRec() });
}

function getInPlaceObjectAssignMutation(callNode, safeArgs, state) {
  const out = [];
  for (const inv of collectMetaStaticCallInvocations(callNode, safeArgs, state)) {
    if (!inv.tags.includes(SPECIAL_TAG.OBJECT_ASSIGN)) continue;
    const fwdArgs = inv.fwdArgs;
    if (!fwdArgs || fwdArgs.length < 2 || !fwdArgs[0]) {
      if (inv.fwdRecs && inv.fwdRecs.length > 0) failClosedUnresolvedMetaMutation(inv, out, state);
      continue;
    }
    const pathInfo = extractContainerAccessPath(fwdArgs[0], state);
    if (!pathInfo) continue;
    const srcRecs = inv.fwdRecs ? inv.fwdRecs.slice(1) : expandCallArgRecsBestEffort(fwdArgs.slice(1), state, 1);
    const rawSrcArgs = inv.fwdRecs ? null : fwdArgs.slice(1);
    const prevRoot = resolveContainerRootRec(pathInfo, state);
    const nextRoot = prevRoot ? cloneRec(prevRoot) : createEmptyRec();
    const mutated = mutateAtContainerPath(nextRoot, pathInfo.segments, 0, (leafRec) =>
      applyObjectAssignSourcesToLeaf(leafRec, srcRecs, rawSrcArgs, state)
    );
    if (prevRoot && !inv.fwdRecs) {
      for (let i = 1; i < fwdArgs.length; i += 1) {
        registerExportAliasOriginsForTarget(prevRoot, pathInfo.segments, fwdArgs[i], state, false, []);
      }
    }
    if (mutated) {
      const fin = finalizeContainerMutation(pathInfo, nextRoot, state);
      if (fin) out.push(fin);
    }
  }
  return out.length > 0 ? out : null;
}

function unwrapChainedContainerCalls(callee, methodName, outerArgs, state) {
  const chains = [];
  const walk = (baseObj, steps, hops) => {
    if (hops >= 32 || chains.length >= MAX_ARR_CANDIDATES) {
      chains.push({ baseObj, steps });
      return;
    }
    let followedAny = false;
    for (const cand of expandAstCandidates(baseObj, 0, state)) {
      if (!cand || cand.type !== 'CallExpression' || !cand.callee) continue;
      for (const innerCallee of expandAstCandidates(cand.callee, 0, state)) {
        if (!innerCallee || innerCallee.type !== 'MemberExpression') continue;
        if (!extractMemberPropertyCandidates(innerCallee, state).includes(methodName)) continue;
        followedAny = true;
        walk(innerCallee.object, [{ args: Array.isArray(cand.arguments) ? cand.arguments : [] }, ...steps], hops + 1);
      }
    }
    if (!followedAny) chains.push({ baseObj, steps });
  };
  walk(callee.object, [{ args: outerArgs }], 0);
  return chains;
}

function collectChainedMutations(callee, methodName, safeArgs, state, applyChainFn) {
  const out = [];
  for (const chain of unwrapChainedContainerCalls(callee, methodName, safeArgs, state)) {
    const mut = applyChainFn(chain);
    if (mut) out.push(mut);
  }
  return out;
}

function collectMapMutationEntries(steps, state) {
  const entries = [];
  for (const step of steps) {
    if (!Array.isArray(step.args) || step.args.length < 2) continue;
    const valRec = extractAstRhsRec(step.args[1], state, 1);
    if (isRecEmpty(valRec) && step.args[1] && step.args[1].type !== 'Literal') {
      valRec.flags.add(OBJ_FLAG.NON_EXACT_STRING);
      valRec.flags.add(OBJ_FLAG.HAS_UNRESOLVED_VALUE);
    }
    const keys = resolveMapKeyCandidates(step.args[0], state, 1);
    const keyRec = extractAstRhsRec(step.args[0], state, 1);
    if (hasRecOverflowOrUnresolved(keyRec) && !keys.includes(INTERNAL_SENTINEL_KEYS.WEAK_MAP_ANY)) {
      keys.push(INTERNAL_SENTINEL_KEYS.WEAK_MAP_ANY);
    }
    if (keys.length > 0) entries.push({ keys, valRec });
  }
  return entries;
}

function applyMapEntriesToTarget(baseObj, entries, state) {
  const pathInfo = extractContainerAccessPath(baseObj, state);
  if (!pathInfo) return null;
  const prevRoot = resolveContainerRootRec(pathInfo, state);
  if (!prevRoot) return null;
  const nextRoot = cloneRec(prevRoot);
  const mutated = mutateAtContainerPath(nextRoot, pathInfo.segments, 0, (leafRec) => {
    if (!leafRec.flags.has(OBJ_FLAG.MAP_INSTANCE)) return false;
    for (const entry of entries) {
      for (const k of entry.keys) {
        if (isInternalMetaKey(k)) setMetaProp(leafRec, k, entry.valRec);
        else setPropOnTargetRec(leafRec, k, entry.valRec);
      }
    }
    return true;
  });
  return mutated ? finalizeContainerMutation(pathInfo, nextRoot, state) : null;
}

function getInPlaceMapMutation(callee, props, safeArgs, state) {
  if (!props.includes('set') || safeArgs.length < 2) return null;
  const muts = collectChainedMutations(callee, 'set', safeArgs, state, ({ baseObj, steps }) => {
    const entries = collectMapMutationEntries(steps, state);
    return entries.length > 0 ? applyMapEntriesToTarget(baseObj, entries, state) : null;
  });
  return muts.length > 0 ? muts : null;
}

function collectSetMutationValues(steps, state) {
  const values = [];
  for (const step of steps) {
    if (!Array.isArray(step.args) || step.args.length < 1) continue;
    values.push(extractAstRhsRec(step.args[0], state, 1));
  }
  return values;
}

function applySetValuesToTarget(baseObj, values, state, callOpts = null) {
  const pathInfo = extractContainerAccessPath(baseObj, state);
  if (!pathInfo) return null;
  const prevRoot = resolveContainerRootRec(pathInfo, state);
  if (!prevRoot) return null;
  const nextRoot = cloneRec(prevRoot);
  const mutated = mutateAtContainerPath(nextRoot, pathInfo.segments, 0, (leafRec) => {
    if (!leafRec.flags.has(OBJ_FLAG.SET_INSTANCE)) return false;
    const callNode = callOpts ? callOpts.callNode : null;
    const slots = callOpts && !callOpts.inLoop && callNode && state ? state._idempotentPushSlots : null;
    if (slots && slots.has(callNode)) {
      const info = slots.get(callNode);
      if (info.len === values.length && leafRec.arrItems.length >= info.baseLen + info.len) {
        for (let i = 0; i < values.length; i += 1) {
          const slotIdx = info.baseLen + i;
          if (slotIdx < MAX_ARR_ITEMS) mergeRecInto(leafRec.arrItems[slotIdx], values[i], 0);
          else {
            mergeIntoOverflowSlot(leafRec, OVERFLOW_SLOT.ARR, values[i], 0);
            leafRec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
          }
        }
        return true;
      }
    }
    const prevLen = leafRec.arrItems.length;
    if (slots && values.length > 0 && !slots.has(callNode)) {
      slots.set(callNode, { baseLen: prevLen, len: values.length });
    }
    for (const valRec of values) {
      if (leafRec.arrItems.length < MAX_ARR_ITEMS) leafRec.arrItems.push(valRec);
      else {
        mergeIntoOverflowSlot(leafRec, OVERFLOW_SLOT.ARR, valRec, 0);
        leafRec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
      }
    }
    return true;
  });
  return mutated ? finalizeContainerMutation(pathInfo, nextRoot, state) : null;
}

function getInPlaceClearOrDeleteMutation(callee, props, safeArgs, state) {
  const isClear = props.includes('clear');
  const isDelete = props.includes('delete');
  if (!isClear && !isDelete) return null;
  let rootObjNode = callee.object;
  for (let hops = 0; hops < 16 && rootObjNode && rootObjNode.type === 'CallExpression' && rootObjNode.callee && rootObjNode.callee.type === 'MemberExpression'; hops += 1) {
    const innerProps = extractMemberPropertyCandidates(rootObjNode.callee, state);
    if (innerProps.some((p) => p === 'set' || p === 'add' || p === 'delete' || p === 'clear')) {
      rootObjNode = rootObjNode.callee.object;
      continue;
    }
    break;
  }
  const pathInfo = extractContainerAccessPath(rootObjNode, state);
  if (!pathInfo) return null;
  const prevRoot = resolveContainerRootRec(pathInfo, state);
  if (!prevRoot) return null;
  const muts = [];
  const nextRoot = cloneRec(prevRoot);
  const applyClearOrDelete = (leafRec) => {
    const isMap = leafRec.flags.has(OBJ_FLAG.MAP_INSTANCE);
    const isSet = leafRec.flags.has(OBJ_FLAG.SET_INSTANCE);
    if (!isMap && !isSet) return false;
    if (isClear || (isDelete && safeArgs.length >= 1)) {
      if (isMap) {
        for (const k of Array.from(leafRec.objProps.keys())) {
          if (!isPreservedInternalPropKey(k)) leafRec.objProps.delete(k);
        }
        leafRec.flags.add(OBJ_FLAG.MAP_ORDER_MUTATED);
      }
      if (isSet) {
        leafRec.arrItems = [];
        leafRec.arrOverflow = makeOverflowRec();
        leafRec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
        leafRec.flags.add(OBJ_FLAG.NON_EXACT_STRING);
      }
      return true;
    }
    return false;
  };
  const mutated = mutateAtContainerPath(nextRoot, pathInfo.segments, 0, applyClearOrDelete);
  if (!mutated) return null;
  if (prevRoot.metaProps) {
    for (const k of prevRoot.metaProps.keys()) {
      if (typeof k === 'string' && k.startsWith(INTERNAL_SENTINEL_KEYS.CONTAINER_ALIAS_REF)) {
        const aliasTarget = k.slice(INTERNAL_SENTINEL_KEYS.CONTAINER_ALIAS_REF.length);
        const aliasPrev = aliasTarget ? getBindingRec(state, aliasTarget) : null;
        if (aliasPrev) {
          const aliasNext = cloneRec(aliasPrev);
          if (applyClearOrDelete(aliasNext)) muts.push({ name: aliasTarget, rec: aliasNext });
        }
      }
    }
  }
  const fin = finalizeContainerMutation(pathInfo, nextRoot, state);
  if (fin && state && state._idempotentPushSlots) state._idempotentPushSlots = new WeakMap();
  if (fin) muts.unshift(fin);
  return muts.length > 0 ? muts : null;
}

function getInPlaceSetMutation(callee, props, safeArgs, state, isRecursiveWalk = false, callOpts = null) {
  if (!props.includes('add') || safeArgs.length < 1) return null;
  const muts = collectChainedMutations(callee, 'add', safeArgs, state, ({ baseObj, steps }) => {
    const activeSteps = isRecursiveWalk ? [{ args: safeArgs }] : steps;
    const values = collectSetMutationValues(activeSteps, state);
    return values.length > 0 ? applySetValuesToTarget(baseObj, values, state, callOpts) : null;
  });
  return muts.length > 0 ? muts : null;
}

function detectProtoContainerMethodFromTag(tag) {
  if (tag === SPECIAL_TAG.MAP_PROTO_SET) return { kind: CONTAINER_KIND.MAP, method: 'set' };
  if (tag === `${TAG_PREFIX.MAP_PROTO}delete`) return { kind: CONTAINER_KIND.MAP, method: 'delete' };
  if (tag === `${TAG_PREFIX.MAP_PROTO}clear`) return { kind: CONTAINER_KIND.MAP, method: 'clear' };
  if (tag === SPECIAL_TAG.SET_PROTO_ADD) return { kind: CONTAINER_KIND.SET, method: 'add' };
  if (tag === `${TAG_PREFIX.SET_PROTO}delete`) return { kind: CONTAINER_KIND.SET, method: 'delete' };
  if (tag === `${TAG_PREFIX.SET_PROTO}clear`) return { kind: CONTAINER_KIND.SET, method: 'clear' };
  if (tag.startsWith(TAG_PREFIX.TYPED_ARRAY_PROTO)) {
    const method = tag.slice(TAG_PREFIX.TYPED_ARRAY_PROTO.length);
    if (TYPED_ARRAY_MUTATION_METHODS.has(method)) return { kind: CONTAINER_KIND.ARRAY, method };
  }
  if (tag.startsWith(TAG_PREFIX.ARR_PROTO)) {
    const method = tag.slice(TAG_PREFIX.ARR_PROTO.length);
    if (IN_PLACE_ARR_MUTATION_METHODS.has(method)) return { kind: CONTAINER_KIND.ARRAY, method };
  }
  return null;
}

function pushUniqueDetectedMethod(out, seen, detected) {
  if (!detected) return;
  const key = `${detected.kind}:${detected.method}`;
  if (seen.has(key)) return;
  seen.add(key);
  out.push(detected);
}

function detectProtoContainerMethods(fnNode, state) {
  const out = [];
  const seen = new Set();
  for (const tag of resolveAstSpecialFnTags(fnNode, state, 1)) {
    pushUniqueDetectedMethod(out, seen, detectProtoContainerMethodFromTag(tag));
  }
  for (const cand of expandAstCandidates(fnNode, 0, state)) {
    if (!cand || cand.type !== 'MemberExpression') continue;
    const props = extractMemberPropertyCandidates(cand, state);
    const recvFlags = collectObjectFlags(cand.object, state, 1);
    if (recvFlags.has(OBJ_FLAG.TYPED_ARRAY_PROTO) || recvFlags.has(OBJ_FLAG.BYTE_ARRAY)) {
      for (const p of props) {
        if (TYPED_ARRAY_MUTATION_METHODS.has(p)) pushUniqueDetectedMethod(out, seen, { kind: CONTAINER_KIND.ARRAY, method: p });
      }
    }
    if (recvFlags.has(OBJ_FLAG.ARRAY_PROTO) || (cand.object && cand.object.type === 'ArrayExpression')) {
      for (const p of props) {
        if (IN_PLACE_ARR_MUTATION_METHODS.has(p)) pushUniqueDetectedMethod(out, seen, { kind: CONTAINER_KIND.ARRAY, method: p });
      }
    }
    if (recvFlags.has(OBJ_FLAG.MAP_INSTANCE)) {
      for (const p of props) {
        if (p === 'set' || p === 'delete' || p === 'clear') pushUniqueDetectedMethod(out, seen, { kind: CONTAINER_KIND.MAP, method: p });
      }
    }
    if (recvFlags.has(OBJ_FLAG.SET_INSTANCE)) {
      for (const p of props) {
        if (p === 'add' || p === 'delete' || p === 'clear') pushUniqueDetectedMethod(out, seen, { kind: CONTAINER_KIND.SET, method: p });
      }
    }
    for (const objCand of expandAstCandidates(cand.object, 0, state)) {
      if (!objCand || objCand.type !== 'MemberExpression') continue;
      if (!extractMemberPropertyCandidates(objCand, state).includes('prototype')) continue;
      const ctorFlags = collectObjectFlags(objCand.object, state, 1);
      if (ctorFlags.has(OBJ_FLAG.MAP_CTOR)) {
        for (const p of props) {
          if (p === 'set' || p === 'delete' || p === 'clear') pushUniqueDetectedMethod(out, seen, { kind: CONTAINER_KIND.MAP, method: p });
        }
      }
      if (ctorFlags.has(OBJ_FLAG.SET_CTOR)) {
        for (const p of props) {
          if (p === 'add' || p === 'delete' || p === 'clear') pushUniqueDetectedMethod(out, seen, { kind: CONTAINER_KIND.SET, method: p });
        }
      }
      if (ctorFlags.has(OBJ_FLAG.ARRAY)) {
        for (const p of props) {
          if (IN_PLACE_ARR_MUTATION_METHODS.has(p)) pushUniqueDetectedMethod(out, seen, { kind: CONTAINER_KIND.ARRAY, method: p });
        }
      }
      if (
        ctorFlags.has(OBJ_FLAG.UINT8_ARRAY_CTOR) ||
        ctorFlags.has(OBJ_FLAG.UINT16_ARRAY_CTOR) ||
        ctorFlags.has(OBJ_FLAG.UINT32_ARRAY_CTOR) ||
        ctorFlags.has(OBJ_FLAG.OTHER_TYPED_ARRAY_CTOR)
      ) {
        for (const p of props) {
          if (TYPED_ARRAY_MUTATION_METHODS.has(p)) pushUniqueDetectedMethod(out, seen, { kind: CONTAINER_KIND.ARRAY, method: p });
        }
      }
    }
  }
  return out;
}

function extractAppliedArgNodeVariants(argArrayNode, state) {
  if (!argArrayNode) return null;
  const cands = expandAstCandidates(argArrayNode, 0, state);
  if (cands.length === 0) return null;
  const variants = [];
  for (const cand of cands) {
    if (!cand) return null;
    if (cand.type === 'ArrayExpression' && Array.isArray(cand.elements)) {
      variants.push(cand.elements.map((el) => el || { type: 'Identifier', name: 'undefined' }));
      continue;
    }
    if (cand.type === 'Identifier') {
      const rec = getBindingRec(state, cand.name);
      if (rec && Array.isArray(rec._initArrayNodes) && !rec.flags.has(OBJ_FLAG.FOLD_OVERFLOW)) {
        variants.push(rec._initArrayNodes.map((el) => el || { type: 'Identifier', name: 'undefined' }));
        continue;
      }
    }
    return null;
  }
  return variants.length > 0 ? variants : null;
}

function applyArrayContainerMutationToTarget(targetNode, method, argNodes, preResolvedArgRecs, state, forcePoison = false) {
  const pathInfo = extractContainerAccessPath(targetNode, state);
  if (!pathInfo) return null;
  const prevRoot = resolveContainerRootRec(pathInfo, state);
  const nextRoot = prevRoot ? cloneRec(prevRoot) : createEmptyRec();
  const mutated = mutateAtContainerPath(nextRoot, pathInfo.segments, 0, (leafRec) => {
    if (forcePoison) return poisonMutatedContainerRec(leafRec, false);
    return applyInPlaceArrayOpToRec(leafRec, [method], argNodes, state, preResolvedArgRecs);
  });
  return mutated ? finalizeContainerMutation(pathInfo, nextRoot, state) : null;
}

function applyArrayArgVariantsToTarget(targetNode, method, argVariants, state) {
  if (argVariants.length === 1) {
    return applyArrayContainerMutationToTarget(targetNode, method, argVariants[0], null, state, false);
  }
  const pathInfo = extractContainerAccessPath(targetNode, state);
  if (!pathInfo) return null;
  const prevRoot = resolveContainerRootRec(pathInfo, state);
  const mergedRoot = prevRoot ? cloneRec(prevRoot) : createEmptyRec();
  let mutatedAny = false;
  const lengths = new Set();
  for (const variantNodes of argVariants) {
    lengths.add(variantNodes.length);
    const hasSpread = variantNodes.some((n) => n && n.type === 'SpreadElement');
    let preResolved = null;
    if (!hasSpread) {
      preResolved = variantNodes.map((n) => {
        const rec = extractAstRhsRec(n, state, 1);
        if (isRecEmpty(rec) && isPotentiallyDynamicUnknownExpr(n)) {
          rec.flags.add(OBJ_FLAG.HAS_UNRESOLVED_VALUE);
          rec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
        }
        return rec;
      });
    }
    const varRoot = prevRoot ? cloneRec(prevRoot) : createEmptyRec();
    const ok = mutateAtContainerPath(varRoot, pathInfo.segments, 0, (leafRec) =>
      applyInPlaceArrayOpToRec(leafRec, [method], variantNodes, state, preResolved)
    );
    if (ok) {
      mergeRecInto(mergedRoot, varRoot, 0);
      mutatedAny = true;
    }
  }
  if (!mutatedAny) return null;
  if (lengths.size > 1 && (method === 'push' || method === 'unshift' || method === 'splice')) {
    mutateAtContainerPath(mergedRoot, pathInfo.segments, 0, (leafRec) => {
      leafRec.flags.add(OBJ_FLAG.NON_EXACT_STRING);
      leafRec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
      return true;
    });
  }
  return finalizeContainerMutation(pathInfo, mergedRoot, state);
}

function applyMapOrSetClearOrDeleteMutation(targetNode, kind, state) {
  const pathInfo = extractContainerAccessPath(targetNode, state);
  if (!pathInfo) return null;
  const prevRoot = resolveContainerRootRec(pathInfo, state);
  if (!prevRoot) return null;
  const nextRoot = cloneRec(prevRoot);
  const mutated = mutateAtContainerPath(nextRoot, pathInfo.segments, 0, (leafRec) => {
    if (kind === CONTAINER_KIND.MAP) {
      for (const k of Array.from(leafRec.objProps.keys())) {
        if (!isPreservedInternalPropKey(k)) leafRec.objProps.delete(k);
      }
      leafRec.flags.add(OBJ_FLAG.MAP_ORDER_MUTATED);
    } else {
      leafRec.arrItems = [];
      leafRec.arrOverflow = makeOverflowRec();
      leafRec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
      leafRec.flags.add(OBJ_FLAG.NON_EXACT_STRING);
    }
    return true;
  });
  return mutated ? finalizeContainerMutation(pathInfo, nextRoot, state) : null;
}

function getProtoMetaContainerMutation(callee, props, safeArgs, state) {
  const isCall = props.includes('call');
  const isApply = props.includes('apply');
  if (!isCall && !isApply) return null;
  const isReflect = isApply && collectObjectFlags(callee.object, state, 1).has(OBJ_FLAG.REFLECT);
  const fnNode = isReflect ? safeArgs[0] : callee.object;
  const detectedList = detectProtoContainerMethods(fnNode, state);
  if (detectedList.length === 0) return null;
  const targetNode = isReflect ? safeArgs[1] : safeArgs[0];
  if (!targetNode) return null;
  const argListNode = isReflect ? safeArgs[2] : isApply ? safeArgs[1] : null;
  const argListRec = isApply && argListNode ? extractAstRhsRec(argListNode, state, 1) : null;
  const argListUntrusted = Boolean(
    argListRec &&
      (argListRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW) ||
        argListRec.flags.has(OBJ_FLAG.HAS_DYNAMIC_KEY) ||
        hasMetaProp(argListRec, INTERNAL_SENTINEL_KEYS.PROXY_GET_TRAP) ||
        (argListRec.arrOverflow && !isRecEmpty(argListRec.arrOverflow)))
  );
  const argVariants = isApply ? (argListUntrusted ? null : extractAppliedArgNodeVariants(argListNode, state)) : [safeArgs.slice(1)];
  const out = [];
  for (const detected of detectedList) {
    if (detected.kind === CONTAINER_KIND.ARRAY) {
      if (argListUntrusted) {
        const mut = applyArrayContainerMutationToTarget(targetNode, detected.method, [], null, state, true);
        if (mut) out.push(mut);
      } else if (argVariants !== null) {
        const mut = applyArrayArgVariantsToTarget(targetNode, detected.method, argVariants, state);
        if (mut) out.push(mut);
      } else {
        const resolvedItems = argListNode ? evalStaticArrayItemRecs(argListNode, state, 1) : null;
        const mut = resolvedItems
          ? applyArrayContainerMutationToTarget(targetNode, detected.method, [], resolvedItems, state, false)
          : applyArrayContainerMutationToTarget(targetNode, detected.method, [], null, state, true);
        if (mut) out.push(mut);
      }
      continue;
    }
    if (detected.kind === CONTAINER_KIND.MAP || detected.kind === CONTAINER_KIND.SET) {
      if (detected.method === 'clear' || detected.method === 'delete' || argListUntrusted) {
        const mut = applyMapOrSetClearOrDeleteMutation(targetNode, detected.kind, state);
        if (mut) out.push(mut);
        continue;
      }
    }
    const steps = (argVariants || [[]]).map((args) => ({ args }));
    if (detected.kind === CONTAINER_KIND.MAP) {
      const entries = collectMapMutationEntries(steps, state);
      const mut = entries.length > 0 ? applyMapEntriesToTarget(targetNode, entries, state) : null;
      if (mut) out.push(mut);
    } else {
      const values = collectSetMutationValues(steps, state);
      const mut = values.length > 0 ? applySetValuesToTarget(targetNode, values, state) : null;
      if (mut) out.push(mut);
    }
  }
  return out.length > 0 ? out : null;
}

function applyDetectedBoundMutation(targetNode, detected, argRecs, state, forcePoison = false) {
  if (!targetNode || !detected) return null;
  if (detected.kind === CONTAINER_KIND.ARRAY) {
    return applyArrayContainerMutationToTarget(targetNode, detected.method, [], argRecs, state, forcePoison);
  }
  if ((detected.kind === CONTAINER_KIND.MAP || detected.kind === CONTAINER_KIND.SET) && (detected.method === 'clear' || detected.method === 'delete' || forcePoison)) {
    return applyMapOrSetClearOrDeleteMutation(targetNode, detected.kind, state);
  }
  if (detected.kind === CONTAINER_KIND.MAP && argRecs.length >= 2) {
    const keys = recToCoercibleStrings(argRecs[0]);
    const mapKeys = keys.length > 0 ? keys : [INTERNAL_SENTINEL_KEYS.WEAK_MAP_ANY];
    return applyMapEntriesToTarget(targetNode, [{ keys: mapKeys, valRec: argRecs[1] }], state);
  }
  if (detected.kind === CONTAINER_KIND.SET && argRecs.length > 0) {
    return applySetValuesToTarget(targetNode, [argRecs[0]], state);
  }
  return null;
}

function isUntrustedAppliedArgList(argListNode, argListRec, state) {
  const rec = argListRec || (argListNode ? extractAstRhsRec(argListNode, state, 1) : null);
  return Boolean(
    rec &&
      (rec.flags.has(OBJ_FLAG.FOLD_OVERFLOW) ||
        rec.flags.has(OBJ_FLAG.HAS_DYNAMIC_KEY) ||
        hasMetaProp(rec, INTERNAL_SENTINEL_KEYS.PROXY_GET_TRAP) ||
        (rec.arrOverflow && !isRecEmpty(rec.arrOverflow)))
  );
}

function getInPlaceBoundMetaDelegatedMutation(bc, combinedArgNodes, combinedArgRecs, state) {
  if (bc.tag === SPECIAL_TAG.META_CALL || bc.tag === SPECIAL_TAG.META_APPLY) {
    const fnNode = bc.thisNode || null;
    const detectedList = fnNode ? detectProtoContainerMethods(fnNode, state) : [];
    const targetNode = combinedArgNodes[0] || null;
    if (detectedList.length === 0 || !targetNode) return null;
    const out = [];
    if (bc.tag === SPECIAL_TAG.META_APPLY) {
      const argArrNode = combinedArgNodes[1] || null;
      const untrusted = isUntrustedAppliedArgList(argArrNode, combinedArgRecs[1], state);
      const items = untrusted
        ? null
        : argArrNode
          ? evalStaticArrayItemRecs(argArrNode, state, 1)
          : combinedArgRecs[1]
            ? combinedArgRecs[1].arrItems
            : null;
      for (const detected of detectedList) {
        const mut = applyDetectedBoundMutation(targetNode, detected, items || [], state, !items || untrusted);
        if (mut) out.push(mut);
      }
      return out.length > 0 ? out : null;
    }
    for (const detected of detectedList) {
      const mut = applyDetectedBoundMutation(targetNode, detected, combinedArgRecs.slice(1), state, false);
      if (mut) out.push(mut);
    }
    return out.length > 0 ? out : null;
  }
  if (bc.tag === SPECIAL_TAG.REFLECT_APPLY) {
    const fnNode = combinedArgNodes[0] || null;
    const targetNode = combinedArgNodes[1] || null;
    const detectedList = fnNode ? detectProtoContainerMethods(fnNode, state) : [];
    if (detectedList.length === 0 || !targetNode) return null;
    const argArrNode = combinedArgNodes[2] || null;
    const untrusted = isUntrustedAppliedArgList(argArrNode, combinedArgRecs[2], state);
    const items = untrusted
      ? null
      : argArrNode
        ? evalStaticArrayItemRecs(argArrNode, state, 1)
        : combinedArgRecs[2]
          ? combinedArgRecs[2].arrItems
          : null;
    const out = [];
    for (const detected of detectedList) {
      const mut = applyDetectedBoundMutation(targetNode, detected, items || [], state, !items || untrusted);
      if (mut) out.push(mut);
    }
    return out.length > 0 ? out : null;
  }
  return null;
}

function applyBoundLegacyAccessorMutation(targetNode, tag, combinedArgNodes, combinedArgRecs, state) {
  const isGetter = tag === `${TAG_PREFIX.OBJECT}__defineGetter__`;
  const isSetter = tag === `${TAG_PREFIX.OBJECT}__defineSetter__`;
  if (!isGetter && !isSetter) return null;
  if (combinedArgRecs.length < 2) return null;
  const pathInfo = extractContainerAccessPath(targetNode, state);
  if (!pathInfo) return null;
  const prevRoot = resolveContainerRootRec(pathInfo, state);
  const nextRoot = prevRoot ? cloneRec(prevRoot) : createEmptyRec();
  const keyNode = combinedArgNodes[0] || null;
  const keyRec = combinedArgRecs[0];
  const fnRec = combinedArgRecs[1];
  const mutated = mutateAtContainerPath(nextRoot, pathInfo.segments, 0, (leafRec) => {
    const keys = keyNode
      ? evalCoercibleStringCandidates(keyNode, state, 1)
      : recToCoercibleStrings(keyRec, null, state);
    if (keys.length === 0) {
      leafRec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
      leafRec.flags.add(OBJ_FLAG.HAS_DYNAMIC_KEY);
      if (isSetter) {
        leafRec.flags.add(OBJ_FLAG.CALLABLE_OVERFLOW);
        setMetaProp(leafRec, `${INTERNAL_SENTINEL_KEYS.SETTER_PREFIX}*`, fnRec);
        recordGlobalProtoSetterIfNeeded(targetNode, leafRec, ['*'], fnRec, state);
      }
      markFoldOverflow(state);
      return true;
    }
    let changed = false;
    if (isGetter) {
      const synthDesc = createEmptyRec();
      setPropOnTargetRec(synthDesc, 'get', fnRec);
      const valRec = extractDescriptorPropValueFromRec(synthDesc, leafRec, state);
      if (valRec) {
        for (const k of keys) setPropOnTargetRec(leafRec, k, valRec);
        changed = true;
      }
    }
    if (isSetter && !isRecEmpty(fnRec)) {
      for (const k of keys) setMetaProp(leafRec, `${INTERNAL_SENTINEL_KEYS.SETTER_PREFIX}${k}`, fnRec);
      recordGlobalProtoSetterIfNeeded(targetNode, leafRec, keys, fnRec, state);
      changed = true;
    }
    return changed;
  });
  return mutated ? finalizeContainerMutation(pathInfo, nextRoot, state) : null;
}

function getInPlaceBoundContainerMutation(callNode, safeArgs, state) {
  const boundCalls = resolveAstBoundCalls(callNode.callee, state, 1);
  if (boundCalls.length === 0) return null;
  const callArgRecs = expandCallArgRecsBestEffort(safeArgs, state, 1);
  const out = [];
  for (const bc of boundCalls) {
    if (!bc || !bc.tag) continue;
    const combinedArgRecs = (bc.args || []).concat(callArgRecs);
    const combinedArgNodes = (Array.isArray(bc.argNodes) ? bc.argNodes : []).concat(safeArgs);
    const delegated = getInPlaceBoundMetaDelegatedMutation(bc, combinedArgNodes, combinedArgRecs, state);
    if (delegated) {
      out.push(...delegated);
      continue;
    }
    if (bc.tag === `${TAG_PREFIX.OBJECT}__defineGetter__` || bc.tag === `${TAG_PREFIX.OBJECT}__defineSetter__`) {
      const targetNodes = Array.isArray(bc.thisNodes) && bc.thisNodes.length > 0 ? bc.thisNodes : bc.thisNode ? [bc.thisNode] : [];
      for (const targetNode of targetNodes) {
        const mut = applyBoundLegacyAccessorMutation(targetNode, bc.tag, combinedArgNodes, combinedArgRecs, state);
        if (mut) out.push(mut);
      }
      continue;
    }
    const detected = detectProtoContainerMethodFromTag(bc.tag);
    if (!detected) continue;
    const targetNodes = Array.isArray(bc.thisNodes) && bc.thisNodes.length > 0 ? bc.thisNodes : bc.thisNode ? [bc.thisNode] : [];
    for (const targetNode of targetNodes) {
      const mut = applyDetectedBoundMutation(targetNode, detected, combinedArgRecs, state, false);
      if (mut) out.push(mut);
    }
  }
  return out.length > 0 ? out : null;
}

function extractDescriptorPropValueFromRec(descRec, targetRec, state) {
  if (!descRec || !descRec.objProps) return null;
  const out = createEmptyRec();
  const valProp = lookupDirectObjProp(descRec, 'value', state);
  if (valProp) mergeRecInto(out, valProp, 0);
  const getProp = lookupDirectObjProp(descRec, 'get', state);
  if (getProp) {
    if (getProp.flags.has(OBJ_FLAG.FOLD_OVERFLOW)) {
      out.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
      markFoldOverflow(state);
    }
    for (const fnNode of getProp.fnNodes) {
      mergeRecInto(out, evalUserFnCallReturnRec(fnNode, [], state, 1, targetRec), 0);
    }
    for (const bf of getProp.boundFnNodes) {
      mergeRecInto(out, evalUserFnCallReturnRec(bf.fnNode, bf.args, state, 1, targetRec, bf.boundThisRec || null), 0);
    }
    for (const bc of getProp.boundCalls) {
      for (const s of evalTaggedStringCall(bc.tag, bc.args, bc.thisArg, 0, state)) out.constVals.add(s);
    }
  }
  return isRecEmpty(out) ? null : out;
}

function registerDescriptorSetterOnLeaf(leafRec, keys, descRec, state = null) {
  const setProp = descRec ? lookupDirectObjProp(descRec, 'set', state) : null;
  if (!setProp || isRecEmpty(setProp)) return false;
  for (const k of keys) setMetaProp(leafRec, `${INTERNAL_SENTINEL_KEYS.SETTER_PREFIX}${k}`, setProp);
  return true;
}

function applyDescriptorEnumerableFlag(leafRec, keys, descRec, state) {
  const enumRec = descRec ? lookupDirectObjProp(descRec, 'enumerable', state) : null;
  if (!enumRec || isDefinitelyFalsyRec(enumRec)) {
    for (const k of keys) markNonEnumerableKey(leafRec, k);
    return;
  }
  if (isDefinitelyTruthyRec(enumRec)) {
    const nonEnum = getMetaProp(leafRec, INTERNAL_SENTINEL_KEYS.NON_ENUMERABLE_KEYS);
    if (nonEnum) {
      for (const k of keys) nonEnum.constVals.delete(k);
    }
    return;
  }
  leafRec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
  markFoldOverflow(state);
}

function applySingleDefinePropToLeaf(leafRec, keyNode, descNode, state, targetNode = null) {
  const strKeys = evalCoercibleStringCandidates(keyNode, state, 1);
  const symKeys = extractSymbolPropKeys(keyNode, state);
  const allKeys = strKeys.slice();
  for (const symKey of symKeys) {
    if (!allKeys.includes(symKey)) allKeys.push(symKey);
  }
  const descRec = extractAstRhsRec(descNode, state, 1);
  if (allKeys.length === 0) {
    const setFn = descRec ? lookupDirectObjProp(descRec, 'set', state) : null;
    const getFn = descRec ? lookupDirectObjProp(descRec, 'get', state) : null;
    const valDef = descRec ? lookupDirectObjProp(descRec, 'value', state) : null;
    const hasSetter = Boolean(setFn && !isRecEmpty(setFn));
    const hasGetter = Boolean(getFn && !isRecEmpty(getFn));
    const hasValue = Boolean(valDef && !isRecEmpty(valDef));
    leafRec.flags.add(OBJ_FLAG.HAS_DYNAMIC_KEY);
    leafRec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
    if (hasSetter || (descRec && (descRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW) || descRec.flags.has(OBJ_FLAG.CALLABLE_OVERFLOW)))) {
      leafRec.flags.add(OBJ_FLAG.CALLABLE_OVERFLOW);
    }
    if (hasSetter) {
      mergeIntoOverflowSlot(leafRec, OVERFLOW_SLOT.OBJ, setFn, 0);
      recordGlobalProtoSetterIfNeeded(targetNode, leafRec, ['*'], setFn, state);
    }
    if (hasValue || hasGetter) {
      const valRec = extractDescriptorPropValueFromRec(descRec, leafRec, state);
      if (valRec) mergeIntoOverflowSlot(leafRec, OVERFLOW_SLOT.OBJ, valRec, 0);
    }
    if (descRec && descRec.objOverflow) mergeIntoOverflowSlot(leafRec, OVERFLOW_SLOT.OBJ, descRec.objOverflow, 0);
    markFoldOverflow(state);
    return true;
  }
  if (strKeys.length > 0) applyDescriptorEnumerableFlag(leafRec, strKeys, descRec, state);
  const valRec = extractDescriptorPropValueFromRec(descRec, leafRec, state);
  let changed = false;
  if (valRec) {
    for (const k of strKeys) {
      setPropOnTargetRec(leafRec, k, valRec);
      if (k === 'length' || CANONICAL_ARRAY_INDEX_RE.test(k)) {
        syncArrayPropWriteToLeaf(leafRec, k, valRec, state);
      }
    }
    for (const symKey of symKeys) setMetaProp(leafRec, symKey, valRec);
    changed = true;
  }
  if (registerDescriptorSetterOnLeaf(leafRec, allKeys, descRec, state)) {
    const setFn = descRec ? lookupDirectObjProp(descRec, 'set', state) : null;
    recordGlobalProtoSetterIfNeeded(targetNode, leafRec, allKeys, setFn, state);
    changed = true;
  }
  return changed;
}

function applyInlineMultiDefineProps(leafRec, propsObjNode, state, targetNode = null) {
  let changed = false;
  for (const prop of propsObjNode.properties || []) {
    if (!prop) continue;
    if (prop.type === 'SpreadElement') {
      const spreadMap = evalStaticObjPropMap(prop.argument, state, 1);
      if (spreadMap) {
        if (applyMappedMultiDefineProps(leafRec, spreadMap, state, targetNode)) changed = true;
      } else if (hasRecOverflowOrUnresolved(extractAstRhsRec(prop.argument, state, 1))) {
        leafRec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
        changed = true;
      }
      continue;
    }
    if (prop.type !== 'Property') continue;
    const keys = extractPatternPropKeys(prop, state);
    if (keys.length === 0) continue;
    const descRec = extractAstRhsRec(prop.value, state, 1);
    applyDescriptorEnumerableFlag(leafRec, keys, descRec, state);
    const valRec = extractDescriptorPropValueFromRec(descRec, leafRec, state);
    if (valRec) {
      for (const k of keys) {
        setPropOnTargetRec(leafRec, k, valRec);
        if (k === 'length' || CANONICAL_ARRAY_INDEX_RE.test(k)) {
          syncArrayPropWriteToLeaf(leafRec, k, valRec, state);
        }
      }
      changed = true;
    }
    if (registerDescriptorSetterOnLeaf(leafRec, keys, descRec, state)) {
      const setFn = descRec ? lookupDirectObjProp(descRec, 'set', state) : null;
      recordGlobalProtoSetterIfNeeded(targetNode, leafRec, keys, setFn, state);
      changed = true;
    }
  }
  return changed;
}

function applyMappedMultiDefineProps(leafRec, descMap, state, targetNode = null) {
  let changed = false;
  if (descMap.has(OBJ_OVERFLOW_KEY)) {
    leafRec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
    mergeIntoOverflowSlot(leafRec, OVERFLOW_SLOT.OBJ, descMap.get(OBJ_OVERFLOW_KEY), 0);
    changed = true;
  }
  for (const [k, descRec] of descMap.entries()) {
    if (typeof k !== 'string') continue;
    applyDescriptorEnumerableFlag(leafRec, [k], descRec, state);
    const valRec = extractDescriptorPropValueFromRec(descRec, leafRec, state);
    if (valRec) {
      setPropOnTargetRec(leafRec, k, valRec);
      if (k === 'length' || CANONICAL_ARRAY_INDEX_RE.test(k)) {
        syncArrayPropWriteToLeaf(leafRec, k, valRec, state);
      }
      changed = true;
    }
    if (registerDescriptorSetterOnLeaf(leafRec, [k], descRec, state)) {
      const setFn = descRec ? lookupDirectObjProp(descRec, 'set', state) : null;
      recordGlobalProtoSetterIfNeeded(targetNode, leafRec, [k], setFn, state);
      changed = true;
    }
  }
  return changed;
}

function applyMultiDefinePropsToLeaf(leafRec, propsObjNode, state, targetNode = null) {
  if (!propsObjNode) return false;
  if (propsObjNode.type === 'ObjectExpression') return applyInlineMultiDefineProps(leafRec, propsObjNode, state, targetNode);
  const descMap = evalStaticObjPropMap(propsObjNode, state, 1);
  return descMap ? applyMappedMultiDefineProps(leafRec, descMap, state, targetNode) : false;
}

function getInPlaceDefinePropertyMutation(callNode, safeArgs, state) {
  const out = [];
  for (const inv of collectMetaStaticCallInvocations(callNode, safeArgs, state)) {
    const isSingle = inv.tags.includes(SPECIAL_TAG.OBJECT_DEFINE_PROP) || inv.tags.includes(SPECIAL_TAG.REFLECT_DEFINE_PROP);
    const isMulti = inv.tags.includes(SPECIAL_TAG.OBJECT_DEFINE_PROPS);
    if (!isSingle && !isMulti) continue;
    const fwdArgs = inv.fwdArgs;
    if (!fwdArgs || fwdArgs.length < 2 || !fwdArgs[0]) {
      failClosedUnresolvedMetaMutation(inv, out, state);
      continue;
    }
    const pathInfo = extractContainerAccessPath(fwdArgs[0], state);
    if (!pathInfo) {
      markFoldOverflow(state);
      const store = getGlobalProtoSetters(state);
      if (store && isSingle && fwdArgs.length >= 3) {
        const dRec = extractAstRhsRec(fwdArgs[2], state, 1);
        const setFn = dRec ? lookupDirectObjProp(dRec, 'set', state) : null;
        if (setFn && !isRecEmpty(setFn)) {
          const ks = evalCoercibleStringCandidates(fwdArgs[1], state, 1);
          for (const k of ks.length > 0 ? ks : ['*']) {
            setMetaProp(store, `${INTERNAL_SENTINEL_KEYS.SETTER_PREFIX}${k}`, setFn);
          }
        }
      }
      continue;
    }
    const prevRoot = resolveContainerRootRec(pathInfo, state);
    const nextRoot = prevRoot ? cloneRec(prevRoot) : createEmptyRec();
    if (pathInfo.truncated) {
      nextRoot.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
      nextRoot.flags.add(OBJ_FLAG.CALLABLE_OVERFLOW);
      markFoldOverflow(state);
    }
    const mutated = mutateAtContainerPath(nextRoot, pathInfo.segments, 0, (leafRec) =>
      pathInfo.truncated
        ? true
        : isSingle && fwdArgs.length >= 3
          ? applySingleDefinePropToLeaf(leafRec, fwdArgs[1], fwdArgs[2], state, fwdArgs[0])
          : isMulti && applyMultiDefinePropsToLeaf(leafRec, fwdArgs[1], state, fwdArgs[0])
    );
    if (mutated) {
      const fin = finalizeContainerMutation(pathInfo, nextRoot, state);
      if (fin) out.push(fin);
    }
  }
  return out.length > 0 ? out : null;
}

function getInPlaceReflectSetMutation(callNode, safeArgs, state) {
  const out = [];
  for (const inv of collectMetaStaticCallInvocations(callNode, safeArgs, state)) {
    if (!inv.tags.includes(SPECIAL_TAG.REFLECT_SET)) continue;
    const fwdArgs = inv.fwdArgs;
    if (!fwdArgs || fwdArgs.length < 3 || !fwdArgs[0]) {
      failClosedUnresolvedMetaMutation(inv, out, state);
      continue;
    }
    const pathInfo = extractContainerAccessPath(fwdArgs[0], state);
    if (!pathInfo) continue;
    const prevRoot = resolveContainerRootRec(pathInfo, state);
    if (prevRoot) propagateProxyWriteToTargets(prevRoot, state, (n, r) => out.push({ name: n, rec: r }));
    const keys = evalCoercibleStringCandidates(fwdArgs[1], state, 1, { includeNumbers: true });
    for (const symKey of extractSymbolPropKeys(fwdArgs[1], state)) {
      if (!keys.includes(symKey)) keys.push(symKey);
    }
    const idxs = collectNumericIndexCandidates(fwdArgs[1], state, 1);
    const valRec = extractAstRhsRec(fwdArgs[2], state, 1);
    const nextRoot = prevRoot ? cloneRec(prevRoot) : createEmptyRec();
    const mutated = mutateAtContainerPath(nextRoot, pathInfo.segments, 0, (leafRec) => {
      if (keys.length === 0 && idxs.length === 0) {
        leafRec.flags.add(OBJ_FLAG.HAS_DYNAMIC_KEY);
        leafRec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
        mergeIntoOverflowSlot(leafRec, OVERFLOW_SLOT.OBJ, valRec, 0);
        markFoldOverflow(state);
        return true;
      }
      for (const k of keys) {
        setPropOnTargetRec(leafRec, k, valRec);
        if (k === 'length' || CANONICAL_ARRAY_INDEX_RE.test(k)) {
          syncArrayPropWriteToLeaf(leafRec, k, valRec, state);
        }
      }
      if (idxs.length > 0) applyMemberIndexWrite(leafRec, fwdArgs[1], valRec, state);
      return true;
    });
    if (mutated) {
      const fin = finalizeContainerMutation(pathInfo, nextRoot, state);
      if (fin) out.push(fin);
    }
  }
  return out.length > 0 ? out : null;
}

function getInPlaceSetPrototypeOfMutation(callNode, safeArgs, state) {
  const out = [];
  for (const inv of collectMetaStaticCallInvocations(callNode, safeArgs, state)) {
    if (!inv.tags.includes(SPECIAL_TAG.OBJECT_SET_PROTO) && !inv.tags.includes(SPECIAL_TAG.REFLECT_SET_PROTO)) continue;
    const fwdArgs = inv.fwdArgs;
    if (!fwdArgs || fwdArgs.length < 2 || !fwdArgs[0]) {
      failClosedUnresolvedMetaMutation(inv, out, state);
      continue;
    }
    const pathInfo = extractContainerAccessPath(fwdArgs[0], state);
    if (!pathInfo) continue;
    const protoRec = extractAstRhsRec(fwdArgs[1], state, 1);
    const prevRoot = resolveContainerRootRec(pathInfo, state);
    const nextRoot = prevRoot ? cloneRec(prevRoot) : createEmptyRec();
    const mutated = mutateAtContainerPath(nextRoot, pathInfo.segments, 0, (leafRec) => {
      mergeRecInto(leafRec, protoRec, 0);
      addProtoRefsFromNode(fwdArgs[1], leafRec, state);
      return true;
    });
    if (mutated) {
      const fin = finalizeContainerMutation(pathInfo, nextRoot, state);
      if (fin) out.push(fin);
    }
  }
  return out.length > 0 ? out : null;
}

function getInPlaceLegacyGetterMutation(callee, props, safeArgs, state) {
  const resolved = resolveLegacyAccessorCall(callee, props, safeArgs, state);
  if (!resolved) return null;
  const pathInfo = extractContainerAccessPath(resolved.targetNode, state);
  if (!pathInfo) return null;
  const keys = resolved.keyNode
    ? evalCoercibleStringCandidates(resolved.keyNode, state, 1)
    : recToCoercibleStrings(resolved.keyRec, null, state);
  const fnRec = resolved.fnRec;
  const prevRoot = resolveContainerRootRec(pathInfo, state);
  const nextRoot = prevRoot ? cloneRec(prevRoot) : createEmptyRec();
  const mutated = mutateAtContainerPath(nextRoot, pathInfo.segments, 0, (leafRec) => {
    if (keys.length === 0) {
      if (hasRecOverflowOrUnresolved(resolved.keyRec)) {
        leafRec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
        return true;
      }
      return false;
    }
    let changed = false;
    if (resolved.isGetter) {
      const synthDesc = createEmptyRec();
      setPropOnTargetRec(synthDesc, 'get', fnRec);
      const valRec = extractDescriptorPropValueFromRec(synthDesc, leafRec, state);
      if (valRec) {
        for (const k of keys) {
          setPropOnTargetRec(leafRec, k, valRec);
          if (k === 'length' || CANONICAL_ARRAY_INDEX_RE.test(k)) {
            syncArrayPropWriteToLeaf(leafRec, k, valRec, state);
          }
        }
        changed = true;
      }
    }
    if (resolved.isSetter && !isRecEmpty(fnRec)) {
      for (const k of keys) setMetaProp(leafRec, `${INTERNAL_SENTINEL_KEYS.SETTER_PREFIX}${k}`, fnRec);
      recordGlobalProtoSetterIfNeeded(resolved.targetNode, leafRec, keys, fnRec, state);
      changed = true;
    }
    return changed;
  });
  return mutated ? finalizeContainerMutation(pathInfo, nextRoot, state) : null;
}

function poisonByteArrayByOwnerAndName(owner, name, state, out) {
  if (!owner || !name) return;
  const prev = owner.bindings.get(name);
  if (!prev || !prev.flags.has(OBJ_FLAG.BYTE_ARRAY)) return;
  const next = cloneRec(prev);
  if (!poisonMutatedContainerRec(next, false)) return;
  mergeRecInto(prev, next, 0);
  const root = getRootEvalState(state);
  if (root) bumpEvalMemoEpoch(root);
  if (state && state.evalScopeInfo && findOwnerScopeInfo(state.evalScopeInfo, name, null) === owner) {
    out.push({ name, rec: next });
  }
}

function getSharedBufferAliasMutation(targetObjExpr, state) {
  if (!targetObjExpr) return null;
  const baseExpr = unwrapSubarrayObjectExpr(targetObjExpr, state);
  const pathInfo = extractContainerAccessPath(baseExpr, state);
  if (!pathInfo) return null;
  const prevRoot = resolveContainerRootRec(pathInfo, state);
  if (!prevRoot) return null;
  const nextRoot = cloneRec(prevRoot);
  const mutated = mutateAtContainerPath(nextRoot, pathInfo.segments, 0, (leafRec) =>
    leafRec.flags.has(OBJ_FLAG.BYTE_ARRAY) ? poisonMutatedContainerRec(leafRec, false) : false
  );
  return mutated ? finalizeContainerMutation(pathInfo, nextRoot, state) : null;
}

function getSharedBufferAliasMutations(targetObjExpr, state) {
  const out = [];
  const direct = getSharedBufferAliasMutation(targetObjExpr, state);
  if (direct) out.push(direct);
  if (targetObjExpr) {
    for (const rawCand of expandAstCandidates(targetObjExpr, 0, state)) {
      const cand = unwrapSubarrayObjectExpr(rawCand, state);
      if (!cand || cand.type !== 'Identifier') continue;
      for (const origin of collectTransitiveByteArrayOrigins(cand.name, state)) {
        poisonByteArrayByOwnerAndName(origin.owner, origin.name, state, out);
      }
    }
  }
  return out;
}

const PARAM_BUFFER_ACCESS_MEMO = new WeakMap();

function astBodyAccessesParamBufferOrSubarray(node, paramName, depth = 0, aliases = null) {
  if (!node || typeof node !== 'object' || depth > 16) return false;
  if (depth === 0 && !aliases && !Array.isArray(node)) {
    let byName = PARAM_BUFFER_ACCESS_MEMO.get(node);
    if (byName && byName.has(paramName)) return byName.get(paramName);
    const computed = astBodyAccessesParamBufferOrSubarrayImpl(node, paramName, 0, new Set([paramName]));
    if (!byName) {
      byName = new Map();
      PARAM_BUFFER_ACCESS_MEMO.set(node, byName);
    }
    byName.set(paramName, computed);
    return computed;
  }
  return astBodyAccessesParamBufferOrSubarrayImpl(node, paramName, depth, aliases || new Set([paramName]));
}

function astBodyAccessesParamBufferOrSubarrayImpl(node, paramName, depth, paramAliases) {
  if (!node || typeof node !== 'object' || depth > 16) return false;
  if (Array.isArray(node)) {
    return node.some((it) => astBodyAccessesParamBufferOrSubarrayImpl(it, paramName, depth + 1, paramAliases));
  }
  if (
    node.type === 'VariableDeclarator' &&
    node.id &&
    node.id.type === 'Identifier' &&
    node.init &&
    node.init.type === 'Identifier' &&
    paramAliases.has(node.init.name)
  ) {
    paramAliases.add(node.id.name);
  }
  if (
    node.type === 'VariableDeclarator' &&
    node.id &&
    node.id.type === 'ObjectPattern' &&
    node.init &&
    node.init.type === 'Identifier' &&
    paramAliases.has(node.init.name)
  ) {
    for (const p of node.id.properties || []) {
      const k = p && p.type === 'Property' && !p.computed && p.key ? p.key.name || String(p.key.value) : null;
      if (k === 'buffer' || k === 'subarray') return true;
      if (p && p.type === 'Property' && p.computed) return true;
    }
  }
  if (
    node.type === 'AssignmentExpression' &&
    node.left &&
    node.left.type === 'Identifier' &&
    node.right &&
    node.right.type === 'Identifier' &&
    paramAliases.has(node.right.name)
  ) {
    paramAliases.add(node.left.name);
  }
  if (node.type === 'MemberExpression' && node.object && node.object.type === 'Identifier' && paramAliases.has(node.object.name)) {
    if (!node.computed && node.property && (node.property.name === 'buffer' || node.property.name === 'subarray')) {
      return true;
    }
    if (node.computed) {
      if (!node.property || node.property.type !== 'Literal' || node.property.value === 'buffer' || node.property.value === 'subarray') {
        return true;
      }
    }
  }
  if (node.type === 'CallExpression' && Array.isArray(node.arguments) && node.arguments.length >= 2) {
    const hasParamArg = node.arguments.some((a) => a && a.type === 'Identifier' && paramAliases.has(a.name));
    const hasBufArg = node.arguments.some((a) => a && a.type === 'Literal' && (a.value === 'buffer' || a.value === 'subarray'));
    if (hasParamArg && hasBufArg) return true;
  }
  if (node.type === 'CallExpression' && node.callee && node.callee.type === 'MemberExpression') {
    const isMetaCall = node.callee.property && (node.callee.property.name === 'call' || node.callee.property.name === 'apply');
    const passesParam = Array.isArray(node.arguments) && node.arguments.some((a) => a && a.type === 'Identifier' && paramAliases.has(a.name));
    if (isMetaCall && passesParam) {
      let cur = node.callee.object;
      let steps = 0;
      while (cur && steps < 8) {
        if (cur.type === 'CallExpression' && Array.isArray(cur.arguments) && cur.arguments.some((a) => a && a.type === 'Literal' && (a.value === 'buffer' || a.value === 'subarray'))) {
          return true;
        }
        cur = cur.type === 'MemberExpression' ? cur.object : null;
        steps += 1;
      }
    }
  }
  if (node.type === 'ReturnStatement' && node.argument && node.argument.type === 'Identifier' && paramAliases.has(node.argument.name)) {
    return false;
  }
  for (const key of Object.keys(node)) {
    if (NON_VALUE_SKIP_KEYS.has(key)) continue;
    if (astBodyAccessesParamBufferOrSubarrayImpl(node[key], paramName, depth + 1, paramAliases)) return true;
  }
  return false;
}

function isBufferGetterOrSubarrayNode(fnNode, state) {
  if (!fnNode) return false;
  if (resolveAstSpecialFnTags(fnNode, state, 1).some((t) => t === SPECIAL_TAG.TYPED_ARRAY_BUFFER_GETTER || t === SPECIAL_TAG.TYPED_ARRAY_SUBARRAY)) {
    return true;
  }
  for (const c of expandAstCandidates(fnNode, 0, state)) {
    if (c && c.type === 'MemberExpression' && extractMemberPropertyCandidates(c, state).includes('subarray')) {
      return true;
    }
  }
  return false;
}

function recContainsByteArray(rec, depth = 0, seen = null) {
  if (!rec || depth > 4) return false;
  const visited = seen || new Set();
  if (visited.has(rec)) return false;
  visited.add(rec);
  if (rec.flags.has(OBJ_FLAG.BYTE_ARRAY)) return true;
  for (const it of rec.arrItems) {
    if (recContainsByteArray(it, depth + 1, visited)) return true;
  }
  for (const v of rec.objProps.values()) {
    if (recContainsByteArray(v, depth + 1, visited)) return true;
  }
  return false;
}

function poisonNestedByteArraysInArg(argNode, state, out) {
  if (!argNode) return;
  if (argNode.type === 'ObjectExpression' && Array.isArray(argNode.properties)) {
    for (const p of argNode.properties) {
      if (p && p.type === 'Property' && p.value) out.push(...getSharedBufferAliasMutations(p.value, state));
    }
  } else if (argNode.type === 'ArrayExpression' && Array.isArray(argNode.elements)) {
    for (const el of argNode.elements) {
      if (el) out.push(...getSharedBufferAliasMutations(el, state));
    }
  } else {
    out.push(...getSharedBufferAliasMutations(argNode, state));
  }
}

function getSharedBufferMetaTagTargetArg(tag) {
  if (tag === `${TAG_PREFIX.TEXT_ENCODER}encodeInto`) return 1;
  if (typeof tag === 'string' && tag.startsWith(TAG_PREFIX.ATOMICS)) {
    const method = tag.slice(TAG_PREFIX.ATOMICS.length);
    if (ATOMICS_MUTATION_METHODS.has(method)) return 0;
  }
  return -1;
}

function getInPlaceSharedBufferCallMutation(callNode, safeArgs, state) {
  const out = [];
  const tags = resolveAstSpecialFnTags(callNode.callee, state);
  if (tags.includes(SPECIAL_TAG.REFLECT_GET) && safeArgs.length >= 2) {
    if (evalCoercibleStringCandidates(safeArgs[1], state, 1).includes('buffer')) {
      out.push(...getSharedBufferAliasMutations(safeArgs[0], state));
    }
  }
  for (const tag of tags) {
    const targetIdx = getSharedBufferMetaTagTargetArg(tag);
    if (targetIdx >= 0 && safeArgs[targetIdx]) {
      out.push(...getSharedBufferAliasMutations(safeArgs[targetIdx], state));
    }
  }
  for (const bc of resolveAstBoundCalls(callNode.callee, state, 1)) {
    const combinedNodes = (Array.isArray(bc.argNodes) ? bc.argNodes : []).concat(safeArgs);
    const directIdx = getSharedBufferMetaTagTargetArg(bc.tag);
    if (directIdx >= 0 && combinedNodes[directIdx]) {
      out.push(...getSharedBufferAliasMutations(combinedNodes[directIdx], state));
    } else if (bc.tag === SPECIAL_TAG.META_CALL || bc.tag === SPECIAL_TAG.META_APPLY) {
      const innerTags = bc.thisNode ? resolveAstSpecialFnTags(bc.thisNode, state, 1) : [];
      const fwdNodes = bc.tag === SPECIAL_TAG.META_APPLY
        ? (combinedNodes[1] && combinedNodes[1].type === 'ArrayExpression' ? combinedNodes[1].elements || [] : null)
        : combinedNodes.slice(1);
      if (fwdNodes) {
        for (const t of innerTags) {
          const ti = getSharedBufferMetaTagTargetArg(t);
          if (ti >= 0 && fwdNodes[ti]) out.push(...getSharedBufferAliasMutations(fwdNodes[ti], state));
        }
      }
    }
  }
  for (const inv of collectMetaStaticCallInvocations(callNode, safeArgs, state)) {
    if (!inv.fwdArgs) continue;
    for (const t of inv.tags) {
      const ti = getSharedBufferMetaTagTargetArg(t);
      if (ti >= 0 && inv.fwdArgs[ti]) out.push(...getSharedBufferAliasMutations(inv.fwdArgs[ti], state));
    }
  }
  for (const callee of expandAstCandidates(callNode.callee, 0, state)) {
    if (!callee || callee.type !== 'MemberExpression') continue;
    const props = extractMemberPropertyCandidates(callee, state);
    if (props.includes('subarray')) {
      const baseObjRec = callee.object.type === 'Identifier' ? getBindingRec(state, callee.object.name) : null;
      if (callee.object.type !== 'Identifier' || (baseObjRec && baseObjRec.exportOriginPaths.size > 0)) {
        out.push(...getSharedBufferAliasMutations(callee.object, state));
      }
    }
    if (props.some((p) => TYPED_ARRAY_MUTATION_METHODS.has(p))) {
      const baseRec = extractAstRhsRec(callee.object, state, 1);
      if (baseRec && baseRec.flags.has(OBJ_FLAG.BYTE_ARRAY)) {
        out.push(...getSharedBufferAliasMutations(callee.object, state));
      }
    }
    if ((props.includes('call') || props.includes('apply')) && safeArgs[0]) {
      if (props.includes('apply') && collectObjectFlags(callee.object, state, 1).has(OBJ_FLAG.REFLECT) && safeArgs[1]) {
        if (isBufferGetterOrSubarrayNode(safeArgs[0], state)) {
          out.push(...getSharedBufferAliasMutations(safeArgs[1], state));
        }
        const innerTags = resolveAstSpecialFnTags(safeArgs[0], state, 1);
        const appliedNodes = safeArgs[2] && safeArgs[2].type === 'ArrayExpression' ? safeArgs[2].elements || [] : null;
        if (appliedNodes) {
          for (const t of innerTags) {
            const ti = getSharedBufferMetaTagTargetArg(t);
            if (ti >= 0 && appliedNodes[ti]) out.push(...getSharedBufferAliasMutations(appliedNodes[ti], state));
          }
        }
      } else if (isBufferGetterOrSubarrayNode(callee.object, state)) {
        out.push(...getSharedBufferAliasMutations(safeArgs[0], state));
      } else {
        const innerTags = resolveAstSpecialFnTags(callee.object, state, 1);
        const fwdNodes = props.includes('apply')
          ? (safeArgs[1] && safeArgs[1].type === 'ArrayExpression' ? safeArgs[1].elements || [] : null)
          : safeArgs.slice(1);
        if (fwdNodes) {
          for (const t of innerTags) {
            const ti = getSharedBufferMetaTagTargetArg(t);
            if (ti >= 0 && fwdNodes[ti]) out.push(...getSharedBufferAliasMutations(fwdNodes[ti], state));
          }
        }
      }
    }
  }
  const { fnNodes, boundFns, overflow } = resolveUserCallTargets(callNode.callee, state, 1);
  if (overflow || boundFns.length > 0 || fnNodes.length > 0) {
    for (let i = 0; i < safeArgs.length; i += 1) {
      const argRec = extractAstRhsRec(safeArgs[i], state, 1);
      if (argRec && recContainsByteArray(argRec)) {
        poisonNestedByteArraysInArg(safeArgs[i], state, out);
      }
    }
  }
  return out.length > 0 ? out : null;
}

function astSubtreeCallsOrUsesArguments(node, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 10) return true;
  if (node.type === 'CallExpression' || (node.type === 'Identifier' && node.name === 'arguments')) return true;
  if (node.type === 'ObjectPattern') return true;
  for (const key of Object.keys(node)) {
    if (NON_VALUE_SKIP_KEYS.has(key)) continue;
    const val = node[key];
    if (Array.isArray(val)) {
      if (val.some((it) => astSubtreeCallsOrUsesArguments(it, depth + 1))) return true;
    } else if (val && typeof val.type === 'string' && astSubtreeCallsOrUsesArguments(val, depth + 1)) {
      return true;
    }
  }
  return false;
}

function getInPlaceContainerMutations(callNode, state, { isRecursiveWalk = false, inLoop = false } = {}) {
  const out = [];
  const safeArgs = Array.isArray(callNode.arguments) ? callNode.arguments : [];
  const callOpts = { callNode, inLoop };
  const objMut = getInPlaceObjectAssignMutation(callNode, safeArgs, state);
  if (objMut) out.push(...objMut);
  const setProtoMut = getInPlaceSetPrototypeOfMutation(callNode, safeArgs, state);
  if (setProtoMut) out.push(...setProtoMut);
  const defPropMut = getInPlaceDefinePropertyMutation(callNode, safeArgs, state);
  if (defPropMut) out.push(...defPropMut);
  const reflectSetMut = getInPlaceReflectSetMutation(callNode, safeArgs, state);
  if (reflectSetMut) out.push(...reflectSetMut);
  const boundMut = getInPlaceBoundContainerMutation(callNode, safeArgs, state);
  if (boundMut) out.push(...boundMut);
  const sharedBufMut = getInPlaceSharedBufferCallMutation(callNode, safeArgs, state);
  if (sharedBufMut) out.push(...sharedBufMut);
  const helperParamMut = getHelperParamContainerMutations(callNode, safeArgs, state);
  if (helperParamMut.length > 0) out.push(...helperParamMut);
  for (const callee of expandAstCandidates(callNode.callee, 0, state)) {
    if (!callee || callee.type !== 'MemberExpression') continue;
    const props = extractMemberPropertyCandidates(callee, state);
    const legacyGetterMut = getInPlaceLegacyGetterMutation(callee, props, safeArgs, state);
    if (legacyGetterMut) out.push(legacyGetterMut);
    const protoMut = getProtoMetaContainerMutation(callee, props, safeArgs, state);
    if (protoMut) out.push(...protoMut);
    const clearDelMut = getInPlaceClearOrDeleteMutation(callee, props, safeArgs, state);
    if (clearDelMut) out.push(...clearDelMut);
    const mapMut = getInPlaceMapMutation(callee, props, safeArgs, state);
    if (mapMut) out.push(...mapMut);
    const setMut = getInPlaceSetMutation(callee, props, safeArgs, state, isRecursiveWalk, callOpts);
    if (setMut) out.push(...setMut);
    if (!mapMut && !setMut && !clearDelMut) {
      const arrMut = getInPlaceArrayMutation(callee, props, safeArgs, state, callOpts);
      if (arrMut) out.push(arrMut);
    }
  }
  return out;
}

function collectForOfCharRecs(strs) {
  const out = [];
  const seen = new Set();
  for (const s of strs) {
    for (const ch of s.slice(0, MAX_ARR_ITEMS)) {
      if (seen.has(ch)) continue;
      seen.add(ch);
      out.push(makeStringRec(ch));
      if (out.length >= MAX_ARR_ITEMS) return out;
    }
  }
  return out;
}

function extractForOfSourceRecs(rightNode, state) {
  const rootState = getRootEvalState(state);
  const prevOverflow = rootState ? rootState.foldOverflow : false;
  if (rootState) rootState.foldOverflow = false;
  const arrays = evalStaticArrayCandidates(rightNode, state);
  const rightArrOv = collectArrOverflowRec(rightNode, state, 1);
  const out = [];
  if (arrays.length > 0) {
    for (const arr of arrays) {
      out.push(...arr.slice(0, MAX_ARR_ITEMS - out.length));
      if (arr[BENIGN_ARR_OVERFLOW_SYM]) out.push(makeUnresolvedRec());
      if (out.length >= MAX_ARR_ITEMS) break;
    }
  } else {
    const strs = evalStaticStringCandidates(rightNode, state);
    if (strs.length > 0) out.push(...collectForOfCharRecs(strs));
  }
  if (rightArrOv && !isRecEmpty(rightArrOv)) {
    out.push(rightArrOv);
    if (rightArrOv.flags.has(OBJ_FLAG.FOLD_OVERFLOW)) markFoldOverflow(state);
  }
  const hitOverflow = Boolean(rootState && rootState.foldOverflow);
  if (rootState) rootState.foldOverflow = prevOverflow || hitOverflow;
  if (hitOverflow) out.push(makeOverflowRec());
  const isDomElList = collectObjectFlags(rightNode, state, 1).has(OBJ_FLAG.DOM_EL_LIST);
  if (isDomElList) {
    const domRec = createEmptyRec();
    domRec.flags.add(OBJ_FLAG.DOM_EL);
    out.push(domRec);
  }
  const rightRec = extractAstRhsRec(rightNode, state, 1);
  if (rightRec && rightRec.arrOverflow && !isRecEmpty(rightRec.arrOverflow)) {
    out.push(rightRec.arrOverflow);
  }
  const hasCustomIter = Boolean(
    rightRec &&
      (lookupMetaProp(rightRec, INTERNAL_SENTINEL_KEYS.SYMBOL_ITERATOR, state) ||
        lookupMetaProp(rightRec, INTERNAL_SENTINEL_KEYS.SYMBOL_ASYNC_ITERATOR, state) ||
        rightRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW) ||
        rightRec.flags.has(OBJ_FLAG.MAP_ORDER_MUTATED))
  );
  if (hasCustomIter) {
    markFoldOverflow(state);
    out.push(makeOverflowRec());
  } else if (!hitOverflow && out.length === 0) {
    const dynRec = createEmptyRec();
    dynRec.flags.add(OBJ_FLAG.DYNAMIC_STRING);
    dynRec.flags.add(OBJ_FLAG.HAS_UNRESOLVED_VALUE);
    out.push(dynRec);
  }
  return out;
}

function extractAstForIterSourceRecs(forNode, state) {
  if (!forNode || !forNode.right) return [];
  if (forNode.type === 'ForOfStatement') return extractForOfSourceRecs(forNode.right, state);
  if (forNode.type === 'ForInStatement') {
    const objMap = evalStaticObjPropMap(forNode.right, state);
    if (!objMap) return [makeOverflowRec()];
    return Array.from(objMap.keys()).filter((k) => typeof k === 'string').map(makeStringRec);
  }
  return [];
}

function getAstForIterTargetPattern(forNode) {
  if (!forNode || !forNode.left) return null;
  if (forNode.left.type === 'VariableDeclaration') {
    const first = Array.isArray(forNode.left.declarations) ? forNode.left.declarations[0] : null;
    return first ? first.id : null;
  }
  return forNode.left;
}

function createScopeFrame(kind = SCOPE_KIND.FUNCTION) {
  return { kind, locals: new Set(), saved: new Map() };
}

function snapshotNameInFrame(frame, name, state) {
  if (!frame || typeof name !== 'string' || !name || frame.saved.has(name)) return;
  frame.saved.set(
    name,
    state.bindings.has(name) ? { had: true, rec: state.bindings.get(name) } : { had: false, rec: null }
  );
}

function declareLocalInFrame(frame, name, state, { clearNow = false } = {}) {
  if (!frame || typeof name !== 'string' || !name) return;
  snapshotNameInFrame(frame, name, state);
  frame.locals.add(name);
  if (clearNow && state.bindings.has(name)) {
    recordBranchUndo(state, name);
    state.bindings.delete(name);
    bumpEvalMemoEpoch(state);
  }
}

function restoreScopeFrame(frame, state) {
  if (!frame) return;
  let mutated = false;
  for (const [name, snap] of frame.saved.entries()) {
    if (snap.had) {
      if (state.bindings.get(name) !== snap.rec) {
        recordBranchUndo(state, name);
        state.bindings.set(name, snap.rec);
        mutated = true;
      }
    } else if (state.bindings.has(name)) {
      recordBranchUndo(state, name);
      state.bindings.delete(name);
      mutated = true;
    }
  }
  if (mutated) bumpEvalMemoEpoch(state);
}

function isVarBoundaryKind(kind) {
  return kind === SCOPE_KIND.FUNCTION || kind === SCOPE_KIND.STATIC_BLOCK || kind === SCOPE_KIND.PROGRAM;
}

function findNearestVarFrame(scopeStack) {
  for (let i = scopeStack.length - 1; i >= 0; i -= 1) {
    if (isVarBoundaryKind(scopeStack[i].kind)) return scopeStack[i];
  }
  return null;
}

function resolveDeclTargetFrame(scopeStack, declKind) {
  if (!scopeStack || scopeStack.length === 0) return null;
  return declKind === 'var' ? findNearestVarFrame(scopeStack) : scopeStack[scopeStack.length - 1];
}

function shouldPreserveInScopeStack(scopeStack, name, isBranch, isLocalDecl) {
  if (isBranch) return true;
  if (isLocalDecl) return false;
  let fnIdx = -1;
  for (let i = scopeStack.length - 1; i >= 0; i -= 1) {
    if (scopeStack[i].kind === SCOPE_KIND.FUNCTION || scopeStack[i].kind === SCOPE_KIND.DEFERRED) {
      fnIdx = i;
      break;
    }
  }
  if (fnIdx === -1) return false;
  for (let i = scopeStack.length - 1; i >= fnIdx; i -= 1) {
    if (scopeStack[i].locals.has(name)) return false;
  }
  return true;
}

const REFERENCED_IDENT_CACHE = new WeakMap();

function getReferencedIdentifierNames(rootNode) {
  if (!rootNode || typeof rootNode !== 'object') return null;
  if (REFERENCED_IDENT_CACHE.has(rootNode)) return REFERENCED_IDENT_CACHE.get(rootNode);
  const names = new Set();
  const walk = (node, parent, parentKey) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i += 1) walk(node[i], parent, parentKey);
      return;
    }
    if (node.type === 'Identifier') {
      if (
        (parent && parent.type === 'MemberExpression' && parentKey === 'property' && !parent.computed) ||
        (parent && parent.type === 'Property' && parentKey === 'key' && !parent.computed) ||
        (parent && (parent.type === 'MethodDefinition' || parent.type === 'PropertyDefinition') && parentKey === 'key' && !parent.computed)
      ) {
        return;
      }
      names.add(node.name);
      return;
    }
    for (const key of Object.keys(node)) {
      if (NON_VALUE_SKIP_KEYS.has(key)) continue;
      walk(node[key], node, key);
    }
  };
  walk(rootNode, null, null);
  REFERENCED_IDENT_CACHE.set(rootNode, names);
  return names;
}

function injectOuterLexicalBindings(fnFrame, curScopeInfo, state) {
  if (!fnFrame || !curScopeInfo || !curScopeInfo.parent) return;
  const refNames = curScopeInfo.node ? getReferencedIdentifierNames(curScopeInfo.node) : null;
  if (!refNames || refNames.size === 0) return;
  for (const name of refNames) {
    if (curScopeInfo.declared && curScopeInfo.declared.has(name)) continue;
    let ancestor = curScopeInfo.parent;
    while (ancestor) {
      const hasB = ancestor.bindings && ancestor.bindings.has(name);
      const hasP = ancestor.paramArgs && ancestor.paramArgs.has(name);
      if (hasB || hasP) {
        const rec = hasB ? ancestor.bindings.get(name) : null;
        if (rec && !isRecSubset(rec, state.bindings.get(name), 0)) {
          snapshotNameInFrame(fnFrame, name, state);
          applyBindingRec(name, rec, state, true);
        }
        const pRec = hasP ? ancestor.paramArgs.get(name) : null;
        if (pRec && !isRecSubset(pRec, state.bindings.get(name), 0)) {
          snapshotNameInFrame(fnFrame, name, state);
          applyBindingRec(name, pRec, state, true);
        }
        break;
      }
      if (ancestor.declared && ancestor.declared.has(name)) break;
      ancestor = ancestor.parent;
    }
  }
}

// ============================================================================
// 5. Sink Checkers
// ============================================================================

function checkIndirectTargetName(target, violations, labelPrefix = 'indirect') {
  if (!target) return;
  if (FORBIDDEN_CALL_NAMES.has(target) || FORBIDDEN_WORKER_NAMES.has(target)) {
    violations.push(`Forbidden ${labelPrefix} dynamic code sink: ${target}`);
  }
  if (FORBIDDEN_DOC_METHODS.has(target)) {
    violations.push(`Forbidden ${labelPrefix} document.${target} sink`);
  }
}

function checkAstTimerArgRecs(methodName, argRecs, rawFirstArg, violations, state = null) {
  if (!TIMER_CALL_NAMES.has(methodName)) return;
  const firstRec = argRecs && argRecs[0] ? argRecs[0] : null;
  const hasStaticStr = Boolean(firstRec && recToCoercibleStrings(firstRec).length > 0);
  const hasDynamicStr = Boolean(
    (firstRec && firstRec.flags.has(OBJ_FLAG.DYNAMIC_STRING)) || isStringProducingExpr(rawFirstArg, state, 0)
  );
  const hasOverflow = Boolean(firstRec && firstRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW));
  if (hasStaticStr || hasDynamicStr || hasOverflow) {
    violations.push(`Forbidden string timer sink: ${methodName}`);
  }
}

function isSafePlainObjWithoutCoercionHooks(rec) {
  if (!rec || rec.objProps.size === 0) return false;
  if (
    rec.objOverflow ||
    rec.protoRefs.size > 0 ||
    rec.fnNodes.length > 0 ||
    rec.boundFnNodes.length > 0 ||
    rec.classNodes.length > 0 ||
    rec.regexVals.length > 0 ||
    rec.specialTags.size > 0 ||
    rec.boundCalls.length > 0 ||
    rec.flags.has(OBJ_FLAG.FOLD_OVERFLOW) ||
    rec.flags.has(OBJ_FLAG.CALLABLE_OVERFLOW) ||
    rec.objProps.has('toString') ||
    rec.objProps.has('valueOf') ||
    hasMetaProp(rec, INTERNAL_SENTINEL_KEYS.TO_PRIMITIVE) ||
    hasMetaProp(rec, `${INTERNAL_SENTINEL_KEYS.GETTER_PREFIX}toString`) ||
    hasMetaProp(rec, `${INTERNAL_SENTINEL_KEYS.GETTER_PREFIX}valueOf`)
  ) {
    return false;
  }
  for (let i = 0; i < NON_PRIMITIVE_INSTANCE_FLAGS.length; i += 1) {
    const flag = NON_PRIMITIVE_INSTANCE_FLAGS[i];
    if (flag === OBJ_FLAG.PLAIN_OBJECT) continue;
    if (rec.flags.has(flag)) return false;
  }
  return true;
}

function recHasSinkCoercionRisk(rec, state = null, { allowSafePlainObject = false } = {}) {
  if (!rec) return false;
  if (allowSafePlainObject && isSafePlainObjWithoutCoercionHooks(rec)) return false;
  if (recHasCoercibleNonPrimitiveRisk(rec)) {
    markFoldOverflow(state);
    return true;
  }
  return false;
}

function checkCreateTagArgs(methodName, tagRec, violations, state = null) {
  if (!tagRec) return;
  if (tagRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW) || recHasSinkCoercionRisk(tagRec, state)) {
    violations.push(`Forbidden truncated DOM element creation sink: ${methodName}`);
    return;
  }
  const tags = recToCoercibleStrings(tagRec, null, state);
  if (tags.length === 0 || tagRec.flags.has(OBJ_FLAG.NON_EXACT_STRING)) {
    violations.push(`Forbidden dynamic DOM element creation sink: ${methodName}`);
    return;
  }
  for (const v of tags) {
    const norm = v.trim().toLowerCase();
    if (FORBIDDEN_CREATE_TAGS.has(norm)) violations.push(`Forbidden DOM element creation sink: ${methodName}(${norm})`);
  }
}

function checkUrlAttrValue(methodName, lower, valRec, violations, state = null) {
  if (valRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW) || recHasSinkCoercionRisk(valRec, state)) {
    violations.push(`Forbidden truncated dangerous URI attribute sink: ${methodName}(${lower})`);
  }
  if (valRec.flags.has(OBJ_FLAG.DANGEROUS_BLOB_URL)) {
    violations.push(`Forbidden dangerous Blob URL attribute sink: ${methodName}(${lower})`);
  }
  if (valRec.flags.has(OBJ_FLAG.NON_EXACT_STRING)) {
    violations.push(`Forbidden dynamic dangerous URI attribute sink: ${methodName}(${lower})`);
  }
  const allowBareProtocol = lower === 'protocol';
  for (const attrVal of recToUriStrings(valRec, state)) {
    if (isDangerousUriString(attrVal, { allowBareProtocol })) {
      violations.push(`Forbidden dangerous URI attribute sink: ${methodName}(${lower})`);
    }
  }
}

function checkSetAttrArgs(methodName, attrRec, valRec, violations, state = null) {
  if (!attrRec) return;
  if (attrRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW) || recHasSinkCoercionRisk(attrRec, state)) {
    violations.push(`Forbidden truncated attribute sink: ${methodName}`);
    return;
  }
  const attrNames = recToCoercibleStrings(attrRec, null, state);
  if (attrNames.length === 0 || attrRec.flags.has(OBJ_FLAG.NON_EXACT_STRING)) {
    violations.push(`Forbidden dynamic attribute sink: ${methodName}`);
    return;
  }
  for (const v of attrNames) {
    const lower = v.trim().toLowerCase();
    if (lower.startsWith('on') || lower === 'srcdoc') {
      violations.push(`Forbidden attribute sink: ${methodName}(${lower})`);
    } else if (valRec && URL_ATTR_NAMES.has(lower)) {
      checkUrlAttrValue(methodName, lower, valRec, violations, state);
    }
  }
}

function checkExecCommandArgs(argRecs, violations, state = null) {
  const cmdRec = argRecs[0];
  if (
    !cmdRec ||
    cmdRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW) ||
    cmdRec.flags.has(OBJ_FLAG.DYNAMIC_STRING) ||
    recHasSinkCoercionRisk(cmdRec, state)
  ) {
    violations.push('Forbidden dynamic document.execCommand sink');
    return;
  }
  const cmds = recToCoercibleStrings(cmdRec, null, state);
  if (cmds.length === 0) {
    violations.push('Forbidden dynamic document.execCommand sink');
    return;
  }
  for (const cmd of cmds) {
    if (cmd.trim().toLowerCase() === 'inserthtml') violations.push('Forbidden HTML injection sink: execCommand(insertHTML)');
  }
}

const CREATE_OR_ATTR_HANDLERS = freezeNullProto({
  createElement: (argRecs, v, s) => checkCreateTagArgs('createElement', argRecs[0], v, s),
  createElementNS: (argRecs, v, s) => checkCreateTagArgs('createElementNS', argRecs[1], v, s),
  setAttribute: (argRecs, v, s) => checkSetAttrArgs('setAttribute', argRecs[0], argRecs[1], v, s),
  setAttributeNS: (argRecs, v, s) => checkSetAttrArgs('setAttributeNS', argRecs[1], argRecs[2], v, s),
  createAttribute: (argRecs, v, s) => checkSetAttrArgs('createAttribute', argRecs[0], null, v, s),
  createAttributeNS: (argRecs, v, s) => checkSetAttrArgs('createAttributeNS', argRecs[1], null, v, s),
  setAttributeNode: (_argRecs, v) => v.push('Forbidden attribute node sink: setAttributeNode'),
  setAttributeNodeNS: (_argRecs, v) => v.push('Forbidden attribute node sink: setAttributeNodeNS'),
  execCommand: checkExecCommandArgs
});

function checkCreateOrAttrArgs(methodName, argRecs, violations, state = null) {
  const handler = Object.hasOwn(CREATE_OR_ATTR_HANDLERS, methodName) ? CREATE_OR_ATTR_HANDLERS[methodName] : null;
  if (!handler) return false;
  handler(argRecs, violations, state);
  return true;
}

function isPlainSafeObjectExpr(cand, state) {
  if (!cand || cand.type !== 'ObjectExpression' || !Array.isArray(cand.properties)) return false;
  for (const p of cand.properties) {
    if (!p || p.type !== 'Property') return false;
    const keys = extractPatternPropKeys(p, state);
    if (keys.length === 0 || keys.some(isDangerousDescriptorProp)) return false;
  }
  return true;
}

function checkGetOwnPropertyDescriptorsArg(argRec, rawArg, violations, state) {
  const rawCands = rawArg ? expandAstCandidates(rawArg, 0, state) : [];
  const isPlainSafe =
    rawCands.length > 0 &&
    rawCands.every((cand) => isPlainSafeObjectExpr(cand, state)) &&
    (!argRec || Array.from(argRec.objProps.keys()).every((k) => !isDangerousDescriptorProp(k)));
  if (!isPlainSafe) violations.push('Forbidden descriptor sink: getOwnPropertyDescriptors');
}

function checkDangerousUriPropValue(sinkLabel, propName, valRec, violations, state = null) {
  if (!valRec || typeof propName !== 'string') return;
  const lower = propName.trim().toLowerCase();
  if (URL_ATTR_NAMES.has(lower) || URL_PROP_NAMES.has(lower)) {
    checkUrlAttrValue(sinkLabel, lower, valRec, violations, state);
  }
}

function checkDescriptorUriValue(sinkLabel, propName, descRec, violations, state) {
  if (!descRec || !descRec.objProps) return;
  const valProp = lookupDirectObjProp(descRec, 'value', state);
  if (valProp) checkDangerousUriPropValue(sinkLabel, propName, valProp, violations, state);
  const getProp = lookupDirectObjProp(descRec, 'get', state);
  if (!getProp) return;
  if (
    getProp.flags.has(OBJ_FLAG.FOLD_OVERFLOW) ||
    getProp.flags.has(OBJ_FLAG.NON_EXACT_STRING) ||
    getProp.flags.has(OBJ_FLAG.HAS_UNRESOLVED_VALUE)
  ) {
    checkDangerousUriPropValue(sinkLabel, propName, getProp, violations, state);
  }
  for (const fnNode of getProp.fnNodes) {
    checkDangerousUriPropValue(sinkLabel, propName, evalUserFnCallReturnRec(fnNode, [], state, 1), violations, state);
  }
  for (const bf of getProp.boundFnNodes) {
    checkDangerousUriPropValue(
      sinkLabel,
      propName,
      evalUserFnCallReturnRec(bf.fnNode, bf.args, state, 1, null, bf.boundThisRec || null),
      violations,
      state
    );
  }
  for (const bc of getProp.boundCalls) {
    const resStrs = evalTaggedStringCall(bc.tag, bc.args, bc.thisArg, 0, state);
    if (resStrs.length === 0) continue;
    const bcRec = createEmptyRec();
    for (const s of resStrs) bcRec.constVals.add(s);
    checkDangerousUriPropValue(sinkLabel, propName, bcRec, violations);
  }
}

function resolveSetterTargetObjRec(argRec, rawTarget, state) {
  if (rawTarget && rawTarget.type === 'Identifier' && state) {
    const bound = resolveDeferredRec(getBindingRec(state, rawTarget.name), state);
    if (bound) return bound;
  }
  if (argRec && (argRec.objProps.size > 0 || (argRec.metaProps && argRec.metaProps.size > 0) || argRec.protoRefs.size > 0)) return argRec;
  return rawTarget && state ? extractAstRhsRec(rawTarget, state, 1) : null;
}

function walkSetterPatternTargets(lhsNode, rhsRec, state, onMember, depth = 0) {
  if (!lhsNode || depth > 12) return;
  if (lhsNode.type === 'MemberExpression') {
    const objRec = resolveSetterTargetObjRec(null, lhsNode.object, state);
    if (!objRec) return;
    const props = extractMemberPropertyCandidates(lhsNode, state);
    onMember(objRec, props, rhsRec || createEmptyRec(), lhsNode);
    return;
  }
  if (lhsNode.type === 'AssignmentPattern') {
    walkSetterPatternTargets(lhsNode.left, rhsRec, state, onMember, depth + 1);
    if (lhsNode.right) {
      walkSetterPatternTargets(lhsNode.left, extractAstRhsRec(lhsNode.right, state, 1), state, onMember, depth + 1);
    }
    return;
  }
  if (lhsNode.type === 'ObjectPattern' && Array.isArray(lhsNode.properties)) {
    for (const prop of lhsNode.properties) {
      if (!prop) continue;
      if (prop.type === 'RestElement') {
        walkSetterPatternTargets(prop.argument, rhsRec, state, onMember, depth + 1);
      } else if (prop.type === 'Property') {
        const keys = extractPatternPropKeys(prop, state);
        const valRec = keys.length > 0 ? buildSpecialDestructRec(keys, rhsRec, state) : rhsRec;
        walkSetterPatternTargets(prop.value, valRec, state, onMember, depth + 1);
      }
    }
    return;
  }
  if (lhsNode.type === 'ArrayPattern' && Array.isArray(lhsNode.elements)) {
    for (let i = 0; i < lhsNode.elements.length; i += 1) {
      const el = lhsNode.elements[i];
      if (!el) continue;
      if (el.type === 'RestElement') {
        const restRec = createEmptyRec();
        const srcItems = rhsRec && Array.isArray(rhsRec.arrItems) ? rhsRec.arrItems : [];
        restRec.arrItems = srcItems.slice(i, i + MAX_ARR_ITEMS);
        if (srcItems.length > i + MAX_ARR_ITEMS) {
          for (let j = i + MAX_ARR_ITEMS; j < srcItems.length; j += 1) {
            mergeIntoOverflowSlot(restRec, OVERFLOW_SLOT.ARR, srcItems[j], 0);
          }
          restRec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
        }
        if (rhsRec && rhsRec.arrOverflow) {
          mergeIntoOverflowSlot(restRec, OVERFLOW_SLOT.ARR, rhsRec.arrOverflow, 0);
          restRec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
        }
        if (rhsRec && rhsRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW)) restRec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
        if (rhsRec && rhsRec.flags.has(OBJ_FLAG.CALLABLE_OVERFLOW)) restRec.flags.add(OBJ_FLAG.CALLABLE_OVERFLOW);
        walkSetterPatternTargets(el.argument, restRec, state, onMember, depth + 1);
      } else {
        const itemRec =
          rhsRec && rhsRec.arrItems && i < rhsRec.arrItems.length
            ? rhsRec.arrItems[i]
            : rhsRec && rhsRec.arrOverflow
              ? rhsRec.arrOverflow
              : createEmptyRec();
        walkSetterPatternTargets(el, itemRec, state, onMember, depth + 1);
      }
    }
  }
}

function collectAllSetterKeys(objRec, state, depth = 0, seen = null) {
  const keys = new Set();
  if (!objRec || depth > 8) return [];
  const visited = seen || new Set();
  if (visited.has(objRec)) return [];
  visited.add(objRec);
  if (objRec.metaProps) {
    for (const k of objRec.metaProps.keys()) {
      if (k.startsWith(INTERNAL_SENTINEL_KEYS.SETTER_PREFIX)) {
        keys.add(k.slice(INTERNAL_SENTINEL_KEYS.SETTER_PREFIX.length));
      }
    }
  }
  if (state && objRec.protoRefs && objRec.protoRefs.size > 0) {
    for (const protoName of objRec.protoRefs) {
      const protoRec = getBindingRec(state, protoName);
      if (protoRec) {
        for (const pk of collectAllSetterKeys(protoRec, state, depth + 1, visited)) keys.add(pk);
      }
    }
  }
  return Array.from(keys);
}

function checkDefinePropProxyTrapSink(targetObjRec, keyRec, descRec, violations, state) {
  if (!targetObjRec) return;
  const dpTrap = lookupMetaProp(targetObjRec, INTERNAL_SENTINEL_KEYS.PROXY_DEFINE_PROP_TRAP, state);
  if (!dpTrap) return;
  if (dpTrap.flags.has(OBJ_FLAG.CALLABLE_OVERFLOW)) {
    violations.push('Forbidden truncated callable target sink');
  }
  const trapArgs = [targetObjRec, keyRec || makeOverflowRec(), descRec || createEmptyRec()];
  for (const tag of dpTrap.specialTags) {
    checkSpecialTagCall(tag, trapArgs, null, violations, 'proxy defineProperty trap', state);
  }
  for (const bc of dpTrap.boundCalls) {
    invokeBoundCallSink(bc, trapArgs, violations, 'proxy defineProperty trap bound', state);
  }
}

function checkSetterPropsSink(objRec, propValRawList, violations, state) {
  const globalProtoStore = getGlobalProtoSetters(state);
  const hasGlobalProto = Boolean(globalProtoStore && globalProtoStore.metaProps && globalProtoStore.metaProps.size > 0);
  if (!objRec && !hasGlobalProto) return;
  if (
    objRec &&
    (!objRec.metaProps || objRec.metaProps.size === 0) &&
    objRec.objProps.size === 0 &&
    objRec.protoRefs.size === 0 &&
    !objRec.objOverflow &&
    !hasGlobalProto
  ) return;
  const proxySetTrap = objRec ? lookupMetaProp(objRec, INTERNAL_SENTINEL_KEYS.PROXY_SET_TRAP, state) : null;
  if (proxySetTrap && propValRawList.length > 0) {
    if (proxySetTrap.flags.has(OBJ_FLAG.CALLABLE_OVERFLOW)) {
      violations.push('Forbidden truncated callable target sink');
    }
    for (const { prop, valRec, rawValNode } of propValRawList) {
      const effectiveVal = valRec || (rawValNode ? extractAstRhsRec(rawValNode, state, 1) : createEmptyRec());
      const propRec = prop === null ? makeOverflowRec() : makeStringRec(prop);
      const trapArgs = [objRec, propRec, effectiveVal, objRec];
      for (const tag of proxySetTrap.specialTags) {
        checkSpecialTagCall(tag, trapArgs, null, violations, 'proxy set trap', state);
      }
      for (const bc of proxySetTrap.boundCalls) {
        invokeBoundCallSink(bc, trapArgs, violations, 'proxy set trap bound', state);
      }
    }
  }
  for (const { prop, valRec, rawValNode } of propValRawList) {
    const targetKeys = prop === null ? collectAllSetterKeys(objRec, state) : [prop];
    if (prop === null && hasGlobalProto) {
      for (const gk of collectAllSetterKeys(globalProtoStore, state)) {
        if (!targetKeys.includes(gk)) targetKeys.push(gk);
      }
    }
    for (const k of targetKeys) {
      const setterRecs = [];
      for (const lookupKey of [k, '*']) {
        const direct = objRec && lookupMetaProp(objRec, `${INTERNAL_SENTINEL_KEYS.SETTER_PREFIX}${lookupKey}`, state);
        if (direct && !setterRecs.includes(direct)) setterRecs.push(direct);
        const globalS = globalProtoStore && lookupMetaProp(globalProtoStore, `${INTERNAL_SENTINEL_KEYS.SETTER_PREFIX}${lookupKey}`, state);
        if (globalS && !setterRecs.includes(globalS)) setterRecs.push(globalS);
      }
      for (const setterRec of setterRecs) {
        if (setterRec.flags.has(OBJ_FLAG.CALLABLE_OVERFLOW)) {
          violations.push('Forbidden truncated callable target sink');
        }
        if (setterRec.specialTags.size === 0 && setterRec.boundCalls.length === 0) continue;
        const effectiveVal = valRec || (rawValNode ? extractAstRhsRec(rawValNode, state, 1) : createEmptyRec());
        for (const tag of setterRec.specialTags) {
          checkSpecialTagCall(tag, [effectiveVal], rawValNode ? [rawValNode] : null, violations, 'setter', state);
        }
        for (const bc of setterRec.boundCalls) {
          invokeBoundCallSink(bc, [effectiveVal], violations, 'setter bound', state);
        }
      }
    }
  }
}

function isProvenSafeEmptyAssignSource(rawArg, srcRec) {
  if (!rawArg) return false;
  if (rawArg.type === 'Literal') {
    return rawArg.value === null || typeof rawArg.value !== 'object';
  }
  if (rawArg.type === 'Identifier' && rawArg.name === 'undefined') return true;
  if (rawArg.type === 'ObjectExpression' && Array.isArray(rawArg.properties) && rawArg.properties.length === 0) {
    return true;
  }
  if (rawArg.type === 'ArrayExpression' && Array.isArray(rawArg.elements) && rawArg.elements.length === 0) {
    return true;
  }
  return Boolean(srcRec && srcRec.constVals.size > 0 && srcRec.objProps.size === 0 && !srcRec.objOverflow);
}

function checkObjectAssignSources(argRecs, rawArgs, violations, state) {
  const targetFlags = collectDescriptorTargetFlags(argRecs[0], rawArgs && rawArgs[0], state);
  const isPrivilegedTarget = isPrivilegedComputedReceiverFlags(targetFlags);
  const targetObjRec = resolveSetterTargetObjRec(argRecs[0], rawArgs && rawArgs[0], state);
  for (let i = 1; i < argRecs.length; i += 1) {
    const src = argRecs[i];
    if (!src) continue;
    if (src.flags.has(OBJ_FLAG.FOLD_OVERFLOW) || src.objOverflow) {
      violations.push('Forbidden truncated Object.assign sink');
    }
    const rawArg = rawArgs ? rawArgs[i] : null;
    const isUnresolvedExternalSrc =
      isPrivilegedTarget &&
      src.objProps.size === 0 &&
      src.arrItems.length === 0 &&
      !isProvenSafeEmptyAssignSource(rawArg, src);
    if (
      isPrivilegedTarget &&
      (src.flags.has(OBJ_FLAG.HAS_DYNAMIC_KEY) ||
        src.flags.has(OBJ_FLAG.NON_EXACT_STRING) ||
        src.flags.has(OBJ_FLAG.HAS_UNRESOLVED_VALUE) ||
        isUnresolvedExternalSrc)
    ) {
      violations.push('Forbidden unresolved dynamic Object.assign sink');
    }
    const setterChecks = [];
    for (const [k, valRec] of src.objProps.entries()) {
      if (k.startsWith(INTERNAL_SENTINEL_KEYS.SETTER_PREFIX)) continue;
      if (isDangerousDescriptorProp(k)) violations.push(`Forbidden Object.assign sink: ${k}`);
      checkDangerousUriPropValue('Object.assign', k, valRec, violations, state);
      setterChecks.push({ prop: k, valRec, rawValNode: null });
    }
    if (targetObjRec && setterChecks.length > 0) {
      checkSetterPropsSink(targetObjRec, setterChecks, violations, state);
    }
  }
}

function checkSinglePropDescriptorSink(methodName, keyIterable, violations) {
  for (const k of keyIterable) {
    if (isDangerousDescriptorProp(k)) violations.push(`Forbidden descriptor sink: ${methodName}(${k})`);
  }
}

function checkMultiPropDescriptorArg(methodName, argRecs, rawArgs, violations, state) {
  const descRec = argRecs[1];
  const targetFlags = collectDescriptorTargetFlags(argRecs[0], rawArgs && rawArgs[0], state);
  const isPrivTarget = isPrivilegedComputedReceiverFlags(targetFlags);
  if (descRec && (descRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW) || descRec.objOverflow)) {
    violations.push(`Forbidden truncated descriptor sink: ${methodName}`);
  }
  if (isPrivTarget && (!descRec || descRec.flags.has(OBJ_FLAG.HAS_DYNAMIC_KEY) || descRec.objProps.size === 0)) {
    violations.push(`Forbidden unresolved dynamic descriptor sink: ${methodName}`);
  }
  if (!descRec) return;
  checkSinglePropDescriptorSink(methodName, descRec.objProps.keys(), violations);
  const targetObjRec = resolveSetterTargetObjRec(argRecs[0], rawArgs && rawArgs[0], state);
  for (const [k, propDesc] of descRec.objProps.entries()) {
    checkDescriptorUriValue(methodName, k, propDesc, violations, state);
    if (methodName === 'defineProperties' && targetObjRec) {
      checkDefinePropProxyTrapSink(targetObjRec, makeStringRec(k), propDesc, violations, state);
    }
  }
}

function collectDescriptorTargetFlags(argRec, rawTarget, state) {
  const out = new Set();
  if (argRec && argRec.flags) {
    for (const f of argRec.flags) out.add(f);
  }
  if (rawTarget && state) {
    for (const f of collectObjectFlags(rawTarget, state)) out.add(f);
  }
  return out;
}

function isDangerousAccessorProp(name) {
  if (isDangerousDescriptorProp(name)) return true;
  if (typeof name !== 'string') return false;
  const lower = name.trim().toLowerCase();
  return URL_ATTR_NAMES.has(lower) || URL_PROP_NAMES.has(lower);
}

function checkSingleDescriptorCallArgs(methodName, argRecs, rawArgs, violations, state) {
  const keyRec = argRecs[1];
  if (keyRec && (keyRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW) || recHasSinkCoercionRisk(keyRec, state))) {
    violations.push(`Forbidden truncated descriptor sink: ${methodName}`);
  }
  const propNames = recToCoercibleStrings(keyRec, null, state);
  const isUnresolved = propNames.length === 0 || Boolean(keyRec && keyRec.flags.has(OBJ_FLAG.NON_EXACT_STRING));
  const targetFlags = collectDescriptorTargetFlags(argRecs[0], rawArgs && rawArgs[0], state);
  const isPrivTarget = isPrivilegedComputedReceiverFlags(targetFlags);
  if (isUnresolved && isPrivTarget) {
    violations.push(`Forbidden unresolved dynamic descriptor sink: ${methodName}`);
  }
  checkSinglePropDescriptorSink(methodName, propNames, violations);
  if (methodName === 'getOwnPropertyDescriptor' && isPrivTarget) {
    for (const k of propNames) {
      if (isDangerousAccessorProp(k)) violations.push(`Forbidden descriptor sink: ${methodName}(${k})`);
    }
  }
  if (methodName === 'defineProperty' && argRecs[2]) {
    for (const k of propNames) checkDescriptorUriValue(methodName, k, argRecs[2], violations, state);
    const targetObjRec = resolveSetterTargetObjRec(argRecs[0], rawArgs && rawArgs[0], state);
    if (targetObjRec) checkDefinePropProxyTrapSink(targetObjRec, keyRec, argRecs[2], violations, state);
  }
}

function checkLegacyAccessorArgs(methodName, argRecs, rawCallee, violations, state) {
  const keyRec = argRecs[0];
  if (!keyRec) return;
  if (keyRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW) || recHasSinkCoercionRisk(keyRec, state)) {
    violations.push(`Forbidden truncated descriptor sink: ${methodName}`);
    return;
  }
  const propNames = recToCoercibleStrings(keyRec, null, state);
  const isUnresolved = propNames.length === 0 || keyRec.flags.has(OBJ_FLAG.NON_EXACT_STRING);
  if (isUnresolved) {
    const recvFlags =
      rawCallee && rawCallee.type === 'MemberExpression' ? collectObjectFlags(rawCallee.object, state) : null;
    if (!recvFlags || recvFlags.size === 0 || isPrivilegedComputedReceiverFlags(recvFlags)) {
      violations.push(`Forbidden unresolved dynamic descriptor sink: ${methodName}`);
    }
  }
  checkSinglePropDescriptorSink(methodName, propNames, violations);
  if (methodName === '__lookupSetter__' || methodName === '__lookupGetter__') {
    for (const k of propNames) {
      if (isDangerousAccessorProp(k)) violations.push(`Forbidden descriptor sink: ${methodName}(${k})`);
    }
  }
  if (methodName === '__defineGetter__' && argRecs[1]) {
    const synthDesc = createEmptyRec();
    setPropOnTargetRec(synthDesc, 'get', argRecs[1]);
    for (const k of propNames) checkDescriptorUriValue(methodName, k, synthDesc, violations, state);
  }
}

function checkObjectDescriptorOrAssignArgs(methodName, argRecs, rawArgs, violations, state, rawCallee = null) {
  if (DESCRIPTOR_CALL_NAMES.has(methodName) && argRecs.length >= 2) {
    checkSingleDescriptorCallArgs(methodName, argRecs, rawArgs, violations, state);
  } else if ((methodName === 'defineProperties' || methodName === 'create') && argRecs.length >= 2) {
    checkMultiPropDescriptorArg(methodName, argRecs, rawArgs, violations, state);
  } else if (methodName === 'setPrototypeOf' && argRecs.length >= 1) {
    const targetFlags = collectDescriptorTargetFlags(argRecs[0], rawArgs && rawArgs[0], state);
    if (isPrivilegedComputedReceiverFlags(targetFlags)) {
      violations.push('Forbidden setPrototypeOf sink on privileged object');
    }
    const targetObjRec = rawArgs && rawArgs[0] ? extractAstRhsRec(rawArgs[0], state, 1) : argRecs[0];
    const spTrap = targetObjRec ? lookupMetaProp(targetObjRec, INTERNAL_SENTINEL_KEYS.PROXY_SET_PROTO_TRAP, state) : null;
    if (spTrap && spTrap.flags.has(OBJ_FLAG.CALLABLE_OVERFLOW)) {
      violations.push('Forbidden setPrototypeOf sink on proxy trap');
    }
  } else if (methodName === 'getOwnPropertyDescriptors') {
    checkGetOwnPropertyDescriptorsArg(argRecs[0], rawArgs && rawArgs[0], violations, state);
  } else if (methodName === 'assign' && argRecs.length >= 2) {
    checkObjectAssignSources(argRecs, rawArgs, violations, state);
  } else if (
    ((methodName === '__defineGetter__' || methodName === '__defineSetter__') && argRecs.length >= 2) ||
    ((methodName === '__lookupGetter__' || methodName === '__lookupSetter__') && argRecs.length >= 1)
  ) {
    checkLegacyAccessorArgs(methodName, argRecs, rawCallee, violations, state);
  }
}

function checkAstDomOrObjArgRecs(methodName, argRecs, rawArgs, violations, state, rawCallee = null) {
  if (!methodName || !Array.isArray(argRecs) || argRecs.length === 0) return;
  if (!checkCreateOrAttrArgs(methodName, argRecs, violations, state)) {
    checkObjectDescriptorOrAssignArgs(methodName, argRecs, rawArgs, violations, state, rawCallee);
  }
}

function getCalleeMethodCandidates(callee, state) {
  const out = [];
  for (const c of expandAstCandidates(callee, 0, state)) {
    if (c.type === 'Identifier') out.push(c.name);
    else if (c.type === 'MemberExpression') out.push(...extractMemberPropertyCandidates(c, state));
  }
  return dedupeStrings(out);
}

function resolveApplyArgRecs(arrNode, arrRec, state) {
  if (!arrNode && !arrRec) return [];
  if (arrNode && arrNode.type === 'Literal' && arrNode.value === null) return [];
  if (
    arrNode &&
    arrNode.type === 'Identifier' &&
    arrNode.name === 'undefined' &&
    !isDeclaredInLexicalChain(state && state.evalScopeInfo, 'undefined')
  ) {
    return [];
  }
  const arrUntrusted = Boolean(
    arrRec && (arrRec.arrOverflow || hasRecOverflowOrUnresolved(arrRec))
  );
  if (arrNode && !arrUntrusted) {
    const staticItems = evalStaticArrayItemRecs(arrNode, state);
    if (staticItems) return staticItems;
  }
  if (!arrNode && arrRec && !arrUntrusted && (arrRec.arrItems.length > 0 || arrRec.flags.has(OBJ_FLAG.ARRAY_PROTO))) {
    return arrRec.arrItems.slice();
  }
  return [makeOverflowRec(), makeOverflowRec(), makeOverflowRec()];
}

function invokeBoundCallSink(bc, extraArgs, violations, labelPrefix, state, depth = 0, { isTaggedTemplate = false } = {}) {
  if (bc.tag === INTERNAL_SENTINEL_KEYS.BOUND_OVERFLOW_CALL) {
    if (
      isArgSinkDangerousForTruncatedCallee(bc.thisArg) ||
      bc.args.concat(extraArgs).some((a) => isArgSinkDangerousForTruncatedCallee(a))
    ) {
      violations.push('Forbidden truncated callable target sink');
    }
    return;
  }
  const mergedArgs = bc.args.concat(extraArgs);
  const effectiveArgs = bc.tag.startsWith(TAG_PREFIX.META) && bc.thisArg ? [bc.thisArg, ...mergedArgs] : mergedArgs;
  if (isTaggedTemplate) checkTaggedTemplateTag(bc.tag, effectiveArgs, violations, labelPrefix, state);
  else checkSpecialTagCall(bc.tag, effectiveArgs, null, violations, labelPrefix, state, depth);
}

function checkMetaTagCall(op, argRecs, violations, labelPrefix, state, depth) {
  if ((op !== 'call' && op !== 'apply') || !argRecs || argRecs.length === 0) return;
  const targetRec = argRecs[0];
  const fwdRecs = op === 'apply' ? resolveApplyArgRecs(null, argRecs[2] || null, state) : argRecs.slice(2);
  for (const t of targetRec.specialTags) checkSpecialTagCall(t, fwdRecs, null, violations, labelPrefix, state, depth + 1);
  for (const bc of targetRec.boundCalls) {
    invokeBoundCallSink(bc, fwdRecs, violations, labelPrefix, state, depth + 1);
  }
}

function checkDangerousUriArg(label, uriRec, violations, state = null) {
  if (!uriRec) return;
  if (uriRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW) || recHasSinkCoercionRisk(uriRec, state)) {
    violations.push(`Forbidden truncated dangerous URI navigation sink: ${label}`);
    return;
  }
  if (uriRec.flags.has(OBJ_FLAG.DANGEROUS_BLOB_URL)) {
    violations.push(`Forbidden dangerous Blob URL navigation sink: ${label}`);
    return;
  }
  if (uriRec.flags.has(OBJ_FLAG.NON_EXACT_STRING)) {
    violations.push(`Forbidden dynamic dangerous URI navigation sink: ${label}`);
    return;
  }
  const vals = recToUriStrings(uriRec, state);
  if (vals.length === 0) {
    violations.push(`Forbidden dynamic dangerous URI navigation sink: ${label}`);
    return;
  }
  for (const val of vals) {
    if (isDangerousUriString(val)) {
      violations.push(`Forbidden dangerous URI navigation sink: ${label}`);
    }
  }
}

function checkGlobalTagCall(name, argRecs, violations, labelPrefix, state = null) {
  if (name === 'open') checkDangerousUriArg('open', argRecs && argRecs[0], violations, state);
  else if (!GLOBAL_DECODER_NAMES.has(name)) checkIndirectTargetName(name, violations, labelPrefix);
}

const SPECIAL_TAG_PREFIX_HANDLERS = [
  [TAG_PREFIX.META, (name, argRecs, _rawArgs, v, lp, state, depth) => checkMetaTagCall(name, argRecs, v, lp, state, depth)],
  [TAG_PREFIX.TIMER, (name, argRecs, rawArgs, v, _lp, state) => checkAstTimerArgRecs(name, argRecs, rawArgs ? rawArgs[0] : null, v, state)],
  [TAG_PREFIX.DOM, (name, argRecs, rawArgs, v, _lp, state) => checkAstDomOrObjArgRecs(name, argRecs, rawArgs, v, state)],
  [TAG_PREFIX.OBJECT, (name, argRecs, rawArgs, v, _lp, state) => checkAstDomOrObjArgRecs(name, argRecs, rawArgs, v, state)],
  [TAG_PREFIX.DOCUMENT, (name, _argRecs, _rawArgs, v, lp) => v.push(`Forbidden ${lp} document.${name} sink`)],
  [TAG_PREFIX.SERVICE_WORKER, (_name, _argRecs, _rawArgs, v) => v.push('Forbidden serviceWorker.register sink')],
  [TAG_PREFIX.LOCATION, (name, argRecs, _rawArgs, v, _lp, state) => checkDangerousUriArg(`location.${name}`, argRecs && argRecs[0], v, state)],
  [TAG_PREFIX.GLOBAL, (name, argRecs, _rawArgs, v, lp, state) => checkGlobalTagCall(name, argRecs, v, lp, state)]
];

function checkSpecialTagCall(tag, argRecs, rawArgs, violations, labelPrefix, state, depth = 0) {
  if (depth > 6) return false;
  if (tag.startsWith(TAG_PREFIX.REFLECT)) {
    return checkAstReflectCall(tag.slice(TAG_PREFIX.REFLECT.length), argRecs, rawArgs, violations, state, depth);
  }
  for (const [prefix, handler] of SPECIAL_TAG_PREFIX_HANDLERS) {
    if (tag.startsWith(prefix)) {
      handler(tag.slice(prefix.length), argRecs, rawArgs, violations, labelPrefix, state, depth);
      return true;
    }
  }
  return false;
}

function checkAstResolvedCall(targetName, argRecs, rawArgs, violations, labelPrefix, state) {
  if (!targetName) return;
  checkIndirectTargetName(targetName, violations, labelPrefix);
  checkAstTimerArgRecs(targetName, argRecs, rawArgs ? rawArgs[0] : null, violations, state);
  checkAstDomOrObjArgRecs(targetName, argRecs, rawArgs, violations, state);
  if (targetName === 'open') checkDangerousUriArg('open', argRecs && argRecs[0], violations, state);
}

function extractMetaForwardedRecs(metaOp, fwdRecs, offset, state = null) {
  if (metaOp === 'apply') return resolveApplyArgRecs(null, fwdRecs[offset] || null, state);
  return fwdRecs.slice(offset);
}

function checkReflectApplyDirectTarget(innerRecs, direct, violations, state, depth) {
  for (const tag of direct.tags) checkSpecialTagCall(tag, innerRecs, null, violations, 'Reflect.apply', state, depth + 1);
  for (const bc of direct.bounds) {
    invokeBoundCallSink(bc, innerRecs, violations, 'Reflect.apply bound', state, depth + 1);
  }
  for (const d of direct.targets) checkAstResolvedCall(d, innerRecs, null, violations, 'Reflect.apply', state);
}

function checkReflectApplyMetaTarget(target, ctx, violations, state, depth) {
  const direct = {
    tags: dedupeStrings([
      ...(ctx.thisRaw ? resolveAstSpecialFnTags(ctx.thisRaw, state) : []),
      ...(ctx.thisRec ? Array.from(ctx.thisRec.specialTags) : []),
    ]),
    bounds: [
      ...(ctx.thisRaw ? resolveAstBoundCalls(ctx.thisRaw, state) : []),
      ...(ctx.thisRec ? ctx.thisRec.boundCalls : []),
    ],
    targets: ctx.thisRaw ? getCalleeMethodCandidates(ctx.thisRaw, state) : [],
  };
  if (direct.tags.length > 0 || direct.bounds.length > 0 || direct.targets.length > 0) {
    checkReflectApplyDirectTarget(extractMetaForwardedRecs(target, ctx.fwdRecs, 1, state), direct, violations, state, depth);
    return;
  }
  if (ctx.arrRaw && ctx.arrRaw.type === 'ArrayExpression' && ctx.arrRaw.elements[0]) {
    const innerRecs = extractMetaForwardedRecs(target, ctx.fwdRecs, 2, state);
    for (const t of getCalleeMethodCandidates(ctx.arrRaw.elements[0], state)) {
      checkAstResolvedCall(t, innerRecs, null, violations, 'Reflect.apply', state);
    }
  }
}

function checkReflectApplyTagList(allTags, ctx, violations, state, depth) {
  for (const tag of allTags) {
    if (tag.startsWith(TAG_PREFIX.META)) {
      checkReflectApplyMetaTarget(tag.slice(TAG_PREFIX.META.length), ctx, violations, state, depth);
    } else {
      checkSpecialTagCall(tag, ctx.fwdRecs, null, violations, 'Reflect.apply', state, depth + 1);
    }
  }
}

function buildReflectApplyContext(argRecs, rawArgs, state) {
  const arrRaw = rawArgs && rawArgs[2];
  const arrRec = argRecs && argRecs[2] ? argRecs[2] : null;
  const fwdRecs = resolveApplyArgRecs(arrRaw || null, arrRec, state);
  return {
    thisRaw: rawArgs && rawArgs[1],
    thisRec: argRecs && argRecs[1] ? argRecs[1] : null,
    arrRaw,
    fwdRecs
  };
}

function checkAstReflectApply(argRecs, rawArgs, violations, state, depth = 0) {
  if (depth > 6) return;
  const fnRaw = rawArgs && rawArgs[0];
  const fnRec = argRecs && argRecs[0] ? argRecs[0] : null;
  const ctx = buildReflectApplyContext(argRecs, rawArgs, state);
  if (
    ((fnRaw && hasCallableOverflowTarget(fnRaw, state)) || (fnRec && fnRec.flags.has(OBJ_FLAG.CALLABLE_OVERFLOW))) &&
    (isArgSinkDangerousForTruncatedCallee(ctx.thisRec) || ctx.fwdRecs.some((a) => isArgSinkDangerousForTruncatedCallee(a)))
  ) {
    violations.push('Forbidden truncated callable target sink');
  }
  const allTags = dedupeStrings([...(fnRaw ? resolveAstSpecialFnTags(fnRaw, state) : []), ...(fnRec ? Array.from(fnRec.specialTags) : [])]);
  checkReflectApplyTagList(allTags, ctx, violations, state, depth);
  const allBounds = [...(fnRaw ? resolveAstBoundCalls(fnRaw, state) : []), ...(fnRec ? fnRec.boundCalls : [])];
  for (const bc of allBounds) {
    invokeBoundCallSink(bc, ctx.fwdRecs, violations, 'Reflect.apply bound', state, depth + 1);
  }
  for (const target of fnRaw ? getCalleeMethodCandidates(fnRaw, state) : []) {
    if (META_CALL_NAMES.has(target)) checkReflectApplyMetaTarget(target, ctx, violations, state, depth);
    else checkAstResolvedCall(target, ctx.fwdRecs, null, violations, 'Reflect.apply', state);
  }
}

function isPrivilegedComputedReceiverFlags(objFlags) {
  if (!objFlags || objFlags.size === 0) return false;
  for (const f of objFlags) {
    if (PRIVILEGED_COMPUTED_RECEIVER_FLAGS.has(f)) return true;
  }
  return false;
}

function checkSingleReflectKey(prop, k, valRec, violations, state, isPrivTarget = false) {
  if ((prop === 'get' || prop === 'set') && isForbiddenSinkName(k)) {
    violations.push(`Forbidden Reflect.${prop} dynamic code sink: ${k}`);
  } else if (DESCRIPTOR_CALL_NAMES.has(prop) && (isDangerousDescriptorProp(k) || (prop === 'getOwnPropertyDescriptor' && isPrivTarget && isDangerousAccessorProp(k)))) {
    violations.push(`Forbidden Reflect.${prop} descriptor sink: ${k}`);
  }
  if (prop === 'set' && valRec) checkDangerousUriPropValue('Reflect.set', k, valRec, violations, state);
  if (prop === 'defineProperty' && valRec) checkDescriptorUriValue('Reflect.defineProperty', k, valRec, violations, state);
}

function checkReflectKeyProp(prop, keyRec, violations, valRec = null, state = null, targetRaw = null, targetRec = null) {
  if (!keyRec) return;
  if (keyRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW) || recHasSinkCoercionRisk(keyRec, state)) {
    violations.push(`Forbidden truncated Reflect.${prop} sink`);
    return;
  }
  const keyStrings = recToCoercibleStrings(keyRec, null, state);
  const isUnresolved = keyStrings.length === 0 || keyRec.flags.has(OBJ_FLAG.NON_EXACT_STRING);
  const targetFlags = collectDescriptorTargetFlags(targetRec, targetRaw, state);
  const isPrivTarget = isPrivilegedComputedReceiverFlags(targetFlags);
  if (isUnresolved && isPrivTarget) {
    violations.push(`Forbidden unresolved dynamic Reflect.${prop} sink`);
    return;
  }
  for (const k of keyStrings) checkSingleReflectKey(prop, k, valRec, violations, state, isPrivTarget);
  if (prop === 'set') {
    const objRec = resolveSetterTargetObjRec(targetRec, targetRaw, state);
    if (objRec) {
      const checks =
        keyStrings.length > 0
          ? keyStrings.map((k) => ({ prop: k, valRec, rawValNode: null }))
          : [{ prop: null, valRec, rawValNode: null }];
      checkSetterPropsSink(objRec, checks, violations, state);
    }
  }
  if (prop === 'defineProperty' && valRec) {
    const objRec = resolveSetterTargetObjRec(targetRec, targetRaw, state);
    if (objRec) checkDefinePropProxyTrapSink(objRec, keyRec, valRec, violations, state);
  }
}

function checkReflectConstructCall(argRecs, rawArgs, violations, state) {
  const ctorRaw = rawArgs && rawArgs[0];
  const ctorRec = argRecs && argRecs[0] ? argRecs[0] : null;
  const arrRaw = rawArgs && rawArgs[1];
  const arrRec = argRecs && argRecs[1] ? argRecs[1] : null;
  const fwdRecs = resolveApplyArgRecs(arrRaw || null, arrRec, state);
  if (
    ((ctorRaw && hasCallableOverflowTarget(ctorRaw, state)) ||
      (ctorRec && ctorRec.flags.has(OBJ_FLAG.CALLABLE_OVERFLOW))) &&
    (fwdRecs.some((a) => isArgSinkDangerousForTruncatedCallee(a)) ||
      (argRecs && argRecs[1] && isArgSinkDangerousForTruncatedCallee(argRecs[1])))
  ) {
    violations.push('Forbidden truncated callable target sink');
  }
  for (const ctorName of ctorRaw ? getCalleeMethodCandidates(ctorRaw, state) : []) {
    checkIndirectTargetName(ctorName, violations, 'Reflect.construct');
    if (ctorName === 'constructor') violations.push('Forbidden Reflect.construct dynamic code sink: constructor');
  }
  if (!ctorRec) return;
  for (const tag of ctorRec.specialTags) {
    if (tag.startsWith(TAG_PREFIX.GLOBAL)) {
      checkIndirectTargetName(tag.slice(TAG_PREFIX.GLOBAL.length), violations, 'Reflect.construct');
    }
  }
}

function checkAstReflectCall(prop, argRecs, rawArgs, violations, state, depth = 0) {
  if (prop === 'apply') {
    checkAstReflectApply(argRecs, rawArgs, violations, state, depth);
    return true;
  }
  if (prop === 'construct') {
    checkReflectConstructCall(argRecs, rawArgs, violations, state);
    return true;
  }
  if (prop === 'get' || prop === 'set' || DESCRIPTOR_CALL_NAMES.has(prop)) {
    checkReflectKeyProp(
      prop,
      argRecs && argRecs[1],
      violations,
      argRecs && argRecs[2],
      state,
      rawArgs && rawArgs[0],
      argRecs && argRecs[0]
    );
    return true;
  }
  if (prop === 'setPrototypeOf') {
    const targetFlags = collectDescriptorTargetFlags(argRecs && argRecs[0], rawArgs && rawArgs[0], state);
    if (isPrivilegedComputedReceiverFlags(targetFlags)) {
      violations.push('Forbidden Reflect.setPrototypeOf sink on privileged object');
    }
    const targetObjRec = rawArgs && rawArgs[0] ? extractAstRhsRec(rawArgs[0], state, 1) : argRecs && argRecs[0];
    const spTrap = targetObjRec ? lookupMetaProp(targetObjRec, INTERNAL_SENTINEL_KEYS.PROXY_SET_PROTO_TRAP, state) : null;
    if (spTrap && spTrap.flags.has(OBJ_FLAG.CALLABLE_OVERFLOW)) {
      violations.push('Forbidden Reflect.setPrototypeOf sink on proxy trap');
    }
    return true;
  }
  return false;
}

function collectBindChainLayers(startNode, state) {
  const layers = [];
  let cur = startNode;
  for (let hops = 0; cur && cur.type === 'CallExpression' && hops < 16; hops += 1) {
    const innerCallee = expandAstCandidates(cur.callee, 0, state)[0];
    if (!innerCallee || innerCallee.type !== 'MemberExpression') break;
    const op = extractMemberPropertyCandidates(innerCallee, state).find((p) => META_CALL_NAMES.has(p));
    if (!op) break;
    layers.push({ op, args: Array.isArray(cur.arguments) ? cur.arguments : [], baseObj: innerCallee.object });
    cur = expandAstCandidates(innerCallee.object, 0, state)[0];
  }
  layers.reverse();
  return layers;
}

function inlineSpreadArgNodes(rawArgs, state) {
  const out = [];
  let hasUnresolvedSpread = false;
  for (const a of rawArgs || []) {
    if (a && a.type === 'SpreadElement') {
      const cands = expandAstCandidates(a.argument, 0, state);
      if (cands.length === 1 && cands[0] && cands[0].type === 'ArrayExpression' && Array.isArray(cands[0].elements)) {
        for (const el of cands[0].elements) {
          if (!el || el.type === 'SpreadElement') {
            hasUnresolvedSpread = true;
            break;
          }
          out.push(el);
        }
      } else {
        hasUnresolvedSpread = true;
      }
    } else {
      out.push(a);
    }
  }
  return { nodes: out, hasUnresolvedSpread };
}

function stepMetaRootBindLayer(ctx, op, args, metaRoot, state) {
  ctx.metaMode = metaRoot;
  const hasSpread = args.some((a) => a && a.type === 'SpreadElement');
  if (hasSpread && op === 'call') {
    const inlined = inlineSpreadArgNodes(args, state);
    if (!inlined.hasUnresolvedSpread) {
      const opArgs = inlined.nodes;
      ctx.rootTargets = opArgs[0] ? getCalleeMethodCandidates(opArgs[0], state) : [];
      ctx.rootTags = opArgs[0] ? resolveAstSpecialFnTags(opArgs[0], state) : [];
      if (opArgs.length >= 2) {
        ctx.accumRecs = ctx.accumRecs.concat(expandCallArgRecsBestEffort(opArgs.slice(2), state, 1));
        ctx.needsThisArg = false;
      } else {
        ctx.needsThisArg = metaRoot === 'call' || metaRoot === 'apply';
      }
      return;
    }
    const exp = expandMetaOpArgs(args, 2, state, 0);
    const targetRec = exp.leading[0];
    ctx.rootTargets = [];
    ctx.rootTags = targetRec ? Array.from(targetRec.specialTags) : [];
    if (exp.overflow || exp.rest.length > 0 || exp.leading[1]) {
      ctx.accumRecs = ctx.accumRecs.concat(exp.rest);
      ctx.needsThisArg = false;
    } else {
      ctx.needsThisArg = metaRoot === 'call' || metaRoot === 'apply';
    }
    return;
  }
  let opArgs = args;
  if (op === 'apply') {
    if (hasSpread) {
      const exp = expandMetaOpArgs(args, 2, state, 0);
      const arrRec = exp.leading[1];
      const arrItems = arrRec ? arrRec.arrItems : [];
      ctx.rootTargets = [];
      ctx.rootTags = arrItems[0] ? Array.from(arrItems[0].specialTags) : [];
      if (arrItems.length >= 2) {
        ctx.accumRecs = ctx.accumRecs.concat(arrItems.slice(2));
        if (arrRec && arrRec.arrOverflow) ctx.accumRecs.push(arrRec.arrOverflow);
        ctx.needsThisArg = false;
      } else if (exp.overflow) {
        ctx.accumRecs.push(makeOverflowRec());
        ctx.needsThisArg = false;
      } else {
        ctx.needsThisArg = metaRoot === 'call' || metaRoot === 'apply';
      }
      return;
    }
    opArgs = args[1] && args[1].type === 'ArrayExpression' ? args[1].elements : [];
  } else if (op === 'call') {
    opArgs = args.slice(1);
  }
  ctx.rootTargets = opArgs[0] ? getCalleeMethodCandidates(opArgs[0], state) : [];
  ctx.rootTags = opArgs[0] ? resolveAstSpecialFnTags(opArgs[0], state) : [];
  if (opArgs.length >= 2) {
    ctx.accumRecs = ctx.accumRecs.concat(expandCallArgRecsBestEffort(opArgs.slice(2), state, 1));
    ctx.needsThisArg = false;
  } else {
    ctx.needsThisArg = metaRoot === 'call' || metaRoot === 'apply';
  }
}

function resolveFinalBindArgs(outerArgs, metaMode, needsThisArg, state) {
  if (metaMode === 'apply') {
    const arrNode = needsThisArg ? outerArgs[1] : outerArgs[0];
    const arrRec = arrNode ? extractAstRhsRec(arrNode, state, 1) : null;
    return resolveApplyArgRecs(arrNode || null, arrRec, state);
  }
  const slice = metaMode === 'call' && needsThisArg ? outerArgs.slice(1) : outerArgs;
  return expandCallArgRecsBestEffort(slice, state, 1);
}

function applyBindChainLayer(ctx, op, args, violations, state) {
  const metaTagRoot = ctx.rootTags.find((rt) => rt.startsWith(TAG_PREFIX.META));
  const metaRoot = ctx.rootTargets.find((rt) => META_CALL_NAMES.has(rt)) || (metaTagRoot ? metaTagRoot.slice(TAG_PREFIX.META.length) : null);
  if (metaRoot && META_CALL_NAMES.has(op)) {
    stepMetaRootBindLayer(ctx, op, args, metaRoot, state);
    return;
  }
  const hasSpread = args.some((a) => a && a.type === 'SpreadElement');
  let layerRecs;
  if (op === 'apply') {
    if (hasSpread) {
      const exp = expandMetaOpArgs(args, 2, state, 0);
      const arrRec = exp.leading[1];
      layerRecs = resolveApplyArgRecs(null, arrRec || null, state);
    } else {
      const arrRec = args[1] ? extractAstRhsRec(args[1], state, 1) : null;
      layerRecs = resolveApplyArgRecs(args[1] || null, arrRec, state);
    }
  } else if (hasSpread) {
    layerRecs = expandMetaOpArgs(args, 1, state, 0).rest;
  } else {
    layerRecs = expandCallArgRecsBestEffort(args.slice(1), state, 1);
  }
  if (op === 'bind') {
    ctx.accumRecs = ctx.accumRecs.concat(layerRecs);
    return;
  }
  const merged = ctx.accumRecs.concat(layerRecs);
  for (const rt of ctx.rootTags) checkSpecialTagCall(rt, merged, null, violations, 'chained indirect', state);
  for (const rn of ctx.rootTargets) checkAstResolvedCall(rn, merged, null, violations, 'chained indirect', state);
  ctx.rootTargets = [];
  ctx.rootTags = [];
}

function evaluateBindChainLayers(layers, outerNode, outerIsMetaMember, violations, state) {
  const ctx = {
    rootTargets: getCalleeMethodCandidates(layers[0].baseObj, state),
    rootTags: resolveAstSpecialFnTags(layers[0].baseObj, state),
    metaMode: null,
    needsThisArg: false,
    accumRecs: [],
  };
  for (const { op, args } of layers) applyBindChainLayer(ctx, op, args, violations, state);
  if ((ctx.rootTargets.length === 0 && ctx.rootTags.length === 0) || outerIsMetaMember) return;
  const finalRecs = ctx.accumRecs.concat(
    resolveFinalBindArgs(Array.isArray(outerNode.arguments) ? outerNode.arguments : [], ctx.metaMode, ctx.needsThisArg, state)
  );
  for (const rt of ctx.rootTags) checkSpecialTagCall(rt, finalRecs, null, violations, 'delayed bind', state);
  for (const rn of ctx.rootTargets) checkAstResolvedCall(rn, finalRecs, null, violations, 'delayed bind', state);
}

function checkAstBindChain(outerNode, violations, state) {
  for (const outerCallee of expandAstCandidates(outerNode.callee, 0, state)) {
    const outerIsMetaMember =
      outerCallee.type === 'MemberExpression' &&
      extractMemberPropertyCandidates(outerCallee, state).some((p) => META_CALL_NAMES.has(p));
    const layers = collectBindChainLayers(outerIsMetaMember ? outerNode : outerCallee, state);
    if (layers.length > 0) evaluateBindChainLayers(layers, outerNode, outerIsMetaMember, violations, state);
  }
}

function isRecProvenPureNumeric(rec) {
  if (!rec || rec.numVals.size === 0) return false;
  return (
    rec.constVals.size === 0 &&
    rec.prefixVals.size === 0 &&
    rec.coercedVals.size === 0 &&
    rec.objProps.size === 0 &&
    rec.arrItems.length === 0 &&
    !rec.objOverflow &&
    !rec.arrOverflow &&
    rec.fnNodes.length === 0 &&
    rec.classNodes.length === 0 &&
    rec.boundFnNodes.length === 0 &&
    rec.specialTags.size === 0 &&
    rec.boundCalls.length === 0 &&
    rec.protoRefs.size === 0 &&
    rec.regexVals.length === 0 &&
    rec.deferredIds.size === 0 &&
    rec.settlerIds.size === 0 &&
    rec.cjsExportMods.size === 0 &&
    rec.cjsModuleMods.size === 0 &&
    !rec.flags.has(OBJ_FLAG.DYNAMIC_STRING) &&
    !hasRecOverflowOrNonExactIndex(rec)
  );
}

function isSingleNumericPropertyCandidate(c, state, depth) {
  if (!c || typeof c !== 'object' || depth > 12) return false;
  if (isPureNumericExpr(c)) return true;
  if (c.type === 'Identifier' && state) {
    return isRecProvenPureNumeric(getBindingRec(state, c.name));
  }
  if (c.type === 'UnaryExpression' && (c.operator === '+' || c.operator === '-' || c.operator === '~')) {
    return isKnownNumericPropertyNode(c.argument, state, depth + 1);
  }
  if (c.type === 'BinaryExpression' && (c.operator === '+' || PURE_NUMERIC_BINARY_OPS.has(c.operator))) {
    return (
      isKnownNumericPropertyNode(c.left, state, depth + 1) &&
      isKnownNumericPropertyNode(c.right, state, depth + 1)
    );
  }
  if (!state) return false;
  return isRecProvenPureNumeric(extractAstRhsRec(c, state, depth + 1));
}

function isKnownNumericPropertyNode(propNode, state, depth = 0) {
  if (!propNode || depth > 12) return false;
  if (hasNonExactPropertyFlag(propNode, state)) return false;
  const cands = expandAstCandidates(propNode, 0, state);
  if (cands.length === 0) return false;
  return cands.every((c) => isSingleNumericPropertyCandidate(c, state, depth + 1));
}

function hasNonExactPropertyFlag(propNode, state) {
  if (!propNode || !state) return false;
  const flags = collectObjectFlags(propNode, state);
  if (flags.has(OBJ_FLAG.NON_EXACT_STRING) || flags.has(OBJ_FLAG.FOLD_OVERFLOW)) return true;
  if (propNode.type === 'BinaryExpression' && propNode.operator === '+') {
    return hasNonExactPropertyFlag(propNode.left, state) || hasNonExactPropertyFlag(propNode.right, state);
  }
  if (propNode.type === 'TemplateLiteral' && Array.isArray(propNode.expressions)) {
    return propNode.expressions.some((e) => hasNonExactPropertyFlag(e, state));
  }
  return false;
}

function checkResolvedMemberProps(node, props, violations, state) {
  for (const prop of props) {
    if (FORBIDDEN_DOM_PROPS.has(prop)) violations.push(`Forbidden DOM HTML sink: ${prop}`);
    if (FORBIDDEN_DOC_METHODS.has(prop) && isDocumentNode(node.object, state)) violations.push(`Forbidden document.${prop} sink`);
    if (FORBIDDEN_CALL_NAMES.has(prop) || FORBIDDEN_WORKER_NAMES.has(prop)) {
      violations.push(`Forbidden dynamic code sink member: ${prop}`);
    }
    if (prop === 'constructor') violations.push('Forbidden constructor escape sink');
  }
}

function checkAstMemberNode(node, violations, state) {
  const props = extractMemberPropertyCandidates(node, state);
  checkResolvedMemberProps(node, props, violations, state);
  if (!node.computed || isKnownNumericPropertyNode(node.property, state)) return;
  if (!isPrivilegedComputedReceiverFlags(collectObjectFlags(node.object, state))) return;
  const rootState = getRootEvalState(state);
  const prevOv = rootState ? rootState.foldOverflow : false;
  if (rootState) rootState.foldOverflow = false;
  const propInfo = inspectComputedPropPrecision(node.property, state, 0);
  const localOv = Boolean(rootState && rootState.foldOverflow);
  if (rootState) rootState.foldOverflow = prevOv || localOv;
  const isUnresolvedProp = props.length === 0 || hasNonExactPropertyFlag(node.property, state) || propInfo.unresolved;
  if (isUnresolvedProp) {
    violations.push('Forbidden unresolved dynamic computed property sink on privileged object');
  }
}

function checkMetaTargetList(targets, safeArgs, fwdRecs, rawFwdArgs, violations, state) {
  for (const target of targets) {
    if (META_CALL_NAMES.has(target)) {
      const chainedRecs = extractMetaForwardedRecs(target, fwdRecs, 1);
      for (const ct of getCalleeMethodCandidates(safeArgs[0], state)) {
        checkAstResolvedCall(ct, chainedRecs, null, violations, 'chained indirect', state);
      }
      for (const tag of resolveAstSpecialFnTags(safeArgs[0], state)) {
        checkSpecialTagCall(tag, chainedRecs, null, violations, 'chained indirect', state);
      }
      for (const bc of resolveAstBoundCalls(safeArgs[0], state)) {
        invokeBoundCallSink(bc, chainedRecs, violations, 'chained bound', state);
      }
    } else {
      checkAstResolvedCall(target, fwdRecs, rawFwdArgs, violations, 'indirect', state);
    }
  }
}

const CALLBACK_ACCEPTING_METHODS = new Set([
  'forEach',
  'map',
  'flatMap',
  'filter',
  'some',
  'every',
  'find',
  'findIndex',
  'findLast',
  'findLastIndex',
  'reduce',
  'reduceRight',
  'sort',
  'toSorted',
  'then',
  'catch',
  'finally',
]);

function hasCallableOverflowTarget(expr, state, depth = 0) {
  if (!expr || !state || depth > 6) return false;
  for (const c of expandAstCandidates(expr, 0, state)) {
    if (c.type === 'Identifier') {
      if (state.evalScopeInfo && isFnNameOverflowedInScope(state.evalScopeInfo, c.name)) return true;
      const r = getBindingRec(state, c.name);
      if (r && r.flags.has(OBJ_FLAG.CALLABLE_OVERFLOW)) return true;
    } else if (c.type === 'MemberExpression') {
      if (c.object && c.object.type === 'Identifier') {
        const baseRec = getBindingRec(state, c.object.name);
        if (
          !baseRec ||
          (baseRec.objProps.size === 0 &&
            baseRec.arrItems.length === 0 &&
            !baseRec.arrOverflow &&
            !baseRec.objOverflow &&
            !baseRec.flags.has(OBJ_FLAG.CALLABLE_OVERFLOW) &&
            baseRec.protoRefs.size === 0)
        ) {
          continue;
        }
      }
      const subRec = evalMemberAccessRec(c, state, depth + 1);
      if (subRec && subRec.flags.has(OBJ_FLAG.CALLABLE_OVERFLOW)) return true;
    } else if (c.type === 'CallExpression') {
      const tmp = [];
      if (collectBoundUserFnCalls(c, state, depth + 1, tmp)) return true;
      if (c.callee && hasCallableOverflowTarget(c.callee, state, depth + 1)) return true;
    }
  }
  return false;
}

function isArgSinkDangerousForTruncatedCallee(rec, depth = 0, seen = null, bindOnly = false) {
  if (!rec) return false;
  if (depth > 3) return !bindOnly;
  const visited = seen || new Set();
  if (visited.has(rec)) return false;
  visited.add(rec);
  try {
    if (rec.specialTags.size > 0 || rec.boundCalls.length > 0) return true;
    if (
      isPrivilegedComputedReceiverFlags(rec.flags) ||
      rec.flags.has(OBJ_FLAG.CALLABLE_OVERFLOW) ||
      (!bindOnly &&
        (rec.flags.has(OBJ_FLAG.DYNAMIC_STRING) ||
          rec.flags.has(OBJ_FLAG.DANGEROUS_BLOB_URL) ||
          rec.flags.has(OBJ_FLAG.EXECUTABLE_BLOB) ||
          rec.flags.has(OBJ_FLAG.FOLD_OVERFLOW) ||
          rec.flags.has(OBJ_FLAG.NON_EXACT_STRING) ||
          rec.flags.has(OBJ_FLAG.HAS_UNRESOLVED_VALUE)))
    ) {
      return true;
    }
    if (!bindOnly && (rec.constVals.size > 0 || rec.coercedVals.size > 0 || rec.prefixVals.size > 0)) return true;
    for (const item of rec.arrItems) {
      if (isArgSinkDangerousForTruncatedCallee(item, depth + 1, visited, bindOnly)) return true;
    }
    if (rec.arrOverflow && isArgSinkDangerousForTruncatedCallee(rec.arrOverflow, depth + 1, visited, bindOnly)) return true;
    for (const val of rec.objProps.values()) {
      if (isArgSinkDangerousForTruncatedCallee(val, depth + 1, visited, bindOnly)) return true;
    }
    if (rec.objOverflow && isArgSinkDangerousForTruncatedCallee(rec.objOverflow, depth + 1, visited, bindOnly)) return true;
    return false;
  } finally {
    visited.delete(rec);
  }
}

function checkAstMetaMemberCall(calleeCand, safeArgs, violations, state) {
  const metaProp = extractMemberPropertyCandidates(calleeCand, state).find((p) => META_CALL_NAMES.has(p));
  if (!metaProp) return;
  const hasSpread = safeArgs.some((a) => a && a.type === 'SpreadElement');
  let fwdRecs;
  let rawFwdArgs = null;
  let thisArgRec;
  if (metaProp === 'apply') {
    if (hasSpread) {
      const exp = expandMetaOpArgs(safeArgs, 2, state, 0);
      thisArgRec = exp.leading[0] || createEmptyRec();
      const arrRec = exp.leading[1];
      fwdRecs = resolveApplyArgRecs(null, arrRec || null, state);
    } else {
      thisArgRec = safeArgs[0] ? extractAstRhsRec(safeArgs[0], state, 1) : createEmptyRec();
      const arrRec = safeArgs[1] ? extractAstRhsRec(safeArgs[1], state, 1) : null;
      fwdRecs = resolveApplyArgRecs(safeArgs[1] || null, arrRec, state);
    }
  } else if (hasSpread) {
    const exp = expandMetaOpArgs(safeArgs, 1, state, 0);
    thisArgRec = exp.leading[0] || createEmptyRec();
    fwdRecs = exp.rest;
  } else {
    thisArgRec = safeArgs[0] ? extractAstRhsRec(safeArgs[0], state, 1) : createEmptyRec();
    fwdRecs = expandCallArgRecsBestEffort(safeArgs.slice(1), state, 1);
    rawFwdArgs = safeArgs.slice(1);
  }
  const bindOnly = metaProp === 'bind';
  if (
    hasCallableOverflowTarget(calleeCand.object, state) &&
    (isArgSinkDangerousForTruncatedCallee(thisArgRec, 0, null, bindOnly) ||
      fwdRecs.some((a) => isArgSinkDangerousForTruncatedCallee(a, 0, null, bindOnly)))
  ) {
    violations.push('Forbidden truncated callable target sink');
  }
  for (const tag of resolveAstSpecialFnTags(calleeCand.object, state)) {
    const tagArgs = tag.startsWith(TAG_PREFIX.META) ? [thisArgRec, ...fwdRecs] : fwdRecs;
    checkSpecialTagCall(tag, tagArgs, rawFwdArgs, violations, 'indirect', state);
  }
  if (metaProp === 'call' || metaProp === 'apply') {
    for (const bc of resolveAstBoundCalls(calleeCand.object, state)) {
      invokeBoundCallSink(bc, fwdRecs, violations, 'bound indirect', state);
    }
  }
  checkMetaTargetList(getCalleeMethodCandidates(calleeCand.object, state), safeArgs, fwdRecs, rawFwdArgs, violations, state);
}

function isPotentialSinkMethodName(name) {
  return TIMER_CALL_NAMES.has(name) || DOM_CALL_METHODS.has(name) || OBJECT_SPECIAL_METHODS.has(name) || name === 'open';
}

function checkCallCalleeCandidate(callee, node, safeArgs, wasSequence, violations, state) {
  if (callee.type === 'Identifier' && (FORBIDDEN_CALL_NAMES.has(callee.name) || FORBIDDEN_WORKER_NAMES.has(callee.name))) {
    violations.push(wasSequence ? `Forbidden indirect dynamic code sink: ${callee.name}` : `Forbidden dynamic code sink: ${callee.name}`);
  } else if (callee.type === 'MemberExpression' && extractMemberPropertyCandidates(callee, state).includes('constructor')) {
    violations.push('Forbidden constructor() dynamic code sink');
  } else if (callee.type === 'CallExpression') {
    checkAstBindChain(node, violations, state);
  } else if (callee.type === 'MemberExpression') {
    const props = extractMemberPropertyCandidates(callee, state);
    if (props.some((p) => META_CALL_NAMES.has(p)) && expandAstCandidates(callee.object, 0, state).some((o) => o.type === 'CallExpression')) {
      checkAstBindChain(node, violations, state);
    }
    checkAstMetaMemberCall(callee, safeArgs, violations, state);
  }
}

function checkCollectionCallbackCallableOverflow(callee, cbProps, safeArgs, violations, state) {
  if (cbProps.some((p) => CALLBACK_ACCEPTING_METHODS.has(p))) {
    const cbLimit = cbProps.includes('then') ? 2 : 1;
    for (let ci = 0; ci < cbLimit && ci < safeArgs.length; ci += 1) {
      if (!hasCallableOverflowTarget(safeArgs[ci], state)) continue;
      const recvRec = resolveDeferredRec(extractAstRhsRec(callee.object, state, 1), state);
      const initRec =
        (cbProps.includes('reduce') || cbProps.includes('reduceRight')) && safeArgs[1]
          ? extractAstRhsRec(safeArgs[1], state, 1)
          : null;
      if (isArgSinkDangerousForTruncatedCallee(recvRec) || isArgSinkDangerousForTruncatedCallee(initRec)) {
        violations.push('Forbidden truncated callable target sink');
      }
      return true;
    }
  }
  if ((cbProps.includes('replace') || cbProps.includes('replaceAll')) && safeArgs[1] && hasCallableOverflowTarget(safeArgs[1], state)) {
    const recvRec = extractAstRhsRec(callee.object, state, 1);
    const patRec = safeArgs[0] ? extractAstRhsRec(safeArgs[0], state, 1) : null;
    if (isArgSinkDangerousForTruncatedCallee(recvRec) || isArgSinkDangerousForTruncatedCallee(patRec)) {
      violations.push('Forbidden truncated callable target sink');
    }
    return true;
  }
  return false;
}

function isStrReplaceTarget(targetNode, state) {
  if (!targetNode) return false;
  const tags = resolveAstSpecialFnTags(targetNode, state, 1);
  return (
    tags.includes(`${TAG_PREFIX.STR_PROTO}replace`) ||
    tags.includes(`${TAG_PREFIX.STR_PROTO}replaceAll`)
  );
}

function checkMetaReplaceCallbackOverflow(callee, cbProps, safeArgs, violations, state) {
  const isCall = cbProps.includes('call');
  const isApply = cbProps.includes('apply');
  if (!isCall && !isApply) return;
  const isReflect = isApply && collectObjectFlags(callee.object, state, 1).has(OBJ_FLAG.REFLECT);
  const fnNode = isReflect ? safeArgs[0] : callee.object;
  if (!isStrReplaceTarget(fnNode, state)) return;
  const thisArgNode = isReflect ? safeArgs[1] : safeArgs[0];
  const thisRec = thisArgNode ? extractAstRhsRec(thisArgNode, state, 1) : createEmptyRec();
  let patRec = null;
  let cbHasOverflow = false;
  if (isApply) {
    const argListNode = isReflect ? safeArgs[2] : safeArgs[1];
    const variants = extractAppliedArgNodeVariants(argListNode, state);
    if (variants) {
      for (const nodes of variants) {
        if (nodes[1] && hasCallableOverflowTarget(nodes[1], state)) {
          cbHasOverflow = true;
          patRec = nodes[0] ? extractAstRhsRec(nodes[0], state, 1) : null;
          break;
        }
      }
    } else if (argListNode) {
      const items = evalStaticArrayItemRecs(argListNode, state, 1);
      if (items && items[1] && items[1].flags.has(OBJ_FLAG.CALLABLE_OVERFLOW)) {
        cbHasOverflow = true;
        patRec = items[0] || null;
      }
    }
  } else if (safeArgs[2] && hasCallableOverflowTarget(safeArgs[2], state)) {
    cbHasOverflow = true;
    patRec = safeArgs[1] ? extractAstRhsRec(safeArgs[1], state, 1) : null;
  }
  if (cbHasOverflow && (isArgSinkDangerousForTruncatedCallee(thisRec) || isArgSinkDangerousForTruncatedCallee(patRec))) {
    violations.push('Forbidden truncated callable target sink');
  }
}

function checkMetaCallbackOverflowForTag(tag, thisArgNode, thisArgRec, argNodes, argRecs, violations, state) {
  const isArrCb =
    (tag.startsWith(TAG_PREFIX.ARR_PROTO) &&
      CALLBACK_ACCEPTING_METHODS.has(tag.slice(TAG_PREFIX.ARR_PROTO.length))) ||
    tag === `${TAG_PREFIX.MAP_PROTO}forEach` ||
    tag === `${TAG_PREFIX.SET_PROTO}forEach`;
  const isPromiseThen =
    tag.startsWith(TAG_PREFIX.PROMISE) &&
    (tag.slice(TAG_PREFIX.PROMISE.length) === 'then' || tag.slice(TAG_PREFIX.PROMISE.length) === 'catch' || tag.slice(TAG_PREFIX.PROMISE.length) === 'finally');
  const isStrReplace = tag === `${TAG_PREFIX.STR_PROTO}replace` || tag === `${TAG_PREFIX.STR_PROTO}replaceAll`;
  const isArrayFrom = tag === SPECIAL_TAG.ARRAY_FROM || tag === SPECIAL_TAG.ARRAY_FROM_ASYNC;
  const isGroupBy = tag === SPECIAL_TAG.OBJECT_GROUP_BY || tag === SPECIAL_TAG.MAP_GROUP_BY;
  const isJsonStr = tag === SPECIAL_TAG.JSON_STRINGIFY;
  const isJsonParse = tag === SPECIAL_TAG.JSON_PARSE;
  const isPromiseTry = tag === SPECIAL_TAG.PROMISE_TRY;
  const cbHasOv = (idx) =>
    Boolean(
      (argNodes && argNodes[idx] && hasCallableOverflowTarget(argNodes[idx], state)) ||
        (argRecs && argRecs[idx] && argRecs[idx].flags.has(OBJ_FLAG.CALLABLE_OVERFLOW))
    );
  const recAt = (idx) =>
    argRecs && argRecs[idx]
      ? argRecs[idx]
      : argNodes && argNodes[idx]
        ? extractAstRhsRec(argNodes[idx], state, 1)
        : null;
  const recvRec = thisArgRec || (thisArgNode ? resolveDeferredRec(extractAstRhsRec(thisArgNode, state, 1), state) : null);
  if (isArrCb || isPromiseThen) {
    const method = isArrCb
      ? tag.startsWith(TAG_PREFIX.MAP_PROTO)
        ? tag.slice(TAG_PREFIX.MAP_PROTO.length)
        : tag.startsWith(TAG_PREFIX.SET_PROTO)
          ? tag.slice(TAG_PREFIX.SET_PROTO.length)
          : tag.slice(TAG_PREFIX.ARR_PROTO.length)
      : tag.slice(TAG_PREFIX.PROMISE.length);
    const cbLimit = isPromiseThen && method === 'then' ? 2 : 1;
    for (let ci = 0; ci < cbLimit; ci += 1) {
      if (!cbHasOv(ci)) continue;
      const initRec = method === 'reduce' || method === 'reduceRight' ? recAt(1) : null;
      if (isArgSinkDangerousForTruncatedCallee(recvRec) || isArgSinkDangerousForTruncatedCallee(initRec)) {
        violations.push('Forbidden truncated callable target sink');
      }
      return;
    }
  }
  if (isStrReplace && cbHasOv(1)) {
    const patRec = recAt(0);
    if (isArgSinkDangerousForTruncatedCallee(recvRec) || isArgSinkDangerousForTruncatedCallee(patRec)) {
      violations.push('Forbidden truncated callable target sink');
    }
  }
  if ((isArrayFrom || isGroupBy) && cbHasOv(1)) {
    const srcRec = recAt(0);
    const srcItems = argNodes && argNodes[0] ? evalStaticArrayItemRecs(argNodes[0], state, 1) || [] : srcRec ? srcRec.arrItems : [];
    if (isArgSinkDangerousForTruncatedCallee(srcRec) || srcItems.some((it) => isArgSinkDangerousForTruncatedCallee(it))) {
      violations.push('Forbidden truncated callable target sink');
    }
  }
  if (isPromiseTry && cbHasOv(0)) {
    const fwdRecs = argRecs ? argRecs.slice(1) : argNodes ? expandCallArgRecsBestEffort(argNodes.slice(1), state, 0) : [];
    if (fwdRecs.some((a) => isArgSinkDangerousForTruncatedCallee(a))) {
      violations.push('Forbidden truncated callable target sink');
    }
  }
  if (isJsonStr && cbHasOv(1) && isArgSinkDangerousForTruncatedCallee(recAt(0))) {
    violations.push('Forbidden truncated callable target sink');
  }
  if (isJsonParse && cbHasOv(1)) {
    const rawRec = recAt(0);
    const parsedRec = rawRec ? evalJsonParseRec([rawRec], state) : null;
    if (isArgSinkDangerousForTruncatedCallee(rawRec) || isArgSinkDangerousForTruncatedCallee(parsedRec)) {
      violations.push('Forbidden truncated callable target sink');
    }
  }
}

function checkMetaCallbackOverflowInvocations(rawCallee, safeArgs, violations, state) {
  for (const bc of resolveAstBoundCalls(rawCallee, state, 1)) {
    const combinedNodes = (Array.isArray(bc.argNodes) ? bc.argNodes : []).concat(safeArgs);
    const combinedRecs = (bc.args || []).concat(expandCallArgRecsBestEffort(safeArgs, state, 1));
    if (bc.tag === SPECIAL_TAG.META_CALL || bc.tag === SPECIAL_TAG.META_APPLY) {
      if (!bc.thisNode) continue;
      const targetTags = resolveAstSpecialFnTags(bc.thisNode, state, 1);
      if (bc.tag === SPECIAL_TAG.META_APPLY) {
        const variants = extractAppliedArgNodeVariants(combinedNodes[1], state);
        if (variants) {
          for (const v of variants) {
            for (const t of targetTags) checkMetaCallbackOverflowForTag(t, combinedNodes[0], null, v, null, violations, state);
          }
        } else {
          const items = combinedNodes[1] ? evalStaticArrayItemRecs(combinedNodes[1], state, 1) : [];
          for (const t of targetTags) checkMetaCallbackOverflowForTag(t, combinedNodes[0], null, null, items || [], violations, state);
        }
      } else {
        for (const t of targetTags) checkMetaCallbackOverflowForTag(t, combinedNodes[0], null, combinedNodes.slice(1), combinedRecs.slice(1), violations, state);
      }
    } else if (bc.tag === SPECIAL_TAG.REFLECT_APPLY && combinedNodes[0]) {
      const targetTags = resolveAstSpecialFnTags(combinedNodes[0], state, 1);
      const variants = extractAppliedArgNodeVariants(combinedNodes[2], state);
      if (variants) {
        for (const v of variants) {
          for (const t of targetTags) checkMetaCallbackOverflowForTag(t, combinedNodes[1], null, v, null, violations, state);
        }
      } else {
        const items = combinedNodes[2] ? evalStaticArrayItemRecs(combinedNodes[2], state, 1) : [];
        for (const t of targetTags) checkMetaCallbackOverflowForTag(t, combinedNodes[1], null, null, items || [], violations, state);
      }
    } else {
      checkMetaCallbackOverflowForTag(bc.tag, bc.thisNode || null, bc.thisArg || null, combinedNodes, combinedRecs, violations, state);
    }
  }
  for (const callee of expandAstCandidates(rawCallee, 0, state)) {
    if (!callee || callee.type !== 'MemberExpression') continue;
    const cbProps = extractMemberPropertyCandidates(callee, state);
    const isCall = cbProps.includes('call');
    const isApply = cbProps.includes('apply');
    if (!isCall && !isApply) continue;
    const isReflect = isApply && collectObjectFlags(callee.object, state, 1).has(OBJ_FLAG.REFLECT);
    const fnNode = isReflect ? safeArgs[0] : callee.object;
    if (!fnNode) continue;
    const targetTags = resolveAstSpecialFnTags(fnNode, state, 1);
    if (targetTags.length === 0) continue;
    const thisArgNode = isReflect ? safeArgs[1] : safeArgs[0];
    if (isApply) {
      const argListNode = isReflect ? safeArgs[2] : safeArgs[1];
      const variants = extractAppliedArgNodeVariants(argListNode, state);
      if (variants) {
        for (const v of variants) {
          for (const t of targetTags) checkMetaCallbackOverflowForTag(t, thisArgNode, null, v, null, violations, state);
        }
      } else {
        const items = argListNode ? evalStaticArrayItemRecs(argListNode, state, 1) : [];
        for (const t of targetTags) checkMetaCallbackOverflowForTag(t, thisArgNode, null, null, items || [], violations, state);
      }
    } else {
      for (const t of targetTags) checkMetaCallbackOverflowForTag(t, thisArgNode, null, safeArgs.slice(1), null, violations, state);
    }
  }
}

function checkBuiltinStaticCallbackOverflow(rawCallee, directTags, safeArgs, violations, state) {
  checkMetaCallbackOverflowInvocations(rawCallee, safeArgs, violations, state);
  const hasTag = (t) => directTags.includes(t);
  let isArrayFrom = hasTag(SPECIAL_TAG.ARRAY_FROM) || hasTag(SPECIAL_TAG.ARRAY_FROM_ASYNC);
  let isJsonStringify = hasTag(SPECIAL_TAG.JSON_STRINGIFY);
  let isJsonParse = hasTag(SPECIAL_TAG.JSON_PARSE);
  let isPromiseTry = hasTag(SPECIAL_TAG.PROMISE_TRY);
  let isGroupBy = hasTag(SPECIAL_TAG.OBJECT_GROUP_BY) || hasTag(SPECIAL_TAG.MAP_GROUP_BY);
  for (const callee of expandAstCandidates(rawCallee, 0, state)) {
    if (callee.type !== 'MemberExpression') continue;
    const cbProps = extractMemberPropertyCandidates(callee, state);
    checkMetaReplaceCallbackOverflow(callee, cbProps, safeArgs, violations, state);
    if (checkCollectionCallbackCallableOverflow(callee, cbProps, safeArgs, violations, state)) continue;
    const objFlags = collectObjectFlags(callee.object, state, 1);
    if ((cbProps.includes('from') || cbProps.includes('fromAsync')) && objFlags.has(OBJ_FLAG.ARRAY)) isArrayFrom = true;
    if (cbProps.includes('groupBy') && (objFlags.has(OBJ_FLAG.OBJECT) || objFlags.has(OBJ_FLAG.MAP_CTOR))) isGroupBy = true;
    if (cbProps.includes('stringify') && objFlags.has(OBJ_FLAG.JSON)) isJsonStringify = true;
    if (cbProps.includes('parse') && objFlags.has(OBJ_FLAG.JSON)) isJsonParse = true;
    if (cbProps.includes('try') && objFlags.has(OBJ_FLAG.PROMISE_CTOR)) isPromiseTry = true;
  }
  if ((isArrayFrom || isGroupBy) && safeArgs.length >= 2 && hasCallableOverflowTarget(safeArgs[1], state)) {
    const srcRec = extractAstRhsRec(safeArgs[0], state, 1);
    const srcItems = evalStaticArrayItemRecs(safeArgs[0], state, 1) || [];
    if (isArgSinkDangerousForTruncatedCallee(srcRec) || srcItems.some((it) => isArgSinkDangerousForTruncatedCallee(it))) {
      violations.push('Forbidden truncated callable target sink');
    }
  }
  if (isPromiseTry && safeArgs.length >= 2 && hasCallableOverflowTarget(safeArgs[0], state)) {
    const fwdRecs = expandCallArgRecsBestEffort(safeArgs.slice(1), state, 0);
    if (fwdRecs.some((a) => isArgSinkDangerousForTruncatedCallee(a))) {
      violations.push('Forbidden truncated callable target sink');
    }
  }
  if (isJsonStringify && safeArgs.length >= 2 && hasCallableOverflowTarget(safeArgs[1], state)) {
    if (isArgSinkDangerousForTruncatedCallee(extractAstRhsRec(safeArgs[0], state, 1))) {
      violations.push('Forbidden truncated callable target sink');
    }
  }
  if (isJsonParse && safeArgs.length >= 2 && hasCallableOverflowTarget(safeArgs[1], state)) {
    const rawRec = extractAstRhsRec(safeArgs[0], state, 1);
    const parsedRec = evalJsonParseRec([rawRec], state);
    if (isArgSinkDangerousForTruncatedCallee(rawRec) || isArgSinkDangerousForTruncatedCallee(parsedRec)) {
      violations.push('Forbidden truncated callable target sink');
    }
  }
}

function checkAstCallNode(node, violations, state) {
  const rootState = getRootEvalState(state);
  const prevOverflow = rootState ? rootState.foldOverflow : false;
  if (rootState) rootState.foldOverflow = false;
  try {
    const rawCallee = node.callee;
    const safeArgs = Array.isArray(node.arguments) ? node.arguments : [];
    const wasSequence = Boolean(
      rawCallee &&
        (rawCallee.type === 'SequenceExpression' ||
          (rawCallee.type === 'ChainExpression' && rawCallee.expression && rawCallee.expression.type === 'SequenceExpression'))
    );
    for (const callee of expandAstCandidates(rawCallee, 0, state)) {
      checkCallCalleeCandidate(callee, node, safeArgs, wasSequence, violations, state);
    }
    const directTags = resolveAstSpecialFnTags(rawCallee, state);
    checkBuiltinStaticCallbackOverflow(rawCallee, directTags, safeArgs, violations, state);
    if (hasCallableOverflowTarget(rawCallee, state) && safeArgs.length > 0) {
      const ovArgs = expandCallArgRecsBestEffort(safeArgs, state, 0);
      if (ovArgs.some((a) => isArgSinkDangerousForTruncatedCallee(a))) {
        violations.push('Forbidden truncated callable target sink');
      }
    }
    const boundCalls = resolveAstBoundCalls(rawCallee, state);
    const methodNames = getCalleeMethodCandidates(rawCallee, state).filter(isPotentialSinkMethodName);
    if (directTags.length === 0 && boundCalls.length === 0 && methodNames.length === 0) return;

    const argRecs = expandCallArgRecsBestEffort(safeArgs, state, 0);
    for (const tag of directTags) checkSpecialTagCall(tag, argRecs, safeArgs, violations, 'indirect', state);
    for (const bc of boundCalls) invokeBoundCallSink(bc, argRecs, violations, 'bound indirect', state);
    for (const name of methodNames) {
      checkAstTimerArgRecs(name, argRecs, safeArgs[0] || null, violations, state);
      checkAstDomOrObjArgRecs(name, argRecs, safeArgs, violations, state, rawCallee);
      if (name === 'open') checkDangerousUriArg('open', argRecs[0] || null, violations, state);
    }
  } finally {
    if (rootState) rootState.foldOverflow = prevOverflow || Boolean(rootState.foldOverflow);
  }
}

function buildTaggedTemplateArgRecs(quasi, state) {
  const firstRec = createEmptyRec();
  const staticVals = evalStaticStringCandidates(quasi, state);
  for (const s of staticVals) firstRec.constVals.add(s);
  if (quasi && Array.isArray(quasi.quasis)) {
    const cookedList = quasi.quasis.map((q) => String((q.value && (q.value.cooked || q.value.raw)) || ''));
    for (const s of cookedList) firstRec.arrItems.push(makeStringRec(s));
    if (firstRec.constVals.size === 0 && cookedList.length > 0 && cookedList[0]) {
      firstRec.constVals.add(cookedList.join(','));
    }
  }
  const exprRecs =
    quasi && Array.isArray(quasi.expressions) ? quasi.expressions.map((e) => extractAstRhsRec(e, state)) : [];
  return [firstRec, ...exprRecs];
}

function checkTaggedTemplateTag(tag, argRecs, violations, labelPrefix, state) {
  if (tag.startsWith(TAG_PREFIX.TIMER)) {
    violations.push(`Forbidden string timer sink: ${tag.slice(TAG_PREFIX.TIMER.length)}`);
    return;
  }
  checkSpecialTagCall(tag, argRecs, null, violations, labelPrefix, state);
}

function checkAstTaggedTemplate(node, violations, state) {
  const rootState = getRootEvalState(state);
  const prevOverflow = rootState ? rootState.foldOverflow : false;
  if (rootState) rootState.foldOverflow = false;
  try {
    for (const c of expandAstCandidates(node.tag, 0, state)) {
      if (c.type === 'MemberExpression' && extractMemberPropertyCandidates(c, state).includes('constructor')) {
        violations.push('Forbidden tagged template constructor sink');
        return;
      }
    }
    const synthArgRecs = buildTaggedTemplateArgRecs(node.quasi, state);
    if (hasCallableOverflowTarget(node.tag, state) && synthArgRecs.some((a) => isArgSinkDangerousForTruncatedCallee(a))) {
      violations.push('Forbidden truncated callable target sink');
    }
    for (const tag of resolveAstSpecialFnTags(node.tag, state)) {
      checkTaggedTemplateTag(tag, synthArgRecs, violations, 'tagged template', state);
    }
    for (const bc of resolveAstBoundCalls(node.tag, state)) {
      invokeBoundCallSink(bc, synthArgRecs, violations, 'bound tagged template', state, 0, { isTaggedTemplate: true });
    }
    const firstRec = synthArgRecs[0];
    const hasStr = firstRec.constVals.size > 0;
    for (const tagName of getCalleeMethodCandidates(node.tag, state)) {
      checkIndirectTargetName(tagName, violations, 'tagged template');
      if (TIMER_CALL_NAMES.has(tagName)) violations.push(`Forbidden string timer sink: ${tagName}`);
      if (tagName === 'open') checkDangerousUriArg('open', firstRec, violations, state);
      if (hasStr) checkAstDomOrObjArgRecs(tagName, [firstRec, firstRec], null, violations, state);
    }
  } finally {
    if (rootState) rootState.foldOverflow = prevOverflow || Boolean(rootState.foldOverflow);
  }
}

function checkPatternPropKeyName(keyName, isReflectTarget, violations) {
  if (isForbiddenSinkName(keyName)) violations.push(`Forbidden destructuring dynamic code sink: ${keyName}`);
  else if (isReflectTarget && REFLECT_DANGEROUS_METHODS.has(keyName)) violations.push(`Forbidden Reflect destructuring sink: ${keyName}`);
}

function checkAstObjectPattern(node, violations, { isReflectTarget = false, isPrivilegedTarget = false, state = null } = {}) {
  const rootState = getRootEvalState(state);
  for (const prop of node.properties || []) {
    if (!prop || prop.type !== 'Property') continue;
    const prevPropOverflow = rootState ? rootState.foldOverflow : false;
    if (prop.computed && rootState) rootState.foldOverflow = false;
    const keys = extractPatternPropKeys(prop, state);
    for (const keyName of keys) checkPatternPropKeyName(keyName, isReflectTarget, violations);
    const localPropOverflow = Boolean(prop.computed && rootState && rootState.foldOverflow);
    if (localPropOverflow) {
      violations.push('Forbidden truncated destructuring dynamic code sink');
    } else if (prop.computed && isPrivilegedTarget) {
      const keyRec = extractAstRhsRec(prop.key, state, 1);
      if (keys.length === 0 || (keyRec && (keyRec.flags.has(OBJ_FLAG.NON_EXACT_STRING) || keyRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW)))) {
        violations.push('Forbidden unresolved destructuring dynamic code sink');
      }
    }
    if (prop.computed && rootState) rootState.foldOverflow = prevPropOverflow || localPropOverflow;
  }
}

function markAllNestedObjectPatterns(pattern, reflectPatterns, depth = 0) {
  if (!pattern || typeof pattern !== 'object' || depth > 16) return;
  if (pattern.type === 'ObjectPattern') {
    reflectPatterns.add(pattern);
    for (const prop of pattern.properties || []) {
      if (prop && prop.type === 'Property') markAllNestedObjectPatterns(prop.value, reflectPatterns, depth + 1);
    }
  } else if (pattern.type === 'ArrayPattern') {
    for (const el of pattern.elements || []) markAllNestedObjectPatterns(el, reflectPatterns, depth + 1);
  } else if (pattern.type === 'AssignmentPattern') {
    markAllNestedObjectPatterns(pattern.left, reflectPatterns, depth + 1);
  }
}

function markReflectObjectPattern(lhs, rhsRec, state, reflectPatterns, privilegedPatterns, depth) {
  for (const lp of lhs.properties || []) {
    if (lp && lp.type === 'Property') {
      markReflectPatternsFromRec(
        lp.value,
        buildSpecialDestructRec(extractPatternPropKeys(lp, state), rhsRec, state),
        state,
        reflectPatterns,
        privilegedPatterns,
        depth + 1
      );
    }
  }
}

function markReflectPatternsFromRec(lhs, rhsRec, state, reflectPatterns, privilegedPatterns = null, depth = 0) {
  if (!lhs || !rhsRec || depth > 16) return;
  if (privilegedPatterns && lhs.type === 'ObjectPattern' && isPrivilegedComputedReceiverFlags(rhsRec.flags)) {
    privilegedPatterns.add(lhs);
  }
  if (rhsRec.flags.has(OBJ_FLAG.REFLECT)) {
    markAllNestedObjectPatterns(lhs, reflectPatterns, depth);
  } else if (lhs.type === 'AssignmentPattern') {
    markReflectPatternsFromRec(lhs.left, rhsRec, state, reflectPatterns, privilegedPatterns, depth + 1);
  } else if (lhs.type === 'ObjectPattern') {
    markReflectObjectPattern(lhs, rhsRec, state, reflectPatterns, privilegedPatterns, depth);
  } else if (lhs.type === 'ArrayPattern') {
    const len = Math.min((lhs.elements || []).length, rhsRec.arrItems.length);
    for (let i = 0; i < len; i += 1) {
      markReflectPatternsFromRec(lhs.elements[i], rhsRec.arrItems[i], state, reflectPatterns, privilegedPatterns, depth + 1);
    }
  }
}

// ============================================================================
// 6. Fixed-Point Scope Summary Builder & Unified Sink Analyzer
// ============================================================================

function isNonValueIdentPosition(parent, parentKey) {
  if (!parent) return false;
  if (parent.type === 'MemberExpression' && parentKey === 'property' && !parent.computed) return true;
  if (parent.type === 'Property' && parentKey === 'key' && !parent.computed && !parent.shorthand) return true;
  if ((parent.type === 'MethodDefinition' || parent.type === 'PropertyDefinition') && parentKey === 'key' && !parent.computed) {
    return true;
  }
  return parent.type === 'LabeledStatement' && parentKey === 'label';
}

function isAstConditionalChild(node, key) {
  if (!node) return false;
  switch (node.type) {
    case 'IfStatement':
    case 'ConditionalExpression':
      return key === 'consequent' || key === 'alternate';
    case 'LogicalExpression':
    case 'AssignmentPattern':
      return key === 'right';
    case 'SwitchCase':
      return key === 'consequent';
    case 'WhileStatement':
    case 'DoWhileStatement':
      return key === 'body' || key === 'test';
    case 'ForStatement':
      return key === 'test' || key === 'update' || key === 'body';
    case 'ForInStatement':
    case 'ForOfStatement':
    case 'CatchClause':
    case 'LabeledStatement':
      return key === 'body';
    case 'TryStatement':
      return key === 'block';
    default:
      return false;
  }
}

let nextAstScopeInfoId = 1;

function createAstScopeInfo(node, parent, kind) {
  return {
    id: nextAstScopeInfoId++,
    node,
    parent,
    kind,
    declared: new Set(),
    bindings: new Map(),
    closureMutated: new Set(),
    loopAssigned: new Map(),
    loopAssignedOwners: new Map(),
    paramArgs: new Map(),
    fnNodesByName: new Map(),
    overflowedFnNames: new Set(),
    localExportOrigins: new Map(),
    byteArrayAliases: new Map(),
    containerAliases: new Map(),
  };
}

function crossesFunctionBoundary(curScope, ownerScope) {
  let s = curScope;
  while (s && s !== ownerScope) {
    if (s.kind === SCOPE_KIND.FUNCTION || s.kind === SCOPE_KIND.DEFERRED) return true;
    s = s.parent;
  }
  return false;
}

function findOwnerScopeInfo(curScope, name, programScope) {
  let s = curScope;
  while (s) {
    if (s.declared.has(name)) return s;
    s = s.parent;
  }
  return programScope;
}

function isStrictDescendantScope(candidate, ancestor) {
  let s = candidate ? candidate.parent : null;
  while (s) {
    if (s === ancestor) return true;
    s = s.parent;
  }
  return false;
}

function findNearestVarScope(curScope, programScope) {
  let s = curScope;
  while (s) {
    if (isVarBoundaryKind(s.kind)) return s;
    s = s.parent;
  }
  return programScope;
}

function lookupVisibleFnNodes(curScope, name) {
  let s = curScope;
  while (s) {
    if (s.fnNodesByName.has(name)) return s.fnNodesByName.get(name);
    if (s.declared.has(name)) return [];
    s = s.parent;
  }
  return [];
}

function isFnNameOverflowedInScope(curScope, name) {
  let s = curScope;
  while (s) {
    if (s.overflowedFnNames && s.overflowedFnNames.has(name)) return true;
    if (s.fnNodesByName.has(name) || s.declared.has(name)) return false;
    s = s.parent;
  }
  return false;
}

const MAX_HOISTED_FN_NODES_PER_NAME = 8;

function computeSingleUseLocalFns(ast) {
  const byName = new Map();
  const declNodes = new Set();
  const collectDecls = (node, depth) => {
    if (!node || typeof node !== 'object' || depth > 64) return;
    if (Array.isArray(node)) {
      for (const item of node) collectDecls(item, depth + 1);
      return;
    }
    if (node.type === 'FunctionDeclaration' && node.id && node.id.type === 'Identifier') {
      const name = node.id.name;
      declNodes.add(node.id);
      if (byName.has(name)) {
        const entry = byName.get(name);
        entry.disqualified = true;
      } else {
        byName.set(name, { fnNode: node, callCount: 0, disqualified: Boolean(node.async || node.generator) });
      }
    }
    for (const key of Object.keys(node)) {
      if (!NON_VALUE_SKIP_KEYS.has(key)) collectDecls(node[key], depth + 1);
    }
  };
  collectDecls(ast, 0);
  if (byName.size === 0) return new Set();
  const walkRefs = (node, parent, parentKey, inLoop, enclosingFn, depth) => {
    if (!node || typeof node !== 'object' || depth > 64) return;
    if (Array.isArray(node)) {
      for (const item of node) walkRefs(item, parent, parentKey, inLoop, enclosingFn, depth + 1);
      return;
    }
    if (node.type === 'Identifier' && !declNodes.has(node) && byName.has(node.name)) {
      const isPropName =
        parent &&
        ((parent.type === 'MemberExpression' && parentKey === 'property' && !parent.computed) ||
          (parent.type === 'Property' && parentKey === 'key' && !parent.computed) ||
          (parent.type === 'MethodDefinition' && parentKey === 'key' && !parent.computed));
      if (!isPropName) {
        const entry = byName.get(node.name);
        const isDirectCall = Boolean(parent && parent.type === 'CallExpression' && parentKey === 'callee');
        if (!isDirectCall || inLoop || enclosingFn !== null) {
          entry.disqualified = true;
        } else {
          entry.callCount += 1;
          if (entry.callCount > 1) entry.disqualified = true;
        }
      }
    }
    const nextInLoop = inLoop || LOOP_OR_LABELED_STMT_TYPES.has(node.type);
    const nextFn = node.type === 'FunctionDeclaration' ? node : enclosingFn;
    for (const key of Object.keys(node)) {
      if (!NON_VALUE_SKIP_KEYS.has(key)) walkRefs(node[key], node, key, nextInLoop, nextFn, depth + 1);
    }
  };
  walkRefs(ast, null, null, false, null, 0);
  const out = new Set();
  for (const entry of byName.values()) {
    if (!entry.disqualified && entry.callCount <= 1) out.add(entry.fnNode);
  }
  return out;
}

class AstScopeSummaryBuilder {
  constructor(ast, {
    scopeByNode = null,
    deferredChannels = null,
    bundleCtx = null,
    moduleKey = null,
    prunedSubtrees = null,
    programParentScope = null,
  } = {}) {
    this.ast = ast;
    this.scopeByNode = scopeByNode || new Map();
    this.programScope = createAstScopeInfo(ast, programParentScope, SCOPE_KIND.PROGRAM);
    this.scopeByNode.set(ast, this.programScope);
    this.deferredChannels = deferredChannels || new Map();
    this.bundleCtx = bundleCtx || null;
    this.moduleKey = moduleKey || null;
    this.prunedSubtrees = prunedSubtrees || null;
    this.roundMutated = false;
    this.mutatedLoops = new Set();
    this.mutatedFnScopes = new Set();
    this.mutatedBindings = new Map();
    this.idempotentPushSlots = new WeakMap();
    this.singleUseLocalFns = computeSingleUseLocalFns(this.ast);
    this.fnThrownRecs = bundleCtx && bundleCtx.fnThrownRecs ? bundleCtx.fnThrownRecs : new WeakMap();
    this.fnHasThrowCache = new WeakMap();
    this.fnNodeStack = [];
    this.catchStack = [];
    this.branchDepth = 0;
  }

  registerFnName(scope, name, fnNode) {
    if (!scope || !name || !fnNode) return;
    let list = scope.fnNodesByName.get(name);
    if (!list) {
      list = [];
      scope.fnNodesByName.set(name, list);
    }
    if (!list.includes(fnNode)) {
      if (list.length < MAX_HOISTED_FN_NODES_PER_NAME) list.push(fnNode);
      else scope.overflowedFnNames.add(name);
    }
  }

  createFunctionScope(node, curScope) {
    if (node.type === 'FunctionDeclaration' && node.id && node.id.type === 'Identifier') {
      curScope.declared.add(node.id.name);
      this.registerFnName(curScope, node.id.name, node);
      const fnRec = createEmptyRec();
      fnRec.fnNodes.push(node);
      if (curScope.overflowedFnNames.has(node.id.name)) {
        fnRec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
        fnRec.flags.add(OBJ_FLAG.CALLABLE_OVERFLOW);
      }
      setPropOnTargetRec(fnRec, 'name', makeStringRec(node.id.name));
      mergeRecIntoMap(curScope.bindings, node.id.name, fnRec);
      const varScope = findNearestVarScope(curScope, this.programScope);
      if (varScope && varScope !== curScope) {
        this.registerFnName(varScope, node.id.name, node);
        const hoistedRec = cloneRec(fnRec, 0);
        if (varScope.overflowedFnNames.has(node.id.name)) {
          hoistedRec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
          hoistedRec.flags.add(OBJ_FLAG.CALLABLE_OVERFLOW);
        }
        mergeRecIntoMap(varScope.bindings, node.id.name, hoistedRec);
      }
    }
    const fnScope = createAstScopeInfo(node, curScope, SCOPE_KIND.FUNCTION);
    this.scopeByNode.set(node, fnScope);
    if (node.type !== 'FunctionDeclaration' && node.id && node.id.type === 'Identifier') {
      fnScope.declared.add(node.id.name);
    }
    for (const param of node.params || []) {
      for (const name of collectPatternBindingNames(param)) fnScope.declared.add(name);
    }
    return fnScope;
  }

  createChildScopeIfNeeded(node, curScope) {
    if (AST_FUNCTION_TYPES.has(node.type)) return this.createFunctionScope(node, curScope);
    if (node.type === 'CatchClause') {
      const catchScope = createAstScopeInfo(node, curScope, SCOPE_KIND.CATCH);
      this.scopeByNode.set(node, catchScope);
      if (node.param) {
        for (const name of collectPatternBindingNames(node.param)) catchScope.declared.add(name);
      }
      return catchScope;
    }
    if (node.type === 'StaticBlock' || AST_BLOCK_SCOPE_TYPES.has(node.type)) {
      const scope = createAstScopeInfo(node, curScope, node.type === 'StaticBlock' ? SCOPE_KIND.STATIC_BLOCK : SCOPE_KIND.BLOCK);
      this.scopeByNode.set(node, scope);
      return scope;
    }
    if (node.type === 'WhileStatement' || node.type === 'DoWhileStatement') {
      const lpScope = createAstScopeInfo(node, curScope, SCOPE_KIND.LOOP);
      this.scopeByNode.set(node, lpScope);
      return lpScope;
    }
    return curScope;
  }

  registerDeclaratorFnInit(targetScope, declarator) {
    if (declarator.id.type !== 'Identifier' || !declarator.init) return;
    for (const fnCand of expandAstCandidates(declarator.init, 0, null)) {
      if (AST_FUNCTION_TYPES.has(fnCand.type)) this.registerFnName(targetScope, declarator.id.name, fnCand);
    }
  }

  registerVarDeclNames(node, nextScope) {
    const targetScope = node.kind === 'var' ? findNearestVarScope(nextScope, this.programScope) : nextScope;
    for (const d of node.declarations || []) {
      if (!d || !d.id) continue;
      for (const name of collectPatternBindingNames(d.id)) targetScope.declared.add(name);
      this.registerDeclaratorFnInit(targetScope, d);
    }
  }

  collectDecls(node, curScope) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const item of node) this.collectDecls(item, curScope);
      return;
    }
    if (this.prunedSubtrees && this.prunedSubtrees.has(node)) return;
    if (this.bundleCtx && this.bundleCtx.astNodeBudget) {
      this.bundleCtx.astNodeBudget.count += 1;
      if (this.bundleCtx.astNodeBudget.count > MAX_BUNDLE_AST_NODES) {
        this.bundleCtx.astNodeBudget.exceeded = true;
        return;
      }
    }
    if (this.bundleCtx && this.bundleCtx.nodeOwnerModule && this.moduleKey) {
      this.bundleCtx.nodeOwnerModule.set(node, this.moduleKey);
    }
    if (this.bundleCtx && hasProtoMutationIndicator(node)) {
      this.bundleCtx.hasSetPrototypeOf = true;
    }
    if (node.type === 'PropertyDefinition' && node.value) {
      this.collectDecls(node.key, curScope);
      const fieldScope = createAstScopeInfo(node, curScope, SCOPE_KIND.DEFERRED);
      this.scopeByNode.set(node, fieldScope);
      this.collectDecls(node.value, fieldScope);
      return;
    }
    if (node.type === 'ClassDeclaration' || node.type === 'ClassExpression') {
      if (node.type === 'ClassDeclaration' && node.id && node.id.type === 'Identifier') {
        curScope.declared.add(node.id.name);
      }
      if (node.superClass) this.collectDecls(node.superClass, curScope);
      const classScope = createAstScopeInfo(node, curScope, SCOPE_KIND.CLASS);
      this.scopeByNode.set(node, classScope);
      if (node.type === 'ClassExpression' && node.id && node.id.type === 'Identifier') {
        classScope.declared.add(node.id.name);
      }
      if (node.body) this.collectDecls(node.body, classScope);
      return;
    }
    const nextScope = this.createChildScopeIfNeeded(node, curScope);
    if (node.type === 'VariableDeclaration') this.registerVarDeclNames(node, nextScope);
    for (const key of Object.keys(node)) {
      if (!NON_VALUE_SKIP_KEYS.has(key)) this.collectDecls(node[key], nextScope);
    }
  }

  seedHoistedFunctionBindings(scopeInfo, passState) {
    if (!scopeInfo || !scopeInfo.fnNodesByName) return;
    for (const [fnName, fnNodes] of scopeInfo.fnNodesByName.entries()) {
      const fnRec = createEmptyRec();
      for (const fnNode of fnNodes) fnRec.fnNodes.push(fnNode);
      if (scopeInfo.overflowedFnNames && scopeInfo.overflowedFnNames.has(fnName)) {
        fnRec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
        fnRec.flags.add(OBJ_FLAG.CALLABLE_OVERFLOW);
      }
      setPropOnTargetRec(fnRec, 'name', makeStringRec(fnName));
      applyBindingRec(fnName, fnRec, passState, true);
    }
  }

  syncClosureMutatedToPass(scopeInfo, passState) {
    let s = scopeInfo;
    while (s) {
      if (s.closureMutated && s.closureMutated.size > 0) {
        for (const name of s.closureMutated) {
          if (s.bindings.has(name)) applyBindingRec(name, s.bindings.get(name), passState, true);
        }
      }
      s = s.parent;
    }
  }

  enterPassScope(scopeInfo, passState) {
    const frame = createScopeFrame(scopeInfo.kind);
    frame.prevEvalScopeInfo = passState.evalScopeInfo || null;
    frame.prevThisRec = passState.thisRec || null;
    passState.evalScopeInfo = scopeInfo;
    if (scopeInfo.kind === SCOPE_KIND.FUNCTION || scopeInfo.kind === SCOPE_KIND.DEFERRED) {
      injectOuterLexicalBindings(frame, scopeInfo, passState);
    }
    if (
      scopeInfo.kind === SCOPE_KIND.DEFERRED ||
      scopeInfo.kind === SCOPE_KIND.STATIC_BLOCK ||
      (scopeInfo.kind === SCOPE_KIND.FUNCTION &&
        scopeInfo.node &&
        scopeInfo.node.type !== 'ArrowFunctionExpression' &&
        !(scopeInfo.parent && scopeInfo.parent.kind === SCOPE_KIND.CLASS))
    ) {
      passState.thisRec = null;
    }
    for (const declName of scopeInfo.declared) declareLocalInFrame(frame, declName, passState, { clearNow: true });
    this.seedHoistedFunctionBindings(scopeInfo, passState);
    for (const [pName, pRec] of scopeInfo.paramArgs.entries()) applyBindingRec(pName, pRec, passState, true);
    if (scopeInfo.loopAssigned && scopeInfo.loopAssigned.size > 0) {
      for (const [lName, lRec] of scopeInfo.loopAssigned.entries()) applyBindingRec(lName, lRec, passState, true);
    }
    if (frame.prevEvalScopeInfo !== passState.evalScopeInfo || frame.prevThisRec !== passState.thisRec) {
      bumpEvalMemoEpoch(passState);
    }
    return frame;
  }

  exitPassScope(frame, passState) {
    const scopeChanged = frame.prevEvalScopeInfo !== passState.evalScopeInfo || frame.prevThisRec !== passState.thisRec;
    restoreScopeFrame(frame, passState);
    passState.evalScopeInfo = frame.prevEvalScopeInfo || null;
    passState.thisRec = frame.prevThisRec || null;
    if (scopeChanged) bumpEvalMemoEpoch(passState);
  }

  applyFixedPointWidening(existing, incoming, fpRound, depth = 0) {
    if (!existing || !incoming || fpRound < 2 || depth > 4) return incoming;
    const hadStrings = existing.constVals.size > 0 || existing.prefixVals.size > 0;
    const hadArray = existing.arrItems.length > 0;
    const growsStrings =
      hadStrings &&
      (Array.from(incoming.constVals).some((s) => !existing.constVals.has(s)) ||
        Array.from(incoming.prefixVals).some((p) => !existing.prefixVals.has(p)));
    const growsArray = hadArray && incoming.arrItems.length > existing.arrItems.length;
    const growsNumbers =
      existing.numVals.size >= 4 &&
      Array.from(incoming.numVals).some((n) => !existing.numVals.has(n));

    let widenedPropMap = null;
    if (existing.objProps.size > 0 && incoming.objProps.size > 0) {
      for (const [k, incChild] of incoming.objProps.entries()) {
        const extChild = existing.objProps.get(k);
        if (!extChild) continue;
        const wChild = this.applyFixedPointWidening(extChild, incChild, fpRound, depth + 1);
        if (wChild !== incChild) {
          if (!widenedPropMap) widenedPropMap = new Map();
          widenedPropMap.set(k, wChild);
        }
      }
    }

    if (!growsStrings && !growsArray && !growsNumbers && !widenedPropMap) return incoming;
    const widened = cloneRec(incoming, 0);
    if (widenedPropMap) {
      for (const [k, wChild] of widenedPropMap.entries()) {
        widened.objProps.set(k, wChild);
      }
    }
    if (growsNumbers) {
      widened.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
      if (fpRound >= 3 && existing.flags.has(OBJ_FLAG.FOLD_OVERFLOW)) {
        for (const n of Array.from(widened.numVals)) {
          if (!existing.numVals.has(n)) widened.numVals.delete(n);
        }
      }
    }
    if (growsStrings || growsArray) {
      const onlyBenignConstOverflow =
        growsStrings &&
        !growsArray &&
        existing.constVals.size >= MAX_CONST_CANDIDATES &&
        !existing.flags.has(OBJ_FLAG.FOLD_OVERFLOW) &&
        !incoming.flags.has(OBJ_FLAG.FOLD_OVERFLOW) &&
        Array.from(incoming.prefixVals).every((p) => existing.prefixVals.has(p)) &&
        Array.from(incoming.constVals).every((s) => existing.constVals.has(s) || isBenignOverflowDropString(s));
      const hasStaticPayload =
        (!onlyBenignConstOverflow && growsStrings) ||
        hasTrackedStaticPayloadInRec(existing) ||
        hasTrackedStaticPayloadInRec(incoming);
      widened.flags.add(OBJ_FLAG.NON_EXACT_STRING);
      if (onlyBenignConstOverflow) widened.flags.add(OBJ_FLAG.HAS_UNRESOLVED_VALUE);
      else if (hasStaticPayload) widened.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
      const isSafeTupleSlot0 = Boolean(
        growsArray &&
          hasStaticPayload &&
          !existing.flags.has(OBJ_FLAG.CALLABLE_OVERFLOW) &&
          !incoming.flags.has(OBJ_FLAG.CALLABLE_OVERFLOW) &&
          !existing.flags.has(OBJ_FLAG.HAS_UNRESOLVED_VALUE) &&
          !incoming.flags.has(OBJ_FLAG.HAS_UNRESOLVED_VALUE) &&
          (!existing.arrOverflow || existing[SAFE_TUPLE_SLOT0_SYM]) &&
          !incoming.arrOverflow &&
          existing.arrItems.length > 0 &&
          incoming.arrItems.length <= MAX_ARR_ITEMS &&
          existing.arrItems.every(isCleanBenignTupleSlot0Item) &&
          incoming.arrItems.every(isCleanBenignTupleSlot0Item) &&
          (!existing.flags.has(OBJ_FLAG.FOLD_OVERFLOW) || existing[SAFE_TUPLE_SLOT0_SYM]) &&
          (!incoming.flags.has(OBJ_FLAG.FOLD_OVERFLOW) || incoming[SAFE_TUPLE_SLOT0_SYM])
      );
      if (isSafeTupleSlot0) widened[SAFE_TUPLE_SLOT0_SYM] = true;
      const alreadyWidened =
        fpRound >= 3 &&
        existing.flags.has(OBJ_FLAG.NON_EXACT_STRING) &&
        (!hasStaticPayload || existing.flags.has(OBJ_FLAG.FOLD_OVERFLOW));
      if (alreadyWidened) {
        if (growsStrings) {
          for (const s of Array.from(widened.constVals)) {
            if (!existing.constVals.has(s) && !isSinkRelevantConstString(s)) widened.constVals.delete(s);
          }
          for (const p of Array.from(widened.prefixVals)) {
            if (!existing.prefixVals.has(p) && !isSinkRelevantConstString(p)) widened.prefixVals.delete(p);
          }
        }
        if (growsArray) {
          for (let i = existing.arrItems.length; i < widened.arrItems.length; i += 1) {
            mergeIntoOverflowSlot(widened, OVERFLOW_SLOT.ARR, widened.arrItems[i], 0);
          }
          widened.arrItems = widened.arrItems.slice(0, existing.arrItems.length);
          if (!widened.arrOverflow) widened.arrOverflow = createEmptyRec();
          widened.arrOverflow.flags.add(OBJ_FLAG.NON_EXACT_STRING);
          if (hasStaticPayload) widened.arrOverflow.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
          if (isSafeTupleSlot0) widened.arrOverflow[SAFE_TUPLE_SLOT0_SYM] = true;
          const prevOv = existing.arrOverflow;
          for (const s of Array.from(widened.arrOverflow.constVals)) {
            if (!(prevOv && prevOv.constVals.has(s)) && !isSinkRelevantConstString(s)) {
              widened.arrOverflow.constVals.delete(s);
            }
          }
          for (const p of Array.from(widened.arrOverflow.prefixVals)) {
            if (!(prevOv && prevOv.prefixVals.has(p)) && !isSinkRelevantConstString(p)) {
              widened.arrOverflow.prefixVals.delete(p);
            }
          }
        }
      }
    }
    return widened;
  }

  trackMutatedBinding(owner, name) {
    let names = this.mutatedBindings.get(owner);
    if (!names) {
      names = new Set();
      this.mutatedBindings.set(owner, names);
    }
    names.add(name);
  }

  recordBinding(curScope, name, rec, passState, loopStack, forcePreserve = false) {
    if (name) {
      const owner = findOwnerScopeInfo(curScope, name, this.programScope);
      if (owner && owner !== curScope && crossesFunctionBoundary(curScope, owner)) {
        owner.closureMutated.add(name);
      }
      const fpRound = passState && typeof passState.fpRound === 'number' ? passState.fpRound : 0;
      const effectiveRec = this.applyFixedPointWidening(owner.bindings.get(name), rec, fpRound);
      if (mergeRecIntoMap(owner.bindings, name, effectiveRec)) {
        this.roundMutated = true;
        if (owner === this.programScope || (owner && owner.closureMutated && owner.closureMutated.has(name))) {
          this.roundSharedBindingMutated = true;
        }
        this.trackMutatedBinding(owner, name);
        const ownerMod = this.bundleCtx && this.bundleCtx.nodeOwnerModule ? this.bundleCtx.nodeOwnerModule.get(owner.node) : null;
        if (ownerMod && this.moduleKey && ownerMod !== this.moduleKey && this.bundleCtx.onBundleMutation) {
          this.bundleCtx.onBundleMutation(ownerMod);
        }
      }
      const isClosureMutated = Boolean(owner && owner.closureMutated && owner.closureMutated.has(name));
      const preserveInPass = forcePreserve || this.branchDepth > 0 || loopStack.length > 0 || isClosureMutated;
      applyBindingRec(name, effectiveRec, passState, preserveInPass);
      for (const loopInfo of loopStack) {
        if (!isStrictDescendantScope(owner, loopInfo)) {
          loopInfo.loopAssignedOwners.set(name, owner);
          if (mergeRecIntoMap(loopInfo.loopAssigned, name, effectiveRec)) {
            this.roundMutated = true;
            this.mutatedLoops.add(loopInfo);
          }
        }
      }
    }
  }

  bindFnParamArgs(fnNode, argRecs, passState) {
    const fnScope = this.scopeByNode.get(fnNode);
    if (!fnScope || !Array.isArray(fnNode.params)) return;
    const ownerMod = this.bundleCtx && this.bundleCtx.nodeOwnerModule ? this.bundleCtx.nodeOwnerModule.get(fnNode) : null;
    const emit = (name, rec) => {
      if (mergeRecIntoMap(fnScope.paramArgs, name, rec)) {
        this.roundMutated = true;
        this.mutatedFnScopes.add(fnScope);
        if (ownerMod && this.moduleKey && ownerMod !== this.moduleKey && this.bundleCtx.onBundleMutation) {
          this.bundleCtx.onBundleMutation(ownerMod, true);
        }
      }
    };
    for (let p = 0; p < fnNode.params.length; p += 1) {
      const param = fnNode.params[p];
      if (!param) continue;
      if (param.type === 'RestElement') {
        const restRec = createEmptyRec();
        restRec.flags.add(OBJ_FLAG.ARRAY_PROTO);
        restRec.arrItems = argRecs.slice(p, p + MAX_ARR_ITEMS).map((r) => cloneRec(r));
        if (argRecs.length > p + MAX_ARR_ITEMS) {
          for (let j = p + MAX_ARR_ITEMS; j < argRecs.length; j += 1) {
            mergeIntoOverflowSlot(restRec, OVERFLOW_SLOT.ARR, argRecs[j], 0);
          }
          restRec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
        }
        const callArgsOv = argRecs[CALL_ARGS_OVERFLOW_SYM];
        if (callArgsOv) {
          mergeIntoOverflowSlot(restRec, OVERFLOW_SLOT.ARR, callArgsOv, 0);
          if (callArgsOv.flags.has(OBJ_FLAG.FOLD_OVERFLOW)) {
            restRec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
          }
        }
        applyPatternFromRec(param.argument, restRec, passState, emit);
        break;
      }
      if (p < argRecs.length) applyPatternFromRec(param, argRecs[p], passState, emit);
    }
  }

  resolveCallableFnTargets(expr, curScope, passState) {
    const fnNodes = [];
    const seenFns = new Set();
    const addFn = (fn) => {
      if (fn && !seenFns.has(fn)) {
        seenFns.add(fn);
        fnNodes.push(fn);
      }
    };
    const boundFns = [];
    for (const c of expandAstCandidates(expr, 0, passState)) {
      if (AST_FUNCTION_TYPES.has(c.type)) addFn(c);
      else if (c.type === 'Identifier') {
        for (const fn of lookupVisibleFnNodes(curScope, c.name)) addFn(fn);
        const r = getBindingRec(passState, c.name);
        if (r) {
          for (const fn of r.fnNodes) addFn(fn);
          boundFns.push(...r.boundFnNodes);
        }
      } else if (c.type === 'MemberExpression') {
        const subRec = evalMemberAccessRec(c, passState, 1);
        if (subRec) {
          for (const fn of subRec.fnNodes) addFn(fn);
          boundFns.push(...subRec.boundFnNodes);
        }
      } else if (c.type === 'CallExpression') {
        collectBoundUserFnCalls(c, passState, 1, boundFns);
        const callRet = extractAstRhsRec(c, passState, 1);
        if (callRet) {
          for (const fn of callRet.fnNodes) addFn(fn);
          boundFns.push(...callRet.boundFnNodes);
        }
      }
    }
    return { fnNodes, boundFns };
  }

  propagateMetaCallArgs(callee, safeArgs, curScope, passState) {
    if (callee.type !== 'MemberExpression') return;
    const props = extractMemberPropertyCandidates(callee, passState);
    const metaProp = props.find((p) => p === 'call' || p === 'apply');
    if (!metaProp) return;
    const isReflectApply = metaProp === 'apply' && collectObjectFlags(callee.object, passState, 1).has(OBJ_FLAG.REFLECT);
    const targetFnNode = isReflectApply ? safeArgs[0] : callee.object;
    const thisArgNode = isReflectApply ? safeArgs[1] : safeArgs[0];
    let fwdRecs =
      metaProp === 'apply'
        ? evalStaticArrayItemRecs(isReflectApply ? safeArgs[2] : safeArgs[1], passState) || []
        : expandCallArgRecsBestEffort(safeArgs.slice(1), passState, 0);
    if (metaProp === 'apply') {
      const applyArrNode = isReflectApply ? safeArgs[2] : safeArgs[1];
      const applyOv = applyArrNode ? collectArrOverflowRec(applyArrNode, passState, 1) : null;
      if (applyOv) {
        fwdRecs = fwdRecs.slice();
        fwdRecs[CALL_ARGS_OVERFLOW_SYM] = mergeCallArgOverflow(null, applyOv);
      }
    }
    if (isStrReplaceTarget(targetFnNode, passState) && thisArgNode) {
      const baseStrs = evalStaticStringCandidates(thisArgNode, passState, 1);
      const cbArgNode = isReflectApply
        ? (extractAppliedArgNodeVariants(safeArgs[2], passState) || [[]])[0]?.[1]
        : metaProp === 'apply'
          ? (extractAppliedArgNodeVariants(safeArgs[1], passState) || [[]])[0]?.[1]
          : safeArgs[2];
      if (baseStrs.length > 0 && cbArgNode) {
        const strRec = createEmptyRec();
        for (const s of baseStrs) strRec.constVals.add(s);
        this.bindCallbackTargets(cbArgNode, [strRec, strRec], curScope, passState);
      }
    }
    const { fnNodes, boundFns } = this.resolveCallableFnTargets(targetFnNode, curScope, passState);
    if (fwdRecs.length > 0) {
      for (const fnNode of fnNodes) this.bindFnParamArgs(fnNode, fwdRecs, passState);
    }
    for (const bf of boundFns) {
      const merged = concatCallArgRecs(bf.args, fwdRecs);
      if (merged.length > 0) this.bindFnParamArgs(bf.fnNode, merged, passState);
    }
    const objProps = callee.object && callee.object.type === 'MemberExpression' ? extractMemberPropertyCandidates(callee.object, passState) : [];
    const isPromiseThenCall = objProps.includes('then') || objProps.includes('catch');
    if (isPromiseThenCall && safeArgs[0]) {
      const recvRec = resolveDeferredRec(extractAstRhsRec(safeArgs[0], passState, 1), passState);
      if (!isRecEmpty(recvRec)) {
        const cbNodes =
          metaProp === 'apply' && safeArgs[1] && safeArgs[1].type === 'ArrayExpression'
            ? safeArgs[1].elements || []
            : safeArgs.slice(1, 3);
        for (const cb of cbNodes) this.bindPromiseCallbackArg(cb, recvRec, curScope, passState);
      }
    }
  }

  bindCallbackTargets(cbNode, argRecs, curScope, passState) {
    if (!cbNode || argRecs.length === 0) return;
    const { fnNodes, boundFns } = this.resolveCallableFnTargets(cbNode, curScope, passState);
    for (const fnNode of fnNodes) this.bindFnParamArgs(fnNode, argRecs, passState);
    for (const bf of boundFns) this.bindFnParamArgs(bf.fnNode, concatCallArgRecs(bf.args, argRecs), passState);
  }

  propagateIterCallbackArgs(objNode, cbArg, curScope, passState) {
    const itemUnion = createEmptyRec();
    for (const arr of evalStaticArrayCandidates(objNode, passState, 1)) {
      for (const it of arr) mergeRecInto(itemUnion, it, 0);
    }
    const arrOv = collectArrOverflowRec(objNode, passState, 1);
    if (arrOv) mergeRecInto(itemUnion, arrOv, 0);
    const recvRec = extractAstRhsRec(objNode, passState, 1);
    if (recvRec.flags.has(OBJ_FLAG.DOM_EL_LIST) || collectObjectFlags(objNode, passState, 1).has(OBJ_FLAG.DOM_EL_LIST)) {
      itemUnion.flags.add(OBJ_FLAG.DOM_EL);
    }
    const keyUnion = createEmptyRec();
    if (recvRec.flags.has(OBJ_FLAG.MAP_INSTANCE)) {
      if (recvRec.flags.has(OBJ_FLAG.MAP_ORDER_MUTATED)) {
        mergeRecInto(itemUnion, makeOverflowRec(), 0);
      }
      for (const [k, v] of recvRec.objProps.entries()) {
        keyUnion.constVals.add(k);
        mergeRecInto(itemUnion, v, 0);
      }
    }
    const secondArg = isRecEmpty(keyUnion) ? makeNumRec(0) : keyUnion;
    if (!isRecEmpty(itemUnion)) this.bindCallbackTargets(cbArg, [itemUnion, secondArg, recvRec], curScope, passState);
  }

  propagateReduceCallbackArgs(objNode, safeArgs, curScope, passState) {
    const itemUnion = createEmptyRec();
    for (const arr of evalStaticArrayCandidates(objNode, passState, 1)) {
      for (const it of arr) mergeRecInto(itemUnion, it, 0);
    }
    if (safeArgs[1]) mergeRecInto(itemUnion, extractAstRhsRec(safeArgs[1], passState, 1), 0);
    if (!isRecEmpty(itemUnion)) this.bindCallbackTargets(safeArgs[0], [itemUnion, itemUnion], curScope, passState);
  }

  propagateCollectionCallbackArgs(callee, safeArgs, curScope, passState) {
    if (callee.type !== 'MemberExpression' || !safeArgs[0]) return;
    const props = extractMemberPropertyCandidates(callee, passState);
    if (props.some((p) => COLLECTION_ITER_CB_METHODS.has(p))) {
      this.propagateIterCallbackArgs(callee.object, safeArgs[0], curScope, passState);
      return;
    }
    if (props.includes('reduce') || props.includes('reduceRight')) {
      this.propagateReduceCallbackArgs(callee.object, safeArgs, curScope, passState);
      return;
    }
    if (props.includes('addEventListener') && safeArgs[1]) {
      const evRec = createEmptyRec();
      evRec.flags.add(OBJ_FLAG.DOM_EVENT);
      this.bindCallbackTargets(safeArgs[1], [evRec], curScope, passState);
      return;
    }
    if ((props.includes('replace') || props.includes('replaceAll')) && safeArgs[1]) {
      const baseStrs = evalStaticStringCandidates(callee.object, passState, 1);
      if (baseStrs.length > 0) {
        const strRec = createEmptyRec();
        for (const s of baseStrs) strRec.constVals.add(s);
        this.bindCallbackTargets(safeArgs[1], [strRec, strRec], curScope, passState);
      }
    }
  }

  resolveClassSuperTargets(clsNode, passState) {
    if (!clsNode || !clsNode.superClass) return null;
    const superRec = extractAstRhsRec(clsNode.superClass, passState, 1);
    if (superRec && (superRec.classNodes.length > 0 || superRec.fnNodes.length > 0 || superRec.boundFnNodes.length > 0)) {
      return superRec;
    }
    if (clsNode.superClass.type === 'Identifier') {
      let s = this.scopeByNode.get(clsNode)?.parent || null;
      while (s) {
        const b = s.bindings.get(clsNode.superClass.name);
        if (b && (b.classNodes.length > 0 || b.fnNodes.length > 0 || b.boundFnNodes.length > 0)) return b;
        if (s.declared.has(clsNode.superClass.name)) break;
        s = s.parent;
      }
    }
    return null;
  }

  bindClassCtorChain(clsNode, fwdRecs, passState, seen, depth) {
    if (!clsNode || depth > 8 || seen.has(clsNode)) return;
    seen.add(clsNode);
    const body = clsNode.body && Array.isArray(clsNode.body.body) ? clsNode.body.body : [];
    for (const m of body) {
      if (m && m.type === 'MethodDefinition' && m.kind === 'constructor' && m.value) {
        this.bindFnParamArgs(m.value, fwdRecs, passState);
        return;
      }
    }
    const superRec = this.resolveClassSuperTargets(clsNode, passState);
    if (!superRec) return;
    for (const sc of superRec.classNodes) this.bindClassCtorChain(sc, fwdRecs, passState, seen, depth + 1);
    for (const fnNode of superRec.fnNodes) this.bindFnParamArgs(fnNode, fwdRecs, passState);
    for (const bf of superRec.boundFnNodes) this.bindFnParamArgs(bf.fnNode, concatCallArgRecs(bf.args, fwdRecs), passState);
  }

  propagateReflectConstructArgs(safeArgs, passState) {
    const clsRec = extractAstRhsRec(safeArgs[0], passState, 1);
    const fwdRecs = evalStaticArrayItemRecs(safeArgs[1], passState, 1) || [];
    const seen = new Set();
    for (const clsNode of clsRec.classNodes) this.bindClassCtorChain(clsNode, fwdRecs, passState, seen, 0);
    for (const fnNode of clsRec.fnNodes) this.bindFnParamArgs(fnNode, fwdRecs, passState);
    for (const bf of clsRec.boundFnNodes) this.bindFnParamArgs(bf.fnNode, concatCallArgRecs(bf.args, fwdRecs), passState);
  }

  propagateKeyValueCallback(srcRec, cbArg, curScope, passState) {
    const keyUnion = createEmptyRec();
    const valUnion = createEmptyRec();
    mergeRecInto(valUnion, srcRec, 0);
    for (const [k, v] of srcRec.objProps.entries()) {
      keyUnion.constVals.add(k);
      mergeRecInto(valUnion, v, 0);
    }
    for (const it of srcRec.arrItems) mergeRecInto(valUnion, it, 0);
    this.bindCallbackTargets(cbArg, [keyUnion, valUnion], curScope, passState);
  }

  propagateArrayFromCallback(safeArgs, curScope, passState) {
    const itemUnion = createEmptyRec();
    for (const it of evalStaticArrayItemRecs(safeArgs[0], passState, 1) || []) mergeRecInto(itemUnion, it, 0);
    const arrOv = collectArrOverflowRec(safeArgs[0], passState, 1);
    if (arrOv) mergeRecInto(itemUnion, arrOv, 0);
    if (!isRecEmpty(itemUnion)) this.bindCallbackTargets(safeArgs[1], [itemUnion, makeNumRec(0)], curScope, passState);
  }

  propagateJsonOrPromiseBuiltinCallback(props, objFlags, safeArgs, curScope, passState) {
    if (props.includes('stringify') && objFlags.has(OBJ_FLAG.JSON) && safeArgs.length >= 2) {
      this.propagateKeyValueCallback(extractAstRhsRec(safeArgs[0], passState, 1), safeArgs[1], curScope, passState);
    } else if (props.includes('parse') && objFlags.has(OBJ_FLAG.JSON) && safeArgs.length >= 2) {
      this.propagateKeyValueCallback(evalJsonParseRec(expandCallArgRecsBestEffort(safeArgs.slice(0, 1), passState, 1)), safeArgs[1], curScope, passState);
    } else if ((props.includes('from') || props.includes('fromAsync')) && objFlags.has(OBJ_FLAG.ARRAY) && safeArgs.length >= 2) {
      this.propagateArrayFromCallback(safeArgs, curScope, passState);
    } else if (props.includes('groupBy') && (objFlags.has(OBJ_FLAG.OBJECT) || objFlags.has(OBJ_FLAG.MAP_CTOR)) && safeArgs.length >= 2) {
      this.propagateArrayFromCallback(safeArgs, curScope, passState);
    } else if (props.includes('try') && objFlags.has(OBJ_FLAG.PROMISE_CTOR) && safeArgs.length >= 2) {
      this.bindCallbackTargets(safeArgs[0], expandCallArgRecsBestEffort(safeArgs.slice(1), passState, 0), curScope, passState);
    }
  }

  propagateSpecialBuiltinCallbackArgs(callee, safeArgs, curScope, passState) {
    if (callee.type === 'Identifier' && TIMER_CALL_NAMES.has(callee.name) && safeArgs.length >= 3) {
      this.bindCallbackTargets(safeArgs[0], expandCallArgRecsBestEffort(safeArgs.slice(2), passState, 0), curScope, passState);
      return;
    }
    const tags = resolveAstSpecialFnTags(callee, passState);
    let handledByTag = false;
    if (tags.includes(SPECIAL_TAG.REFLECT_APPLY) && safeArgs.length >= 3) {
      this.bindCallbackTargets(safeArgs[0], evalStaticArrayItemRecs(safeArgs[2], passState, 1) || [], curScope, passState);
      handledByTag = true;
    } else if (tags.includes(SPECIAL_TAG.REFLECT_CONSTRUCT) && safeArgs.length >= 2) {
      this.propagateReflectConstructArgs(safeArgs, passState);
      handledByTag = true;
    } else if (tags.includes(SPECIAL_TAG.JSON_STRINGIFY) && safeArgs.length >= 2) {
      this.propagateKeyValueCallback(extractAstRhsRec(safeArgs[0], passState, 1), safeArgs[1], curScope, passState);
      handledByTag = true;
    } else if (tags.includes(SPECIAL_TAG.JSON_PARSE) && safeArgs.length >= 2) {
      this.propagateKeyValueCallback(evalJsonParseRec(expandCallArgRecsBestEffort(safeArgs.slice(0, 1), passState, 1)), safeArgs[1], curScope, passState);
      handledByTag = true;
    } else if (
      (tags.includes(SPECIAL_TAG.ARRAY_FROM) ||
        tags.includes(SPECIAL_TAG.ARRAY_FROM_ASYNC) ||
        tags.includes(SPECIAL_TAG.OBJECT_GROUP_BY) ||
        tags.includes(SPECIAL_TAG.MAP_GROUP_BY)) &&
      safeArgs.length >= 2
    ) {
      this.propagateArrayFromCallback(safeArgs, curScope, passState);
      handledByTag = true;
    } else if (tags.includes(SPECIAL_TAG.PROMISE_TRY) && safeArgs.length >= 2) {
      this.bindCallbackTargets(safeArgs[0], expandCallArgRecsBestEffort(safeArgs.slice(1), passState, 0), curScope, passState);
      handledByTag = true;
    }
    if (handledByTag) return;
    if (callee.type !== 'MemberExpression') return;
    const props = extractMemberPropertyCandidates(callee, passState);
    const objFlags = collectObjectFlags(callee.object, passState, 1);
    if (props.some((p) => TIMER_CALL_NAMES.has(p)) && safeArgs.length >= 3) {
      this.bindCallbackTargets(safeArgs[0], expandCallArgRecsBestEffort(safeArgs.slice(2), passState, 0), curScope, passState);
    } else if (props.includes('apply') && objFlags.has(OBJ_FLAG.REFLECT) && safeArgs.length >= 3) {
      this.bindCallbackTargets(safeArgs[0], evalStaticArrayItemRecs(safeArgs[2], passState, 1) || [], curScope, passState);
    } else if (props.includes('construct') && objFlags.has(OBJ_FLAG.REFLECT) && safeArgs.length >= 2) {
      this.propagateReflectConstructArgs(safeArgs, passState);
    } else {
      this.propagateJsonOrPromiseBuiltinCallback(props, objFlags, safeArgs, curScope, passState);
    }
  }

  bindPromiseCallbackArg(cbNode, recvRec, curScope, passState) {
    if (!cbNode) return;
    const { fnNodes, boundFns } = this.resolveCallableFnTargets(cbNode, curScope, passState);
    for (const fnNode of fnNodes) this.bindFnParamArgs(fnNode, [recvRec], passState);
    for (const bf of boundFns) this.bindFnParamArgs(bf.fnNode, concatCallArgRecs(bf.args, [recvRec]), passState);
  }

  propagateThenCallbackArgs(callee, safeArgs, curScope, passState) {
    if (callee.type !== 'MemberExpression') return;
    const props = extractMemberPropertyCandidates(callee, passState);
    const isThen = props.includes('then');
    const isCatch = props.includes('catch');
    if (!isThen && !isCatch) return;
    const recvRec = resolveDeferredRec(extractAstRhsRec(callee.object, passState, 1), passState);
    if (isRecEmpty(recvRec)) return;
    if (isThen) {
      this.bindPromiseCallbackArg(safeArgs[0], recvRec, curScope, passState);
      this.bindPromiseCallbackArg(safeArgs[1], recvRec, curScope, passState);
    }
    if (isCatch) {
      this.bindPromiseCallbackArg(safeArgs[0], recvRec, curScope, passState);
    }
  }

  propagateDeferredSettlerCall(callNode, safeArgs, passState) {
    const calleeRec = extractAstRhsRec(callNode.callee, passState, 1);
    let targetIds = calleeRec && calleeRec.settlerIds.size > 0 ? calleeRec.settlerIds : null;
    let valRec = safeArgs[0] ? extractAstRhsRec(safeArgs[0], passState, 1) : null;
    let forceOverflow = Boolean(calleeRec && calleeRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW));
    if (!targetIds && callNode.callee && callNode.callee.type === 'MemberExpression') {
      const props = extractMemberPropertyCandidates(callNode.callee, passState);
      if (props.includes('call') || props.includes('apply')) {
        const objRec = extractAstRhsRec(callNode.callee.object, passState, 1);
        if (objRec && objRec.settlerIds.size > 0) {
          targetIds = objRec.settlerIds;
          forceOverflow = true;
        } else if (collectObjectFlags(callNode.callee.object, passState, 1).has(OBJ_FLAG.REFLECT) && safeArgs[0]) {
          const firstArgRec = extractAstRhsRec(safeArgs[0], passState, 1);
          if (firstArgRec && firstArgRec.settlerIds.size > 0) {
            targetIds = firstArgRec.settlerIds;
            forceOverflow = true;
          }
        }
      }
    }
    if (!targetIds) return;
    if (forceOverflow) {
      valRec = valRec ? cloneRec(valRec, 0) : createEmptyRec();
      valRec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
    }
    if (!valRec || isRecEmpty(valRec)) return;
    let mutated = false;
    for (const chId of targetIds) {
      if (mergeRecIntoMap(this.deferredChannels, chId, valRec)) mutated = true;
      const rootChannels = getDeferredChannels(passState);
      if (rootChannels && rootChannels !== this.deferredChannels && mergeRecIntoMap(rootChannels, chId, valRec)) {
        mutated = true;
      }
    }
    if (mutated) {
      this.roundMutated = true;
      bumpEvalMemoEpoch(passState);
      if (this.bundleCtx && this.bundleCtx.onBundleMutation) this.bundleCtx.onBundleMutation(null);
    }
  }

  propagateCallArgs(callNode, curScope, passState) {
    const safeArgs = Array.isArray(callNode.arguments) ? callNode.arguments : [];
    this.propagateDeferredSettlerCall(callNode, safeArgs, passState);
    for (const c of expandAstCandidates(callNode.callee, 0, passState)) {
      this.propagateMetaCallArgs(c, safeArgs, curScope, passState);
      this.propagateThenCallbackArgs(c, safeArgs, curScope, passState);
      this.propagateCollectionCallbackArgs(c, safeArgs, curScope, passState);
      this.propagateSpecialBuiltinCallbackArgs(c, safeArgs, curScope, passState);
    }
    const { fnNodes, boundFns } = this.resolveCallableFnTargets(callNode.callee, curScope, passState);
    if (fnNodes.length === 0 && boundFns.length === 0) return;
    const argRecs = expandCallArgRecsBestEffort(safeArgs, passState, 0);
    for (const fnNode of fnNodes) {
      if (argRecs.length > 0) this.bindFnParamArgs(fnNode, argRecs, passState);
    }
    for (const bf of boundFns) {
      const merged = concatCallArgRecs(bf.args, argRecs);
      if (merged.length > 0) this.bindFnParamArgs(bf.fnNode, merged, passState);
    }
  }

  collectForIterPass(node, activeScope, passState, passStack, loopStack) {
    this.collectPass(node.right, activeScope, passState, passStack, loopStack);
    const iterPattern = getAstForIterTargetPattern(node);
    if (iterPattern) {
      for (const srcRec of extractAstForIterSourceRecs(node, passState)) {
        applyPatternFromRec(iterPattern, srcRec, passState, (n, r) => this.recordBinding(activeScope, n, r, passState, loopStack));
        this.propagateSetterPattern(iterPattern, srcRec, passState);
      }
    }
    this.collectPass(node.left, activeScope, passState, passStack, loopStack);
    this.collectPass(node.body, activeScope, passState, passStack, loopStack);
  }

  seedProgramBindings(passState) {
    if (this.programScope && this.programScope.parent) {
      injectOuterLexicalBindings(createScopeFrame(SCOPE_KIND.PROGRAM), this.programScope, passState);
    }
    this.seedHoistedFunctionBindings(this.programScope, passState);
  }

  collectNodeChildren(node, activeScope, passState, passStack, loopStack) {
    if (node.type === 'ForOfStatement' || node.type === 'ForInStatement') {
      this.collectForIterPass(node, activeScope, passState, passStack, loopStack);
      return;
    }
    if (node.type === 'IfStatement' || node.type === 'ConditionalExpression') {
      this.collectPass(node.test, activeScope, passState, passStack, loopStack);
      this.branchDepth += 1;
      runBranchingBindings(
        passState,
        () => this.collectPass(node.consequent, activeScope, passState, passStack, loopStack),
        node.alternate ? () => this.collectPass(node.alternate, activeScope, passState, passStack, loopStack) : null
      );
      this.branchDepth -= 1;
      return;
    }
    if (node.type === 'TryStatement' && node.handler) {
      const catchScope = this.scopeByNode.get(node.handler);
      this.catchStack.push({
        catchScope: catchScope || null,
        param: node.handler.param || null,
        hasThrowStmt: this.blockHasThrowStmt(node.block),
      });
      this.branchDepth += 1;
      this.collectPass(node.block, activeScope, passState, passStack, loopStack);
      this.branchDepth -= 1;
      this.catchStack.pop();
      this.branchDepth += 1;
      this.collectPass(node.handler, activeScope, passState, passStack, loopStack);
      this.branchDepth -= 1;
      if (node.finalizer) this.collectPass(node.finalizer, activeScope, passState, passStack, loopStack);
      return;
    }
    for (const key of Object.keys(node)) {
      if (NON_VALUE_SKIP_KEYS.has(key)) continue;
      const cond = isAstConditionalChild(node, key);
      if (cond) this.branchDepth += 1;
      this.collectPass(node[key], activeScope, passState, passStack, loopStack);
      if (cond) this.branchDepth -= 1;
    }
  }

  collectPass(node, curScope, passState, passStack, loopStack) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const item of node) this.collectPass(item, curScope, passState, passStack, loopStack);
      return;
    }
    if (this.prunedSubtrees && this.prunedSubtrees.has(node)) return;
    if (this.bundleCtx && this.bundleCtx.astNodeBudget) {
      this.bundleCtx.astNodeBudget.count += 1;
      if (this.bundleCtx.astNodeBudget.count > MAX_BUNDLE_AST_NODES) {
        this.bundleCtx.astNodeBudget.exceeded = true;
        return;
      }
    }
    // PropertyDefinition: traverse key in outer scope (preserving outer thisRec), then enter fieldScope for value.
    if (node.type === 'PropertyDefinition' && node.value) {
      if (node.key) this.collectPass(node.key, curScope, passState, passStack, loopStack);
      const fieldScope = this.scopeByNode.get(node);
      if (fieldScope) {
        const frame = this.enterPassScope(fieldScope, passState);
        passStack.push(frame);
        this.collectPass(node.value, fieldScope, passState, passStack, loopStack);
        this.exitPassScope(passStack.pop(), passState);
      } else {
        this.collectPass(node.value, curScope, passState, passStack, loopStack);
      }
      return;
    }
    // ClassDeclaration / ClassExpression: superClass in outer scope, body in classScope, ClassDeclaration binding outside classScope.
    if (node.type === 'ClassDeclaration' || node.type === 'ClassExpression') {
      if (node.superClass) this.collectPass(node.superClass, curScope, passState, passStack, loopStack);
      const classScope = this.scopeByNode.get(node);
      const prevThis = passState.thisRec;
      const frame = classScope ? this.enterPassScope(classScope, passState) : null;
      if (frame) passStack.push(frame);
      passState.thisRec = evalClassInstanceRec(node, [], passState, 0);
      if (node.body) this.collectPass(node.body, classScope || curScope, passState, passStack, loopStack);
      passState.thisRec = prevThis;
      if (frame) this.exitPassScope(passStack.pop(), passState);
      if (node.type === 'ClassDeclaration' && node.id && node.id.type === 'Identifier') {
        const clsRec = evalClassStaticRec(node, passState, 0);
        if (!isRecEmpty(clsRec)) this.recordBinding(curScope, node.id.name, clsRec, passState, loopStack);
      }
      return;
    }

    const ownScope = node !== this.ast ? this.scopeByNode.get(node) : null;
    const activeScope = ownScope || curScope;
    const savedBranchDepth = this.branchDepth;
    let pushedFn = false;
    if (ownScope) {
      if (ownScope.kind === SCOPE_KIND.FUNCTION || ownScope.kind === SCOPE_KIND.DEFERRED || ownScope.kind === SCOPE_KIND.CLASS) {
        this.branchDepth = 0;
      }
      if (ownScope.kind === SCOPE_KIND.FUNCTION && ownScope.node) {
        this.fnNodeStack.push({ fnNode: ownScope.node, hasThrowStmt: this.blockHasThrowStmt(ownScope.node.body) });
        pushedFn = true;
      }
      passStack.push(this.enterPassScope(ownScope, passState));
    } else if (node === this.ast) {
      passState.evalScopeInfo = this.programScope;
      this.seedProgramBindings(passState);
    }
    const pushedLoop = Boolean(ownScope && AST_LOOP_TYPES.has(node.type));
    if (pushedLoop) loopStack.push(ownScope);

    this.collectNodeChildren(node, activeScope, passState, passStack, loopStack);
    this.recordPassNodeEffects(node, activeScope, passState, loopStack);
    if (pushedLoop) loopStack.pop();
    if (ownScope) {
      this.exitPassScope(passStack.pop(), passState);
      if (pushedFn) this.fnNodeStack.pop();
      this.branchDepth = savedBranchDepth;
    }
  }

  propagateSetterForProps(objRec, propValPairs, passState) {
    const globalProtoStore = getGlobalProtoSetters(passState);
    const hasGlobalProto = Boolean(globalProtoStore && globalProtoStore.metaProps && globalProtoStore.metaProps.size > 0);
    if (!objRec && !hasGlobalProto) return;
    if (
      objRec &&
      (!objRec.metaProps || objRec.metaProps.size === 0) &&
      objRec.objProps.size === 0 &&
      objRec.protoRefs.size === 0 &&
      !objRec.objOverflow &&
      !hasGlobalProto
    ) return;
    const proxySetTrap = objRec ? lookupMetaProp(objRec, INTERNAL_SENTINEL_KEYS.PROXY_SET_TRAP, passState) : null;
    for (const [prop, valRec] of propValPairs) {
      if (!valRec || isRecEmpty(valRec)) continue;
      if (proxySetTrap) {
        const propRec = prop === null ? makeOverflowRec() : makeStringRec(prop);
        const trapArgs = [objRec, propRec, valRec, objRec];
        for (const fnNode of proxySetTrap.fnNodes) this.bindFnParamArgs(fnNode, trapArgs, passState);
        for (const bf of proxySetTrap.boundFnNodes) this.bindFnParamArgs(bf.fnNode, bf.args.concat(trapArgs), passState);
      }
      const targetKeys = prop === null ? collectAllSetterKeys(objRec, passState) : [prop];
      if (prop === null && hasGlobalProto) {
        for (const gk of collectAllSetterKeys(globalProtoStore, passState)) {
          if (!targetKeys.includes(gk)) targetKeys.push(gk);
        }
      }
      for (const k of targetKeys) {
        for (const lookupKey of [k, '*']) {
          const direct = objRec && lookupMetaProp(objRec, `${INTERNAL_SENTINEL_KEYS.SETTER_PREFIX}${lookupKey}`, passState);
          const globalS = globalProtoStore && lookupMetaProp(globalProtoStore, `${INTERNAL_SENTINEL_KEYS.SETTER_PREFIX}${lookupKey}`, passState);
          for (const setterRec of [direct, globalS]) {
            if (!setterRec) continue;
            for (const fnNode of setterRec.fnNodes) this.bindFnParamArgs(fnNode, [valRec], passState);
            for (const bf of setterRec.boundFnNodes) this.bindFnParamArgs(bf.fnNode, bf.args.concat([valRec]), passState);
          }
        }
      }
    }
  }

  propagateSetterPattern(lhsNode, rhsRec, passState) {
    walkSetterPatternTargets(lhsNode, rhsRec, passState, (objRec, props, valRec, memberNode) => {
      const pairs = props.length > 0
        ? props.map((prop) => [prop, valRec])
        : (memberNode && memberNode.computed ? [[null, valRec]] : []);
      if (pairs.length > 0) this.propagateSetterForProps(objRec, pairs, passState);
    });
  }

  propagateSetterAssignment(assignNode, passState) {
    if (!assignNode.left || !assignNode.right) return;
    const rhsRec = extractAstRhsRec(assignNode.right, passState, 1);
    this.propagateSetterPattern(assignNode.left, rhsRec, passState);
  }

  propagateObjectAssignSetterRecs(objRec, srcRecs, passState) {
    if (!objRec) return;
    const setterKeys = collectAllSetterKeys(objRec, passState);
    const hasProxySet = Boolean(lookupMetaProp(objRec, INTERNAL_SENTINEL_KEYS.PROXY_SET_TRAP, passState));
    for (const srcRec of srcRecs) {
      if (!srcRec) continue;
      const pairs = Array.from(srcRec.objProps.entries()).filter(
        ([k]) => !k.startsWith(INTERNAL_SENTINEL_KEYS.SETTER_PREFIX)
      );
      this.propagateSetterForProps(objRec, pairs, passState);
      if (srcRec.objOverflow && !isRecEmpty(srcRec.objOverflow)) {
        if (setterKeys.length > 0) {
          this.propagateSetterForProps(objRec, setterKeys.map((k) => [k, srcRec.objOverflow]), passState);
        } else if (hasProxySet) {
          this.propagateSetterForProps(objRec, [[null, srcRec.objOverflow]], passState);
        }
      }
    }
  }

  applySetterTagEffect(tag, fwdRecs, fwdNodes, passState) {
    if (tag === SPECIAL_TAG.REFLECT_SET && fwdRecs.length >= 3) {
      const objRec = resolveSetterTargetObjRec(fwdRecs[0], fwdNodes && fwdNodes[0], passState);
      const keys = fwdNodes && fwdNodes[1]
        ? evalCoercibleStringCandidates(fwdNodes[1], passState, 1, { includeNumbers: true })
        : recToCoercibleStrings(fwdRecs[1], null, passState);
      const valRec = fwdRecs[2];
      const propPairs = keys.length > 0 ? keys.map((k) => [k, valRec]) : [[null, valRec]];
      this.propagateSetterForProps(objRec, propPairs, passState);
    } else if (tag === SPECIAL_TAG.OBJECT_ASSIGN && fwdRecs.length >= 2) {
      const objRec = resolveSetterTargetObjRec(fwdRecs[0], fwdNodes && fwdNodes[0], passState);
      this.propagateObjectAssignSetterRecs(objRec, fwdRecs.slice(1), passState);
    } else if ((tag === SPECIAL_TAG.OBJECT_DEFINE_PROP || tag === SPECIAL_TAG.REFLECT_DEFINE_PROP) && fwdRecs.length >= 3) {
      const objRec = resolveSetterTargetObjRec(fwdRecs[0], fwdNodes && fwdNodes[0], passState);
      const dpTrap = objRec ? lookupMetaProp(objRec, INTERNAL_SENTINEL_KEYS.PROXY_DEFINE_PROP_TRAP, passState) : null;
      if (dpTrap) {
        const trapArgs = [objRec, fwdRecs[1], fwdRecs[2]];
        for (const fnNode of dpTrap.fnNodes) this.bindFnParamArgs(fnNode, trapArgs, passState);
        for (const bf of dpTrap.boundFnNodes) this.bindFnParamArgs(bf.fnNode, bf.args.concat(trapArgs), passState);
      }
    } else if (tag === SPECIAL_TAG.OBJECT_DEFINE_PROPS && fwdRecs.length >= 2) {
      const objRec = resolveSetterTargetObjRec(fwdRecs[0], fwdNodes && fwdNodes[0], passState);
      const dpTrap = objRec ? lookupMetaProp(objRec, INTERNAL_SENTINEL_KEYS.PROXY_DEFINE_PROP_TRAP, passState) : null;
      if (dpTrap && fwdRecs[1]) {
        for (const [k, propDesc] of fwdRecs[1].objProps.entries()) {
          const trapArgs = [objRec, makeStringRec(k), propDesc];
          for (const fnNode of dpTrap.fnNodes) this.bindFnParamArgs(fnNode, trapArgs, passState);
          for (const bf of dpTrap.boundFnNodes) this.bindFnParamArgs(bf.fnNode, bf.args.concat(trapArgs), passState);
        }
      }
    } else if ((tag === SPECIAL_TAG.OBJECT_SET_PROTO || tag === SPECIAL_TAG.REFLECT_SET_PROTO) && fwdRecs.length >= 2) {
      const objRec = resolveSetterTargetObjRec(fwdRecs[0], fwdNodes && fwdNodes[0], passState);
      const spTrap = objRec ? lookupMetaProp(objRec, INTERNAL_SENTINEL_KEYS.PROXY_SET_PROTO_TRAP, passState) : null;
      if (spTrap) {
        const trapArgs = [lookupMetaProp(objRec, INTERNAL_SENTINEL_KEYS.PROXY_TARGET_REC, passState) || objRec, fwdRecs[1]];
        for (const fnNode of spTrap.fnNodes) this.bindFnParamArgs(fnNode, trapArgs, passState);
        for (const bf of spTrap.boundFnNodes) this.bindFnParamArgs(bf.fnNode, bf.args.concat(trapArgs), passState);
      }
    }
  }

  bindProxyTrapTargets(targetNode, handlerNode, passState) {
    const targetRec = extractAstRhsRec(targetNode, passState, 1) || createEmptyRec();
    const handlerRec = extractAstRhsRec(handlerNode, passState, 1);
    if (!handlerRec) return;
    const trapArgs = [targetRec, makeOverflowRec(), makeOverflowRec()];
    for (const trapName of ALL_PROXY_TRAP_NAMES) {
      const trapRec = lookupDirectObjProp(handlerRec, trapName, passState);
      if (!trapRec) continue;
      for (const fnNode of trapRec.fnNodes) this.bindFnParamArgs(fnNode, trapArgs, passState);
      for (const bf of trapRec.boundFnNodes) this.bindFnParamArgs(bf.fnNode, bf.args.concat(trapArgs), passState);
    }
  }

  propagateCallSetterEffects(callNode, passState) {
    const safeArgs = Array.isArray(callNode.arguments) ? callNode.arguments : [];
    if (safeArgs.length === 0) return;
    const callArgRecs = expandCallArgRecsBestEffort(safeArgs, passState, 1);
    const tags = resolveAstSpecialFnTags(callNode.callee, passState);
    for (const tag of tags) {
      this.applySetterTagEffect(tag, callArgRecs, safeArgs, passState);
    }
    for (const bc of resolveAstBoundCalls(callNode.callee, passState, 1)) {
      const combinedRecs = (bc.args || []).concat(callArgRecs);
      const combinedNodes = (Array.isArray(bc.argNodes) ? bc.argNodes : []).concat(safeArgs);
      if (bc.tag === SPECIAL_TAG.META_CALL || bc.tag === SPECIAL_TAG.META_APPLY) {
        if (!bc.thisNode) continue;
        const fwdRecs = bc.tag === SPECIAL_TAG.META_APPLY
          ? (combinedNodes[1] ? evalStaticArrayItemRecs(combinedNodes[1], passState, 1) || [] : [])
          : combinedRecs.slice(1);
        const fwdNodes = bc.tag === SPECIAL_TAG.META_APPLY ? null : combinedNodes.slice(1);
        for (const t of resolveAstSpecialFnTags(bc.thisNode, passState, 1)) {
          this.applySetterTagEffect(t, fwdRecs, fwdNodes, passState);
        }
      } else if (bc.tag === SPECIAL_TAG.REFLECT_APPLY && combinedNodes[0]) {
        const fwdRecs = combinedNodes[2] ? evalStaticArrayItemRecs(combinedNodes[2], passState, 1) || [] : [];
        for (const t of resolveAstSpecialFnTags(combinedNodes[0], passState, 1)) {
          this.applySetterTagEffect(t, fwdRecs, null, passState);
        }
      } else {
        this.applySetterTagEffect(bc.tag, combinedRecs, combinedNodes, passState);
      }
    }
    for (const callee of expandAstCandidates(callNode.callee, 0, passState)) {
      if (callee.type !== 'MemberExpression') continue;
      const props = extractMemberPropertyCandidates(callee, passState);
      const isCall = props.includes('call');
      const isApply = props.includes('apply');
      if (!isCall && !isApply) continue;
      const isReflect = isApply && collectObjectFlags(callee.object, passState, 1).has(OBJ_FLAG.REFLECT);
      const targetFn = isReflect ? safeArgs[0] : callee.object;
      if (!targetFn) continue;
      const fwdRecs = isApply
        ? (evalStaticArrayItemRecs(isReflect ? safeArgs[2] : safeArgs[1], passState, 1) || [])
        : callArgRecs.slice(1);
      const fwdNodes = isApply ? null : safeArgs.slice(1);
      for (const t of resolveAstSpecialFnTags(targetFn, passState, 1)) {
        this.applySetterTagEffect(t, fwdRecs, fwdNodes, passState);
      }
    }
  }

  blockHasThrowStmt(rootNode) {
    if (!rootNode || typeof rootNode !== 'object') return false;
    if (this.fnHasThrowCache.has(rootNode)) return this.fnHasThrowCache.get(rootNode);
    const budget = { steps: 0 };
    const scan = (n) => {
      if (!n || typeof n !== 'object') return false;
      if (budget.steps >= 256) return true;
      if (Array.isArray(n)) {
        for (const item of n) {
          if (scan(item)) return true;
        }
        return false;
      }
      if (AST_FUNCTION_TYPES.has(n.type) || n.type === 'ClassDeclaration' || n.type === 'ClassExpression') return false;
      budget.steps += 1;
      if (n.type === 'ThrowStatement') return true;
      for (const key of Object.keys(n)) {
        if (!NON_VALUE_SKIP_KEYS.has(key) && scan(n[key])) return true;
      }
      return false;
    };
    const result = scan(rootNode);
    this.fnHasThrowCache.set(rootNode, result);
    return result;
  }

  recordEscapeThrow(thrownRec, passState) {
    if (!thrownRec || isRecEmpty(thrownRec)) return;
    if (this.catchStack.length > 0) {
      const topCatch = this.catchStack[this.catchStack.length - 1];
      if (!topCatch || !topCatch.param || !topCatch.catchScope) return;
      applyPatternFromRec(topCatch.param, thrownRec, passState, (name, rec) => {
        if (mergeRecIntoMap(topCatch.catchScope.paramArgs, name, rec)) this.roundMutated = true;
      });
      return;
    }
    if (this.fnNodeStack.length > 0) {
      const topFn = this.fnNodeStack[this.fnNodeStack.length - 1];
      let fnThrown = this.fnThrownRecs.get(topFn.fnNode);
      if (!fnThrown) {
        fnThrown = createEmptyRec();
        this.fnThrownRecs.set(topFn.fnNode, fnThrown);
      }
      if (mergeRecInto(fnThrown, thrownRec, 0)) {
        this.roundMutated = true;
        if (this.bundleCtx && this.moduleKey) this.roundSharedBindingMutated = true;
      }
    }
  }

  recordUnknownThrowToCatch(passState, forceFoldOverflow = false) {
    let includeFold = false;
    if (this.catchStack.length > 0) {
      const topCatch = this.catchStack[this.catchStack.length - 1];
      if (!topCatch || !topCatch.param || !topCatch.catchScope) return;
      includeFold = forceFoldOverflow || Boolean(topCatch.hasThrowStmt);
    } else if (this.fnNodeStack.length > 0) {
      const topFn = this.fnNodeStack[this.fnNodeStack.length - 1];
      if (!forceFoldOverflow && !topFn.hasThrowStmt) return;
      includeFold = true;
    } else {
      return;
    }
    const ov = includeFold ? makeOverflowRec() : createEmptyRec();
    ov.flags.add(OBJ_FLAG.CALLABLE_OVERFLOW);
    ov.flags.add(OBJ_FLAG.HAS_UNRESOLVED_VALUE);
    this.recordEscapeThrow(ov, passState);
  }

  propagateCallThrows(node, activeScope, passState) {
    if (this.catchStack.length === 0 && this.fnNodeStack.length === 0) return;
    const calleeNode = node.type === 'TaggedTemplateExpression' ? node.tag : node.callee;
    if (!calleeNode) return;
    const hasOvTarget = hasCallableOverflowTarget(calleeNode, passState);
    this.recordUnknownThrowToCatch(passState, hasOvTarget);
    const seenFns = new Set();
    const mergeFnThrown = (fnNode) => {
      if (!fnNode || seenFns.has(fnNode)) return;
      seenFns.add(fnNode);
      const t = this.fnThrownRecs.get(fnNode);
      if (t && !isRecEmpty(t)) this.recordEscapeThrow(t, passState);
    };
    const { fnNodes, boundFns } = this.resolveCallableFnTargets(calleeNode, activeScope, passState);
    for (const fnNode of fnNodes) mergeFnThrown(fnNode);
    for (const bf of boundFns) mergeFnThrown(bf.fnNode);
    const mergeClassThrows = (clsNode, seenClasses, depthLeft) => {
      if (!clsNode || seenClasses.has(clsNode) || depthLeft <= 0) return;
      seenClasses.add(clsNode);
      const body = clsNode && clsNode.body && Array.isArray(clsNode.body.body) ? clsNode.body.body : [];
      const ctor = body.find((m) => m && m.type === 'MethodDefinition' && m.kind === 'constructor');
      if (ctor && ctor.value) mergeFnThrown(ctor.value);
      const walkFieldInit = (expr, fDepth) => {
        if (!expr || typeof expr !== 'object' || fDepth > 10) return;
        if (Array.isArray(expr)) {
          for (const it of expr) walkFieldInit(it, fDepth + 1);
          return;
        }
        if (AST_FUNCTION_TYPES.has(expr.type) || expr.type === 'ClassExpression') return;
        if (expr.type === 'CallExpression' && expr.callee) {
          const initTargets = this.resolveCallableFnTargets(expr.callee, activeScope, passState);
          for (const fnNode of initTargets.fnNodes) mergeFnThrown(fnNode);
          for (const bf of initTargets.boundFns) mergeFnThrown(bf.fnNode);
        } else if (expr.type === 'NewExpression' && expr.callee) {
          const nClsRec = extractAstRhsRec(expr.callee, passState, 1);
          for (const nCls of nClsRec.classNodes) mergeClassThrows(nCls, seenClasses, depthLeft - 1);
        } else if (expr.type === 'MemberExpression' && expr.object) {
          const oRec = extractAstRhsRec(expr.object, passState, 1);
          const mProps = extractMemberPropertyCandidates(expr, passState);
          for (const mp of mProps) {
            const gRec = oRec ? lookupMetaProp(oRec, `${INTERNAL_SENTINEL_KEYS.GETTER_PREFIX}${mp}`, passState) : null;
            if (gRec && gRec.fnNodes) {
              for (const fnNode of gRec.fnNodes) mergeFnThrown(fnNode);
            }
          }
        }
        for (const k of Object.keys(expr)) {
          if (!NON_VALUE_SKIP_KEYS.has(k)) walkFieldInit(expr[k], fDepth + 1);
        }
      };
      for (const m of body) {
        if (m && m.type === 'PropertyDefinition' && !m.static && m.value) {
          walkFieldInit(m.value, 0);
        }
      }
      for (const sup of resolveSuperClassNodes(clsNode, passState, 1)) {
        mergeClassThrows(sup, seenClasses, depthLeft - 1);
      }
    };
    if (node.type === 'NewExpression') {
      const clsRec = extractAstRhsRec(calleeNode, passState, 1);
      const seenClasses = new Set();
      for (const clsNode of clsRec.classNodes) mergeClassThrows(clsNode, seenClasses, 6);
    } else if (node.type === 'CallExpression' && Array.isArray(node.arguments)) {
      for (const callee of expandAstCandidates(calleeNode, 0, passState)) {
        if (callee.type !== 'MemberExpression') continue;
        const props = extractMemberPropertyCandidates(callee, passState);
        const isCall = props.includes('call');
        const isApply = props.includes('apply');
        const isReflectObj = collectObjectFlags(callee.object, passState, 1).has(OBJ_FLAG.REFLECT);
        if (props.includes('construct') && isReflectObj && node.arguments[0]) {
          const rClsRec = extractAstRhsRec(node.arguments[0], passState, 1);
          const seenClasses = new Set();
          for (const clsNode of rClsRec.classNodes) mergeClassThrows(clsNode, seenClasses, 6);
        }
        if (
          props.some((p) => CALLBACK_ACCEPTING_METHODS.has(p) || p === 'replace' || p === 'replaceAll' || p === 'from' || p === 'parse') &&
          node.arguments.length > 0
        ) {
          const cbIdx = props.some((p) => p === 'replace' || p === 'replaceAll' || p === 'from' || p === 'parse') ? 1 : 0;
          if (node.arguments[cbIdx]) {
            const cbTargets = this.resolveCallableFnTargets(node.arguments[cbIdx], activeScope, passState);
            for (const fnNode of cbTargets.fnNodes) mergeFnThrown(fnNode);
            for (const bf of cbTargets.boundFns) mergeFnThrown(bf.fnNode);
          }
        }
        if (props.includes('set') && isReflectObj && node.arguments[0] && node.arguments[1]) {
          const rObjRec = extractAstRhsRec(node.arguments[0], passState, 1);
          for (const kp of evalCoercibleStringCandidates(node.arguments[1], passState, 1)) {
            const sRec = rObjRec ? lookupMetaProp(rObjRec, `${INTERNAL_SENTINEL_KEYS.SETTER_PREFIX}${kp}`, passState) : null;
            if (sRec && sRec.fnNodes) {
              for (const fnNode of sRec.fnNodes) mergeFnThrown(fnNode);
            }
          }
        }
        if (props.includes('assign') && collectObjectFlags(callee.object, passState, 1).has(OBJ_FLAG.OBJECT) && node.arguments[0]) {
          const tgtRec = extractAstRhsRec(node.arguments[0], passState, 1);
          for (let ai = 1; ai < node.arguments.length; ai += 1) {
            const srcRec = extractAstRhsRec(node.arguments[ai], passState, 1);
            if (!tgtRec || !srcRec) continue;
            for (const sk of srcRec.objProps.keys()) {
              const sRec = lookupMetaProp(tgtRec, `${INTERNAL_SENTINEL_KEYS.SETTER_PREFIX}${sk}`, passState);
              if (sRec && sRec.fnNodes) {
                for (const fnNode of sRec.fnNodes) mergeFnThrown(fnNode);
              }
            }
          }
        }
        if (!isCall && !isApply) continue;
        const isReflect = isApply && isReflectObj;
        const targetFn = isReflect ? node.arguments[0] : callee.object;
        if (!targetFn) continue;
        if (hasCallableOverflowTarget(targetFn, passState)) this.recordUnknownThrowToCatch(passState, true);
        const inner = this.resolveCallableFnTargets(targetFn, activeScope, passState);
        for (const fnNode of inner.fnNodes) mergeFnThrown(fnNode);
        for (const bf of inner.boundFns) mergeFnThrown(bf.fnNode);
        const cbArg = isReflect ? node.arguments[2] : node.arguments[1];
        const innerArgs =
          isReflect || isApply
            ? cbArg && cbArg.type === 'ArrayExpression' && Array.isArray(cbArg.elements)
              ? cbArg.elements
              : []
            : node.arguments.slice(1);
        for (const ia of innerArgs) {
          if (!ia) continue;
          const iaTargets = this.resolveCallableFnTargets(ia, activeScope, passState);
          for (const fnNode of iaTargets.fnNodes) mergeFnThrown(fnNode);
          for (const bf of iaTargets.boundFns) mergeFnThrown(bf.fnNode);
        }
      }
    }
  }

  recordThrowEffect(node, passState) {
    if (this.catchStack.length === 0 && this.fnNodeStack.length === 0) return;
    if (!node.argument) {
      this.recordUnknownThrowToCatch(passState, true);
      return;
    }
    const thrownRec = extractAstRhsRec(node.argument, passState, 1);
    if (isRecEmpty(thrownRec) || hasRecOverflowOrUnresolved(thrownRec)) {
      this.recordUnknownThrowToCatch(passState, true);
    }
    this.recordEscapeThrow(thrownRec, passState);
  }

  recordVarDeclEffect(node, passState, emit) {
    if (!node.id || !node.init) return;
    applyAstPatternBindings(node.id, node.init, passState, emit);
    if (node.id.type === 'Identifier' && AST_FUNCTION_TYPES.has(node.init.type)) {
      const nameRec = createEmptyRec();
      setPropOnTargetRec(nameRec, 'name', makeStringRec(node.id.name));
      emit(node.id.name, nameRec, true);
    }
  }

  recordAssignOrUpdateEffect(node, activeScope, passState, loopStack, emit) {
    if (node.type === 'AssignmentExpression' && node.left && node.right && TRACKED_ASSIGN_OPS.has(node.operator)) {
      const assignEmit = markNonExactIfLoopPlusAssign(node, loopStack.length > 0, passState, emit);
      const replaceInPass = this.branchDepth === 0 && loopStack.length === 0;
      passState._exportOriginAdded = false;
      applyAstPatternBindings(node.left, node.right, passState, assignEmit, {
        operator: node.operator,
        inLoop: loopStack.length > 0,
        replaceInPass,
        assignNode: node,
        enclosingFn: this.fnNodeStack.length > 0 ? this.fnNodeStack[this.fnNodeStack.length - 1].fnNode : null,
        singleUseLocalFns: this.singleUseLocalFns,
      });
      if (passState._exportOriginAdded) {
        this.roundMutated = true;
        passState._exportOriginAdded = false;
      }
      if (node.operator === '=' && node.left.type === 'Identifier') {
        recordLocalByteArrayAlias(node.left.name, node.right, passState);
        recordLocalContainerAlias(node.left.name, node.right, passState);
      }
      if (node.left.type === 'MemberExpression' && node.left.computed) {
        const lhsBase = extractAstRhsRec(node.left.object, passState, 1);
        if (lhsBase && lhsBase.flags.has(OBJ_FLAG.BYTE_ARRAY)) {
          for (const bufMut of getSharedBufferAliasMutations(node.left.object, passState)) {
            if (bufMut && bufMut.name) this.recordBinding(activeScope, bufMut.name, bufMut.rec, passState, loopStack, false);
          }
        }
      }
      this.propagateSetterAssignment(node, passState);
      return true;
    }
    if (node.type === 'UpdateExpression' && loopStack.length > 0 && node.argument?.type === 'Identifier') {
      const counterRec = createEmptyRec();
      counterRec.flags.add(OBJ_FLAG.LOOP_COUNTER);
      emit(node.argument.name, counterRec, true);
      return true;
    }
    return false;
  }

  recordPassNodeEffects(node, activeScope, passState, loopStack) {
    const emit = (n, r, forcePreserve = false) => this.recordBinding(activeScope, n, r, passState, loopStack, forcePreserve);
    if (node.type === 'VariableDeclarator') {
      this.recordVarDeclEffect(node, passState, emit);
      if (node.id && node.id.type === 'Identifier' && node.init) {
        recordLocalByteArrayAlias(node.id.name, node.init, passState);
        recordLocalContainerAlias(node.id.name, node.init, passState);
      }
      if (node.id && node.id.type === 'ObjectPattern' && node.init && patternReadsProp(node.id, 'buffer', passState)) {
        for (const bufMut of getSharedBufferAliasMutations(node.init, passState)) {
          if (bufMut && bufMut.name) this.recordBinding(activeScope, bufMut.name, bufMut.rec, passState, loopStack, false);
        }
      }
      if ((this.catchStack.length > 0 || this.fnNodeStack.length > 0) && node.id && node.id.type === 'ObjectPattern' && node.init) {
        const initRec = extractAstRhsRec(node.init, passState, 1);
        if (initRec) {
          for (const prop of node.id.properties || []) {
            if (!prop || prop.type !== 'Property') continue;
            for (const pk of extractPatternPropKeys(prop, passState)) {
              const gRec = lookupMetaProp(initRec, `${INTERNAL_SENTINEL_KEYS.GETTER_PREFIX}${pk}`, passState);
              if (gRec && gRec.fnNodes) {
                for (const fnNode of gRec.fnNodes) {
                  const t = this.fnThrownRecs.get(fnNode);
                  if (t && !isRecEmpty(t)) this.recordEscapeThrow(t, passState);
                }
              }
            }
          }
        }
      }
    } else if (node.type === 'MemberExpression') {
      const memProps = extractMemberPropertyCandidates(node, passState);
      if (memProps.includes('buffer')) {
        for (const bufMut of getSharedBufferAliasMutations(node.object, passState)) {
          if (bufMut && bufMut.name) this.recordBinding(activeScope, bufMut.name, bufMut.rec, passState, loopStack, false);
        }
      }
      if ((this.catchStack.length > 0 || this.fnNodeStack.length > 0) && memProps.length > 0) {
        const objRec = extractAstRhsRec(node.object, passState, 1);
        if (objRec) {
          const proxyGet = lookupMetaProp(objRec, INTERNAL_SENTINEL_KEYS.PROXY_GET_TRAP, passState);
          if (proxyGet && proxyGet.fnNodes) {
            for (const fnNode of proxyGet.fnNodes) {
              const t = this.fnThrownRecs.get(fnNode);
              if (t && !isRecEmpty(t)) this.recordEscapeThrow(t, passState);
            }
          }
          for (const p of memProps) {
            const gRec = lookupMetaProp(objRec, `${INTERNAL_SENTINEL_KEYS.GETTER_PREFIX}${p}`, passState);
            if (gRec && gRec.fnNodes) {
              for (const fnNode of gRec.fnNodes) {
                const t = this.fnThrownRecs.get(fnNode);
                if (t && !isRecEmpty(t)) this.recordEscapeThrow(t, passState);
              }
            }
          }
        }
      }
    } else if (this.recordAssignOrUpdateEffect(node, activeScope, passState, loopStack, emit)) {
      if (
        node.type === 'AssignmentExpression' &&
        node.left &&
        node.left.type === 'MemberExpression' &&
        (this.catchStack.length > 0 || this.fnNodeStack.length > 0)
      ) {
        const objRec = extractAstRhsRec(node.left.object, passState, 1);
        const sProps = extractMemberPropertyCandidates(node.left, passState);
        if (objRec) {
          const proxySet = lookupMetaProp(objRec, INTERNAL_SENTINEL_KEYS.PROXY_SET_TRAP, passState);
          if (proxySet && proxySet.fnNodes) {
            for (const fnNode of proxySet.fnNodes) {
              const t = this.fnThrownRecs.get(fnNode);
              if (t && !isRecEmpty(t)) this.recordEscapeThrow(t, passState);
            }
          }
          for (const p of sProps) {
            const sRec = lookupMetaProp(objRec, `${INTERNAL_SENTINEL_KEYS.SETTER_PREFIX}${p}`, passState);
            if (sRec && sRec.fnNodes) {
              for (const fnNode of sRec.fnNodes) {
                const t = this.fnThrownRecs.get(fnNode);
                if (t && !isRecEmpty(t)) this.recordEscapeThrow(t, passState);
              }
            }
          }
        }
      }
    } else if (node.type === 'AssignmentPattern' && node.left && node.right) {
      applyAstPatternBindings(node.left, node.right, passState, emit);
    } else if (node.type === 'UnaryExpression' && node.operator === 'delete') {
      applyDeleteMemberMutation(node, passState, emit, loopStack.length > 0);
    } else if (node.type === 'ThrowStatement') {
      this.recordThrowEffect(node, passState);
    } else if (node.type === 'TaggedTemplateExpression') {
      this.propagateCallThrows(node, activeScope, passState);
      this.bindCallbackTargets(node.tag, buildTaggedTemplateArgRecs(node.quasi, passState), activeScope, passState);
    } else if (node.type === 'NewExpression') {
      this.propagateCallThrows(node, activeScope, passState);
      const calleeFlags = collectObjectFlags(node.callee, passState, 1);
      if (calleeFlags.has(OBJ_FLAG.PROMISE_CTOR) && node.arguments && node.arguments[0]) {
        const channelId = makeOwnedChannelId('exec', node, passState);
        const settlerRec = makeDeferredSettlerRec(channelId);
        const { fnNodes, boundFns } = this.resolveCallableFnTargets(node.arguments[0], activeScope, passState);
        for (const fnNode of fnNodes) this.bindFnParamArgs(fnNode, [settlerRec, settlerRec], passState);
        for (const bf of boundFns) this.bindFnParamArgs(bf.fnNode, bf.args.concat([settlerRec, settlerRec]), passState);
      }
      if (calleeFlags.has(OBJ_FLAG.PROXY_CTOR) && node.arguments && node.arguments[0] && node.arguments[1]) {
        this.bindProxyTrapTargets(node.arguments[0], node.arguments[1], passState);
      }
    } else if (node.type === 'CallExpression') {
      this.propagateCallThrows(node, activeScope, passState);
      this.propagateCallArgs(node, activeScope, passState);
      this.propagateCallSetterEffects(node, passState);
      const cArgs = Array.isArray(node.arguments) ? node.arguments : [];
      const cTags = resolveAstSpecialFnTags(node.callee, passState);
      if (cTags.includes(SPECIAL_TAG.PROXY_REVOCABLE) && cArgs[0] && cArgs[1]) {
        this.bindProxyTrapTargets(cArgs[0], cArgs[1], passState);
      } else if (cTags.includes(SPECIAL_TAG.REFLECT_CONSTRUCT) && cArgs[0] && cArgs[1] && collectObjectFlags(cArgs[0], passState, 1).has(OBJ_FLAG.PROXY_CTOR)) {
        for (const c of expandAstCandidates(cArgs[1], 0, passState)) {
          if (c && c.type === 'ArrayExpression' && c.elements && c.elements[0] && c.elements[1]) {
            this.bindProxyTrapTargets(c.elements[0], c.elements[1], passState);
          }
        }
      }
      for (const mut of getInPlaceContainerMutations(node, passState, { isRecursiveWalk: true, inLoop: loopStack.length > 0 })) {
        if (loopStack.length > 0) mut.rec.flags.add(OBJ_FLAG.NON_EXACT_STRING);
        if (mut.name) {
          this.recordBinding(activeScope, mut.name, mut.rec, passState, loopStack, false);
          propagateContainerAliasMutation(mut.name, mut.rec, passState, (n, r, fp) => this.recordBinding(activeScope, n, r, passState, loopStack, fp), loopStack.length > 0);
        }
      }
      this.syncClosureMutatedToPass(activeScope, passState);
    }
  }

  widenUnconvergedScopes() {
    for (const [owner, names] of this.mutatedBindings.entries()) {
      for (const name of names) {
        const rec = owner.bindings.get(name);
        if (!rec) continue;
        rec.flags.add(OBJ_FLAG.NON_EXACT_STRING);
        if (hasTrackedStaticPayloadInRec(rec)) rec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
      }
    }
    for (const loopInfo of this.mutatedLoops) {
      const unionRec = createEmptyRec();
      for (const rec of loopInfo.loopAssigned.values()) mergeRecInto(unionRec, rec, 0);
      if (unionRec.constVals.size > 0 || unionRec.prefixVals.size > 0 || unionRec.flags.has(OBJ_FLAG.DYNAMIC_STRING)) {
        unionRec.flags.add(OBJ_FLAG.NON_EXACT_STRING);
      }
      for (const name of loopInfo.loopAssigned.keys()) {
        mergeRecIntoMap(loopInfo.loopAssigned, name, unionRec);
        const owner = loopInfo.loopAssignedOwners.get(name) || this.programScope;
        mergeRecIntoMap(owner.bindings, name, unionRec);
      }
    }
    for (const fnScope of this.mutatedFnScopes) {
      const unionRec = createEmptyRec();
      for (const rec of fnScope.paramArgs.values()) mergeRecInto(unionRec, rec, 0);
      for (const name of fnScope.paramArgs.keys()) mergeRecIntoMap(fnScope.paramArgs, name, unionRec);
    }
  }

  build() {
    this.deferredChannels = new Map();
    this.fnNodeStack = [];
    this.catchStack = [];
    this.collectDecls(this.ast, this.programScope);
    const singleBundleCtx = this.bundleCtx || { sharedScopeByNode: this.scopeByNode };
    for (let round = 0; round < MAX_FIXED_POINT_ROUNDS; round += 1) {
      this.roundMutated = false;
      this.branchDepth = 0;
      this.mutatedLoops.clear();
      this.mutatedFnScopes.clear();
      this.mutatedBindings.clear();
      const passState = createScannerState(singleBundleCtx);
      passState.fpRound = round;
      passState.deferredChannels = this.deferredChannels;
      passState._idempotentPushSlots = this.idempotentPushSlots;
      this.collectPass(this.ast, this.programScope, passState, [], []);
      if (singleBundleCtx.sawBlobUrlFlipped) {
        singleBundleCtx.sawBlobUrlFlipped = false;
        this.roundMutated = true;
      }
      if (!this.roundMutated) break;
    }
    if (this.roundMutated) this.widenUnconvergedScopes();
    return { scopeByNode: this.scopeByNode, programScope: this.programScope, deferredChannels: this.deferredChannels, bundleCtx: singleBundleCtx };
  }
}

function isPureNumericPlusAssign(lhsName, rhsNode, state) {
  if (rhsNode && isPureNumericExpr(rhsNode)) {
    const prev = getBindingRec(state, lhsName);
    if (!prev || (prev.constVals.size === 0 && prev.prefixVals.size === 0 && !prev.flags.has(OBJ_FLAG.DYNAMIC_STRING))) {
      return true;
    }
  }
  return false;
}

function markNonExactIfLoopPlusAssign(node, inLoop, state, emitFn) {
  if (!inLoop || node.operator !== '+=' || !node.left || node.left.type !== 'Identifier') return emitFn;
  if (isPureNumericPlusAssign(node.left.name, node.right, state)) return emitFn;
  return (n, r, forcePreserve) => {
    r.flags.add(OBJ_FLAG.NON_EXACT_STRING);
    r.flags.add(OBJ_FLAG.DYNAMIC_STRING);
    emitFn(n, r, forcePreserve);
  };
}

function isStrictNavigationUriTarget(nodeLeft, matchedTarget, state) {
  if (matchedTarget === 'protocol' || matchedTarget === 'location') return true;
  if (nodeLeft && nodeLeft.type === 'MemberExpression') {
    return collectObjectFlags(nodeLeft.object, state).has(OBJ_FLAG.LOCATION);
  }
  return false;
}

function collectUriAssignmentCandidates(node, state) {
  const rhsCandidates = evalCoercibleStringCandidates(node.right, state, 0);
  const rhsParts = evalStringPrefixParts(node.right, state, 0);
  const allToCheck = [...rhsCandidates, ...rhsParts.exact, ...rhsParts.prefixes];
  if (node.operator === '+=') {
    const lhsAll = dedupeStrings([
      ...evalCoercibleStringCandidates(node.left, state, 0),
      ...evalStringPrefixParts(node.left, state, 0).prefixes,
    ]);
    const rhsAll = dedupeStrings([...rhsCandidates, ...rhsParts.prefixes]);
    for (const l of lhsAll) {
      for (const r of rhsAll) allToCheck.push(l + r);
    }
  }
  return dedupeStrings(allToCheck);
}

const NODE_SINK_CHECKERS = freezeNullProto({
  WithStatement: (w) => w.violations.push('Forbidden with statement sink'),
  ImportDeclaration: (w) => w.violations.push('Forbidden static import declaration sink'),
  ExportNamedDeclaration: (w, node) => {
    if (node.source) w.violations.push('Forbidden static module re-export sink');
  },
  ExportAllDeclaration: (w) => w.violations.push('Forbidden static module re-export sink'),
  ObjectPattern: (w, node) =>
    checkAstObjectPattern(node, w.violations, {
      isReflectTarget: w.reflectPatterns.has(node),
      isPrivilegedTarget: w.privilegedPatterns.has(node),
      state: w.state,
    }),
  Identifier: (w, node, parent, parentKey) => w.checkIdentifierSink(node, parent, parentKey),
  MemberExpression: (w, node, parent, parentKey) => w.checkMemberSink(node, parent, parentKey),
  AssignmentExpression: (w, node) => w.checkDangerousUriAssignment(node),
  CallExpression: (w, node) => checkAstCallNode(node, w.violations, w.state),
  NewExpression: (w, node) => checkAstCallNode(node, w.violations, w.state),
  TaggedTemplateExpression: (w, node) => checkAstTaggedTemplate(node, w.violations, w.state),
  ImportExpression: (w) => w.violations.push('Forbidden dynamic import() sink'),
});

const MAX_BUNDLE_FP_ROUNDS = 6;
const MAX_BUNDLE_AST_NODES = 1000000;
const MAX_JSON_MODULE_DEPTH = 64;
const DEFAULT_DESKTOP_WRAPPER_PARAMS = Object.freeze(['module', 'exports', 'require']);
const BUNDLE_SHEBANG_PREFIX_RE = /^#![^\r\n\u2028\u2029]*(?:\r\n|[\r\n\u2028\u2029])?/;
const BUNDLE_FORBIDDEN_RAW_SOURCE_RE = /[\u2028\u2029]|<\/script|<!--|-->/i;
const BUNDLE_DANGEROUS_JSON_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function evalStaticIndicatorString(node, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 8) return null;
  if (node.type === 'Literal' && typeof node.value === 'string') return node.value;
  if (node.type === 'TemplateLiteral' && (!node.expressions || node.expressions.length === 0)) {
    const q = node.quasis && node.quasis[0];
    return q && q.value && typeof q.value.cooked === 'string' ? q.value.cooked : null;
  }
  if (node.type === 'BinaryExpression' && node.operator === '+') {
    const l = evalStaticIndicatorString(node.left, depth + 1);
    const r = evalStaticIndicatorString(node.right, depth + 1);
    return l !== null && r !== null ? l + r : null;
  }
  return null;
}

function isMemberPropNamed(memberNode, targetName) {
  if (!memberNode || memberNode.type !== 'MemberExpression' || !memberNode.property) return false;
  if (!memberNode.computed) return memberNode.property.type === 'Identifier' && memberNode.property.name === targetName;
  return evalStaticIndicatorString(memberNode.property) === targetName;
}

function isSuspiciousProtoKeyExpr(keyNode) {
  if (!keyNode || typeof keyNode !== 'object') return true;
  const val = evalStaticIndicatorString(keyNode);
  if (val === null) return true;
  return val === '__proto__' || val === 'setPrototypeOf';
}

function hasProtoMutationIndicator(node) {
  if (!node || typeof node !== 'object') return false;
  if (node.type === 'Identifier' && node.name === 'setPrototypeOf') return true;
  if (node.type === 'Literal' && (node.value === 'setPrototypeOf' || node.value === '__proto__')) return true;
  if (node.type === 'BinaryExpression' && node.operator === '+') {
    const folded = evalStaticIndicatorString(node);
    if (folded === 'setPrototypeOf' || folded === '__proto__') return true;
  }
  if (node.type === 'MemberExpression' && node.computed) {
    const propStr = evalStaticIndicatorString(node.property);
    if (propStr === 'setPrototypeOf' || propStr === '__proto__') return true;
  }
  if (node.type === 'AssignmentExpression' && isMemberPropNamed(node.left, '__proto__')) return true;
  if (node.type === 'CallExpression' && node.callee && node.callee.type === 'MemberExpression') {
    const args = Array.isArray(node.arguments) ? node.arguments : [];
    if (isMemberPropNamed(node.callee, 'defineProperty') && isSuspiciousProtoKeyExpr(args[1])) {
      return true;
    }
    if (isMemberPropNamed(node.callee, 'defineProperties')) {
      if (!args[1] || args[1].type !== 'ObjectExpression' || !Array.isArray(args[1].properties)) return true;
      return args[1].properties.some((pr) => {
        if (!pr || pr.type !== 'Property' || !pr.key) return true;
        if (!pr.computed && pr.key.type === 'Identifier') return pr.key.name === '__proto__';
        return isSuspiciousProtoKeyExpr(pr.key);
      });
    }
    if (
      node.callee.object &&
      node.callee.object.type === 'Identifier' &&
      node.callee.object.name === 'Reflect' &&
      isMemberPropNamed(node.callee, 'set') &&
      isSuspiciousProtoKeyExpr(args[1])
    ) {
      return true;
    }
  }
  return false;
}

function isObjectCreateNullExpr(initNode, state) {
  if (!initNode || initNode.type !== 'CallExpression') return false;
  const args = Array.isArray(initNode.arguments) ? initNode.arguments : [];
  if (args.length !== 1 || !args[0] || args[0].type !== 'Literal' || args[0].value !== null) return false;
  const cc = initNode.callee;
  if (!cc || cc.type !== 'MemberExpression' || cc.computed) return false;
  if (!cc.property || cc.property.type !== 'Identifier' || cc.property.name !== 'create') return false;
  if (!cc.object || cc.object.type !== 'Identifier' || cc.object.name !== 'Object') return false;
  return collectObjectFlags(cc.object, state).has(OBJ_FLAG.OBJECT);
}

function isPureNumericOverflowRec(rec) {
  if (!rec || (rec.numVals.size === 0 && !rec.flags.has(OBJ_FLAG.PURE_NUMERIC))) return false;
  return !(
    rec.constVals.size > 0 ||
    rec.prefixVals.size > 0 ||
    rec.coercedVals.size > 0 ||
    rec.objProps.size > 0 ||
    (rec.metaProps && rec.metaProps.size > 0) ||
    rec.arrItems.length > 0 ||
    Boolean(rec.objOverflow) ||
    Boolean(rec.arrOverflow) ||
    rec.fnNodes.length > 0 ||
    rec.classNodes.length > 0 ||
    rec.boundFnNodes.length > 0 ||
    rec.specialTags.size > 0 ||
    rec.boundCalls.length > 0 ||
    rec.protoRefs.size > 0 ||
    rec.flags.has(OBJ_FLAG.DYNAMIC_STRING) ||
    rec.flags.has(OBJ_FLAG.NON_EXACT_STRING) ||
    rec.flags.has(OBJ_FLAG.HAS_UNRESOLVED_VALUE) ||
    rec.flags.has(OBJ_FLAG.HAS_NON_STR_NUM_PRIMITIVE) ||
    rec.flags.has(OBJ_FLAG.CALLABLE_OVERFLOW)
  );
}

function isPureNumericOverflowPropExpr(propNode, state, depth = 0) {
  if (!propNode || depth > 8) return false;
  if (isGuaranteedNumericResultExpr(propNode)) return true;
  if (propNode.type === 'Identifier') {
    return isPureNumericOverflowRec(getBindingRec(state, propNode.name));
  }
  if (propNode.type === 'MemberExpression' && !propNode.computed) {
    return isPureNumericOverflowRec(evalMemberAccessRec(propNode, state, 1));
  }
  if (propNode.type === 'BinaryExpression' && (propNode.operator === '+' || PURE_NUMERIC_BINARY_OPS.has(propNode.operator))) {
    return (
      isPureNumericOverflowPropExpr(propNode.left, state, depth + 1) &&
      isPureNumericOverflowPropExpr(propNode.right, state, depth + 1)
    );
  }
  return false;
}

function isPureNumericOverflowProperty(node, state) {
  if (!node || !node.computed || !node.property) return false;
  if (isPrivilegedComputedReceiverFlags(collectObjectFlags(node.object, state))) return false;
  return isPureNumericOverflowPropExpr(node.property, state, 0);
}

class AstSinkAnalyzer {
  constructor(ast, scopeByNode, programScope = null, deferredChannels = null, {
    bundleCtx = null,
    moduleKey = null,
    prunedSubtrees = null,
    enforceBundleModuleGuards = false,
    lineOffset = 0,
  } = {}) {
    this.ast = ast;
    this.scopeByNode = scopeByNode;
    this.programScope = programScope || scopeByNode.get(ast) || null;
    this.bundleCtx = bundleCtx || { sharedScopeByNode: scopeByNode };
    this.moduleKey = moduleKey || null;
    this.prunedSubtrees = prunedSubtrees || null;
    this.enforceBundleModuleGuards = Boolean(enforceBundleModuleGuards);
    this.lineOffset = typeof lineOffset === 'number' && lineOffset > 0 ? lineOffset : 0;
    this.state = createScannerState(this.bundleCtx);
    this.state._idempotentPushSlots = new WeakMap();
    this.state.evalScopeInfo = this.programScope;
    this.state.moduleKey = this.moduleKey;
    if (this.bundleCtx && this.bundleCtx.moduleInitialExportsRecs && this.moduleKey && this.bundleCtx.moduleInitialExportsRecs.has(this.moduleKey)) {
      const initExp = this.bundleCtx.moduleInitialExportsRecs.get(this.moduleKey);
      this.state.moduleThisRec = initExp;
      this.state.thisRec = initExp;
      applyBindingRec('exports', initExp, this.state, false);
      const modObj = createEmptyRec();
      modObj.cjsModuleMods.add(this.moduleKey);
      setPropOnTargetRec(modObj, 'exports', this.bundleCtx.moduleExportRecs.get(this.moduleKey) || initExp);
      applyBindingRec('module', modObj, this.state, false);
    }
    if (deferredChannels instanceof Map) {
      for (const [chId, chRec] of deferredChannels.entries()) {
        this.state.deferredChannels.set(chId, cloneRec(chRec, 0));
      }
    }
    this.violations = [];
    this.diagnosticEntries = [];
    this.reflectPatterns = new Set();
    this.privilegedPatterns = new Set();
    this.scopeStack = [];
    this.declKindStack = [];
    this.branchDepth = 0;
    this.loopDepth = 0;
    this.argumentsDepth = 0;
  }

  seedHoistedFunctions(scopeInfo) {
    if (!scopeInfo || !scopeInfo.fnNodesByName || scopeInfo.fnNodesByName.size === 0) return;
    for (const [fnName, fnList] of scopeInfo.fnNodesByName.entries()) {
      const fnRec = createEmptyRec();
      for (const fnNode of fnList) {
        if (fnNode && fnNode.type === 'FunctionDeclaration' && fnRec.fnNodes.length < MAX_FN_NODES) {
          fnRec.fnNodes.push(fnNode);
        }
      }
      if (scopeInfo.overflowedFnNames && scopeInfo.overflowedFnNames.has(fnName)) {
        fnRec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
        fnRec.flags.add(OBJ_FLAG.CALLABLE_OVERFLOW);
      }
      if (fnRec.fnNodes.length > 0 || fnRec.flags.has(OBJ_FLAG.CALLABLE_OVERFLOW)) {
        applyBindingRec(fnName, fnRec, this.state, true);
      }
    }
  }

  seedLoopAssigned(loopInfo) {
    if (!loopInfo || loopInfo.loopAssigned.size === 0) return;
    for (const [name, rec] of loopInfo.loopAssigned.entries()) applyBindingRec(name, rec, this.state, true);
  }

  findEnclosingClassNode() {
    for (let i = this.scopeStack.length - 1; i >= 0; i -= 1) {
      if (this.scopeStack[i].kind === SCOPE_KIND.CLASS && this.scopeStack[i].classNode) {
        return this.scopeStack[i].classNode;
      }
    }
    return null;
  }

  enterFunctionScope(node, ownScopeInfo, parent = null) {
    const frame = createScopeFrame(SCOPE_KIND.FUNCTION);
    frame.prevEvalScopeInfo = this.state.evalScopeInfo || null;
    frame.prevThisRec = this.state.thisRec || null;
    this.scopeStack.push(frame);
    this.branchDepth = 0;
    if (ownScopeInfo) this.state.evalScopeInfo = ownScopeInfo;
    if (node.type !== 'ArrowFunctionExpression') {
      if (parent && parent.type === 'MethodDefinition') {
        if (parent.static) {
          const clsNode = this.findEnclosingClassNode();
          this.state.thisRec = clsNode ? evalClassStaticRec(clsNode, this.state, 0) : null;
        }
      } else {
        this.state.thisRec = null;
      }
      this.argumentsDepth += 1;
      frame.incArgumentsDepth = true;
    }
    injectOuterLexicalBindings(frame, ownScopeInfo, this.state);
    if (node.id && node.id.type === 'Identifier') declareLocalInFrame(frame, node.id.name, this.state, { clearNow: true });
    for (const param of node.params || []) {
      for (const name of collectPatternBindingNames(param, [], 0, this.state)) declareLocalInFrame(frame, name, this.state, { clearNow: true });
    }
    if (ownScopeInfo) {
      for (const [pName, pRec] of ownScopeInfo.paramArgs.entries()) applyBindingRec(pName, pRec, this.state, true);
      this.seedHoistedFunctions(ownScopeInfo);
    }
    if (frame.prevEvalScopeInfo !== this.state.evalScopeInfo || frame.prevThisRec !== this.state.thisRec) {
      bumpEvalMemoEpoch(this.state);
    }
  }

  enterVisitScope(node, ownScopeInfo, parent = null) {
    if (AST_FUNCTION_TYPES.has(node.type)) {
      this.enterFunctionScope(node, ownScopeInfo, parent);
      return true;
    }
    if (ownScopeInfo && ownScopeInfo.kind === SCOPE_KIND.DEFERRED) {
      const frame = createScopeFrame(SCOPE_KIND.DEFERRED);
      frame.prevEvalScopeInfo = this.state.evalScopeInfo || null;
      frame.prevThisRec = this.state.thisRec || null;
      this.scopeStack.push(frame);
      this.branchDepth = 0;
      this.state.evalScopeInfo = ownScopeInfo;
      this.state.thisRec = null;
      this.argumentsDepth += 1;
      frame.incArgumentsDepth = true;
      injectOuterLexicalBindings(frame, ownScopeInfo, this.state);
      this.seedHoistedFunctions(ownScopeInfo);
      return true;
    }
    if (node.type === 'CatchClause') {
      const cFrame = createScopeFrame(SCOPE_KIND.CATCH);
      cFrame.prevEvalScopeInfo = this.state.evalScopeInfo || null;
      cFrame.prevThisRec = this.state.thisRec || null;
      this.scopeStack.push(cFrame);
      if (ownScopeInfo) this.state.evalScopeInfo = ownScopeInfo;
      if (node.param) {
        for (const name of collectPatternBindingNames(node.param)) declareLocalInFrame(cFrame, name, this.state, { clearNow: true });
      }
      if (ownScopeInfo && ownScopeInfo.paramArgs) {
        for (const [pName, pRec] of ownScopeInfo.paramArgs.entries()) applyBindingRec(pName, pRec, this.state, true);
      }
      this.seedHoistedFunctions(ownScopeInfo);
      return true;
    }
    if (node.type === 'StaticBlock' || AST_BLOCK_SCOPE_TYPES.has(node.type)) {
      const kind = node.type === 'StaticBlock' ? SCOPE_KIND.STATIC_BLOCK : SCOPE_KIND.BLOCK;
      const frame = createScopeFrame(kind);
      frame.prevEvalScopeInfo = this.state.evalScopeInfo || null;
      frame.prevThisRec = this.state.thisRec || null;
      this.scopeStack.push(frame);
      if (ownScopeInfo) this.state.evalScopeInfo = ownScopeInfo;
      if (node.type === 'StaticBlock') {
        this.state.thisRec = null;
        this.argumentsDepth += 1;
        frame.incArgumentsDepth = true;
      }
      this.seedHoistedFunctions(ownScopeInfo);
      return true;
    }
    return false;
  }

  exitVisitScope(frame) {
    const scopeChanged = frame.prevEvalScopeInfo !== this.state.evalScopeInfo || frame.prevThisRec !== this.state.thisRec;
    restoreScopeFrame(frame, this.state);
    this.state.evalScopeInfo = frame.prevEvalScopeInfo || null;
    this.state.thisRec = frame.prevThisRec || null;
    if (frame.incArgumentsDepth) this.argumentsDepth -= 1;
    if (scopeChanged) bumpEvalMemoEpoch(this.state);
  }

  resolveUriAssignTarget(leftNode) {
    if (leftNode.type === 'Identifier' && leftNode.name === 'location') return 'location';
    if (leftNode.type !== 'MemberExpression') return null;
    const props = extractMemberPropertyCandidates(leftNode, this.state);
    return props.find((p) => URL_PROP_NAMES.has(p) || p === 'location') || null;
  }

  checkSetterAssignmentSink(node) {
    if (!node.left || !node.right) return;
    const rhsRec = extractAstRhsRec(node.right, this.state, 1);
    const isDirect = node.left.type === 'MemberExpression';
    if (node.left && node.left.type === 'MemberExpression') {
      const pathInfo = extractContainerAccessPath(node.left.object, this.state);
      if (pathInfo && pathInfo.truncated) {
        const rootRec = resolveContainerRootRec(pathInfo, this.state);
        if (
          rootRec &&
          (rootRec.flags.has(OBJ_FLAG.CALLABLE_OVERFLOW) || rootRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW)) &&
          isArgSinkDangerousForTruncatedCallee(extractAstRhsRec(node.right, this.state, 1))
        ) {
          this.violations.push('Forbidden truncated callable target sink');
        }
      }
    }
    walkSetterPatternTargets(node.left, rhsRec, this.state, (objRec, props, valRec, memberNode) => {
      const propValRawList = props.length > 0
        ? props.map((prop) => ({
            prop,
            valRec: isDirect ? null : valRec,
            rawValNode: isDirect ? node.right : null,
          }))
        : (isDirect && memberNode && memberNode.computed
            ? [{ prop: null, valRec: null, rawValNode: node.right }]
            : []);
      if (
        isDirect &&
        props.length > 0 &&
        memberNode &&
        memberNode.computed &&
        hasNonExactPropertyFlag(memberNode.property, this.state)
      ) {
        propValRawList.push({ prop: null, valRec: null, rawValNode: node.right });
      }
      if (propValRawList.length > 0) {
        checkSetterPropsSink(objRec, propValRawList, this.violations, this.state);
      }
    });
  }

  checkDangerousUriAssignment(node) {
    this.checkSetterAssignmentSink(node);
    if (!node.left || !node.right) return;
    const matchedTarget = this.resolveUriAssignTarget(node.left);
    if (!matchedTarget) return;
    const rootState = getRootEvalState(this.state);
    if (rootState) rootState.foldOverflow = false;
    const rhsRec = extractAstRhsRec(node.right, this.state, 0);
    if (rhsRec.flags.has(OBJ_FLAG.DANGEROUS_BLOB_URL)) {
      this.violations.push(`Forbidden dangerous Blob URL assignment sink: ${matchedTarget}`);
    }
    if (rhsRec.flags.has(OBJ_FLAG.NON_EXACT_STRING)) {
      this.violations.push(`Forbidden dynamic dangerous URI assignment sink: ${matchedTarget}`);
    }
    if (matchedTarget === 'action' && isSafePlainObjWithoutCoercionHooks(rhsRec)) {
      if (rootState) rootState.foldOverflow = false;
      return;
    }
    if (recHasSinkCoercionRisk(rhsRec, this.state)) {
      this.violations.push(`Forbidden truncated dangerous URI assignment sink: ${matchedTarget}`);
    }
    const deduped = collectUriAssignmentCandidates(node, this.state);
    const allowBareProtocol = matchedTarget === 'protocol';
    for (const rhsVal of deduped) {
      if (isDangerousUriString(rhsVal, { allowBareProtocol })) {
        this.violations.push(`Forbidden dangerous URI assignment sink: ${matchedTarget}`);
      }
    }
    if (deduped.length === 0 && isStrictNavigationUriTarget(node.left, matchedTarget, this.state)) {
      this.violations.push(`Forbidden unresolved dynamic URI assignment sink: ${matchedTarget}`);
    }
    if (rootState && rootState.foldOverflow) {
      this.violations.push(`Forbidden truncated dangerous URI assignment sink: ${matchedTarget}`);
      rootState.foldOverflow = false;
    }
  }

  checkIdentifierSink(node, parent, parentKey) {
    if (isNonValueIdentPosition(parent, parentKey)) return;
    if (FORBIDDEN_CALL_NAMES.has(node.name) || FORBIDDEN_WORKER_NAMES.has(node.name)) {
      this.violations.push(`Forbidden dynamic code reference: ${node.name}`);
    }
    if (this.enforceBundleModuleGuards) {
      if (node.name === 'arguments' && this.argumentsDepth === 0) {
        this.violations.push('Forbidden module-level arguments reference');
      }
      if (node.name === 'require') {
        const isDirectCallCallee = parent && parent.type === 'CallExpression' && parentKey === 'callee';
        if (!isDirectCallCallee) {
          this.violations.push('Forbidden dynamic require sink');
        }
      }
    }
  }

  isSafeNullProtoComputedWrite(node, parent, parentKey) {
    if (!parent || parent.type !== 'AssignmentExpression' || parentKey !== 'left' || parent.operator !== '=') {
      return false;
    }
    if (this.bundleCtx && this.bundleCtx.hasSetPrototypeOf) return false;
    if (!node.object || node.object.type !== 'Identifier') return false;
    const name = node.object.name;
    let declaredNullProto = false;
    for (let i = this.scopeStack.length - 1; i >= 0; i -= 1) {
      const fr = this.scopeStack[i];
      if (fr.locals && fr.locals.has(name)) {
        declaredNullProto = Boolean(fr.nullProtoNames && fr.nullProtoNames.has(name));
        break;
      }
    }
    if (!declaredNullProto) return false;
    const objFlags = collectObjectFlags(node.object, this.state);
    if (
      isPrivilegedComputedReceiverFlags(objFlags) ||
      objFlags.has(OBJ_FLAG.ARRAY_PROTO) ||
      objFlags.has(OBJ_FLAG.MAP_INSTANCE) ||
      objFlags.has(OBJ_FLAG.SET_INSTANCE) ||
      objFlags.has(OBJ_FLAG.DOM_EL)
    ) {
      return false;
    }
    const objRec = getBindingRec(this.state, name);
    if (objRec) {
      if (objRec.protoRefs.size > 0 || hasMetaProp(objRec, INTERNAL_SENTINEL_KEYS.PROXY_SET_TRAP)) return false;
      if (objRec.metaProps) {
        for (const k of objRec.metaProps.keys()) {
          if (typeof k === 'string' && k.startsWith(INTERNAL_SENTINEL_KEYS.SETTER_PREFIX)) return false;
        }
      }
    }
    const propRec = extractAstRhsRec(node.property, this.state, 1);
    if (
      propRec &&
      (propRec.flags.has(OBJ_FLAG.CALLABLE_OVERFLOW) ||
        propRec.flags.has(OBJ_FLAG.DANGEROUS_BLOB_URL) ||
        propRec.flags.has(OBJ_FLAG.EXECUTABLE_BLOB))
    ) {
      return false;
    }
    return true;
  }

  checkMemberSink(node, parent = null, parentKey = null) {
    if (node.computed && isGuaranteedNumericResultExpr(node.property)) return;
    if (node.computed) this.state.foldOverflow = false;
    checkAstMemberNode(node, this.violations, this.state);
    if (
      node.computed &&
      this.state.foldOverflow &&
      !isPureNumericOverflowProperty(node, this.state) &&
      !this.isSafeNullProtoComputedWrite(node, parent, parentKey)
    ) {
      this.violations.push('Forbidden truncated computed property sink');
    }
  }

  recordDiagnosticLocs(node, startIdx) {
    const start = node && node.loc && node.loc.start ? node.loc.start : null;
    const rawLine = start && typeof start.line === 'number' ? start.line - this.lineOffset : null;
    const line = rawLine !== null && rawLine >= 1 ? rawLine : null;
    const column = start && typeof start.column === 'number' && start.column >= 0 ? start.column : null;
    for (let i = startIdx; i < this.violations.length; i += 1) {
      this.diagnosticEntries.push({
        rawMessage: this.violations[i],
        file: this.moduleKey || null,
        line,
        column,
      });
    }
  }

  checkCurrentNodeSinks(node, parent, parentKey) {
    const checker = NODE_SINK_CHECKERS[node.type];
    if (!checker) return;
    const prevLen = this.violations.length;
    checker(this, node, parent, parentKey);
    if (this.violations.length > prevLen) {
      this.recordDiagnosticLocs(node, prevLen);
    }
  }

  visitForIter(node, ownScopeInfo) {
    this.visit(node.right, node, 'right');
    const iterPattern = getAstForIterTargetPattern(node);
    const isIterDecl = Boolean(node.left && node.left.type === 'VariableDeclaration');
    const iterFrame = isIterDecl ? resolveDeclTargetFrame(this.scopeStack, node.left.kind || 'var') : null;
    this.visit(node.left, node, 'left');
    if (iterPattern && iterFrame) {
      for (const name of collectPatternBindingNames(iterPattern)) declareLocalInFrame(iterFrame, name, this.state, { clearNow: true });
    }
    if (iterPattern) {
      const prevLen = this.violations.length;
      for (const srcRec of extractAstForIterSourceRecs(node, this.state)) {
        applyPatternFromRec(iterPattern, srcRec, this.state, (name, rec) => applyBindingRec(name, rec, this.state, true));
        walkSetterPatternTargets(iterPattern, srcRec, this.state, (objRec, props, valRec) => {
          checkSetterPropsSink(objRec, props.map((prop) => ({ prop, valRec, rawValNode: null })), this.violations, this.state);
        });
      }
      if (this.violations.length > prevLen) {
        this.recordDiagnosticLocs(node, prevLen);
      }
    }
    this.seedLoopAssigned(ownScopeInfo);
    this.branchDepth += 1;
    this.loopDepth += 1;
    this.visit(node.body, node, 'body');
    this.loopDepth -= 1;
    this.branchDepth -= 1;
  }

  visitForStandardLoop(node, ownScopeInfo) {
    this.visit(node.init, node, 'init');
    this.seedLoopAssigned(ownScopeInfo);
    this.branchDepth += 1;
    this.loopDepth += 1;
    this.visit(node.test, node, 'test');
    this.visit(node.update, node, 'update');
    this.visit(node.body, node, 'body');
    this.loopDepth -= 1;
    this.branchDepth -= 1;
  }

  visitClassBodyChildren(node) {
    if (node.superClass) this.visit(node.superClass, node, 'superClass');
    const classScope = this.scopeByNode.get(node);
    const frame = createScopeFrame(SCOPE_KIND.CLASS);
    frame.classNode = node;
    frame.prevEvalScopeInfo = this.state.evalScopeInfo || null;
    frame.prevThisRec = this.state.thisRec || null;
    this.scopeStack.push(frame);
    if (classScope) this.state.evalScopeInfo = classScope;
    if (node.type === 'ClassExpression' && node.id && node.id.type === 'Identifier') {
      declareLocalInFrame(frame, node.id.name, this.state, { clearNow: true });
    }
    this.state.thisRec = evalClassInstanceRec(node, [], this.state, 0);
    if (node.body) this.visit(node.body, node, 'body');
    this.exitVisitScope(this.scopeStack.pop());
  }

  visitPropertyDefinition(node) {
    if (node.key) this.visit(node.key, node, 'key');
    if (!node.value) return;
    const fieldScope = this.scopeByNode.get(node);
    if (fieldScope) {
      const savedBranchDepth = this.branchDepth;
      this.enterVisitScope(node, fieldScope);
      this.visit(node.value, node, 'value');
      this.exitVisitScope(this.scopeStack.pop());
      this.branchDepth = savedBranchDepth;
      return;
    }
    this.visit(node.value, node, 'value');
  }

  visitChildren(node, ownScopeInfo) {
    if (node.type === 'ForOfStatement' || node.type === 'ForInStatement') {
      this.visitForIter(node, ownScopeInfo);
      return;
    }
    if (node.type === 'ForStatement') {
      this.visitForStandardLoop(node, ownScopeInfo);
      return;
    }
    if (node.type === 'IfStatement' || node.type === 'ConditionalExpression') {
      this.visit(node.test, node, 'test');
      this.branchDepth += 1;
      runBranchingBindings(
        this.state,
        () => this.visit(node.consequent, node, 'consequent'),
        node.alternate ? () => this.visit(node.alternate, node, 'alternate') : null
      );
      this.branchDepth -= 1;
      return;
    }
    if (node.type === 'ClassDeclaration' || node.type === 'ClassExpression') {
      this.visitClassBodyChildren(node);
      return;
    }
    const isWhileLoop = node.type === 'WhileStatement' || node.type === 'DoWhileStatement';
    if (isWhileLoop) {
      this.seedLoopAssigned(ownScopeInfo);
      this.loopDepth += 1;
    }
    for (const key of Object.keys(node)) {
      if (NON_VALUE_SKIP_KEYS.has(key)) continue;
      const cond = isAstConditionalChild(node, key);
      if (cond) this.branchDepth += 1;
      this.visit(node[key], node, key);
      if (cond) this.branchDepth -= 1;
    }
    if (isWhileLoop) this.loopDepth -= 1;
  }

  applyPostVisitAssign(node) {
    const baseEmit = (name, rec, forcePreserve) => {
      const preserve = forcePreserve || shouldPreserveInScopeStack(this.scopeStack, name, this.branchDepth > 0, false);
      applyBindingRec(name, rec, this.state, preserve);
    };
    const emit = markNonExactIfLoopPlusAssign(node, this.loopDepth > 0, this.state, baseEmit);
    applyAstPatternBindings(node.left, node.right || null, this.state, emit, {
      operator: node.operator,
      inLoop: this.loopDepth > 0,
    });
    if (node.left.type === 'MemberExpression' && node.left.computed) {
      const lhsBase = extractAstRhsRec(node.left.object, this.state, 1);
      if (lhsBase && lhsBase.flags.has(OBJ_FLAG.BYTE_ARRAY)) {
        for (const bufMut of getSharedBufferAliasMutations(node.left.object, this.state)) {
          if (bufMut && bufMut.name) applyBindingRec(bufMut.name, bufMut.rec, this.state, true);
        }
      }
    }
  }

  applyPostVisitAssignPattern(node) {
    const topFrame = this.scopeStack.length > 0 ? this.scopeStack[this.scopeStack.length - 1] : null;
    if (topFrame && node.left.type === 'Identifier') declareLocalInFrame(topFrame, node.left.name, this.state);
    applyAstPatternBindings(node.left, node.right || null, this.state, (name, rec) => applyBindingRec(name, rec, this.state, true));
  }

  applyPostVisitCallEffects(node) {
    const safeArgs = Array.isArray(node.arguments) ? node.arguments : [];
    const calleeRec = extractAstRhsRec(node.callee, this.state, 1);
    let targetIds = calleeRec && calleeRec.settlerIds.size > 0 ? calleeRec.settlerIds : null;
    let valRec = safeArgs[0] ? extractAstRhsRec(safeArgs[0], this.state, 1) : null;
    let forceOverflow = Boolean(calleeRec && calleeRec.flags.has(OBJ_FLAG.FOLD_OVERFLOW));
    if (!targetIds && node.callee && node.callee.type === 'MemberExpression') {
      const props = extractMemberPropertyCandidates(node.callee, this.state);
      if (props.includes('call') || props.includes('apply')) {
        const objRec = extractAstRhsRec(node.callee.object, this.state, 1);
        if (objRec && objRec.settlerIds.size > 0) {
          targetIds = objRec.settlerIds;
          forceOverflow = true;
        } else if (collectObjectFlags(node.callee.object, this.state, 1).has(OBJ_FLAG.REFLECT) && safeArgs[0]) {
          const firstArgRec = extractAstRhsRec(safeArgs[0], this.state, 1);
          if (firstArgRec && firstArgRec.settlerIds.size > 0) {
            targetIds = firstArgRec.settlerIds;
            forceOverflow = true;
          }
        }
      }
    }
    if (targetIds) {
      if (forceOverflow) {
        valRec = valRec ? cloneRec(valRec, 0) : createEmptyRec();
        valRec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
      }
      if (valRec && !isRecEmpty(valRec)) {
        let mutated = false;
        for (const chId of targetIds) {
          if (mergeRecIntoMap(this.state.deferredChannels, chId, valRec)) mutated = true;
        }
        if (mutated) bumpEvalMemoEpoch(this.state);
      }
    }
    for (const mut of getInPlaceContainerMutations(node, this.state, { isRecursiveWalk: true, inLoop: this.loopDepth > 0 })) {
      if (this.loopDepth > 0) mut.rec.flags.add(OBJ_FLAG.NON_EXACT_STRING);
      if (mut.name) {
      applyBindingRec(mut.name, mut.rec, this.state, true);
      propagateContainerAliasMutation(mut.name, mut.rec, this.state, (n, r, fp) => applyBindingRec(n, r, this.state, fp), this.loopDepth > 0);
    }
    }
  }

  applyPostVisitBindings(node) {
    if (node.type === 'VariableDeclarator' && node.id && node.init) {
      const curEvalScope = this.state.evalScopeInfo || this.programScope;
      applyAstPatternBindings(node.id, node.init, this.state, (name, rec, forcePreserve) => {
        const owner = curEvalScope ? findOwnerScopeInfo(curEvalScope, name, this.programScope) : null;
        const isClosureMutated = Boolean(owner && owner.closureMutated && owner.closureMutated.has(name));
        applyBindingRec(name, rec, this.state, forcePreserve || this.branchDepth > 0 || isClosureMutated);
        if (isClosureMutated && owner.bindings.has(name)) {
          applyBindingRec(name, owner.bindings.get(name), this.state, true);
        }
      });
      if (node.id.type === 'Identifier') {
        recordLocalContainerAlias(node.id.name, node.init, this.state);
      }
      if (node.id.type === 'ObjectPattern' && patternReadsProp(node.id, 'buffer', this.state)) {
        for (const bufMut of getSharedBufferAliasMutations(node.init, this.state)) {
          if (bufMut && bufMut.name) applyBindingRec(bufMut.name, bufMut.rec, this.state, true);
        }
      }
    } else if (node.type === 'MemberExpression') {
      if (extractMemberPropertyCandidates(node, this.state).includes('buffer')) {
        for (const bufMut of getSharedBufferAliasMutations(node.object, this.state)) {
          if (bufMut && bufMut.name) applyBindingRec(bufMut.name, bufMut.rec, this.state, true);
        }
      }
    } else if (node.type === 'AssignmentExpression' && node.left && TRACKED_ASSIGN_OPS.has(node.operator)) {
      this.applyPostVisitAssign(node);
      if (node.operator === '=' && node.left.type === 'Identifier' && node.right) {
        recordLocalContainerAlias(node.left.name, node.right, this.state);
      }
    } else if (node.type === 'UnaryExpression' && node.operator === 'delete') {
      applyDeleteMemberMutation(node, this.state, (name, rec, fp) => applyBindingRec(name, rec, this.state, fp), this.loopDepth > 0);
    } else if (node.type === 'UpdateExpression' && this.loopDepth > 0 && node.argument && node.argument.type === 'Identifier') {
      const counterRec = createEmptyRec();
      counterRec.flags.add(OBJ_FLAG.LOOP_COUNTER);
      applyBindingRec(node.argument.name, counterRec, this.state, true);
    } else if (node.type === 'AssignmentPattern' && node.left) {
      this.applyPostVisitAssignPattern(node);
    } else if (node.type === 'ClassDeclaration' && node.id && node.id.type === 'Identifier') {
      const clsRec = evalClassStaticRec(node, this.state, 0);
      if (!isRecEmpty(clsRec)) applyBindingRec(node.id.name, clsRec, this.state, this.branchDepth > 0);
    } else if (node.type === 'CallExpression') {
      this.applyPostVisitCallEffects(node);
    }
  }

  prepareNodeDeclsAndReflect(node) {
    const curDeclKind = this.declKindStack.length > 0 ? this.declKindStack[this.declKindStack.length - 1] : null;
    const declTargetFrame = resolveDeclTargetFrame(this.scopeStack, curDeclKind);
    if (node.type === 'VariableDeclarator' && node.id && declTargetFrame) {
      const clearNow = node.id.type !== 'Identifier' || !node.init;
      for (const name of collectPatternBindingNames(node.id, [], 0, this.state)) declareLocalInFrame(declTargetFrame, name, this.state, { clearNow });
      if (curDeclKind === 'const' && node.id.type === 'Identifier' && isObjectCreateNullExpr(node.init, this.state)) {
        if (!declTargetFrame.nullProtoNames) declTargetFrame.nullProtoNames = new Set();
        declTargetFrame.nullProtoNames.add(node.id.name);
      }
    } else if (node.type === 'ClassDeclaration' && node.id && node.id.type === 'Identifier') {
      const blkFrame = resolveDeclTargetFrame(this.scopeStack, 'let');
      if (blkFrame) declareLocalInFrame(blkFrame, node.id.name, this.state, { clearNow: true });
    }
    if (node.type === 'VariableDeclarator' && node.id && node.init) {
      const rootState = getRootEvalState(this.state);
      const prevOv = rootState ? rootState.foldOverflow : false;
      if (rootState) rootState.foldOverflow = false;
      markReflectPatternsFromRec(
        node.id,
        extractAstRhsRec(node.init, this.state),
        this.state,
        this.reflectPatterns,
        this.privilegedPatterns
      );
      if (rootState) rootState.foldOverflow = prevOv || Boolean(rootState.foldOverflow);
    } else if ((node.type === 'AssignmentExpression' || node.type === 'AssignmentPattern') && node.left && node.right) {
      const rootState = getRootEvalState(this.state);
      const prevOv = rootState ? rootState.foldOverflow : false;
      if (rootState) rootState.foldOverflow = false;
      markReflectPatternsFromRec(
        node.left,
        extractAstRhsRec(node.right, this.state),
        this.state,
        this.reflectPatterns,
        this.privilegedPatterns
      );
      if (rootState) rootState.foldOverflow = prevOv || Boolean(rootState.foldOverflow);
    }
  }

  visit(node, parent, parentKey) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const item of node) this.visit(item, parent, parentKey);
      return;
    }
    if (this.prunedSubtrees && this.prunedSubtrees.has(node)) return;
    if (this.bundleCtx && this.bundleCtx.astNodeBudget) {
      this.bundleCtx.astNodeBudget.count += 1;
      if (this.bundleCtx.astNodeBudget.count > MAX_BUNDLE_AST_NODES) {
        this.bundleCtx.astNodeBudget.exceeded = true;
        if (!this.bundleCtx._reportedBudgetViolation) {
          this.bundleCtx._reportedBudgetViolation = true;
          const prevLen = this.violations.length;
          this.violations.push('Forbidden bundle analysis budget exceeded');
          this.recordDiagnosticLocs(node, prevLen);
        }
        return;
      }
    }
    if (node.type === 'PropertyDefinition' && node.value) {
      this.visitPropertyDefinition(node);
      return;
    }
    const ownScopeInfo = node !== this.ast ? this.scopeByNode.get(node) : null;
    const savedBranchDepth = this.branchDepth;
    const pushedFrame =
      node.type === 'ClassDeclaration' || node.type === 'ClassExpression'
        ? false
        : this.enterVisitScope(node, ownScopeInfo, parent);
    const pushedDeclKind = node.type === 'VariableDeclaration';
    if (pushedDeclKind) this.declKindStack.push(node.kind || 'var');

    this.prepareNodeDeclsAndReflect(node);
    this.checkCurrentNodeSinks(node, parent, parentKey);
    this.visitChildren(node, ownScopeInfo);
    this.applyPostVisitBindings(node);

    if (pushedDeclKind) this.declKindStack.pop();
    if (pushedFrame) {
      this.exitVisitScope(this.scopeStack.pop());
      this.branchDepth = savedBranchDepth;
    }
  }

  run() {
    if (this.programScope && this.programScope.parent) {
      const dummyFrame = createScopeFrame(SCOPE_KIND.PROGRAM);
      injectOuterLexicalBindings(dummyFrame, this.programScope, this.state);
    }
    this.seedHoistedFunctions(this.programScope);
    this.visit(this.ast, null, null);
    return {
      ok: this.violations.length === 0,
      violations: this.violations,
      diagnostics: buildDiagnosticsFromEntries(this.violations, this.diagnosticEntries),
      diagnosticEntries: this.diagnosticEntries,
      policyVersion: POLICY_VERSION,
      policyRevision: POLICY_REVISION,
    };
  }
}

function loadDefaultAcorn(injectedAcorn) {
  if (injectedAcorn && typeof injectedAcorn.parse === 'function') return injectedAcorn;
  return require('../dist/acorn.cjs');
}

function stripBomAndVerifyRawSource(text, modKey) {
  const out = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  if (BUNDLE_FORBIDDEN_RAW_SOURCE_RE.test(out)) {
    throw new Error(`ERR_BUNDLE_SYNTAX_INVALID:${modKey}:forbidden-raw-sequence`);
  }
  return out;
}

const STRICT_UTF8_DECODER = new TextDecoder('utf-8', { fatal: true });

function decodeStrictUtf8Source(bufOrStr, modKey) {
  if (typeof bufOrStr === 'string') return bufOrStr;
  const isBuf = typeof Buffer !== 'undefined' && Buffer.isBuffer(bufOrStr);
  if (isBuf || bufOrStr instanceof Uint8Array) {
    try {
      return STRICT_UTF8_DECODER.decode(bufOrStr);
    } catch (decErr) {
      throw new Error(`ERR_BUNDLE_SYNTAX_INVALID:${modKey}:invalid-utf8`, { cause: decErr });
    }
  }
  throw new Error(`ERR_BUNDLE_SYNTAX_INVALID:${modKey}:non-string-source`);
}

function preprocessBundleModuleSourceWithMeta(bufOrStr, modKey) {
  let raw = stripBomAndVerifyRawSource(decodeStrictUtf8Source(bufOrStr, modKey), modKey);
  let removedLines = 0;
  if (raw.startsWith('#!')) {
    const m = BUNDLE_SHEBANG_PREFIX_RE.exec(raw);
    if (m) {
      if (/(?:\r\n|[\r\n\u2028\u2029])$/.test(m[0])) removedLines = 1;
      raw = raw.slice(m[0].length);
    }
  }
  return { cleaned: raw, removedLines };
}

function preprocessBundleModuleSource(bufOrStr, modKey) {
  return preprocessBundleModuleSourceWithMeta(bufOrStr, modKey).cleaned;
}

function parseAndVerifyWrappedModuleAst(cleaned, wrapperParams, modKey, acornInst) {
  if (!Array.isArray(wrapperParams)) {
    throw new Error(`ERR_BUNDLE_SYNTAX_INVALID:${modKey}:invalid-wrapper-params`);
  }
  const seenParams = new Set();
  for (const p of wrapperParams) {
    if (typeof p !== 'string' || !/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(p) || seenParams.has(p)) {
      throw new Error(`ERR_BUNDLE_SYNTAX_INVALID:${modKey}:invalid-wrapper-params`);
    }
    seenParams.add(p);
  }
  const wrapped = `(function(${wrapperParams.join(', ')}) {\n'use strict';\n${cleaned}\n})`;
  let ast;
  try {
    ast = acornInst.parse(wrapped, { ecmaVersion: 'latest', sourceType: 'script', locations: true });
  } catch (parseErr) {
    throw new Error(`ERR_BUNDLE_SYNTAX_INVALID:${modKey}:${parseErr && parseErr.message ? parseErr.message : String(parseErr)}`, {
      cause: parseErr,
    });
  }
  const stmt = ast && Array.isArray(ast.body) && ast.body.length === 1 ? ast.body[0] : null;
  const fnExpr = stmt && stmt.type === 'ExpressionStatement' ? stmt.expression : null;
  const validShape = Boolean(
    fnExpr &&
      fnExpr.type === 'FunctionExpression' &&
      fnExpr.start === 1 &&
      fnExpr.end === wrapped.length - 1 &&
      fnExpr.body &&
      fnExpr.body.type === 'BlockStatement' &&
      fnExpr.body.end === wrapped.length - 1
  );
  if (!validShape) {
    throw new Error(`ERR_BUNDLE_SYNTAX_INVALID:${modKey}:wrapper-ast-invariant-failed`);
  }
  return {
    type: 'Program',
    body: fnExpr.body.body,
    sourceType: 'script',
    start: fnExpr.body.start,
    end: fnExpr.body.end,
  };
}

function jsonValueToStaticRec(value, depth = 0) {
  if (typeof value === 'string') return makeStringRec(value);
  if (typeof value === 'number' && Number.isFinite(value)) return makeNumRec(value);
  if (value === null || typeof value !== 'object') return createEmptyRec();
  if (depth >= MAX_JSON_MODULE_DEPTH) {
    throw new Error('ERR_JSON_MAX_DEPTH_EXCEEDED');
  }
  const rec = createEmptyRec();
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      const itemRec = jsonValueToStaticRec(value[i], depth + 1);
      if (rec.arrItems.length < MAX_ARR_ITEMS) rec.arrItems.push(itemRec);
      else mergeIntoOverflowSlot(rec, OVERFLOW_SLOT.ARR, itemRec, 0);
    }
    return rec;
  }
  const keys = Object.keys(value);
  for (let i = 0; i < keys.length; i += 1) {
    const k = keys[i];
    if (BUNDLE_DANGEROUS_JSON_KEYS.has(k)) {
      throw new Error('ERR_UNSAFE_JSON_PROTO_KEY');
    }
    const childRec = jsonValueToStaticRec(value[k], depth + 1);
    setPropOnTargetRec(rec, k, childRec);
  }
  return rec;
}

function resolveStaticBundleSpec(fromKey, spec, allKeysSet) {
  if (typeof spec !== 'string' || (!spec.startsWith('./') && !spec.startsWith('../'))) return null;
  if (/[\x00-\x1f\\]/.test(spec)) return null;
  const normFromKey = String(fromKey || '').replace(/\\/g, '/');
  const stack = [];
  const lastSlash = normFromKey.lastIndexOf('/');
  if (lastSlash > 0) {
    for (const seg of normFromKey.slice(0, lastSlash).split('/')) {
      if (seg) stack.push(seg);
    }
  }
  for (const seg of spec.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (stack.length === 0) return null;
      stack.pop();
      continue;
    }
    stack.push(seg);
  }
  if (stack.length === 0) return null;
  const base = stack.join('/');
  const candidates = [base, `${base}.js`, `${base}.cjs`, `${base}.json`, `${base}/index.js`, `${base}/index.cjs`, `${base}/index.json`];
  for (let i = 0; i < candidates.length; i += 1) {
    if (allKeysSet.has(candidates[i])) return candidates[i];
  }
  return null;
}

function collectModuleRequireAudit(ast, modKey, allKeysSet, violations) {
  const deps = new Set();
  function walk(node, parent, parentKey) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item, parent, parentKey);
      return;
    }
    if (node.type === 'VariableDeclarator' && node.id) {
      if (collectPatternBindingNames(node.id).includes('require')) {
        violations.push(`[${modKey}] Forbidden dynamic require sink: require redeclaration`);
      }
    } else if (AST_FUNCTION_TYPES.has(node.type)) {
      if (node.id && node.id.type === 'Identifier' && node.id.name === 'require') {
        violations.push(`[${modKey}] Forbidden dynamic require sink: require redeclaration`);
      }
      for (const p of node.params || []) {
        if (collectPatternBindingNames(p).includes('require')) {
          violations.push(`[${modKey}] Forbidden dynamic require sink: require parameter shadowing`);
        }
      }
    } else if (node.type === 'CatchClause' && node.param) {
      if (collectPatternBindingNames(node.param).includes('require')) {
        violations.push(`[${modKey}] Forbidden dynamic require sink: require catch shadowing`);
      }
    } else if (node.type === 'CallExpression' && node.callee && node.callee.type === 'Identifier' && node.callee.name === 'require') {
      const args = Array.isArray(node.arguments) ? node.arguments : [];
      if (args.length !== 1 || !args[0] || args[0].type !== 'Literal' || typeof args[0].value !== 'string') {
        violations.push(`[${modKey}] Forbidden dynamic require sink`);
      } else {
        const target = resolveStaticBundleSpec(modKey, args[0].value, allKeysSet);
        if (!target) {
          violations.push(`[${modKey}] Forbidden dynamic require sink: unresolved module ${args[0].value}`);
        } else {
          deps.add(target);
        }
      }
    }
    for (const key of Object.keys(node)) {
      if (!NON_VALUE_SKIP_KEYS.has(key)) walk(node[key], node, key);
    }
  }
  walk(ast, null, null);
  return deps;
}

function computeTarjanSccs(nodes, depsByNode) {
  let index = 0;
  const indices = new Map();
  const lowlinks = new Map();
  const stack = [];
  const onStack = new Set();
  const sccs = [];

  function strongConnect(v) {
    indices.set(v, index);
    lowlinks.set(v, index);
    index += 1;
    stack.push(v);
    onStack.add(v);

    const deps = depsByNode.get(v) || [];
    for (const w of deps) {
      if (!depsByNode.has(w)) continue;
      if (!indices.has(w)) {
        strongConnect(w);
        lowlinks.set(v, Math.min(lowlinks.get(v), lowlinks.get(w)));
      } else if (onStack.has(w)) {
        lowlinks.set(v, Math.min(lowlinks.get(v), indices.get(w)));
      }
    }

    if (lowlinks.get(v) === indices.get(v)) {
      const scc = [];
      while (stack.length > 0) {
        const w = stack.pop();
        onStack.delete(w);
        scc.push(w);
        if (w === v) break;
      }
      sccs.push(scc);
    }
  }

  for (const n of nodes) {
    if (!indices.has(n)) strongConnect(n);
  }
  return sccs;
}

function normalizeFilesMapEntries(filesMap) {
  const entries = [];
  if (filesMap instanceof Map) {
    for (const [k, v] of filesMap.entries()) {
      const raw = v && typeof v === 'object' && !(typeof Buffer !== 'undefined' && Buffer.isBuffer(v)) && Object.hasOwn(v, 'buf') ? v.buf : v;
      entries.push([String(k), raw]);
    }
  } else if (filesMap && typeof filesMap === 'object' && !Array.isArray(filesMap)) {
    for (const k of Object.keys(filesMap)) {
      const v = filesMap[k];
      const raw = v && typeof v === 'object' && !(typeof Buffer !== 'undefined' && Buffer.isBuffer(v)) && Object.hasOwn(v, 'buf') ? v.buf : v;
      entries.push([k, raw]);
    }
  }
  entries.sort((a, b) => (a[0] < b[0] ? -1 : Number(a[0] > b[0])));
  return entries;
}

function createModulePassState(modKey, bundleCtx, fpRound = 0) {
  const passState = createScannerState(bundleCtx);
  passState.deferredChannels = bundleCtx.deferredChannels;
  if (!bundleCtx.idempotentPushSlotsByMod) bundleCtx.idempotentPushSlotsByMod = new Map();
  let modSlots = bundleCtx.idempotentPushSlotsByMod.get(modKey);
  if (!modSlots) {
    modSlots = new WeakMap();
    bundleCtx.idempotentPushSlotsByMod.set(modKey, modSlots);
  }
  passState._idempotentPushSlots = modSlots;
  passState.moduleKey = modKey;
  passState.fpRound = fpRound;
  if (modKey && bundleCtx.moduleInitialExportsRecs.has(modKey)) {
    const freshExp = createEmptyRec();
    freshExp.cjsExportMods.add(modKey);
    freshExp.exportOriginPaths.add(modKey);
    passState.moduleThisRec = freshExp;
    passState.thisRec = freshExp;
    applyBindingRec('exports', freshExp, passState, false);
    const modObj = createEmptyRec();
    modObj.cjsModuleMods.add(modKey);
    setPropOnTargetRec(modObj, 'exports', freshExp);
    applyBindingRec('module', modObj, passState, false);
  }
  return passState;
}

function prepareBundleLayer1Modules({
  filesMap,
  preParsedJsAsts,
  wrapperParams,
  acornInst,
}) {
  const violations = [];
  const jsAsts = new Map();
  const lineOffsets = new Map();
  const jsonExportRecs = new Map();
  const allKeysSet = new Set();

  if (preParsedJsAsts instanceof Map) {
    for (const [modKey, fnOrProg] of preParsedJsAsts.entries()) {
      allKeysSet.add(modKey);
      const lower = String(modKey).toLowerCase();
      if (!lower.endsWith('.js') && !lower.endsWith('.cjs')) {
        violations.push(`[${modKey}] ERR_BUNDLE_SYNTAX_INVALID:unsupported-extension`);
        continue;
      }
      const bodyNodes =
        fnOrProg && fnOrProg.type === 'FunctionExpression' && fnOrProg.body && fnOrProg.body.type === 'BlockStatement'
          ? fnOrProg.body.body
          : fnOrProg && fnOrProg.type === 'Program'
            ? fnOrProg.body
            : null;
      if (
        !Array.isArray(bodyNodes) ||
        !bodyNodes.every((n) => n && typeof n === 'object' && typeof n.type === 'string')
      ) {
        violations.push(`[${modKey}] ERR_BUNDLE_SYNTAX_INVALID:invalid-preparsed-ast`);
        continue;
      }
      if (fnOrProg && fnOrProg.type === 'FunctionExpression' && fnOrProg.loc && fnOrProg.loc.start && typeof fnOrProg.loc.start.line === 'number') {
        lineOffsets.set(modKey, fnOrProg.loc.start.line);
      }
      jsAsts.set(modKey, {
        type: 'Program',
        body: bodyNodes,
        sourceType: 'script',
        start: fnOrProg.body ? fnOrProg.body.start : fnOrProg.start,
        end: fnOrProg.body ? fnOrProg.body.end : fnOrProg.end,
      });
    }
  }

  for (const [modKey, rawSource] of normalizeFilesMapEntries(filesMap)) {
    allKeysSet.add(modKey);
    const lower = modKey.toLowerCase();
    if (lower.endsWith('.json')) {
      try {
        const text = stripBomAndVerifyRawSource(decodeStrictUtf8Source(rawSource, modKey), modKey);
        const parsed = JSON.parse(text);
        jsonExportRecs.set(modKey, jsonValueToStaticRec(parsed, 0));
      } catch (jsonErr) {
        violations.push(`[${modKey}] ${jsonErr && jsonErr.message ? jsonErr.message : String(jsonErr)}`);
      }
      continue;
    }
    if (jsAsts.has(modKey)) {
      jsAsts.delete(modKey);
      violations.push(`[${modKey}] ERR_BUNDLE_SYNTAX_INVALID:duplicate-preparsed-and-source-module`);
      continue;
    }
    if (!lower.endsWith('.js') && !lower.endsWith('.cjs')) {
      violations.push(`[${modKey}] ERR_BUNDLE_SYNTAX_INVALID:unsupported-extension`);
      continue;
    }
    try {
      const { cleaned, removedLines } = preprocessBundleModuleSourceWithMeta(rawSource, modKey);
      const progAst = parseAndVerifyWrappedModuleAst(cleaned, wrapperParams, modKey, acornInst);
      jsAsts.set(modKey, progAst);
      lineOffsets.set(modKey, 2 - removedLines);
    } catch (synErr) {
      violations.push(`[${modKey}] ${synErr && synErr.message ? synErr.message : String(synErr)}`);
    }
  }

  return { violations, jsAsts, lineOffsets, jsonExportRecs, allKeysSet };
}

function patternReadsProp(objPattern, targetProp, state) {
  if (!objPattern || objPattern.type !== 'ObjectPattern' || !Array.isArray(objPattern.properties)) return false;
  for (const prop of objPattern.properties) {
    if (!prop || prop.type !== 'Property') continue;
    if (extractPatternPropKeys(prop, state).includes(targetProp)) return true;
  }
  return false;
}

function mergeUnconvergedExportKeys(dst, src) {
  if (!src || src.size === 0) return;
  for (const [modKey, keySet] of src.entries()) {
    let target = dst.get(modKey);
    if (!target) {
      target = new Set();
      dst.set(modKey, target);
    }
    for (const k of keySet) target.add(k);
  }
}

function applyUnconvergedExportOverflow(unconvergedExportKeys, moduleExportRecs) {
  for (const [modKey, keySet] of unconvergedExportKeys.entries()) {
    const expRec = moduleExportRecs.get(modKey);
    if (!expRec) continue;
    if (keySet.has(null)) {
      expRec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
      continue;
    }
    for (const k of keySet) {
      if (expRec.objProps.has(k)) {
        expRec.objProps.get(k).flags.add(OBJ_FLAG.FOLD_OVERFLOW);
      } else {
        expRec.flags.add(OBJ_FLAG.FOLD_OVERFLOW);
      }
    }
  }
}

function buildReverseDepMap(jsKeys, depsByMod) {
  const rev = new Map();
  for (const modKey of jsKeys) rev.set(modKey, new Set());
  for (const modKey of jsKeys) {
    const deps = depsByMod ? depsByMod.get(modKey) : null;
    if (!deps) continue;
    for (const dep of deps) {
      if (rev.has(dep)) rev.get(dep).add(modKey);
    }
  }
  return rev;
}

function markTransitiveReverseDeps(startMods, revDeps, outSet) {
  const queue = [];
  for (const m of startMods) {
    if (m && !outSet.has(m)) {
      outSet.add(m);
      queue.push(m);
    }
  }
  let head = 0;
  while (head < queue.length) {
    const cur = queue[head];
    head += 1;
    const consumers = revDeps.get(cur);
    if (!consumers) continue;
    for (const next of consumers) {
      if (!outSet.has(next)) {
        outSet.add(next);
        queue.push(next);
      }
    }
  }
}

function runBundleFixedPoint({
  sccs,
  builders,
  outerBuilder,
  bundleCtx,
  jsKeys,
  depsByMod,
}) {
  let bundleUnconverged = false;
  let outerUnconverged = false;
  const revDeps = buildReverseDepMap(jsKeys, depsByMod);
  let dirtyMods = new Set(jsKeys);
  const unconvergedMods = new Set();
  const unconvergedExportKeys = new Map();
  for (let outerRound = 0; outerRound < MAX_BUNDLE_FP_ROUNDS; outerRound += 1) {
    bundleCtx.roundMutated = false;
    bundleCtx.roundGlobalDirty = false;
    if (bundleCtx.roundMutatedParamMods) bundleCtx.roundMutatedParamMods.clear();
    outerUnconverged = false;
    unconvergedMods.clear();
    unconvergedExportKeys.clear();
    const nextDirtyMods = new Set();
    let nextGlobalDirty = false;
    if (outerBuilder) {
      outerBuilder.roundMutated = false;
      outerBuilder.branchDepth = 0;
      outerBuilder.mutatedLoops.clear();
      outerBuilder.mutatedFnScopes.clear();
      outerBuilder.mutatedBindings.clear();
      if (bundleCtx.roundMutatedExportKeys) bundleCtx.roundMutatedExportKeys.clear();
      const outerState = createModulePassState('__outer_script__', bundleCtx, outerRound);
      outerBuilder.collectPass(outerBuilder.ast, outerBuilder.programScope, outerState, [], []);
      if (outerBuilder.roundMutated) {
        bundleCtx.roundMutated = true;
        outerUnconverged = true;
        nextGlobalDirty = true;
      }
      mergeUnconvergedExportKeys(unconvergedExportKeys, bundleCtx.roundMutatedExportKeys);
      if (bundleCtx.astNodeBudget.exceeded) return { budgetExceeded: true, unconverged: true };
    }
    for (const scc of sccs) {
      if (
        outerRound > 0 &&
        !outerUnconverged &&
        !bundleCtx.roundGlobalDirty &&
        !scc.some((m) => dirtyMods.has(m))
      ) {
        continue;
      }
      const maxInner = scc.length === 1 ? 2 : Math.min(scc.length + 2, MAX_BUNDLE_FP_ROUNDS);
      let sccEndedMutated = false;
      for (let innerRound = 0; innerRound < maxInner; innerRound += 1) {
        let sccMutated = false;
        const roundIdx = outerRound + innerRound;
        for (const modKey of scc) {
          const b = builders.get(modKey);
          b.roundMutated = false;
          b.roundSharedBindingMutated = false;
          b.branchDepth = 0;
          b.mutatedLoops.clear();
          b.mutatedFnScopes.clear();
          b.mutatedBindings.clear();
          const prevFlag = bundleCtx.roundMutated;
          bundleCtx.roundMutated = false;
          const prevGlobal = bundleCtx.roundGlobalDirty;
          bundleCtx.roundGlobalDirty = false;
          if (bundleCtx.roundMutatedExportMods) bundleCtx.roundMutatedExportMods.clear();
          if (bundleCtx.roundMutatedParamMods) bundleCtx.roundMutatedParamMods.clear();
          if (bundleCtx.roundMutatedExportKeys) bundleCtx.roundMutatedExportKeys.clear();
          const passState = createModulePassState(modKey, bundleCtx, roundIdx);
          b.collectPass(b.ast, b.programScope, passState, [], []);
          if (bundleCtx.sawBlobUrlFlipped) {
            bundleCtx.sawBlobUrlFlipped = false;
            nextGlobalDirty = true;
            sccMutated = true;
          }
          if (bundleCtx.astNodeBudget.exceeded) return { budgetExceeded: true, unconverged: true };
          const exportMutated = Boolean(bundleCtx.roundMutated);
          const modGlobalDirty = Boolean(bundleCtx.roundGlobalDirty);
          if (modGlobalDirty) nextGlobalDirty = true;
          if (bundleCtx.roundMutatedParamMods) {
            for (const pm of bundleCtx.roundMutatedParamMods) {
              dirtyMods.add(pm);
              nextDirtyMods.add(pm);
            }
          }
          if (bundleCtx.roundMutatedExportMods && bundleCtx.roundMutatedExportMods.size > 0) {
            markTransitiveReverseDeps(bundleCtx.roundMutatedExportMods, revDeps, dirtyMods);
            markTransitiveReverseDeps(bundleCtx.roundMutatedExportMods, revDeps, nextDirtyMods);
          }
          if (b.roundSharedBindingMutated) {
            markTransitiveReverseDeps([modKey], revDeps, dirtyMods);
            markTransitiveReverseDeps([modKey], revDeps, nextDirtyMods);
          }
          const modMutated = b.roundMutated || exportMutated;
          if (modMutated) {
            sccMutated = true;
            unconvergedMods.add(modKey);
            if (bundleCtx.roundMutatedExportMods) {
              for (const m of bundleCtx.roundMutatedExportMods) unconvergedMods.add(m);
            }
            mergeUnconvergedExportKeys(unconvergedExportKeys, bundleCtx.roundMutatedExportKeys);
          }
          bundleCtx.roundMutated = prevFlag || sccMutated;
          bundleCtx.roundGlobalDirty = prevGlobal || modGlobalDirty;
        }
        sccEndedMutated = sccMutated;
        if (!sccMutated) break;
      }
      if (sccEndedMutated) {
        for (const m of scc) nextDirtyMods.add(m);
        if (scc.some((m) => builders.get(m).roundSharedBindingMutated)) {
          markTransitiveReverseDeps(scc, revDeps, nextDirtyMods);
        }
      }
    }
    if (!bundleCtx.roundMutated) {
      bundleUnconverged = false;
      break;
    }
    dirtyMods = nextGlobalDirty ? new Set(jsKeys) : nextDirtyMods;
    bundleUnconverged = true;
  }

  if (bundleUnconverged) {
    if (outerBuilder && outerUnconverged) outerBuilder.widenUnconvergedScopes();
    for (const modKey of unconvergedMods) {
      const b = builders.get(modKey);
      if (b) b.widenUnconvergedScopes();
    }
    applyUnconvergedExportOverflow(unconvergedExportKeys, bundleCtx.moduleExportRecs);
    // Propagate widened export FOLD_OVERFLOW flags into consumer module bindings (`const k = require(...)`).
    for (const scc of sccs) {
      for (const modKey of scc) {
        const b = builders.get(modKey);
        b.branchDepth = 0;
        const passState = createModulePassState(modKey, bundleCtx, MAX_BUNDLE_FP_ROUNDS);
        b.collectPass(b.ast, b.programScope, passState, [], []);
        if (bundleCtx.astNodeBudget.exceeded) return { budgetExceeded: true, unconverged: true };
      }
    }
    if (outerBuilder) {
      outerBuilder.branchDepth = 0;
      const outerPassState = createModulePassState('__outer_script__', bundleCtx, MAX_BUNDLE_FP_ROUNDS);
      outerBuilder.collectPass(outerBuilder.ast, outerBuilder.programScope, outerPassState, [], []);
      if (bundleCtx.astNodeBudget.exceeded) return { budgetExceeded: true, unconverged: true };
    }
  }
  return { budgetExceeded: false, unconverged: bundleUnconverged };
}

/**
 * Runs 4-layer unified cross-module static sink analysis over a modular CJS bundle.
 *
 * @param {Map<string, Buffer | string | { buf: Buffer }> | Record<string, Buffer | string>} filesMap
 * @param {string} entryKey
 * @param {{ wrapperParams?: readonly string[], acorn?: { parse: Function } | null, preParsedJsAsts?: Map<string, Record<string, unknown>> | null, outerProgramAst?: Record<string, unknown> | null, prunedSubtrees?: WeakSet<object> | null, outerParentScopeByModule?: Map<string, object> | null }} [options]
 * @returns {{ ok: boolean, violations: string[], diagnostics: Array<Record<string, unknown>>, policyVersion: number, policyRevision: string }}
 */
function analyzeModuleGraph(
  filesMap,
  entryKey,
  {
    wrapperParams = DEFAULT_DESKTOP_WRAPPER_PARAMS,
    acorn: injectedAcorn = null,
    preParsedJsAsts = null,
    outerProgramAst = null,
    prunedSubtrees = null,
    outerParentScopeByModule = null,
  } = {}
) {
  const acornInst = loadDefaultAcorn(injectedAcorn);
  const layer1 = prepareBundleLayer1Modules({
    filesMap,
    preParsedJsAsts,
    wrapperParams,
    acornInst,
  });
  if (layer1.violations.length > 0) {
    return {
      ok: false,
      violations: layer1.violations,
      diagnostics: buildDiagnosticsFromEntries(layer1.violations),
      policyVersion: POLICY_VERSION,
      policyRevision: POLICY_REVISION,
    };
  }
  if (!entryKey || !layer1.jsAsts.has(entryKey)) {
    const violations = [`ERR_BUNDLE_MODULE_NOT_FOUND:${String(entryKey || '')}`];
    return {
      ok: false,
      violations,
      diagnostics: buildDiagnosticsFromEntries(violations),
      policyVersion: POLICY_VERSION,
      policyRevision: POLICY_REVISION,
    };
  }

  const reqViolations = [];
  const depsByMod = new Map();
  const jsKeys = Array.from(layer1.jsAsts.keys()).sort((a, b) => (a < b ? -1 : Number(a > b)));
  for (const modKey of jsKeys) {
    depsByMod.set(modKey, collectModuleRequireAudit(layer1.jsAsts.get(modKey), modKey, layer1.allKeysSet, reqViolations));
  }
  if (reqViolations.length > 0) {
    return {
      ok: false,
      violations: reqViolations,
      diagnostics: buildDiagnosticsFromEntries(reqViolations),
      policyVersion: POLICY_VERSION,
      policyRevision: POLICY_REVISION,
    };
  }

  const sharedScopeByNode = new Map();
  const sharedDeferredChannels = new Map();
  const sharedGlobalRec = createEmptyRec();
  sharedGlobalRec.flags.add(OBJ_FLAG.GLOBAL);
  const nodeOwnerModule = new WeakMap();
  const moduleExportRecs = new Map();
  const moduleInitialExportsRecs = new Map();

  for (const [jsonKey, jsonRec] of layer1.jsonExportRecs.entries()) {
    moduleExportRecs.set(jsonKey, jsonRec);
  }
  for (const modKey of jsKeys) {
    const initExp = createEmptyRec();
    initExp.cjsExportMods.add(modKey);
    initExp.exportOriginPaths.add(modKey);
    moduleInitialExportsRecs.set(modKey, initExp);
    moduleExportRecs.set(modKey, initExp);
  }

  const bundleCtx = {
    sharedScopeByNode,
    deferredChannels: sharedDeferredChannels,
    sharedGlobalRec,
    nodeOwnerModule,
    fnThrownRecs: new WeakMap(),
    moduleExportRecs,
    moduleInitialExportsRecs,
    unconditionalModuleExportsReplaced: new Set(),
    resolveModuleSpec: (fromMod, spec) => resolveStaticBundleSpec(fromMod, spec, layer1.allKeysSet),
    astNodeBudget: { count: 0, exceeded: false },
    roundMutated: false,
    roundGlobalDirty: false,
    onBundleMutation: (mutModKey, paramOnly = false) => {
      bundleCtx.roundMutated = true;
      if (!mutModKey) {
        bundleCtx.roundGlobalDirty = true;
      } else if (paramOnly) {
        if (bundleCtx.roundMutatedParamMods) bundleCtx.roundMutatedParamMods.add(mutModKey);
      } else if (bundleCtx.roundMutatedExportMods) {
        bundleCtx.roundMutatedExportMods.add(mutModKey);
      }
    },
    roundMutatedExportMods: new Set(),
    roundMutatedParamMods: new Set(),
    roundMutatedExportKeys: new Map(),
  };

  let outerBuilder = null;
  if (outerProgramAst) {
    outerBuilder = new AstScopeSummaryBuilder(outerProgramAst, {
      scopeByNode: sharedScopeByNode,
      deferredChannels: sharedDeferredChannels,
      bundleCtx,
      moduleKey: '__outer_script__',
      prunedSubtrees,
    });
    outerBuilder.collectDecls(outerProgramAst, outerBuilder.programScope);
  }

  const builders = new Map();
  for (const modKey of jsKeys) {
    const ast = layer1.jsAsts.get(modKey);
    const parentScopeNode =
      outerParentScopeByModule && outerParentScopeByModule.has(modKey) ? outerParentScopeByModule.get(modKey) : null;
    const resolvedParentScope =
      (parentScopeNode && sharedScopeByNode.get(parentScopeNode)) || (outerBuilder ? outerBuilder.programScope : null);
    const b = new AstScopeSummaryBuilder(ast, {
      scopeByNode: sharedScopeByNode,
      deferredChannels: sharedDeferredChannels,
      bundleCtx,
      moduleKey: modKey,
      programParentScope: resolvedParentScope,
    });
    b.collectDecls(ast, b.programScope);
    if (!bundleCtx.moduleProgramScopes) bundleCtx.moduleProgramScopes = new Map();
    bundleCtx.moduleProgramScopes.set(modKey, b.programScope);
    builders.set(modKey, b);
  }

  const sccs = computeTarjanSccs(jsKeys, depsByMod);
  const fpRes = runBundleFixedPoint({ sccs, builders, outerBuilder, bundleCtx, jsKeys, depsByMod });
  if (fpRes.budgetExceeded) {
    const violations = ['Forbidden bundle analysis budget exceeded'];
    return {
      ok: false,
      violations,
      diagnostics: buildDiagnosticsFromEntries(violations),
      policyVersion: POLICY_VERSION,
      policyRevision: POLICY_REVISION,
    };
  }

  const allViolations = [];
  const allDiagEntries = [];
  const seenViolations = new Set();
  const pushViolation = (msg) => {
    if (!seenViolations.has(msg)) {
      seenViolations.add(msg);
      allViolations.push(msg);
    }
  };

  if (outerBuilder) {
    const outerRes = new AstSinkAnalyzer(
      outerBuilder.ast,
      sharedScopeByNode,
      outerBuilder.programScope,
      sharedDeferredChannels,
      {
        bundleCtx,
        moduleKey: '__outer_script__',
        prunedSubtrees,
        enforceBundleModuleGuards: false,
        lineOffset: 0,
      }
    ).run();
    for (const v of outerRes.violations) pushViolation(v);
    if (Array.isArray(outerRes.diagnosticEntries)) allDiagEntries.push(...outerRes.diagnosticEntries);
  }

  for (const modKey of jsKeys) {
    const b = builders.get(modKey);
    const modRes = new AstSinkAnalyzer(b.ast, sharedScopeByNode, b.programScope, sharedDeferredChannels, {
      bundleCtx,
      moduleKey: modKey,
      enforceBundleModuleGuards: true,
      lineOffset: layer1.lineOffsets.has(modKey) ? layer1.lineOffsets.get(modKey) : 0,
    }).run();
    for (const v of modRes.violations) pushViolation(`[${modKey}] ${v}`);
    if (Array.isArray(modRes.diagnosticEntries)) allDiagEntries.push(...modRes.diagnosticEntries);
  }

  return {
    ok: allViolations.length === 0,
    violations: allViolations,
    diagnostics: buildDiagnosticsFromEntries(allViolations, allDiagEntries),
    policyVersion: POLICY_VERSION,
    policyRevision: POLICY_REVISION,
  };
}

/**
 * Runs fixed-point scope summary construction and static sink analysis over an ESTree `Program` AST.
 *
 * @param {Record<string, unknown>} ast
 * @returns {{ ok: boolean, violations: string[], diagnostics: Array<Record<string, unknown>>, policyVersion: number, policyRevision: string }}
 */
function analyzeEstreeProgram(ast) {
  const { scopeByNode, programScope, deferredChannels, bundleCtx } = new AstScopeSummaryBuilder(ast).build();
  const res = new AstSinkAnalyzer(ast, scopeByNode, programScope, deferredChannels, { bundleCtx }).run();
  return {
    ok: res.ok,
    violations: res.violations,
    diagnostics: res.diagnostics,
    policyVersion: res.policyVersion,
    policyRevision: res.policyRevision,
  };
}

module.exports = {
  analyzeEstreeProgram,
  analyzeModuleGraph,
  isLinearTimeSafeRegex,
  POLICY_VERSION,
  POLICY_REVISION,
};
