'use strict';

/**
 * Strictly Read-Only, Fail-Closed `config.json` Plugin Enabled Gate.
 * NEVER writes to host `config.json`.
 */

const fs = require('node:fs');
const { isUnsafePlatformPath, hasUnsafeAncestorDirectory, lstatSafeNoFollow } = require('../../runtime/main/fs-safety');
const { parseSafeJson } = require('../../runtime/shared/safe-json');

const MAX_CONFIG_JSON_BYTES = 2 * 1024 * 1024;

/**
 * Public adapter helper `isPluginEnabledInConfig`.
 *
 * @param {unknown} configJsonPath
 * @param {unknown} pluginId
 * @returns {unknown}
 */
function isPluginEnabledInConfig(configJsonPath, pluginId) {
  if (!pluginId || typeof pluginId !== 'string') return false;
  if (!configJsonPath) return true;
  if (typeof configJsonPath !== 'string' || isUnsafePlatformPath(configJsonPath)) return false;
  try {
    if (hasUnsafeAncestorDirectory(configJsonPath)) return false;
    const st = lstatSafeNoFollow(configJsonPath);
    if (!st) return true; // Only genuine ENOENT defaults to enabled
    if (st.isSymbolicLink() || !st.isFile() || st.size > MAX_CONFIG_JSON_BYTES) return false;
    const parsed = parseSafeJson(fs.readFileSync(configJsonPath, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
    const plugins = parsed.plugins;
    const entry =
      plugins && typeof plugins === 'object' && !Array.isArray(plugins) && Object.hasOwn(plugins, pluginId)
        ? plugins[pluginId]
        : null;
    if (entry && typeof entry === 'object' && entry.enabled === false) return false;
    return true;
  } catch (_err) {
    // Fail-closed when an existing config.json is corrupted or unsafe.
    return false;
  }
}

module.exports = {
  isPluginEnabledInConfig,
};
