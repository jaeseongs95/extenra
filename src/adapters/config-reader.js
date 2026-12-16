'use strict';

/**
 * Host-neutral Strictly Read-Only, Fail-Closed `config.json` Plugin Enabled Gate.
 * NEVER writes to host `config.json`.
 */

const { BOUNDED_READ_FAILURE_KINDS } = require('../core/domain-enums');
const { readFileBoundedNoFollowSync, readFileBoundedNoFollowAsync } = require('./fs-safety');
const { parseSafeJson } = require('../runtime/shared/safe-json');

const MAX_CONFIG_JSON_BYTES = 2 * 1024 * 1024;

function parseEnabledFromConfigRead(readRes, pluginId) {
  if (!readRes.ok) {
    // Only genuine ENOENT defaults to enabled; hardlinks/symlinks/unsafe paths fail closed.
    return readRes.kind === BOUNDED_READ_FAILURE_KINDS.ENOENT;
  }
  const parsed = parseSafeJson(readRes.text || '');
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
  const plugins = parsed.plugins;
  const entry =
    plugins && typeof plugins === 'object' && !Array.isArray(plugins) && Object.hasOwn(plugins, pluginId)
      ? plugins[pluginId]
      : null;
  if (entry && typeof entry === 'object' && entry.enabled === false) return false;
  return true;
}

/**
 * Checks whether a plugin is enabled in the host `config.json`, failing closed on
 * symlinks, hardlinks, unsafe paths, oversize files, or malformed JSON.
 *
 * @param {string | null | undefined} configJsonPath
 * @param {string} pluginId
 * @returns {boolean}
 */
function isPluginEnabledInConfig(configJsonPath, pluginId) {
  if (!pluginId || typeof pluginId !== 'string') return false;
  if (!configJsonPath) return true;
  if (typeof configJsonPath !== 'string') return false;
  try {
    const readRes = readFileBoundedNoFollowSync(configJsonPath, {
      maxBytes: MAX_CONFIG_JSON_BYTES,
      encoding: 'utf8',
    });
    return parseEnabledFromConfigRead(readRes, pluginId);
  } catch (_err) {
    // Fail-closed when an existing config.json is corrupted or unsafe.
    return false;
  }
}

/**
 * Asynchronously checks whether a plugin is enabled in the host `config.json` without blocking
 * the event loop, matching all fail-closed invariants of `isPluginEnabledInConfig`.
 *
 * @param {string | null | undefined} configJsonPath
 * @param {string} pluginId
 * @returns {Promise<boolean>}
 */
async function isPluginEnabledInConfigAsync(configJsonPath, pluginId) {
  if (!pluginId || typeof pluginId !== 'string') return false;
  if (!configJsonPath) return true;
  if (typeof configJsonPath !== 'string') return false;
  try {
    const readRes = await readFileBoundedNoFollowAsync(configJsonPath, {
      maxBytes: MAX_CONFIG_JSON_BYTES,
      encoding: 'utf8',
    });
    return parseEnabledFromConfigRead(readRes, pluginId);
  } catch (_err) {
    return false;
  }
}

module.exports = {
  isPluginEnabledInConfig,
  isPluginEnabledInConfigAsync,
};
