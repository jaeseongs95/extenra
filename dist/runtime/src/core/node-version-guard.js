'use strict';

/**
 * Node.js runtime minimum-version policy and fail-fast guard for Extenra v4+.
 * Zero external dependencies so this module can be safely bundled into `dist/runtime/`.
 */

const MIN_NODE_MAJOR = 24;
const MIN_NODE_RANGE = '>=24.0.0';
const MAX_VERSION_LENGTH = 256;

/**
 * @typedef {object} NodeVersionCheckResult
 * @property {boolean} ok - Whether the detected Node.js version satisfies the minimum major requirement.
 * @property {number | null} major - Parsed major version number, or `null` when malformed.
 * @property {string} version - Raw version string inspected.
 * @property {number} minMajor - Required minimum Node.js major version.
 * @property {string | null} reason - Error code (`ERR_UNSUPPORTED_NODE_VERSION`) when unsupported, otherwise `null`.
 * @property {string | null} message - Human-readable diagnostic message when unsupported, otherwise `null`.
 */

const STRICT_NODE_SEMVER_RE =
  /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;
const DIGITS_ONLY_RE = /^\d+$/;

function parseStrictNodeSemver(versionStr) {
  if (typeof versionStr !== 'string') return null;
  const trimmed = versionStr.trim();
  if (!trimmed || trimmed.length > MAX_VERSION_LENGTH) return null;
  const match = STRICT_NODE_SEMVER_RE.exec(trimmed);
  if (!match) return null;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor) || !Number.isSafeInteger(patch)) {
    return null;
  }
  let prerelease = null;
  if (match[4]) {
    prerelease = match[4].split('.');
    for (let i = 0; i < prerelease.length; i += 1) {
      const id = prerelease[i];
      if (DIGITS_ONLY_RE.test(id)) {
        if ((id.length > 1 && id.startsWith('0')) || !Number.isSafeInteger(Number(id))) {
          return null;
        }
      }
    }
  }
  return { major, minor, patch, prerelease };
}

/**
 * Parses the leading major version number from a strict SemVer 2.0.0 Node.js version string
 * (e.g. `"24.19.0"`, `"v24.19.0"`, `"24.0.0-nightly"`).
 * Rejects leading zeros, empty/consecutive dot identifiers, excessive lengths, trailing garbage,
 * or unsafe integers fail-closed.
 *
 * @param {string} versionStr
 * @returns {number | null}
 */
function parseNodeMajor(versionStr) {
  const parsed = parseStrictNodeSemver(versionStr);
  return parsed ? parsed.major : null;
}

/**
 * Evaluates whether a Node.js runtime version satisfies the minimum supported stable release (`>= minMajor.0.0`).
 * Rejects prereleases strictly below `minMajor.0.0` (e.g. `24.0.0-pre`, `24.0.0-rc.1`, `24.0.0-nightly`),
 * while accepting `>= minMajor.0.0` stable releases and higher-patch prereleases (e.g. `24.0.1-nightly`).
 *
 * @param {string} [versionStr=process.versions.node]
 * @param {number} [minMajor=MIN_NODE_MAJOR]
 * @returns {NodeVersionCheckResult}
 */
function checkNodeVersion(versionStr = process.versions.node, minMajor = MIN_NODE_MAJOR) {
  const normalized = typeof versionStr === 'string' ? versionStr.trim() : '';
  const parsed = parseStrictNodeSemver(normalized);
  const major = parsed ? parsed.major : null;
  const validMin = Number.isSafeInteger(minMajor) && minMajor >= 0;
  const satisfies = Boolean(
    validMin &&
      parsed !== null &&
      (parsed.major > minMajor ||
        (parsed.major === minMajor && (parsed.minor > 0 || parsed.patch > 0 || parsed.prerelease === null)))
  );
  if (satisfies) {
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
