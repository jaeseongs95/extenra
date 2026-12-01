'use strict';

/**
 * Primordial-safe Security Redactor for AddonContextV3 `ctx.security.redactText` (v3.5.0 — SOLID #0).
 *
 * Redacts Bearer/Basic credentials, sensitive HTTP header values, embedded URL
 * userinfo (`https://user:pass@host`), sensitive URL query parameters (including
 * encoded separators), JWT tokens, and common API token prefixes without ReDoS.
 */

const _String = String;
const _StringSlice = Function.prototype.call.bind(String.prototype.slice);
const _StringReplace = Function.prototype.call.bind(String.prototype.replace);

const REDACTED_MARKER = '[REDACTED]';
const MAX_REDACT_INPUT_CHARS = 65536;

const BEARER_BASIC_RE = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{4,512}/gi;
const HEADER_SECRET_RE = /\b(authorization|proxy-authorization|cookie|set-cookie|x-api-key|x-auth-token|x-access-token)\s*:\s*[^\r\n]{1,512}/gi;
const URL_CRED_RE = /\b(https?:\/\/)([^\s/@:?#]{1,128}):([^\s/@?#]{1,256})@/gi;
const QUERY_SECRET_RE =
  /([?&]|%3[fF]|%26)(api[_-]?key|token|access[_-]?token|refresh[_-]?token|secret|password|passwd|auth|key)(?:=|%3[dD])([^&#\s]{1,512})/gi;
const JWT_RE = /\beyJ[A-Za-z0-9_-]{6,512}\.[A-Za-z0-9_-]{6,512}\.[A-Za-z0-9_-]{4,512}\b/g;
const KNOWN_TOKEN_PREFIX_RE = /\b(?:sk-[A-Za-z0-9_-]{12,128}|AIza[0-9A-Za-z_-]{20,64}|ghp_[A-Za-z0-9]{20,100}|xox[baprs]-[A-Za-z0-9-]{10,128})\b/g;

function redactSensitiveText(input) {
  if (input === null || input === undefined) return '';
  let text = _String(input);
  if (text.length > MAX_REDACT_INPUT_CHARS) {
    text = _StringSlice(text, 0, MAX_REDACT_INPUT_CHARS);
  }
  text = _StringReplace(text, BEARER_BASIC_RE, (_m, scheme) => `${scheme} ${REDACTED_MARKER}`);
  text = _StringReplace(text, HEADER_SECRET_RE, (_m, name) => `${name}: ${REDACTED_MARKER}`);
  text = _StringReplace(text, URL_CRED_RE, (_m, proto) => `${proto}${REDACTED_MARKER}:${REDACTED_MARKER}@`);
  text = _StringReplace(text, QUERY_SECRET_RE, (_m, sep, keyName) => `${sep}${keyName}=${REDACTED_MARKER}`);
  text = _StringReplace(text, JWT_RE, REDACTED_MARKER);
  text = _StringReplace(text, KNOWN_TOKEN_PREFIX_RE, REDACTED_MARKER);
  return text;
}

module.exports = {
  REDACTED_MARKER,
  redactSensitiveText,
};
