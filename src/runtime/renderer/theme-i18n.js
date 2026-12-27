'use strict';

/**
 * Vendor-neutral Theme & i18n Provider for AddonContextV3 (v3.0.0 — SOLID #0).
 *
 * - Provides semantic `--ag-*` CSS custom properties synced to dark/light mode.
 * - Detects active locale from `document.documentElement.lang` / `navigator.language`.
 * - Zero vendor literals, zero Node built-ins.
 */

const { THEME_MODES } = require('../../core/domain-enums');
const {
  _ObjectFreeze,
  _ObjectCreate,
  _ObjectKeys,
  _ObjectHasOwn,
  _DateNow,
  _NumberIsFinite,
  _String,
  _StringTrim,
  _StringToLowerCase,
  _StringStartsWith,
  _StringSplit,
  _StringReplace,
  _ArrayIsArray,
  _ArrayJoin,
  _RegExpExec,
  _Set,
  _SetAdd,
  _SetDelete,
  _SetClear,
  _SetForEach,
  _Error,
  freezeNullDict,
  pushSafeOwn,
  defineSafeDataProp,
  getOwn,
  regexTestSafe,
  reportSafeWarn,
  MODULE_DOM_PRIMORDIALS,
  _Number,
} = require('./primordials');

const _RGB_COLOR_RE = /^rgba?\(\s*([0-9.]+)(?:\s*,\s*|\s+)([0-9.]+)(?:\s*,\s*|\s+)([0-9.]+)(?:\s*[,/]\s*([0-9.]+))?\s*\)$/i;
const HOST_LOCALE_STORAGE_KEY = 'addon-host:settings-ui-lang';
const _SAFE_LOCALE_RE = /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i;
const _LIGHT_WORD_RE = /\blight\b/i;
const _DARK_WORD_RE = /\bdark\b/i;
const _TEMPLATE_VAR_RE = /\{\{\s*([a-zA-Z0-9_.-]+)\s*}}/g;

/**
 * Normalizes host locale.
 *
 * @param {unknown} value
 * @returns {string | null}
 */
function normalizeHostLocale(value) {
  if (typeof value !== 'string') return null;
  const trimmed = _StringTrim(value);
  if (!trimmed) return null;
  const lower = _StringToLowerCase(trimmed);
  if (lower === 'ko' || _StringStartsWith(lower, 'ko-')) return 'ko';
  if (lower === 'en' || _StringStartsWith(lower, 'en-')) return 'en';
  if (regexTestSafe(_SAFE_LOCALE_RE, trimmed)) return trimmed;
  return null;
}

function readStoredHostLocale(win) {
  try {
    const storage = win && win.localStorage;
    if (storage && typeof storage.getItem === 'function') {
      return normalizeHostLocale(storage.getItem(HOST_LOCALE_STORAGE_KEY));
    }
  } catch (_e) {
    reportSafeWarn('theme-i18n:readStoredHostLocale', _e);
    return null;
  }
  return null;
}

function writeStoredHostLocale(win, locale) {
  try {
    const storage = win && win.localStorage;
    if (storage && typeof storage.setItem === 'function') {
      storage.setItem(HOST_LOCALE_STORAGE_KEY, locale);
      return true;
    }
  } catch (_e) {
    reportSafeWarn('theme-i18n:writeStoredHostLocale', _e);
    return false;
  }
  return false;
}

function parseOpaqueRgb(colorStr) {
  if (typeof colorStr !== 'string') return null;
  const trimmed = _StringTrim(colorStr);
  if (!trimmed || trimmed === 'transparent') return null;
  const match = _RegExpExec(_RGB_COLOR_RE, trimmed);
  if (!match) return null;
  const r = _Number(match[1]);
  const g = _Number(match[2]);
  const b = _Number(match[3]);
  const a = match[4] !== undefined ? _Number(match[4]) : 1;
  if (!_NumberIsFinite(r) || !_NumberIsFinite(g) || !_NumberIsFinite(b) || !_NumberIsFinite(a)) return null;
  if (a <= 0.05) return null;
  return { r, g, b };
}

function detectModeFromComputedBackground(doc, win) {
  if (!doc || !win || typeof win.getComputedStyle !== 'function') return null;
  const candidates = [doc.body, doc.documentElement];
  for (let i = 0; i < candidates.length; i += 1) {
    const el = candidates[i];
    if (!el) continue;
    try {
      const style = win.getComputedStyle(el);
      const rgb = parseOpaqueRgb(style && style.backgroundColor);
      if (rgb) {
        const luminance = 0.299 * rgb.r + 0.587 * rgb.g + 0.114 * rgb.b;
        return luminance < 128 ? THEME_MODES.DARK : THEME_MODES.LIGHT;
      }
    } catch (err) {
      reportSafeWarn('theme-i18n:detectBgMode', err);
    }
  }
  return null;
}

const DARK_TOKENS = freezeNullDict({
  '--ag-bg': '#0d1117',
  '--ag-surface': '#161b24',
  '--ag-surface-alt': '#11161f',
  '--ag-surface-elevated': 'rgba(255, 255, 255, 0.04)',
  '--ag-surface-hover': 'rgba(255, 255, 255, 0.08)',
  '--ag-hover-bg': 'rgba(255, 255, 255, 0.08)',
  '--ag-input-bg': 'rgba(9, 12, 18, 0.78)',
  '--ag-border': 'rgba(255, 255, 255, 0.09)',
  '--ag-border-strong': '#64748b',
  '--ag-input-border': '#64748b',
  '--ag-progress-track': '#090d14',
  '--ag-toggle-off-bg': '#64748b',
  '--ag-toggle-off-border': '#94a3b8',
  '--ag-text': '#f1f5f9',
  '--ag-text-muted': '#94a3b8',
  '--ag-accent': '#38bdf8',
  '--ag-accent-fg': '#082f49',
  '--ag-accent-subtle': 'rgba(56, 189, 248, 0.14)',
  '--ag-primary': '#2563eb',
  '--ag-primary-hover': '#1d4ed8',
  '--ag-primary-fg': '#ffffff',
  '--ag-focus-ring': 'rgba(59, 130, 246, 0.32)',
  '--ag-focus-ring-solid': '#60a5fa',
  '--ag-scrollbar-thumb': 'rgba(148, 163, 184, 0.28)',
  '--ag-scrollbar-thumb-hover': 'rgba(148, 163, 184, 0.46)',
  '--ag-danger': '#f87171',
  '--ag-danger-solid': '#b91c1c',
  '--ag-danger-fg': '#ffffff',
  '--ag-danger-subtle': 'rgba(239, 68, 68, 0.14)',
  '--ag-success': '#4ade80',
  '--ag-success-subtle': 'rgba(74, 222, 128, 0.14)',
  '--ag-warning': '#fbbf24',
  '--ag-warning-hover-fg': '#0f172a',
  '--ag-warning-subtle': 'rgba(251, 191, 36, 0.14)',
  '--ag-radius': '12px',
  '--ag-shadow': '0 20px 48px rgba(0, 0, 0, 0.56), 0 0 0 1px rgba(255, 255, 255, 0.06)',
  '--ag-font': 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Noto Sans KR", sans-serif',
});

const LIGHT_TOKENS = freezeNullDict({
  '--ag-bg': '#ffffff',
  '--ag-surface': '#f8fafc',
  '--ag-surface-alt': '#f1f5f9',
  '--ag-surface-elevated': '#ffffff',
  '--ag-surface-hover': 'rgba(15, 23, 42, 0.05)',
  '--ag-hover-bg': 'rgba(15, 23, 42, 0.06)',
  '--ag-input-bg': '#ffffff',
  '--ag-border': 'rgba(15, 23, 42, 0.11)',
  '--ag-border-strong': '#64748b',
  '--ag-input-border': '#64748b',
  '--ag-progress-track': '#e2e8f0',
  '--ag-toggle-off-bg': '#64748b',
  '--ag-toggle-off-border': '#475569',
  '--ag-text': '#0f172a',
  '--ag-text-muted': '#475569',
  '--ag-accent': '#0369a1',
  '--ag-accent-fg': '#ffffff',
  '--ag-accent-subtle': 'rgba(3, 105, 161, 0.12)',
  '--ag-primary': '#2563eb',
  '--ag-primary-hover': '#1d4ed8',
  '--ag-primary-fg': '#ffffff',
  '--ag-focus-ring': 'rgba(37, 99, 235, 0.24)',
  '--ag-focus-ring-solid': '#1d4ed8',
  '--ag-scrollbar-thumb': 'rgba(100, 116, 139, 0.3)',
  '--ag-scrollbar-thumb-hover': 'rgba(100, 116, 139, 0.5)',
  '--ag-danger': '#b91c1c',
  '--ag-danger-solid': '#b91c1c',
  '--ag-danger-fg': '#ffffff',
  '--ag-danger-subtle': 'rgba(220, 38, 38, 0.1)',
  '--ag-success': '#166534',
  '--ag-success-subtle': 'rgba(21, 128, 61, 0.1)',
  '--ag-warning': '#92400e',
  '--ag-warning-hover-fg': '#ffffff',
  '--ag-warning-subtle': 'rgba(180, 83, 9, 0.1)',
  '--ag-radius': '12px',
  '--ag-shadow': '0 16px 40px rgba(15, 23, 42, 0.16), 0 0 0 1px rgba(15, 23, 42, 0.06)',
  '--ag-font': 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Noto Sans KR", sans-serif',
});

function buildTokenCssRaw(mode) {
  const isLight = mode === THEME_MODES.LIGHT;
  const tokens = isLight ? LIGHT_TOKENS : DARK_TOKENS;
  const keys = _ObjectKeys(tokens);
  const lines = [`  color-scheme: ${isLight ? THEME_MODES.LIGHT : THEME_MODES.DARK};`];
  for (let i = 0; i < keys.length; i += 1) {
    pushSafeOwn(lines, `  ${keys[i]}: ${tokens[keys[i]]};`);
  }
  return `:host {\n${_ArrayJoin(lines, '\n')}\n}`;
}

const DARK_TOKEN_CSS = buildTokenCssRaw(THEME_MODES.DARK);
const LIGHT_TOKEN_CSS = buildTokenCssRaw(THEME_MODES.LIGHT);
const DARK_SNAPSHOT = _ObjectFreeze({ mode: THEME_MODES.DARK, tokens: DARK_TOKENS });
const LIGHT_SNAPSHOT = _ObjectFreeze({ mode: THEME_MODES.LIGHT, tokens: LIGHT_TOKENS });

/**
 * Builds token css.
 *
 * @param {string} mode
 * @returns {string}
 */
function buildTokenCss(mode) {
  return mode === THEME_MODES.LIGHT ? LIGHT_TOKEN_CSS : DARK_TOKEN_CSS;
}

/**
 * Creates and returns a configured theme and i18n instance.
 *
 * @param {Record<string, unknown>} doc
 * @param {Record<string, unknown>} win
 * @param {Record<string, unknown>} [opts]
 * @returns {Record<string, unknown>}
 */
function createThemeAndI18n(doc, win, opts) {
  const listeners = new _Set();
  const localeListeners = new _Set();
  const rawOnPersist = getOwn(opts, 'onPersistLocale');
  const onPersistLocale = typeof rawOnPersist === 'function' ? rawOnPersist : null;
  const rawCacheTtl = getOwn(opts, 'computedCacheTtlMs');
  const computedCacheTtlMs =
    typeof rawCacheTtl === 'number' &&
    _NumberIsFinite(rawCacheTtl) &&
    rawCacheTtl >= 0
      ? rawCacheTtl
      : 250;
  let cachedBgMode = null;
  let cachedBgAt = 0;
  let bgCacheDirty = true;
  const initialLocale = normalizeHostLocale(getOwn(opts, 'initialLocale'));
  const storedLocalLocale = readStoredHostLocale(win);
  let overrideLocale = initialLocale || storedLocalLocale;
  if (initialLocale) {
    writeStoredHostLocale(win, initialLocale);
  } else if (storedLocalLocale && onPersistLocale) {
    try {
      onPersistLocale(storedLocalLocale);
    } catch (err) {
      reportSafeWarn('theme-i18n:persistInitialLocale', err);
    }
  }

  function detectMode() {
    try {
      const docEl = doc && doc.documentElement;
      const explicit =
        docEl && typeof docEl.getAttribute === 'function'
          ? _StringToLowerCase(_String(docEl.getAttribute('data-theme') || docEl.getAttribute('data-color-scheme') || ''))
          : '';
      if (explicit === THEME_MODES.LIGHT || explicit === THEME_MODES.DARK) return explicit;
      if (docEl && docEl.className && typeof docEl.className === 'string') {
        if (regexTestSafe(_LIGHT_WORD_RE, docEl.className) && !regexTestSafe(_DARK_WORD_RE, docEl.className)) return THEME_MODES.LIGHT;
        if (regexTestSafe(_DARK_WORD_RE, docEl.className)) return THEME_MODES.DARK;
      }
      const now = _DateNow();
      let bgMode;
      if (!bgCacheDirty && computedCacheTtlMs > 0 && now - cachedBgAt < computedCacheTtlMs) {
        bgMode = cachedBgMode;
      } else {
        bgMode = detectModeFromComputedBackground(doc, win);
        cachedBgMode = bgMode;
        cachedBgAt = now;
        bgCacheDirty = false;
      }
      if (bgMode) return bgMode;
      if (win && typeof win.matchMedia === 'function') {
        const mq = win.matchMedia('(prefers-color-scheme: light)');
        if (mq && mq.matches) return THEME_MODES.LIGHT;
      }
    } catch (err) {
      reportSafeWarn('theme-i18n:detectMode', err);
    }
    return THEME_MODES.DARK;
  }

  let currentMode = detectMode();
  let mediaQuery = null;
  let themeObserver = null;
  let observerRafId = null;
  const handleMediaChange = () => {
    bgCacheDirty = true;
    const next = detectMode();
    if (next === currentMode) return;
    currentMode = next;
    const snap = next === THEME_MODES.LIGHT ? LIGHT_SNAPSHOT : DARK_SNAPSHOT;
    _SetForEach(listeners, (cb) => {
      try {
        cb(snap);
      } catch (cbErr) {
        reportSafeWarn('theme-i18n.listener', cbErr);
      }
    });
  };
  const scheduleMediaCheck = () => {
    if (win && typeof win.requestAnimationFrame === 'function') {
      if (observerRafId !== null) return;
      try {
        observerRafId = win.requestAnimationFrame(() => {
          observerRafId = null;
          handleMediaChange();
        });
        return;
      } catch (rafErr) {
        reportSafeWarn('theme-i18n:requestAnimationFrame', rafErr);
        observerRafId = null;
      }
    }
    handleMediaChange();
  };

  try {
    if (win && typeof win.matchMedia === 'function') {
      mediaQuery = win.matchMedia('(prefers-color-scheme: light)');
      if (mediaQuery && typeof mediaQuery.addEventListener === 'function') {
        mediaQuery.addEventListener('change', handleMediaChange);
      }
    }
  } catch (err) {
    reportSafeWarn('theme-i18n:matchMediaListen', err);
  }

  try {
    const MutationObs =
      (win && win !== globalThis && typeof win.MutationObserver === 'function' ? win.MutationObserver : null) ||
      MODULE_DOM_PRIMORDIALS.MutationObserverCtor ||
      (win && typeof win.MutationObserver === 'function' ? win.MutationObserver : null);
    if (typeof MutationObs === 'function' && doc) {
      themeObserver = new MutationObs(scheduleMediaCheck);
      const obsOpts = _ObjectCreate(null);
      defineSafeDataProp(obsOpts, 'attributes', true);
      defineSafeDataProp(obsOpts, 'attributeFilter', ['class', 'style', 'data-theme', 'data-color-scheme']);
      if (doc.documentElement) {
        try {
          themeObserver.observe(doc.documentElement, obsOpts);
        } catch (err) {
          reportSafeWarn('theme-i18n:observeDocumentElement', err);
        }
      }
      if (doc.body && doc.body !== doc.documentElement) {
        try {
          themeObserver.observe(doc.body, obsOpts);
        } catch (err) {
          reportSafeWarn('theme-i18n:observeBody', err);
        }
      }
    }
  } catch (err) {
    reportSafeWarn('theme-i18n:setupThemeObserver', err);
  }

  function getSnapshot() {
    const mode = detectMode();
    return mode === THEME_MODES.LIGHT ? LIGHT_SNAPSHOT : DARK_SNAPSHOT;
  }

  function getLocale() {
    if (overrideLocale) return overrideLocale;
    try {
      const docLang =
        doc && doc.documentElement && typeof doc.documentElement.lang === 'string'
          ? _StringTrim(doc.documentElement.lang)
          : '';
      if (docLang) return docLang;
      const navLang =
        win && win.navigator && typeof win.navigator.language === 'string'
          ? _StringTrim(win.navigator.language)
          : '';
      if (navLang) return navLang;
    } catch (err) {
      reportSafeWarn('theme-i18n:getLocale', err);
    }
    return 'en';
  }

  function notifyLocaleChange(nextLocale) {
    _SetForEach(localeListeners, (cb) => {
      try {
        cb(nextLocale);
      } catch (cbErr) {
        reportSafeWarn('theme-i18n.localeListener', cbErr);
      }
    });
  }

  function setLocale(nextLocale, setOpts) {
    const rawPersist = getOwn(setOpts, 'persist');
    const persist = rawPersist !== undefined ? rawPersist : true;
    const normalized = normalizeHostLocale(nextLocale);
    if (!normalized) return getLocale();
    const prev = getLocale();
    overrideLocale = normalized;
    if (persist !== false) {
      writeStoredHostLocale(win, normalized);
      if (onPersistLocale) {
        try {
          onPersistLocale(normalized);
        } catch (err) {
          reportSafeWarn('theme-i18n:persistLocale', err);
        }
      }
    }
    if (normalized !== prev) {
      notifyLocaleChange(normalized);
    }
    return normalized;
  }

  function onLocaleDidChange(cb, registerDisposer) {
    if (typeof cb !== 'function') throw new _Error('ERR_INVALID_I18N_LISTENER');
    _SetAdd(localeListeners, cb);
    const unsub = () => _SetDelete(localeListeners, cb);
    if (typeof registerDisposer === 'function') registerDisposer(unsub);
    return unsub;
  }

  const handleStorageLocaleSync = (ev) => {
    if (!ev || ev.key !== HOST_LOCALE_STORAGE_KEY) return;
    const prev = getLocale();
    overrideLocale = normalizeHostLocale(ev.newValue);
    const next = getLocale();
    if (next !== prev) {
      notifyLocaleChange(next);
    }
  };
  try {
    if (win && typeof win.addEventListener === 'function') {
      win.addEventListener('storage', handleStorageLocaleSync);
    }
  } catch (err) {
    reportSafeWarn('theme-i18n:storageListen', err);
  }

  function resolveLocaleDictKey(dict, rawLocale, lowerLocale, shortLocale, valueType = 'string') {
    const matchesType = (val) =>
      valueType === 'object'
        ? val !== null && typeof val === 'object' && !_ArrayIsArray(val)
        : typeof val === 'string';
    if (_ObjectHasOwn(dict, rawLocale) && matchesType(dict[rawLocale])) return rawLocale;
    if (_ObjectHasOwn(dict, lowerLocale) && matchesType(dict[lowerLocale])) return lowerLocale;
    const keys = _ObjectKeys(dict);
    for (let i = 0; i < keys.length; i += 1) {
      const k = keys[i];
      if (matchesType(dict[k]) && _StringToLowerCase(k) === lowerLocale) {
        return k;
      }
    }
    if (_ObjectHasOwn(dict, shortLocale) && matchesType(dict[shortLocale])) return shortLocale;
    for (let i = 0; i < keys.length; i += 1) {
      const k = keys[i];
      if (matchesType(dict[k]) && _StringToLowerCase(k) === shortLocale) {
        return k;
      }
    }
    if (_ObjectHasOwn(dict, 'en') && matchesType(dict.en)) return 'en';
    return null;
  }

  function translate(key, dictOrParams = null, params = null) {
    const rawLocale = _StringTrim(_String(getLocale()));
    const locale = _StringToLowerCase(rawLocale);
    const shortLocale = _StringSplit(locale, '-')[0];
    let template = _String(key || '');
    let vars = params;
    if (dictOrParams && typeof dictOrParams === 'object' && !_ArrayIsArray(dictOrParams)) {
      if (params !== null) {
        const hitKey = resolveLocaleDictKey(dictOrParams, rawLocale, locale, shortLocale);
        if (hitKey !== null) {
          template = dictOrParams[hitKey];
        }
      } else {
        const ownKeys = _ObjectKeys(dictOrParams);
        let allLocaleTagStringEntries = ownKeys.length > 0;
        let hasKnownLocaleKey = false;
        for (let i = 0; i < ownKeys.length; i += 1) {
          const dk = ownKeys[i];
          if (typeof dictOrParams[dk] !== 'string' || !regexTestSafe(_SAFE_LOCALE_RE, dk)) {
            allLocaleTagStringEntries = false;
            break;
          }
          const dkLower = _StringToLowerCase(dk);
          if (dkLower === locale || dkLower === shortLocale || dkLower === 'en' || dkLower === 'ko') {
            hasKnownLocaleKey = true;
          }
        }
        let allKeysAreTemplateVars = false;
        if (allLocaleTagStringEntries && hasKnownLocaleKey && _TEMPLATE_VAR_RE) {
          const varNames = _ObjectCreate(null);
          _TEMPLATE_VAR_RE.lastIndex = 0;
          let vm = _RegExpExec(_TEMPLATE_VAR_RE, template);
          while (vm !== null) {
            varNames[vm[1]] = true;
            vm = _RegExpExec(_TEMPLATE_VAR_RE, template);
          }
          allKeysAreTemplateVars = true;
          for (let i = 0; i < ownKeys.length; i += 1) {
            if (!_ObjectHasOwn(varNames, ownKeys[i])) {
              allKeysAreTemplateVars = false;
              break;
            }
          }
        }
        const enEchoesTemplate = _ObjectHasOwn(dictOrParams, 'en') && dictOrParams.en === template;
        if (allLocaleTagStringEntries && hasKnownLocaleKey && (!allKeysAreTemplateVars || enEchoesTemplate)) {
          const hitKey = resolveLocaleDictKey(dictOrParams, rawLocale, locale, shortLocale);
          if (hitKey !== null) {
            template = dictOrParams[hitKey];
          }
        } else {
          vars = dictOrParams;
        }
      }
    }
    if (vars && typeof vars === 'object') {
      template = _StringReplace(template, _TEMPLATE_VAR_RE, (_m, k) => {
        if (_ObjectHasOwn(vars, k) && vars[k] !== undefined && vars[k] !== null) {
          return _String(vars[k]);
        }
        return '';
      });
    }
    return template;
  }

  function createThemeHandle(registerDisposer) {
    return _ObjectFreeze({
      getMode: () => getSnapshot().mode,
      getTokens: () => getSnapshot().tokens,
      getTokenCss: () => buildTokenCss(getSnapshot().mode),
      onDidChange(cb) {
        if (typeof cb !== 'function') throw new _Error('ERR_INVALID_THEME_LISTENER');
        _SetAdd(listeners, cb);
        const unsub = () => _SetDelete(listeners, cb);
        if (typeof registerDisposer === 'function') registerDisposer(unsub);
        return unsub;
      },
    });
  }

  function getLanguage() {
    const loc = _StringToLowerCase(_String(getLocale() || 'en'));
    const short = _StringSplit(loc, '-')[0];
    return short || 'en';
  }

  function createTranslator(bundles = {}) {
    const safeBundles = bundles && typeof bundles === 'object' ? bundles : {};
    return (key, params = null) => {
      const k = _String(key || '');
      if (!k) return '';
      const rawLocale = _String(getLocale() || 'en');
      const fullLoc = _StringToLowerCase(rawLocale);
      const lang = getLanguage();
      const hitKey = resolveLocaleDictKey(safeBundles, rawLocale, fullLoc, lang, 'object');
      const langDict =
        hitKey !== null && safeBundles[hitKey] && typeof safeBundles[hitKey] === 'object'
          ? safeBundles[hitKey]
          : null;
      const enDict = _ObjectHasOwn(safeBundles, 'en') && safeBundles.en && typeof safeBundles.en === 'object' ? safeBundles.en : null;
      const tpl =
        (langDict && _ObjectHasOwn(langDict, k) && typeof langDict[k] === 'string'
          ? langDict[k]
          : null) ||
        (enDict && _ObjectHasOwn(enDict, k) && typeof enDict[k] === 'string'
          ? enDict[k]
          : k);
      return translate(tpl, null, params);
    };
  }

  function createI18nHandle(registerDisposer) {
    return _ObjectFreeze({
      getLocale,
      getLanguage,
      setLocale(nextLocale, setOpts) {
        return setLocale(nextLocale, setOpts);
      },
      t: translate,
      createTranslator,
      onDidChange(cb) {
        return onLocaleDidChange(cb, registerDisposer);
      },
    });
  }

  function dispose() {
    _SetClear(listeners);
    _SetClear(localeListeners);
    if (observerRafId !== null && win && typeof win.cancelAnimationFrame === 'function') {
      try {
        win.cancelAnimationFrame(observerRafId);
      } catch (err) {
        reportSafeWarn('theme-i18n:cancelAnimationFrame', err);
      }
      observerRafId = null;
    }
    if (themeObserver && typeof themeObserver.disconnect === 'function') {
      try {
        themeObserver.disconnect();
      } catch (err) {
        reportSafeWarn('theme-i18n:disposeObserver', err);
      }
      themeObserver = null;
    }
    try {
      if (mediaQuery && typeof mediaQuery.removeEventListener === 'function') {
        mediaQuery.removeEventListener('change', handleMediaChange);
      }
    } catch (err) {
      reportSafeWarn('theme-i18n:disposeMediaQuery', err);
    }
    try {
      if (win && typeof win.removeEventListener === 'function') {
        win.removeEventListener('storage', handleStorageLocaleSync);
      }
    } catch (err) {
      reportSafeWarn('theme-i18n:disposeStorageListener', err);
    }
  }

  return _ObjectFreeze({
    getSnapshot,
    buildTokenCss,
    getLocale,
    setLocale,
    onLocaleDidChange,
    t: translate,
    createThemeHandle,
    createI18nHandle,
    dispose,
  });
}

module.exports = {
  HOST_LOCALE_STORAGE_KEY,
  DARK_TOKENS,
  LIGHT_TOKENS,
  normalizeHostLocale,
  buildTokenCss,
  createThemeAndI18n,
};
