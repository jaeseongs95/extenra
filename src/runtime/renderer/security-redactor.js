'use strict';

/**
 * Renderer Security Redactor & Fail-Closed Error Sanitizer Facade (v4.1.0 — SOLID #0).
 *
 * Delegates linear-time text redaction to `src/core/text-redactor.js` and fail-closed
 * error sanitization to `src/core/diagnostic-normalizer.js`.
 */

const { REDACTED_MARKER, SENSITIVE_KEY_MAP, redactSensitiveText } = require('../../core/text-redactor');
const { sanitizeError } = require('../../core/diagnostic-normalizer');

module.exports = {
  REDACTED_MARKER,
  SENSITIVE_KEY_MAP,
  redactSensitiveText,
  sanitizeError,
};
