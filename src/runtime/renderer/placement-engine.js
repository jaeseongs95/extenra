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

const { PLACEMENT_ZONES, PLACEMENT_SIDES, PLACEMENT_ALIGNS, RESERVED_SURFACE_IDS } = require('../../core/domain-enums');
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
  _NumberNaN,
  _MathMax,
  _MathMin,
  _MathRound,
  _MathFloor,
  _MathCeil,
  _MathAbs,
  _Number,
  getOwn,
  PASSIVE_LISTENER_OPTIONS,
  CAPTURE_PASSIVE_LISTENER_OPTIONS,
  FALSE_CAPTURE_OPTIONS,
  reportSafeWarn,
} = require('./primordials');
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
  _SetAdd(s, PLACEMENT_ALIGNS.START);
  _SetAdd(s, PLACEMENT_ALIGNS.CENTER);
  _SetAdd(s, PLACEMENT_ALIGNS.END);
  return s;
})();

function toFiniteNumber(value, fallback) {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') {
    return fallback;
  }
  const n = _Number(value);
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
  const align = _SetHas(VALID_ALIGNS, alignRaw) ? alignRaw : PLACEMENT_ALIGNS.START;
  return { side, align };
}

function computeAnchoredPosition(params) {
  const anchorRect = getOwn(params, 'anchorRect');
  const boxWidth = getOwn(params, 'boxWidth');
  const boxHeight = getOwn(params, 'boxHeight');
  const bounds = getOwn(params, 'bounds');
  const prefer = getOwn(params, 'prefer');
  const offset = getOwn(params, 'offset');
  const margin = getOwn(params, 'margin');
  const { side, align } = parsePrefer(prefer);
  const minLeft = bounds.left + margin;
  const maxLeft = _MathMax(minLeft, bounds.right - margin - boxWidth);
  const minTop = bounds.top + margin;
  const maxTop = _MathMax(minTop, bounds.bottom - margin - boxHeight);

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

  let rawLeft;
  let rawTop;

  if (resolvedSide === PLACEMENT_SIDES.BOTTOM || resolvedSide === PLACEMENT_SIDES.TOP) {
    rawTop = resolvedSide === PLACEMENT_SIDES.BOTTOM ? anchorRect.bottom + offset : anchorRect.top - offset - boxHeight;
    if (align === PLACEMENT_ALIGNS.END) {
      rawLeft = anchorRect.right - boxWidth;
    } else if (align === PLACEMENT_ALIGNS.CENTER) {
      rawLeft = anchorRect.left + (anchorRect.width - boxWidth) / 2;
    } else {
      rawLeft = anchorRect.left;
    }
  } else {
    rawLeft = resolvedSide === PLACEMENT_SIDES.RIGHT ? anchorRect.right + offset : anchorRect.left - offset - boxWidth;
    if (align === PLACEMENT_ALIGNS.END) {
      rawTop = anchorRect.bottom - boxHeight;
    } else if (align === PLACEMENT_ALIGNS.CENTER) {
      rawTop = anchorRect.top + (anchorRect.height - boxHeight) / 2;
    } else {
      rawTop = anchorRect.top;
    }
  }

  const left = clamp(rawLeft, minLeft, maxLeft);
  const top = clamp(rawTop, minTop, maxTop);
  const shifted = _MathAbs(left - rawLeft) > 0.5 || _MathAbs(top - rawTop) > 0.5;

  return {
    left: _MathRound(left),
    top: _MathRound(top),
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
function createPlacementEngine(doc, win, options) {
  const surfaceGeometry = getOwn(options, 'surfaceGeometry') || null;
  const rawUiAnchors = getOwn(options, 'uiAnchors');
  const uiAnchors = rawUiAnchors && typeof rawUiAnchors === 'object' ? rawUiAnchors : {};
  function resolveAnchorElement(spec) {
    if (!spec || typeof spec !== 'object') return null;
    const anchorEl = getOwn(spec, 'anchorEl');
    if (anchorEl && typeof anchorEl.getBoundingClientRect === 'function') {
      return anchorEl;
    }
    const anchorKey = getOwn(spec, 'anchorKey');
    if (typeof anchorKey === 'string' && anchorKey && uiAnchors && _ObjectHasOwn(uiAnchors, anchorKey) && _ArrayIsArray(uiAnchors[anchorKey])) {
      const sels = uiAnchors[anchorKey];
      for (let i = 0; i < sels.length; i += 1) {
        if (!_ObjectHasOwn(sels, i)) continue;
        try {
          const el = doc && typeof doc.querySelector === 'function' ? doc.querySelector(sels[i]) : null;
          if (el && typeof el.getBoundingClientRect === 'function') return el;
        } catch (err) {
          reportSafeWarn('placement-engine:resolveAnchorSelector', err);
        }
      }
    }
    return null;
  }

  function getSurfaceRect(spec, anchorEl) {
    if (surfaceGeometry && typeof surfaceGeometry.getSurfaceBounds === 'function') {
      const rawSurface = getOwn(spec, 'surface');
      const surfaceArg = typeof rawSurface === 'string' && rawSurface ? rawSurface : RESERVED_SURFACE_IDS.AUTO;
      const b = surfaceGeometry.getSurfaceBounds(anchorEl ? { surface: surfaceArg, anchorEl } : surfaceArg);
      if (b && b.viewport && b.viewport.width > 0 && b.viewport.height > 0) {
        return b;
      }
    }
    const vw = toFiniteNumber(win && win.innerWidth, 1280) || 1280;
    const vh = toFiniteNumber(win && win.innerHeight, 800) || 800;
    return {
      surfaceId: RESERVED_SURFACE_IDS.VIEWPORT,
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

  function computePlacement(spec, overlaySize) {
    const rawZone = getOwn(spec, 'zone');
    const requestedZone = typeof rawZone === 'string' ? _StringToLowerCase(_StringTrim(rawZone)) : PLACEMENT_ZONES.SURFACE_CENTER;
    const margin = _MathMax(0, toFiniteNumber(getOwn(spec, 'margin'), DEFAULT_VIEWPORT_MARGIN_PX));
    const offset = _MathMax(0, toFiniteNumber(getOwn(spec, 'offset'), DEFAULT_OFFSET_PX));
    const mobileBp = _MathMax(0, toFiniteNumber(getOwn(spec, 'mobileBreakpointPx'), DEFAULT_MOBILE_BREAKPOINT_PX));
    const anchorEl = resolveAnchorElement(spec);
    const bounds = getSurfaceRect(spec, anchorEl);
    const vw = bounds.viewport.width;
    const rawVh = bounds.viewport.height;
    const vvHeight =
      win && win.visualViewport && _NumberIsFinite(_Number(win.visualViewport.height)) && _Number(win.visualViewport.height) > 0
        ? _Number(win.visualViewport.height)
        : 0;
    const effectiveVh = vvHeight > 0 && rawVh > 0 ? _MathMin(rawVh, vvHeight) : vvHeight || rawVh;
    const boundedBottom =
      bounds.bottom > 0 && effectiveVh > 0 ? _MathMin(bounds.bottom, effectiveVh) : effectiveVh || bounds.bottom;
    const safeBottom =
      effectiveVh > 0 && boundedBottom - bounds.top < _MathMin(180, effectiveVh * 0.35)
        ? effectiveVh
        : boundedBottom;
    const minSafeTop = _MathCeil(bounds.top + margin);
    const maxSafeBottom = _MathFloor(safeBottom - margin);
    const surfaceSpanH = _MathMax(120, maxSafeBottom - minSafeTop);

    const maxW = _MathMax(200, _MathMin(toFiniteNumber(getOwn(spec, 'maxWidth'), vw - margin * 2), vw - margin * 2));
    const maxH = _MathMax(120, _MathMin(toFiniteNumber(getOwn(spec, 'maxHeight'), surfaceSpanH), surfaceSpanH));
    const specW = getOwn(spec, 'width');
    const specH = getOwn(spec, 'height');
    const coercedW = typeof specW === 'number' ? specW : typeof specW === 'string' && _StringTrim(specW) !== '' ? _Number(specW) : _NumberNaN;
    const coercedH = typeof specH === 'number' ? specH : typeof specH === 'string' && _StringTrim(specH) !== '' ? _Number(specH) : _NumberNaN;
    const explicitW = _NumberIsFinite(coercedW) && coercedW > 0 ? coercedW : null;
    const explicitH = _NumberIsFinite(coercedH) && coercedH > 0 ? coercedH : null;
    const boxWidth = _MathMin(maxW, _MathMax(160, explicitW || toFiniteNumber(getOwn(overlaySize, 'width'), 320)));
    const boxHeight = _MathMin(maxH, _MathMax(80, explicitH || toFiniteNumber(getOwn(overlaySize, 'height'), 220)));

    // Responsive mobile bottom-sheet auto-switch
    const isMobileViewport = vw > 0 && vw <= mobileBp && getOwn(spec, 'disableMobileSheet') !== true;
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
        maxHeight: _MathMax(120, _MathRound(effectiveVh * 0.85)),
        flipped: false,
        shifted: false,
      });
    }

    if (requestedZone === PLACEMENT_ZONES.DRAWER) {
      const side = getOwn(spec, 'side') === PLACEMENT_SIDES.LEFT ? PLACEMENT_SIDES.LEFT : PLACEMENT_SIDES.RIGHT;
      const drawerWidth = _MathMin(_MathMax(260, toFiniteNumber(specW, 380)), _MathMax(260, vw - 24));
      return _ObjectFreeze({
        zone: PLACEMENT_ZONES.DRAWER,
        requestedZone,
        autoMobileSheet: false,
        side,
        surfaceId: bounds.surfaceId,
        left: side === PLACEMENT_SIDES.LEFT ? _MathRound(bounds.left) : _MathRound(bounds.right - drawerWidth),
        top: _MathRound(bounds.top),
        width: _MathRound(drawerWidth),
        height: _MathRound(bounds.height),
        maxWidth: _MathRound(drawerWidth),
        maxHeight: _MathRound(bounds.height),
        flipped: false,
        shifted: false,
      });
    }

    if (requestedZone === PLACEMENT_ZONES.CORNER) {
      const rawCorner = getOwn(spec, 'corner');
      const corner = typeof rawCorner === 'string' ? _StringToLowerCase(rawCorner) : 'bottom-right';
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
        left: _MathRound(clamp(left, bounds.left + margin, bounds.right - margin - boxWidth)),
        top: _MathRound(clamp(top, bounds.top + margin, bounds.bottom - margin - boxHeight)),
        maxWidth: _MathRound(maxW),
        maxHeight: _MathRound(maxH),
        flipped: false,
        shifted: false,
      });
    }

    if (requestedZone === PLACEMENT_ZONES.ANCHOR) {
      let rect = null;
      let isHostRect = false;
      if (anchorEl) {
        try {
          rect = anchorEl.getBoundingClientRect();
          isHostRect = true;
        } catch (err) {
          reportSafeWarn('placement-engine:anchorRect', err);
        }
      } else {
        const rawAnchorRect = getOwn(spec, 'anchorRect');
        if (rawAnchorRect && typeof rawAnchorRect === 'object') {
          rect = rawAnchorRect;
        }
      }
      const readRectField = (obj, prop) => (isHostRect ? obj[prop] : getOwn(obj, prop));
      const rawLeft = rect ? _Number(readRectField(rect, 'left')) : _NumberNaN;
      const rawTop = rect ? _Number(readRectField(rect, 'top')) : _NumberNaN;
      if (rect && _NumberIsFinite(rawLeft) && _NumberIsFinite(rawTop)) {
        const rawWidth = _Number(readRectField(rect, 'width'));
        const rawHeight = _Number(readRectField(rect, 'height'));
        const width = _MathMax(0, _NumberIsFinite(rawWidth) ? rawWidth : 0);
        const height = _MathMax(0, _NumberIsFinite(rawHeight) ? rawHeight : 0);
        const rawRight = _Number(readRectField(rect, 'right'));
        const rawBottom = _Number(readRectField(rect, 'bottom'));
        const anchorRect = {
          left: rawLeft,
          top: rawTop,
          width,
          height,
          right: _NumberIsFinite(rawRight) ? rawRight : rawLeft + width,
          bottom: _NumberIsFinite(rawBottom) ? rawBottom : rawTop + height,
        };
        const pos = computeAnchoredPosition({
          anchorRect,
          boxWidth,
          boxHeight,
          bounds,
          prefer: getOwn(spec, 'prefer'),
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
          width: explicitW ? _MathRound(boxWidth) : undefined,
          resolvedSide: pos.resolvedSide,
          flipped: pos.flipped,
          shifted: pos.shifted,
          maxWidth: _MathRound(maxW),
          maxHeight: _MathRound(maxH),
        });
      }
    }

    // Default: surface-center
    const minLeft = _MathMax(margin, _MathMin(bounds.left + margin, _MathMax(margin, vw - margin - boxWidth)));
    const maxLeft = _MathMax(minLeft, _MathMin(bounds.right, vw) - margin - boxWidth);
    const centerLeft = clamp(bounds.centerX - boxWidth / 2, minLeft, maxLeft);
    const effectiveCenterY = bounds.top + (safeBottom - bounds.top) / 2;
    const centerTop = _MathFloor(
      clamp(effectiveCenterY - boxHeight / 2, minSafeTop, _MathMax(minSafeTop, maxSafeBottom - boxHeight))
    );
    return _ObjectFreeze({
      zone: PLACEMENT_ZONES.SURFACE_CENTER,
      requestedZone,
      autoMobileSheet: false,
      surfaceId: bounds.surfaceId,
      left: _MathRound(centerLeft),
      top: centerTop,
      width: explicitW ? _MathRound(boxWidth) : undefined,
      maxWidth: _MathRound(maxW),
      maxHeight: _MathFloor(maxH),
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
      el.style.height = '';
      el.style.maxWidth = '100vw';
      el.style.maxHeight = `${placement.maxHeight}px`;
    } else {
      el.style.left = `${placement.left}px`;
      el.style.top = `${placement.top}px`;
      el.style.right = 'auto';
      el.style.bottom = 'auto';
      if (placement.width) {
        el.style.width = `${placement.width}px`;
      } else {
        el.style.width = '';
      }
      if (placement.zone === PLACEMENT_ZONES.DRAWER && placement.height) {
        el.style.height = `${placement.height}px`;
      } else {
        el.style.height = '';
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
    let lastPlacement = null;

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
        } catch (err) {
          reportSafeWarn('placement-engine:measureOverlay', err);
        }
        let placement = computePlacement(spec, measured);
        applyPlacementStyles(el, placement);
        if (placement.zone === PLACEMENT_ZONES.SURFACE_CENTER && el && typeof el.getBoundingClientRect === 'function') {
          try {
            const postRect = el.getBoundingClientRect();
            const safeMaxBottom = _NumberIsFinite(placement.safeBottom) ? placement.safeBottom : null;
            const heightShifted = postRect && postRect.height > 0 && _MathAbs(postRect.height - (measured.height || 0)) > 0.5;
            const bottomOverflow = safeMaxBottom !== null && postRect && postRect.bottom > safeMaxBottom;
            if (heightShifted || bottomOverflow) {
              placement = computePlacement(spec, { width: postRect.width, height: postRect.height });
              applyPlacementStyles(el, placement);
            }
          } catch (err) {
            reportSafeWarn('placement-engine:recheckCenterRect', err);
          }
        }
        lastPlacement = placement;
        if (typeof onUpdate === 'function') {
          try {
            onUpdate(placement);
          } catch (err) {
            reportSafeWarn('placement-engine:onUpdate', err);
          }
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
          reportSafeWarn('placement-engine:requestAnimationFrame', _e);
          rafId = null;
        }
      }
      sync();
    };

    const scrollListenerOpts = CAPTURE_PASSIVE_LISTENER_OPTIONS;
    const resizeListenerOpts = PASSIVE_LISTENER_OPTIONS;

    const initial = sync();
    if (win && typeof win.addEventListener === 'function') {
      win.addEventListener('resize', scheduleSync, resizeListenerOpts);
      win.addEventListener('scroll', scheduleSync, scrollListenerOpts);
    }
    if (win && win.visualViewport && typeof win.visualViewport.addEventListener === 'function') {
      try {
        win.visualViewport.addEventListener('resize', scheduleSync, resizeListenerOpts);
      } catch (err) {
        reportSafeWarn('placement-engine:visualViewportListen', err);
      }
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
        reportSafeWarn('placement-engine:resizeObserver', _e);
        if (resizeObserver && typeof resizeObserver.disconnect === 'function') {
          try {
            resizeObserver.disconnect();
          } catch (_discErr) {
            reportSafeWarn('placement-engine:resizeObserver:disconnect', _discErr);
          }
        }
        resizeObserver = null;
      }
    }

    if (win && typeof win.requestAnimationFrame === 'function') {
      scheduleSync();
    }

    return _ObjectFreeze({
      initial,
      getLastPlacement: () => lastPlacement,
      reposition: sync,
      dispose() {
        if (disposed) return;
        disposed = true;
        if (rafId !== null && win && typeof win.cancelAnimationFrame === 'function') {
          try {
            win.cancelAnimationFrame(rafId);
          } catch (err) {
            reportSafeWarn('placement-engine:cancelAnimationFrame', err);
          }
          rafId = null;
        }
        if (resizeObserver && typeof resizeObserver.disconnect === 'function') {
          try {
            resizeObserver.disconnect();
          } catch (err) {
            reportSafeWarn('placement-engine:disconnectResizeObserver', err);
          }
          resizeObserver = null;
        }
        if (win && typeof win.removeEventListener === 'function') {
          try {
            win.removeEventListener('resize', scheduleSync, FALSE_CAPTURE_OPTIONS);
            win.removeEventListener('scroll', scheduleSync, scrollListenerOpts);
          } catch (err) {
            reportSafeWarn('placement-engine:removeWindowListeners', err);
          }
        }
        if (win && win.visualViewport && typeof win.visualViewport.removeEventListener === 'function') {
          try {
            win.visualViewport.removeEventListener('resize', scheduleSync, FALSE_CAPTURE_OPTIONS);
          } catch (err) {
            reportSafeWarn('placement-engine:removeVisualViewportListener', err);
          }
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
