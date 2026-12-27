'use strict';

/**
 * Shadow-DOM-aware Ignore & No-Translate Guard.
 *
 * - Safely uses `evt.composedPath()` when available (handles real ShadowRoot events
 *   as well as mock unit-test events that omit `composedPath`).
 * - Walks across ShadowRoot host boundaries (`node.parentNode || node.host`) in linear O(D)
 *   time using a shared visited set to avoid duplicate ancestor traversal.
 */

const {
  _Set,
  _SetAdd,
  _SetHas,
  _SetSize,
  _ArrayIsArray,
  _String,
  _StringTrim,
  _StringToLowerCase,
  _StringEndsWith,
  _RegExpExec,
  _ObjectHasOwn,
  getOwn,
  reportSafeWarn,
  _Boolean,
} = require('./primordials');

/**
 * Checks whether single node ignored.
 *
 * @param {unknown} cur
 * @param {unknown[]} extraAttrs
 * @param {unknown} ignoreSet
 * @returns {boolean}
 */
function isSingleNodeIgnored(cur, extraAttrs, ignoreSet) {
  if (ignoreSet && _SetSize(ignoreSet) > 0 && _SetHas(ignoreSet, cur)) return true;
  if (typeof cur.getAttribute === 'function') {
    if (
      cur.getAttribute('translate') === 'no' ||
      cur.getAttribute('data-addon-host-no-translate') === 'true' ||
      cur.getAttribute('data-addon-host-slot') !== null
    ) {
      return true;
    }
    for (let i = 0; i < extraAttrs.length; i += 1) {
      if (!_ObjectHasOwn(extraAttrs, i)) continue;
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
      if (_SetHas(visited, cur)) return false;
      _SetAdd(visited, cur);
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
  const s = new _Set();
  for (let i = 0; i < arr.length; i += 1) {
    if (_ObjectHasOwn(arr, i)) _SetAdd(s, arr[i]);
  }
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
  const ignoreSet = _ArrayIsArray(ignoreElements) && ignoreElements.length > 0 ? buildSetFromArray(ignoreElements) : null;
  const extraAttrs = _ArrayIsArray(extraNoTranslateAttributes) ? extraNoTranslateAttributes : [];
  return walkAncestorsIgnored(node, extraAttrs, ignoreSet, null);
}

/**
 * Checks whether element inside ignored.
 *
 * @param {Record<string, unknown>} nodeOrEvent
 * @param {{ extraNoTranslateAttributes?: unknown[], ignoreElements?: unknown[] }} [options]
 * @returns {boolean}
 */
function isElementInsideIgnored(nodeOrEvent, options) {
  if (!nodeOrEvent) return false;
  const extraNoTranslateAttributes = getOwn(options, 'extraNoTranslateAttributes');
  const ignoreElements = getOwn(options, 'ignoreElements');
  const ignoreSet = _ArrayIsArray(ignoreElements) && ignoreElements.length > 0 ? buildSetFromArray(ignoreElements) : null;
  const extraAttrs = _ArrayIsArray(extraNoTranslateAttributes) ? extraNoTranslateAttributes : [];

  // Distinguish DOM nodes (e.g. <a>, <form>, <area>, <base> which have a `.target` property) from Events
  const isDomNode = typeof nodeOrEvent.nodeType === 'number';
  if (!isDomNode && typeof nodeOrEvent === 'object' && (_ObjectHasOwn(nodeOrEvent, 'target') || typeof nodeOrEvent.composedPath === 'function')) {
    let pathNodes = [];
    if (typeof nodeOrEvent.composedPath === 'function') {
      const rawPath = nodeOrEvent.composedPath();
      pathNodes =
        _ArrayIsArray(rawPath) || (rawPath && typeof rawPath === 'object' && typeof rawPath.length === 'number')
          ? rawPath
          : [];
    } else if (_ObjectHasOwn(nodeOrEvent, 'target') && nodeOrEvent.target) {
      pathNodes = [nodeOrEvent.target];
    }
    const visited = new _Set();
    for (let i = 0; i < pathNodes.length; i += 1) {
      if (!_ObjectHasOwn(pathNodes, i)) continue;
      const n = pathNodes[i];
      if (!n) continue;
      if (walkAncestorsIgnored(n, extraAttrs, ignoreSet, visited)) return true;
    }
    return false;
  }

  return walkAncestorsIgnored(nodeOrEvent, extraAttrs, ignoreSet, null);
}

const SIMPLE_ATTR_SELECTOR_RE = /^([a-zA-Z0-9_-]+)?\[([^=\]$]+)(?:(\$=|=)"([^"]*)")?]$/;

/**
 * Returns whether dom selector.
 *
 * @param {Record<string, unknown>} el
 * @param {Record<string, unknown>} sel
 * @param {((el: unknown, attr: string) => unknown) | null} [getAttr]
 * @returns {boolean}
 */
function matchesDomSelector(el, sel, getAttr = null) {
  if (!el || el.nodeType !== 1 || typeof sel !== 'string') return false;
  const trimmed = _StringTrim(sel);
  if (!trimmed) return false;
  if (typeof el.matches === 'function') {
    try {
      return _Boolean(el.matches(trimmed));
    } catch (err) {
      reportSafeWarn('ignore-guard:matchesSelector', err);
    }
  }
  const attrMatch = _RegExpExec(SIMPLE_ATTR_SELECTOR_RE, trimmed);
  if (attrMatch) {
    if (attrMatch[1] && _StringToLowerCase(_String(el.tagName || '')) !== _StringToLowerCase(attrMatch[1])) {
      return false;
    }
    let val = null;
    if (typeof getAttr === 'function') {
      val = getAttr(el, attrMatch[2]);
    } else if (typeof el.getAttribute === 'function') {
      val = el.getAttribute(attrMatch[2]);
    }
    if (val === null || val === undefined) return false;
    if (attrMatch[3] === '$=') return _StringEndsWith(_String(val), attrMatch[4]);
    return attrMatch[3] === undefined || val === attrMatch[4];
  }
  return _StringToLowerCase(_String(el.tagName || '')) === _StringToLowerCase(trimmed);
}

/**
 * Checks whether inside selector list.
 *
 * @param {Record<string, unknown>} node
 * @param {unknown[]} selectors
 * @param {{ getAttr?: unknown | null, maxHops?: number }} [options]
 * @returns {boolean}
 */
function isInsideSelectorList(node, selectors, options) {
  if (!node || !_ArrayIsArray(selectors) || selectors.length === 0) return false;
  const rawGetAttr = getOwn(options, 'getAttr');
  const getAttr = typeof rawGetAttr === 'function' ? rawGetAttr : null;
  const rawMaxHops = getOwn(options, 'maxHops');
  const maxHops = typeof rawMaxHops === 'number' ? rawMaxHops : 128;
  let cur = node.nodeType === 1 ? node : node.parentElement || node.parentNode;
  let hops = 0;
  while (cur && cur.nodeType === 1 && hops < maxHops) {
    hops += 1;
    for (let i = 0; i < selectors.length; i += 1) {
      if (!_ObjectHasOwn(selectors, i)) continue;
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
