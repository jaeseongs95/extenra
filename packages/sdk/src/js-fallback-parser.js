'use strict';

/**
 * Zero-dependency ES2023+ recursive-descent ESTree parser for `@extenra/sdk`.
 * Used when `acorn` is unavailable (or `{ forceFallback: true }` is requested),
 * feeding the exact same ESTree semantic analyzer so Acorn and fallback modes
 * maintain 1:1 parity across scopes, classes, destructuring, and sink detection.
 */

const SIMPLE_ESCAPES = {
  n: '\n',
  r: '\r',
  t: '\t',
  b: '\b',
  f: '\f',
  v: '\v',
  '0': '\0',
  '\\': '\\',
  "'": "'",
  '"': '"',
  '`': '`',
};

const MULTI_CHAR_PUNCTS = [
  '>>>=',
  '===',
  '!==',
  '>>>',
  '<<=',
  '>>=',
  '**=',
  '&&=',
  '||=',
  '??=',
  '...',
  '=>',
  '==',
  '!=',
  '<=',
  '>=',
  '<<',
  '>>',
  '**',
  '++',
  '--',
  '&&',
  '||',
  '??',
  '+=',
  '-=',
  '*=',
  '/=',
  '%=',
  '&=',
  '^=',
  '|=',
];

const SINGLE_CHAR_PUNCTS = new Set([
  '(',
  ')',
  '{',
  '}',
  '[',
  ']',
  ';',
  ',',
  '.',
  '?',
  ':',
  '~',
  '+',
  '-',
  '*',
  '/',
  '%',
  '&',
  '|',
  '^',
  '!',
  '<',
  '>',
  '=',
]);

const ASSIGN_OPS = new Set([
  '=',
  '+=',
  '-=',
  '*=',
  '/=',
  '%=',
  '**=',
  '<<=',
  '>>=',
  '>>>=',
  '&=',
  '^=',
  '|=',
  '&&=',
  '||=',
  '??=',
]);

const BINARY_PREC = {
  '??': 1,
  '||': 2,
  '&&': 3,
  '|': 4,
  '^': 5,
  '&': 6,
  '==': 7,
  '!=': 7,
  '===': 7,
  '!==': 7,
  '<': 8,
  '>': 8,
  '<=': 8,
  '>=': 8,
  in: 8,
  instanceof: 8,
  '<<': 9,
  '>>': 9,
  '>>>': 9,
  '+': 10,
  '-': 10,
  '*': 11,
  '/': 11,
  '%': 11,
  '**': 12,
};

const UNARY_OPS = new Set(['delete', 'void', 'typeof', '+', '-', '~', '!']);
const UPDATE_OPS = new Set(['++', '--']);
const LOGICAL_OPS = new Set(['&&', '||', '??']);
const IDENT_START_RE = /[\p{ID_Start}$_]/u;
const IDENT_CONT_RE = /[\p{ID_Continue}$\u200C\u200D]/u;

function isLineTerminator(ch) {
  return ch === '\n' || ch === '\r' || ch === '\u2028' || ch === '\u2029';
}

function readCodePointAt(source, idx) {
  const cp = source.codePointAt(idx);
  const ch = String.fromCodePoint(cp);
  return { ch, step: cp > 0xffff ? 2 : 1 };
}

function decodeHexEscape(source, backslashIdx) {
  const hex = source.slice(backslashIdx + 2, backslashIdx + 4);
  if (/^[0-9a-fA-F]{2}$/.test(hex)) {
    return { ch: String.fromCodePoint(Number.parseInt(hex, 16)), step: 4 };
  }
  return null;
}

function decodeUnicodeEscape(source, backslashIdx) {
  if (source[backslashIdx + 2] === '{') {
    const endBrace = source.indexOf('}', backslashIdx + 3);
    const hex = endBrace > backslashIdx + 3 ? source.slice(backslashIdx + 3, endBrace) : '';
    if (/^[0-9a-fA-F]+$/.test(hex)) {
      const cp = Number.parseInt(hex, 16);
      if (cp <= 0x10ffff) {
        return { ch: String.fromCodePoint(cp), step: endBrace - backslashIdx + 1 };
      }
    }
    return null;
  }
  const hex = source.slice(backslashIdx + 2, backslashIdx + 6);
  if (/^[0-9a-fA-F]{4}$/.test(hex)) {
    return { ch: String.fromCodePoint(Number.parseInt(hex, 16)), step: 6 };
  }
  return null;
}

function decodeOctalEscape(source, backslashIdx) {
  const rest = source.slice(backslashIdx + 1, backslashIdx + 4);
  const match = /^(?:[0-3][0-7]{0,2}|[4-7][0-7]?)/.exec(rest);
  if (!match) return null;
  return { ch: String.fromCharCode(Number.parseInt(match[0], 8)), step: 1 + match[0].length };
}

function decodeMultiCharEscape(source, backslashIdx, next, allowOctal) {
  if (next === 'x') return decodeHexEscape(source, backslashIdx);
  if (next === 'u') return decodeUnicodeEscape(source, backslashIdx);
  if (allowOctal && next >= '0' && next <= '7') return decodeOctalEscape(source, backslashIdx);
  return null;
}

/**
 * Decodes a single JavaScript string or template escape sequence starting at `backslashIdx`.
 *
 * @param {string} source
 * @param {number} backslashIdx
 * @param {boolean} [allowOctal=true]
 * @returns {{ ch: string, step: number }}
 */
function decodeEscape(source, backslashIdx, allowOctal = true) {
  const next = source[backslashIdx + 1];
  if (next === '\n' || next === '\u2028' || next === '\u2029') return { ch: '', step: 2 };
  if (next === '\r') return { ch: '', step: source[backslashIdx + 2] === '\n' ? 3 : 2 };
  const multi = decodeMultiCharEscape(source, backslashIdx, next, allowOctal);
  if (multi) return multi;
  const mapped = Object.hasOwn(SIMPLE_ESCAPES, next) ? SIMPLE_ESCAPES[next] : next;
  return { ch: mapped, step: 2 };
}

function readQuotedString(source, start) {
  const quote = source[start];
  const n = source.length;
  let i = start + 1;
  let val = '';
  while (i < n && source[i] !== quote) {
    if (source[i] === '\n' || source[i] === '\r') {
      throw new SyntaxError('Unterminated string literal');
    }
    if (source[i] === '\\' && i + 1 < n) {
      const esc = decodeEscape(source, i, true);
      val += esc.ch;
      i += esc.step;
    } else {
      val += source[i];
      i += 1;
    }
  }
  if (i >= n) throw new SyntaxError('Unterminated string literal');
  return { value: val, nextIndex: i + 1 };
}

function readTemplateChunk(source, start) {
  const n = source.length;
  let i = start;
  let cooked = '';
  let raw = '';
  while (i < n) {
    const ch = source[i];
    if (ch === '`') return { cooked, raw, tail: true, nextIndex: i + 1 };
    if (ch === '$' && source[i + 1] === '{') return { cooked, raw, tail: false, nextIndex: i + 2 };
    if (ch === '\\' && i + 1 < n) {
      const esc = decodeEscape(source, i, false);
      cooked += esc.ch;
      raw += source.slice(i, i + esc.step).replace(/\r\n?/g, '\n');
      i += esc.step;
    } else if (ch === '\r') {
      cooked += '\n';
      raw += '\n';
      i += source[i + 1] === '\n' ? 2 : 1;
    } else {
      cooked += ch;
      raw += ch;
      i += 1;
    }
  }
  throw new SyntaxError('Unterminated template literal');
}

function readRegexAt(source, start) {
  const n = source.length;
  let i = start + 1;
  let inClass = false;
  while (i < n) {
    const ch = source[i];
    if (isLineTerminator(ch)) throw new SyntaxError('Unterminated regex literal');
    if (ch === '\\' && i + 1 < n) {
      i += 2;
      continue;
    }
    if (ch === '[') inClass = true;
    else if (ch === ']') inClass = false;
    else if (ch === '/' && !inClass) {
      const pattern = source.slice(start + 1, i);
      i += 1;
      const flagStart = i;
      while (i < n && /[a-z]/i.test(source[i])) i += 1;
      return { pattern, flags: source.slice(flagStart, i), nextIndex: i };
    }
    i += 1;
  }
  throw new SyntaxError('Unterminated regex literal');
}

function readNumberToken(source, start) {
  const slice = source.slice(start);
  let match = /^(?:0[xX][0-9a-fA-F](?:_?[0-9a-fA-F])*|0[bB][01](?:_?[01])*|0[oO][0-7](?:_?[0-7])*)n?/.exec(slice);
  if (!match) {
    match = /^(?:[0-9](?:_?[0-9])*(?:\.(?:[0-9](?:_?[0-9])*)?)?|\.[0-9](?:_?[0-9])*)(?:[eE][+-]?[0-9](?:_?[0-9])*)?n?/.exec(
      slice
    );
  }
  const raw = match[0];
  const isBigInt = raw.endsWith('n');
  const clean = (isBigInt ? raw.slice(0, -1) : raw).replace(/_/g, '');
  let value;
  if (isBigInt) {
    value = BigInt(clean);
  } else if (/^0[0-7]+$/.test(clean)) {
    value = Number.parseInt(clean, 8);
  } else {
    value = Number(clean);
  }
  return { type: 'number', value, raw, bigint: isBigInt ? clean : null, nextIndex: start + raw.length };
}

function readIdentToken(source, start) {
  const n = source.length;
  let i = start;
  let value = '';
  while (i < n) {
    if (source[i] === '\\' && source[i + 1] === 'u') {
      const esc = decodeUnicodeEscape(source, i);
      if (!esc) throw new SyntaxError('Invalid unicode identifier escape');
      value += esc.ch;
      i += esc.step;
      continue;
    }
    const { ch, step } = readCodePointAt(source, i);
    if (i === start ? IDENT_START_RE.test(ch) : IDENT_CONT_RE.test(ch)) {
      value += ch;
      i += step;
      continue;
    }
    break;
  }
  return { type: 'ident', value, nextIndex: i };
}

function skipCommentAt(source, pos) {
  if (source[pos + 1] === '/') {
    let i = pos + 2;
    while (i < source.length && !isLineTerminator(source[i])) i += 1;
    return { nextIndex: i, hasLine: false };
  }
  if (source[pos + 1] === '*') {
    const close = source.indexOf('*/', pos + 2);
    if (close === -1) throw new SyntaxError('Unterminated block comment');
    return { nextIndex: close + 2, hasLine: /[\r\n\u2028\u2029]/.test(source.slice(pos + 2, close)) };
  }
  return null;
}

function skipShebangIfStart(source, startPos) {
  if (startPos !== 0 || source[0] !== '#' || source[1] !== '!') return startPos;
  let i = 2;
  while (i < source.length && !isLineTerminator(source[i])) i += 1;
  return i;
}

function skipWsAndComments(source, startPos) {
  const n = source.length;
  let i = skipShebangIfStart(source, startPos);
  let lineBefore = false;
  while (i < n) {
    const ch = source[i];
    if (isLineTerminator(ch)) {
      lineBefore = true;
      i += 1;
    } else if (/\s/.test(ch)) {
      i += 1;
    } else if (ch === '/') {
      const c = skipCommentAt(source, i);
      if (!c) break;
      if (c.hasLine) lineBefore = true;
      i = c.nextIndex;
    } else {
      break;
    }
  }
  return { pos: i, lineBefore };
}

function matchPunctuator(source, pos) {
  if (source[pos] === '?' && source[pos + 1] === '.' && !/[0-9]/.test(source[pos + 2] || '')) {
    return '?.';
  }
  for (let i = 0; i < MULTI_CHAR_PUNCTS.length; i += 1) {
    const op = MULTI_CHAR_PUNCTS[i];
    if (source.startsWith(op, pos)) return op;
  }
  return SINGLE_CHAR_PUNCTS.has(source[pos]) ? source[pos] : null;
}

function isDigitChar(ch) {
  return ch >= '0' && ch <= '9';
}

function readTokenAt(source, startPos) {
  const { pos, lineBefore } = skipWsAndComments(source, startPos);
  if (pos >= source.length) {
    return { type: 'eof', value: '', start: pos, end: pos, lineBefore };
  }
  const ch = source[pos];
  if (ch === "'" || ch === '"') {
    const str = readQuotedString(source, pos);
    return { type: 'string', value: str.value, start: pos, end: str.nextIndex, lineBefore };
  }
  if (ch === '`') {
    return { type: 'template', value: '`', start: pos, end: pos + 1, lineBefore };
  }
  if (isDigitChar(ch) || (ch === '.' && isDigitChar(source[pos + 1]))) {
    const num = readNumberToken(source, pos);
    return { ...num, start: pos, end: num.nextIndex, lineBefore };
  }
  if (
    ch === '#' &&
    pos + 1 < source.length &&
    (IDENT_START_RE.test(readCodePointAt(source, pos + 1).ch) || source[pos + 1] === '\\')
  ) {
    const id = readIdentToken(source, pos + 1);
    return { type: 'privateId', value: id.value, start: pos, end: id.nextIndex, lineBefore };
  }
  const firstChar = readCodePointAt(source, pos).ch;
  if (IDENT_START_RE.test(firstChar) || (ch === '\\' && source[pos + 1] === 'u')) {
    const id = readIdentToken(source, pos);
    return { type: 'ident', value: id.value, start: pos, end: id.nextIndex, lineBefore };
  }
  const punct = matchPunctuator(source, pos);
  if (punct) {
    return { type: 'punct', value: punct, start: pos, end: pos + punct.length, lineBefore };
  }
  throw new SyntaxError(`Unexpected character '${ch}'`);
}

class FallbackLexer {
  constructor(source) {
    this.source = source;
    this.cursor = 0;
    this.lookahead = null;
    this.lookahead2 = null;
  }

  peek() {
    if (!this.lookahead) {
      this.lookahead = readTokenAt(this.source, this.cursor);
    }
    return this.lookahead;
  }

  peek2() {
    const first = this.peek();
    if (!this.lookahead2) {
      this.lookahead2 = readTokenAt(this.source, first.end);
    }
    return this.lookahead2;
  }

  next() {
    const tok = this.peek();
    this.cursor = tok.end;
    this.lookahead = this.lookahead2;
    this.lookahead2 = null;
    return tok;
  }

  resetTo(pos) {
    this.cursor = pos;
    this.lookahead = null;
    this.lookahead2 = null;
  }

  save() {
    return { cursor: this.cursor, lookahead: this.lookahead, lookahead2: this.lookahead2 };
  }

  restore(snap) {
    this.cursor = snap.cursor;
    this.lookahead = snap.lookahead;
    this.lookahead2 = snap.lookahead2;
  }
}

const NON_BINDING_KEYWORDS = new Set([
  'break',
  'case',
  'catch',
  'class',
  'const',
  'continue',
  'debugger',
  'default',
  'delete',
  'do',
  'else',
  'enum',
  'export',
  'extends',
  'false',
  'finally',
  'for',
  'function',
  'if',
  'import',
  'in',
  'instanceof',
  'new',
  'null',
  'return',
  'super',
  'switch',
  'this',
  'throw',
  'true',
  'try',
  'typeof',
  'var',
  'void',
  'while',
  'with',
]);

function assertNoForbiddenArrowParamExpr(node, asyncFlag, genFlag = false) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i += 1) {
      assertNoForbiddenArrowParamExpr(node[i], asyncFlag, genFlag);
    }
    return;
  }
  const type = node.type;
  if (type === 'YieldExpression') {
    throw new SyntaxError('Yield expression cannot be a default value');
  }
  if (type === 'AwaitExpression') {
    throw new SyntaxError('Await expression cannot be a default value');
  }
  if (asyncFlag && type === 'Identifier' && node.name === 'await') {
    throw new SyntaxError("Cannot use 'await' as identifier inside an async function");
  }
  if (genFlag && type === 'Identifier' && node.name === 'yield') {
    throw new SyntaxError("Cannot use 'yield' as identifier inside a generator");
  }
  // Do not descend into nested functions/classes which establish their own yield/await context.
  // For nested ArrowFunctionExpression, its parameter list still inherits the enclosing async/generator context
  // while its body establishes a new context.
  if (type === 'ArrowFunctionExpression') {
    assertNoForbiddenArrowParamExpr(node.params, asyncFlag, genFlag);
    return;
  }
  if (type === 'ClassExpression') {
    if (node.id) assertNoForbiddenArrowParamExpr(node.id, asyncFlag, genFlag);
    if (node.superClass) assertNoForbiddenArrowParamExpr(node.superClass, asyncFlag, genFlag);
    const members = node.body && Array.isArray(node.body.body) ? node.body.body : [];
    for (let i = 0; i < members.length; i += 1) {
      const m = members[i];
      if (!m) continue;
      if ((m.type === 'MethodDefinition' || m.type === 'PropertyDefinition') && m.computed) {
        assertNoForbiddenArrowParamExpr(m.key, asyncFlag, genFlag);
      }
      if (m.type === 'PropertyDefinition' && m.value) {
        assertNoForbiddenArrowParamExpr(m.value, asyncFlag, genFlag);
      }
    }
    return;
  }
  if (
    type === 'FunctionExpression' ||
    type === 'FunctionDeclaration'
  ) {
    return;
  }
  if (type === 'MemberExpression') {
    assertNoForbiddenArrowParamExpr(node.object, asyncFlag, genFlag);
    if (node.computed) assertNoForbiddenArrowParamExpr(node.property, asyncFlag, genFlag);
    return;
  }
  if (type === 'Property') {
    if (node.computed) assertNoForbiddenArrowParamExpr(node.key, asyncFlag, genFlag);
    assertNoForbiddenArrowParamExpr(node.value, asyncFlag, genFlag);
    return;
  }
  const keys = Object.keys(node);
  for (let i = 0; i < keys.length; i += 1) {
    const k = keys[i];
    if (k === 'type') continue;
    const child = node[k];
    if (child && typeof child === 'object') {
      assertNoForbiddenArrowParamExpr(child, asyncFlag, genFlag);
    }
  }
}

function spreadToRestPattern(node, allowMember, parenthesizedNodes, trailingCommaAfterSpreadNodes) {
  if (node.argument && (node.argument.type === 'AssignmentExpression' || node.argument.type === 'AssignmentPattern')) {
    throw new SyntaxError('Rest elements cannot have a default value');
  }
  return {
    type: 'RestElement',
    argument: exprToPattern(node.argument, allowMember, parenthesizedNodes, trailingCommaAfterSpreadNodes),
  };
}

function assertValidObjectRestArg(arg, allowMember) {
  if (arg && arg.type === 'Identifier') return arg;
  if (allowMember && arg && arg.type === 'MemberExpression') return arg;
  throw new SyntaxError('Object rest element must be an identifier');
}

function objectExprToPattern(node, allowMember, parenthesizedNodes, trailingCommaAfterSpreadNodes) {
  if (trailingCommaAfterSpreadNodes && trailingCommaAfterSpreadNodes.has(node)) {
    throw new SyntaxError('Comma is not permitted after the rest element');
  }
  const lastIdx = node.properties.length - 1;
  return {
    type: 'ObjectPattern',
    properties: node.properties.map((p, idx) => {
      if (p.type === 'SpreadElement') {
        if (idx !== lastIdx) {
          throw new SyntaxError('Rest element must be last element');
        }
        const rest = spreadToRestPattern(p, allowMember, parenthesizedNodes, trailingCommaAfterSpreadNodes);
        assertValidObjectRestArg(rest.argument, allowMember);
        return rest;
      }
      if (p.kind !== 'init' || p.method) {
        throw new SyntaxError('Invalid object destructuring pattern');
      }
      return { ...p, value: exprToPattern(p.value, allowMember, parenthesizedNodes, trailingCommaAfterSpreadNodes) };
    }),
  };
}

function exprToPattern(node, allowMember = true, parenthesizedNodes = null, trailingCommaAfterSpreadNodes = null) {
  if (!allowMember && parenthesizedNodes && parenthesizedNodes.has(node)) {
    throw new SyntaxError('Parenthesized pattern');
  }
  if (node.type === 'Identifier') return node;
  if (node.type === 'RestElement') {
    return {
      type: 'RestElement',
      argument: exprToPattern(node.argument, allowMember, parenthesizedNodes, trailingCommaAfterSpreadNodes),
    };
  }
  if (node.type === 'ArrayPattern') {
    return {
      type: 'ArrayPattern',
      elements: node.elements.map((el) =>
        el ? exprToPattern(el, allowMember, parenthesizedNodes, trailingCommaAfterSpreadNodes) : null
      ),
    };
  }
  if (node.type === 'ObjectPattern') {
    return {
      type: 'ObjectPattern',
      properties: node.properties.map((p) => {
        if (p.type === 'RestElement') {
          const rest = exprToPattern(p, allowMember, parenthesizedNodes, trailingCommaAfterSpreadNodes);
          assertValidObjectRestArg(rest.argument, allowMember);
          return rest;
        }
        return { ...p, value: exprToPattern(p.value, allowMember, parenthesizedNodes, trailingCommaAfterSpreadNodes) };
      }),
    };
  }
  if (node.type === 'MemberExpression') {
    if (!allowMember) throw new SyntaxError('Invalid arrow function parameter');
    return node;
  }
  if (node.type === 'AssignmentPattern') {
    return {
      type: 'AssignmentPattern',
      left: exprToPattern(node.left, allowMember, parenthesizedNodes, trailingCommaAfterSpreadNodes),
      right: node.right,
    };
  }
  if (node.type === 'SpreadElement') {
    return spreadToRestPattern(node, allowMember, parenthesizedNodes, trailingCommaAfterSpreadNodes);
  }
  if (node.type === 'AssignmentExpression' && node.operator === '=') {
    return {
      type: 'AssignmentPattern',
      left: exprToPattern(node.left, allowMember, parenthesizedNodes, trailingCommaAfterSpreadNodes),
      right: node.right,
    };
  }
  if (node.type === 'ArrayExpression') {
    if (trailingCommaAfterSpreadNodes && trailingCommaAfterSpreadNodes.has(node)) {
      throw new SyntaxError('Comma is not permitted after the rest element');
    }
    const lastIdx = node.elements.length - 1;
    return {
      type: 'ArrayPattern',
      elements: node.elements.map((el, idx) => {
        if (!el) return null;
        if (el.type === 'SpreadElement' && idx !== lastIdx) {
          throw new SyntaxError('Rest element must be last element');
        }
        return exprToPattern(el, allowMember, parenthesizedNodes, trailingCommaAfterSpreadNodes);
      }),
    };
  }
  if (node.type === 'ObjectExpression') {
    return objectExprToPattern(node, allowMember, parenthesizedNodes, trailingCommaAfterSpreadNodes);
  }
  throw new SyntaxError(`Invalid binding or assignment target: ${node.type}`);
}

class FallbackJsParser {
  constructor(source, { sourceType = 'script' } = {}) {
    this.source = source;
    this.sourceType = sourceType;
    this.inAsync = sourceType === 'module';
    this.inGenerator = false;
    this.inStrict = sourceType === 'module';
    this.parenthesizedNodes = new WeakSet();
    this.trailingCommaAfterSpreadNodes = new WeakSet();
    this.lex = new FallbackLexer(source);
  }

  withContext(inAsync, inGenerator, fn) {
    const prevAsync = this.inAsync;
    const prevGen = this.inGenerator;
    this.inAsync = inAsync;
    this.inGenerator = inGenerator;
    try {
      return fn();
    } finally {
      this.inAsync = prevAsync;
      this.inGenerator = prevGen;
    }
  }

  withStrict(inStrict, fn) {
    const prevStrict = this.inStrict;
    this.inStrict = inStrict;
    try {
      return fn();
    } finally {
      this.inStrict = prevStrict;
    }
  }

  isPunct(val) {
    const t = this.lex.peek();
    return t.type === 'punct' && t.value === val;
  }

  isIdent(val) {
    const t = this.lex.peek();
    return t.type === 'ident' && (val === undefined || t.value === val);
  }

  isPunctAfterPeek2(vals) {
    const p2 = this.lex.peek2();
    return p2.type === 'punct' && vals.includes(p2.value);
  }

  eatPunct(val) {
    if (!this.isPunct(val)) return false;
    this.lex.next();
    return true;
  }

  eatIdent(val) {
    if (!this.isIdent(val)) return false;
    this.lex.next();
    return true;
  }

  expectPunct(val) {
    const t = this.lex.next();
    if (t.type !== 'punct' || t.value !== val) {
      throw new SyntaxError(`Expected '${val}', got '${t.value || t.type}'`);
    }
    return t;
  }

  consumeSemi() {
    if (this.eatPunct(';')) return;
    const t = this.lex.peek();
    if (t.type === 'eof' || (t.type === 'punct' && t.value === '}') || t.lineBefore) return;
    throw new SyntaxError(`Expected ';' before '${t.value || t.type}'`);
  }

  parseIdentifierNode() {
    const t = this.lex.next();
    if (t.type !== 'ident') throw new SyntaxError(`Expected identifier, got '${t.value || t.type}'`);
    return { type: 'Identifier', name: t.value };
  }

  parseModuleExportName() {
    const t = this.lex.peek();
    if (t.type === 'string') {
      this.lex.next();
      return { type: 'Literal', value: t.value };
    }
    return this.parseIdentifierNode();
  }

  expectStringLiteral() {
    const t = this.lex.next();
    if (t.type !== 'string') throw new SyntaxError(`Expected string literal, got '${t.value || t.type}'`);
    return { type: 'Literal', value: t.value };
  }

  parseMemberPropNode() {
    return this.lex.peek().type === 'privateId'
      ? { type: 'PrivateIdentifier', name: this.lex.next().value }
      : this.parseIdentifierNode();
  }

  parsePropertyKey() {
    if (this.eatPunct('[')) {
      const expr = this.parseAssignment(true);
      this.expectPunct(']');
      return { key: expr, computed: true };
    }
    const t = this.lex.next();
    if (t.type === 'ident') return { key: { type: 'Identifier', name: t.value }, computed: false };
    if (t.type === 'privateId') return { key: { type: 'PrivateIdentifier', name: t.value }, computed: false };
    if (t.type === 'string' || t.type === 'number') {
      return { key: { type: 'Literal', value: t.value }, computed: false };
    }
    throw new SyntaxError(`Invalid property key '${t.value || t.type}'`);
  }

  parseTemplateLiteral() {
    const open = this.lex.next();
    const quasis = [];
    const expressions = [];
    let pos = open.start + 1;
    while (true) {
      const chunk = readTemplateChunk(this.source, pos);
      quasis.push({ type: 'TemplateElement', value: { cooked: chunk.cooked, raw: chunk.raw }, tail: chunk.tail });
      if (chunk.tail) {
        this.lex.resetTo(chunk.nextIndex);
        return { type: 'TemplateLiteral', quasis, expressions };
      }
      this.lex.resetTo(chunk.nextIndex);
      expressions.push(this.parseExpression(true));
      pos = this.expectPunct('}').end;
    }
  }

  parseArrayExpression() {
    this.expectPunct('[');
    const elements = [];
    let trailingCommaAfterSpread = false;
    while (!this.isPunct(']')) {
      if (this.eatPunct(',')) {
        elements.push(null);
        continue;
      }
      const isSpread = this.eatPunct('...');
      elements.push(
        isSpread
          ? { type: 'SpreadElement', argument: this.parseAssignment(true) }
          : this.parseAssignment(true)
      );
      if (!this.eatPunct(',')) break;
      if (isSpread && this.isPunct(']')) trailingCommaAfterSpread = true;
    }
    this.expectPunct(']');
    const arrNode = { type: 'ArrayExpression', elements };
    if (trailingCommaAfterSpread) this.trailingCommaAfterSpreadNodes.add(arrNode);
    return arrNode;
  }

  parseObjectProperty() {
    if (this.eatPunct('...')) {
      return { type: 'SpreadElement', argument: this.parseAssignment(true) };
    }
    const stopPuncts = [':', ',', '}', '(', '='];
    const asyncFlag = this.isIdent('async') && !this.lex.peek2().lineBefore && !this.isPunctAfterPeek2(stopPuncts);
    if (asyncFlag) this.lex.next();
    const generator = this.eatPunct('*');
    const isAccessor =
      !asyncFlag && !generator && (this.isIdent('get') || this.isIdent('set')) && !this.isPunctAfterPeek2(stopPuncts);
    const kind = isAccessor ? this.lex.next().value : 'init';
    const { key, computed } = this.parsePropertyKey();
    if (kind !== 'init' || asyncFlag || generator || this.isPunct('(')) {
      const value = this.parseMethodFunction(asyncFlag, generator);
      return { type: 'Property', key, value, kind, computed, method: kind === 'init', shorthand: false };
    }
    if (this.eatPunct(':')) {
      return { type: 'Property', key, value: this.parseAssignment(true), kind: 'init', computed, method: false, shorthand: false };
    }
    if (!computed && key.type === 'Identifier') {
      const value = this.eatPunct('=') ? { type: 'AssignmentPattern', left: key, right: this.parseAssignment(true) } : key;
      return { type: 'Property', key, value, kind: 'init', computed: false, method: false, shorthand: true };
    }
    throw new SyntaxError('Expected ":" in object literal');
  }

  parseObjectExpression() {
    this.expectPunct('{');
    const properties = [];
    let trailingCommaAfterSpread = false;
    while (!this.isPunct('}')) {
      const prop = this.parseObjectProperty();
      properties.push(prop);
      if (!this.eatPunct(',')) break;
      if (prop.type === 'SpreadElement' && this.isPunct('}')) trailingCommaAfterSpread = true;
    }
    this.expectPunct('}');
    const objNode = { type: 'ObjectExpression', properties };
    if (trailingCommaAfterSpread) this.trailingCommaAfterSpreadNodes.add(objNode);
    return objNode;
  }

  parseParamList() {
    this.expectPunct('(');
    const params = [];
    while (!this.isPunct(')')) {
      if (this.eatPunct('...')) {
        params.push({ type: 'RestElement', argument: this.parseBindingPattern() });
        break;
      }
      const pat = this.parseBindingPattern();
      params.push(this.eatPunct('=') ? { type: 'AssignmentPattern', left: pat, right: this.parseAssignment(true) } : pat);
      if (!this.eatPunct(',')) break;
    }
    this.expectPunct(')');
    return params;
  }

  parseBindingIdentifierNode() {
    const node = this.parseIdentifierNode();
    if ((this.inStrict || this.inGenerator) && node.name === 'yield') {
      throw new SyntaxError("The keyword 'yield' is reserved");
    }
    if (this.inAsync && node.name === 'await') {
      throw new SyntaxError("Cannot use 'await' as identifier inside an async function");
    }
    return node;
  }

  parseMethodFunction(asyncFlag, generator) {
    const params = this.withContext(asyncFlag, generator, () => this.parseParamList());
    assertNoForbiddenArrowParamExpr(params, asyncFlag, generator);
    const body = this.withContext(asyncFlag, generator, () => this.parseBlockStatement());
    return { type: 'FunctionExpression', id: null, params, body, async: asyncFlag, generator };
  }

  parseFunctionNode(isExpr, asyncFlag) {
    this.lex.next();
    const generator = this.eatPunct('*');
    let id = null;
    if (this.isIdent()) {
      id = isExpr
        ? this.withContext(asyncFlag, generator, () => this.parseBindingIdentifierNode())
        : this.parseBindingIdentifierNode();
    }
    const params = this.withContext(asyncFlag, generator, () => this.parseParamList());
    assertNoForbiddenArrowParamExpr(params, asyncFlag, generator);
    const body = this.withContext(asyncFlag, generator, () => this.parseBlockStatement());
    return {
      type: isExpr ? 'FunctionExpression' : 'FunctionDeclaration',
      id,
      params,
      body,
      async: asyncFlag,
      generator,
    };
  }

  parseClassMember() {
    if (this.isIdent('static') && this.isPunctAfterPeek2(['{'])) {
      this.lex.next();
      const body = this.withContext(false, false, () => this.parseBlockStatement().body);
      assertNoForbiddenArrowParamExpr(body, true, false);
      return { type: 'StaticBlock', body };
    }
    const stopPuncts = ['(', '=', ';', '}'];
    const isStatic = this.isIdent('static') && !this.isPunctAfterPeek2(stopPuncts);
    if (isStatic) this.lex.next();
    const asyncFlag = this.isIdent('async') && !this.lex.peek2().lineBefore && !this.isPunctAfterPeek2(stopPuncts);
    if (asyncFlag) this.lex.next();
    const generator = this.eatPunct('*');
    const isAccessor =
      !asyncFlag && !generator && (this.isIdent('get') || this.isIdent('set')) && !this.isPunctAfterPeek2(stopPuncts);
    let kind = isAccessor ? this.lex.next().value : 'method';
    const { key, computed } = this.parsePropertyKey();
    if (this.isPunct('(')) {
      if (!computed && !isStatic && key.type === 'Identifier' && key.name === 'constructor') {
        kind = 'constructor';
      }
      const value = this.parseMethodFunction(asyncFlag, generator);
      return { type: 'MethodDefinition', key, value, kind, computed, static: isStatic };
    }
    const value = this.eatPunct('=') ? this.withContext(false, false, () => this.parseAssignment(true)) : null;
    this.consumeSemi();
    return { type: 'PropertyDefinition', key, value, computed, static: isStatic };
  }

  parseClassNode(isExpr) {
    this.lex.next();
    return this.withStrict(true, () => {
      const id = this.isIdent() && !this.isIdent('extends') ? this.parseBindingIdentifierNode() : null;
      const superClass = this.eatIdent('extends') ? this.parseLeftHandSide() : null;
      if (superClass && superClass.type === 'ArrowFunctionExpression' && !this.parenthesizedNodes.has(superClass)) {
        throw new SyntaxError('Arrow function cannot be used directly as class extends heritage');
      }
      this.expectPunct('{');
      const body = [];
      while (!this.isPunct('}')) {
        if (this.eatPunct(';')) continue;
        body.push(this.parseClassMember());
      }
      this.expectPunct('}');
      return {
        type: isExpr ? 'ClassExpression' : 'ClassDeclaration',
        id,
        superClass,
        body: { type: 'ClassBody', body },
      };
    });
  }

  parseArrayPattern() {
    this.expectPunct('[');
    const elements = [];
    while (!this.isPunct(']')) {
      if (this.eatPunct(',')) {
        elements.push(null);
        continue;
      }
      if (this.eatPunct('...')) {
        elements.push({ type: 'RestElement', argument: this.parseBindingPattern() });
        break;
      }
      const el = this.parseBindingPattern();
      elements.push(this.eatPunct('=') ? { type: 'AssignmentPattern', left: el, right: this.parseAssignment(true) } : el);
      if (!this.eatPunct(',')) break;
    }
    this.expectPunct(']');
    return { type: 'ArrayPattern', elements };
  }

  parseObjectPattern() {
    this.expectPunct('{');
    const properties = [];
    while (!this.isPunct('}')) {
      if (this.eatPunct('...')) {
        properties.push({ type: 'RestElement', argument: this.parseBindingIdentifierNode() });
        break;
      }
      const { key, computed } = this.parsePropertyKey();
      const shorthand = !this.eatPunct(':');
      if (shorthand && (computed || key.type !== 'Identifier')) {
        throw new SyntaxError('Expected ":" after non-identifier key in destructuring pattern');
      }
      const target = shorthand ? key : this.parseBindingPattern();
      const value = this.eatPunct('=') ? { type: 'AssignmentPattern', left: target, right: this.parseAssignment(true) } : target;
      properties.push({ type: 'Property', key, value, kind: 'init', computed, method: false, shorthand });
      if (!this.eatPunct(',')) break;
    }
    this.expectPunct('}');
    return { type: 'ObjectPattern', properties };
  }

  parseBindingPattern() {
    if (this.isPunct('[')) return this.parseArrayPattern();
    if (this.isPunct('{')) return this.parseObjectPattern();
    return this.parseBindingIdentifierNode();
  }

  parseArrowBody(params, asyncFlag, allowIn) {
    this.lex.next();
    const body = this.withContext(asyncFlag, false, () =>
      this.isPunct('{') ? this.parseBlockStatement() : this.parseAssignment(allowIn)
    );
    return {
      type: 'ArrowFunctionExpression',
      id: null,
      params,
      body,
      expression: body.type !== 'BlockStatement',
      async: asyncFlag,
    };
  }

  parseParenOrArrow(asyncFlag) {
    this.expectPunct('(');
    const items = [];
    let hasSpread = false;
    let trailingComma = false;
    let trailingCommaAfterSpread = false;
    while (!this.isPunct(')')) {
      if (this.eatPunct('...')) {
        hasSpread = true;
        items.push({ type: 'SpreadElement', argument: this.parseAssignment(true) });
        if (this.eatPunct(',')) trailingCommaAfterSpread = true;
        break;
      }
      items.push(this.parseAssignment(true));
      if (!this.eatPunct(',')) break;
      if (this.isPunct(')')) trailingComma = true;
    }
    this.expectPunct(')');
    if (this.isPunct('=>') && !this.lex.peek().lineBefore) {
      if (trailingCommaAfterSpread) {
        throw new SyntaxError('Comma is not permitted after the rest element');
      }
      const params = items.map((item) =>
        exprToPattern(item, false, this.parenthesizedNodes, this.trailingCommaAfterSpreadNodes)
      );
      assertNoForbiddenArrowParamExpr(params, asyncFlag || this.inAsync, this.inGenerator);
      return this.parseArrowBody(params, asyncFlag, true);
    }
    if (asyncFlag || hasSpread || trailingComma || items.length === 0) {
      throw new SyntaxError('Unexpected parenthesized expression');
    }
    const parenNode = items.length === 1 ? items[0] : { type: 'SequenceExpression', expressions: items };
    this.parenthesizedNodes.add(parenNode);
    return parenNode;
  }

  tryParseAsyncPrimary() {
    const p2 = this.lex.peek2();
    if (p2.lineBefore) return null;
    if (p2.type === 'ident' && p2.value === 'function') {
      this.lex.next();
      return this.parseFunctionNode(true, true);
    }
    if (p2.type === 'ident') {
      const snap = this.lex.save();
      this.lex.next();
      const param = this.parseIdentifierNode();
      if (this.isPunct('=>') && !this.lex.peek().lineBefore) {
        assertNoForbiddenArrowParamExpr(param, true);
        return this.parseArrowBody([param], true, true);
      }
      this.lex.restore(snap);
      return null;
    }
    if (p2.type === 'punct' && p2.value === '(') {
      const snap = this.lex.save();
      this.lex.next();
      try {
        return this.parseParenOrArrow(true);
      } catch (_err) {
        this.lex.restore(snap);
        return null;
      }
    }
    return null;
  }

  parseImportExprOrMeta() {
    this.lex.next();
    if (this.eatPunct('.')) {
      if (this.sourceType !== 'module') throw new SyntaxError('import.meta is only valid in module sourceType');
      return { type: 'MetaProperty', meta: { type: 'Identifier', name: 'import' }, property: this.parseIdentifierNode() };
    }
    this.expectPunct('(');
    const arg = this.parseAssignment(true);
    this.eatPunct(',');
    if (!this.isPunct(')')) this.parseAssignment(true);
    this.expectPunct(')');
    return { type: 'ImportExpression', source: arg };
  }

  parsePrimaryIdent(t) {
    if (t.value === 'true' || t.value === 'false') {
      this.lex.next();
      return { type: 'Literal', value: t.value === 'true' };
    }
    if (t.value === 'null') {
      this.lex.next();
      return { type: 'Literal', value: null };
    }
    if (t.value === 'this') {
      this.lex.next();
      return { type: 'ThisExpression' };
    }
    if (t.value === 'super') {
      this.lex.next();
      return { type: 'Super' };
    }
    if (t.value === 'function') return this.parseFunctionNode(true, false);
    if (t.value === 'class') return this.parseClassNode(true);
    if (t.value === 'async') {
      const asyncNode = this.tryParseAsyncPrimary();
      if (asyncNode) return asyncNode;
    }
    if (t.value === 'import') return this.parseImportExprOrMeta();
    if (this.inStrict && t.value === 'yield') {
      throw new SyntaxError("The keyword 'yield' is reserved");
    }
    this.lex.next();
    return { type: 'Identifier', name: t.value };
  }

  parsePrimary() {
    const t = this.lex.peek();
    if (t.type === 'punct' && (t.value === '/' || t.value === '/=')) {
      const re = readRegexAt(this.source, t.start);
      this.lex.resetTo(re.nextIndex);
      return { type: 'Literal', value: null, regex: { pattern: re.pattern, flags: re.flags } };
    }
    if (t.type === 'string' || t.type === 'number') {
      this.lex.next();
      return { type: 'Literal', value: t.value };
    }
    if (t.type === 'template') return this.parseTemplateLiteral();
    if (t.type === 'punct' && t.value === '[') return this.parseArrayExpression();
    if (t.type === 'punct' && t.value === '{') return this.parseObjectExpression();
    if (t.type === 'punct' && t.value === '(') return this.parseParenOrArrow(false);
    if (t.type === 'privateId') {
      this.lex.next();
      return { type: 'PrivateIdentifier', name: t.value };
    }
    if (t.type === 'ident') return this.parsePrimaryIdent(t);
    throw new SyntaxError(`Unexpected token '${t.value || t.type}'`);
  }

  parseCallArgs() {
    this.expectPunct('(');
    const args = [];
    while (!this.isPunct(')')) {
      args.push(
        this.eatPunct('...')
          ? { type: 'SpreadElement', argument: this.parseAssignment(true) }
          : this.parseAssignment(true)
      );
      if (!this.eatPunct(',')) break;
    }
    this.expectPunct(')');
    return args;
  }

  parseNewExpression() {
    this.lex.next();
    if (this.eatPunct('.')) {
      return { type: 'MetaProperty', meta: { type: 'Identifier', name: 'new' }, property: this.parseIdentifierNode() };
    }
    const callee = this.isIdent('new') ? this.parseNewExpression() : this.parseMemberOnly(this.parsePrimary());
    const args = this.isPunct('(') ? this.parseCallArgs() : [];
    return { type: 'NewExpression', callee, arguments: args };
  }

  parseMemberOnly(base) {
    let expr = base;
    while (true) {
      if (this.eatPunct('.')) {
        expr = { type: 'MemberExpression', object: expr, property: this.parseMemberPropNode(), computed: false, optional: false };
      } else if (this.eatPunct('[')) {
        const prop = this.parseExpression(true);
        this.expectPunct(']');
        expr = { type: 'MemberExpression', object: expr, property: prop, computed: true, optional: false };
      } else if (this.lex.peek().type === 'template') {
        expr = { type: 'TaggedTemplateExpression', tag: expr, quasi: this.parseTemplateLiteral() };
      } else {
        break;
      }
    }
    return expr;
  }

  parseOptionalStep(expr) {
    if (this.isPunct('(')) {
      return { type: 'CallExpression', callee: expr, arguments: this.parseCallArgs(), optional: true };
    }
    if (this.eatPunct('[')) {
      const prop = this.parseExpression(true);
      this.expectPunct(']');
      return { type: 'MemberExpression', object: expr, property: prop, computed: true, optional: true };
    }
    return { type: 'MemberExpression', object: expr, property: this.parseMemberPropNode(), computed: false, optional: true };
  }

  parseLeftHandSide() {
    let expr = this.isIdent('new') ? this.parseNewExpression() : this.parsePrimary();
    let hasOptional = false;
    while (true) {
      if (this.eatPunct('?.')) {
        hasOptional = true;
        expr = this.parseOptionalStep(expr);
      } else if (this.eatPunct('.')) {
        expr = { type: 'MemberExpression', object: expr, property: this.parseMemberPropNode(), computed: false, optional: false };
      } else if (this.eatPunct('[')) {
        const prop = this.parseExpression(true);
        this.expectPunct(']');
        expr = { type: 'MemberExpression', object: expr, property: prop, computed: true, optional: false };
      } else if (this.isPunct('(')) {
        expr = { type: 'CallExpression', callee: expr, arguments: this.parseCallArgs(), optional: false };
      } else if (this.lex.peek().type === 'template') {
        expr = { type: 'TaggedTemplateExpression', tag: expr, quasi: this.parseTemplateLiteral() };
      } else {
        break;
      }
    }
    return hasOptional ? { type: 'ChainExpression', expression: expr } : expr;
  }

  parseUnary() {
    const t = this.lex.peek();
    if (t.type === 'punct' && UPDATE_OPS.has(t.value)) {
      this.lex.next();
      return { type: 'UpdateExpression', operator: t.value, argument: this.parseUnary(), prefix: true };
    }
    if ((t.type === 'punct' || t.type === 'ident') && UNARY_OPS.has(t.value)) {
      this.lex.next();
      return { type: 'UnaryExpression', operator: t.value, argument: this.parseUnary(), prefix: true };
    }
    if (this.inAsync && t.type === 'ident' && t.value === 'await') {
      this.lex.next();
      return { type: 'AwaitExpression', argument: this.parseUnary() };
    }
    const expr = this.parseLeftHandSide();
    const post = this.lex.peek();
    if (post.type === 'punct' && UPDATE_OPS.has(post.value) && !post.lineBefore) {
      this.lex.next();
      return { type: 'UpdateExpression', operator: post.value, argument: expr, prefix: false };
    }
    return expr;
  }

  getBinaryPrec(tok, allowIn) {
    if (tok.type === 'ident' && tok.value === 'in' && !allowIn) return 0;
    return tok.type === 'punct' || tok.type === 'ident' ? BINARY_PREC[tok.value] || 0 : 0;
  }

  parseBinary(minPrec, allowIn) {
    let left = this.parseUnary();
    while (true) {
      const opTok = this.lex.peek();
      const prec = this.getBinaryPrec(opTok, allowIn);
      if (prec < minPrec) break;
      this.lex.next();
      const right = this.parseBinary(opTok.value === '**' ? prec : prec + 1, allowIn);
      const type = LOGICAL_OPS.has(opTok.value) ? 'LogicalExpression' : 'BinaryExpression';
      left = { type, operator: opTok.value, left, right };
    }
    return left;
  }

  parseAssignment(allowIn) {
    if (this.inGenerator && this.isIdent('yield')) {
      this.lex.next();
      const delegate = !this.lex.peek().lineBefore && this.eatPunct('*');
      const nextTok = this.lex.peek();
      const hasArg = !nextTok.lineBefore && nextTok.type !== 'eof' && ![';', ',', ')', ']', '}', ':'].includes(nextTok.value);
      return { type: 'YieldExpression', argument: hasArg ? this.parseAssignment(allowIn) : null, delegate };
    }
    const left = this.parseBinary(1, allowIn);
    if (left.type === 'Identifier' && this.isPunct('=>') && !this.lex.peek().lineBefore) {
      assertNoForbiddenArrowParamExpr(left, this.inAsync, this.inGenerator);
      return this.parseArrowBody([left], false, allowIn);
    }
    if (this.eatPunct('?')) {
      const consequent = this.parseAssignment(true);
      this.expectPunct(':');
      return { type: 'ConditionalExpression', test: left, consequent, alternate: this.parseAssignment(allowIn) };
    }
    const opTok = this.lex.peek();
    if (opTok.type === 'punct' && ASSIGN_OPS.has(opTok.value)) {
      this.lex.next();
      const right = this.parseAssignment(allowIn);
      return {
        type: 'AssignmentExpression',
        operator: opTok.value,
        left:
          opTok.value === '='
            ? exprToPattern(left, true, this.parenthesizedNodes, this.trailingCommaAfterSpreadNodes)
            : left,
        right,
      };
    }
    return left;
  }

  parseExpression(allowIn) {
    const first = this.parseAssignment(allowIn);
    if (!this.isPunct(',')) return first;
    const expressions = [first];
    while (this.eatPunct(',')) {
      expressions.push(this.parseAssignment(allowIn));
    }
    return { type: 'SequenceExpression', expressions };
  }

  parseBlockStatement() {
    this.expectPunct('{');
    const body = [];
    while (!this.isPunct('}')) {
      if (this.lex.peek().type === 'eof') throw new SyntaxError('Unclosed block statement');
      body.push(this.parseStatement());
    }
    this.expectPunct('}');
    return { type: 'BlockStatement', body };
  }

  parseVarDecl(allowIn, consumeEndSemi) {
    const kind = this.lex.next().value;
    const declarations = [];
    do {
      const id = this.parseBindingPattern();
      const init = this.eatPunct('=') ? this.parseAssignment(allowIn) : null;
      declarations.push({ type: 'VariableDeclarator', id, init });
    } while (this.eatPunct(','));
    if (consumeEndSemi) this.consumeSemi();
    return { type: 'VariableDeclaration', kind, declarations };
  }

  isLetDeclarationStart() {
    const p2 = this.lex.peek2();
    if (p2.type === 'ident') {
      return !NON_BINDING_KEYWORDS.has(p2.value);
    }
    return p2.type === 'punct' && (p2.value === '{' || p2.value === '[');
  }

  parseForInit() {
    const isDecl = this.isIdent('var') || this.isIdent('const') || (this.isIdent('let') && this.isLetDeclarationStart());
    return isDecl ? this.parseVarDecl(false, false) : this.parseExpression(false);
  }

  parseForIterTail(init, awaitFlag) {
    const isOf = this.lex.next().value === 'of';
    const right = isOf ? this.parseAssignment(true) : this.parseExpression(true);
    this.expectPunct(')');
    const left =
      init.type === 'VariableDeclaration'
        ? init
        : exprToPattern(init, true, this.parenthesizedNodes, this.trailingCommaAfterSpreadNodes);
    return isOf
      ? { type: 'ForOfStatement', left, right, body: this.parseStatement(), await: awaitFlag }
      : { type: 'ForInStatement', left, right, body: this.parseStatement() };
  }

  parseForStatement() {
    this.lex.next();
    const awaitFlag = this.inAsync && this.eatIdent('await');
    this.expectPunct('(');
    let init = null;
    if (!this.isPunct(';')) {
      init = this.parseForInit();
      if (this.isIdent('in') || this.isIdent('of')) {
        return this.parseForIterTail(init, awaitFlag);
      }
    }
    this.expectPunct(';');
    const test = this.isPunct(';') ? null : this.parseExpression(true);
    this.expectPunct(';');
    const update = this.isPunct(')') ? null : this.parseExpression(true);
    this.expectPunct(')');
    return { type: 'ForStatement', init, test, update, body: this.parseStatement() };
  }

  parseSwitchStatement() {
    this.lex.next();
    this.expectPunct('(');
    const discriminant = this.parseExpression(true);
    this.expectPunct(')');
    this.expectPunct('{');
    const cases = [];
    while (!this.isPunct('}')) {
      let test = null;
      if (this.eatIdent('case')) {
        test = this.parseExpression(true);
        this.expectPunct(':');
      } else if (this.eatIdent('default')) {
        this.expectPunct(':');
      } else {
        throw new SyntaxError('Expected case or default in switch');
      }
      const consequent = [];
      while (!this.isPunct('}') && !this.isIdent('case') && !this.isIdent('default')) {
        consequent.push(this.parseStatement());
      }
      cases.push({ type: 'SwitchCase', test, consequent });
    }
    this.expectPunct('}');
    return { type: 'SwitchStatement', discriminant, cases };
  }

  parseTryStatement() {
    this.lex.next();
    const block = this.parseBlockStatement();
    let handler = null;
    if (this.eatIdent('catch')) {
      let param = null;
      if (this.eatPunct('(')) {
        param = this.parseBindingPattern();
        this.expectPunct(')');
      }
      handler = { type: 'CatchClause', param, body: this.parseBlockStatement() };
    }
    const finalizer = this.eatIdent('finally') ? this.parseBlockStatement() : null;
    return { type: 'TryStatement', block, handler, finalizer };
  }

  parseImportSpecifier() {
    const imported = this.parseModuleExportName();
    let local;
    if (imported.type === 'Literal') {
      if (!this.eatIdent('as')) throw new SyntaxError("Expected 'as' after string import name");
      local = this.parseIdentifierNode();
    } else {
      local = this.eatIdent('as') ? this.parseIdentifierNode() : imported;
    }
    return { type: 'ImportSpecifier', imported, local };
  }

  parseImportDecl() {
    if (this.sourceType !== 'module') throw new SyntaxError('import declaration requires module sourceType');
    this.lex.next();
    if (this.lex.peek().type === 'string') {
      const src = this.expectStringLiteral();
      this.consumeSemi();
      return { type: 'ImportDeclaration', specifiers: [], source: src };
    }
    const specifiers = [];
    if (this.isIdent()) {
      specifiers.push({ type: 'ImportDefaultSpecifier', local: this.parseIdentifierNode() });
      this.eatPunct(',');
    }
    if (this.eatPunct('*')) {
      this.eatIdent('as');
      specifiers.push({ type: 'ImportNamespaceSpecifier', local: this.parseIdentifierNode() });
    } else if (this.eatPunct('{')) {
      while (!this.isPunct('}')) {
        specifiers.push(this.parseImportSpecifier());
        if (!this.eatPunct(',')) break;
      }
      this.expectPunct('}');
    }
    if (!this.eatIdent('from')) throw new SyntaxError("Expected 'from' in import declaration");
    const src = this.expectStringLiteral();
    this.consumeSemi();
    return { type: 'ImportDeclaration', specifiers, source: src };
  }

  parseExportDefaultDecl() {
    if (this.isIdent('function')) return this.parseFunctionNode(false, false);
    if (this.isIdent('async') && this.lex.peek2().type === 'ident' && this.lex.peek2().value === 'function' && !this.lex.peek2().lineBefore) {
      this.lex.next();
      return this.parseFunctionNode(false, true);
    }
    if (this.isIdent('class')) return this.parseClassNode(false);
    const expr = this.parseAssignment(true);
    this.consumeSemi();
    return expr;
  }

  parseExportNamedList() {
    const specifiers = [];
    while (!this.isPunct('}')) {
      const local = this.parseModuleExportName();
      const exported = this.eatIdent('as') ? this.parseModuleExportName() : local;
      specifiers.push({ type: 'ExportSpecifier', local, exported });
      if (!this.eatPunct(',')) break;
    }
    this.expectPunct('}');
    const hasFrom = this.eatIdent('from');
    const src = hasFrom ? this.expectStringLiteral() : null;
    if (!hasFrom && specifiers.some((s) => s.local.type === 'Literal')) {
      throw new SyntaxError("String export specifier requires 'from' clause");
    }
    this.consumeSemi();
    return { type: 'ExportNamedDeclaration', declaration: null, specifiers, source: src };
  }

  parseExportDecl() {
    if (this.sourceType !== 'module') throw new SyntaxError('export declaration requires module sourceType');
    this.lex.next();
    if (this.eatIdent('default')) {
      return { type: 'ExportDefaultDeclaration', declaration: this.parseExportDefaultDecl() };
    }
    if (this.eatPunct('*')) {
      const exported = this.eatIdent('as') ? this.parseModuleExportName() : null;
      if (!this.eatIdent('from')) throw new SyntaxError("Expected 'from' in export * declaration");
      const src = this.expectStringLiteral();
      this.consumeSemi();
      return { type: 'ExportAllDeclaration', exported, source: src };
    }
    if (this.eatPunct('{')) return this.parseExportNamedList();
    return { type: 'ExportNamedDeclaration', declaration: this.parseStatement(), specifiers: [], source: null };
  }

  parseJumpStmt(type) {
    this.lex.next();
    const t = this.lex.peek();
    const hasArg = !t.lineBefore && t.type !== 'eof' && !this.isPunct(';') && !this.isPunct('}');
    if (type === 'ReturnStatement' || type === 'ThrowStatement') {
      const argument = hasArg ? this.parseExpression(true) : null;
      this.consumeSemi();
      return { type, argument };
    }
    const label = hasArg && this.isIdent() ? this.parseIdentifierNode() : null;
    this.consumeSemi();
    return { type, label };
  }

  parseIfStmt() {
    this.lex.next();
    this.expectPunct('(');
    const test = this.parseExpression(true);
    this.expectPunct(')');
    const consequent = this.parseStatement();
    const alternate = this.eatIdent('else') ? this.parseStatement() : null;
    return { type: 'IfStatement', test, consequent, alternate };
  }

  parseWhileOrWithStmt(type) {
    this.lex.next();
    this.expectPunct('(');
    const expr = this.parseExpression(true);
    this.expectPunct(')');
    const body = this.parseStatement();
    return type === 'WithStatement' ? { type, object: expr, body } : { type, test: expr, body };
  }

  parseDoWhileStmt() {
    this.lex.next();
    const body = this.parseStatement();
    this.eatIdent('while');
    this.expectPunct('(');
    const test = this.parseExpression(true);
    this.expectPunct(')');
    this.eatPunct(';');
    return { type: 'DoWhileStatement', body, test };
  }

  parseKeywordStatement(kw) {
    switch (kw) {
      case 'var':
      case 'const':
        return this.parseVarDecl(true, true);
      case 'let':
        return this.isLetDeclarationStart() ? this.parseVarDecl(true, true) : null;
      case 'function':
        return this.parseFunctionNode(false, false);
      case 'async':
        if (this.lex.peek2().type === 'ident' && this.lex.peek2().value === 'function' && !this.lex.peek2().lineBefore) {
          this.lex.next();
          return this.parseFunctionNode(false, true);
        }
        return null;
      case 'class':
        return this.parseClassNode(false);
      case 'if':
        return this.parseIfStmt();
      case 'for':
        return this.parseForStatement();
      case 'while':
        return this.parseWhileOrWithStmt('WhileStatement');
      case 'do':
        return this.parseDoWhileStmt();
      case 'switch':
        return this.parseSwitchStatement();
      case 'try':
        return this.parseTryStatement();
      case 'with':
        return this.parseWhileOrWithStmt('WithStatement');
      case 'return':
        return this.parseJumpStmt('ReturnStatement');
      case 'throw':
        return this.parseJumpStmt('ThrowStatement');
      case 'break':
        return this.parseJumpStmt('BreakStatement');
      case 'continue':
        return this.parseJumpStmt('ContinueStatement');
      case 'debugger':
        this.lex.next();
        this.consumeSemi();
        return { type: 'DebuggerStatement' };
      case 'import':
        return this.isPunctAfterPeek2(['(', '.']) ? null : this.parseImportDecl();
      case 'export':
        return this.parseExportDecl();
      default:
        return null;
    }
  }

  parseStatement() {
    if (this.eatPunct(';')) return { type: 'EmptyStatement' };
    if (this.isPunct('{')) return this.parseBlockStatement();
    const t = this.lex.peek();
    if (t.type === 'ident') {
      const kwStmt = this.parseKeywordStatement(t.value);
      if (kwStmt) return kwStmt;
      if (this.isPunctAfterPeek2([':'])) {
        const label = this.parseIdentifierNode();
        this.expectPunct(':');
        return { type: 'LabeledStatement', label, body: this.parseStatement() };
      }
    }
    const expr = this.parseExpression(true);
    this.consumeSemi();
    return { type: 'ExpressionStatement', expression: expr };
  }

  parseProgram() {
    const body = [];
    while (this.lex.peek().type !== 'eof') {
      body.push(this.parseStatement());
    }
    return { type: 'Program', sourceType: this.sourceType, body };
  }
}

/**
 * Parses ES2023+ JavaScript source into an ESTree `Program` AST without external dependencies,
 * trying script mode first and falling back to module mode on syntax error.
 *
 * @param {string} source
 * @returns {{ type: 'Program', sourceType: 'script' | 'module', body: Array<Record<string, unknown>> }}
 */
function parseJsFallbackToEstree(source) {
  const text = String(source || '');
  try {
    return new FallbackJsParser(text, { sourceType: 'script' }).parseProgram();
  } catch (scriptErr) {
    try {
      return new FallbackJsParser(text, { sourceType: 'module' }).parseProgram();
    } catch (_modErr) {
      throw scriptErr;
    }
  }
}

module.exports = {
  decodeEscape,
  parseJsFallbackToEstree,
};
