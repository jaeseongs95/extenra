'use strict';

/**
 * Internal Electron Production Boot Strategy: AsarPatchTransport.
 *
 * The ONLY production boot transport for packaged Electron applications
 * (`Antigravity.exe` / `Antigravity.app`), because Electron's `NodeBindings::Initialize`
 * blocks `NODE_OPTIONS=--require` in packaged apps.
 * Kept internal to `src/adapters/electron/` (NOT exposed in `src/core/`).
 */

const {
  isAsarHostInstalled,
  installAsarAddonHost,
  upgradeAsarAddonHost,
  rollbackAsarAddonHost,
  diagnoseAsarState,
} = require('./asar-patcher');

/**
 * Creates and returns a configured asar patch transport instance.
 *
 * @returns {Record<string, unknown>}
 */
function createAsarPatchTransport() {
  return Object.freeze({
    id: 'asar-patch',
    isInstalled(paths, profile) {
      return isAsarHostInstalled(paths.ASAR_PATH, profile);
    },
    diagnose(paths, profile) {
      return diagnoseAsarState(paths, profile);
    },
    install(paths, profile, { refreshOrig = false } = {}) {
      return installAsarAddonHost(
        {
          ...paths,
          ALLOW_REFRESH_ORIG: Boolean(refreshOrig),
        },
        profile
      );
    },
    upgrade(paths, profile, { refreshOrig = false } = {}) {
      return upgradeAsarAddonHost(
        {
          ...paths,
          ALLOW_REFRESH_ORIG: Boolean(refreshOrig),
        },
        profile
      );
    },
    rollback(paths, profile, { force = false } = {}) {
      return rollbackAsarAddonHost(paths, profile, { force: Boolean(force) });
    },
  });
}

module.exports = {
  createAsarPatchTransport,
};
