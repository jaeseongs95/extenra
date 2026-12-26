'use strict';

/**
 * UI Slot Manager — Shadow DOM Contract.
 *
 * - `mountSlot(pluginMeta, slotId, opts)`:
 *   - Enforces manifest slot ownership (`slotId` must be declared in `pluginMeta.uiSlots`).
 *   - Resolves `shadow` from normalized v4 manifest (`document-transform` ALWAYS `false`).
 *   - `shadow: true`: creates open `ShadowRoot` on host wrapper element and returns
 *     inner `<div class="addon-host-slot-root" data-addon-host-owner="...">` (`HTMLElement`),
 *     preserving `.style`/`.classList`/`.setAttribute()` while exposing `ShadowRoot` via `el.getRootNode()`.
 *   - Anchor miss: returns `null`.
 */

const { TRUST_LEVELS, SLOT_KINDS, SHADOW_MODES } = require('../../core/domain-enums');
const {
  _Boolean,
  _Error,
  _Map,
  _MapGet,
  _MapSet,
  _MapHas,
  _MapForEach,
  _ArrayIsArray,
  _ObjectCreate,
  _ObjectFreeze,
  _ObjectHasOwn,
  _StringToLowerCase,
  reportSafeWarn,
  getOwn,
  pushSafeOwn: pushOwnSafe,
  getNestedMap,
  setNestedMap,
  deleteNestedMap,
  captureDomPrimordials,
  MODULE_DOM_PRIMORDIALS,
} = require('./primordials');

const ALLOWED_SLOT_TAG_MAP = _ObjectFreeze(
  (() => {
    const m = _ObjectCreate(null);
    m.div = true;
    m.span = true;
    m.section = true;
    m.aside = true;
    m.nav = true;
    m.header = true;
    m.footer = true;
    return m;
  })()
);

/**
 * Creates and returns a configured slot manager instance.
 *
 * @param {Record<string, unknown>} doc
 * @param {{ uiAnchors?: Record<string, unknown>, extraNoTranslateAttributes?: unknown[], styleManager?: unknown | null }} [options]
 * @returns {Record<string, unknown>}
 */
function createSlotManager(doc, options) {
  const rawUiAnchors = getOwn(options, 'uiAnchors');
  const uiAnchors = rawUiAnchors && typeof rawUiAnchors === 'object' ? rawUiAnchors : {};
  const rawExtraAttrs = getOwn(options, 'extraNoTranslateAttributes');
  const extraNoTranslateAttributes = _ArrayIsArray(rawExtraAttrs) ? rawExtraAttrs : [];
  const styleManager = getOwn(options, 'styleManager') || null;
  const win = getOwn(options, 'win') || (doc && doc.defaultView ? doc.defaultView : null);
  const domPrims = MODULE_DOM_PRIMORDIALS.hasNativeDom ? MODULE_DOM_PRIMORDIALS : captureDomPrimordials(win);
  const mountedByPlugin = new _Map(); // pluginId -> Map<slotId, { hostEl, rootEl, shadowRoot, slotDef }>

  function findSlotDef(pluginMeta, slotId) {
    const rawSlots = getOwn(pluginMeta, 'uiSlots');
    if (!_ArrayIsArray(rawSlots)) return null;
    for (let i = 0; i < rawSlots.length; i += 1) {
      if (!_ObjectHasOwn(rawSlots, i)) continue;
      const s = rawSlots[i];
      if (s && typeof s === 'object' && getOwn(s, 'slotId') === slotId) {
        return s;
      }
    }
    return null;
  }

  function resolveAnchorContainer(slotDef, opts = {}) {
    const optContainer = getOwn(opts, 'container');
    if (optContainer) return optContainer;
    const anchorKey = getOwn(opts, 'anchor') || getOwn(slotDef, 'anchor') || getOwn(slotDef, 'slot');
    const selectors = anchorKey && uiAnchors && typeof uiAnchors === 'object' ? getOwn(uiAnchors, anchorKey) : null;
    if (_ArrayIsArray(selectors)) {
      for (let i = 0; i < selectors.length; i += 1) {
        if (!_ObjectHasOwn(selectors, i)) continue;
        try {
          const found = typeof doc.querySelector === 'function' ? doc.querySelector(selectors[i]) : null;
          if (found) return found;
        } catch (err) {
          reportSafeWarn('slot-manager:anchorSelector', err);
        }
      }
      // Anchor was explicitly defined in HostProfile but not present in current DOM -> return null!
      return null;
    }
    return getOwn(opts, 'fallbackToBody') ? doc.body : null;
  }

  function applyNoTranslateAttrs(el, pluginMeta) {
    const isolation = getOwn(pluginMeta, 'isolation');
    const noTranslate = !isolation || getOwn(isolation, 'noTranslate') !== false;
    if (!noTranslate) return;
    el.setAttribute('translate', 'no');
    el.setAttribute('data-addon-host-no-translate', 'true');
    for (let i = 0; i < extraNoTranslateAttributes.length; i += 1) {
      if (!_ObjectHasOwn(extraNoTranslateAttributes, i)) continue;
      el.setAttribute(extraNoTranslateAttributes[i], 'true');
    }
  }

  function mountSlot(pluginMeta, slotId, opts = {}) {
    const pluginId = getOwn(pluginMeta, 'pluginId');
    const slotDef = findSlotDef(pluginMeta, slotId);
    if (!slotDef) {
      throw new _Error(`ERR_UNDECLARED_SLOT:${pluginId}:${slotId}`);
    }

    const existing = getNestedMap(mountedByPlugin, pluginId, slotId);
    if (existing && existing.hostEl) {
      // Check isConnected (fallback to parentNode for lightweight mocks) so React anchor unmount triggers clean remount
      const stillConnected =
        existing.hostEl.isConnected !== undefined
          ? _Boolean(existing.hostEl.isConnected)
          : _Boolean(existing.hostEl.parentNode);
      if (stillConnected) {
        return existing.rootEl;
      }
      if (existing.shadowRoot && styleManager) {
        styleManager.unregisterShadowRoot(pluginId, slotId, existing.shadowRoot);
      }
      deleteNestedMap(mountedByPlugin, pluginId, slotId);
    }

    const container = resolveAnchorContainer(slotDef, opts);
    if (!container || typeof container.appendChild !== 'function') {
      return null;
    }

    const slotKind = getOwn(slotDef, 'slot');
    const slotShadow = _Boolean(getOwn(slotDef, 'shadow'));
    const optShadow = getOwn(opts, 'shadow');
    const trustLevel = getOwn(pluginMeta, 'trustLevel');
    const isTrusted = trustLevel === TRUST_LEVELS.TRUSTED;
    if (slotKind === SLOT_KINDS.DOCUMENT_TRANSFORM && !isTrusted) {
      throw new _Error(`ERR_RESTRICTED_LIGHT_DOM_FORBIDDEN:${pluginId}:${slotId}`);
    }
    if (!isTrusted && optShadow === false) {
      throw new _Error(`ERR_RESTRICTED_LIGHT_DOM_FORBIDDEN:${pluginId}:${slotId}`);
    }
    let useShadow = slotShadow;
    if (slotKind === SLOT_KINDS.DOCUMENT_TRANSFORM) {
      useShadow = false;
    } else if (!isTrusted) {
      useShadow = true;
    } else if (typeof optShadow === 'boolean' && (optShadow === true || !slotShadow)) {
      useShadow = optShadow;
    }
    if (!isTrusted && !useShadow) {
      throw new _Error(`ERR_RESTRICTED_LIGHT_DOM_FORBIDDEN:${pluginId}:${slotId}`);
    }

    const rawTag = getOwn(opts, 'tagName');
    const requestedTag = typeof rawTag === 'string' ? _StringToLowerCase(rawTag) : 'div';
    const safeTag = _ObjectHasOwn(ALLOWED_SLOT_TAG_MAP, requestedTag) ? requestedTag : 'div';
    const hostEl = doc.createElement(safeTag);
    if (!isTrusted && useShadow && !domPrims.attachShadow && typeof hostEl.attachShadow !== 'function') {
      throw new _Error(`ERR_RESTRICTED_LIGHT_DOM_FORBIDDEN:${pluginId}:${slotId}`);
    }
    hostEl.setAttribute('data-addon-host-owner', pluginId);
    hostEl.setAttribute('data-addon-host-slot', slotId);
    hostEl.setAttribute('data-addon-host-slot-kind', slotKind);
    applyNoTranslateAttrs(hostEl, pluginMeta);

    let rootEl = hostEl;
    let shadowRoot = null;

    if (useShadow && (domPrims.hasNativeDom || domPrims.attachShadow || typeof hostEl.attachShadow === 'function')) {
      const shadowInit = _ObjectCreate(null);
      shadowInit.mode = SHADOW_MODES.OPEN;
      try {
        shadowRoot = domPrims.attachShadow
          ? domPrims.attachShadow(hostEl, shadowInit)
          : hostEl.attachShadow(shadowInit);
      } catch (_shErr) {
        if (!isTrusted || domPrims.hasNativeDom) {
          throw new _Error(`ERR_RESTRICTED_SHADOW_ISOLATION_FAILED:${pluginId}:${slotId}`);
        }
        shadowRoot = null;
      }
      if (!shadowRoot) {
        throw new _Error(`ERR_RESTRICTED_LIGHT_DOM_FORBIDDEN:${pluginId}:${slotId}`);
      }
      const inner = doc.createElement('div');
      inner.className = 'addon-host-slot-root';
      inner.setAttribute('data-addon-host-owner', pluginId);
      inner.setAttribute('data-addon-host-slot', slotId);
      if (typeof shadowRoot.appendChild === 'function') {
        shadowRoot.appendChild(inner);
      }
      rootEl = inner;
      if (styleManager) {
        styleManager.registerShadowRoot(pluginId, slotId, shadowRoot);
      }
    }
    try {
      container.appendChild(hostEl);
    } catch (appendErr) {
      if (shadowRoot && styleManager) {
        styleManager.unregisterShadowRoot(pluginId, slotId, shadowRoot);
      }
      throw appendErr;
    }

    const rec = _ObjectCreate(null);
    rec.hostEl = hostEl;
    rec.rootEl = rootEl;
    rec.shadowRoot = shadowRoot;
    rec.slotDef = slotDef;
    setNestedMap(mountedByPlugin, pluginId, slotId, rec);
    return rootEl;
  }

  function unmountSlot(pluginId, slotId) {
    const rec = getNestedMap(mountedByPlugin, pluginId, slotId);
    if (!rec) {
      let crossOwner = false;
      _MapForEach(mountedByPlugin, (slotMap, existingPluginId) => {
        if (!crossOwner && existingPluginId !== pluginId && _MapHas(slotMap, slotId)) {
          crossOwner = true;
        }
      });
      if (crossOwner) {
        throw new _Error(`ERR_FORBIDDEN_CROSS_PLUGIN_UNMOUNT:${pluginId}:${slotId}`);
      }
      return false;
    }
    if (rec.shadowRoot && styleManager) {
      styleManager.unregisterShadowRoot(pluginId, slotId, rec.shadowRoot);
    }
    if (rec.hostEl && rec.hostEl.parentNode && typeof rec.hostEl.parentNode.removeChild === 'function') {
      try {
        rec.hostEl.parentNode.removeChild(rec.hostEl);
      } catch (err) {
        reportSafeWarn(`slot-manager:unmountSlot(${pluginId}:${slotId})`, err);
      }
    }
    deleteNestedMap(mountedByPlugin, pluginId, slotId);
    return true;
  }

  function disposePluginSlots(pluginId) {
    const slotMap = _MapGet(mountedByPlugin, pluginId);
    if (!slotMap) return;
    const ownedSlotIds = [];
    _MapForEach(slotMap, (rec, slotId) => {
      pushOwnSafe(ownedSlotIds, getOwn(rec.slotDef, 'slotId') || slotId);
    });
    for (let i = 0; i < ownedSlotIds.length; i += 1) {
      unmountSlot(pluginId, ownedSlotIds[i]);
    }
  }

  return _ObjectFreeze({
    mountSlot,
    unmountSlot,
    disposePluginSlots,
  });
}

module.exports = {
  createSlotManager,
};
