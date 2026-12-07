'use strict';

/**
 * Host Modal & Popover Portal Stack (FV4 / P1-5 / Option B2 / T-C).
 *
 * - Validates `openModal` slot kind is strictly `'modal'` or `'overlay'` (FV4 fix).
 * - Uses native `<dialog>.showModal()` + `popover="manual"` when available (with safe
 *   degradation for lightweight unit-test DOM mocks).
 * - Capture-phase `Escape` keydown listener + `<dialog>` `cancel` `preventDefault()` LIFO stack
 *   (empirically verified on Electron 45.4.1 `sendInputEvent('Escape')` in P1-5!).
 * - Option B2 `bodyEl`: `<div class="addon-host-slot-root">` inside `ShadowRoot` when `shadow !== false`.
 * - Applies `titleBarOverlay` safe top inset (`env(titlebar-area-height, 36px)`).
 * - Emits `onPortalClaimChange(claimId, active)` ONLY on stack `0 -> 1` and `1 -> 0` transitions.
 */

// Capture Array primordials at module load so World 998 Array.prototype tampering cannot crash portal cleanup.
const _ArrayIsArray = Array.isArray;
const _ArrayPush = Function.prototype.call.bind(Array.prototype.push);
const _ArraySplice = Function.prototype.call.bind(Array.prototype.splice);

function isEventInsideElements(ev, elements) {
  if (!ev || !Array.isArray(elements) || elements.length === 0) return false;
  const path = typeof ev.composedPath === 'function' ? ev.composedPath() : [ev.target];
  for (let i = 0; i < path.length; i++) {
    const node = path[i];
    if (!node) continue;
    for (let j = 0; j < elements.length; j++) {
      const target = elements[j];
      if (!target) continue;
      if (node === target) return true;
      if (typeof target.contains === 'function' && target.contains(node)) return true;
    }
  }
  return false;
}

function createModalPortal(
  doc,
  win,
  { extraNoTranslateAttributes = [], styleManager = null, surfaceGeometry = null, onPortalClaimChange = () => {} } = {}
) {
  const stack = []; // LIFO: { id, kind: 'modal'|'popover', pluginId, slotId, el, bodyEl, shadowRoot, prevFocus, ignoreOutsideClickEls, onClose }
  let seq = 0;
  let globalListenersInstalled = false;
  let portalClaimActive = false;

  function notifyPortalState(_prevCount, nextCount) {
    const nextActive = nextCount > 0;
    if (nextActive === portalClaimActive) return;
    portalClaimActive = nextActive;
    try {
      onPortalClaimChange('host-modal-portal-stack', nextActive);
    } catch (_e) {}
  }

  function isNestedInside(parentEl, childEl) {
    if (!parentEl || !childEl || parentEl === childEl) return false;
    if (childEl.parentNode === parentEl) return true;
    if (typeof parentEl.contains === 'function') {
      try {
        return Boolean(parentEl.contains(childEl));
      } catch (_e) {}
    }
    let cur = childEl.parentNode;
    let guard = 0;
    while (cur && guard < 64) {
      guard++;
      if (cur === parentEl) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  function stackIndexOf(target) {
    for (let i = 0; i < stack.length; i += 1) {
      if (stack[i] === target) return i;
    }
    return -1;
  }

  function closeEntry(entry) {
    const idx = stackIndexOf(entry);
    if (idx === -1) return false;
    // NB-4: Mark closing before cascading so any popover opened inside a child onClose() will not mount into this dying <dialog>
    entry.closing = true;
    const prevCount = stack.length;

    // F2 / World 998: Index-based reverse snapshot avoids Array.prototype.toReversed/Symbol.iterator tampering
    const snapshot = [];
    for (let i = stack.length - 1; i >= 0; i -= 1) {
      snapshot[snapshot.length] = stack[i];
    }
    for (let i = 0; i < snapshot.length; i += 1) {
      const candidate = snapshot[i];
      if (candidate && candidate !== entry && stackIndexOf(candidate) !== -1 && isNestedInside(entry.el, candidate.el)) {
        closeEntry(candidate);
      }
    }

    const curIdx = stackIndexOf(entry);
    if (curIdx === -1) return true;
    _ArraySplice(stack, curIdx, 1);

    if (entry.shadowRoot && styleManager) {
      styleManager.unregisterShadowRoot(entry.pluginId, entry.slotId, entry.shadowRoot);
    }
    if (typeof entry.onResizeCleanup === 'function') {
      try {
        entry.onResizeCleanup();
      } catch (_e) {}
      entry.onResizeCleanup = null;
    }
    try {
      if (entry.kind === 'modal' && typeof entry.el.close === 'function' && entry.el.open) {
        entry.el.close();
      } else if (entry.kind === 'popover' && typeof entry.el.hidePopover === 'function') {
        entry.el.hidePopover();
      }
    } catch (_e) {}

    if (entry.el && entry.el.parentNode && typeof entry.el.parentNode.removeChild === 'function') {
      try {
        entry.el.parentNode.removeChild(entry.el);
      } catch (_e) {}
    }
    if (entry.prevFocus && typeof entry.prevFocus.focus === 'function') {
      try {
        entry.prevFocus.focus();
      } catch (_e) {}
    }
    if (typeof entry.onClose === 'function') {
      try {
        entry.onClose();
      } catch (_e) {}
    }
    notifyPortalState(prevCount, stack.length);
    return true;
  }

  function closeTop() {
    if (stack.length === 0) return false;
    return closeEntry(stack[stack.length - 1]);
  }

  function ensureGlobalListeners() {
    if (globalListenersInstalled) return;
    globalListenersInstalled = true;

    if (win && typeof win.addEventListener === 'function') {
      // Capture-phase Escape intercepts BEFORE Chromium CloseWatcher closes underlying <dialog> (P1-5)
      win.addEventListener(
        'keydown',
        (ev) => {
          if (!ev || ev.key !== 'Escape' || stack.length === 0) return;
          // R-6c: Do not intercept CJK IME composition cancellation or already-handled Escape events
          if (ev.isComposing || ev.keyCode === 229 || ev.defaultPrevented) return;
          if (typeof ev.preventDefault === 'function') ev.preventDefault();
          if (typeof ev.stopImmediatePropagation === 'function') ev.stopImmediatePropagation();
          closeTop();
        },
        true
      );
    }

    if (doc && typeof doc.addEventListener === 'function') {
      doc.addEventListener(
        'pointerdown',
        (ev) => {
          if (stack.length === 0) return;
          const top = stack[stack.length - 1];
          if (top.kind !== 'popover') return;
          const ignoreEls = [top.el];
          const extraIgnore = _ArrayIsArray(top.ignoreOutsideClickEls) ? top.ignoreOutsideClickEls : [];
          for (let i = 0; i < extraIgnore.length; i += 1) {
            ignoreEls[ignoreEls.length] = extraIgnore[i];
          }
          if (isEventInsideElements(ev, ignoreEls)) {
            return;
          }
          closeEntry(top);
        },
        true
      );
    }
  }

  function findSlotDef(pluginMeta, slotId) {
    const slots = Array.isArray(pluginMeta && pluginMeta.uiSlots) ? pluginMeta.uiSlots : [];
    return slots.find((s) => s && s.slotId === slotId) || null;
  }

  function createSurfaceBody(el, pluginMeta, slotId, useShadow) {
    if (useShadow) {
      // WHATWG DOM: <dialog> cannot call attachShadow() directly; attach open ShadowRoot to an inner host <div>.
      const shadowHost =
        String(el.tagName || '').toLowerCase() === 'dialog'
          ? (() => {
              const wrap = doc.createElement('div');
              wrap.className = 'addon-host-modal-shadow-host';
              wrap.setAttribute('data-addon-host-owner', pluginMeta.pluginId);
              wrap.setAttribute('data-addon-host-slot', slotId);
              el.appendChild(wrap);
              return wrap;
            })()
          : el;
      if (typeof shadowHost.attachShadow === 'function') {
        const sr = shadowHost.attachShadow({ mode: 'open' });
        const inner = doc.createElement('div');
        inner.className = 'addon-host-slot-root';
        inner.setAttribute('data-addon-host-owner', pluginMeta.pluginId);
        inner.setAttribute('data-addon-host-slot', slotId);
        if (typeof sr.appendChild === 'function') sr.appendChild(inner);
        if (styleManager) styleManager.registerShadowRoot(pluginMeta.pluginId, slotId, sr);
        return { bodyEl: inner, shadowRoot: sr };
      }
    }
    return { bodyEl: el, shadowRoot: null };
  }

  function resolveUseShadow(pluginMeta, slotDef, opts = {}) {
    // R-6a: Match slot-manager.js shadow guard — restricted v2 plugins cannot downgrade shadow: true to false
    return typeof opts.shadow === 'boolean' && (opts.shadow === true || pluginMeta.trustLevel === 'trusted' || !slotDef.shadow)
      ? opts.shadow
      : Boolean(slotDef.shadow);
  }

  function openModal(pluginMeta, slotId, opts = {}) {
    const slotDef = findSlotDef(pluginMeta, slotId);
    if (!slotDef) {
      throw new Error(`ERR_UNDECLARED_SLOT:${pluginMeta.pluginId}:${slotId}`);
    }
    if (slotDef.slot !== 'modal' && slotDef.slot !== 'overlay') {
      throw new Error(`ERR_INVALID_MODAL_SLOT_KIND:${slotDef.slot}`);
    }

    ensureGlobalListeners();
    const prevCount = stack.length;
    const prevFocus = doc.activeElement || null;
    const dlg = doc.createElement('dialog');
    dlg.setAttribute('data-addon-host-modal-dialog', '1');
    dlg.setAttribute('data-addon-host-owner', pluginMeta.pluginId);
    dlg.setAttribute('data-addon-host-slot', slotId);
    dlg.setAttribute('role', 'dialog');
    dlg.setAttribute('aria-modal', 'true');
    dlg.setAttribute('translate', 'no');
    dlg.setAttribute('data-addon-host-no-translate', 'true');
    for (let i = 0; i < extraNoTranslateAttributes.length; i++) {
      dlg.setAttribute(extraNoTranslateAttributes[i], 'true');
    }
    if (dlg.style) {
      // Center <dialog> inside the safe viewport region below the titlebar even under app CSS resets (* { margin: 0 }).
      dlg.style.position = 'fixed';
      dlg.style.inset = '0';
      dlg.style.top = '36px';
      dlg.style.top = 'max(env(titlebar-area-height, 36px), 36px)';
      dlg.style.right = '0';
      dlg.style.bottom = '0';
      dlg.style.left = '0';
      dlg.style.margin = 'auto';
      dlg.style.width = 'fit-content';
      dlg.style.height = 'fit-content';
      dlg.style.maxWidth = 'calc(100vw - 24px)';
      dlg.style.maxHeight = 'calc(100vh - 56px)';
      dlg.style.maxHeight = 'calc(100dvh - 56px - env(safe-area-inset-bottom, 0px))';
      dlg.style.zIndex = String(2147483000 + stack.length + 1);
    }

    const useShadow = resolveUseShadow(pluginMeta, slotDef, opts);
    const { bodyEl, shadowRoot } = createSurfaceBody(dlg, pluginMeta, slotId, useShadow);

    const hostBody = doc.body || doc.documentElement;
    hostBody.appendChild(dlg);

    const requestedSurface =
      typeof opts.surface === 'string' && opts.surface.trim()
        ? opts.surface.trim()
        : opts.align === 'surface'
          ? 'auto'
          : null;

    const applySurfaceBounds = (targetSurface, anchorEl = null) => {
      if (!surfaceGeometry || typeof surfaceGeometry.getSurfaceBounds !== 'function') {
        return null;
      }
      const queryArg = anchorEl ? { surface: targetSurface || 'auto', anchorEl } : targetSurface || 'auto';
      const bounds = surfaceGeometry.getSurfaceBounds(queryArg);
      if (bounds && dlg.style) {
        dlg.setAttribute('data-addon-host-modal-surface', bounds.surfaceId);
        if (typeof bounds.source === 'string' && bounds.source) {
          dlg.setAttribute('data-addon-host-modal-surface-source', bounds.source);
        }
        dlg.setAttribute('data-addon-host-modal-surface-matched', bounds.matched ? 'true' : 'false');
        if (bounds.viewport && bounds.viewport.width > 0 && bounds.viewport.height > 0) {
          dlg.style.position = 'fixed';
          dlg.style.inset = '';
          dlg.style.left = `${bounds.insetLeft}px`;
          dlg.style.top = `${bounds.insetTop}px`;
          dlg.style.right = `${bounds.insetRight}px`;
          dlg.style.bottom = `${bounds.insetBottom}px`;
          dlg.style.margin = 'auto';
          dlg.style.maxWidth = `${Math.max(120, Math.floor(bounds.width - 24))}px`;
          dlg.style.maxHeight = `${Math.max(120, Math.floor(bounds.height - 24))}px`;
        }
      }
      return bounds;
    };

    const entry = {
      id: `modal-${++seq}`,
      kind: 'modal',
      pluginId: pluginMeta.pluginId,
      slotId,
      el: dlg,
      bodyEl,
      shadowRoot,
      prevFocus,
      surfaceTarget: requestedSurface,
      anchorEl: opts.anchorEl && typeof opts.anchorEl === 'object' ? opts.anchorEl : null,
      onResizeCleanup: null,
      ignoreOutsideClickEls: Array.isArray(opts.ignoreOutsideClickEls) ? opts.ignoreOutsideClickEls : [],
      onClose: opts.onClose || null,
    };

    if (requestedSurface && surfaceGeometry) {
      applySurfaceBounds(requestedSurface, entry.anchorEl);
      if (win && typeof win.addEventListener === 'function') {
        const handleResize = () => {
          if (entry.closing || stackIndexOf(entry) === -1) return;
          applySurfaceBounds(entry.surfaceTarget, entry.anchorEl);
        };
        win.addEventListener('resize', handleResize);
        entry.onResizeCleanup = () => {
          if (typeof win.removeEventListener === 'function') {
            win.removeEventListener('resize', handleResize);
          }
        };
      }
    }

    if (typeof dlg.addEventListener === 'function') {
      dlg.addEventListener('cancel', (ev) => {
        if (ev && ev.cancelable && typeof ev.preventDefault === 'function') {
          ev.preventDefault();
        }
        closeTop();
      });
      // R-6b: Sync stack if <dialog> is closed programmatically or via <form method="dialog">
      dlg.addEventListener('close', () => {
        closeEntry(entry);
      });
    }

    _ArrayPush(stack, entry);
    if (typeof dlg.showModal === 'function') {
      try {
        dlg.showModal();
      } catch (_e) {}
    }
    notifyPortalState(prevCount, stack.length);

    return Object.freeze({
      id: entry.id,
      element: dlg,
      bodyEl,
      close: () => closeEntry(entry),
      reposition: (nextSurface) => {
        if (entry.closing || stackIndexOf(entry) === -1) return null;
        if (typeof nextSurface === 'string' && nextSurface.trim()) {
          entry.surfaceTarget = nextSurface.trim();
        } else if (nextSurface && typeof nextSurface === 'object') {
          if (typeof nextSurface.surface === 'string' && nextSurface.surface.trim()) {
            entry.surfaceTarget = nextSurface.surface.trim();
          }
          if (nextSurface.anchorEl !== undefined) {
            entry.anchorEl = nextSurface.anchorEl && typeof nextSurface.anchorEl === 'object' ? nextSurface.anchorEl : null;
          }
        } else if (!entry.surfaceTarget) {
          entry.surfaceTarget = 'auto';
        }
        return applySurfaceBounds(entry.surfaceTarget, entry.anchorEl);
      },
    });
  }

  function openPopover(pluginMeta, slotId, opts = {}) {
    const slotDef = findSlotDef(pluginMeta, slotId);
    if (!slotDef) {
      throw new Error(`ERR_UNDECLARED_SLOT:${pluginMeta.pluginId}:${slotId}`);
    }
    if (slotDef.slot !== 'overlay' && slotDef.slot !== 'modal') {
      throw new Error(`ERR_INVALID_POPOVER_SLOT_KIND:${slotDef.slot}`);
    }

    ensureGlobalListeners();
    const prevCount = stack.length;
    const prevFocus = doc.activeElement || null;
    const pop = doc.createElement('div');
    pop.setAttribute('popover', 'manual');
    pop.setAttribute('data-addon-host-popover', '1');
    pop.setAttribute('data-addon-host-owner', pluginMeta.pluginId);
    pop.setAttribute('data-addon-host-slot', slotId);
    pop.setAttribute('role', 'dialog');
    pop.setAttribute('translate', 'no');
    pop.setAttribute('data-addon-host-no-translate', 'true');
    for (let i = 0; i < extraNoTranslateAttributes.length; i++) {
      pop.setAttribute(extraNoTranslateAttributes[i], 'true');
    }
    if (pop.style) {
      pop.style.zIndex = String(2147483000 + stack.length + 1);
    }

    const useShadow = resolveUseShadow(pluginMeta, slotDef, opts);
    const { bodyEl, shadowRoot } = createSurfaceBody(pop, pluginMeta, slotId, useShadow);

    // R-2 + NB-4: Mount inside topmost non-closing connected modal <dialog> when active
    let mountParent = doc.body || doc.documentElement;
    for (let i = stack.length - 1; i >= 0; i--) {
      if (stack[i].kind === 'modal' && !stack[i].closing && stack[i].el && stack[i].el.isConnected !== false) {
        mountParent = stack[i].el;
        break;
      }
    }
    mountParent.appendChild(pop);

    const entry = {
      id: `popover-${++seq}`,
      kind: 'popover',
      pluginId: pluginMeta.pluginId,
      slotId,
      el: pop,
      bodyEl,
      shadowRoot,
      prevFocus,
      ignoreOutsideClickEls: Array.isArray(opts.ignoreOutsideClickEls) ? opts.ignoreOutsideClickEls : [],
      onClose: opts.onClose || null,
    };

    if (typeof pop.addEventListener === 'function') {
      // R-6b: Sync stack if popover is hidden externally via hidePopover()
      pop.addEventListener('toggle', (ev) => {
        if (ev && ev.newState === 'closed') {
          closeEntry(entry);
        }
      });
    }

    _ArrayPush(stack, entry);
    if (typeof pop.showPopover === 'function') {
      try {
        pop.showPopover();
      } catch (_e) {}
    }
    notifyPortalState(prevCount, stack.length);

    return Object.freeze({
      id: entry.id,
      element: pop,
      bodyEl,
      close: () => closeEntry(entry),
    });
  }

  function disposePluginPortals(pluginId) {
    const snapshot = [];
    for (let i = 0; i < stack.length; i += 1) {
      snapshot[snapshot.length] = stack[i];
    }
    for (let i = 0; i < snapshot.length; i += 1) {
      const entry = snapshot[i];
      if (entry && entry.pluginId === pluginId) {
        closeEntry(entry);
      }
    }
  }

  return Object.freeze({
    openModal,
    openPopover,
    closeTop,
    disposePluginPortals,
    getStackSize: () => stack.length,
  });
}

module.exports = {
  createModalPortal,
};
