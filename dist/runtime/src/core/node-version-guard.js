'use strict';

/**
 * Node.js runtime minimum-version policy and fail-fast guard for Extenra v4+.
 * Zero external dependencies so this module can be safely bundled into `dist/runtime/`.
 */

const MIN_NODE_MAJOR = 24;
const MIN_NODE_RANGE = '>=24.0.0';

/**
 * @typedef {object} NodeVersionCheckResult
 * @property {boolean} ok - Whether the detected Node.js version satisfies the minimum major requirement.
 * @property {number | null} major - Parsed major version number, or `null` when malformed.
 * @property {string} version - Raw version string inspected.
 * @property {number} minMajor - Required minimum Node.js major version.
 * @property {string | null} reason - Error code (`ERR_UNSUPPORTED_NODE_VERSION`) when unsupported, otherwise `null`.
 * @property {string | null} message - Human-readable diagnostic message when unsupported, otherwise `null`.
 */

const STRICT_NODE_SEMVER_RE = /^v?(\d+)\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

/**
 * Parses the leading major version number from a Node.js version string (e.g. `"24.19.0"`, `"v24.19.0"`, `"24.0.0-nightly"`).
 * Rejects trailing garbage or unsafe integer majors fail-closed.
 *
 * @param {string} versionStr
 * @returns {number | null}
 */
function parseNodeMajor(versionStr) {
  if (typeof versionStr !== 'string') return null;
  const match = STRICT_NODE_SEMVER_RE.exec(versionStr.trim());
  if (!match) return null;
  const major = Number.parseInt(match[1], 10);
  return Number.isSafeInteger(major) ? major : null;
}

/**
 * Evaluates whether a Node.js runtime version satisfies the minimum supported major version.
 *
 * @param {string} [versionStr=process.versions.node]
 * @param {number} [minMajor=MIN_NODE_MAJOR]
 * @returns {NodeVersionCheckResult}
 */
function checkNodeVersion(versionStr = process.versions.node, minMajor = MIN_NODE_MAJOR) {
  const normalized = typeof versionStr === 'string' ? versionStr.trim() : '';
  const major = parseNodeMajor(normalized);
  if (major !== null && major >= minMajor) {
    return Object.freeze({
      ok: true,
      major,
      version: normalized,
      minMajor,
      reason: null,
      message: null,
    });
  }
  const display = normalized || 'unknown';
  return Object.freeze({
    ok: false,
    major,
    version: display,
    minMajor,
    reason: 'ERR_UNSUPPORTED_NODE_VERSION',
    message: `Extenra requires Node.js >= ${minMajor}.0.0 (detected: ${display}). Please upgrade Node.js to v${minMajor} LTS or newer.`,
  });
}

/**
 * Asserts that the current or provided Node.js version meets the minimum supported major version.
 * Throws an `Error` with `.code = 'ERR_UNSUPPORTED_NODE_VERSION'` when unsupported.
 *
 * @param {string} [versionStr=process.versions.node]
 * @param {number} [minMajor=MIN_NODE_MAJOR]
 * @returns {NodeVersionCheckResult}
 */
function assertSupportedNodeVersion(versionStr = process.versions.node, minMajor = MIN_NODE_MAJOR) {
  const result = checkNodeVersion(versionStr, minMajor);
  if (!result.ok) {
    const err = new Error(result.message);
    err.code = result.reason;
    throw err;
  }
  return result;
}

module.exports = {
  MIN_NODE_MAJOR,
  MIN_NODE_RANGE,
  parseNodeMajor,
  checkNodeVersion,
  assertSupportedNodeVersion,
};
