'use strict';

/**
 * Vendor-neutral Tier-1 Status Item Registry (v3.0.2 — SOLID #0).
 *
 * - Delegates `ui.registerStatusItem` to the installed `'host.statusbar'` service
 *   when available.
 * - On `surface === 'desktop'`, never mounts an uninvited floating fallback bar
 *   when `'host.statusbar'` is absent (status items remain registered for
 *   programmatic inspection/invocation and auto-delegate once `'host.statusbar'`
 *   registers; settings belong in the Desktop Settings UI).
 * - On `surface === 'remote-web'`, falls back automatically to a minimal,
 *   accessible Shadow-DOM host bar anchored at the bottom-right above the
 *   Remote Web drawer pill when `'host.statusbar'` is not installed.
 * - Delivers click modifiers `{ shiftKey, ctrlKey, metaKey, altKey, anchorEl, itemId }`
 *   to `onClick` and enforces `ev.isTrusted !== false`.
 */

const { HOST_SURFACES, THEME_MODES, SHADOW_MODES, PLACEMENT_SIDES } = require('../../core/domain-enums');
const {
  _Error,
  _String,
  _Number,
  _NumberIsFinite,
  _StringTrim,
  _ObjectCreate,
  _ObjectFreeze,
  _ObjectHasOwn,
  _ArrayIsArray,
  _ReflectApply,
  _Map,
  _MapGet,
  _MapClear,
  _MapForEach,
  _Set,
  _SetAdd,
  _SetForEach,
  _StringStartsWith,
  _StringToLowerCase,
  defineSafeDataProp,
  pushSafeOwn: pushSafe,
  getOwn,
  getNestedMap,
  hasNestedMap,
  setNestedMap,
  deleteNestedMap,
  isTrustedUiEvent,
  readEventModifierSafe,
  captureDomPrimordials,
  MODULE_DOM_PRIMORDIALS,
  reportSafeWarn,
} = require('./primordials');

const FALLBACK_BAR_CSS = `
.ag-fallback-bar {
  position: fixed;
  right: max(12px, env(safe-area-inset-right, 0px));
  bottom: max(64px, calc(64px + env(safe-area-inset-bottom, 0px)));
  z-index: 2147482900;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 8px;
  border-radius: 999px;
  background: var(--ag-surface, rgba(18, 22, 30, 0.92));
  border: 1px solid var(--ag-border, rgba(255, 255, 255, 0.14));
  box-shadow: var(--ag-shadow, 0 6px 20px rgba(0, 0, 0, 0.4));
  font-family: var(--ag-font, system-ui, -apple-system, sans-serif);
}
.ag-fallback-bar[hidden] { display: none; }
.ag-status-btn {
  appearance: none;
  border: 1px solid transparent;
  background: transparent;
  color: var(--ag-text, #f0f6fc);
  border-radius: 999px;
  padding: 6px 12px;
  min-width: 44px;
  min-height: 44px;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
}
.ag-status-btn:hover { background: var(--ag-surface-hover, rgba(255, 255, 255, 0.08)); }
.ag-status-btn:focus-visible {
  outline: 2px solid var(--ag-focus-ring-solid, #60a5fa);
  outline-offset: 2px;
}
.ag-status-badge {
  background: var(--ag-accent-subtle, rgba(56, 189, 248, 0.18));
  color: var(--ag-accent, #38bdf8);
  border-radius: 999px;
  padding: 1px 6px;
  font-size: 10px;
}
`;

/**
 * Creates and returns a configured status item registry instance.
 *
 * @param {Record<string, unknown>} doc
 * @param {Record<string, unknown>} _win
 * @param {{ serviceBus?: unknown | null, themeAndI18n?: unknown | null, extraNoTranslateAttributes?: unknown[], surface?: unknown, onError?: unknown | null }} [options]
 * @returns {Record<string, unknown>}
 */
function createStatusItemRegistry(doc, _win, options) {
  const serviceBus = getOwn(options, 'serviceBus') || null;
  const themeAndI18n = getOwn(options, 'themeAndI18n') || null;
  const rawExtraAttrs = getOwn(options, 'extraNoTranslateAttributes');
  const extraNoTranslateAttributes = _ArrayIsArray(rawExtraAttrs) ? rawExtraAttrs : [];
  const rawSurface = getOwn(options, 'surface');
  const surface = rawSurface !== undefined ? rawSurface : HOST_SURFACES.DESKTOP;
  const rawOnError = getOwn(options, 'onError');
  const onError = typeof rawOnError === 'function' ? rawOnError : null;
  const allowFallbackBar = surface === HOST_SURFACES.REMOTE_WEB;
  const itemsByPlugin = new _Map(); // pluginId -> Map<itemId, itemRecord>
  const delegatedByPlugin = new _Map(); // pluginId -> Map<itemId, { unregister }>
  let fallbackHostEl = null;
  let fallbackBarEl = null;
  let fallbackShadowRoot = null;
  let fallbackStyleEl = null;
  let lastFallbackThemeMode = null;
  let unsubFallbackTheme = null;
  let unsubFallbackLocale = null;

  function reportStatusError(context, err) {
    if (typeof onError === 'function') {
      try {
        onError(context, err);
        return;
      } catch (cbErr) {
        reportSafeWarn(`status-item-registry:${context}:onError`, cbErr);
      }
    }
    reportSafeWarn(`status-item-registry:${context}`, err);
  }

  function releaseDelegatedItem(key, pluginId, id, errorPrefix) {
    const del = getNestedMap(delegatedByPlugin, pluginId, id);
    deleteNestedMap(delegatedByPlugin, pluginId, id);
    const disposeFn = getOwn(del, 'dispose');
    if (typeof disposeFn === 'function') {
      try {
        disposeFn();
      } catch (err) {
        reportStatusError(`${errorPrefix}_dispose_failed:${key}`, err);
      }
      return;
    }
    const activeSvc = getDelegatedService();
    const removeFn = getOwn(activeSvc, 'removeItem');
    if (typeof removeFn === 'function') {
      try {
        const removeArgs = [];
        defineSafeDataProp(removeArgs, 0, pluginId);
        defineSafeDataProp(removeArgs, 1, id);
        _ReflectApply(removeFn, activeSvc, removeArgs);
      } catch (err) {
        reportStatusError(`${errorPrefix}_remove_failed:${key}`, err);
      }
    }
  }

  function getDelegatedService() {
    if (!serviceBus || typeof serviceBus.getInternalService !== 'function') return null;
    const svc = serviceBus.getInternalService('host.statusbar');
    const impl = getOwn(svc, 'impl');
    if (impl && typeof getOwn(impl, 'registerItem') === 'function') {
      return impl;
    }
    return null;
  }

  const domPrims = MODULE_DOM_PRIMORDIALS.hasNativeDom ? MODULE_DOM_PRIMORDIALS : captureDomPrimordials(_win);

  function syncFallbackThemeCss(explicitMode = null) {
    if (!fallbackStyleEl) return;
    const mode = explicitMode || (themeAndI18n ? themeAndI18n.getSnapshot().mode : THEME_MODES.DARK);
    if (mode === lastFallbackThemeMode) return;
    lastFallbackThemeMode = mode;
    const tokenCss = themeAndI18n ? themeAndI18n.buildTokenCss(mode) : '';
    fallbackStyleEl.textContent = `${tokenCss}\n${FALLBACK_BAR_CSS}`;
  }

  function ensureFallbackThemeSubscription() {
    if (unsubFallbackTheme || !themeAndI18n || typeof themeAndI18n.createThemeHandle !== 'function') return;
    try {
      const th = themeAndI18n.createThemeHandle();
      if (th && typeof th.onDidChange === 'function') {
        unsubFallbackTheme = th.onDidChange((snap) => {
          const mode = getOwn(snap, 'mode');
          syncFallbackThemeCss(mode ? mode : null);
        });
      }
    } catch (err) {
      reportStatusError('fallback_theme_subscribe_failed', err);
    }
  }

  function ensureFallbackLocaleSubscription() {
    if (unsubFallbackLocale || !themeAndI18n || typeof themeAndI18n.onLocaleDidChange !== 'function') return;
    try {
      unsubFallbackLocale = themeAndI18n.onLocaleDidChange(() => {
        if (fallbackBarEl && typeof fallbackBarEl.setAttribute === 'function') {
          fallbackBarEl.setAttribute('aria-label', resolveStatusBarAriaLabel());
        }
      });
    } catch (err) {
      reportStatusError('fallback_locale_subscribe_failed', err);
    }
  }

  function resolveStatusBarAriaLabel() {
    const loc = themeAndI18n && typeof themeAndI18n.getLocale === 'function' ? themeAndI18n.getLocale() : 'en';
    const isKo = typeof loc === 'string' && _StringStartsWith(_StringToLowerCase(loc), 'ko');
    return isKo ? '애드온 상태 표시 항목' : 'Addon Status Items';
  }

  function ensureFallbackBar() {
    if (fallbackBarEl && fallbackHostEl && fallbackHostEl.isConnected !== false) {
      syncFallbackThemeCss();
      if (typeof fallbackBarEl.setAttribute === 'function') {
        fallbackBarEl.setAttribute('aria-label', resolveStatusBarAriaLabel());
      }
      return fallbackBarEl;
    }
    if (!doc || typeof doc.createElement !== 'function') return null;
    fallbackHostEl = doc.createElement('div');
    fallbackHostEl.setAttribute('data-addon-host-fallback-statusbar', '1');
    fallbackHostEl.setAttribute('data-addon-host-ignore', 'true');
    fallbackHostEl.setAttribute('translate', 'no');
    fallbackHostEl.setAttribute('data-addon-host-no-translate', 'true');
    for (let i = 0; i < extraNoTranslateAttributes.length; i += 1) {
      if (!_ObjectHasOwn(extraNoTranslateAttributes, i)) continue;
      fallbackHostEl.setAttribute(extraNoTranslateAttributes[i], 'true');
    }
    if (domPrims.hasNativeDom || typeof fallbackHostEl.attachShadow === 'function') {
      const srInit = _ObjectCreate(null);
      defineSafeDataProp(srInit, 'mode', SHADOW_MODES.CLOSED);
      const sr = domPrims.hasNativeDom
        ? domPrims.attachShadow
          ? domPrims.attachShadow(fallbackHostEl, srInit)
          : null
        : fallbackHostEl.attachShadow(srInit);
      if (!sr) {
        throw new _Error('ERR_RESTRICTED_SHADOW_ISOLATION_FAILED');
      }
      fallbackShadowRoot = sr;
      const styleEl = doc.createElement('style');
      fallbackStyleEl = styleEl;
      lastFallbackThemeMode = null;
      syncFallbackThemeCss();
      ensureFallbackThemeSubscription();
      ensureFallbackLocaleSubscription();
      sr.appendChild(styleEl);
      fallbackBarEl = doc.createElement('div');
      fallbackBarEl.className = 'ag-fallback-bar';
      fallbackBarEl.setAttribute('role', 'toolbar');
      fallbackBarEl.setAttribute('aria-label', resolveStatusBarAriaLabel());
      sr.appendChild(fallbackBarEl);
    } else {
      fallbackStyleEl = null;
      fallbackBarEl = fallbackHostEl;
    }
    const parent = doc.body || doc.documentElement;
    if (parent && typeof parent.appendChild === 'function') {
      parent.appendChild(fallbackHostEl);
    }
    return fallbackBarEl;
  }

  function removeFallbackBarIfEmpty() {
    if (!fallbackBarEl) return;
    if (fallbackBarEl.childNodes.length === 0) {
      if (typeof fallbackBarEl.setAttribute === 'function') {
        fallbackBarEl.setAttribute('hidden', 'true');
      }
    }
  }

  function buildClickPayload(record, ev, anchorEl) {
    return _ObjectFreeze({
      pluginId: record.pluginId,
      itemId: record.id,
      shiftKey: readEventModifierSafe(ev, 'shiftKey', domPrims.mouseShiftKeyGet),
      ctrlKey: readEventModifierSafe(ev, 'ctrlKey', domPrims.mouseCtrlKeyGet),
      metaKey: readEventModifierSafe(ev, 'metaKey', domPrims.mouseMetaKeyGet),
      altKey: readEventModifierSafe(ev, 'altKey', domPrims.mouseAltKeyGet),
      anchorEl: anchorEl || null,
    });
  }

  function renderFallbackItems() {
    const delegatedSvc = getDelegatedService();
    if (delegatedSvc || !allowFallbackBar) {
      if (fallbackBarEl) {
        while (fallbackBarEl.firstChild) fallbackBarEl.removeChild(fallbackBarEl.firstChild);
        if (typeof fallbackBarEl.setAttribute === 'function') fallbackBarEl.setAttribute('hidden', 'true');
      }
      return;
    }

    const sorted = [];
    _MapForEach(itemsByPlugin, (itemMap) => {
      _MapForEach(itemMap, (rec) => {
        pushSafe(sorted, rec);
      });
    });
    // Local insertion sort using defineSafeDataProp — avoids prototype array mutators.
    for (let i = 1; i < sorted.length; i += 1) {
      const cur = sorted[i];
      let j = i - 1;
      while (j >= 0) {
        const prev = sorted[j];
        let keyCmp = 0;
        if (prev.key < cur.key) keyCmp = -1;
        else if (prev.key > cur.key) keyCmp = 1;
        const cmp = prev.priority !== cur.priority ? prev.priority - cur.priority : keyCmp;
        if (cmp <= 0) break;
        defineSafeDataProp(sorted, j + 1, prev);
        j -= 1;
      }
      defineSafeDataProp(sorted, j + 1, cur);
    }
    if (sorted.length === 0) {
      if (fallbackBarEl) {
        while (fallbackBarEl.firstChild) fallbackBarEl.removeChild(fallbackBarEl.firstChild);
        removeFallbackBarIfEmpty();
      }
      return;
    }

    const bar = ensureFallbackBar();
    if (!bar) return;
    if (typeof bar.removeAttribute === 'function') bar.removeAttribute('hidden');
    while (bar.firstChild) bar.removeChild(bar.firstChild);

    for (let i = 0; i < sorted.length; i += 1) {
      const rec = sorted[i];
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'ag-status-btn';
      btn.setAttribute('data-addon-host-owner', rec.pluginId);
      btn.setAttribute('data-status-item-id', rec.id);
      if (rec.tooltip) btn.setAttribute('title', rec.tooltip);
      const labelSpan = doc.createElement('span');
      labelSpan.textContent = rec.icon ? `${rec.icon} ${rec.label}` : rec.label;
      btn.appendChild(labelSpan);
      if (rec.badge) {
        const badgeSpan = doc.createElement('span');
        badgeSpan.className = 'ag-status-badge';
        badgeSpan.textContent = rec.badge;
        btn.appendChild(badgeSpan);
      }
      btn.addEventListener('click', (ev) => {
        if (!isTrustedUiEvent(ev, btn, domPrims)) return;
        if (typeof rec.onClick === 'function') {
          try {
            rec.onClick(buildClickPayload(rec, ev, fallbackHostEl || null));
          } catch (err) {
            reportStatusError(`status_item_click_failed:${rec.key}`, err);
          }
        }
      });
      bar.appendChild(btn);
    }
  }

  function syncDelegation() {
    const svc = getDelegatedService();
    if (!svc) {
      // Clear any stale delegation handles and fall back to host bar
      _MapClear(delegatedByPlugin);
      renderFallbackItems();
      return;
    }
    // Delegate every active item that is not yet delegated
    _MapForEach(itemsByPlugin, (itemMap) => {
      _MapForEach(itemMap, (rec) => {
        if (!hasNestedMap(delegatedByPlugin, rec.pluginId, rec.id)) {
          try {
            const res = svc.registerItem({
              pluginId: rec.pluginId,
              id: rec.id,
              label: rec.label,
              icon: rec.icon,
              tooltip: rec.tooltip,
              badge: rec.badge,
              align: rec.align,
              priority: rec.priority,
              onClick: (ev) => {
                if (typeof rec.onClick === 'function') {
                  const evAnchor = getOwn(ev, 'anchorEl') || null;
                  rec.onClick(buildClickPayload(rec, ev, evAnchor));
                }
              },
            });
            setNestedMap(delegatedByPlugin, rec.pluginId, rec.id, res || { delegated: true });
          } catch (err) {
            reportStatusError(`delegate_register_failed:${rec.key}`, err);
          }
        }
      });
    });
    renderFallbackItems();
  }

  function registerStatusItem(pluginId, spec) {
    const rawId = getOwn(spec, 'id');
    if (!spec || typeof spec !== 'object' || typeof rawId !== 'string' || !_StringTrim(rawId)) {
      throw new _Error('ERR_INVALID_STATUS_ITEM_ID');
    }
    const id = _StringTrim(rawId);
    const rawSurfaces = getOwn(spec, 'surfaces');
    if (_ArrayIsArray(rawSurfaces) && rawSurfaces.length > 0) {
      let allowedOnSurface = false;
      for (let i = 0; i < rawSurfaces.length; i += 1) {
        if (!_ObjectHasOwn(rawSurfaces, i)) continue;
        if (rawSurfaces[i] === surface) {
          allowedOnSurface = true;
          break;
        }
      }
      if (!allowedOnSurface) {
        return _ObjectFreeze({
          id,
          update() {},
          dispose() {},
        });
      }
    }
    const key = `${pluginId}:${id}`;
    const rawGetLabel = getOwn(spec, 'getLabel');
    let rawLabel = getOwn(spec, 'label');
    if (typeof rawGetLabel === 'function') {
      try {
        const dyn = rawGetLabel();
        if (typeof dyn === 'string' && _StringTrim(dyn)) rawLabel = dyn;
      } catch (err) {
        reportStatusError(`status_item_get_label_failed:${key}`, err);
      }
    }
    const rawIcon = getOwn(spec, 'icon');
    const rawTooltip = getOwn(spec, 'tooltip');
    const rawBadge = getOwn(spec, 'badge');
    const rawAlign = getOwn(spec, 'align');
    const rawPriority = getOwn(spec, 'priority');
    const rawOnClick = getOwn(spec, 'onClick');
    const parsedPriority = _Number(rawPriority);
    const record = _ObjectCreate(null);
    record.key = key;
    record.pluginId = pluginId;
    record.id = id;
    record.label = _String(rawLabel || id);
    record.getLabel = typeof rawGetLabel === 'function' ? rawGetLabel : null;
    record.icon = typeof rawIcon === 'string' ? rawIcon : '';
    record.tooltip = typeof rawTooltip === 'string' ? rawTooltip : '';
    record.badge = rawBadge !== undefined && rawBadge !== null ? _String(rawBadge) : '';
    record.align = rawAlign === PLACEMENT_SIDES.LEFT ? PLACEMENT_SIDES.LEFT : PLACEMENT_SIDES.RIGHT;
    record.priority = rawPriority !== undefined && rawPriority !== null && _NumberIsFinite(parsedPriority) ? parsedPriority : 100;
    record.onClick = typeof rawOnClick === 'function' ? rawOnClick : null;
    record.unsubLocale = null;
    const prevRecord = getNestedMap(itemsByPlugin, pluginId, id);
    if (prevRecord) {
      if (typeof prevRecord.unsubLocale === 'function') {
        try {
          prevRecord.unsubLocale();
        } catch (err) {
          reportStatusError(`status_item_replace_unsub_locale_failed:${key}`, err);
        }
        prevRecord.unsubLocale = null;
      }
      releaseDelegatedItem(key, pluginId, id, 'replace_delegate');
    }
    setNestedMap(itemsByPlugin, pluginId, id, record);

    const pushItemPatch = () => {
      if (getNestedMap(itemsByPlugin, pluginId, id) !== record) return;
      const del = getNestedMap(delegatedByPlugin, pluginId, id);
      const delUpdateFn = getOwn(del, 'update');
      const patchObj = _ObjectCreate(null);
      defineSafeDataProp(patchObj, 'label', record.label);
      defineSafeDataProp(patchObj, 'icon', record.icon);
      defineSafeDataProp(patchObj, 'tooltip', record.tooltip);
      defineSafeDataProp(patchObj, 'badge', record.badge);
      defineSafeDataProp(patchObj, 'priority', record.priority);
      if (typeof delUpdateFn === 'function') {
        try {
          delUpdateFn(patchObj);
          return;
        } catch (err) {
          reportStatusError(`delegate_handle_update_failed:${key}`, err);
        }
      }
      const activeSvc = getDelegatedService();
      const updateFn = getOwn(activeSvc, 'updateItem');
      if (typeof updateFn === 'function') {
        try {
          const updateArgs = [];
          defineSafeDataProp(updateArgs, 0, pluginId);
          defineSafeDataProp(updateArgs, 1, id);
          defineSafeDataProp(updateArgs, 2, patchObj);
          _ReflectApply(updateFn, activeSvc, updateArgs);
        } catch (err) {
          reportStatusError(`delegate_service_update_failed:${key}`, err);
        }
      } else {
        renderFallbackItems();
      }
    };

    if (record.getLabel && themeAndI18n && typeof themeAndI18n.onLocaleDidChange === 'function') {
      try {
        record.unsubLocale = themeAndI18n.onLocaleDidChange(() => {
          if (getNestedMap(itemsByPlugin, pluginId, id) !== record || !record.getLabel) return;
          try {
            const next = record.getLabel();
            if (typeof next === 'string' && _StringTrim(next) && next !== record.label) {
              record.label = next;
              pushItemPatch();
            }
          } catch (err) {
            reportStatusError(`status_item_locale_label_failed:${key}`, err);
          }
        });
      } catch (err) {
        record.unsubLocale = null;
        reportStatusError(`status_item_locale_subscribe_failed:${key}`, err);
      }
    }

    const svc = getDelegatedService();
    if (svc) {
      try {
        const res = svc.registerItem({
          pluginId: record.pluginId,
          id: record.id,
          label: record.label,
          icon: record.icon,
          tooltip: record.tooltip,
          badge: record.badge,
          align: record.align,
          priority: record.priority,
          onClick: (ev) => {
            if (typeof record.onClick === 'function') {
              const anchorEl = getOwn(ev, 'anchorEl') || null;
              record.onClick(buildClickPayload(record, ev, anchorEl));
            }
          },
        });
        setNestedMap(delegatedByPlugin, pluginId, id, res || { delegated: true });
      } catch (err) {
        reportStatusError(`delegate_initial_register_failed:${key}`, err);
      }
    } else {
      renderFallbackItems();
    }

    return _ObjectFreeze({
      id,
      update(patch) {
        if (getNestedMap(itemsByPlugin, pluginId, id) !== record || !patch || typeof patch !== 'object') return;
        const pLabel = getOwn(patch, 'label');
        const pIcon = getOwn(patch, 'icon');
        const pTooltip = getOwn(patch, 'tooltip');
        const pBadge = getOwn(patch, 'badge');
        const pPriority = getOwn(patch, 'priority');
        if (pLabel !== undefined) record.label = _String(pLabel);
        if (pIcon !== undefined) record.icon = _String(pIcon || '');
        if (pTooltip !== undefined) record.tooltip = _String(pTooltip || '');
        if (pBadge !== undefined) record.badge = pBadge === null ? '' : _String(pBadge);
        if (pPriority !== undefined && pPriority !== null) {
          const coercedPriority = _Number(pPriority);
          if (_NumberIsFinite(coercedPriority)) {
            record.priority = coercedPriority;
          }
        }
        pushItemPatch();
      },
      dispose() {
        if (getNestedMap(itemsByPlugin, pluginId, id) !== record) return;
        deleteNestedMap(itemsByPlugin, pluginId, id);
        if (typeof record.unsubLocale === 'function') {
          try {
            record.unsubLocale();
          } catch (err) {
            reportStatusError(`status_item_unsub_locale_failed:${key}`, err);
          }
          record.unsubLocale = null;
        }
        releaseDelegatedItem(key, pluginId, id, 'delegate');
        renderFallbackItems();
      },
    });
  }

  function listStatusItems() {
    const out = [];
    _MapForEach(itemsByPlugin, (itemMap) => {
      _MapForEach(itemMap, (r) => {
        pushSafe(
          out,
          _ObjectFreeze({
            pluginId: r.pluginId,
            id: r.id,
            label: r.label,
            icon: r.icon,
            tooltip: r.tooltip,
            badge: r.badge,
            align: r.align,
            priority: r.priority,
            delegated: hasNestedMap(delegatedByPlugin, r.pluginId, r.id),
          })
        );
      });
    });
    return out;
  }

  function invokeStatusItem(pluginId, itemId, clickEvent) {
    const rec = getNestedMap(itemsByPlugin, pluginId, itemId);
    if (!rec || typeof rec.onClick !== 'function') {
      return { ok: false, reason: 'ERR_STATUS_ITEM_NOT_FOUND' };
    }
    try {
      const anchorEl = getOwn(clickEvent, 'anchorEl') || null;
      rec.onClick(buildClickPayload(rec, clickEvent, anchorEl));
      return { ok: true, reason: null };
    } catch (err) {
      reportStatusError(`status_item_click_failed:${pluginId}:${itemId}`, err);
      return { ok: false, reason: 'ERR_STATUS_ITEM_CLICK_FAILED' };
    }
  }

  function disposePlugin(pluginId) {
    const itemMap = _MapGet(itemsByPlugin, pluginId);
    if (!itemMap) return;
    const toRemove = [];
    _MapForEach(itemMap, (rec, itemId) => {
      pushSafe(toRemove, { itemId, rec });
    });
    for (let i = 0; i < toRemove.length; i += 1) {
      const { itemId, rec } = toRemove[i];
      deleteNestedMap(itemsByPlugin, pluginId, itemId);
      if (rec && typeof rec.unsubLocale === 'function') {
        try {
          rec.unsubLocale();
        } catch (err) {
          reportStatusError(`dispose_plugin_unsub_locale_failed:${rec.key}`, err);
        }
        rec.unsubLocale = null;
      }
      releaseDelegatedItem(rec ? rec.key : `${pluginId}:${itemId}`, pluginId, itemId, 'dispose_plugin_delegate');
    }
    renderFallbackItems();
  }

  function dispose() {
    const pluginIds = new _Set();
    _MapForEach(itemsByPlugin, (_itemMap, pluginId) => {
      if (typeof pluginId === 'string') _SetAdd(pluginIds, pluginId);
    });
    _SetForEach(pluginIds, (pluginId) => {
      disposePlugin(pluginId);
    });
    if (typeof unsubFallbackTheme === 'function') {
      try {
        unsubFallbackTheme();
      } catch (err) {
        reportStatusError('dispose_unsub_theme_failed', err);
      }
      unsubFallbackTheme = null;
    }
    if (typeof unsubFallbackLocale === 'function') {
      try {
        unsubFallbackLocale();
      } catch (err) {
        reportStatusError('dispose_unsub_locale_failed', err);
      }
      unsubFallbackLocale = null;
    }
    if (fallbackHostEl && fallbackHostEl.parentNode) {
      try {
        fallbackHostEl.parentNode.removeChild(fallbackHostEl);
      } catch (err) {
        reportStatusError('dispose_remove_fallback_host_failed', err);
      }
    }
    fallbackHostEl = null;
    fallbackBarEl = null;
    fallbackShadowRoot = null;
    fallbackStyleEl = null;
  }

  function getFallbackItemViewportBox(pluginId, itemId) {
    if (!fallbackBarEl || typeof fallbackBarEl.querySelectorAll !== 'function') return null;
    const btns = fallbackBarEl.querySelectorAll('button');
    for (let i = 0; i < btns.length; i += 1) {
      const btn = btns[i];
      if (
        btn &&
        typeof btn.getAttribute === 'function' &&
        btn.getAttribute('data-addon-host-owner') === pluginId &&
        btn.getAttribute('data-status-item-id') === itemId &&
        typeof btn.getBoundingClientRect === 'function'
      ) {
        const r = btn.getBoundingClientRect();
        if (r && typeof r.width === 'number' && typeof r.height === 'number') {
          return _ObjectFreeze({
            x: typeof r.x === 'number' ? r.x : r.left,
            y: typeof r.y === 'number' ? r.y : r.top,
            width: r.width,
            height: r.height,
          });
        }
      }
    }
    return null;
  }

  return _ObjectFreeze({
    registerStatusItem,
    listStatusItems,
    invokeStatusItem,
    getFallbackItemViewportBox,
    getClosedShadowRoots: () => {
      const roots = [];
      if (fallbackShadowRoot) pushSafe(roots, fallbackShadowRoot);
      return _ObjectFreeze(roots);
    },
    syncDelegation,
    isDelegated: () => !!getDelegatedService(),
    disposePlugin,
    dispose,
  });
}

module.exports = {
  createStatusItemRegistry,
};
