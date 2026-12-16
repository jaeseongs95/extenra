'use strict';

const {
  _Map,
  _MapGet,
  _MapSet,
  _MapDelete,
  _MapForEach,
  _ObjectFreeze,
  _ObjectHasOwn,
  _Error,
  _String,
  pushSafeOwn,
} = require('./primordials');

function getOwn(obj, key) {
  if (!obj || (typeof obj !== 'object' && typeof obj !== 'function')) return undefined;
  return _ObjectHasOwn(obj, key) ? obj[key] : undefined;
}

/**
 * Fail-Open Settings Tab Coordinator with per-plugin cleanup.
 */

function createSettingsTabCoordinator() {
  const tabsByPlugin = new _Map(); // pluginId -> Map<tabId, { tabId, label, onSelect }>

  function registerSettingsTab(pluginId, tabId, opts) {
    if (!tabId || typeof tabId !== 'string') throw new _Error('ERR_INVALID_TAB_ID');
    const rawLabel = getOwn(opts, 'label');
    const rawOnSelect = getOwn(opts, 'onSelect');
    let map = _MapGet(tabsByPlugin, pluginId);
    if (!map) {
      map = new _Map();
      _MapSet(tabsByPlugin, pluginId, map);
    }
    _MapSet(map, tabId, {
      tabId,
      label: _String(rawLabel || tabId),
      onSelect: typeof rawOnSelect === 'function' ? rawOnSelect : null,
    });
    return _ObjectFreeze({
      unregister() {
        _MapDelete(map, tabId);
      },
    });
  }

  function listTabs() {
    const out = [];
    _MapForEach(tabsByPlugin, (map, pluginId) => {
      _MapForEach(map, (tab) => {
        pushSafeOwn(out, {
          pluginId,
          tabId: tab.tabId,
          label: tab.label,
          selectable: typeof tab.onSelect === 'function',
        });
      });
    });
    return out;
  }

  function selectTab(pluginId, tabId) {
    if (typeof pluginId !== 'string' || !pluginId || typeof tabId !== 'string' || !tabId) {
      return { ok: false, reason: 'ERR_SETTINGS_TAB_NOT_FOUND' };
    }
    const map = _MapGet(tabsByPlugin, pluginId);
    const tab = map ? _MapGet(map, tabId) : null;
    if (!tab) {
      return { ok: false, reason: 'ERR_SETTINGS_TAB_NOT_FOUND' };
    }
    if (typeof tab.onSelect !== 'function') {
      return { ok: false, reason: 'ERR_SETTINGS_TAB_NOT_SELECTABLE' };
    }
    try {
      const result = tab.onSelect({ pluginId, tabId: tab.tabId, label: tab.label });
      return { ok: true, reason: null, result };
    } catch (err) {
      return {
        ok: false,
        reason: 'ERR_SETTINGS_TAB_SELECT_FAILED',
        error: err && err.message ? err.message : _String(err),
      };
    }
  }

  function disposePluginTabs(pluginId) {
    _MapDelete(tabsByPlugin, pluginId);
  }

  return _ObjectFreeze({
    registerSettingsTab,
    listTabs,
    selectTab,
    disposePluginTabs,
  });
}

module.exports = {
  createSettingsTabCoordinator,
};
