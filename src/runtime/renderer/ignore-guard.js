'use strict';

/**
 * Shadow-DOM-aware Ignore & No-Translate Guard (FV4 / D-R4-8 / TC-025).
 *
 * - Safely uses `evt.composedPath()` when available (handles real ShadowRoot events
 *   as well as mock unit-test events that omit `composedPath`).
 * - Walks across ShadowRoot host boundaries (`node.parentNode || node.host`).
 */

function isNodeIgnored(node, extraNoTranslateAttributes = [], ignoreElements = []) {
  const ignoreSet = new Set(Array.isArray(ignoreElements) ? ignoreElements : []);
  const extraAttrs = Array.isArray(extraNoTranslateAttributes) ? extraNoTranslateAttributes : [];
  let cur = node;
  let guard = 0;
  while (cur && guard < 128) {
    guard++;
    if (ignoreSet.has(cur)) return true;
    if (typeof cur.getAttribute === 'function') {
      if (
        cur.getAttribute('translate') === 'no' ||
        cur.getAttribute('data-addon-host-no-translate') === 'true' ||
        cur.getAttribute('data-addon-host-slot') !== null
      ) {
        return true;
      }
      for (let i = 0; i < extraAttrs.length; i++) {
        const attrVal = cur.getAttribute(extraAttrs[i]);
        if (attrVal !== null && attrVal !== 'false') return true;
      }
    }
    if (cur.parentNode) {
      cur = cur.parentNode;
    } else if (cur.host) {
      cur = cur.host;
    } else {
      break;
    }
  }
  return false;
}

function isElementInsideIgnored(nodeOrEvent, { extraNoTranslateAttributes = [], ignoreElements = [] } = {}) {
  if (!nodeOrEvent) return false;
  const ignoreSet = new Set(Array.isArray(ignoreElements) ? ignoreElements : []);

  // R-5: Distinguish DOM nodes (e.g. <a>, <form>, <area>, <base> which have a `.target` property) from Events
  const isDomNode = typeof nodeOrEvent.nodeType === 'number';
  if (!isDomNode && typeof nodeOrEvent === 'object' && ('target' in nodeOrEvent || typeof nodeOrEvent.composedPath === 'function')) {
    const pathNodes =
      typeof nodeOrEvent.composedPath === 'function'
        ? nodeOrEvent.composedPath()
        : nodeOrEvent.target
          ? [nodeOrEvent.target]
          : [];
    for (let i = 0; i < pathNodes.length; i++) {
      const n = pathNodes[i];
      if (!n) continue;
      if (ignoreSet.has(n)) return true;
      if (isNodeIgnored(n, extraNoTranslateAttributes, ignoreElements)) return true;
    }
    return false;
  }

  return isNodeIgnored(nodeOrEvent, extraNoTranslateAttributes, ignoreElements);
}

const SIMPLE_ATTR_SELECTOR_RE = /^([a-zA-Z0-9_-]+)?\[([^=\]$]+)(?:(\$=|=)"([^"]*)")?\]$/;

function matchesDomSelector(el, sel, getAttr = null) {
  if (!el || el.nodeType !== 1 || typeof sel !== 'string') return false;
  const trimmed = sel.trim();
  if (!trimmed) return false;
  if (typeof el.matches === 'function') {
    try {
      return Boolean(el.matches(trimmed));
    } catch (_e) {}
  }
  const attrMatch = SIMPLE_ATTR_SELECTOR_RE.exec(trimmed);
  if (attrMatch) {
    if (attrMatch[1] && String(el.tagName || '').toLowerCase() !== attrMatch[1].toLowerCase()) {
      return false;
    }
    const val =
      typeof getAttr === 'function'
        ? getAttr(el, attrMatch[2])
        : typeof el.getAttribute === 'function'
          ? el.getAttribute(attrMatch[2])
          : null;
    if (val === null || val === undefined) return false;
    if (attrMatch[3] === '$=') return String(val).endsWith(attrMatch[4]);
    return attrMatch[3] === undefined || val === attrMatch[4];
  }
  return String(el.tagName || '').toLowerCase() === trimmed.toLowerCase();
}

function isInsideSelectorList(node, selectors, { getAttr = null, maxHops = 128 } = {}) {
  if (!node || !Array.isArray(selectors) || selectors.length === 0) return false;
  let cur = node.nodeType === 1 ? node : node.parentElement || node.parentNode;
  let hops = 0;
  while (cur && cur.nodeType === 1 && hops < maxHops) {
    hops += 1;
    for (let i = 0; i < selectors.length; i += 1) {
      if (matchesDomSelector(cur, selectors[i], getAttr)) return true;
    }
    cur = cur.parentElement || cur.parentNode;
  }
  return false;
}

module.exports = {
  isNodeIgnored,
  isElementInsideIgnored,
  matchesDomSelector,
  isInsideSelectorList,
};
