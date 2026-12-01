'use strict';

/**
 * Throttled DOM Region & Mutation Batch Observer with automatic per-plugin disposal.
 */

const { isElementInsideIgnored } = require('./ignore-guard');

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

function createRegionObserver(doc, win, { extraNoTranslateAttributes = [] } = {}) {
  const observersByPlugin = new Map(); // pluginId -> Set<{ disconnect }>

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
    const MutationObs = (win && win.MutationObserver) || globalThis.MutationObserver;
    let timer = null;
    let disconnected = false;
    let lastMatch = null;

    const checkNow = () => {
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

    let mo = null;
    if (typeof MutationObs === 'function' && (doc.body || doc.documentElement)) {
      mo = new MutationObs(() => {
        if (disconnected) return;
        if (timer) clearTimeout(timer);
        timer = setTimeout(checkNow, debounceMs);
      });
      try {
        mo.observe(doc.body || doc.documentElement, { childList: true, subtree: true });
      } catch (_e) {}
    }

    const handle = Object.freeze({
      disconnect() {
        disconnected = true;
        lastMatch = null;
        if (timer) clearTimeout(timer);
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
      ignoreHostOwned = true,
      ignoreEditable = true,
      deferDuringComposition = true,
    } = {}
  ) {
    if (typeof callback !== 'function') throw new Error('ERR_OBSERVER_CALLBACK_REQUIRED');
    const MutationObs = (win && win.MutationObserver) || globalThis.MutationObserver;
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
    let pending = [];

    const flush = () => {
      timer = null;
      if (disconnected || paused || pending.length === 0) {
        pending = [];
        return;
      }
      if (composing) {
        return;
      }
      const batch = pending;
      pending = [];
      try {
        callback(batch);
      } catch (_e) {}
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
        flush();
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
        for (let i = 0; i < filtered.length; i += 1) pending.push(filtered[i]);
        if (composing) return;
        if (debounceMs <= 0) {
          flush();
          return;
        }
        if (timer) clearTimeout(timer);
        timer = setTimeout(flush, debounceMs);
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
          pending = [];
          paused = false;
        }
      },
      disconnect() {
        disconnected = true;
        composing = false;
        pending = [];
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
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
    for (const h of Array.from(set)) h.disconnect();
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
