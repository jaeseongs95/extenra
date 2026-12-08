'use strict';

/**
 * `@extenra/sdk` Entry (v3.2.0 — Zero external npm dependencies).
 *
 * Exports:
 * - `defineAddon(def)`: ergonomic plugin definition wrapper with runtime contract check.
 * - `h(type, props?, children?)`: typed declarative Tier-2 UI tree builder.
 * - `createTestHost(opts?)`: real-kernel Desktop / Remote Web parity test harness.
 */

const { defineAddon, h } = require('./browser');

/**
 * Creates a real-kernel Desktop/Remote Web parity test host (lazily loaded so browser bundlers
 * resolving `@extenra/sdk` do not pull Node-only test host modules).
 *
 * @param {import('../index').TestHostOptions} [opts]
 * @returns {import('../index').TestHostHandle}
 */
function createTestHost(opts) {
  return require('./test-host').createTestHost(opts);
}

module.exports = {
  defineAddon,
  h,
  createTestHost,
};
