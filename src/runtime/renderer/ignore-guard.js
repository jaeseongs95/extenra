'use strict';

/**
 * Shadow-DOM-aware Ignore & No-Translate Guard.
 *
 * - Safely uses `evt.composedPath()` when available (handles real ShadowRoot events
 *   as well as mock unit-test events that omit `composedPath`).
 * - Walks across ShadowRoot host boundaries (`node.parentNode || node.host`) in linear O(D)
 *   time using a shared visited set to avoid duplicate ancestor traversal.
 */

/**
 * Checks whether single node ignored.
 *
 * @param {unknown} cur
 * @param {unknown[]} extraAttrs
 * @param {unknown} ignoreSet
 * @returns {boolean}
 */
function isSingleNodeIgnored(cur, extraAttrs, ignoreSet) {
  if (ignoreSet && ignoreSet.size > 0 && ignoreSet.has(cur)) return true;
  if (typeof cur.getAttribute === 'function') {
    if (
      cur.getAttribute('translate') === 'no' ||
      cur.getAttribute('data-addon-host-no-translate') === 'true' ||
      cur.getAttribute('data-addon-host-slot') !== null
    ) {
      return true;
    }
    for (let i = 0; i < extraAttrs.length; i += 1) {
      const attrVal = cur.getAttribute(extraAttrs[i]);
      if (attrVal !== null && attrVal !== 'false') return true;
    }
  }
  return false;
}

function walkAncestorsIgnored(node, extraAttrs, ignoreSet, visited) {
  let cur = node;
  let guard = 0;
  while (cur && guard < 128) {
    if (visited) {
      if (visited.has(cur)) return false;
      visited.add(cur);
    }
    guard += 1;
    if (isSingleNodeIgnored(cur, extraAttrs, ignoreSet)) return true;
    const nextParent = cur.parentNode;
    if (nextParent) {
      cur = nextParent;
    } else if (cur.host) {
      cur = cur.host;
    } else {
      break;
    }
  }
  return false;
}

function buildSetFromArray(arr) {
  const s = new Set();
  for (let i = 0; i < arr.length; i += 1) s.add(arr[i]);
  return s;
}

/**
 * Checks whether node ignored.
 *
 * @param {Record<string, unknown>} node
 * @param {unknown[]} [extraNoTranslateAttributes]
 * @param {unknown[]} [ignoreElements]
 * @returns {boolean}
 */
function isNodeIgnored(node, extraNoTranslateAttributes = [], ignoreElements = []) {
  const ignoreSet = Array.isArray(ignoreElements) && ignoreElements.length > 0 ? buildSetFromArray(ignoreElements) : null;
  const extraAttrs = Array.isArray(extraNoTranslateAttributes) ? extraNoTranslateAttributes : [];
  return walkAncestorsIgnored(node, extraAttrs, ignoreSet, null);
}

/**
 * Checks whether element inside ignored.
 *
 * @param {Record<string, unknown>} nodeOrEvent
 * @param {{ extraNoTranslateAttributes?: unknown[], ignoreElements?: unknown[] }} [options]
 * @returns {boolean}
 */
function isElementInsideIgnored(nodeOrEvent, { extraNoTranslateAttributes = [], ignoreElements = [] } = {}) {
  if (!nodeOrEvent) return false;
  const ignoreSet = Array.isArray(ignoreElements) && ignoreElements.length > 0 ? buildSetFromArray(ignoreElements) : null;
  const extraAttrs = Array.isArray(extraNoTranslateAttributes) ? extraNoTranslateAttributes : [];

  // Distinguish DOM nodes (e.g. <a>, <form>, <area>, <base> which have a `.target` property) from Events
  const isDomNode = typeof nodeOrEvent.nodeType === 'number';
  if (!isDomNode && typeof nodeOrEvent === 'object' && ('target' in nodeOrEvent || typeof nodeOrEvent.composedPath === 'function')) {
    let pathNodes = [];
    if (typeof nodeOrEvent.composedPath === 'function') {
      pathNodes = nodeOrEvent.composedPath();
    } else if (nodeOrEvent.target) {
      pathNodes = [nodeOrEvent.target];
    }
    const visited = new Set();
    for (let i = 0; i < pathNodes.length; i += 1) {
      const n = pathNodes[i];
      if (!n) continue;
      if (walkAncestorsIgnored(n, extraAttrs, ignoreSet, visited)) return true;
    }
    return false;
  }

  return walkAncestorsIgnored(nodeOrEvent, extraAttrs, ignoreSet, null);
}

const SIMPLE_ATTR_SELECTOR_RE = /^([a-zA-Z0-9_-]+)?\[([^=\]$]+)(?:(\$=|=)"([^"]*)")?\]$/;

/**
 * Returns whether dom selector.
 *
 * @param {Record<string, unknown>} el
 * @param {Record<string, unknown>} sel
 * @param {string | null} [getAttr]
 * @returns {boolean}
 */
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
    let val = null;
    if (typeof getAttr === 'function') {
      val = getAttr(el, attrMatch[2]);
    } else if (typeof el.getAttribute === 'function') {
      val = el.getAttribute(attrMatch[2]);
    }
    if (val === null || val === undefined) return false;
    if (attrMatch[3] === '$=') return String(val).endsWith(attrMatch[4]);
    return attrMatch[3] === undefined || val === attrMatch[4];
  }
  return String(el.tagName || '').toLowerCase() === trimmed.toLowerCase();
}

/**
 * Checks whether inside selector list.
 *
 * @param {Record<string, unknown>} node
 * @param {unknown[]} selectors
 * @param {{ getAttr?: unknown | null, maxHops?: number }} [options]
 * @returns {boolean}
 */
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
