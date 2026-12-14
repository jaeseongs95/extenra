'use strict';

/**
 * Node.js implementation of `FileSystemPort` (`src/core/fs-port.js`).
 */

const fs = require('node:fs');
const path = require('node:path');

/**
 * Creates the Node.js implementation of {@link import('../core/fs-port').FileSystemPort}.
 *
 * @returns {import('../core/fs-port').FileSystemPort}
 */
function createNodeFileSystemPort() {
  return Object.freeze({
    sep: path.sep,
    existsSync(targetPath) {
      return fs.existsSync(targetPath);
    },
    isFileSync(targetPath) {
      try {
        const st = fs.lstatSync(targetPath);
        return !st.isSymbolicLink() && st.isFile();
      } catch (_err) {
        return false;
      }
    },
    isDirectorySync(targetPath) {
      try {
        const st = fs.lstatSync(targetPath);
        return !st.isSymbolicLink() && st.isDirectory();
      } catch (_err) {
        return false;
      }
    },
    isSymbolicLinkSync(targetPath) {
      try {
        return fs.lstatSync(targetPath).isSymbolicLink();
      } catch (_err) {
        return false;
      }
    },
    realpathSync(targetPath) {
      return fs.realpathSync(targetPath);
    },
    resolve(...parts) {
      return path.resolve(...parts);
    },
    normalize(p) {
      return path.normalize(p);
    },
    relative(from, to) {
      return path.relative(from, to);
    },
    isAbsolute(p) {
      return path.isAbsolute(p);
    },
    join(...parts) {
      return path.join(...parts);
    },
  });
}

module.exports = {
  createNodeFileSystemPort,
};
