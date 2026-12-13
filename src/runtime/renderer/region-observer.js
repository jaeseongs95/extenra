'use strict';

/**
 * Throttled DOM Region & Mutation Batch Observer with automatic per-plugin disposal.
 */

const { isElementInsideIgnored } = require('./ignore-guard');
const _SetForEach = Function.prototype.call.bind(Set.prototype.forEach);
const _NativeMutationObserver =
  typeof globalThis !== 'undefined' && typeof globalThis.MutationObserver === 'function'
    ? globalThis.MutationObserver
    : null;
function resolveMutationObserver(win) {
  if (win && win !== globalThis && typeof win.MutationObserver === 'function') return win.MutationObserver;
  return _NativeMutationObserver || (win && typeof win.MutationObserver === 'function' ? win.MutationObserver : null);
}

function isEditableElement(el) {
  if (!el || el.nodeType !== 1) return false;
  const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
  if (tag === 'TEXTAREA' || tag === 'INPUT') return true;
  if (el.isContentEditable === true) return true;
  if (typeof el.getAttribute === 'function') {
    const ce = el.getAttribute('contenteditable');
    if (ce !== null) {
      const norm = String(ce).trim().toLowerCase();
      if (norm === '' || norm === 'true' || norm === 'plaintext-only') return true;
    }
  }
  return false;
}

/**
 * Checks whether node inside editable.
 *
 * @param {Record<string, unknown>} node
 * @returns {boolean}
 */
function isNodeInsideEditable(node) {
  let cur = node;
  let guard = 0;
  while (cur && guard < 128) {
    guard += 1;
    if (isEditableElement(cur)) return true;
    cur = cur.parentNode || cur.host || null;
  }
  return false;
}

/**
 * Creates and returns a configured region observer instance.
 *
 * @param {Record<string, unknown>} doc
 * @param {Record<string, unknown>} win
 * @param {{ extraNoTranslateAttributes?: unknown[] }} [options]
 * @returns {Record<string, unknown>}
 */
function createRegionObserver(doc, win, { extraNoTranslateAttributes = [] } = {}) {
  const observersByPlugin = new Map(); // pluginId -> Set<{ disconnect }>
  const sharedRegionEntries = new Set();
  let sharedRegionObserver = null;
  let sharedRegionTarget = null;

  function ensureSharedRegionObserver() {
    const MutationObs = resolveMutationObserver(win);
    const root = doc && (doc.body || doc.documentElement);
    if (typeof MutationObs !== 'function' || !root) return;
    if (sharedRegionObserver && sharedRegionTarget === root) return;
    if (sharedRegionObserver && typeof sharedRegionObserver.disconnect === 'function') {
      try {
        sharedRegionObserver.disconnect();
      } catch (_e) {}
    }
    sharedRegionTarget = root;
    sharedRegionObserver = new MutationObs(() => {
      const snapshot = [];
      _SetForEach(sharedRegionEntries, (entry) => { snapshot[snapshot.length] = entry; });
      for (let i = 0; i < snapshot.length; i += 1) {
        snapshot[i].scheduleCheck();
      }
    });
    try {
      sharedRegionObserver.observe(root, { childList: true, subtree: true });
    } catch (_e) {}
  }

  function releaseSharedRegionObserverIfIdle() {
    if (sharedRegionEntries.size === 0 && sharedRegionObserver) {
      if (typeof sharedRegionObserver.disconnect === 'function') {
        try {
          sharedRegionObserver.disconnect();
        } catch (_e) {}
      }
      sharedRegionObserver = null;
      sharedRegionTarget = null;
    }
  }

  function trackHandle(pluginId, handle) {
    let set = observersByPlugin.get(pluginId);
    if (!set) {
      set = new Set();
      observersByPlugin.set(pluginId, set);
    }
    set.add(handle);
    return handle;
  }

  function untrackHandle(pluginId, handle) {
    const ownerSet = observersByPlugin.get(pluginId);
    if (ownerSet) ownerSet.delete(handle);
  }

  function observeRegion(pluginId, selector, callback, { debounceMs = 50 } = {}) {
    if (typeof callback !== 'function') throw new Error('ERR_OBSERVER_CALLBACK_REQUIRED');
    let timer = null;
    let disconnected = false;
    let lastMatch = null;

    const checkNow = () => {
      timer = null;
      if (disconnected) return;
      let el = null;
      try {
        el = typeof doc.querySelector === 'function' ? doc.querySelector(selector) : null;
      } catch (_e) {
        return;
      }
      if (el && el !== lastMatch) {
        lastMatch = el;
        try {
          callback(el);
        } catch (_err) {}
      } else if (!el) {
        lastMatch = null;
      }
    };

    checkNow();

    const entry = {
      scheduleCheck() {
        if (disconnected) return;
        if (timer) clearTimeout(timer);
        timer = setTimeout(checkNow, debounceMs);
      },
    };
    sharedRegionEntries.add(entry);
    ensureSharedRegionObserver();

    const handle = Object.freeze({
      disconnect() {
        disconnected = true;
        lastMatch = null;
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        sharedRegionEntries.delete(entry);
        releaseSharedRegionObserverIfIdle();
        untrackHandle(pluginId, handle);
      },
    });

    return trackHandle(pluginId, handle);
  }

  function observeMutations(
    pluginId,
    targetOrSelector,
    callback,
    {
      childList = true,
      subtree = true,
      attributes = false,
      attributeFilter = null,
      characterData = false,
      debounceMs = 16,
      maxPendingRecords = 1000,
      maxWaitMs = null,
      ignoreHostOwned = true,
      ignoreEditable = true,
      deferDuringComposition = true,
    } = {}
  ) {
    if (typeof callback !== 'function') throw new Error('ERR_OBSERVER_CALLBACK_REQUIRED');
    const MutationObs = resolveMutationObserver(win);
    const effectiveMaxPending =
      Number.isFinite(Number(maxPendingRecords)) && Number(maxPendingRecords) >= 1
        ? Math.floor(Number(maxPendingRecords))
        : 1000;
    let effectiveMaxWaitMs = 250;
    if (maxWaitMs !== null && maxWaitMs !== undefined && Number.isFinite(Number(maxWaitMs)) && Number(maxWaitMs) > 0) {
      effectiveMaxWaitMs = Math.floor(Number(maxWaitMs));
    } else if (debounceMs > 0) {
      effectiveMaxWaitMs = Math.max(debounceMs * 4, 250);
    }
    let targetEl = null;
    if (typeof targetOrSelector === 'string') {
      try {
        targetEl = doc && typeof doc.querySelector === 'function' ? doc.querySelector(targetOrSelector) : null;
      } catch (_e) {}
    } else if (targetOrSelector && typeof targetOrSelector === 'object') {
      targetEl = targetOrSelector;
    } else if (doc) {
      targetEl = doc.body || doc.documentElement || null;
    }

    let disconnected = false;
    let paused = false;
    let composing = false;
    let timer = null;
    let maxWaitTimer = null;
    let pending = [];

    const clearTimers = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (maxWaitTimer) {
        clearTimeout(maxWaitTimer);
        maxWaitTimer = null;
      }
    };

    const flush = (force = false) => {
      clearTimers();
      if (disconnected || paused || pending.length === 0) {
        pending = [];
        return;
      }
      if (composing && !force) {
        return;
      }
      const batch = pending;
      pending = [];
      try {
        callback(batch);
      } catch (_e) {}
    };

    const scheduleMaxWait = (force = false) => {
      if (!maxWaitTimer) {
        maxWaitTimer = setTimeout(() => flush(force), effectiveMaxWaitMs);
      }
    };

    const filterBatch = (records) => {
      if (!ignoreHostOwned && !ignoreEditable) {
        return Array.isArray(records) ? records.slice() : [];
      }
      const out = [];
      for (let i = 0; i < (records ? records.length : 0); i += 1) {
        const rec = records[i];
        const t = rec && rec.target;
        if (ignoreHostOwned && t && isElementInsideIgnored(t, { extraNoTranslateAttributes })) {
          continue;
        }
        if (ignoreEditable && t && isNodeInsideEditable(t)) {
          continue;
        }
        out.push(rec);
      }
      return out;
    };

    const onCompositionStart = () => {
      composing = true;
    };
    const onCompositionDone = () => {
      if (!composing) return;
      composing = false;
      if (!disconnected && !paused && pending.length > 0) {
        flush(false);
      }
    };
    let compositionListenersAttached = false;
    if (deferDuringComposition && doc && typeof doc.addEventListener === 'function') {
      doc.addEventListener('compositionstart', onCompositionStart, true);
      doc.addEventListener('compositionend', onCompositionDone, true);
      doc.addEventListener('compositioncancel', onCompositionDone, true);
      doc.addEventListener('blur', onCompositionDone, true);
      compositionListenersAttached = true;
    }

    let mo = null;
    if (typeof MutationObs === 'function' && targetEl) {
      mo = new MutationObs((records) => {
        if (disconnected || paused) return;
        const filtered = filterBatch(records);
        if (filtered.length === 0) return;
        for (let i = 0; i < filtered.length && pending.length < effectiveMaxPending; i += 1) {
          pending.push(filtered[i]);
        }
        if (composing) {
          scheduleMaxWait(true);
          return;
        }
        if (debounceMs <= 0 || pending.length >= effectiveMaxPending) {
          flush(false);
          return;
        }
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => flush(false), debounceMs);
        scheduleMaxWait(false);
      });
      const obsOpts = {
        childList: Boolean(childList),
        subtree: Boolean(subtree),
        attributes: Boolean(attributes),
        characterData: Boolean(characterData),
        ...(Array.isArray(attributeFilter) && attributeFilter.length > 0 ? { attributeFilter } : {}),
      };
      try {
        mo.observe(targetEl, obsOpts);
      } catch (_e) {}
    }

    const handle = Object.freeze({
      takeRecords() {
        return mo && typeof mo.takeRecords === 'function' ? mo.takeRecords() : [];
      },
      pauseWhile(fn) {
        if (typeof fn !== 'function') return undefined;
        paused = true;
        try {
          return fn();
        } finally {
          if (mo && typeof mo.takeRecords === 'function') {
            try {
              mo.takeRecords();
            } catch (_e) {}
          }
          clearTimers();
          pending = [];
          paused = false;
        }
      },
      disconnect() {
        disconnected = true;
        composing = false;
        pending = [];
        clearTimers();
        if (compositionListenersAttached && typeof doc.removeEventListener === 'function') {
          doc.removeEventListener('compositionstart', onCompositionStart, true);
          doc.removeEventListener('compositionend', onCompositionDone, true);
          doc.removeEventListener('compositioncancel', onCompositionDone, true);
          doc.removeEventListener('blur', onCompositionDone, true);
          compositionListenersAttached = false;
        }
        if (mo && typeof mo.disconnect === 'function') {
          try {
            mo.disconnect();
          } catch (_e) {}
        }
        untrackHandle(pluginId, handle);
      },
    });

    return trackHandle(pluginId, handle);
  }

  function disposePluginObservers(pluginId) {
    const set = observersByPlugin.get(pluginId);
    if (!set) return;
    const handles = [];
    _SetForEach(set, (h) => { handles[handles.length] = h; });
    for (let i = 0; i < handles.length; i += 1) handles[i].disconnect();
    observersByPlugin.delete(pluginId);
  }

  return Object.freeze({
    observeRegion,
    observeMutations,
    disposePluginObservers,
  });
}

module.exports = {
  isNodeInsideEditable,
  createRegionObserver,
};
