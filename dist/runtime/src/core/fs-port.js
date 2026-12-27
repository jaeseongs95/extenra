'use strict';

/**
 * Runtime-neutral FileSystem & Path Port (SOLID DIP / ISP).
 *
 * Allows `src/core/manifest-validator.js` to enforce directory & symlink confinement
 * without directly importing `node:fs` or `node:path`.
 */

const FILE_SYSTEM_PORT_METHODS = Object.freeze([
  'existsSync',
  'isFileSync',
  'isDirectorySync',
  'isSymbolicLinkSync',
  'realpathSync',
  'resolve',
  'normalize',
  'relative',
  'isAbsolute',
  'join',
]);

/**
 * @typedef {object} FileSystemPort
 * @property {(p: string) => boolean} existsSync
 * @property {(p: string) => boolean} isFileSync
 * @property {(p: string) => boolean} isDirectorySync
 * @property {(p: string) => boolean} isSymbolicLinkSync
 * @property {(p: string) => string} realpathSync
 * @property {(p: string) => Promise<boolean>} [existsAsync]
 * @property {(p: string) => Promise<boolean>} [isFileAsync]
 * @property {(p: string) => Promise<boolean>} [isDirectoryAsync]
 * @property {(p: string) => Promise<boolean>} [isSymbolicLinkAsync]
 * @property {(p: string) => Promise<string>} [realpathAsync]
 * @property {(...paths: string[]) => string} resolve
 * @property {(p: string) => string} normalize
 * @property {(from: string, to: string) => string} relative
 * @property {(p: string) => boolean} isAbsolute
 * @property {(...paths: string[]) => string} join
 * @property {string} sep
 */

/**
 * Validates that an injected filesystem adapter satisfies the {@link FileSystemPort} contract.
 *
 * @param {FileSystemPort} port
 * @returns {FileSystemPort}
 */
function assertFileSystemPort(port) {
  if (!port || typeof port !== 'object') {
    throw new Error('ERR_FS_PORT:INVALID_PORT');
  }
  for (const method of FILE_SYSTEM_PORT_METHODS) {
    if (typeof port[method] !== 'function') {
      throw new Error(`ERR_FS_PORT:MISSING_METHOD:${method}`);
    }
  }
  if (typeof port.sep !== 'string' || !port.sep) {
    throw new Error('ERR_FS_PORT:MISSING_PROP:sep');
  }
  return port;
}

module.exports = {
  FILE_SYSTEM_PORT_METHODS,
  assertFileSystemPort,
};
