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
  _ReflectApply,
  _Error,
  _String,
  _StringTrim,
  _NumberIsFinite,
  pushSafeOwn,
  getOwn,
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
function createSettingsPageCoordinator(options) {
  const settingsTabs = getOwn(options, 'settingsTabs') || null;
  const openTier2Modal = getOwn(options, 'openTier2Modal') || null;
  const openTier3Modal = getOwn(options, 'openTier3Modal') || null;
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

  function registerSettingsPage(pluginMeta, spec) {
    const rawId = getOwn(spec, 'id');
    if (!spec || typeof spec !== 'object' || typeof rawId !== 'string' || !_StringTrim(rawId)) {
      throw new _Error('ERR_INVALID_SETTINGS_PAGE_ID');
    }
    const pageId = _StringTrim(rawId);
    const pluginId = getOwn(pluginMeta, 'pluginId');
    const key = `${pluginId}:${pageId}`;
    const resolveTitle = () => {
      const getTitleFn = getOwn(spec, 'getTitle');
      if (typeof getTitleFn === 'function') {
        try {
          const dynamic = _ReflectApply(getTitleFn, spec, []);
          if (typeof dynamic === 'string' && _StringTrim(dynamic)) return _StringTrim(dynamic);
        } catch (err) {
          reportSafeWarn(`settings-page-coordinator:getTitle(${key})`, err);
        }
      }
      return _String(getOwn(spec, 'title') || getOwn(spec, 'label') || pageId);
    };
    const showLocaleSwitch = getOwn(spec, 'showLocaleSwitch') !== false;
    const initialSchema = getOwn(spec, 'schema');
    const initialGetSchema = getOwn(spec, 'getSchema');
    const initialState = getOwn(spec, 'state');
    const hasSchema = _Boolean((initialSchema && typeof initialSchema === 'object') || typeof initialGetSchema === 'function');
    const hasRender = typeof getOwn(spec, 'render') === 'function';
    if (!hasSchema && !hasRender) {
      throw new _Error('ERR_SETTINGS_PAGE_REQUIRES_SCHEMA_OR_RENDER');
    }
    let currentSchema = initialSchema && typeof initialSchema === 'object' ? initialSchema : undefined;
    let currentState = initialState && typeof initialState === 'object' ? initialState : undefined;
    const pageSpecSnapshot = {
      get schema() { return currentSchema; },
      get getSchema() { return getOwn(spec, 'getSchema'); },
      get state() { return currentState; },
      get getState() { return getOwn(spec, 'getState'); },
      get onChange() { return getOwn(spec, 'onChange'); },
      get onAction() { return getOwn(spec, 'onAction'); },
      get onClose() { return getOwn(spec, 'onClose'); },
      get getTitle() { return getOwn(spec, 'getTitle'); },
      get title() { return getOwn(spec, 'title'); },
      get label() { return getOwn(spec, 'label'); },
      get width() { return getOwn(spec, 'width'); },
      get render() { return getOwn(spec, 'render'); },
    };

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
          spec: pageSpecSnapshot,
          onClosed,
        });
        if (openedHandle) {
          activePageHandle = openedHandle;
          activePageKey = key;
          return openedHandle;
        }
      }

      if (hasSchema && typeof openTier2Modal === 'function') {
        const curGetTitle = getOwn(spec, 'getTitle');
        const curGetSchema = getOwn(spec, 'getSchema');
        const curSchema = currentSchema;
        const curGetState = getOwn(spec, 'getState');
        const curState = currentState;
        const curOnChange = getOwn(spec, 'onChange');
        const curOnAction = getOwn(spec, 'onAction');
        const curWidth = getOwn(spec, 'width');
        openedHandle = openTier2Modal(pluginMeta, {
          title: liveTitle,
          getTitle: typeof curGetTitle === 'function' ? resolveTitle : null,
          showLocaleSwitch,
          placement: { zone: PLACEMENT_ZONES.SURFACE_CENTER, width: curWidth || 560 },
          tree: typeof curGetSchema === 'function' ? _ReflectApply(curGetSchema, spec, []) : curSchema,
          state: typeof curGetState === 'function' ? _ReflectApply(curGetState, spec, []) : curState || {},
          onChange: typeof curOnChange === 'function' ? curOnChange : null,
          onAction: typeof curOnAction === 'function' ? curOnAction : null,
          onClose: () => {
            onClosed();
            const curOnClose = getOwn(spec, 'onClose');
            if (typeof curOnClose === 'function') _ReflectApply(curOnClose, spec, []);
          },
        });
        if (openedHandle) {
          activePageHandle = openedHandle;
          activePageKey = key;
        }
        return openedHandle;
      }
      if (hasRender && typeof openTier3Modal === 'function') {
        const curGetTitle = getOwn(spec, 'getTitle');
        const curWidth = getOwn(spec, 'width');
        openedHandle = openTier3Modal(pluginMeta, {
          title: liveTitle,
          getTitle: typeof curGetTitle === 'function' ? resolveTitle : null,
          showLocaleSwitch,
          placement: { zone: PLACEMENT_ZONES.SURFACE_CENTER, width: curWidth || 560 },
          onClose: () => {
            onClosed();
            const curOnClose = getOwn(spec, 'onClose');
            if (typeof curOnClose === 'function') _ReflectApply(curOnClose, spec, []);
          },
        });
        if (openedHandle) {
          activePageHandle = openedHandle;
          activePageKey = key;
          const curRender = getOwn(spec, 'render');
          if (openedHandle.bodyEl && typeof curRender === 'function') {
            _ReflectApply(curRender, spec, [openedHandle.bodyEl, openedHandle]);
          }
        }
        return openedHandle;
      }
      return null;
    };

    let tabHandle = null;
    if (settingsTabs && typeof settingsTabs.registerSettingsTab === 'function') {
      tabHandle = settingsTabs.registerSettingsTab(pluginId, pageId, {
        label: resolveTitle(),
        onSelect: () => openPage(),
      });
    }

    const prevRecord = _MapGet(pagesByKey, key);
    if (prevRecord && prevRecord.tabHandle && typeof prevRecord.tabHandle.unregister === 'function') {
      try {
        prevRecord.tabHandle.unregister();
      } catch (err) {
        reportSafeWarn(`settings-page-coordinator:replaceTab(${key})`, err);
      }
    }

    const rawOrder = getOwn(spec, 'order');
    const record = {
      key,
      pluginId,
      id: pageId,
      resolveTitle,
      showLocaleSwitch,
      order: _NumberIsFinite(_Number(rawOrder)) ? _Number(rawOrder) : 100,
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
        if (_MapGet(pagesByKey, key) !== record) return;
        if (nextSchema && typeof nextSchema === 'object') currentSchema = nextSchema;
        if (nextState && typeof nextState === 'object') currentState = nextState;
        if (activePageKey === key && activePageHandle && typeof activePageHandle.update === 'function') {
          activePageHandle.update(nextSchema || currentSchema, nextState);
        }
      },
      dispose() {
        if (_MapGet(pagesByKey, key) !== record) return;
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
