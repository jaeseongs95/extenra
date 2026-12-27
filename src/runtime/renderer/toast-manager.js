'use strict';

/**
 * Vendor-neutral Tier-1 Toast, Confirm & Prompt Manager (v3.0.0 — SOLID #0).
 *
 * - `showToast`: Shadow DOM live region (`role="status"`, `aria-live="polite"`), auto-dismiss,
 *   variant styling (`info | success | warning | error`), non-removable `Addon: <displayName>` label.
 * - `confirm` / `prompt`: Top Layer `<dialog>` with non-removable `Addon: <displayName>` badge,
 *   LIFO Escape / cancel handling, focus return, IME-safe Enter, and `ev.isTrusted` click check.
 */

const { buildOverlayChrome, readElementViewportBox } = require('./ui-schema-renderer');
const { _Promise, hardenReturnedPromise } = require('./promise-safe');
const { DIALOG_MODES, UI_BUTTON_VARIANTS, THEME_MODES, SHADOW_MODES } = require('../../core/domain-enums');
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
  _SetSize,
  _ArrayIsArray,
  _ObjectCreate,
  _ObjectFreeze,
  _ObjectHasOwn,
  _Error,
  _String,
  _StringTrim,
  _StringToLowerCase,
  _NumberIsFinite,
  _Boolean,
  _DateNow,
  _MathMax,
  _MathMin,
  freezeNullDict,
  defineSafeDataProp,
  pushSafeOwn,
  getOwn,
  isTrustedUiEvent,
  readEventModifierSafe,
  readEventPropSafe,
  safePreventDefault,
  captureDomPrimordials,
  MODULE_DOM_PRIMORDIALS,
  captureSafeTimers,
  safeFormatErrorMessage,
  reportSafeWarn,
} = require('./primordials');

const MAX_TIMEOUT_MS = 2147483647;
const MAX_VISIBLE_TOASTS = 5;
const MAX_OPEN_DIALOGS = 5;

const TOAST_CSS = `
@keyframes ag-toast-in {
  from { opacity: 0; transform: translateY(8px) scale(0.98); }
  to { opacity: 1; transform: translateY(0) scale(1); }
}
.ag-toast-host {
  position: fixed;
  right: 16px;
  bottom: 16px;
  z-index: 2147483500;
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 240px;
  max-width: min(360px, calc(100vw - 32px));
  pointer-events: none;
  font-family: var(--ag-font, system-ui, -apple-system, sans-serif);
  -webkit-font-smoothing: antialiased;
}
.ag-toast {
  pointer-events: auto;
  min-width: 0;
  overflow: hidden;
  background: var(--ag-surface, #161b24);
  color: var(--ag-text, #f1f5f9);
  border: 1px solid var(--ag-border-strong, rgba(255, 255, 255, 0.14));
  border-radius: 11px;
  padding: 10px 12px;
  box-shadow: var(--ag-shadow, 0 16px 36px rgba(0, 0, 0, 0.52));
  backdrop-filter: blur(12px);
  -webkit-backdrop-filter: blur(12px);
  display: flex;
  flex-direction: column;
  gap: 5px;
  animation: ag-toast-in 160ms ease-out;
}
.ag-toast[data-variant="success"] { border-left: 3px solid var(--ag-success, #4ade80); }
.ag-toast[data-variant="warning"] { border-left: 3px solid var(--ag-warning, #fbbf24); }
.ag-toast[data-variant="error"] { border-left: 3px solid var(--ag-danger, #ef4444); }
.ag-toast[data-variant="info"] { border-left: 3px solid var(--ag-accent, #38bdf8); }
.ag-toast-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.ag-toast-head-left {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.ag-toast-head-right {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}
.ag-toast-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex-shrink: 0;
  background: var(--ag-accent, #38bdf8);
}
.ag-toast[data-variant="success"] .ag-toast-dot { background: var(--ag-success, #4ade80); }
.ag-toast[data-variant="warning"] .ag-toast-dot { background: var(--ag-warning, #fbbf24); }
.ag-toast[data-variant="error"] .ag-toast-dot { background: var(--ag-danger, #ef4444); }
.ag-toast-title {
  font-weight: 600;
  font-size: 12px;
  color: var(--ag-text, #f1f5f9);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ag-toast-badge {
  font-size: 10px;
  font-weight: 500;
  color: var(--ag-text-muted, #94a3b8);
  background: rgba(148, 163, 184, 0.12);
  border: 1px solid var(--ag-border, rgba(255, 255, 255, 0.09));
  border-radius: 999px;
  padding: 1px 6px;
  max-width: 150px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ag-toast-close {
  appearance: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: none;
  background: transparent;
  color: var(--ag-text-muted, #94a3b8);
  border-radius: 6px;
  width: 24px;
  height: 24px;
  min-width: 24px;
  min-height: 24px;
  padding: 0;
  font-size: 14px;
  line-height: 1;
  cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease;
}
.ag-toast-close:hover {
  background: var(--ag-surface-hover, rgba(255, 255, 255, 0.09));
  color: var(--ag-text, #f1f5f9);
}
.ag-toast-close:focus-visible {
  outline: 2px solid var(--ag-focus-ring-solid, #60a5fa);
  outline-offset: 1px;
}
.ag-toast-msg {
  font-size: 12.5px;
  line-height: 1.5;
  min-width: 0;
  word-break: keep-all;
  overflow-wrap: anywhere;
  color: var(--ag-text, #f1f5f9);
  padding-left: 13px;
}
.ag-toast-actions { display: flex; gap: 6px; justify-content: flex-end; margin-top: 3px; }
.ag-toast-btn {
  appearance: none;
  border: 1px solid var(--ag-border-strong, #64748b);
  background: var(--ag-surface-elevated, rgba(255, 255, 255, 0.06));
  color: var(--ag-text, #f1f5f9);
  border-radius: 7px;
  min-width: 24px;
  min-height: 24px;
  padding: 4px 10px;
  font-size: 11.5px;
  font-weight: 500;
  cursor: pointer;
  transition: background-color 120ms ease, border-color 120ms ease;
}
.ag-toast-btn:hover {
  background: var(--ag-surface-hover, rgba(255, 255, 255, 0.11));
}
.ag-toast-btn:focus-visible {
  outline: 2px solid var(--ag-focus-ring-solid, #60a5fa);
  outline-offset: 2px;
}
.ag-dialog-details {
  margin: 0;
  padding-left: 16px;
  font-size: 12px;
  color: var(--ag-text-muted, #94a3b8);
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.ag-dialog-code {
  margin: 0;
  padding: 9px 11px;
  border-radius: 8px;
  border: 1px solid var(--ag-border, rgba(255, 255, 255, 0.09));
  background: var(--ag-input-bg, rgba(9, 12, 18, 0.78));
  color: var(--ag-text, #f1f5f9);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11.5px;
  line-height: 1.45;
  overflow-x: auto;
  white-space: pre-wrap;
  word-break: break-all;
}
@media (prefers-reduced-motion: reduce) {
  .ag-toast { animation: none; }
  .ag-toast-close, .ag-toast-btn { transition: none; }
}
`;

const VARIANT_LABELS = freezeNullDict({
  info: freezeNullDict({ ko: '안내', en: 'Info' }),
  success: freezeNullDict({ ko: '완료', en: 'Success' }),
  warning: freezeNullDict({ ko: '주의', en: 'Warning' }),
  error: freezeNullDict({ ko: '오류', en: 'Error' }),
});

const DIALOG_STRINGS = freezeNullDict({
  notificationsLabel: freezeNullDict({ ko: '애드온 알림', en: 'Addon Notifications' }),
  close: freezeNullDict({ ko: '닫기', en: 'Close' }),
  confirmTitle: freezeNullDict({ ko: '확인', en: 'Confirm' }),
  promptTitle: freezeNullDict({ ko: '입력 필요', en: 'Input Required' }),
  cancel: freezeNullDict({ ko: '취소', en: 'Cancel' }),
  ok: freezeNullDict({ ko: '확인', en: 'OK' }),
});

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])';

/**
 * Creates and returns a configured toast and dialog manager instance.
 *
 * @param {Record<string, unknown>} doc
 * @param {Record<string, unknown>} win
 * @param {{ themeAndI18n?: unknown | null, extraNoTranslateAttributes?: unknown[], onPortalClaimChange?: unknown | null, onError?: Function | null }} [options]
 * @returns {Record<string, unknown>}
 */
function createToastAndDialogManager(doc, win, options) {
  const themeAndI18n = getOwn(options, 'themeAndI18n') || null;
  const rawExtraAttrs = getOwn(options, 'extraNoTranslateAttributes');
  const extraNoTranslateAttributes = _ArrayIsArray(rawExtraAttrs) ? rawExtraAttrs : [];
  const rawOnPortalClaim = getOwn(options, 'onPortalClaimChange');
  const onPortalClaimChange = typeof rawOnPortalClaim === 'function' ? rawOnPortalClaim : null;
  const rawOnError = getOwn(options, 'onError');
  const domPrims = MODULE_DOM_PRIMORDIALS.hasNativeDom ? MODULE_DOM_PRIMORDIALS : captureDomPrimordials(win);
  const onError = typeof rawOnError === 'function' ? rawOnError : null;
  let toastHostEl = null;
  let toastShadowRoot = null;
  let toastStyleEl = null;
  let toastListEl = null;
  let unsubToastTheme = null;
  const toastsByPlugin = new _Map(); // pluginId -> Set<{ dismiss }>
  const dialogsByPlugin = new _Map(); // pluginId -> Set<{ close }>
  const activeToastMeta = new _Map(); // toastId -> record
  const activeDialogMeta = new _Map(); // dialogId -> record
  const activeToastHandles = [];
  const timers = captureSafeTimers(win);
  const scheduleTimer = (fn, ms) => (timers.setTimeout ? timers.setTimeout(fn, ms) : null);
  const cancelTimer = (id) => {
    if (timers.clearTimeout) timers.clearTimeout(id);
  };
  let seq = 0;

  function localize(dict) {
    if (themeAndI18n && typeof themeAndI18n.t === 'function') {
      return themeAndI18n.t(dict.en, dict);
    }
    return dict.en;
  }

  function applyNoTranslate(el) {
    if (!el || typeof el.setAttribute !== 'function') return;
    el.setAttribute('translate', 'no');
    el.setAttribute('data-addon-host-no-translate', 'true');
    el.setAttribute('data-addon-host-ignore', 'true');
    for (let i = 0; i < extraNoTranslateAttributes.length; i += 1) {
      if (!_ObjectHasOwn(extraNoTranslateAttributes, i)) continue;
      el.setAttribute(extraNoTranslateAttributes[i], 'true');
    }
  }

  function updateToastThemeCss(mode) {
    if (!toastStyleEl) return;
    const effectiveMode = mode || (themeAndI18n ? themeAndI18n.getSnapshot().mode : THEME_MODES.DARK);
    const tokenCss = themeAndI18n ? themeAndI18n.buildTokenCss(effectiveMode) : '';
    toastStyleEl.textContent = `${tokenCss}\n${TOAST_CSS}`;
  }

  function ensureToastThemeSubscription() {
    if (unsubToastTheme || !themeAndI18n || typeof themeAndI18n.createThemeHandle !== 'function') return;
    try {
      const th = themeAndI18n.createThemeHandle();
      if (th && typeof th.onDidChange === 'function') {
        unsubToastTheme = th.onDidChange((snap) => {
          updateToastThemeCss(getOwn(snap, 'mode') || null);
        });
      }
    } catch (err) {
      reportSafeWarn('toast-manager:subscribeToastTheme', err);
    }
  }

  function ensureToastContainer() {
    if (toastListEl && toastHostEl && toastHostEl.isConnected !== false) return toastListEl;
    toastHostEl = doc.createElement('div');
    toastHostEl.setAttribute('data-addon-host-toast-root', '1');
    applyNoTranslate(toastHostEl);
    if (domPrims.hasNativeDom || typeof toastHostEl.attachShadow === 'function') {
      const srInit = _ObjectCreate(null);
      defineSafeDataProp(srInit, 'mode', SHADOW_MODES.CLOSED);
      toastShadowRoot = domPrims.hasNativeDom
        ? domPrims.attachShadow
          ? domPrims.attachShadow(toastHostEl, srInit)
          : null
        : toastHostEl.attachShadow(srInit);
      if (!toastShadowRoot) {
        toastHostEl = null;
        throw new _Error('ERR_RESTRICTED_SHADOW_ISOLATION_FAILED');
      }
      toastStyleEl = doc.createElement('style');
      updateToastThemeCss();
      ensureToastThemeSubscription();
      toastShadowRoot.appendChild(toastStyleEl);
      toastListEl = doc.createElement('div');
      toastListEl.className = 'ag-toast-host';
      toastListEl.setAttribute('role', 'region');
      toastListEl.setAttribute('aria-label', localize(DIALOG_STRINGS.notificationsLabel));
      toastShadowRoot.appendChild(toastListEl);
    } else {
      toastListEl = toastHostEl;
    }
    const parent = doc.body || doc.documentElement;
    if (parent && typeof parent.appendChild === 'function') {
      parent.appendChild(toastHostEl);
    }
    return toastListEl;
  }

  function showToast(pluginMeta, opts) {
    const ownerPluginId = _String(getOwn(pluginMeta, 'pluginId') || '');
    const ownerDisplayName = _String(getOwn(pluginMeta, 'displayName') || ownerPluginId);
    const spec = _ObjectCreate(null);
    if (typeof opts === 'string') {
      defineSafeDataProp(spec, 'message', opts);
    } else if (opts && typeof opts === 'object') {
      const rawVariant = getOwn(opts, 'variant');
      if (rawVariant !== undefined) defineSafeDataProp(spec, 'variant', rawVariant);
      const rawTitle = getOwn(opts, 'title');
      if (rawTitle !== undefined) defineSafeDataProp(spec, 'title', rawTitle);
      const rawMsg = getOwn(opts, 'message');
      if (rawMsg !== undefined) defineSafeDataProp(spec, 'message', rawMsg);
      const rawDur = getOwn(opts, 'durationMs');
      if (rawDur !== undefined) defineSafeDataProp(spec, 'durationMs', rawDur);
      const rawAct = getOwn(opts, 'action');
      if (rawAct && typeof rawAct === 'object') {
        const actSnap = _ObjectCreate(null);
        defineSafeDataProp(actSnap, 'label', getOwn(rawAct, 'label'));
        defineSafeDataProp(actSnap, 'onClick', getOwn(rawAct, 'onClick'));
        defineSafeDataProp(spec, 'action', actSnap);
      }
    }
    const list = ensureToastContainer();
    const id = `toast-${++seq}`;
    const variant = typeof spec.variant === 'string' && _ObjectHasOwn(VARIANT_LABELS, spec.variant) ? spec.variant : 'info';

    const card = doc.createElement('div');
    card.className = 'ag-toast';
    card.setAttribute('role', variant === 'error' ? 'alert' : 'status');
    card.setAttribute('aria-live', variant === 'error' ? 'assertive' : 'polite');
    card.setAttribute('data-variant', variant);
    card.setAttribute('data-addon-host-owner', ownerPluginId);
    card.setAttribute('data-toast-id', id);

    const resolveDefaultToastTitle = (v) => {
      const dict = _ObjectHasOwn(VARIANT_LABELS, v) ? VARIANT_LABELS[v] : VARIANT_LABELS.info;
      if (themeAndI18n && typeof themeAndI18n.t === 'function') {
        return themeAndI18n.t(dict.en, dict);
      }
      return dict.en;
    };

    const top = doc.createElement('div');
    top.className = 'ag-toast-top';

    const headLeft = doc.createElement('div');
    headLeft.className = 'ag-toast-head-left';
    const dotEl = doc.createElement('span');
    dotEl.className = 'ag-toast-dot';
    dotEl.setAttribute('aria-hidden', 'true');
    const titleEl = doc.createElement('span');
    titleEl.className = 'ag-toast-title';
    const resolvedTitleText = _String(spec.title || resolveDefaultToastTitle(variant));
    titleEl.textContent = resolvedTitleText;
    titleEl.setAttribute('title', resolvedTitleText);
    headLeft.appendChild(dotEl);
    headLeft.appendChild(titleEl);

    let timer = null;
    let dismissed = false;
    let remainingMs = 0;
    let timerStartedAt = 0;
    let paused = false;
    const dismiss = () => {
      if (dismissed) return;
      dismissed = true;
      if (timer) {
        cancelTimer(timer);
        timer = null;
      }
      try {
        if (card.parentNode && typeof card.parentNode.removeChild === 'function') {
          card.parentNode.removeChild(card);
        }
      } catch (removeErr) {
        reportSafeWarn(`toast-manager:removeCard:${ownerPluginId}`, removeErr);
      } finally {
        _MapDelete(activeToastMeta, id);
        if (toastMetaRec) {
          toastMetaRec.card = null;
          toastMetaRec.closeBtn = null;
          toastMetaRec.actBtn = null;
          toastMetaRec.titleEl = null;
          toastMetaRec.msgEl = null;
          toastMetaRec = null;
        }
        for (let i = activeToastHandles.length - 1; i >= 0; i -= 1) {
          if (activeToastHandles[i] === handle) {
            for (let j = i; j < activeToastHandles.length - 1; j += 1) {
              defineSafeDataProp(activeToastHandles, j, activeToastHandles[j + 1]);
            }
            activeToastHandles.length -= 1;
            break;
          }
        }
        const set = _MapGet(toastsByPlugin, ownerPluginId);
        if (set) _SetDelete(set, handle);
      }
    };

    const headRight = doc.createElement('div');
    headRight.className = 'ag-toast-head-right';
    const badgeEl = doc.createElement('span');
    badgeEl.className = 'ag-toast-badge';
    badgeEl.setAttribute('data-addon-host-attribution', '1');
    badgeEl.textContent = `Addon: ${ownerDisplayName}`;
    const closeBtn = doc.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'ag-toast-close';
    closeBtn.setAttribute('aria-label', localize(DIALOG_STRINGS.close));
    closeBtn.textContent = '×';
    closeBtn.addEventListener('click', (ev) => {
      if (!isTrustedUiEvent(ev, closeBtn, domPrims)) return;
      dismiss();
    });
    headRight.appendChild(badgeEl);
    headRight.appendChild(closeBtn);

    top.appendChild(headLeft);
    top.appendChild(headRight);
    card.appendChild(top);

    const msgEl = doc.createElement('div');
    msgEl.className = 'ag-toast-msg';
    msgEl.textContent = _String(spec.message || '');
    card.appendChild(msgEl);

    let actBtnRef = null;
    if (spec.action && typeof spec.action.label === 'string' && typeof spec.action.onClick === 'function') {
      const actionsRow = doc.createElement('div');
      actionsRow.className = 'ag-toast-actions';
      const actBtn = doc.createElement('button');
      actBtnRef = actBtn;
      actBtn.type = 'button';
      actBtn.className = 'ag-toast-btn';
      actBtn.textContent = spec.action.label;
      actBtn.addEventListener('click', (ev) => {
        if (dismissed || !isTrustedUiEvent(ev, actBtn, domPrims)) return;
        dismiss();
        try {
          spec.action.onClick();
        } catch (err) {
          if (typeof onError === 'function') {
            try {
              onError(ownerPluginId, `toast_action_failed: ${safeFormatErrorMessage(err)}`);
            } catch (reportErr) {
              reportSafeWarn('toast-manager:onErrorCallback', reportErr);
            }
          } else {
            reportSafeWarn(`toast-manager:toastAction:${ownerPluginId}`, err);
          }
        }
      });
      actionsRow.appendChild(actBtn);
      card.appendChild(actionsRow);
    }

    list.appendChild(card);

    const rawDuration = spec.durationMs;
    let durationMs = 4000;
    if (typeof rawDuration === 'number' && _NumberIsFinite(rawDuration) && rawDuration >= 0) {
      durationMs = rawDuration === 0 ? 0 : _MathMin(MAX_TIMEOUT_MS, rawDuration);
    }
    remainingMs = durationMs;
    const startAutoDismiss = () => {
      if (dismissed || paused || remainingMs <= 0) return;
      if (timer) cancelTimer(timer);
      timerStartedAt = _DateNow();
      timer = scheduleTimer(dismiss, remainingMs);
    };
    const pauseAutoDismiss = () => {
      if (dismissed || paused || remainingMs <= 0) return;
      paused = true;
      if (timer) {
        cancelTimer(timer);
        timer = null;
        const elapsed = _MathMax(0, _DateNow() - timerStartedAt);
        remainingMs = _MathMax(50, remainingMs - elapsed);
      }
    };
    const resumeAutoDismiss = () => {
      if (dismissed || !paused) return;
      paused = false;
      startAutoDismiss();
    };
    if (durationMs > 0) {
      startAutoDismiss();
      if (typeof card.addEventListener === 'function') {
        card.addEventListener('mouseenter', pauseAutoDismiss);
        card.addEventListener('mouseleave', resumeAutoDismiss);
        card.addEventListener('focusin', pauseAutoDismiss);
        card.addEventListener('focusout', resumeAutoDismiss);
      }
    }

    const handle = _ObjectFreeze({ id, dismiss });
    let toastMetaRec = {
      id,
      pluginId: ownerPluginId,
      variant,
      title: resolvedTitleText,
      message: _String(spec.message || ''),
      role: variant === 'error' ? 'alert' : 'status',
      ariaLive: variant === 'error' ? 'assertive' : 'polite',
      attributionText: `Addon: ${ownerDisplayName}`,
      durationMs,
      getPaused: () => paused,
      hasAction: _Boolean(actBtnRef),
      actionLabel: actBtnRef ? _String(spec.action.label) : null,
      card,
      closeBtn,
      actBtn: actBtnRef,
      titleEl,
      msgEl,
    };
    _MapSet(activeToastMeta, id, toastMetaRec);
    let set = _MapGet(toastsByPlugin, ownerPluginId);
    if (!set) {
      set = new _Set();
      _MapSet(toastsByPlugin, ownerPluginId, set);
    }
    _SetAdd(set, handle);
    pushSafeOwn(activeToastHandles, handle);
    while (activeToastHandles.length > MAX_VISIBLE_TOASTS) {
      const prevLen = activeToastHandles.length;
      const oldest = activeToastHandles[0];
      if (oldest && typeof oldest.dismiss === 'function') {
        try {
          oldest.dismiss();
        } catch (evictErr) {
          reportSafeWarn('toast-manager:evictToast', evictErr);
        }
      }
      if (activeToastHandles.length >= prevLen) {
        for (let j = 0; j < activeToastHandles.length - 1; j += 1) {
          defineSafeDataProp(activeToastHandles, j, activeToastHandles[j + 1]);
        }
        activeToastHandles.length -= 1;
      }
    }
    return handle;
  }

  function countOpenDialogs() {
    let total = 0;
    _MapForEach(dialogsByPlugin, (dSet) => {
      total += _SetSize(dSet);
    });
    return total;
  }

  function openSimpleDialog(pluginMeta, mode, rawOpts) {
    if (countOpenDialogs() >= MAX_OPEN_DIALOGS) {
      return new _Promise((resolve) => resolve(mode === DIALOG_MODES.PROMPT ? null : false));
    }
    const ownerPluginId = _String(getOwn(pluginMeta, 'pluginId') || '');
    const ownerDisplayName = _String(getOwn(pluginMeta, 'displayName') || ownerPluginId);
    const opts = _ObjectCreate(null);
    if (typeof rawOpts === 'string') {
      defineSafeDataProp(opts, 'message', rawOpts);
    } else if (rawOpts && typeof rawOpts === 'object') {
      const dlgKeys = ['title', 'message', 'details', 'codeBlock', 'inputType', 'defaultValue', 'placeholder', 'cancelLabel', 'confirmLabel', 'destructive', 'variant'];
      for (let i = 0; i < dlgKeys.length; i += 1) {
        const dk = dlgKeys[i];
        const dv = getOwn(rawOpts, dk);
        if (dv !== undefined) defineSafeDataProp(opts, dk, dv);
      }
    }
    return new _Promise((resolve) => {
      const prevFocus = doc.activeElement || null;
      const defaultTitle =
        mode === DIALOG_MODES.PROMPT ? localize(DIALOG_STRINGS.promptTitle) : localize(DIALOG_STRINGS.confirmTitle);
      const resolvedTitle = _String(opts.title || defaultTitle);
      const isDangerDialog = opts.destructive === true || opts.variant === UI_BUTTON_VARIANTS.DANGER;
      const dialogId = `dialog-${++seq}`;
      const dlg = doc.createElement('dialog');
      dlg.setAttribute('data-addon-host-modal-dialog', '1');
      dlg.setAttribute('data-addon-host-owner', ownerPluginId);
      dlg.setAttribute('data-ag-dialog-id', dialogId);
      dlg.setAttribute('role', isDangerDialog ? 'alertdialog' : 'dialog');
      dlg.setAttribute('aria-modal', 'true');
      dlg.setAttribute('aria-label', resolvedTitle);
      applyNoTranslate(dlg);
      if (dlg.style) {
        dlg.style.position = 'fixed';
        dlg.style.inset = '0';
        dlg.style.margin = 'auto';
        dlg.style.padding = '0';
        dlg.style.border = 'none';
        dlg.style.background = 'transparent';
        dlg.style.maxWidth = 'min(420px, calc(100vw - 24px))';
        dlg.style.zIndex = '2147483400';
      }

      const wrap = doc.createElement('div');
      dlg.appendChild(wrap);
      let sr = wrap;
      if (domPrims.hasNativeDom || typeof wrap.attachShadow === 'function') {
        const dlgSrInit = _ObjectCreate(null);
        defineSafeDataProp(dlgSrInit, 'mode', SHADOW_MODES.CLOSED);
        sr = domPrims.hasNativeDom
          ? domPrims.attachShadow
            ? domPrims.attachShadow(wrap, dlgSrInit)
            : null
          : wrap.attachShadow(dlgSrInit);
        if (!sr) {
          throw new _Error('ERR_RESTRICTED_SHADOW_ISOLATION_FAILED');
        }
      }
      const tokenCss = themeAndI18n ? themeAndI18n.buildTokenCss(themeAndI18n.getSnapshot().mode) : '';

      let settled = false;
      let unsubDialogTheme = null;
      seq += 1;
      const claimId = `v3:dialog:${ownerPluginId}:${seq}`;
      const notifyPortalClaim = (active) => {
        if (typeof onPortalClaimChange === 'function') {
          try {
            onPortalClaimChange(claimId, active);
          } catch (err) {
            reportSafeWarn('toast-manager:onPortalClaimChange', err);
          }
        }
      };
      const finish = (value) => {
        if (settled) return;
        settled = true;
        if (typeof unsubDialogTheme === 'function') {
          try {
            unsubDialogTheme();
          } catch (err) {
            reportSafeWarn('toast-manager:unsubDialogTheme', err);
          }
          unsubDialogTheme = null;
        }
        notifyPortalClaim(false);
        const set = _MapGet(dialogsByPlugin, ownerPluginId);
        if (set) _SetDelete(set, tracker);
        try {
          if (typeof dlg.close === 'function' && dlg.open) dlg.close();
        } catch (err) {
          reportSafeWarn('toast-manager:dialogClose', err);
        }
        try {
          if (dlg.parentNode && typeof dlg.parentNode.removeChild === 'function') {
            dlg.parentNode.removeChild(dlg);
          }
        } catch (err) {
          reportSafeWarn('toast-manager:removeDialog', err);
        } finally {
          if (prevFocus && typeof prevFocus.focus === 'function') {
            try {
              prevFocus.focus();
            } catch (err) {
              reportSafeWarn('toast-manager:restoreFocus', err);
            }
          }
          _MapDelete(activeDialogMeta, dialogId);
          if (dialogMetaRec) {
            dialogMetaRec.confirmBtn = null;
            dialogMetaRec.cancelBtn = null;
            dialogMetaRec.inputEl = null;
            dialogMetaRec.sr = null;
            dialogMetaRec = null;
          }
          resolve(value);
        }
      };

      const chrome = buildOverlayChrome(doc, sr, {
        title: resolvedTitle,
        displayName: ownerDisplayName,
        tokenCss,
        closable: true,
        closeLabel: localize(DIALOG_STRINGS.close),
        onClose: () => finish(mode === DIALOG_MODES.PROMPT ? null : false),
      });
      const { body } = chrome;

      if (chrome && chrome.styleEl && themeAndI18n && typeof themeAndI18n.createThemeHandle === 'function') {
        try {
          const th = themeAndI18n.createThemeHandle();
          if (th && typeof th.onDidChange === 'function') {
            unsubDialogTheme = th.onDidChange((snap) => {
              if (settled || !chrome.styleEl) return;
              const snapMode = getOwn(snap, 'mode');
              const nextTokenCss = themeAndI18n.buildTokenCss(snapMode || themeAndI18n.getSnapshot().mode);
              if (typeof chrome.updateTokenCss === 'function') {
                chrome.updateTokenCss(nextTokenCss);
              }
            });
          }
        } catch (err) {
          reportSafeWarn('toast-manager:subscribeDialogTheme', err);
        }
      }

      if (opts.message) {
        const msg = doc.createElement('p');
        msg.className = 'ag-text';
        msg.textContent = _String(opts.message);
        body.appendChild(msg);
      }

      if (mode === DIALOG_MODES.CONFIRM && opts.details !== undefined && opts.details !== null) {
        const detailItems = _ArrayIsArray(opts.details) ? opts.details : [_String(opts.details)];
        const filtered = [];
        for (let i = 0; i < detailItems.length; i += 1) {
          if (!_ObjectHasOwn(detailItems, i)) continue;
          const item = _StringTrim(_String(detailItems[i] || ''));
          if (item) pushSafeOwn(filtered, item);
        }
        if (filtered.length > 0) {
          const list = doc.createElement('ul');
          list.className = 'ag-dialog-details';
          for (let i = 0; i < filtered.length; i += 1) {
            const li = doc.createElement('li');
            li.textContent = filtered[i];
            list.appendChild(li);
          }
          body.appendChild(list);
        }
      }

      if (mode === DIALOG_MODES.CONFIRM && typeof opts.codeBlock === 'string' && opts.codeBlock) {
        const pre = doc.createElement('pre');
        pre.className = 'ag-dialog-code';
        const code = doc.createElement('code');
        code.textContent = opts.codeBlock;
        pre.appendChild(code);
        body.appendChild(pre);
      }

      let inputEl = null;
      if (mode === DIALOG_MODES.PROMPT) {
        inputEl = doc.createElement('input');
        const normalizedPromptType =
          typeof opts.inputType === 'string' && _StringToLowerCase(_StringTrim(opts.inputType)) === 'password'
            ? 'password'
            : 'text';
        inputEl.type = normalizedPromptType;
        inputEl.className = 'ag-input';
        inputEl.setAttribute('aria-label', resolvedTitle);
        inputEl.setAttribute('spellcheck', 'false');
        inputEl.value = opts.defaultValue !== undefined && opts.defaultValue !== null ? _String(opts.defaultValue) : '';
        if (opts.placeholder) inputEl.setAttribute('placeholder', _String(opts.placeholder));
        let isPromptComposing = false;
        let promptCompositionEndAt = 0;
        inputEl.addEventListener('compositionstart', () => {
          isPromptComposing = true;
        });
        inputEl.addEventListener('compositionend', () => {
          isPromptComposing = false;
          promptCompositionEndAt = _DateNow();
        });
        inputEl.addEventListener('keydown', (ev) => {
          const evKey = readEventPropSafe(ev, 'key', domPrims.keyKeyGet);
          if (evKey !== 'Enter') return;
          const evComposing = readEventPropSafe(ev, 'isComposing', domPrims.keyIsComposingGet, false) === true;
          const evKeyCode = readEventPropSafe(ev, 'keyCode', domPrims.keyKeyCodeGet, 0);
          if (
            isPromptComposing ||
            evComposing ||
            evKeyCode === 229 ||
            _DateNow() - promptCompositionEndAt < 50 ||
            !isTrustedUiEvent(ev, inputEl, domPrims)
          ) {
            return;
          }
          finish(inputEl.value);
        });
        body.appendChild(inputEl);
      }

      const btnRow = doc.createElement('div');
      btnRow.className = 'ag-row';
      if (btnRow.style) btnRow.style.justifyContent = 'flex-end';

      const cancelBtn = doc.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'ag-btn';
      cancelBtn.setAttribute('data-ag-dialog-cancel', '1');
      cancelBtn.textContent = _String(opts.cancelLabel || localize(DIALOG_STRINGS.cancel));
      cancelBtn.addEventListener('click', (ev) => {
        if (!isTrustedUiEvent(ev, cancelBtn, domPrims)) return;
        finish(mode === DIALOG_MODES.PROMPT ? null : false);
      });

      const confirmBtn = doc.createElement('button');
      confirmBtn.type = 'button';
      confirmBtn.className = 'ag-btn';
      confirmBtn.setAttribute('data-ag-dialog-confirm', '1');
      let confirmVariant = UI_BUTTON_VARIANTS.PRIMARY;
      if (opts.destructive || opts.variant === UI_BUTTON_VARIANTS.DANGER) {
        confirmVariant = UI_BUTTON_VARIANTS.DANGER;
      } else if (opts.variant === UI_BUTTON_VARIANTS.WARNING) {
        confirmVariant = UI_BUTTON_VARIANTS.WARNING;
      }
      confirmBtn.setAttribute('data-variant', confirmVariant);
      confirmBtn.textContent = _String(opts.confirmLabel || localize(DIALOG_STRINGS.ok));
      confirmBtn.addEventListener('click', (ev) => {
        if (!isTrustedUiEvent(ev, confirmBtn, domPrims)) return;
        const promptValue = inputEl ? inputEl.value : '';
        finish(mode === DIALOG_MODES.PROMPT ? promptValue : true);
      });

      btnRow.appendChild(cancelBtn);
      btnRow.appendChild(confirmBtn);
      body.appendChild(btnRow);

      if (typeof dlg.addEventListener === 'function') {
        dlg.addEventListener('cancel', (ev) => {
          safePreventDefault(ev, domPrims);
          if (!isTrustedUiEvent(ev, dlg, domPrims)) return;
          finish(mode === DIALOG_MODES.PROMPT ? null : false);
        });
        dlg.addEventListener('close', () => {
          if (dlg.open === true) return;
          finish(mode === DIALOG_MODES.PROMPT ? null : false);
        });
        dlg.addEventListener('keydown', (ev) => {
          const evKey = readEventPropSafe(ev, 'key', domPrims.keyKeyGet);
          if (evKey !== 'Tab' || typeof sr.querySelectorAll !== 'function') return;
          const focusables = sr.querySelectorAll(FOCUSABLE_SELECTOR);
          if (!focusables || focusables.length === 0) return;
          const first = focusables[0];
          const last = focusables[focusables.length - 1];
          const active = sr.activeElement || doc.activeElement;
          const shiftKey = readEventModifierSafe(ev, 'shiftKey', domPrims.keyShiftKeyGet);
          if (shiftKey && active === first) {
            safePreventDefault(ev, domPrims);
            if (typeof last.focus === 'function') last.focus();
          } else if (!shiftKey && active === last) {
            safePreventDefault(ev, domPrims);
            if (typeof first.focus === 'function') first.focus();
          }
        });
      }

      const detailsSnap = [];
      if (mode === DIALOG_MODES.CONFIRM && opts.details !== undefined && opts.details !== null) {
        const detailItems = _ArrayIsArray(opts.details) ? opts.details : [_String(opts.details)];
        for (let i = 0; i < detailItems.length; i += 1) {
          if (!_ObjectHasOwn(detailItems, i)) continue;
          const item = _StringTrim(_String(detailItems[i] || ''));
          if (item) pushSafeOwn(detailsSnap, item);
        }
      }
      const isPasswordPrompt = mode === DIALOG_MODES.PROMPT && inputEl && inputEl.type === 'password';
      let dialogMetaRec = {
        id: dialogId,
        pluginId: ownerPluginId,
        mode: mode === DIALOG_MODES.PROMPT ? 'prompt' : 'confirm',
        role: isDangerDialog ? 'alertdialog' : 'dialog',
        title: resolvedTitle,
        message: _String(opts.message || ''),
        details: _ObjectFreeze(detailsSnap),
        codeBlock: mode === DIALOG_MODES.CONFIRM && typeof opts.codeBlock === 'string' && opts.codeBlock ? opts.codeBlock : null,
        confirmVariant,
        destructive: _Boolean(opts.destructive === true),
        confirmLabel: _String(opts.confirmLabel || localize(DIALOG_STRINGS.ok)),
        cancelLabel: _String(opts.cancelLabel || localize(DIALOG_STRINGS.cancel)),
        inputType: mode === DIALOG_MODES.PROMPT ? (isPasswordPrompt ? 'password' : 'text') : null,
        defaultValue:
          mode === DIALOG_MODES.PROMPT && !isPasswordPrompt
            ? _String(opts.defaultValue !== undefined && opts.defaultValue !== null ? opts.defaultValue : '')
            : null,
        placeholder: mode === DIALOG_MODES.PROMPT && opts.placeholder ? _String(opts.placeholder) : null,
        confirmBtn,
        cancelBtn,
        inputEl,
        sr,
      };
      _MapSet(activeDialogMeta, dialogId, dialogMetaRec);
      const tracker = { close: () => finish(mode === DIALOG_MODES.PROMPT ? null : false) };
      let set = _MapGet(dialogsByPlugin, ownerPluginId);
      if (!set) {
        set = new _Set();
        _MapSet(dialogsByPlugin, ownerPluginId, set);
      }
      _SetAdd(set, tracker);

      const parent = doc.body || doc.documentElement;
      if (parent && typeof parent.appendChild === 'function') {
        parent.appendChild(dlg);
      }
      notifyPortalClaim(true);
      if (typeof dlg.showModal === 'function') {
        try {
          dlg.showModal();
        } catch (err) {
          reportSafeWarn('toast-manager:showModal', err);
        }
      }
      const focusTarget =
        inputEl || (opts.destructive === true || opts.variant === UI_BUTTON_VARIANTS.DANGER ? cancelBtn : confirmBtn);
      if (focusTarget && typeof focusTarget.focus === 'function') {
        try {
          focusTarget.focus();
        } catch (err) {
          reportSafeWarn('toast-manager:initialFocus', err);
        }
      }
    });
  }

  function confirm(pluginMeta, opts) {
    return hardenReturnedPromise(
      openSimpleDialog(pluginMeta, DIALOG_MODES.CONFIRM, opts)
    );
  }

  function prompt(pluginMeta, opts) {
    return hardenReturnedPromise(
      openSimpleDialog(pluginMeta, DIALOG_MODES.PROMPT, opts)
    );
  }

  function disposePlugin(pluginId) {
    const tSet = _MapGet(toastsByPlugin, pluginId);
    if (tSet) {
      const toasts = [];
      _SetForEach(tSet, (h) => { pushSafeOwn(toasts, h); });
      for (let i = 0; i < toasts.length; i += 1) {
        try {
          toasts[i].dismiss();
        } catch (err) {
          reportSafeWarn(`toast-manager:disposePlugin:toast:${pluginId}`, err);
        }
      }
      _MapDelete(toastsByPlugin, pluginId);
    }
    const dSet = _MapGet(dialogsByPlugin, pluginId);
    if (dSet) {
      const dialogs = [];
      _SetForEach(dSet, (d) => { pushSafeOwn(dialogs, d); });
      for (let i = 0; i < dialogs.length; i += 1) {
        try {
          dialogs[i].close();
        } catch (err) {
          reportSafeWarn(`toast-manager:disposePlugin:dialog:${pluginId}`, err);
        }
      }
      _MapDelete(dialogsByPlugin, pluginId);
    }
  }

  function dispose() {
    const toastPluginIds = [];
    _MapForEach(toastsByPlugin, (_v, pluginId) => { pushSafeOwn(toastPluginIds, pluginId); });
    for (let i = 0; i < toastPluginIds.length; i += 1) {
      disposePlugin(toastPluginIds[i]);
    }
    const dialogPluginIds = [];
    _MapForEach(dialogsByPlugin, (_v, pluginId) => { pushSafeOwn(dialogPluginIds, pluginId); });
    for (let i = 0; i < dialogPluginIds.length; i += 1) {
      disposePlugin(dialogPluginIds[i]);
    }
    if (typeof unsubToastTheme === 'function') {
      try {
        unsubToastTheme();
      } catch (err) {
        reportSafeWarn('toast-manager:disposeToastTheme', err);
      }
      unsubToastTheme = null;
    }
    if (toastHostEl && toastHostEl.parentNode) {
      try {
        toastHostEl.parentNode.removeChild(toastHostEl);
      } catch (err) {
        reportSafeWarn('toast-manager:disposeToastHost', err);
      }
    }
    toastHostEl = null;
    toastShadowRoot = null;
    toastStyleEl = null;
    toastListEl = null;
  }

  function listToastSnapshots(filter) {
    const fPluginId = filter && typeof filter === 'object' ? getOwn(filter, 'pluginId') : undefined;
    const fVariant = filter && typeof filter === 'object' ? getOwn(filter, 'variant') : undefined;
    const out = [];
    _MapForEach(activeToastMeta, (rec) => {
      if (typeof fPluginId === 'string' && fPluginId && rec.pluginId !== fPluginId) return;
      if (typeof fVariant === 'string' && fVariant && rec.variant !== fVariant) return;
      pushSafeOwn(out, _ObjectFreeze({
        id: rec.id,
        pluginId: rec.pluginId,
        variant: rec.variant,
        title: rec.title,
        message: rec.message,
        role: rec.role,
        ariaLive: rec.ariaLive,
        attributionText: rec.attributionText,
        durationMs: rec.durationMs,
        paused: _Boolean(rec.getPaused()),
        hasAction: rec.hasAction,
        actionLabel: rec.actionLabel,
      }));
    });
    return _ObjectFreeze(out);
  }

  function listDialogSnapshots(filter) {
    const fPluginId = filter && typeof filter === 'object' ? getOwn(filter, 'pluginId') : undefined;
    const fMode = filter && typeof filter === 'object' ? getOwn(filter, 'mode') : undefined;
    const out = [];
    _MapForEach(activeDialogMeta, (rec) => {
      if (typeof fPluginId === 'string' && fPluginId && rec.pluginId !== fPluginId) return;
      if (typeof fMode === 'string' && fMode && rec.mode !== fMode) return;
      const active = (rec.sr && rec.sr.activeElement) || doc.activeElement || null;
      let focusedControl = 'other';
      if (active && active === rec.confirmBtn) focusedControl = 'confirm';
      else if (active && active === rec.cancelBtn) focusedControl = 'cancel';
      else if (active && active === rec.inputEl) focusedControl = 'input';
      const maskValue = rec.mode !== 'prompt' || rec.inputType === 'password';
      pushSafeOwn(out, _ObjectFreeze({
        id: rec.id,
        pluginId: rec.pluginId,
        mode: rec.mode,
        role: rec.role,
        title: rec.title,
        message: rec.message,
        details: rec.details,
        codeBlock: rec.codeBlock,
        confirmVariant: rec.confirmVariant,
        destructive: rec.destructive,
        confirmLabel: rec.confirmLabel,
        cancelLabel: rec.cancelLabel,
        inputType: rec.inputType,
        defaultValue: rec.defaultValue,
        value: maskValue ? null : _String(rec.inputEl ? rec.inputEl.value : ''),
        placeholder: rec.placeholder,
        focusedControl,
      }));
    });
    return _ObjectFreeze(out);
  }

  function getToastViewportBox(toastId, kind) {
    const rec = _MapGet(activeToastMeta, toastId);
    if (!rec) return null;
    if (kind === 'toast-close') return readElementViewportBox(rec.closeBtn);
    if (kind === 'toast-action') return readElementViewportBox(rec.actBtn);
    return null;
  }

  function getDialogViewportBox(dialogId, kind) {
    const rec = _MapGet(activeDialogMeta, dialogId);
    if (!rec) return null;
    if (kind === 'dialog-confirm') return readElementViewportBox(rec.confirmBtn);
    if (kind === 'dialog-cancel') return readElementViewportBox(rec.cancelBtn);
    if (kind === 'dialog-input') return readElementViewportBox(rec.inputEl);
    return null;
  }

  function getClosedShadowRoots() {
    const roots = [];
    if (toastShadowRoot) pushSafeOwn(roots, toastShadowRoot);
    _MapForEach(activeDialogMeta, (rec) => {
      if (rec && rec.sr) pushSafeOwn(roots, rec.sr);
    });
    return _ObjectFreeze(roots);
  }

  return _ObjectFreeze({
    showToast,
    confirm,
    prompt,
    listToastSnapshots,
    listDialogSnapshots,
    getToastViewportBox,
    getDialogViewportBox,
    getClosedShadowRoots,
    disposePlugin,
    dispose,
  });
}

module.exports = {
  createToastAndDialogManager,
};
