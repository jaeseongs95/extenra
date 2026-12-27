'use strict';

/**
 * Pure Zero-Dependency Primordial-Safe Linear-Time Text Redactor (v4.1.0 — SOLID #0).
 *
 * Shared across Desktop Main (`renderer-injector.js`), Desktop Isolated World 998
 * (`security-redactor.js`), and Remote Web (`remote-host-bridge.js`) without cross-layer
 * Main -> Renderer dependencies.
 *
 * - `redactSensitiveText(input)`: strict O(N) best-effort redactor for diagnostics and
 *   backward-compatible `ctx.security.redactText()`. Preserves `'REDACTED'`, `'[REDACTED]'`,
 *   and `'••••••••'` sentinel idempotency. Never used as a substitute for Zero-Raw-Echo on
 *   host IPC error boundaries.
 */

const _String = String;
const _StringSlice = Function.prototype.call.bind(String.prototype.slice);
const _StringCharCodeAt = Function.prototype.call.bind(String.prototype.charCodeAt);
const _StringIndexOf = Function.prototype.call.bind(String.prototype.indexOf);
const _StringToLowerCase = Function.prototype.call.bind(String.prototype.toLowerCase);
const _RegExpExec = Function.prototype.call.bind(RegExp.prototype.exec);
const _ObjectCreate = Object.create;
const _ObjectFreeze = Object.freeze;

const REDACTED_MARKER = '[REDACTED]';
const MAX_REDACT_INPUT_CHARS = 65536;

const PEM_BEGIN_MARKER = '-----BEGIN ';
const PEM_KEY_MARKER = 'PRIVATE KEY-----';
const PEM_END_MARKER = '-----END ';
const MAX_PEM_HEADER_LABEL_OFFSET = 64;

/**
 * Frozen public lookup map of sensitive header/key names re-exported by `security-redactor.js`.
 * @type {Readonly<Record<string, true>>}
 */
const SENSITIVE_KEY_MAP = (() => {
  const keys = [
    'api_key',
    'apikey',
    'api-key',
    'access_token',
    'access-token',
    'refresh_token',
    'refresh-token',
    'id_token',
    'id-token',
    'auth_token',
    'auth-token',
    'client_secret',
    'client-secret',
    'secret_key',
    'secret-key',
    'private_key',
    'private-key',
    'authorization',
    'proxy-authorization',
    'x-api-key',
    'x-auth-token',
    'x-access-token',
    'x-csrf-token',
    'x-statusbar-token',
    'x-addon-host-token',
    'x-addon-host-lease-token',
    'cookie',
    'set-cookie',
    'password',
    'passwd',
    'pwd',
    'secret',
    'token',
    'auth',
    'key',
    'signature',
    'sig',
    'session_id',
    'session-id',
  ];
  const map = _ObjectCreate(null);
  for (let i = 0; i < keys.length; i += 1) {
    map[keys[i]] = true;
  }
  return _ObjectFreeze(map);
})();

// Linear O(N) non-backtracking patterns (bounded overall by MAX_REDACT_INPUT_CHARS = 65536)
// without artificial 512/160-char truncation caps so long OIDC JWTs, cookies, and API keys
// are fully redacted with zero trailing plaintext leakage.
const BEARER_SCHEME_RE = /\b(Bearer|Basic|Token|ApiKey)[ \t]+(\[REDACTED\][^\s"',;}\])]*|[^\s"',;}\])]{4,})/gi;
const HEADER_SECRET_RE =
  /\b(authorization|proxy-authorization|cookie|set-cookie|x-api-key|x-auth-token|x-access-token|x-csrf-token|x-statusbar-token|x-addon-host-token|x-addon-host-lease-token)[ \t]*:[ \t]*([^\r\n]+)/gi;
const QUERY_SECRET_RE =
  /([?&]|%3[fF]|%26)(api[_-]?key|access[_-]?token|refresh[_-]?token|id[_-]?token|client[_-]?secret|session[_-]?id|token|secret|password|passwd|pwd|authorization|auth|signature|sig|key)(?:=|%3[dD])((?:[^&#\s"'<>%]|%(?!26))+)/gi;
const KV_QUOTED_KEY_PREFIX_RE =
  /("(?:api[_-]?key|access[_-]?token|refresh[_-]?token|id[_-]?token|client[_-]?secret|secret[_-]?key|private[_-]?key|password|passwd|pwd|secret|token|authorization|x-api-key|x-auth-token|x-access-token)"|'(?:api[_-]?key|access[_-]?token|refresh[_-]?token|id[_-]?token|client[_-]?secret|secret[_-]?key|private[_-]?key|password|passwd|pwd|secret|token|authorization|x-api-key|x-auth-token|x-access-token)'|\b(?:api[_-]?key|access[_-]?token|refresh[_-]?token|id[_-]?token|client[_-]?secret|secret[_-]?key|private[_-]?key|password|passwd|pwd|secret|token|authorization|x-api-key|x-auth-token|x-access-token))([ \t]*[:=][ \t]*)(["'])/gi;
const KV_UNQUOTED_RE =
  /\b(api[_-]?key|access[_-]?token|refresh[_-]?token|id[_-]?token|client[_-]?secret|secret[_-]?key|private[_-]?key|password|passwd|pwd|secret|token)[ \t]*=[ \t]*(\[REDACTED\][^\s&;,"'<>}\])]*|[^\s&;,"'<>}\])]{4,})/gi;
const JWT_RE = /\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{4,}(?![A-Za-z0-9_-])/g;
const KNOWN_TOKEN_PREFIX_RE =
  /\b(?:sk-(?:ant-|proj-|or-)?[A-Za-z0-9_-]{12,}(?![A-Za-z0-9_-])|AIza[0-9A-Za-z_-]{20,}(?![0-9A-Za-z_-])|gh[pousr]_[A-Za-z0-9]{20,}(?![A-Za-z0-9])|github_pat_[A-Za-z0-9_]{20,}(?![A-Za-z0-9_])|xox[baprs]-[A-Za-z0-9-]{10,}(?![A-Za-z0-9-])|(?:AKIA|ASIA)[0-9A-Z]{16}\b)/g;

function isSentinelValue(raw) {
  if (!raw) return false;
  if (raw === 'REDACTED' || raw === REDACTED_MARKER || raw === 'REDACTED:REDACTED' || raw === '[REDACTED]:[REDACTED]') {
    return true;
  }
  if (raw.length >= 4) {
    let allBullets = true;
    for (let i = 0; i < raw.length; i += 1) {
      if (_StringCharCodeAt(raw, i) !== 0x2022) {
        allBullets = false;
        break;
      }
    }
    if (allBullets) return true;
  }
  return false;
}

function replaceWithRegexLinear(text, re, replacer) {
  re.lastIndex = 0;
  let out = '';
  let lastIdx = 0;
  let match = _RegExpExec(re, text);
  while (match !== null) {
    const start = match.index;
    const matchedStr = match[0];
    if (start > lastIdx) {
      out += _StringSlice(text, lastIdx, start);
    }
    out += replacer(match);
    lastIdx = start + matchedStr.length;
    if (matchedStr.length === 0) {
      re.lastIndex = lastIdx + 1;
    }
    match = _RegExpExec(re, text);
  }
  if (lastIdx === 0) return text;
  if (lastIdx < text.length) {
    out += _StringSlice(text, lastIdx);
  }
  return out;
}

function redactPemBlocksLinear(text) {
  let pos = _StringIndexOf(text, PEM_BEGIN_MARKER);
  if (pos === -1) return text;
  let out = '';
  let cursor = 0;
  const maxHeaderSpan = MAX_PEM_HEADER_LABEL_OFFSET + PEM_KEY_MARKER.length;
  while (pos !== -1) {
    const windowEnd = pos + maxHeaderSpan < text.length ? pos + maxHeaderSpan : text.length;
    const headerWindow = _StringSlice(text, pos, windowEnd);
    const relHeaderEnd = _StringIndexOf(headerWindow, PEM_KEY_MARKER);
    if (relHeaderEnd === -1 || relHeaderEnd > MAX_PEM_HEADER_LABEL_OFFSET) {
      pos = _StringIndexOf(text, PEM_BEGIN_MARKER, pos + PEM_BEGIN_MARKER.length);
      continue;
    }
    const headerEnd = pos + relHeaderEnd;
    const endMarkerPos = _StringIndexOf(text, PEM_END_MARKER, headerEnd + PEM_KEY_MARKER.length);
    const endClose = endMarkerPos !== -1 ? _StringIndexOf(text, '-----', endMarkerPos + PEM_END_MARKER.length) : -1;
    if (pos > cursor) {
      out += _StringSlice(text, cursor, pos);
    }
    out += REDACTED_MARKER;
    if (endClose !== -1) {
      cursor = endClose + 5;
      pos = _StringIndexOf(text, PEM_BEGIN_MARKER, cursor);
    } else {
      cursor = text.length;
      break;
    }
  }
  if (cursor === 0) return text;
  if (cursor < text.length) {
    out += _StringSlice(text, cursor);
  }
  return out;
}

function isUrlDelimiter(chCode) {
  return (
    chCode <= 0x20 ||
    chCode === 0x22 ||
    chCode === 0x27 ||
    chCode === 0x3c ||
    chCode === 0x3e ||
    chCode === 0x29 ||
    chCode === 0x5d ||
    chCode === 0x7d
  );
}

function redactUrlUserinfoLinear(text) {
  let schemeIdx = _StringIndexOf(text, '://');
  if (schemeIdx === -1) return text;
  let out = '';
  let cursor = 0;
  while (schemeIdx !== -1) {
    const authStart = schemeIdx + 3;
    let authEnd = authStart;
    let atIdx = -1;
    while (authEnd < text.length) {
      const c = _StringCharCodeAt(text, authEnd);
      if (isUrlDelimiter(c) || c === 0x2f || c === 0x3f || c === 0x23 || c === 0x5c) {
        break;
      }
      if (c === 0x40) {
        atIdx = authEnd;
      }
      authEnd += 1;
    }
    if (atIdx > authStart) {
      const userinfo = _StringSlice(text, authStart, atIdx);
      if (!isSentinelValue(userinfo)) {
        out += _StringSlice(text, cursor, authStart);
        const hasColon = _StringIndexOf(userinfo, ':') !== -1;
        out += hasColon ? `${REDACTED_MARKER}:${REDACTED_MARKER}` : REDACTED_MARKER;
        cursor = atIdx;
      }
    }
    schemeIdx = _StringIndexOf(text, '://', authEnd);
  }
  if (cursor === 0) return text;
  out += _StringSlice(text, cursor);
  return out;
}

function redactQuotedKvLinear(text) {
  KV_QUOTED_KEY_PREFIX_RE.lastIndex = 0;
  let out = '';
  let lastIdx = 0;
  let match = _RegExpExec(KV_QUOTED_KEY_PREFIX_RE, text);
  while (match !== null) {
    const start = match.index;
    const prefixEnd = start + match[0].length;
    const quoteChar = match[3];
    const quoteCode = _StringCharCodeAt(quoteChar, 0);
    let closeIdx = -1;
    for (let i = prefixEnd; i < text.length; i += 1) {
      const ch = _StringCharCodeAt(text, i);
      if (ch === 0x0a || ch === 0x0d) {
        break;
      }
      if (ch === 0x5c) {
        // Backslash escape: skip the escaped character (e.g., \" or \' or \\) in O(1)
        i += 1;
        continue;
      }
      if (ch === quoteCode) {
        closeIdx = i;
        break;
      }
    }
    if (closeIdx > prefixEnd) {
      const inner = _StringSlice(text, prefixEnd, closeIdx);
      if (!isSentinelValue(inner)) {
        if (start > lastIdx) {
          out += _StringSlice(text, lastIdx, start);
        }
        out += `${match[1]}${match[2]}${quoteChar}${REDACTED_MARKER}${quoteChar}`;
        lastIdx = closeIdx + 1;
      }
      KV_QUOTED_KEY_PREFIX_RE.lastIndex = closeIdx + 1;
    } else if (closeIdx === prefixEnd) {
      KV_QUOTED_KEY_PREFIX_RE.lastIndex = closeIdx + 1;
    } else {
      KV_QUOTED_KEY_PREFIX_RE.lastIndex = prefixEnd;
    }
    match = _RegExpExec(KV_QUOTED_KEY_PREFIX_RE, text);
  }
  if (lastIdx === 0) return text;
  if (lastIdx < text.length) {
    out += _StringSlice(text, lastIdx);
  }
  return out;
}

/**
 * Best-effort strict O(N) linear-time redactor for diagnostic text (`ctx.security.redactText`).
 * Preserves `'REDACTED'`, `'[REDACTED]'`, and bullet mask sentinel idempotency.
 *
 * @param {unknown} input
 * @returns {string}
 */
function redactSensitiveText(input) {
  if (input === null || input === undefined) return '';
  let text;
  if (typeof input === 'string') {
    text = input;
  } else if (typeof input === 'number' || typeof input === 'boolean' || typeof input === 'bigint') {
    text = _String(input);
  } else {
    try {
      text = _String(input);
    } catch (_err) {
      return '';
    }
  }
  if (!text) return '';
  if (text.length > MAX_REDACT_INPUT_CHARS) {
    text = _StringSlice(text, 0, MAX_REDACT_INPUT_CHARS);
  }

  text = redactPemBlocksLinear(text);
  text = redactUrlUserinfoLinear(text);

  text = replaceWithRegexLinear(text, HEADER_SECRET_RE, (m) => {
    const val = m[2];
    if (isSentinelValue(val)) return m[0];
    const lowerVal = _StringToLowerCase(val);
    if (_StringIndexOf(lowerVal, 'bearer ') === 0) {
      const rest = _StringSlice(val, 7);
      return isSentinelValue(rest) ? m[0] : `${m[1]}: Bearer ${REDACTED_MARKER}`;
    }
    if (_StringIndexOf(lowerVal, 'basic ') === 0) {
      const rest = _StringSlice(val, 6);
      return isSentinelValue(rest) ? m[0] : `${m[1]}: Basic ${REDACTED_MARKER}`;
    }
    return `${m[1]}: ${REDACTED_MARKER}`;
  });

  text = replaceWithRegexLinear(text, BEARER_SCHEME_RE, (m) => {
    return isSentinelValue(m[2]) ? m[0] : `${m[1]} ${REDACTED_MARKER}`;
  });

  text = replaceWithRegexLinear(text, QUERY_SECRET_RE, (m) => {
    return isSentinelValue(m[3]) ? m[0] : `${m[1]}${m[2]}=${REDACTED_MARKER}`;
  });

  text = redactQuotedKvLinear(text);

  text = replaceWithRegexLinear(text, KV_UNQUOTED_RE, (m) => {
    return isSentinelValue(m[2]) ? m[0] : `${m[1]}=${REDACTED_MARKER}`;
  });

  text = replaceWithRegexLinear(text, JWT_RE, () => REDACTED_MARKER);
  text = replaceWithRegexLinear(text, KNOWN_TOKEN_PREFIX_RE, () => REDACTED_MARKER);

  return text;
}

module.exports = {
  REDACTED_MARKER,
  SENSITIVE_KEY_MAP,
  redactSensitiveText,
};
