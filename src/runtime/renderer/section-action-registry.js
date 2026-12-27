'use strict';

/**
 * Vendor-neutral Tier-1 Declarative Section Action Registry (v3.3.0 — SOLID #0).
 *
 * - Lets plugins register host-styled action buttons on declarative host section targets
 *   (configured exclusively in `HostProfile.uiSectionTargets` — zero vendor literals here).
 * - Strictly ZERO HTML sinks (`innerHTML` / `outerHTML` / `insertAdjacentHTML` = 0).
 * - Mounts a single debounced `MutationObserver` ONLY while at least 1 action is registered,
 *   re-attaching seamlessly across SPA re-renders and disconnecting automatically on empty/dispose.
 * - Enforces `ev.isTrusted !== false` on user clicks.
 */

const { isInsideSelectorList } = require('./ignore-guard');
const { THEME_MODES, HOST_SURFACES } = require('../../core/domain-enums');
const {
  _ObjectCreate,
  _ObjectFreeze,
  _ObjectKeys,
  _ObjectHasOwn,
  _ArrayIsArray,
  _ArrayFilter,
  _ArrayMap,
  _ArrayIncludes,
  _ArrayIndexOf,
  _ArraySort,
  _ArrayJoin,
  _Map,
  _MapGet,
  _MapSet,
  _MapHas,
  _MapDelete,
  _MapClear,
  _MapForEach,
  _MapSize,
  _Set,
  _SetAdd,
  _SetHas,
  _SetForEach,
  _NumberIsFinite,
  _MathMin,
  _String,
  _StringTrim,
  _StringToLowerCase,
  _StringToUpperCase,
  _StringSlice,
  _StringReplace,
  _Error,
  pushSafeOwn: pushSafe,
  getOwn,
  getNestedMap,
  hasNestedMap,
  setNestedMap,
  deleteNestedMap,
  freezeNullDict,
  regexTestSafe,
  captureSafeTimers,
  safeFormatErrorMessage,
  reportSafeWarn,
  _Boolean,
  _Number,
  _NumberIsInteger,
  isTrustedUiEvent,
} = require('./primordials');

const SECTION_INSERT_POSITIONS = freezeNullDict({
  BEFORE_FIRST_CHILD: 'before-first-child',
  BEFORE_NODE: 'before-node',
  PREPEND: 'prepend',
  APPEND: 'append',
});

const _WHITESPACE_RE = /\s+/g;
const _SINGLE_WS_RE = /\s/;
const _NativeMutationObserver =
  typeof globalThis !== 'undefined' && typeof globalThis.MutationObserver === 'function'
    ? globalThis.MutationObserver
    : null;
function snapshotArrayLike(list) {
  const out = [];
  if (!list || typeof list.length !== 'number') return out;
  for (let i = 0; i < list.length; i += 1) pushSafe(out, list[i]);
  return out;
}
function resolveMutationObserver(win) {
  if (win && win !== globalThis && typeof win.MutationObserver === 'function') return win.MutationObserver;
  return _NativeMutationObserver || (win && typeof win.MutationObserver === 'function' ? win.MutationObserver : null);
}

const SAFE_ACTION_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,63}$/;
const SAFE_TARGET_ID_RE = /^[a-z0-9][a-z0-9._-]{1,95}$/;
const SECTION_STYLE_ATTR = 'data-addon-host-section-action-style';
const SECTION_GROUP_ATTR = 'data-addon-host-section-actions';
const SECTION_BTN_ATTR = 'data-addon-host-section-action-btn';

function normalizeText(value) {
  return _StringToLowerCase(_StringTrim(_StringReplace(_String(value || ''), _WHITESPACE_RE, ' ')));
}

function buildSectionActionCss(mode) {
  const isLight = mode === THEME_MODES.LIGHT;
  const bg = isLight ? 'rgba(15, 23, 42, 0.05)' : 'rgba(255, 255, 255, 0.06)';
  const hoverBg = isLight ? 'rgba(15, 23, 42, 0.1)' : 'rgba(255, 255, 255, 0.12)';
  const border = 'var(--ag-border-strong, #64748b)';
  const text = isLight ? '#0f172a' : '#f1f5f9';
  const badgeBg = isLight ? 'rgba(37, 99, 235, 0.12)' : 'rgba(56, 189, 248, 0.16)';
  const badgeFg = isLight ? '#1d4ed8' : '#7dd3fc';
  return `
[${SECTION_GROUP_ATTR}] {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}
[${SECTION_BTN_ATTR}] {
  appearance: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: 30px;
  padding: 5px 11px;
  border-radius: 7px;
  border: 1px solid ${border};
  background: ${bg};
  color: ${text};
  font-family: inherit;
  font-size: 12px;
  font-weight: 500;
  line-height: 1.25;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color 140ms ease, border-color 140ms ease, opacity 140ms ease;
}
[${SECTION_BTN_ATTR}]:hover:not(:disabled) {
  background: ${hoverBg};
}
[${SECTION_BTN_ATTR}]:focus-visible {
  outline: 2px solid var(--ag-focus-ring-solid, #60a5fa);
  outline-offset: 2px;
}
[${SECTION_BTN_ATTR}]:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
[${SECTION_BTN_ATTR}] .ag-sec-act-badge {
  display: inline-flex;
  align-items: center;
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 600;
  background: ${badgeBg};
  color: ${badgeFg};
}
@media (prefers-reduced-motion: reduce) {
  [${SECTION_BTN_ATTR}] { transition: none; }
}
`;
}

function applyShieldAttrs(el, extraNoTranslateAttributes) {
  if (!el || typeof el.setAttribute !== 'function') return;
  el.setAttribute('translate', 'no');
  el.setAttribute('data-addon-host-no-translate', 'true');
  el.setAttribute('data-addon-host-ignore', 'true');
  if (_ArrayIsArray(extraNoTranslateAttributes)) {
    for (let i = 0; i < extraNoTranslateAttributes.length; i += 1) {
      if (!_ObjectHasOwn(extraNoTranslateAttributes, i)) continue;
      const attr = extraNoTranslateAttributes[i];
      if (typeof attr === 'string' && attr) {
        try {
          el.setAttribute(attr, 'true');
        } catch (err) {
          reportSafeWarn(`section-action-registry:shieldAttr:${attr}`, err);
        }
      }
    }
  }
}

const DEFAULT_LABEL_SELECTORS = 'h1, h2, h3, h4, h5, h6, [role="heading"], button, span, summary';
const DEFAULT_EXCLUDE_ANCESTORS = ['aside', 'nav', 'pre', 'code', '[contenteditable="true"]'];
const MAX_LABEL_TEXT_LEN = 64;

function stripCountSuffix(txt) {
  let end = txt.length;
  while (end > 0 && regexTestSafe(_SINGLE_WS_RE, txt[end - 1])) end -= 1;
  if (end === 0) return '';
  if (txt[end - 1] === ')') {
    let idx = end - 1;
    while (idx > 0 && regexTestSafe(_SINGLE_WS_RE, txt[idx - 1])) idx -= 1;
    const digitsEnd = idx;
    while (idx > 0 && txt[idx - 1] >= '0' && txt[idx - 1] <= '9') idx -= 1;
    if (idx < digitsEnd) {
      while (idx > 0 && regexTestSafe(_SINGLE_WS_RE, txt[idx - 1])) idx -= 1;
      if (idx > 0 && txt[idx - 1] === '(') {
        return _StringTrim(_StringSlice(txt, 0, idx - 1));
      }
    }
    return _StringSlice(txt, 0, end);
  }
  const digitsEnd = end;
  while (end > 0 && txt[end - 1] >= '0' && txt[end - 1] <= '9') end -= 1;
  if (end < digitsEnd) {
    return _StringTrim(_StringSlice(txt, 0, end));
  }
  return _StringSlice(txt, 0, digitsEnd);
}

function buildExcludeList(excludeSelectors, defaultExcludes = []) {
  const seen = new _Set();
  _SetAdd(seen, '[data-addon-host-ignore]');
  _SetAdd(seen, `[${SECTION_GROUP_ATTR}]`);
  for (let i = 0; i < DEFAULT_EXCLUDE_ANCESTORS.length; i += 1) {
    _SetAdd(seen, DEFAULT_EXCLUDE_ANCESTORS[i]);
  }
  const sources = [defaultExcludes, excludeSelectors];
  for (let s = 0; s < sources.length; s += 1) {
    const list = sources[s];
    if (!_ArrayIsArray(list)) continue;
    for (let i = 0; i < list.length; i += 1) {
      if (!_ObjectHasOwn(list, i)) continue;
      if (typeof list[i] === 'string' && _StringTrim(list[i])) {
        _SetAdd(seen, _StringTrim(list[i]));
      }
    }
  }
  const out = [];
  _SetForEach(seen, (val) => {
    pushSafe(out, val);
  });
  return out;
}

function matchesHeadingText(rawText, headingSet, allowCountSuffix) {
  const txt = normalizeText(rawText);
  if (!txt || txt.length > MAX_LABEL_TEXT_LEN) return false;
  if (_SetHas(headingSet, txt)) return true;
  if (allowCountSuffix !== false) {
    const stripped = stripCountSuffix(txt);
    if (stripped && _SetHas(headingSet, stripped)) return true;
  }
  return false;
}

function isInteractiveNode(node) {
  if (!node || node.nodeType !== 1) return false;
  const tag = _StringToUpperCase(_String(node.tagName || ''));
  if (tag === 'BUTTON' || tag === 'A') return true;
  return typeof node.getAttribute === 'function' && node.getAttribute('role') === 'button';
}

function findHeaderRowMount(matchedEl, doc, targetConfig) {
  const rawMaxDepth = getOwn(targetConfig, 'maxParentDepth');
  const maxDepth =
    _NumberIsInteger(rawMaxDepth) && rawMaxDepth >= 1
      ? _MathMin(8, rawMaxDepth)
      : 5;
  const requireSiblingActions = getOwn(targetConfig, 'requireSiblingActions') === true;

  let branch = matchedEl;
  let row = branch ? branch.parentElement || branch.parentNode : null;

  for (let depth = 1; depth <= maxDepth && row && row.nodeType === 1; depth += 1) {
    if (row === doc || row === doc.body || row === doc.documentElement) {
      break;
    }
    const rawChildren = _ArrayFilter(
      snapshotArrayLike(row.children || row.childNodes || []),
      (node) =>
        node &&
        node.nodeType === 1 &&
        !(typeof node.getAttribute === 'function' && node.getAttribute(SECTION_GROUP_ATTR))
    );
    const branchIdx = _ArrayIndexOf(rawChildren, branch);
    const siblings = _ArrayFilter(rawChildren, (node) => node !== branch);

    // Priority 1: sibling container (div/span/nav) holding interactive buttons on the same header row
    for (let i = siblings.length - 1; i >= 0; i -= 1) {
      const sib = siblings[i];
      const tag = _StringToUpperCase(_String(sib.tagName || ''));
      if (tag === 'DIV' || tag === 'SPAN' || tag === 'NAV') {
        const hasInteractive =
          typeof sib.querySelector === 'function' && _Boolean(sib.querySelector('button, a, [role="button"]'));
        if (hasInteractive) {
          return {
            container: sib,
            insertPosition: getOwn(targetConfig, 'insertPosition') || SECTION_INSERT_POSITIONS.BEFORE_FIRST_CHILD,
          };
        }
      }
    }

    // Priority 2: direct interactive button/link siblings on the same header row
    let firstDirectInteractive = null;
    for (let i = 0; i < rawChildren.length; i += 1) {
      const child = rawChildren[i];
      if (child === branch) continue;
      if (isInteractiveNode(child)) {
        if (branchIdx !== -1 && i > branchIdx) {
          firstDirectInteractive = child;
          break;
        }
        if (!firstDirectInteractive) firstDirectInteractive = child;
      }
    }
    if (firstDirectInteractive) {
      return {
        container: row,
        insertPosition: SECTION_INSERT_POSITIONS.BEFORE_NODE,
        referenceNode: firstDirectInteractive,
      };
    }

    branch = row;
    row = branch.parentElement || branch.parentNode;
  }

  if (requireSiblingActions) {
    return null;
  }

  const directParent = matchedEl.parentElement || matchedEl.parentNode;
  if (!directParent || directParent === doc || directParent === doc.body || directParent === doc.documentElement) {
    return null;
  }
  return {
    container: directParent,
    insertPosition: SECTION_INSERT_POSITIONS.APPEND,
  };
}

function resolveTargetMountPoint(doc, targetConfig, defaultExcludeAncestorSelectors = []) {
  if (!doc || !targetConfig || typeof targetConfig !== 'object') return null;
  const rawRootSels = getOwn(targetConfig, 'rootSelectors');
  const rootSelectors = _ArrayIsArray(rawRootSels) ? rawRootSels : [];
  let root = null;
  if (rootSelectors.length > 0 && typeof doc.querySelector === 'function') {
    for (let i = 0; i < rootSelectors.length; i += 1) {
      if (!_ObjectHasOwn(rootSelectors, i)) continue;
      const sel = rootSelectors[i];
      if (typeof sel !== 'string' || !_StringTrim(sel)) continue;
      try {
        const hit = doc.querySelector(sel);
        if (hit) {
          root = hit;
          break;
        }
      } catch (err) {
        reportSafeWarn('section-action-registry:rootSelector', err);
      }
    }
    if (!root) {
      if (getOwn(targetConfig, 'fallbackToDocumentRoot') === true) {
        root = doc.body || doc.documentElement || doc;
      } else {
        return null;
      }
    }
  } else {
    root = doc.body || doc.documentElement || doc;
  }

  const rawContainerSels = getOwn(targetConfig, 'containerSelectors');
  const containerSelectors = _ArrayIsArray(rawContainerSels) ? rawContainerSels : [];
  if (containerSelectors.length > 0 && root && typeof root.querySelector === 'function') {
    for (let i = 0; i < containerSelectors.length; i += 1) {
      if (!_ObjectHasOwn(containerSelectors, i)) continue;
      const sel = containerSelectors[i];
      if (typeof sel !== 'string' || !_StringTrim(sel)) continue;
      try {
        const hit = root.querySelector(sel);
        if (hit) {
          return {
            container: hit,
            insertPosition: getOwn(targetConfig, 'insertPosition') || SECTION_INSERT_POSITIONS.BEFORE_FIRST_CHILD,
          };
        }
      } catch (err) {
        reportSafeWarn('section-action-registry:containerSelector', err);
      }
    }
  }

  const rawHeadingTexts = getOwn(targetConfig, 'headingTexts');
  const headingTexts = _ArrayIsArray(rawHeadingTexts)
    ? _ArrayFilter(_ArrayMap(rawHeadingTexts, (t) => normalizeText(t)), _Boolean)
    : [];
  if (headingTexts.length === 0 || !root || typeof root.querySelectorAll !== 'function') {
    return null;
  }
  const headingSet = new _Set();
  for (let i = 0; i < headingTexts.length; i += 1) _SetAdd(headingSet, headingTexts[i]);

  const rawLabelSels = getOwn(targetConfig, 'labelSelectors');
  const labelSelectorStr =
    _ArrayIsArray(rawLabelSels) && rawLabelSels.length > 0
      ? _ArrayJoin(_ArrayFilter(rawLabelSels, (s) => typeof s === 'string' && _StringTrim(s)), ', ')
      : DEFAULT_LABEL_SELECTORS;
  const allowCountSuffix = getOwn(targetConfig, 'allowCountSuffix') !== false;
  const allExcludes = buildExcludeList(getOwn(targetConfig, 'excludeAncestorSelectors'), defaultExcludeAncestorSelectors);

  let candidates;
  try {
    candidates = snapshotArrayLike(root.querySelectorAll(labelSelectorStr || DEFAULT_LABEL_SELECTORS));
  } catch (_e) {
    reportSafeWarn('section-action-registry:queryLabelCandidates', _e);
    candidates = [];
  }

  const matched = [];
  const matchedSet = new _Set();
  for (let i = 0; i < candidates.length; i += 1) {
    const el = candidates[i];
    if (!el) continue;
    if (!matchesHeadingText(el.textContent, headingSet, allowCountSuffix)) continue;
    if (isInsideSelectorList(el, allExcludes)) continue;
    pushSafe(matched, el);
    _SetAdd(matchedSet, el);
  }
  if (matched.length === 0) return null;

  // Prefer innermost matching nodes first (e.g., <span>MCP 서버</span> before its wrapping <button>)
  const outerSet = new _Set();
  for (let i = 0; i < matched.length; i += 1) {
    let p = matched[i] ? matched[i].parentElement || matched[i].parentNode : null;
    let guard = 0;
    while (p && guard < 128) {
      guard += 1;
      if (_SetHas(matchedSet, p)) _SetAdd(outerSet, p);
      p = p.parentElement || p.parentNode;
    }
  }
  const innermost = [];
  const outer = [];
  for (let i = 0; i < matched.length; i += 1) {
    const el = matched[i];
    if (_SetHas(outerSet, el)) {
      pushSafe(outer, el);
    } else {
      pushSafe(innermost, el);
    }
  }
  const ordered = [];
  for (let i = 0; i < innermost.length; i += 1) pushSafe(ordered, innermost[i]);
  for (let i = 0; i < outer.length; i += 1) pushSafe(ordered, outer[i]);

  for (let i = 0; i < ordered.length; i += 1) {
    const mount = findHeaderRowMount(ordered[i], doc, targetConfig);
    if (mount && mount.container) return mount;
  }
  return null;
}

function syncOptionalSpan(doc, btn, currentEl, value, className, insertBeforeEl) {
  if (value) {
    if (!currentEl) {
      const span = doc.createElement('span');
      span.className = className;
      if (insertBeforeEl) {
        span.setAttribute('aria-hidden', 'true');
        btn.insertBefore(span, insertBeforeEl);
      } else {
        btn.appendChild(span);
      }
      span.textContent = value;
      return span;
    }
    if (currentEl.textContent !== value) currentEl.textContent = value;
    return currentEl;
  }
  if (currentEl && currentEl.parentNode === btn) {
    btn.removeChild(currentEl);
  }
  return null;
}

function isExactChildList(parent, expected) {
  const current = snapshotArrayLike(parent.childNodes || []);
  if (current.length !== expected.length) return false;
  for (let i = 0; i < expected.length; i += 1) {
    if (current[i] !== expected[i]) return false;
  }
  return true;
}

function reconcileGroupChildren(grp, desiredButtons) {
  if (isExactChildList(grp, desiredButtons)) return;
  const desiredSet = new _Set();
  for (let i = 0; i < desiredButtons.length; i += 1) _SetAdd(desiredSet, desiredButtons[i]);
  const existing = snapshotArrayLike(grp.childNodes || []);
  for (let i = 0; i < existing.length; i += 1) {
    if (!_SetHas(desiredSet, existing[i])) {
      grp.removeChild(existing[i]);
    }
  }
  for (let i = 0; i < desiredButtons.length; i += 1) {
    const expected = desiredButtons[i];
    const currentAt = grp.childNodes[i];
    if (currentAt === expected) continue;
    if (currentAt && typeof grp.insertBefore === 'function') {
      grp.insertBefore(expected, currentAt);
    } else {
      grp.appendChild(expected);
    }
  }
}

/**
 * Creates and returns a configured section action registry instance.
 *
 * @param {Document} doc
 * @param {Window & typeof globalThis} win
 * @param {{ uiSectionTargets?: Record<string, unknown>, defaultExcludeAncestorSelectors?: string[], themeAndI18n?: Record<string, unknown> | null, extraNoTranslateAttributes?: string[], surface?: string, onError?: unknown | null }} [options]
 * @returns {Record<string, unknown>}
 */
function createSectionActionRegistry(doc, win, options) {
  const rawUiSectionTargets = getOwn(options, 'uiSectionTargets');
  const uiSectionTargets = rawUiSectionTargets && typeof rawUiSectionTargets === 'object' ? rawUiSectionTargets : {};
  const rawDefaultExcludes = getOwn(options, 'defaultExcludeAncestorSelectors');
  const defaultExcludeAncestorSelectors = _ArrayIsArray(rawDefaultExcludes) ? rawDefaultExcludes : [];
  const themeAndI18n = getOwn(options, 'themeAndI18n') || null;
  const rawExtraNoTranslate = getOwn(options, 'extraNoTranslateAttributes');
  const extraNoTranslateAttributes = _ArrayIsArray(rawExtraNoTranslate) ? rawExtraNoTranslate : [];
  const rawSurface = getOwn(options, 'surface');
  const surface = rawSurface !== undefined ? rawSurface : HOST_SURFACES.DESKTOP;
  const rawOnError = getOwn(options, 'onError');
  const onError = typeof rawOnError === 'function' ? rawOnError : null;
  function reportActionError(contextLabel, err) {
    if (typeof onError === 'function') {
      try {
        onError(contextLabel, err);
        return;
      } catch (cbErr) {
        reportSafeWarn(`section-action-registry:${contextLabel}:onError`, cbErr);
      }
    }
    reportSafeWarn(`section-action-registry:${contextLabel}`, err);
  }
  const timers = captureSafeTimers(win);
  const targetsConfig = uiSectionTargets && typeof uiSectionTargets === 'object' ? uiSectionTargets : {};
  const baseExcludeSelectors = _ArrayIsArray(defaultExcludeAncestorSelectors) ? defaultExcludeAncestorSelectors : [];
  const itemsByPlugin = new _Map(); // pluginId -> Map<actionId, record>
  const forEachItem = (cb) => {
    _MapForEach(itemsByPlugin, (subMap) => {
      _MapForEach(subMap, (rec) => { cb(rec); });
    });
  };
  let itemCount = 0;
  const _SAFE_ERR_CODE_RE = /^ERR_[A-Z0-9_]+$/;
  const mountedGroups = new _Map(); // target -> wrapperEl
  const excludeListCache = new _Map(); // target -> string[]
  let observer = null;
  let syncTimer = null;
  let styleEl = null;
  let unsubTheme = null;
  let unsubLocale = null;
  let disposed = false;

  function ensureStyle() {
    if (!doc || typeof doc.createElement !== 'function') return;
    const mode = themeAndI18n && typeof themeAndI18n.getSnapshot === 'function' ? themeAndI18n.getSnapshot().mode : THEME_MODES.DARK;
    const css = buildSectionActionCss(mode);
    if (styleEl && styleEl.isConnected !== false) {
      if (styleEl.textContent !== css) styleEl.textContent = css;
      return;
    }
    const existing = typeof doc.querySelector === 'function' ? doc.querySelector(`style[${SECTION_STYLE_ATTR}="1"]`) : null;
    if (existing) {
      styleEl = existing;
      if (styleEl.textContent !== css) styleEl.textContent = css;
      return;
    }
    const parent = doc.head || doc.documentElement || doc.body;
    if (!parent || typeof parent.appendChild !== 'function') return;
    const el = doc.createElement('style');
    el.setAttribute(SECTION_STYLE_ATTR, '1');
    el.setAttribute('data-addon-host-ignore', 'true');
    el.textContent = css;
    parent.appendChild(el);
    styleEl = el;
  }

  function isMountedGroupLive(grp) {
    if (!grp || !grp.parentNode || grp.isConnected === false || grp.parentNode.isConnected === false) {
      return false;
    }
    const root = doc.body || doc.documentElement;
    if (root) {
      let cur = grp.parentNode;
      while (cur) {
        if (cur === root) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    return true;
  }

  function isOwnedNode(node) {
    if (!node) return false;
    if (node === styleEl) return true;
    let owned = false;
    _MapForEach(mountedGroups, (grp) => {
      if (owned) return;
      if (node === grp || (typeof grp.contains === 'function' && grp.contains(node))) {
        owned = true;
      }
    });
    return owned;
  }

  function buildUnmountedExcludeLists() {
    const seenTargets = new _Set();
    const excludeLists = [];
    forEachItem((rec) => {
      const target = rec && rec.target;
      if (!target || _SetHas(seenTargets, target)) return;
      _SetAdd(seenTargets, target);
      const grp = _MapGet(mountedGroups, target);
      if (isMountedGroupLive(grp)) return;
      let cached = _MapGet(excludeListCache, target);
      if (!cached) {
        const cfg = _ObjectHasOwn(targetsConfig, target) ? targetsConfig[target] : null;
        cached = buildExcludeList(getOwn(cfg, 'excludeAncestorSelectors'), baseExcludeSelectors);
        _MapSet(excludeListCache, target, cached);
      }
      pushSafe(excludeLists, cached);
    });
    return excludeLists;
  }

  function isMutationIgnoredWithPrecomputed(targetNode, unmountedExcludeLists) {
    if (isOwnedNode(targetNode)) return true;
    for (let j = 0; j < unmountedExcludeLists.length; j += 1) {
      if (!isInsideSelectorList(targetNode, unmountedExcludeLists[j])) return false;
    }
    return true;
  }

  function isSelfOnlyMutations(mutations) {
    if (!_ArrayIsArray(mutations) || mutations.length === 0) return false;
    const unmountedExcludeLists = buildUnmountedExcludeLists();
    for (let i = 0; i < mutations.length; i += 1) {
      if (!_ObjectHasOwn(mutations, i)) continue;
      const m = mutations[i];
      if (!m || !m.target || !isMutationIgnoredWithPrecomputed(m.target, unmountedExcludeLists)) return false;
    }
    return true;
  }

  function drainObserverRecords() {
    if (observer && typeof observer.takeRecords === 'function') {
      try {
        observer.takeRecords();
      } catch (err) {
        reportActionError('drainObserverRecords', err);
      }
    }
  }

  function disconnectObserver() {
    if (syncTimer) {
      if (timers.clearTimeout) timers.clearTimeout(syncTimer);
      syncTimer = null;
    }
    if (observer) {
      try {
        observer.disconnect();
      } catch (err) {
        reportActionError('disconnectObserver', err);
      }
      observer = null;
    }
  }

  function ensureObserver() {
    if (disposed || observer || itemCount === 0) return;
    const MO = resolveMutationObserver(win);
    const observeTarget = doc && (doc.body || doc.documentElement);
    if (typeof MO !== 'function' || !observeTarget) return;
    observer = new MO((mutations) => {
      if (disposed || syncTimer || isSelfOnlyMutations(mutations)) return;
      syncTimer = timers.setTimeout
        ? timers.setTimeout(() => {
            syncTimer = null;
            if (!disposed) syncDomNow();
          }, 30)
        : null;
    });
    try {
      const obsOpts = _ObjectCreate(null);
      obsOpts.childList = true;
      obsOpts.subtree = true;
      observer.observe(observeTarget, obsOpts);
    } catch (_e) {
      reportActionError('observerObserve', _e);
      observer = null;
    }
  }

  function removeGroupForTarget(target) {
    const grp = _MapGet(mountedGroups, target);
    if (grp && grp.parentNode && typeof grp.parentNode.removeChild === 'function') {
      try {
        grp.parentNode.removeChild(grp);
      } catch (err) {
        reportActionError('removeGroupForTarget', err);
      }
    }
    _MapDelete(mountedGroups, target);
  }

  function syncButtonElement(rec) {
    if (!rec.buttonEl) return buildButtonElement(rec);
    const btn = rec.buttonEl;
    const prevTitle = btn.getAttribute('title');
    if (rec.tooltip) {
      if (prevTitle !== rec.tooltip) btn.setAttribute('title', rec.tooltip);
    } else if (prevTitle !== null) {
      btn.removeAttribute('title');
    }
    rec.iconEl = syncOptionalSpan(doc, btn, rec.iconEl, rec.icon, 'ag-sec-act-icon', rec.labelEl);
    if (rec.labelEl.textContent !== rec.label) {
      rec.labelEl.textContent = rec.label;
    }
    rec.badgeEl = syncOptionalSpan(doc, btn, rec.badgeEl, rec.badge, 'ag-sec-act-badge', null);
    return btn;
  }

  function buildButtonElement(rec) {
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.setAttribute(SECTION_BTN_ATTR, `${rec.pluginId}:${rec.id}`);
    btn.setAttribute('data-addon-host-owner', rec.pluginId);
    btn.setAttribute('data-addon-host-section-target', rec.target);
    applyShieldAttrs(btn, extraNoTranslateAttributes);

    const labelSpan = doc.createElement('span');
    labelSpan.className = 'ag-sec-act-label';
    labelSpan.textContent = rec.label;
    btn.appendChild(labelSpan);

    btn.addEventListener('click', (ev) => {
      if (!isTrustedUiEvent(ev, btn)) return;
      invokeRecord(rec, {
        shiftKey: _Boolean(ev && ev.shiftKey),
        ctrlKey: _Boolean(ev && ev.ctrlKey),
        metaKey: _Boolean(ev && ev.metaKey),
        altKey: _Boolean(ev && ev.altKey),
        anchorEl: btn,
      });
    });

    rec.buttonEl = btn;
    rec.labelEl = labelSpan;
    rec.iconEl = null;
    rec.badgeEl = null;
    return syncButtonElement(rec);
  }

  function invokeRecord(rec, clickEv) {
    if (!rec || typeof rec.onClick !== 'function') {
      return { ok: false, reason: 'ERR_SECTION_ACTION_NO_HANDLER' };
    }
    const payload = _ObjectFreeze({
      pluginId: rec.pluginId,
      actionId: rec.id,
      target: rec.target,
      shiftKey: _Boolean(getOwn(clickEv, 'shiftKey')),
      ctrlKey: _Boolean(getOwn(clickEv, 'ctrlKey')),
      metaKey: _Boolean(getOwn(clickEv, 'metaKey')),
      altKey: _Boolean(getOwn(clickEv, 'altKey')),
      anchorEl: getOwn(clickEv, 'anchorEl') || rec.buttonEl || null,
    });
    try {
      rec.onClick(payload);
      return { ok: true, reason: null };
    } catch (err) {
      const msg = safeFormatErrorMessage(err);
      return { ok: false, reason: regexTestSafe(_SAFE_ERR_CODE_RE, msg) ? msg : 'ERR_SECTION_ACTION_CLICK_FAILED' };
    }
  }

  function syncDomNow() {
    if (disposed || !doc || typeof doc.createElement !== 'function') return;

    try {
      // Group active items by target
      const byTarget = new _Map();
      forEachItem((rec) => {
        let arr = _MapGet(byTarget, rec.target);
        if (!arr) {
          arr = [];
          _MapSet(byTarget, rec.target, arr);
        }
        pushSafe(arr, rec);
      });

      // Remove mounted groups whose targets no longer have items
      const mountedTargets = [];
      _MapForEach(mountedGroups, (_grp, existingTarget) => {
        pushSafe(mountedTargets, existingTarget);
      });
      for (let i = 0; i < mountedTargets.length; i += 1) {
        const existingTarget = mountedTargets[i];
        if (!_MapHas(byTarget, existingTarget)) {
          removeGroupForTarget(existingTarget);
        }
      }

      if (_MapSize(byTarget) === 0) {
        disconnectObserver();
        return;
      }

      ensureStyle();

      const groupedEntries = [];
      _MapForEach(byTarget, (targetItems, target) => {
        pushSafe(groupedEntries, { target, targetItems });
      });
      for (let gi = 0; gi < groupedEntries.length; gi += 1) {
        const target = groupedEntries[gi].target;
        const targetItems = groupedEntries[gi].targetItems;
        _ArraySort(targetItems, (a, b) => {
          if (a.order !== b.order) return a.order - b.order;
          return a.seq - b.seq;
        });

        let grp = _MapGet(mountedGroups, target);
        if (!isMountedGroupLive(grp)) {
          const targetCfg = _ObjectHasOwn(targetsConfig, target) ? targetsConfig[target] : null;
          const mount = resolveTargetMountPoint(doc, targetCfg, baseExcludeSelectors);
          if (!mount || !mount.container) {
            removeGroupForTarget(target);
            continue;
          }

          if (!grp || grp.parentNode !== mount.container) {
            if (grp && grp.parentNode && typeof grp.parentNode.removeChild === 'function') {
              try {
                grp.parentNode.removeChild(grp);
              } catch (err) {
                reportActionError(`remountRemoveGroup:${target}`, err);
              }
            }
            grp = doc.createElement('span');
            grp.setAttribute(SECTION_GROUP_ATTR, target);
            applyShieldAttrs(grp, extraNoTranslateAttributes);

            if (
              mount.insertPosition === SECTION_INSERT_POSITIONS.BEFORE_NODE &&
              mount.referenceNode &&
              mount.referenceNode.parentNode === mount.container &&
              typeof mount.container.insertBefore === 'function'
            ) {
              mount.container.insertBefore(grp, mount.referenceNode);
            } else if (
              (mount.insertPosition === SECTION_INSERT_POSITIONS.BEFORE_FIRST_CHILD ||
                mount.insertPosition === SECTION_INSERT_POSITIONS.PREPEND) &&
              mount.container.firstChild &&
              typeof mount.container.insertBefore === 'function'
            ) {
              mount.container.insertBefore(grp, mount.container.firstChild);
            } else if (typeof mount.container.appendChild === 'function') {
              mount.container.appendChild(grp);
            }
            _MapSet(mountedGroups, target, grp);
          }
        }

        const desiredButtons = [];
        for (let i = 0; i < targetItems.length; i += 1) {
          pushSafe(desiredButtons, syncButtonElement(targetItems[i]));
        }
        reconcileGroupChildren(grp, desiredButtons);
      }
    } finally {
      drainObserverRecords();
    }
  }

  let seqCounter = 0;

  if (themeAndI18n && typeof themeAndI18n.createThemeHandle === 'function') {
    try {
      const th = themeAndI18n.createThemeHandle();
      if (th && typeof th.onDidChange === 'function') {
        unsubTheme = th.onDidChange(() => {
          if (!disposed && styleEl) ensureStyle();
        });
      }
    } catch (err) {
      reportActionError('subscribeTheme', err);
    }
  }

  if (themeAndI18n && typeof themeAndI18n.onLocaleDidChange === 'function') {
    try {
      unsubLocale = themeAndI18n.onLocaleDidChange(() => {
        if (disposed) return;
        let changed = false;
        forEachItem((rec) => {
          if (typeof rec.getLabel !== 'function') return;
          try {
            const next = rec.getLabel();
            if (typeof next === 'string' && _StringTrim(next) && _StringTrim(next) !== rec.label) {
              rec.label = _StringTrim(next);
              changed = true;
            }
          } catch (err) {
            reportActionError(`getLabelLocale:${rec.pluginId}:${rec.id}`, err);
          }
        });
        if (changed) syncDomNow();
      });
    } catch (_e) {
      reportActionError('subscribeLocale', _e);
      unsubLocale = null;
    }
  }

  function hasTarget(targetId) {
    if (typeof targetId !== 'string' || !_StringTrim(targetId)) return false;
    return _ObjectHasOwn(targetsConfig, _StringTrim(targetId));
  }

  function registerSectionAction(pluginId, spec) {
    if (!spec || typeof spec !== 'object') {
      throw new _Error('ERR_INVALID_SECTION_ACTION_SPEC');
    }
    const rawId = getOwn(spec, 'id');
    const id = typeof rawId === 'string' ? _StringTrim(rawId) : '';
    if (!id || !regexTestSafe(SAFE_ACTION_ID_RE, id)) {
      throw new _Error('ERR_INVALID_SECTION_ACTION_ID');
    }
    const rawTarget = getOwn(spec, 'target');
    const target = typeof rawTarget === 'string' ? _StringTrim(rawTarget) : '';
    if (!target || !regexTestSafe(SAFE_TARGET_ID_RE, target)) {
      throw new _Error('ERR_INVALID_SECTION_ACTION_TARGET');
    }
    const rawSurfaces = getOwn(spec, 'surfaces');
    if (_ArrayIsArray(rawSurfaces) && rawSurfaces.length > 0) {
      const ownSurfaces = [];
      for (let i = 0; i < rawSurfaces.length; i += 1) {
        if (_ObjectHasOwn(rawSurfaces, i)) pushSafe(ownSurfaces, rawSurfaces[i]);
      }
      if (ownSurfaces.length > 0 && !_ArrayIncludes(ownSurfaces, surface)) {
        return _ObjectFreeze({
          id,
          target,
          update() {},
          dispose() {},
        });
      }
    }
    const rawGetLabel = getOwn(spec, 'getLabel');
    const getLabelFn = typeof rawGetLabel === 'function' ? rawGetLabel : null;
    const rawLabel = getOwn(spec, 'label');
    let label = typeof rawLabel === 'string' && _StringTrim(rawLabel) ? _StringTrim(rawLabel) : '';
    if (getLabelFn) {
      try {
        const dyn = getLabelFn();
        if (typeof dyn === 'string' && _StringTrim(dyn)) label = _StringTrim(dyn);
      } catch (err) {
        reportActionError(`getLabelInit:${pluginId}:${id}`, err);
      }
    }
    if (!label) {
      throw new _Error('ERR_INVALID_SECTION_ACTION_LABEL');
    }

    const key = `${pluginId}:${id}`;
    seqCounter += 1;
    const rawIcon = getOwn(spec, 'icon');
    const rawTooltip = getOwn(spec, 'tooltip');
    const rawBadge = getOwn(spec, 'badge');
    const rawOrder = getOwn(spec, 'order');
    const rawOnClick = getOwn(spec, 'onClick');
    const record = {
      key,
      pluginId,
      id,
      target,
      label,
      getLabel: getLabelFn,
      icon: typeof rawIcon === 'string' ? rawIcon : '',
      tooltip: typeof rawTooltip === 'string' ? rawTooltip : '',
      badge: rawBadge !== undefined && rawBadge !== null ? _String(rawBadge) : null,
      order:
        rawOrder !== undefined &&
        rawOrder !== null &&
        rawOrder !== '' &&
        !(typeof rawOrder === 'string' && _StringTrim(rawOrder) === '') &&
        typeof rawOrder !== 'boolean' &&
        _NumberIsFinite(_Number(rawOrder))
          ? _Number(rawOrder)
          : 100,
      onClick: typeof rawOnClick === 'function' ? rawOnClick : null,
      seq: seqCounter,
      buttonEl: null,
      labelEl: null,
      iconEl: null,
      badgeEl: null,
    };
    const existed = hasNestedMap(itemsByPlugin, pluginId, id);
    setNestedMap(itemsByPlugin, pluginId, id, record);
    if (!existed) itemCount += 1;
    syncDomNow();
    ensureObserver();

    let handleDisposed = false;
    return _ObjectFreeze({
      id,
      target,
      update(patch) {
        if (handleDisposed || disposed || getNestedMap(itemsByPlugin, pluginId, id) !== record || !patch || typeof patch !== 'object') return;
        const pLabel = getOwn(patch, 'label');
        const pIcon = getOwn(patch, 'icon');
        const pTooltip = getOwn(patch, 'tooltip');
        const pBadge = getOwn(patch, 'badge');
        const pOrder = getOwn(patch, 'order');
        if (typeof pLabel === 'string' && _StringTrim(pLabel)) record.label = _StringTrim(pLabel);
        if (pIcon !== undefined) record.icon = typeof pIcon === 'string' ? pIcon : '';
        if (pTooltip !== undefined) record.tooltip = typeof pTooltip === 'string' ? pTooltip : '';
        if (pBadge !== undefined) record.badge = pBadge === null ? null : _String(pBadge);
        if (
          pOrder !== undefined &&
          pOrder !== null &&
          pOrder !== '' &&
          !(typeof pOrder === 'string' && _StringTrim(pOrder) === '') &&
          typeof pOrder !== 'boolean' &&
          _NumberIsFinite(_Number(pOrder))
        ) {
          record.order = _Number(pOrder);
        }
        syncDomNow();
      },
      dispose() {
        if (handleDisposed) return;
        handleDisposed = true;
        if (getNestedMap(itemsByPlugin, pluginId, id) === record) {
          if (deleteNestedMap(itemsByPlugin, pluginId, id)) itemCount -= 1;
          syncDomNow();
        }
      },
    });
  }

  function listSectionActions() {
    const out = [];
    forEachItem((rec) => {
      pushSafe(
        out,
        _ObjectFreeze({
          pluginId: rec.pluginId,
          id: rec.id,
          target: rec.target,
          label: rec.label,
          icon: rec.icon,
          tooltip: rec.tooltip,
          badge: rec.badge,
          order: rec.order,
          mounted: _Boolean(rec.buttonEl && rec.buttonEl.parentNode && rec.buttonEl.parentNode.parentNode),
        })
      );
    });
    return _ObjectFreeze(out);
  }

  function invokeSectionAction(pluginId, actionId, clickEv = {}) {
    const rec = getNestedMap(itemsByPlugin, pluginId, actionId);
    if (!rec) {
      return { ok: false, reason: `ERR_SECTION_ACTION_NOT_FOUND:${pluginId}:${actionId}` };
    }
    return invokeRecord(rec, clickEv);
  }

  function disposePlugin(pluginId) {
    const subMap = _MapGet(itemsByPlugin, pluginId);
    if (!subMap) return;
    let changed = false;
    const idsToDelete = [];
    _MapForEach(subMap, (rec) => {
      pushSafe(idsToDelete, rec.id);
    });
    for (let i = 0; i < idsToDelete.length; i += 1) {
      if (deleteNestedMap(itemsByPlugin, pluginId, idsToDelete[i])) {
        itemCount -= 1;
        changed = true;
      }
    }
    if (changed) syncDomNow();
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    disconnectObserver();
    if (typeof unsubTheme === 'function') {
      try {
        unsubTheme();
      } catch (err) {
        reportActionError('dispose:unsubTheme', err);
      }
      unsubTheme = null;
    }
    if (typeof unsubLocale === 'function') {
      try {
        unsubLocale();
      } catch (err) {
        reportActionError('dispose:unsubLocale', err);
      }
      unsubLocale = null;
    }
    _MapClear(itemsByPlugin);
    itemCount = 0;
    const targets = [];
    _MapForEach(mountedGroups, (_grp, target) => {
      pushSafe(targets, target);
    });
    for (let i = 0; i < targets.length; i += 1) {
      removeGroupForTarget(targets[i]);
    }
    if (styleEl && styleEl.parentNode && typeof styleEl.parentNode.removeChild === 'function') {
      try {
        styleEl.parentNode.removeChild(styleEl);
      } catch (err) {
        reportActionError('dispose:removeStyle', err);
      }
    }
    styleEl = null;
  }

  return _ObjectFreeze({
    registerSectionAction,
    listSectionActions,
    invokeSectionAction,
    hasTarget,
    syncDomNow,
    disposePlugin,
    dispose,
    getConfiguredTargets: () => _ObjectFreeze(_ObjectKeys(targetsConfig)),
  });
}

module.exports = {
  SECTION_STYLE_ATTR,
  SECTION_GROUP_ATTR,
  SECTION_BTN_ATTR,
  createSectionActionRegistry,
};
