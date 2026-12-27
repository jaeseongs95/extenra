'use strict';

/**
 * ShadowRoot-aware & Owner-Scoped CSS Style Manager.
 *
 * - Rejects dangerous CSS constructs (`@import`, `expression(`, `javascript:`,
 *   `behavior:`, `-moz-binding`, `</style`, `url(javascript:...)`, unicode escapes hiding them).
 * - Preserves `{ scope: 'owner' | 'global', slotId }` API contract.
 * - Restricts `scope: 'global'` strictly to trusted plugins.
 * - Routes styles into ShadowRoot (`<style>` inside ShadowRoot, compatible with strict CSP
 *   and mock DOMs) AND syncs owner styles automatically when Shadow slots mount later.
 * - Captures primordials at module load time so shared-world prototype tampering cannot
 *   bypass CSS validation, owner scoping, or ShadowRoot routing.
 */

const { TRUST_LEVELS, STYLE_SCOPES, CORE_ERROR_CODES } = require('../../core/domain-enums');
const {
  reportSafeWarn,
  getOwn,
  freezeNullDict,
  defineSafeDataProp: defineOwnDataProp,
  pushSafeOwn: pushOwnSafe,
  regexTestSafe: testRegexSafe,
  _Boolean,
  _Error,
  _String,
  _StringFromCodePoint,
  _StringSlice,
  _StringTrim,
  _StringToLowerCase,
  _StringStartsWith,
  _StringIncludes,
  _StringIndexOf,
  _StringCharCodeAt,
  _NumberParseInt,
  _NumberIsFinite,
  _ObjectCreate,
  _ObjectFreeze,
  _ObjectHasOwn,
  _RegExpExec,
  _Map,
  _MapGet,
  _MapSet,
  _MapDelete,
  _MapForEach,
  _MapSize,
  _Set,
  _SetHas,
  _SetAdd,
  _SetDelete,
  _SetForEach,
  _SetSize,
} = require('./primordials');

function createLookupMap(keys) {
  const map = _ObjectCreate(null);
  for (let i = 0; i < keys.length; i += 1) {
    map[keys[i]] = true;
  }
  return _ObjectFreeze(map);
}

function isWhitespaceChar(ch) {
  if (!ch) return false;
  const code = _StringCharCodeAt(ch, 0);
  return code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0c || code === 0x0d;
}

function isHexDigitChar(ch) {
  if (!ch) return false;
  const c = _StringCharCodeAt(ch, 0);
  return (c >= 0x30 && c <= 0x39) || (c >= 0x41 && c <= 0x46) || (c >= 0x61 && c <= 0x66);
}

function isAsciiIdentChar(ch) {
  if (!ch) return false;
  const c = _StringCharCodeAt(ch, 0);
  return (
    (c >= 0x30 && c <= 0x39) ||
    (c >= 0x41 && c <= 0x5a) ||
    (c >= 0x61 && c <= 0x7a) ||
    c === 0x5f ||
    c === 0x2d
  );
}

function isAsciiAtRuleChar(ch) {
  if (!ch) return false;
  const c = _StringCharCodeAt(ch, 0);
  return (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a) || c === 0x2d;
}

function readCssHexEscape(str, startIdx) {
  let end = startIdx;
  const maxEnd = startIdx + 6 < str.length ? startIdx + 6 : str.length;
  while (end < maxEnd && isHexDigitChar(str[end])) {
    end += 1;
  }
  if (end === startIdx) return null;
  const hex = _StringSlice(str, startIdx, end);
  let consumed = end - startIdx;
  if (end < str.length) {
    const trail = str[end];
    if (trail === ' ' || trail === '\t' || trail === '\n') {
      consumed += 1;
    }
  }
  return { hex, consumed };
}

const DANGEROUS_CSS_PATTERNS = _ObjectFreeze([
  /@import\b/i,
  /expression\s*\(/i,
  /javascript\s*:/i,
  /vbscript\s*:/i,
  /-moz-binding\s*:/i,
  /behavior\s*:/i,
  /<\s*\/\s*style/i,
  /@charset\b/i,
]);

const AT_RULE_ESCAPE_RE = /@[^@;{}\s"'()]*\\/;
const OWNER_OR_ROOT_SELECTOR_RE = /^(?:\[\s*data-addon-host-owner\b|(?:html|body|:root|:host)(?![a-z0-9_-]))/i;
const HOST_CONTEXT_SELECTOR_RE = /:\s*host-context\s*\(/i;
const ROOT_SELECTOR_PREFIX_RE = /^(?:html|body|:root)(?![a-z0-9_-])/i;
const FORBIDDEN_NESTING_RE = /&[^&;{}]*[+~]|:\s*has\s*\(/i;
const SAFE_LOCAL_FRAGMENT_URL_RE = /^#[a-zA-Z0-9._:-]+$/;
const SAFE_IMAGE_TYPE_MIME_RE = /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i;
const URL_CALL_RE = /url\(/i;
const IMAGE_FN_NAME_MAP = createLookupMap([
  'image-set',
  '-webkit-image-set',
  '-moz-image-set',
  '-o-image-set',
  'image',
  'src',
]);
const KEYFRAMES_NAME_RE = /^@-?(?:webkit-)?keyframes\s+(?:"((?:\\.|[^"\\])+)"|'((?:\\.|[^'\\])+)'|((?:\\.|[^\s{;])+))/i;
const ANIM_DECL_RE = /(^|[;{])(\s*animation(?:-name)?\s*:)([^;}]+)/gi;
const IDENT_TOKEN_RE = /[a-zA-Z0-9_-]+/g;

const ALLOWED_OWNER_AT_RULE_MAP = createLookupMap([
  '@media',
  '@supports',
  '@keyframes',
  '@-webkit-keyframes',
  '@layer',
]);

const DANGEROUS_UNQUOTED_ESCAPED_CHAR_MAP = createLookupMap([
  '"',
  "'",
  '{',
  '}',
  '(',
  ')',
  '[',
  ']',
  '/',
  '*',
  '\\',
  ';',
  ':',
  '@',
  ',',
  '+',
  '~',
  '>',
  '<',
]);

function preprocessCssInput(css) {
  // W3C CSS Syntax L3 §3.3: normalize CRLF -> LF, stray CR/FF -> LF, NUL -> U+FFFD
  const s = _String(css || '');
  if (!_StringIncludes(s, '\r') && !_StringIncludes(s, '\f') && !_StringIncludes(s, '\0')) return s;
  let out = '';
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (ch === '\r') {
      if (s[i + 1] === '\n') i += 1;
      out += '\n';
    } else if (ch === '\f') {
      out += '\n';
    } else if (ch === '\0') {
      out += '\uFFFD';
    } else {
      out += ch;
    }
  }
  return out;
}

function stripCssComments(css, replacement = ' ') {
  // Default to `' '` (token separator) so adjacent slashes/stars never coalesce into a live comment.
  // Callers checking keyword smuggling explicitly pass `''`.
  const s = preprocessCssInput(css);
  if (!_StringIncludes(s, '/*')) return s;
  let out = '';
  let quote = null;
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    const next = s[i + 1];
    if (quote) {
      out += ch;
      if (ch === '\\' && i + 1 < s.length) {
        out += s[++i];
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '\\' && i + 1 < s.length) {
      out += ch + s[++i];
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      out += ch;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < s.length && !(s[i] === '*' && s[i + 1] === '/')) i += 1;
      i += 1;
      out += replacement;
      continue;
    }
    out += ch;
  }
  return out;
}

function decodeCssEscapesRaw(s) {
  const normalized = preprocessCssInput(s);
  if (!_StringIncludes(normalized, '\\')) return normalized;
  let out = '';
  for (let i = 0; i < normalized.length; i += 1) {
    const ch = normalized[i];
    if (ch !== '\\') {
      out += ch;
      continue;
    }
    if (i + 1 >= normalized.length) {
      out += '\\';
      break;
    }
    const next = normalized[i + 1];
    if (next === '\n') {
      i += 1;
      continue;
    }
    const hexEsc = readCssHexEscape(normalized, i + 1);
    if (hexEsc) {
      const cp = _NumberParseInt(hexEsc.hex, 16);
      if (_NumberIsFinite(cp) && cp > 0 && cp <= 0x10ffff) {
        try {
          out += _StringFromCodePoint(cp);
        } catch (err) {
          reportSafeWarn('style-manager:decodeCodePoint', err);
        }
      }
      i += hexEsc.consumed;
      continue;
    }
    out += next;
    i += 1;
  }
  return out;
}

function decodeIdentEscapesForUrlCheck(css) {
  // Decode ONLY ASCII ident escapes ([a-zA-Z0-9_-]) outside strings so hex quotes never synthesize string delimiters
  const s = preprocessCssInput(css);
  if (!_StringIncludes(s, '\\')) return s;
  let out = '';
  let quote = null;
  let inComment = false;
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    const next = s[i + 1];
    if (inComment) {
      out += ch;
      if (ch === '*' && next === '/') {
        out += '/';
        inComment = false;
        i += 1;
      }
      continue;
    }
    if (quote) {
      out += ch;
      if (ch === '\\' && i + 1 < s.length) {
        out += s[++i];
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '/' && next === '*') {
      out += '/*';
      inComment = true;
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      out += ch;
      continue;
    }
    if (ch === '\\') {
      const hexEsc = readCssHexEscape(s, i + 1);
      if (hexEsc) {
        const cp = _NumberParseInt(hexEsc.hex, 16);
        const decodedCh = _NumberIsFinite(cp) && cp > 0 && cp <= 0x10ffff ? _StringFromCodePoint(cp) : '';
        out += isAsciiIdentChar(decodedCh) ? decodedCh : ' ';
        i += hexEsc.consumed;
        continue;
      }
      if (i + 1 < s.length) {
        out += isAsciiIdentChar(next) ? next : ' ';
        i += 1;
        continue;
      }
    }
    out += ch;
  }
  return out;
}

function scanCssUnquotedStream(s, onUnquoted, onUnclosedStringError = null) {
  let quote = null;
  let inComment = false;
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    const next = s[i + 1];
    if (inComment) {
      if (ch === '*' && next === '/') {
        inComment = false;
        i += 1;
      }
      continue;
    }
    if (quote) {
      if (ch === '\\') {
        if (onUnclosedStringError && i + 1 >= s.length) return onUnclosedStringError();
        i += 1;
        continue;
      }
      if (onUnclosedStringError && ch === '\n') {
        return onUnclosedStringError();
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '/' && next === '*') {
      inComment = true;
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    const step = onUnquoted(s, i, ch, next);
    if (step === false) return { aborted: true, quote, inComment };
    if (typeof step === 'number' && step > 0) {
      i += step;
    }
  }
  return { aborted: false, quote, inComment };
}

function validateCssSyntaxBalanced(cssText) {
  const s = preprocessCssInput(cssText);
  // Enforce full W3C CSS Syntax L3 LIFO block stack (`{}`, `()`, `[]`) and reject unquoted CDO/CDC (`<!--`/`-->`)
  const stack = [];
  let stackLen = 0;
  const res = scanCssUnquotedStream(
    s,
    (str, i, ch, next) => {
      if (ch === '\\') {
        if (i + 1 >= str.length || next === '\n') return false;
        return 1;
      }
      if ((ch === '<' && _StringSlice(str, i, i + 4) === '<!--') || (ch === '-' && _StringSlice(str, i, i + 3) === '-->')) {
        return false;
      }
      if (ch === '{') {
        defineOwnDataProp(stack, stackLen, '}');
        stackLen += 1;
      } else if (ch === '(') {
        defineOwnDataProp(stack, stackLen, ')');
        stackLen += 1;
      } else if (ch === '[') {
        defineOwnDataProp(stack, stackLen, ']');
        stackLen += 1;
      } else if (ch === '}' || ch === ')' || ch === ']') {
        if (stackLen === 0 || stack[stackLen - 1] !== ch) return false;
        stackLen -= 1;
      }
      return 0;
    },
    () => ({ aborted: true, quote: null, inComment: false })
  );
  return !res.aborted && !res.quote && !res.inComment && stackLen === 0;
}

function hasDangerousUnquotedEscape(cssText) {
  // Reject both literal and hex unquoted escapes that decode to syntax/delimiter/control characters.
  const s = preprocessCssInput(cssText);
  if (!_StringIncludes(s, '\\')) return false;
  const res = scanCssUnquotedStream(s, (str, i, ch, next) => {
    if (ch !== '\\') return 0;
    const hexEsc = readCssHexEscape(str, i + 1);
    if (hexEsc) {
      const cp = _NumberParseInt(hexEsc.hex, 16);
      if (!_NumberIsFinite(cp) || cp <= 0x20 || cp === 0x7f || cp > 0x10ffff) return false;
      const decodedCh = _StringFromCodePoint(cp);
      if (_ObjectHasOwn(DANGEROUS_UNQUOTED_ESCAPED_CHAR_MAP, decodedCh)) return false;
      return hexEsc.consumed;
    }
    if (i + 1 >= str.length || next === '\n' || _ObjectHasOwn(DANGEROUS_UNQUOTED_ESCAPED_CHAR_MAP, next)) {
      return false;
    }
    return 1;
  });
  return res.aborted;
}

function hasInvalidUnquotedUrlToken(str) {
  const s = preprocessCssInput(str);
  if (!testRegexSafe(URL_CALL_RE, s)) return false;
  let quote = null;
  let inComment = false;
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    const next = s[i + 1];
    if (inComment) {
      if (ch === '*' && next === '/') {
        inComment = false;
        i += 2;
      } else {
        i += 1;
      }
      continue;
    }
    if (quote) {
      if (ch === '\\') {
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i += 1;
      continue;
    }
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === '/' && next === '*') {
      inComment = true;
      i += 2;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      i += 1;
      continue;
    }
    if (
      (ch === 'u' || ch === 'U') &&
      _StringToLowerCase(_StringSlice(s, i, i + 4)) === 'url(' &&
      (i === 0 || !isAsciiIdentChar(s[i - 1]))
    ) {
      let k = i + 4;
      while (k < s.length && isWhitespaceChar(s[k])) k += 1;
      if (k >= s.length) return true;
      if (s[k] === '"' || s[k] === "'") {
        i += 4;
        continue;
      }
      // W3C CSS Syntax L3 §4.3.6 unquoted <url-token> — reject any <bad-url-token> / quote / brace desync chars
      let closed = false;
      for (; k < s.length; k += 1) {
        const c = s[k];
        if (c === ')') {
          closed = true;
          break;
        }
        if (isWhitespaceChar(c)) {
          while (k < s.length && isWhitespaceChar(s[k])) k += 1;
          if (k < s.length && s[k] === ')') {
            closed = true;
            break;
          }
          return true;
        }
        const code = _StringCharCodeAt(c, 0);
        if (
          (c === '/' && s[k + 1] === '*') ||
          c === '"' ||
          c === "'" ||
          c === '(' ||
          c === '\\' ||
          c === '{' ||
          c === '}' ||
          code <= 0x1f ||
          code === 0x7f
        ) {
          return true;
        }
      }
      if (!closed) return true;
      i = k + 1;
      continue;
    }
    i += 1;
  }
  return false;
}

function splitTopLevelSelectorList(selList) {
  // Split on top-level commas ONLY (parenDepth === 0 && bracketDepth === 0 && braceDepth === 0, quote & backslash safe)
  const out = [];
  let start = 0;
  let quote = null;
  let parenDepth = 0;
  let bracketDepth = 0;
  let braceDepth = 0;
  for (let i = 0; i < selList.length; i += 1) {
    const ch = selList[i];
    if (quote) {
      if (ch === '\\') {
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '\\') {
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '(') parenDepth += 1;
    else if (ch === ')' && parenDepth > 0) parenDepth -= 1;
    else if (ch === '[') bracketDepth += 1;
    else if (ch === ']' && bracketDepth > 0) bracketDepth -= 1;
    else if (ch === '{') braceDepth += 1;
    else if (ch === '}' && braceDepth > 0) braceDepth -= 1;
    else if (ch === ',' && parenDepth === 0 && bracketDepth === 0 && braceDepth === 0) {
      pushOwnSafe(out, _StringSlice(selList, start, i));
      start = i + 1;
    }
  }
  pushOwnSafe(out, _StringSlice(selList, start));
  return out;
}

function getFirstTopLevelCombinator(selector) {
  // Return the first top-level combinator ('+', '~', '>', ' ') outside quotes/parens/brackets/braces
  const s = _StringTrim(selector);
  let quote = null;
  let parenDepth = 0;
  let bracketDepth = 0;
  let braceDepth = 0;
  let sawSpace = false;
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (quote) {
      if (ch === '\\') {
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '\\') {
      if (sawSpace && parenDepth === 0 && bracketDepth === 0 && braceDepth === 0) return ' ';
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      if (sawSpace && parenDepth === 0 && bracketDepth === 0 && braceDepth === 0) return ' ';
      quote = ch;
      continue;
    }
    if (ch === '(') {
      if (sawSpace && parenDepth === 0 && bracketDepth === 0 && braceDepth === 0) return ' ';
      parenDepth += 1;
      continue;
    }
    if (ch === ')' && parenDepth > 0) {
      parenDepth -= 1;
      continue;
    }
    if (ch === '[') {
      if (sawSpace && parenDepth === 0 && bracketDepth === 0 && braceDepth === 0) return ' ';
      bracketDepth += 1;
      continue;
    }
    if (ch === ']' && bracketDepth > 0) {
      bracketDepth -= 1;
      continue;
    }
    if (ch === '{') {
      if (sawSpace && parenDepth === 0 && bracketDepth === 0 && braceDepth === 0) return ' ';
      braceDepth += 1;
      continue;
    }
    if (ch === '}' && braceDepth > 0) {
      braceDepth -= 1;
      continue;
    }
    if (parenDepth > 0 || bracketDepth > 0 || braceDepth > 0) continue;
    if (isWhitespaceChar(ch)) {
      sawSpace = true;
      continue;
    }
    if (ch === '+' || ch === '~' || ch === '>') {
      return ch;
    }
    if (sawSpace) {
      return ' ';
    }
  }
  return null;
}

function stripCssQuotedStrings(str) {
  let out = '';
  let quote = null;
  for (let i = 0; i < str.length; i += 1) {
    const ch = str[i];
    if (quote) {
      if (ch === '\\') {
        i += 1;
        continue;
      }
      if (ch === quote) {
        quote = null;
        out += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      out += ch;
      continue;
    }
    out += ch;
  }
  return out;
}

function extractUrlCallTarget(str, openParenIdx) {
  let i = openParenIdx + 1;
  while (i < str.length && isWhitespaceChar(str[i])) i += 1;
  if (i >= str.length) return { valid: false, target: '', endIdx: str.length };
  const first = str[i];
  if (first === '"' || first === "'") {
    const quote = first;
    i += 1;
    let raw = '';
    let closed = false;
    while (i < str.length) {
      const ch = str[i];
      if (ch === '\\' && i + 1 < str.length) {
        raw += str[i] + str[i + 1];
        i += 2;
        continue;
      }
      if (ch === quote) {
        closed = true;
        i += 1;
        break;
      }
      raw += ch;
      i += 1;
    }
    if (!closed) return { valid: false, target: '', endIdx: str.length };
    while (i < str.length && isWhitespaceChar(str[i])) i += 1;
    if (i >= str.length || str[i] !== ')') return { valid: false, target: '', endIdx: i };
    return { valid: true, target: raw, endIdx: i };
  }
  let raw = '';
  while (i < str.length && str[i] !== ')') {
    if (str[i] === '\\' && i + 1 < str.length) {
      raw += str[i] + str[i + 1];
      i += 2;
      continue;
    }
    raw += str[i];
    i += 1;
  }
  if (i >= str.length || str[i] !== ')') return { valid: false, target: '', endIdx: i };
  return { valid: true, target: raw, endIdx: i };
}

function findMatchingCloseParen(str, openParenIdx) {
  let depth = 1;
  let quote = null;
  for (let i = openParenIdx + 1; i < str.length; i += 1) {
    const ch = str[i];
    if (quote) {
      if (ch === '\\') {
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '\\') {
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '(') depth += 1;
    else if (ch === ')') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function readQuotedStringToken(str, startIdx) {
  const quote = str[startIdx];
  let raw = '';
  let i = startIdx + 1;
  while (i < str.length) {
    const ch = str[i];
    if (ch === '\\' && i + 1 < str.length) {
      raw += ch + str[i + 1];
      i += 2;
      continue;
    }
    if (ch === quote) {
      return { valid: true, raw, endIdx: i };
    }
    raw += ch;
    i += 1;
  }
  return { valid: false, raw: '', endIdx: str.length };
}

function isDisallowedTypeCall(str, openParenIdx, closeParenIdx) {
  const inner = _StringTrim(_StringSlice(str, openParenIdx + 1, closeParenIdx));
  if (!inner) return true;
  const first = inner[0];
  if (first !== '"' && first !== "'") return true;
  const tok = readQuotedStringToken(inner, 0);
  if (!tok.valid) return true;
  if (_StringTrim(_StringSlice(inner, tok.endIdx + 1)) !== '') return true;
  const decodedMime = _StringTrim(decodeCssEscapesRaw(tok.raw));
  return !testRegexSafe(SAFE_IMAGE_TYPE_MIME_RE, decodedMime);
}

const ALLOWED_IMAGE_INNER_FN_MAP = freezeNullDict({
  url: true,
  'image-set': true,
  '-webkit-image-set': true,
  '-moz-image-set': true,
  '-o-image-set': true,
  'linear-gradient': true,
  'repeating-linear-gradient': true,
  'radial-gradient': true,
  'repeating-radial-gradient': true,
  'conic-gradient': true,
  'repeating-conic-gradient': true,
});

function hasDisallowedImageFunctionArgs(str, openParenIdx, closeParenIdx, allowTypeCall) {
  let i = openParenIdx + 1;
  while (i < closeParenIdx) {
    const ch = str[i];
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === '"' || ch === "'") {
      // Quoted strings inside image-set/image/src are forbidden outside validated type("mime").
      return true;
    }
    if (ch === ':' || (ch === '/' && i + 1 < closeParenIdx && str[i + 1] === '/')) {
      return true;
    }
    if (isAsciiIdentChar(ch) && (i === openParenIdx + 1 || !isAsciiIdentChar(str[i - 1]))) {
      let end = i + 1;
      while (end < closeParenIdx && isAsciiIdentChar(str[end])) end += 1;
      let wsEnd = end;
      while (wsEnd < closeParenIdx && isWhitespaceChar(str[wsEnd])) wsEnd += 1;
      if (wsEnd < closeParenIdx && str[wsEnd] === '(') {
        const innerFn = _StringToLowerCase(_StringSlice(str, i, end));
        if (allowTypeCall && innerFn === 'type') {
          const typeClose = findMatchingCloseParen(str, wsEnd);
          if (typeClose === -1 || typeClose >= closeParenIdx) return true;
          if (isDisallowedTypeCall(str, wsEnd, typeClose)) return true;
          i = typeClose + 1;
          continue;
        }
        if (!_ObjectHasOwn(ALLOWED_IMAGE_INNER_FN_MAP, innerFn)) {
          return true;
        }
      }
      i = end;
      continue;
    }
    i += 1;
  }
  return false;
}

function hasDisallowedOwnerImageFunction(str) {
  let quote = null;
  let i = 0;
  while (i < str.length) {
    const ch = str[i];
    if (quote) {
      if (ch === '\\') {
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i += 1;
      continue;
    }
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      i += 1;
      continue;
    }
    if (isAsciiIdentChar(ch) && (i === 0 || !isAsciiIdentChar(str[i - 1]))) {
      let end = i + 1;
      while (end < str.length && isAsciiIdentChar(str[end])) end += 1;
      let wsEnd = end;
      while (wsEnd < str.length && isWhitespaceChar(str[wsEnd])) wsEnd += 1;
      if (wsEnd < str.length && str[wsEnd] === '(') {
        const fnName = _StringToLowerCase(_StringSlice(str, i, end));
        if (_ObjectHasOwn(IMAGE_FN_NAME_MAP, fnName)) {
          const closeIdx = findMatchingCloseParen(str, wsEnd);
          if (closeIdx === -1) return true;
          const allowTypeCall = fnName !== 'image' && fnName !== 'src';
          if (hasDisallowedImageFunctionArgs(str, wsEnd, closeIdx, allowTypeCall)) {
            return true;
          }
          i = wsEnd + 1;
          continue;
        }
      }
      i = end;
      continue;
    }
    i += 1;
  }
  return false;
}

function hasDisallowedOwnerUrl(str) {
  let quote = null;
  let i = 0;
  while (i < str.length) {
    const ch = str[i];
    if (quote) {
      if (ch === '\\') {
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i += 1;
      continue;
    }
    if (ch === '/' && i + 1 < str.length && str[i + 1] === '*') {
      const endComment = _StringIndexOf(str, '*/', i + 2);
      if (endComment === -1) return true;
      i = endComment + 2;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      i += 1;
      continue;
    }
    if (ch === '\\') {
      i += 2;
      continue;
    }
    const c0 = _StringToLowerCase(ch);
    if (
      c0 === 'u' &&
      i + 3 < str.length &&
      _StringToLowerCase(_StringSlice(str, i, i + 4)) === 'url('
    ) {
      const prev = i > 0 ? str[i - 1] : '';
      const isIdentPrev = prev && ((prev >= 'a' && prev <= 'z') || (prev >= 'A' && prev <= 'Z') || (prev >= '0' && prev <= '9') || prev === '-' || prev === '_');
      if (!isIdentPrev) {
        const parsed = extractUrlCallTarget(str, i + 3);
        if (!parsed.valid) return true;
        const target = _StringTrim(decodeCssEscapesRaw(parsed.target));
        if (!testRegexSafe(SAFE_LOCAL_FRAGMENT_URL_RE, target)) {
          return true;
        }
        i = parsed.endIdx + 1;
        continue;
      }
    }
    i += 1;
  }
  return false;
}

function hasForbiddenOwnerSiblingSelector(cleanCss) {
  let i = 0;
  const len = cleanCss.length;
  while (i < len) {
    const delim = findNextTopLevelDelimiter(cleanCss, i);
    if (!delim) break;
    if (delim.ch === ';') {
      i = delim.idx + 1;
      continue;
    }
    const braceIdx = delim.idx;
    const prelude = _StringSlice(cleanCss, i, braceIdx);
    const closeIdx = findMatchingCloseBrace(cleanCss, braceIdx);
    const body = _StringSlice(cleanCss, braceIdx + 1, closeIdx);
    const lowerPrelude = _StringToLowerCase(_StringTrim(prelude));
    if (
      _StringStartsWith(lowerPrelude, '@media') ||
      _StringStartsWith(lowerPrelude, '@supports') ||
      _StringStartsWith(lowerPrelude, '@layer')
    ) {
      if (hasForbiddenOwnerSiblingSelector(body)) return true;
    } else if (!_StringStartsWith(lowerPrelude, '@')) {
      const selectors = splitTopLevelSelectorList(prelude);
      for (let sIdx = 0; sIdx < selectors.length; sIdx += 1) {
        const trimmed = _StringTrim(selectors[sIdx]);
        if (!trimmed) continue;
        if (trimmed[0] === '+' || trimmed[0] === '~') return true;
        if (testRegexSafe(HOST_CONTEXT_SELECTOR_RE, trimmed)) return true;
        if (testRegexSafe(OWNER_OR_ROOT_SELECTOR_RE, trimmed)) {
          const firstComb = getFirstTopLevelCombinator(trimmed);
          if (firstComb === '+' || firstComb === '~') return true;
        }
      }
    }
    i = closeIdx + 1;
  }
  return false;
}

function hasForbiddenOwnerNesting(cleanCss, inKeyframes = false) {
  let i = 0;
  const len = cleanCss.length;
  while (i < len) {
    const delim = findNextTopLevelDelimiter(cleanCss, i);
    if (!delim) break;
    if (delim.ch === ';') {
      i = delim.idx + 1;
      continue;
    }
    const braceIdx = delim.idx;
    const prelude = _StringToLowerCase(_StringTrim(_StringSlice(cleanCss, i, braceIdx)));
    const closeIdx = findMatchingCloseBrace(cleanCss, braceIdx);
    const body = _StringSlice(cleanCss, braceIdx + 1, closeIdx);
    if (inKeyframes) {
      if (findNextTopLevelChar(body, 0, '{') !== -1) return true;
    } else if (
      _StringStartsWith(prelude, '@media') ||
      _StringStartsWith(prelude, '@supports') ||
      _StringStartsWith(prelude, '@layer')
    ) {
      if (hasForbiddenOwnerNesting(body, false)) return true;
    } else if (_StringStartsWith(prelude, '@keyframes') || _StringStartsWith(prelude, '@-webkit-keyframes')) {
      if (hasForbiddenOwnerNesting(body, true)) return true;
    } else {
      // Structurally disallow CSS Nesting Level 1 (`{` inside any non-@ style rule body) in owner scope
      if (findNextTopLevelChar(body, 0, '{') !== -1) return true;
    }
    i = closeIdx + 1;
  }
  return false;
}

function hasDisallowedOwnerAtRule(decoded) {
  let quote = null;
  let i = 0;
  while (i < decoded.length) {
    const ch = decoded[i];
    if (quote) {
      if (ch === '\\') {
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i += 1;
      continue;
    }
    if (ch === '/' && i + 1 < decoded.length && decoded[i + 1] === '*') {
      const endComment = _StringIndexOf(decoded, '*/', i + 2);
      if (endComment === -1) return true;
      i = endComment + 2;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      i += 1;
      continue;
    }
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch !== '@') {
      i += 1;
      continue;
    }
    let end = i + 1;
    while (end < decoded.length && isAsciiAtRuleChar(decoded[end])) {
      end += 1;
    }
    if (end > i + 1) {
      const ruleName = _StringToLowerCase(_StringSlice(decoded, i, end));
      if (!_ObjectHasOwn(ALLOWED_OWNER_AT_RULE_MAP, ruleName)) {
        return true;
      }
      i = end;
    } else {
      i += 1;
    }
  }
  return false;
}

/**
 * Validates safe css text.
 *
 * @param {string} cssText
 * @param {Record<string, unknown>} opts
 * @returns {Record<string, unknown>}
 */
function validateSafeCssText(cssText, opts) {
  const scope = opts && _ObjectHasOwn(opts, 'scope') && opts.scope !== undefined ? opts.scope : STYLE_SCOPES.OWNER;
  if (typeof cssText !== 'string') {
    return { ok: false, reason: 'ERR_CSS_NOT_STRING' };
  }
  const normalized = preprocessCssInput(cssText);
  const strippedSpace = stripCssComments(normalized, ' ');
  if (!validateCssSyntaxBalanced(normalized) || (strippedSpace !== normalized && !validateCssSyntaxBalanced(strippedSpace))) {
    return { ok: false, reason: 'ERR_FORBIDDEN_CSS_SYNTAX' };
  }
  const strippedCollapsed = stripCssComments(normalized, '');
  const decoded = decodeCssEscapesRaw(strippedCollapsed);
  const decodedNoStrip = strippedCollapsed === normalized ? decoded : decodeCssEscapesRaw(normalized);
  for (let i = 0; i < DANGEROUS_CSS_PATTERNS.length; i += 1) {
    const pat = DANGEROUS_CSS_PATTERNS[i];
    if (
      testRegexSafe(pat, decoded) ||
      (decodedNoStrip !== decoded && testRegexSafe(pat, decodedNoStrip)) ||
      (normalized !== decoded && testRegexSafe(pat, normalized))
    ) {
      return { ok: false, reason: 'ERR_UNSAFE_CSS_CONSTRUCT' };
    }
  }
  const identDecoded = decodeIdentEscapesForUrlCheck(normalized);
  if (
    hasInvalidUnquotedUrlToken(normalized) ||
    (strippedSpace !== normalized && hasInvalidUnquotedUrlToken(strippedSpace)) ||
    (identDecoded !== normalized && hasInvalidUnquotedUrlToken(identDecoded)) ||
    hasDangerousUnquotedEscape(normalized)
  ) {
    return { ok: false, reason: 'ERR_FORBIDDEN_CSS_SYNTAX' };
  }
  if (scope === STYLE_SCOPES.OWNER) {
    const identDecodedSpace =
      strippedSpace === normalized ? identDecoded : decodeIdentEscapesForUrlCheck(strippedSpace);
    const identDecodedCollapsed =
      strippedCollapsed === normalized ? identDecoded : decodeIdentEscapesForUrlCheck(strippedCollapsed);
    if (
      testRegexSafe(AT_RULE_ESCAPE_RE, strippedSpace) ||
      (strippedCollapsed !== strippedSpace && testRegexSafe(AT_RULE_ESCAPE_RE, strippedCollapsed))
    ) {
      return { ok: false, reason: 'ERR_FORBIDDEN_CSS_AT_RULE' };
    }
    if (
      hasDisallowedOwnerAtRule(decoded) ||
      (identDecodedSpace !== decoded && hasDisallowedOwnerAtRule(identDecodedSpace)) ||
      (identDecodedCollapsed !== decoded &&
        identDecodedCollapsed !== identDecodedSpace &&
        hasDisallowedOwnerAtRule(identDecodedCollapsed))
    ) {
      return { ok: false, reason: 'ERR_FORBIDDEN_CSS_AT_RULE' };
    }
    if (
      hasForbiddenOwnerSiblingSelector(strippedSpace) ||
      (decoded !== strippedSpace && hasForbiddenOwnerSiblingSelector(decoded)) ||
      (identDecodedSpace !== strippedSpace &&
        identDecodedSpace !== decoded &&
        hasForbiddenOwnerSiblingSelector(identDecodedSpace)) ||
      (identDecodedCollapsed !== strippedSpace &&
        identDecodedCollapsed !== decoded &&
        identDecodedCollapsed !== identDecodedSpace &&
        hasForbiddenOwnerSiblingSelector(identDecodedCollapsed))
    ) {
      return { ok: false, reason: 'ERR_FORBIDDEN_CSS_SELECTOR' };
    }
    const strippedQuotes = stripCssQuotedStrings(decoded);
    const strippedIdentSpaceQuotes =
      identDecodedSpace !== decoded ? stripCssQuotedStrings(identDecodedSpace) : strippedQuotes;
    const strippedIdentCollapsedQuotes =
      identDecodedCollapsed !== decoded && identDecodedCollapsed !== identDecodedSpace
        ? stripCssQuotedStrings(identDecodedCollapsed)
        : strippedQuotes;
    if (
      testRegexSafe(FORBIDDEN_NESTING_RE, strippedQuotes) ||
      (strippedIdentSpaceQuotes !== strippedQuotes && testRegexSafe(FORBIDDEN_NESTING_RE, strippedIdentSpaceQuotes)) ||
      (strippedIdentCollapsedQuotes !== strippedQuotes &&
        strippedIdentCollapsedQuotes !== strippedIdentSpaceQuotes &&
        testRegexSafe(FORBIDDEN_NESTING_RE, strippedIdentCollapsedQuotes)) ||
      hasForbiddenOwnerNesting(strippedSpace) ||
      (decoded !== strippedSpace && hasForbiddenOwnerNesting(decoded)) ||
      (identDecodedSpace !== strippedSpace &&
        identDecodedSpace !== decoded &&
        hasForbiddenOwnerNesting(identDecodedSpace)) ||
      (identDecodedCollapsed !== strippedSpace &&
        identDecodedCollapsed !== decoded &&
        identDecodedCollapsed !== identDecodedSpace &&
        hasForbiddenOwnerNesting(identDecodedCollapsed))
    ) {
      return { ok: false, reason: 'ERR_FORBIDDEN_CSS_NESTING' };
    }
    if (
      hasDisallowedOwnerUrl(strippedSpace) ||
      (strippedCollapsed !== strippedSpace && hasDisallowedOwnerUrl(strippedCollapsed)) ||
      (decoded !== strippedSpace && hasDisallowedOwnerUrl(decoded)) ||
      (identDecoded !== strippedSpace && hasDisallowedOwnerUrl(identDecoded)) ||
      (identDecodedSpace !== strippedSpace &&
        identDecodedSpace !== identDecoded &&
        hasDisallowedOwnerUrl(identDecodedSpace)) ||
      (identDecodedCollapsed !== strippedSpace &&
        identDecodedCollapsed !== identDecoded &&
        identDecodedCollapsed !== identDecodedSpace &&
        hasDisallowedOwnerUrl(identDecodedCollapsed)) ||
      hasDisallowedOwnerImageFunction(strippedSpace) ||
      (strippedCollapsed !== strippedSpace && hasDisallowedOwnerImageFunction(strippedCollapsed)) ||
      (identDecoded !== strippedSpace && hasDisallowedOwnerImageFunction(identDecoded)) ||
      (identDecodedSpace !== strippedSpace &&
        identDecodedSpace !== identDecoded &&
        hasDisallowedOwnerImageFunction(identDecodedSpace)) ||
      (identDecodedCollapsed !== identDecoded &&
        identDecodedCollapsed !== strippedCollapsed &&
        identDecodedCollapsed !== identDecodedSpace &&
        hasDisallowedOwnerImageFunction(identDecodedCollapsed))
    ) {
      return { ok: false, reason: 'ERR_UNSAFE_CSS_CONSTRUCT' };
    }
  }
  return { ok: true };
}

function findNextTopLevelMatch(str, startIdx, charA, charB) {
  let quote = null;
  let parenDepth = 0;
  let bracketDepth = 0;
  let braceDepth = 0;
  for (let i = startIdx; i < str.length; i += 1) {
    const ch = str[i];
    if (quote) {
      if (ch === '\\') {
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '\\') {
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (parenDepth === 0 && bracketDepth === 0 && braceDepth === 0 && (ch === charA || (charB !== null && ch === charB))) {
      return { idx: i, ch };
    }
    if (ch === '(') parenDepth += 1;
    else if (ch === ')' && parenDepth > 0) parenDepth -= 1;
    else if (ch === '[') bracketDepth += 1;
    else if (ch === ']' && bracketDepth > 0) bracketDepth -= 1;
    else if (ch === '{') braceDepth += 1;
    else if (ch === '}' && braceDepth > 0) braceDepth -= 1;
  }
  return null;
}

function findNextTopLevelDelimiter(str, startIdx) {
  return findNextTopLevelMatch(str, startIdx, '{', ';');
}

function findNextTopLevelChar(str, startIdx, targetChar) {
  const hit = findNextTopLevelMatch(str, startIdx, targetChar, null);
  return hit ? hit.idx : -1;
}

function findMatchingCloseBrace(str, openBraceIdx) {
  let depth = 1;
  let parenDepth = 0;
  let bracketDepth = 0;
  let quote = null;
  for (let j = openBraceIdx + 1; j < str.length; j += 1) {
    const ch = str[j];
    if (quote) {
      if (ch === '\\') {
        j += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '\\') {
      j += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '(') {
      parenDepth += 1;
      continue;
    }
    if (ch === ')' && parenDepth > 0) {
      parenDepth -= 1;
      continue;
    }
    if (ch === '[') {
      bracketDepth += 1;
      continue;
    }
    if (ch === ']' && bracketDepth > 0) {
      bracketDepth -= 1;
      continue;
    }
    if (parenDepth === 0 && bracketDepth === 0) {
      if (ch === '{') depth += 1;
      else if (ch === '}') {
        depth -= 1;
        if (depth === 0) return j;
      }
    }
  }
  return str.length;
}

function escapeAttrValue(str) {
  const s = _String(str);
  if (!_StringIncludes(s, '"') && !_StringIncludes(s, '\\')) return s;
  let out = '';
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (ch === '\\') out += '\\\\';
    else if (ch === '"') out += '\\"';
    else out += ch;
  }
  return out;
}

function sanitizeKeyframeSuffix(pluginId) {
  const s = _String(pluginId);
  let out = '';
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    const ok =
      (ch >= 'a' && ch <= 'z') ||
      (ch >= 'A' && ch <= 'Z') ||
      (ch >= '0' && ch <= '9') ||
      ch === '-' ||
      ch === '_';
    out += ok ? ch : '_';
  }
  return out || 'owner';
}

function collectDeclaredKeyframes(cleanCss, nameSet) {
  let i = 0;
  const len = cleanCss.length;
  while (i < len) {
    const delim = findNextTopLevelDelimiter(cleanCss, i);
    if (!delim) break;
    if (delim.ch === ';') {
      i = delim.idx + 1;
      continue;
    }
    const braceIdx = delim.idx;
    const prelude = _StringTrim(_StringSlice(cleanCss, i, braceIdx));
    const closeIdx = findMatchingCloseBrace(cleanCss, braceIdx);
    const body = _StringSlice(cleanCss, braceIdx + 1, closeIdx);
    const lowerPrelude = _StringToLowerCase(prelude);
    if (
      _StringStartsWith(lowerPrelude, '@media') ||
      _StringStartsWith(lowerPrelude, '@supports') ||
      _StringStartsWith(lowerPrelude, '@layer')
    ) {
      collectDeclaredKeyframes(body, nameSet);
    } else {
      const km = _RegExpExec(KEYFRAMES_NAME_RE, prelude);
      const kfName = km ? km[1] || km[2] || km[3] : '';
      if (kfName) _SetAdd(nameSet, kfName);
    }
    i = closeIdx + 1;
  }
}

function rewriteAnimationRefs(body, keyframeNames, suffix) {
  if (_SetSize(keyframeNames) === 0 || !_StringIncludes(_StringToLowerCase(body), 'animation')) {
    return body;
  }
  let out = '';
  let lastEnd = 0;
  ANIM_DECL_RE.lastIndex = 0;
  let m = _RegExpExec(ANIM_DECL_RE, body);
  while (m !== null) {
    out += _StringSlice(body, lastEnd, m.index) + m[1] + m[2];
    const val = m[3];
    let valOut = '';
    let valLast = 0;
    IDENT_TOKEN_RE.lastIndex = 0;
    let idm = _RegExpExec(IDENT_TOKEN_RE, val);
    while (idm !== null) {
      valOut += _StringSlice(val, valLast, idm.index);
      const tok = idm[0];
      valOut += _SetHas(keyframeNames, tok) ? `${tok}${suffix}` : tok;
      valLast = idm.index + tok.length;
      idm = _RegExpExec(IDENT_TOKEN_RE, val);
    }
    out += valOut + _StringSlice(val, valLast);
    lastEnd = m.index + m[0].length;
    m = _RegExpExec(ANIM_DECL_RE, body);
  }
  return out + _StringSlice(body, lastEnd);
}

function makeStyleKey(pluginId, styleId) {
  const pid = _String(pluginId);
  return `${pid.length}:${pid}:${_String(styleId)}`;
}

/**
 * Scopes css to owner.
 *
 * @param {string} cssText
 * @param {string} pluginId
 * @param {Set<string>} [sharedKeyframes]
 * @returns {string}
 */
function scopeCssToOwner(cssText, pluginId, sharedKeyframes) {
  const ownerPrefix = `[data-addon-host-owner="${escapeAttrValue(pluginId)}"]`;
  const kfSuffix = `--ag-${sanitizeKeyframeSuffix(pluginId)}`;
  const clean = stripCssComments(preprocessCssInput(cssText), ' ');
  const keyframeNames = sharedKeyframes || new _Set();
  if (!sharedKeyframes) {
    collectDeclaredKeyframes(clean, keyframeNames);
  }
  let out = '';
  let i = 0;
  const len = clean.length;

  function prefixSelectorList(selList) {
    const parts = splitTopLevelSelectorList(selList);
    let result = '';
    for (let idx = 0; idx < parts.length; idx += 1) {
      const trimmed = _StringTrim(parts[idx]);
      if (!trimmed) continue;
      let scoped;
      const lowerTrimmed = _StringToLowerCase(trimmed);
      const isExactHostSelector =
        _StringStartsWith(lowerTrimmed, ':host') &&
        (lowerTrimmed.length === 5 ||
          lowerTrimmed[5] === '(' ||
          lowerTrimmed[5] === ':' ||
          lowerTrimmed[5] === '.' ||
          lowerTrimmed[5] === '[' ||
          isWhitespaceChar(lowerTrimmed[5]) ||
          lowerTrimmed[5] === '>' ||
          lowerTrimmed[5] === '+' ||
          lowerTrimmed[5] === '~' ||
          lowerTrimmed[5] === ',');
      if (isExactHostSelector) {
        scoped = trimmed;
      } else if (
        trimmed === ownerPrefix ||
        _StringStartsWith(trimmed, `${ownerPrefix} `) ||
        _StringStartsWith(trimmed, `${ownerPrefix}>`) ||
        _StringStartsWith(trimmed, `${ownerPrefix}.`) ||
        _StringStartsWith(trimmed, `${ownerPrefix}#`) ||
        _StringStartsWith(trimmed, `${ownerPrefix}:`) ||
        _StringStartsWith(trimmed, `${ownerPrefix}[`)
      ) {
        scoped = trimmed;
      } else {
        const rootMatch = _RegExpExec(ROOT_SELECTOR_PREFIX_RE, trimmed);
        if (rootMatch) {
          scoped = `${ownerPrefix}${_StringSlice(trimmed, rootMatch[0].length)}`;
        } else {
          scoped = `${ownerPrefix} ${trimmed}`;
        }
      }
      result = result ? `${result}, ${scoped}` : scoped;
    }
    return result;
  }

  while (i < len) {
    const delim = findNextTopLevelDelimiter(clean, i);
    if (!delim) {
      out += _StringSlice(clean, i);
      break;
    }
    if (delim.ch === ';') {
      out += _StringSlice(clean, i, delim.idx + 1);
      i = delim.idx + 1;
      continue;
    }
    const braceIdx = delim.idx;
    const prelude = _StringSlice(clean, i, braceIdx);
    const closeIdx = findMatchingCloseBrace(clean, braceIdx);
    const body = _StringSlice(clean, braceIdx + 1, closeIdx);
    const lowerPrelude = _StringToLowerCase(_StringTrim(prelude));
    if (
      _StringStartsWith(lowerPrelude, '@media') ||
      _StringStartsWith(lowerPrelude, '@supports') ||
      _StringStartsWith(lowerPrelude, '@layer')
    ) {
      out += `${prelude}{${scopeCssToOwner(body, pluginId, keyframeNames)}}`;
    } else if (_StringStartsWith(lowerPrelude, '@keyframes') || _StringStartsWith(lowerPrelude, '@-webkit-keyframes')) {
      const trimmedPrelude = _StringTrim(prelude);
      const km = _RegExpExec(KEYFRAMES_NAME_RE, trimmedPrelude);
      const kfName = km ? km[1] || km[2] || km[3] : '';
      if (kfName) {
        const nameIdx = _StringIndexOf(prelude, kfName);
        const scopedPrelude =
          nameIdx >= 0
            ? `${_StringSlice(prelude, 0, nameIdx)}${kfName}${kfSuffix}${_StringSlice(prelude, nameIdx + kfName.length)}`
            : prelude;
        out += `${scopedPrelude}{${body}}`;
      } else {
        out += `${prelude}{${body}}`;
      }
    } else if (_StringStartsWith(lowerPrelude, '@')) {
      out += `${prelude}{${body}}`;
    } else {
      out += `${prefixSelectorList(prelude)} {${rewriteAnimationRefs(body, keyframeNames, kfSuffix)}}`;
    }
    i = closeIdx + 1;
  }
  return out;
}

/**
 * Creates and returns a configured style manager instance.
 *
 * @param {Record<string, unknown>} doc
 * @returns {Record<string, unknown>}
 */
function createStyleManager(doc) {
  const recordsByKey = new _Map(); // `${pluginId}:${styleId}` -> { pluginId, styleId, scope, slotId, finalCss, headEl, shadowEls: Map<ShadowRoot, Element> }
  const shadowRootsByOwner = new _Map(); // pluginId -> Map<slotId, Set<ShadowRoot>>

  function upsertStyleElement(parentNode, existingEl, pluginId, styleId, scope, finalCss) {
    if (!parentNode || typeof parentNode.appendChild !== 'function') return null;
    let el = existingEl;
    if (!el || !el.parentNode) {
      el = doc.createElement('style');
      el.setAttribute('data-addon-host-owner', pluginId);
      el.setAttribute('data-addon-host-style', `${pluginId}:${styleId}`);
      el.setAttribute('data-addon-host-style-scope', scope);
      parentNode.appendChild(el);
    }
    el.textContent = finalCss;
    return el;
  }

  function removeHeadStyle(rec) {
    if (rec && rec.headEl && rec.headEl.parentNode && typeof rec.headEl.parentNode.removeChild === 'function') {
      try {
        rec.headEl.parentNode.removeChild(rec.headEl);
      } catch (err) {
        reportSafeWarn('style-manager:removeHeadStyle', err);
      }
    }
    if (rec) rec.headEl = null;
  }

  function registerShadowRoot(pluginId, slotId, shadowRoot) {
    if (!shadowRoot) return;
    let map = _MapGet(shadowRootsByOwner, pluginId);
    if (!map) {
      map = new _Map();
      _MapSet(shadowRootsByOwner, pluginId, map);
    }
    let srSet = _MapGet(map, slotId);
    if (!srSet) {
      srSet = new _Set();
      _MapSet(map, slotId, srSet);
    }
    _SetAdd(srSet, shadowRoot);
    _MapForEach(recordsByKey, (rec) => {
      if (rec.pluginId !== pluginId) return;
      if (rec.slotId && rec.slotId !== slotId) return;
      if (rec.scope !== STYLE_SCOPES.OWNER && rec.slotId !== slotId) return;
      const el = upsertStyleElement(
        shadowRoot,
        _MapGet(rec.shadowEls, shadowRoot),
        pluginId,
        rec.styleId,
        rec.scope,
        rec.finalCss
      );
      if (el) _MapSet(rec.shadowEls, shadowRoot, el);
      if (rec.slotId === slotId && rec.headEl) {
        removeHeadStyle(rec);
      }
    });
  }

  function unregisterShadowRoot(pluginId, slotId, shadowRoot = null) {
    const map = _MapGet(shadowRootsByOwner, pluginId);
    if (!map) return;
    const srSet = _MapGet(map, slotId);
    if (!srSet) return;
    const targets = [];
    if (shadowRoot) {
      if (_SetHas(srSet, shadowRoot)) {
        pushOwnSafe(targets, shadowRoot);
      }
    } else {
      _SetForEach(srSet, (sr) => {
        pushOwnSafe(targets, sr);
      });
    }
    for (let t = 0; t < targets.length; t += 1) {
      const sr = targets[t];
      _SetDelete(srSet, sr);
      _MapForEach(recordsByKey, (rec) => {
        if (rec.pluginId !== pluginId) return;
        const el = _MapGet(rec.shadowEls, sr);
        if (el && el.parentNode && typeof el.parentNode.removeChild === 'function') {
          try {
            el.parentNode.removeChild(el);
          } catch (err) {
            reportSafeWarn('style-manager:removeShadowStyle', err);
          }
        }
        _MapDelete(rec.shadowEls, sr);
      });
    }
    if (_SetSize(srSet) === 0) {
      _MapDelete(map, slotId);
    }
    if (_MapSize(map) === 0) {
      _MapDelete(shadowRootsByOwner, pluginId);
    }
  }

  function injectStyle(pluginMeta, styleId, cssText, opts) {
    const isMetaObj = _Boolean(pluginMeta && typeof pluginMeta === 'object');
    const pluginId = isMetaObj && _ObjectHasOwn(pluginMeta, 'pluginId') ? pluginMeta.pluginId : null;
    if (!pluginId || typeof pluginId !== 'string') {
      throw new _Error(CORE_ERROR_CODES.INVALID_PLUGIN_ID);
    }
    if (!styleId || typeof styleId !== 'string') {
      throw new _Error('ERR_INVALID_STYLE_ID');
    }
    const trustLevel = isMetaObj && _ObjectHasOwn(pluginMeta, 'trustLevel') ? pluginMeta.trustLevel : TRUST_LEVELS.RESTRICTED;
    const hasDocTransform = _Boolean(
      isMetaObj && _ObjectHasOwn(pluginMeta, 'hasDocumentTransformSlot') && pluginMeta.hasDocumentTransformSlot
    );
    const defaultScope =
      trustLevel === TRUST_LEVELS.TRUSTED && hasDocTransform
        ? STYLE_SCOPES.GLOBAL
        : STYLE_SCOPES.OWNER;
    const ownScope = opts && _ObjectHasOwn(opts, 'scope') && opts.scope ? _String(opts.scope) : defaultScope;
    if (ownScope !== STYLE_SCOPES.OWNER && ownScope !== STYLE_SCOPES.GLOBAL) {
      throw new _Error(`ERR_INVALID_STYLE_SCOPE:${ownScope}`);
    }
    if (ownScope === STYLE_SCOPES.GLOBAL && trustLevel !== TRUST_LEVELS.TRUSTED) {
      throw new _Error('ERR_RESTRICTED_GLOBAL_CSS_FORBIDDEN');
    }

    const safeCheck = validateSafeCssText(cssText, { scope: ownScope });
    if (!safeCheck.ok) {
      throw new _Error(safeCheck.reason);
    }

    const rawSlotId = getOwn(opts, 'slotId');
    const slotId = typeof rawSlotId === 'string' && rawSlotId ? rawSlotId : null;
    const finalCss = ownScope === STYLE_SCOPES.GLOBAL ? cssText : scopeCssToOwner(cssText, pluginId);
    const key = makeStyleKey(pluginId, styleId);
    let rec = _MapGet(recordsByKey, key);
    if (!rec) {
      rec = { pluginId, styleId, scope: ownScope, slotId, finalCss, headEl: null, shadowEls: new _Map() };
      _MapSet(recordsByKey, key, rec);
    } else {
      rec.scope = ownScope;
      rec.slotId = slotId;
      rec.finalCss = finalCss;
    }

    const ownerShadows = _MapGet(shadowRootsByOwner, pluginId);
    const specificSet = slotId && ownerShadows ? _MapGet(ownerShadows, slotId) : null;
    const hasSpecificShadow = _Boolean(specificSet && _SetSize(specificSet) > 0);

    if (hasSpecificShadow) {
      removeHeadStyle(rec);
      let firstEl = null;
      _SetForEach(specificSet, (sr) => {
        const el = upsertStyleElement(sr, _MapGet(rec.shadowEls, sr), pluginId, styleId, ownScope, finalCss);
        if (el) {
          _MapSet(rec.shadowEls, sr, el);
          if (!firstEl) firstEl = el;
        }
      });
      return firstEl;
    }

    const head = doc.head || doc.documentElement || doc.body;
    rec.headEl = upsertStyleElement(head, rec.headEl, pluginId, styleId, ownScope, finalCss);
    if (ownerShadows && ownScope === STYLE_SCOPES.OWNER) {
      _MapForEach(ownerShadows, (srSet, sId) => {
        if (slotId && slotId !== sId) return;
        _SetForEach(srSet, (sr) => {
          const el = upsertStyleElement(sr, _MapGet(rec.shadowEls, sr), pluginId, styleId, ownScope, finalCss);
          if (el) _MapSet(rec.shadowEls, sr, el);
        });
      });
    }

    return rec.headEl;
  }

  function removeStyle(pluginId, styleId) {
    const key = makeStyleKey(pluginId, styleId);
    const rec = _MapGet(recordsByKey, key);
    if (!rec) return false;
    if (rec.headEl && rec.headEl.parentNode && typeof rec.headEl.parentNode.removeChild === 'function') {
      try {
        rec.headEl.parentNode.removeChild(rec.headEl);
      } catch (err) {
        reportSafeWarn(`style-manager:removeStyleHead(${key})`, err);
      }
    }
    _MapForEach(rec.shadowEls, (el) => {
      if (el && el.parentNode && typeof el.parentNode.removeChild === 'function') {
        try {
          el.parentNode.removeChild(el);
        } catch (err) {
          reportSafeWarn(`style-manager:removeStyleShadow(${key})`, err);
        }
      }
    });
    _MapDelete(recordsByKey, key);
    return true;
  }

  function disposePluginStyles(pluginId) {
    const styleIds = [];
    _MapForEach(recordsByKey, (rec) => {
      if (rec.pluginId === pluginId) {
        pushOwnSafe(styleIds, rec.styleId);
      }
    });
    for (let i = 0; i < styleIds.length; i += 1) {
      removeStyle(pluginId, styleIds[i]);
    }
    _MapDelete(shadowRootsByOwner, pluginId);
  }

  return _ObjectFreeze({
    registerShadowRoot,
    unregisterShadowRoot,
    injectStyle,
    removeStyle,
    disposePluginStyles,
  });
}

module.exports = {
  validateSafeCssText,
  scopeCssToOwner,
  createStyleManager,
};
