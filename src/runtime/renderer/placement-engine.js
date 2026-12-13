'use strict';

/**
 * Vendor-neutral Overlay Placement Engine for Tier-2 UI (v3.0.0 — SOLID #0).
 *
 * Computes deterministic, viewport-safe coordinates from a plugin's declarative
 * `PlacementSpec`:
 * - `zone`: `'anchor' | 'surface-center' | 'corner' | 'sheet' | 'drawer'`
 * - Flip on primary axis when overflowing viewport (`bottom` <-> `top`, `right` <-> `left`)
 * - Shift clamping on cross axis within safe viewport insets
 * - Automatic mobile bottom-sheet switch when `viewport.width <= mobileBreakpointPx` (default 640)
 * - Live `resize` + `scroll` repositioning with deterministic disposer cleanup.
 */

const { PLACEMENT_ZONES, PLACEMENT_SIDES } = require('../../core/domain-enums');
const {
  _Set,
  _SetAdd,
  _SetHas,
  _ArrayIsArray,
  _ObjectFreeze,
  _ObjectHasOwn,
  _StringTrim,
  _StringToLowerCase,
  _StringSplit,
  _StringIncludes,
  _NumberIsFinite,
  _MathMax,
  _MathMin,
  _MathRound,
  _MathFloor,
  _MathAbs,
} = require('./primordials');
const _MathCeil = Math.ceil;
const _NativeResizeObserver =
  typeof globalThis !== 'undefined' && typeof globalThis.ResizeObserver === 'function'
    ? globalThis.ResizeObserver
    : null;
function resolveResizeObserver(win) {
  if (win && win !== globalThis && typeof win.ResizeObserver === 'function') return win.ResizeObserver;
  return _NativeResizeObserver || (win && typeof win.ResizeObserver === 'function' ? win.ResizeObserver : null);
}

const DEFAULT_OFFSET_PX = 8;
const DEFAULT_VIEWPORT_MARGIN_PX = 8;
const DEFAULT_MOBILE_BREAKPOINT_PX = 640;
const VALID_PLACEMENT_SIDES = (() => {
  const s = new _Set();
  _SetAdd(s, PLACEMENT_SIDES.TOP);
  _SetAdd(s, PLACEMENT_SIDES.BOTTOM);
  _SetAdd(s, PLACEMENT_SIDES.LEFT);
  _SetAdd(s, PLACEMENT_SIDES.RIGHT);
  return s;
})();
const VALID_ALIGNS = (() => {
  const s = new _Set();
  _SetAdd(s, 'start');
  _SetAdd(s, 'center');
  _SetAdd(s, 'end');
  return s;
})();

function toFiniteNumber(value, fallback) {
  const n = Number(value);
  return _NumberIsFinite(n) ? n : fallback;
}

function clamp(val, min, max) {
  if (max < min) return min;
  return _MathMax(min, _MathMin(max, val));
}

function parsePrefer(rawPrefer) {
  const raw = typeof rawPrefer === 'string' ? _StringToLowerCase(_StringTrim(rawPrefer)) : 'bottom-start';
  const parts = _StringSplit(raw, '-');
  const sideRaw = parts[0];
  const alignRaw = parts[1];
  const side = _SetHas(VALID_PLACEMENT_SIDES, sideRaw) ? sideRaw : PLACEMENT_SIDES.BOTTOM;
  const align = _SetHas(VALID_ALIGNS, alignRaw) ? alignRaw : 'start';
  return { side, align };
}

function computeAnchoredPosition({ anchorRect, boxWidth, boxHeight, bounds, prefer, offset, margin }) {
  const { side, align } = parsePrefer(prefer);
  const minLeft = bounds.left + margin;
  const maxLeft = Math.max(minLeft, bounds.right - margin - boxWidth);
  const minTop = bounds.top + margin;
  const maxTop = Math.max(minTop, bounds.bottom - margin - boxHeight);

  let resolvedSide = side;
  let flipped = false;

  const spaceTop = anchorRect.top - (bounds.top + margin);
  const spaceBottom = bounds.bottom - margin - anchorRect.bottom;
  const spaceLeft = anchorRect.left - (bounds.left + margin);
  const spaceRight = bounds.right - margin - anchorRect.right;

  if (side === PLACEMENT_SIDES.BOTTOM && spaceBottom < boxHeight + offset && spaceTop > spaceBottom) {
    resolvedSide = PLACEMENT_SIDES.TOP;
    flipped = true;
  } else if (side === PLACEMENT_SIDES.TOP && spaceTop < boxHeight + offset && spaceBottom > spaceTop) {
    resolvedSide = PLACEMENT_SIDES.BOTTOM;
    flipped = true;
  } else if (side === PLACEMENT_SIDES.RIGHT && spaceRight < boxWidth + offset && spaceLeft > spaceRight) {
    resolvedSide = PLACEMENT_SIDES.LEFT;
    flipped = true;
  } else if (side === PLACEMENT_SIDES.LEFT && spaceLeft < boxWidth + offset && spaceRight > spaceLeft) {
    resolvedSide = PLACEMENT_SIDES.RIGHT;
    flipped = true;
  }

  let rawLeft = minLeft;
  let rawTop = minTop;

  if (resolvedSide === PLACEMENT_SIDES.BOTTOM || resolvedSide === PLACEMENT_SIDES.TOP) {
    rawTop = resolvedSide === PLACEMENT_SIDES.BOTTOM ? anchorRect.bottom + offset : anchorRect.top - offset - boxHeight;
    if (align === 'end') {
      rawLeft = anchorRect.right - boxWidth;
    } else if (align === 'center') {
      rawLeft = anchorRect.left + (anchorRect.width - boxWidth) / 2;
    } else {
      rawLeft = anchorRect.left;
    }
  } else {
    rawLeft = resolvedSide === PLACEMENT_SIDES.RIGHT ? anchorRect.right + offset : anchorRect.left - offset - boxWidth;
    if (align === 'end') {
      rawTop = anchorRect.bottom - boxHeight;
    } else if (align === 'center') {
      rawTop = anchorRect.top + (anchorRect.height - boxHeight) / 2;
    } else {
      rawTop = anchorRect.top;
    }
  }

  const left = clamp(rawLeft, minLeft, maxLeft);
  const top = clamp(rawTop, minTop, maxTop);
  const shifted = Math.abs(left - rawLeft) > 0.5 || Math.abs(top - rawTop) > 0.5;

  return {
    left: Math.round(left),
    top: Math.round(top),
    resolvedSide,
    flipped,
    shifted,
  };
}

/**
 * Creates and returns a configured placement engine instance.
 *
 * @param {Record<string, unknown>} doc
 * @param {Record<string, unknown>} win
 * @param {{ surfaceGeometry?: unknown | null, uiAnchors?: Record<string, unknown> }} [options]
 * @returns {Record<string, unknown>}
 */
function createPlacementEngine(doc, win, { surfaceGeometry = null, uiAnchors = {} } = {}) {
  function resolveAnchorElement(spec) {
    if (!spec || typeof spec !== 'object') return null;
    if (spec.anchorEl && typeof spec.anchorEl.getBoundingClientRect === 'function') {
      return spec.anchorEl;
    }
    if (typeof spec.anchorKey === 'string' && spec.anchorKey && uiAnchors && _ObjectHasOwn(uiAnchors, spec.anchorKey) && _ArrayIsArray(uiAnchors[spec.anchorKey])) {
      const sels = uiAnchors[spec.anchorKey];
      for (let i = 0; i < sels.length; i += 1) {
        try {
          const el = doc && typeof doc.querySelector === 'function' ? doc.querySelector(sels[i]) : null;
          if (el && typeof el.getBoundingClientRect === 'function') return el;
        } catch (_e) {}
      }
    }
    return null;
  }

  function getSurfaceRect(spec, anchorEl) {
    if (surfaceGeometry && typeof surfaceGeometry.getSurfaceBounds === 'function') {
      const surfaceArg = spec && typeof spec.surface === 'string' && spec.surface ? spec.surface : 'auto';
      const b = surfaceGeometry.getSurfaceBounds(anchorEl ? { surface: surfaceArg, anchorEl } : surfaceArg);
      if (b && b.viewport && b.viewport.width > 0 && b.viewport.height > 0) {
        return b;
      }
    }
    const vw = toFiniteNumber(win && win.innerWidth, 1280) || 1280;
    const vh = toFiniteNumber(win && win.innerHeight, 800) || 800;
    return {
      surfaceId: 'viewport',
      left: 0,
      top: 0,
      right: vw,
      bottom: vh,
      width: vw,
      height: vh,
      centerX: vw / 2,
      centerY: vh / 2,
      viewport: { width: vw, height: vh },
    };
  }

  function computePlacement(spec = {}, overlaySize = {}) {
    const requestedZone = typeof spec.zone === 'string' ? _StringToLowerCase(_StringTrim(spec.zone)) : PLACEMENT_ZONES.SURFACE_CENTER;
    const margin = Math.max(0, toFiniteNumber(spec.margin, DEFAULT_VIEWPORT_MARGIN_PX));
    const offset = Math.max(0, toFiniteNumber(spec.offset, DEFAULT_OFFSET_PX));
    const mobileBp = Math.max(0, toFiniteNumber(spec.mobileBreakpointPx, DEFAULT_MOBILE_BREAKPOINT_PX));
    const anchorEl = resolveAnchorElement(spec);
    const bounds = getSurfaceRect(spec, anchorEl);
    const vw = bounds.viewport.width;
    const rawVh = bounds.viewport.height;
    const vvHeight =
      win && win.visualViewport && Number.isFinite(Number(win.visualViewport.height)) && Number(win.visualViewport.height) > 0
        ? Number(win.visualViewport.height)
        : 0;
    const effectiveVh = vvHeight > 0 && rawVh > 0 ? Math.min(rawVh, vvHeight) : vvHeight || rawVh;
    const boundedBottom =
      bounds.bottom > 0 && effectiveVh > 0 ? Math.min(bounds.bottom, effectiveVh) : effectiveVh || bounds.bottom;
    const safeBottom =
      effectiveVh > 0 && boundedBottom - bounds.top < Math.min(180, effectiveVh * 0.35)
        ? effectiveVh
        : boundedBottom;
    const minSafeTop = Math.ceil(bounds.top + margin);
    const maxSafeBottom = Math.floor(safeBottom - margin);
    const surfaceSpanH = Math.max(120, maxSafeBottom - minSafeTop);

    const maxW = Math.max(200, Math.min(toFiniteNumber(spec.maxWidth, vw - margin * 2), vw - margin * 2));
    const maxH = Math.max(120, Math.min(toFiniteNumber(spec.maxHeight, surfaceSpanH), surfaceSpanH));
    const explicitW = Number.isFinite(Number(spec.width)) && Number(spec.width) > 0 ? Number(spec.width) : null;
    const explicitH = Number.isFinite(Number(spec.height)) && Number(spec.height) > 0 ? Number(spec.height) : null;
    const boxWidth = Math.min(maxW, Math.max(160, explicitW || toFiniteNumber(overlaySize.width, 320)));
    const boxHeight = Math.min(maxH, Math.max(80, explicitH || toFiniteNumber(overlaySize.height, 220)));

    // Responsive mobile bottom-sheet auto-switch
    const isMobileViewport = vw > 0 && vw <= mobileBp && spec.disableMobileSheet !== true;
    if (
      requestedZone === PLACEMENT_ZONES.SHEET ||
      (isMobileViewport &&
        (requestedZone === PLACEMENT_ZONES.ANCHOR ||
          requestedZone === PLACEMENT_ZONES.CORNER ||
          requestedZone === PLACEMENT_ZONES.DRAWER))
    ) {
      return _ObjectFreeze({
        zone: PLACEMENT_ZONES.SHEET,
        requestedZone,
        autoMobileSheet: requestedZone !== PLACEMENT_ZONES.SHEET,
        surfaceId: bounds.surfaceId,
        left: 0,
        right: 0,
        bottom: 0,
        top: null,
        width: vw,
        maxWidth: vw,
        maxHeight: Math.max(120, Math.round(effectiveVh * 0.85)),
        flipped: false,
        shifted: false,
      });
    }

    if (requestedZone === PLACEMENT_ZONES.DRAWER) {
      const side = spec.side === PLACEMENT_SIDES.LEFT ? PLACEMENT_SIDES.LEFT : PLACEMENT_SIDES.RIGHT;
      const drawerWidth = Math.min(Math.max(260, toFiniteNumber(spec.width, 380)), Math.max(260, vw - 24));
      return _ObjectFreeze({
        zone: PLACEMENT_ZONES.DRAWER,
        requestedZone,
        autoMobileSheet: false,
        side,
        surfaceId: bounds.surfaceId,
        left: side === PLACEMENT_SIDES.LEFT ? Math.round(bounds.left) : Math.round(bounds.right - drawerWidth),
        top: Math.round(bounds.top),
        width: Math.round(drawerWidth),
        height: Math.round(bounds.height),
        maxWidth: Math.round(drawerWidth),
        maxHeight: Math.round(bounds.height),
        flipped: false,
        shifted: false,
      });
    }

    if (requestedZone === PLACEMENT_ZONES.CORNER) {
      const corner = typeof spec.corner === 'string' ? _StringToLowerCase(spec.corner) : 'bottom-right';
      const isLeft = _StringIncludes(corner, PLACEMENT_SIDES.LEFT);
      const isTop = _StringIncludes(corner, PLACEMENT_SIDES.TOP);
      const left = isLeft ? bounds.left + margin : bounds.right - margin - boxWidth;
      const top = isTop ? bounds.top + margin : bounds.bottom - margin - boxHeight;
      return _ObjectFreeze({
        zone: PLACEMENT_ZONES.CORNER,
        requestedZone,
        autoMobileSheet: false,
        corner,
        surfaceId: bounds.surfaceId,
        left: Math.round(clamp(left, bounds.left + margin, bounds.right - margin - boxWidth)),
        top: Math.round(clamp(top, bounds.top + margin, bounds.bottom - margin - boxHeight)),
        maxWidth: Math.round(maxW),
        maxHeight: Math.round(maxH),
        flipped: false,
        shifted: false,
      });
    }

    if (requestedZone === PLACEMENT_ZONES.ANCHOR) {
      let rect = null;
      if (anchorEl) {
        try {
          rect = anchorEl.getBoundingClientRect();
        } catch (_e) {}
      } else if (spec.anchorRect && typeof spec.anchorRect === 'object') {
        rect = spec.anchorRect;
      }
      if (
        rect &&
        Number.isFinite(Number(rect.left)) &&
        Number.isFinite(Number(rect.top))
      ) {
        const anchorRect = {
          left: Number(rect.left),
          top: Number(rect.top),
          width: Math.max(0, Number(rect.width) || 0),
          height: Math.max(0, Number(rect.height) || 0),
          right: Number.isFinite(Number(rect.right)) ? Number(rect.right) : Number(rect.left) + (Math.max(0, Number(rect.width) || 0)),
          bottom: Number.isFinite(Number(rect.bottom)) ? Number(rect.bottom) : Number(rect.top) + (Math.max(0, Number(rect.height) || 0)),
        };
        const pos = computeAnchoredPosition({
          anchorRect,
          boxWidth,
          boxHeight,
          bounds,
          prefer: spec.prefer,
          offset,
          margin,
        });
        return _ObjectFreeze({
          zone: PLACEMENT_ZONES.ANCHOR,
          requestedZone,
          autoMobileSheet: false,
          surfaceId: bounds.surfaceId,
          left: pos.left,
          top: pos.top,
          width: explicitW ? Math.round(boxWidth) : undefined,
          resolvedSide: pos.resolvedSide,
          flipped: pos.flipped,
          shifted: pos.shifted,
          maxWidth: Math.round(maxW),
          maxHeight: Math.round(maxH),
        });
      }
    }

    // Default: surface-center
    const minLeft = Math.max(margin, Math.min(bounds.left + margin, Math.max(margin, vw - margin - boxWidth)));
    const maxLeft = Math.max(minLeft, Math.min(bounds.right, vw) - margin - boxWidth);
    const centerLeft = clamp(bounds.centerX - boxWidth / 2, minLeft, maxLeft);
    const effectiveCenterY = bounds.top + (safeBottom - bounds.top) / 2;
    const centerTop = Math.floor(
      clamp(effectiveCenterY - boxHeight / 2, minSafeTop, Math.max(minSafeTop, maxSafeBottom - boxHeight))
    );
    return _ObjectFreeze({
      zone: PLACEMENT_ZONES.SURFACE_CENTER,
      requestedZone,
      autoMobileSheet: false,
      surfaceId: bounds.surfaceId,
      left: Math.round(centerLeft),
      top: centerTop,
      width: explicitW ? Math.round(boxWidth) : undefined,
      maxWidth: Math.round(maxW),
      maxHeight: Math.floor(maxH),
      safeBottom: maxSafeBottom,
      flipped: false,
      shifted: false,
    });
  }

  function applyPlacementStyles(el, placement) {
    if (!el || !el.style || !placement) return placement;
    el.style.position = 'fixed';
    el.style.margin = '0';
    el.setAttribute('data-addon-host-placement-zone', placement.zone);
    if (placement.zone === PLACEMENT_ZONES.SHEET) {
      el.style.left = '0px';
      el.style.right = '0px';
      el.style.bottom = '0px';
      el.style.top = 'auto';
      el.style.width = '100vw';
      el.style.maxWidth = '100vw';
      el.style.maxHeight = `${placement.maxHeight}px`;
    } else {
      el.style.left = `${placement.left}px`;
      el.style.top = `${placement.top}px`;
      el.style.right = 'auto';
      el.style.bottom = 'auto';
      if (placement.width) {
        el.style.width = `${placement.width}px`;
      }
      if (placement.zone === PLACEMENT_ZONES.DRAWER && placement.height) {
        el.style.height = `${placement.height}px`;
      }
      el.style.maxWidth = `${placement.maxWidth}px`;
      el.style.maxHeight = `${placement.maxHeight}px`;
    }
    if (typeof el.style.setProperty === 'function') {
      el.style.setProperty('--ag-overlay-max-height', `${placement.maxHeight}px`);
    }
    return placement;
  }

  function trackElementPlacement(el, spec = {}, onUpdate = null) {
    let disposed = false;
    let syncing = false;
    let resizeObserver = null;
    let rafId = null;

    const sync = () => {
      if (disposed || syncing) return null;
      syncing = true;
      try {
        let measured = {};
        try {
          if (el && typeof el.getBoundingClientRect === 'function') {
            const r = el.getBoundingClientRect();
            if (r && r.width > 0 && r.height > 0) {
              measured = { width: r.width, height: r.height };
            }
          }
        } catch (_e) {}
        let placement = computePlacement(spec, measured);
        applyPlacementStyles(el, placement);
        if (placement.zone === PLACEMENT_ZONES.SURFACE_CENTER && el && typeof el.getBoundingClientRect === 'function') {
          try {
            const postRect = el.getBoundingClientRect();
            const safeMaxBottom = Number.isFinite(placement.safeBottom) ? placement.safeBottom : null;
            const heightShifted = postRect && postRect.height > 0 && Math.abs(postRect.height - (measured.height || 0)) > 0.5;
            const bottomOverflow = safeMaxBottom !== null && postRect && postRect.bottom > safeMaxBottom;
            if (heightShifted || bottomOverflow) {
              placement = computePlacement(spec, { width: postRect.width, height: postRect.height });
              applyPlacementStyles(el, placement);
            }
          } catch (_e) {}
        }
        if (typeof onUpdate === 'function') {
          try {
            onUpdate(placement);
          } catch (_e) {}
        }
        return placement;
      } finally {
        syncing = false;
      }
    };

    const scheduleSync = () => {
      if (disposed) return;
      if (win && typeof win.requestAnimationFrame === 'function') {
        if (rafId !== null) return;
        try {
          rafId = win.requestAnimationFrame(() => {
            rafId = null;
            if (!disposed) sync();
          });
          return;
        } catch (_e) {
          rafId = null;
        }
      }
      sync();
    };

    const scrollListenerOpts = { capture: true, passive: true };
    const resizeListenerOpts = { passive: true };

    const initial = sync();
    if (win && typeof win.addEventListener === 'function') {
      win.addEventListener('resize', scheduleSync, resizeListenerOpts);
      win.addEventListener('scroll', scheduleSync, scrollListenerOpts);
    }
    if (win && win.visualViewport && typeof win.visualViewport.addEventListener === 'function') {
      try {
        win.visualViewport.addEventListener('resize', scheduleSync, resizeListenerOpts);
      } catch (_e) {}
    }

    const RO = resolveResizeObserver(win);
    if (typeof RO === 'function' && el) {
      try {
        resizeObserver = new RO(() => {
          if (!disposed && !syncing) sync();
        });
        resizeObserver.observe(el);
        const inner = el.firstElementChild || (el.childNodes && el.childNodes[0]);
        if (inner && inner !== el && inner.nodeType === 1) {
          resizeObserver.observe(inner);
        }
      } catch (_e) {
        resizeObserver = null;
      }
    }

    if (win && typeof win.requestAnimationFrame === 'function') {
      scheduleSync();
    }

    return _ObjectFreeze({
      initial,
      reposition: sync,
      dispose() {
        if (disposed) return;
        disposed = true;
        if (rafId !== null && win && typeof win.cancelAnimationFrame === 'function') {
          try {
            win.cancelAnimationFrame(rafId);
          } catch (_e) {}
          rafId = null;
        }
        if (resizeObserver && typeof resizeObserver.disconnect === 'function') {
          try {
            resizeObserver.disconnect();
          } catch (_e) {}
          resizeObserver = null;
        }
        if (win && typeof win.removeEventListener === 'function') {
          try {
            win.removeEventListener('resize', scheduleSync, resizeListenerOpts);
            win.removeEventListener('scroll', scheduleSync, scrollListenerOpts);
          } catch (_e) {}
        }
        if (win && win.visualViewport && typeof win.visualViewport.removeEventListener === 'function') {
          try {
            win.visualViewport.removeEventListener('resize', scheduleSync, resizeListenerOpts);
          } catch (_e) {}
        }
      },
    });
  }

  return _ObjectFreeze({
    computePlacement,
    applyPlacementStyles,
    trackElementPlacement,
  });
}

module.exports = {
  DEFAULT_OFFSET_PX,
  DEFAULT_VIEWPORT_MARGIN_PX,
  DEFAULT_MOBILE_BREAKPOINT_PX,
  createPlacementEngine,
};
