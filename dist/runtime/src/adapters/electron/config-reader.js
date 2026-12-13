'use strict';

/**
 * Electron Adapter Facade for the host-neutral `config.json` Plugin Enabled Gate.
 * Re-exports `src/adapters/config-reader.js` so Electron and Remote Web adapters
 * share a single neutral implementation without cross-adapter coupling.
 */

module.exports = require('../config-reader');
