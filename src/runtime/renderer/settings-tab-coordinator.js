'use strict';

const {
  _Map,
  _MapGet,
  _MapSet,
  _MapDelete,
  _MapForEach,
  _MapSize,
  _ObjectFreeze,
  _Error,
  _String,
  regexTestSafe,
  pushSafeOwn,
  getOwn,
  safeFormatErrorMessage,
  reportSafeWarn,
} = require('./primordials');

const SAFE_TAB_ERR_CODE_RE = /^ERR_[A-Z0-9_]+$/;

/**
 * Fail-Open Settings Tab Coordinator with per-plugin cleanup.
 */

function createSettingsTabCoordinator() {
  const tabsByPlugin = new _Map(); // pluginId -> Map<tabId, { tabId, label, getLabel, onSelect }>

  function registerSettingsTab(pluginId, tabId, opts) {
    if (!pluginId || typeof pluginId !== 'string') throw new _Error('ERR_INVALID_PLUGIN_ID');
    if (!tabId || typeof tabId !== 'string') throw new _Error('ERR_INVALID_TAB_ID');
    const rawLabel = getOwn(opts, 'label');
    const rawGetLabel = getOwn(opts, 'getLabel');
    const rawOnSelect = getOwn(opts, 'onSelect');
    let map = _MapGet(tabsByPlugin, pluginId);
    if (!map) {
      map = new _Map();
      _MapSet(tabsByPlugin, pluginId, map);
    }
    const record = {
      tabId,
      label: _String(rawLabel || tabId),
      getLabel: typeof rawGetLabel === 'function' ? rawGetLabel : null,
      onSelect: typeof rawOnSelect === 'function' ? rawOnSelect : null,
    };
    _MapSet(map, tabId, record);
    return _ObjectFreeze({
      unregister() {
        if (_MapGet(map, tabId) === record) {
          _MapDelete(map, tabId);
          if (_MapSize(map) === 0 && _MapGet(tabsByPlugin, pluginId) === map) {
            _MapDelete(tabsByPlugin, pluginId);
          }
        }
      },
    });
  }

  function resolveTabLabel(tab) {
    if (tab && typeof tab.getLabel === 'function') {
      try {
        const dynamic = tab.getLabel();
        if (typeof dynamic === 'string' && dynamic) return dynamic;
      } catch (err) {
        reportSafeWarn('settings-tab-coordinator:resolveTabLabel', err);
        return tab.label;
      }
    }
    return tab.label;
  }

  function listTabs() {
    const out = [];
    _MapForEach(tabsByPlugin, (map, pluginId) => {
      _MapForEach(map, (tab) => {
        pushSafeOwn(out, {
          pluginId,
          tabId: tab.tabId,
          label: resolveTabLabel(tab),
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
      const result = tab.onSelect({ pluginId, tabId: tab.tabId, label: resolveTabLabel(tab) });
      return { ok: true, reason: null, result };
    } catch (err) {
      const msg = safeFormatErrorMessage(err);
      return {
        ok: false,
        reason: 'ERR_SETTINGS_TAB_SELECT_FAILED',
        error: regexTestSafe(SAFE_TAB_ERR_CODE_RE, msg) ? msg : 'ERR_SETTINGS_TAB_SELECT_FAILED',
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
