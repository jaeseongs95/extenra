'use strict';

/**
 * Runtime Main Filesystem Safety Facade.
 * Re-exports the canonical host-neutral adapter helpers from `src/adapters/fs-safety.js`
 * so dependency flow remains strictly downward (`runtime/main -> adapters`).
 */

module.exports = require('../../adapters/fs-safety');
