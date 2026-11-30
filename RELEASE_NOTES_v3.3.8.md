# Extenra v3.3.8 Release Notes

## Highlights
- **Fix: Persistent Desktop Host Locale (`host-preferences.json`) Across Ephemeral Port Restarts**
  - Desktop apps running on dynamic loopback ports (`https://127.0.0.1:<random-port>`) get a fresh `window.localStorage` on every restart, which previously reset the `KO / EN` host language toggle (`addon-host:settings-ui-lang`) back to the default locale.
  - Added atomic, symlink- & prototype-guarded `host-preferences.json` persistence in `src/runtime/main/host-admin-service.js` and reserved `host-preferences.json` in `src/core/manifest-validator.js` and `src/runtime/main/init-main.js`.
  - Added `HOST_ADMIN_SET_HOST_LOCALE` IPC (`constants.js`, `preload-bridge.js`, `host-bridge-port.js`, `init-main.js`) to save locale switches to disk and broadcast `pushHostLocaleUpdate(..., { persist: false })` across peer windows without write loops.
  - Hydrated `kernelConfig.hostLocale` directly during kernel boot (`renderer-injector.js` → `kernel.js` → `theme-i18n.js`) for zero-flash restoration on new random ports, with one-time auto-migration from existing `localStorage` and full `localStorage` fallback on Remote Web.
- **Verification**
  - Added `test/unit/v338-host-locale-persistence.test.js` (`TC-V338-LOCALE-01..03`).
  - Full `npm run test:all` (SOLID, Runtime AST, Remote AST, Hub, Unit + Electron 45 E2E + Remote/Isolated E2E) and `npm run test:coverage` (`94.31%` line coverage) passed on both Ubuntu & Windows CI and SonarQube Quality Gate `OK`.
