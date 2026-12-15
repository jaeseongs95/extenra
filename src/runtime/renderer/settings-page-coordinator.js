'use strict';

const { PLACEMENT_ZONES, SETTINGS_PAGE_KINDS } = require('../../core/domain-enums');
const {
  _Map,
  _MapGet,
  _MapSet,
  _MapDelete,
  _MapForEach,
  _Set,
  _SetAdd,
  _SetDelete,
  _SetForEach,
  _ArraySort,
  _ObjectFreeze,
  _Error,
  _String,
  _StringTrim,
  _NumberIsFinite,
  pushSafeOwn,
  reportSafeWarn,
  _Boolean,
  _Number,
} = require('./primordials');

/**
 * Vendor-neutral Unified Settings Page Coordinator for Tier-1 `ui.registerSettingsPage` (v3.0.3 — SOLID #0).
 *
 * - Bridges both Desktop Settings sidebar tabs (`settingsTabs` + inline Desktop Settings pane host)
 *   AND Remote Web Drawer settings tabs through a single declarative API.
 * - Supports either a Tier-2 declarative JSON `schema` (with `state`, `onChange`, `onAction`)
 *   OR a Tier-3 Shadow-DOM `render(canvasRoot)` callback.
 * - When an inline Settings host (`setInlineHost`) is mounted (Desktop Settings view), renders
 *   registered plugin pages directly inline inside the Settings content pane like a native tab;
 *   otherwise falls back cleanly to a host-managed modal/panel overlay (Command Palette / Remote Web).
 */

/**
 * Creates and returns a configured settings page coordinator instance.
 *
 * @param {{ settingsTabs?: unknown | null, openTier2Modal?: unknown | null, openTier3Modal?: unknown | null }} [options]
 * @returns {Record<string, unknown>}
 */
function createSettingsPageCoordinator({ settingsTabs = null, openTier2Modal = null, openTier3Modal = null } = {}) {
  const pagesByKey = new _Map(); // `${pluginId}:${pageId}` -> record
  const changeListeners = new _Set();
  let inlineHost = null;
  let activePageKey = null;
  let activePageHandle = null;

  function notifyChange() {
    const listeners = [];
    _SetForEach(changeListeners, (fn) => { pushSafeOwn(listeners, fn); });
    for (let i = 0; i < listeners.length; i += 1) {
      try {
        listeners[i]();
      } catch (cbErr) {
        reportSafeWarn('settings-page-coordinator.changeListener', cbErr);
      }
    }
  }

  function closeActiveHandle() {
    const prev = activePageHandle;
    activePageHandle = null;
    activePageKey = null;
    if (prev && typeof prev.close === 'function') {
      try {
        prev.close();
      } catch (closeErr) {
        reportSafeWarn('settings-page-coordinator.closeActiveHandle', closeErr);
      }
    }
  }

  function setInlineHost(host) {
    if (host && typeof host.canMountInline === 'function' && typeof host.mountInlinePage === 'function') {
      inlineHost = host;
      return () => {
        if (inlineHost === host) inlineHost = null;
      };
    }
    inlineHost = null;
    return () => {};
  }

  function registerSettingsPage(pluginMeta, spec = {}) {
    if (!spec || typeof spec !== 'object' || typeof spec.id !== 'string' || !_StringTrim(spec.id)) {
      throw new _Error('ERR_INVALID_SETTINGS_PAGE_ID');
    }
    const pageId = _StringTrim(spec.id);
    const key = `${pluginMeta.pluginId}:${pageId}`;
    const resolveTitle = () => {
      if (typeof spec.getTitle === 'function') {
        try {
          const dynamic = spec.getTitle();
          if (typeof dynamic === 'string' && _StringTrim(dynamic)) return _StringTrim(dynamic);
        } catch (err) {
          reportSafeWarn(`settings-page-coordinator:getTitle(${key})`, err);
        }
      }
      return _String(spec.title || spec.label || pageId);
    };
    const showLocaleSwitch = spec.showLocaleSwitch !== false;
    const hasSchema = _Boolean((spec.schema && typeof spec.schema === 'object') || typeof spec.getSchema === 'function');
    const hasRender = typeof spec.render === 'function';
    if (!hasSchema && !hasRender) {
      throw new _Error('ERR_SETTINGS_PAGE_REQUIRES_SCHEMA_OR_RENDER');
    }

    const openPage = () => {
      closeActiveHandle();
      const liveTitle = resolveTitle();

      let openedHandle = null;
      const onClosed = () => {
        if (activePageHandle === openedHandle) {
          activePageHandle = null;
          activePageKey = null;
        }
      };

      if (inlineHost && typeof inlineHost.canMountInline === 'function' && inlineHost.canMountInline()) {
        openedHandle = inlineHost.mountInlinePage({
          pluginMeta,
          pageId,
          key,
          title: liveTitle,
          showLocaleSwitch,
          kind: hasSchema ? SETTINGS_PAGE_KINDS.SCHEMA : SETTINGS_PAGE_KINDS.CANVAS,
          spec,
          onClosed,
        });
        if (openedHandle) {
          activePageHandle = openedHandle;
          activePageKey = key;
          return openedHandle;
        }
      }

      if (hasSchema && typeof openTier2Modal === 'function') {
        openedHandle = openTier2Modal(pluginMeta, {
          title: liveTitle,
          getTitle: typeof spec.getTitle === 'function' ? resolveTitle : null,
          showLocaleSwitch,
          placement: { zone: PLACEMENT_ZONES.SURFACE_CENTER, width: spec.width || 560 },
          tree: typeof spec.getSchema === 'function' ? spec.getSchema() : spec.schema,
          state: typeof spec.getState === 'function' ? spec.getState() : spec.state || {},
          onChange: spec.onChange || null,
          onAction: spec.onAction || null,
          onClose: () => {
            onClosed();
            if (typeof spec.onClose === 'function') spec.onClose();
          },
        });
        if (openedHandle) {
          activePageHandle = openedHandle;
          activePageKey = key;
        }
        return openedHandle;
      }
      if (hasRender && typeof openTier3Modal === 'function') {
        openedHandle = openTier3Modal(pluginMeta, {
          title: liveTitle,
          getTitle: typeof spec.getTitle === 'function' ? resolveTitle : null,
          showLocaleSwitch,
          placement: { zone: PLACEMENT_ZONES.SURFACE_CENTER, width: spec.width || 560 },
          onClose: () => {
            onClosed();
            if (typeof spec.onClose === 'function') spec.onClose();
          },
        });
        if (openedHandle) {
          activePageHandle = openedHandle;
          activePageKey = key;
          if (openedHandle.bodyEl) {
            spec.render(openedHandle.bodyEl, openedHandle);
          }
        }
        return openedHandle;
      }
      return null;
    };

    let tabHandle = null;
    if (settingsTabs && typeof settingsTabs.registerSettingsTab === 'function') {
      tabHandle = settingsTabs.registerSettingsTab(pluginMeta.pluginId, pageId, {
        label: resolveTitle(),
        onSelect: () => openPage(),
      });
    }

    const record = {
      key,
      pluginId: pluginMeta.pluginId,
      id: pageId,
      resolveTitle,
      showLocaleSwitch,
      order: _NumberIsFinite(_Number(spec.order)) ? _Number(spec.order) : 100,
      kind: hasSchema ? SETTINGS_PAGE_KINDS.SCHEMA : SETTINGS_PAGE_KINDS.CANVAS,
      openPage,
      tabHandle,
    };
    _MapSet(pagesByKey, key, record);
    notifyChange();

    return _ObjectFreeze({
      id: pageId,
      open: openPage,
      update(nextSchema, nextState) {
        if (nextSchema && typeof nextSchema === 'object') spec.schema = nextSchema;
        if (nextState && typeof nextState === 'object') spec.state = nextState;
        if (activePageKey === key && activePageHandle && typeof activePageHandle.update === 'function') {
          activePageHandle.update(nextSchema || spec.schema, nextState);
        }
      },
      dispose() {
        if (activePageKey === key) {
          closeActiveHandle();
        }
        if (tabHandle && typeof tabHandle.unregister === 'function') {
          try {
            tabHandle.unregister();
          } catch (err) {
            reportSafeWarn(`settings-page-coordinator:unregisterTab(${key})`, err);
          }
        }
        const deleted = _MapDelete(pagesByKey, key);
        if (deleted) notifyChange();
      },
    });
  }

  function listSettingsPages() {
    const records = [];
    _MapForEach(pagesByKey, (rec) => { pushSafeOwn(records, rec); });
    _ArraySort(records, (a, b) => {
      if (a.order !== b.order) return a.order - b.order;
      return a.key < b.key ? -1 : 1;
    });
    const out = [];
    for (let i = 0; i < records.length; i += 1) {
      const r = records[i];
      pushSafeOwn(out, _ObjectFreeze({
        pluginId: r.pluginId,
        id: r.id,
        title: typeof r.resolveTitle === 'function' ? r.resolveTitle() : r.title,
        order: r.order,
        kind: r.kind,
        showLocaleSwitch: r.showLocaleSwitch !== false,
      }));
    }
    return out;
  }

  function openSettingsPage(pluginId, pageId) {
    const rec = _MapGet(pagesByKey, `${pluginId}:${pageId}`);
    if (!rec) return { ok: false, reason: 'ERR_SETTINGS_PAGE_NOT_FOUND' };
    const handle = rec.openPage();
    return { ok: true, handle };
  }

  function disposePlugin(pluginId) {
    let removed = false;
    const entries = [];
    _MapForEach(pagesByKey, (rec, key) => { pushSafeOwn(entries, { key, rec }); });
    for (let i = 0; i < entries.length; i += 1) {
      const key = entries[i].key;
      const rec = entries[i].rec;
      if (rec.pluginId !== pluginId) continue;
      if (activePageKey === key) {
        closeActiveHandle();
      }
      if (rec.tabHandle && typeof rec.tabHandle.unregister === 'function') {
        try {
          rec.tabHandle.unregister();
        } catch (err) {
          reportSafeWarn(`settings-page-coordinator:disposeTab(${key})`, err);
        }
      }
      if (_MapDelete(pagesByKey, key)) removed = true;
    }
    if (removed) notifyChange();
  }

  function onChange(listener) {
    if (typeof listener !== 'function') return () => {};
    _SetAdd(changeListeners, listener);
    return () => {
      _SetDelete(changeListeners, listener);
    };
  }

  return _ObjectFreeze({
    registerSettingsPage,
    listSettingsPages,
    openSettingsPage,
    setInlineHost,
    getActivePageKey: () => activePageKey,
    disposePlugin,
    onChange,
  });
}

module.exports = {
  createSettingsPageCoordinator,
};
