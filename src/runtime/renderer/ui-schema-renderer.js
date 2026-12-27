'use strict';

/**
 * Vendor-neutral Tier-2 Declarative UI Schema Renderer & ID-based Patch Engine (v3.0.0 — SOLID #0).
 *
 * - Strictly ZERO HTML sinks (`innerHTML`, `outerHTML`, `insertAdjacentHTML` = 0).
 * - Strictly ZERO `eval` / `new Function`.
 * - Renders validated 17-primitive JSON trees using `--ag-*` semantic CSS tokens.
 * - Supports static JSON `visibleWhen` / `disabledWhen` predicates evaluated against current state.
 * - Supports `update(nextTree, nextState)` with ID-based in-place DOM patching so focused inputs
 *   and scroll positions are preserved across updates.
 * - Enforces `ev.isTrusted !== false` on user actions and IME-safe Enter handling.
 */

const {
  validateUiTree,
  evaluateUiCondition,
  readStateField,
} = require('../../core/ui-schema-validator');
const { UI_NODE_TYPE } = require('../../core/domain-enums');
const {
  _Map,
  _MapGet,
  _MapSet,
  _MapHas,
  _MapDelete,
  _MapForEach,
  _WeakMap,
  _WeakMapGet,
  _WeakMapSet,
  _Set,
  _SetAdd,
  _SetHas,
  _SetForEach,
  _ArrayIsArray,
  _ArrayJoin,
  _ObjectCreate,
  _ObjectFreeze,
  _ObjectKeys,
  _ObjectHasOwn,
  _Error,
  _DateNow,
  _String,
  _StringTrim,
  _StringToLowerCase,
  _StringToUpperCase,
  _StringReplace,
  _StringStartsWith,
  _StringSplit,
  _Number,
  _NumberIsFinite,
  _NumberIsInteger,
  _NumberIsNaN,
  _NumberNaN,
  defineSafeDataProp,
  pushSafeOwn,
  getOwn,
  regexTestSafe,
  isTrustedUiEvent,
  reportSafeWarn,
  _Boolean,
} = require('./primordials');

const MAX_SIG_NODES = 4096;
const MAX_OPTIONS_PER_CONTROL = 500;
const DEFAULT_LIST_PAGE_SIZE = 200;
let moduleFieldAriaSeq = 0;

function cloneStateNullProto(src, depth = 0) {
  if (src === null || typeof src !== 'object') {
    return src;
  }
  if (depth > 16) {
    // Never return a live reference into internal state (prevents masking/mutation leaks at depth > 16).
    return null;
  }
  if (_ArrayIsArray(src)) {
    const arr = [];
    for (let i = 0; i < src.length; i += 1) {
      if (_ObjectHasOwn(src, i)) {
        defineSafeDataProp(arr, i, cloneStateNullProto(src[i], depth + 1));
      }
    }
    return arr;
  }
  const out = _ObjectCreate(null);
  const keys = _ObjectKeys(src);
  for (let i = 0; i < keys.length; i += 1) {
    const k = keys[i];
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    defineSafeDataProp(out, k, cloneStateNullProto(src[k], depth + 1));
  }
  return out;
}

function collectPasswordFieldPaths(node, outSet) {
  if (!node || typeof node !== 'object') return;
  const nodeType = getOwn(node, 'type');
  if (nodeType === UI_NODE_TYPE.INPUT) {
    const rawInputType = getOwn(node, 'inputType');
    if (typeof rawInputType === 'string' && _StringToLowerCase(_StringTrim(rawInputType)) === 'password') {
      const pathKey = getOwn(node, 'field') || getOwn(node, 'id');
      if (typeof pathKey === 'string' && pathKey) {
        _SetAdd(outSet, pathKey);
      }
    }
  }
  const children = getOwn(node, 'children');
  if (_ArrayIsArray(children)) {
    for (let i = 0; i < children.length; i += 1) {
      if (_ObjectHasOwn(children, i)) collectPasswordFieldPaths(children[i], outSet);
    }
  }
}

function isPasswordInputElement(el) {
  if (!el || typeof el !== 'object') return false;
  if (typeof el.type === 'string' && _StringToLowerCase(_StringTrim(el.type)) === 'password') {
    return true;
  }
  if (typeof el.getAttribute === 'function') {
    const attrType = el.getAttribute('type');
    if (typeof attrType === 'string' && _StringToLowerCase(_StringTrim(attrType)) === 'password') {
      return true;
    }
  }
  return false;
}

function encodeValueSignature(val, state, depth) {
  state.nodes += 1;
  if (state.nodes > MAX_SIG_NODES || depth > 32) {
    state.overflow = true;
    return '';
  }
  if (val === undefined) return 'U';
  if (val === null) return 'N';
  const t = typeof val;
  if (t === 'boolean') return val ? 'T' : 'F';
  if (t === 'number') {
    if (_NumberIsNaN(val)) return 'D:NaN';
    if (val === 0 && 1 / val === -Infinity) return 'D:-0';
    return `D:${_String(val)}`;
  }
  if (t === 'string') {
    return `S:${val.length}:${val}`;
  }
  if (t !== 'object') return `O:${t}`;
  if (_ArrayIsArray(val)) {
    const parts = [];
    const len = val.length;
    if (len > MAX_SIG_NODES - state.nodes) {
      state.overflow = true;
      return '';
    }
    for (let i = 0; i < len; i += 1) {
      if (!_ObjectHasOwn(val, i)) {
        pushSafeOwn(parts, 'H');
      } else {
        pushSafeOwn(parts, encodeValueSignature(val[i], state, depth + 1));
      }
      if (state.overflow) return '';
    }
    return `A[${len}](${_ArrayJoin(parts, ',')})`;
  }
  const keys = _ObjectKeys(val);
  if (keys.length > MAX_SIG_NODES - state.nodes) {
    state.overflow = true;
    return '';
  }
  const parts = [];
  for (let i = 0; i < keys.length; i += 1) {
    const k = keys[i];
    pushSafeOwn(parts, `${k.length}:${k}=${encodeValueSignature(getOwn(val, k), state, depth + 1)}`);
    if (state.overflow) return '';
  }
  return `O{${_ArrayJoin(parts, ',')}}`;
}

function computeOptionsSignature(opts) {
  if (!_ArrayIsArray(opts)) return null;
  const cappedLen = opts.length > MAX_OPTIONS_PER_CONTROL ? MAX_OPTIONS_PER_CONTROL : opts.length;
  const parts = [];
  for (let i = 0; i < cappedLen; i += 1) {
    if (!_ObjectHasOwn(opts, i)) {
      pushSafeOwn(parts, 'H');
      continue;
    }
    const o = opts[i];
    if (o && typeof o === 'object') {
      const ov = getOwn(o, 'value');
      const ol = getOwn(o, 'label');
      const op = getOwn(o, 'panelId');
      const oc = getOwn(o, 'controls');
      const od = getOwn(o, 'disabled');
      const ovs = ov === undefined ? 'U' : _String(ov);
      const ols = ol === undefined ? 'U' : _String(ol);
      const ops = op === undefined ? 'U' : _String(op);
      const ocs = oc === undefined ? 'U' : _String(oc);
      pushSafeOwn(parts, `O:${ovs.length}:${ovs}|${ols.length}:${ols}|${ops.length}:${ops}|${ocs.length}:${ocs}|${od === true ? '1' : '0'}`);
    } else {
      const s = o === undefined ? 'U' : o === null ? 'N' : _String(o);
      pushSafeOwn(parts, `P:${s.length}:${s}`);
    }
  }
  return `OPT:${opts.length}:${cappedLen}:${_ArrayJoin(parts, ',')}`;
}

function safeSignature(val) {
  const state = { nodes: 0, overflow: false };
  const sig = encodeValueSignature(val, state, 0);
  if (state.overflow) {
    return null;
  }
  return sig;
}

function isKoreanLocale(themeAndI18n) {
  if (!themeAndI18n || typeof themeAndI18n.getLocale !== 'function') return false;
  try {
    const loc = themeAndI18n.getLocale();
    return typeof loc === 'string' && _StringStartsWith(_StringToLowerCase(loc), 'ko');
  } catch (_err) {
    reportSafeWarn('ui-schema-renderer:isKoreanLocale', _err);
    return false;
  }
}

function resolveDefaultProgressLabel(themeAndI18n) {
  return isKoreanLocale(themeAndI18n) ? '진행률' : 'Progress';
}

function resolveDefaultCloseLabel(themeAndI18n) {
  return isKoreanLocale(themeAndI18n) ? '닫기' : 'Close';
}

const SCHEMA_UI_CSS = `
:host {
  display: flex;
  flex-direction: column;
  max-height: inherit;
  max-height: var(--ag-overlay-max-height, inherit);
  min-height: 0;
  width: 100%;
}
:host, .ag-ui-shell {
  box-sizing: border-box;
  font-family: var(--ag-font, system-ui, -apple-system, sans-serif);
  color: var(--ag-text, #f1f5f9);
  font-size: 13px;
  line-height: 1.5;
  word-break: keep-all;
  overflow-wrap: break-word;
  -webkit-font-smoothing: antialiased;
}
*, *::before, *::after { box-sizing: border-box; }
.ag-ui-shell {
  background: var(--ag-surface, #161b24);
  border: 1px solid var(--ag-border-strong, rgba(255, 255, 255, 0.16));
  border-radius: var(--ag-radius, 12px);
  box-shadow: var(--ag-shadow, 0 20px 48px rgba(0, 0, 0, 0.56));
  display: flex;
  flex-direction: column;
  overflow: hidden;
  width: 100%;
  max-height: inherit;
  max-height: var(--ag-overlay-max-height, inherit);
  min-height: 0;
}
.ag-ui-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
  padding: 13px 16px;
  border-bottom: 1px solid var(--ag-border, rgba(255, 255, 255, 0.09));
  background: var(--ag-surface-elevated, rgba(255, 255, 255, 0.03));
  flex: 0 0 auto;
}
.ag-ui-header-meta { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 10px; min-width: 0; flex: 1 1 auto; }
.ag-ui-header-actions {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}
.ag-ui-lang-switch {
  display: inline-flex;
  align-items: center;
  padding: 2px;
  border-radius: 8px;
  border: 1px solid var(--ag-border-strong, rgba(255, 255, 255, 0.14));
  background: var(--ag-surface-elevated, rgba(255, 255, 255, 0.04));
  gap: 2px;
  flex-shrink: 0;
}
.ag-ui-lang-btn {
  appearance: none;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--ag-text-muted, #94a3b8);
  font-size: 11.5px;
  font-weight: 500;
  font-family: inherit;
  min-width: 24px;
  min-height: 24px;
  padding: 4px 8px;
  cursor: pointer;
  line-height: 1.2;
  white-space: nowrap;
  transition: background-color 120ms ease, color 120ms ease;
}
.ag-ui-lang-btn:hover {
  color: var(--ag-text, #f1f5f9);
}
.ag-ui-lang-btn[aria-pressed="true"] {
  background: var(--ag-primary, #2563eb);
  color: var(--ag-primary-fg, #ffffff);
  font-weight: 600;
}
.ag-ui-lang-btn:focus-visible {
  outline: 2px solid var(--ag-focus-ring-solid, #60a5fa);
  outline-offset: 1px;
}
.ag-ui-title {
  font-weight: 600;
  font-size: 14.5px;
  letter-spacing: -0.01em;
  color: var(--ag-text, #f1f5f9);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 100%;
}
.ag-ui-attribution {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 500;
  background: rgba(148, 163, 184, 0.12);
  color: var(--ag-text-muted, #94a3b8);
  border: 1px solid var(--ag-border, rgba(255, 255, 255, 0.09));
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  flex-shrink: 1;
}
.ag-ui-close {
  appearance: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid transparent;
  background: transparent;
  color: var(--ag-text-muted, #94a3b8);
  border-radius: 8px;
  width: 28px;
  height: 28px;
  min-width: 28px;
  min-height: 28px;
  padding: 0;
  cursor: pointer;
  font-size: 16px;
  line-height: 1;
  transition: background-color 140ms ease, color 140ms ease, border-color 140ms ease;
}
.ag-ui-close:hover {
  background: var(--ag-surface-hover, rgba(255, 255, 255, 0.08));
  color: var(--ag-text, #f1f5f9);
}
.ag-ui-close:focus-visible {
  outline: 2px solid var(--ag-focus-ring-solid, #60a5fa);
  outline-offset: 2px;
}
.ag-ui-body {
  padding: 16px 16px calc(16px + env(safe-area-inset-bottom, 0px));
  overflow-y: auto;
  flex: 1 1 auto; min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 14px;
  scrollbar-width: thin;
  scrollbar-color: var(--ag-scrollbar-thumb, rgba(148, 163, 184, 0.28)) transparent;
}
.ag-ui-body::-webkit-scrollbar,
.ag-textarea::-webkit-scrollbar {
  width: 6px;
  height: 6px;
}
.ag-ui-body::-webkit-scrollbar-track,
.ag-textarea::-webkit-scrollbar-track {
  background: transparent;
}
.ag-ui-body::-webkit-scrollbar-thumb,
.ag-textarea::-webkit-scrollbar-thumb {
  background: var(--ag-scrollbar-thumb, rgba(148, 163, 184, 0.28));
  border-radius: 999px;
}
.ag-ui-body::-webkit-scrollbar-thumb:hover,
.ag-textarea::-webkit-scrollbar-thumb:hover {
  background: var(--ag-scrollbar-thumb-hover, rgba(148, 163, 184, 0.46));
}
.ag-ui-body::-webkit-scrollbar-corner,
.ag-textarea::-webkit-scrollbar-corner {
  background: transparent;
}
.ag-stack { display: flex; flex-direction: column; gap: 12px; }
.ag-row { display: flex; flex-direction: row; align-items: center; gap: 8px; flex-wrap: wrap; }
.ag-section {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 14px 16px;
  border: 1px solid var(--ag-border, rgba(255, 255, 255, 0.09));
  border-radius: 10px;
  background: var(--ag-surface-elevated, rgba(255, 255, 255, 0.04));
}
.ag-section-title {
  font-weight: 600;
  font-size: 13px;
  letter-spacing: -0.005em;
  color: var(--ag-text, #f1f5f9);
}
.ag-heading { margin: 0; font-weight: 600; color: var(--ag-text, #f1f5f9); letter-spacing: -0.01em; }
.ag-text { margin: 0; color: var(--ag-text, #f1f5f9); line-height: 1.5; }
.ag-text[data-tone="muted"] { color: var(--ag-text-muted, #94a3b8); font-size: 12px; line-height: 1.5; }
.ag-badge {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 500;
  background: rgba(148, 163, 184, 0.14);
  border: 1px solid var(--ag-border, rgba(255, 255, 255, 0.09));
  color: var(--ag-text, #f1f5f9);
}
.ag-badge[data-variant="success"] {
  background: rgba(34, 197, 94, 0.14);
  border-color: rgba(34, 197, 94, 0.28);
  color: var(--ag-success, #4ade80);
}
.ag-badge[data-variant="warning"] {
  background: rgba(245, 158, 11, 0.14);
  border-color: rgba(245, 158, 11, 0.28);
  color: var(--ag-warning, #fbbf24);
}
.ag-badge[data-variant="danger"] {
  background: rgba(239, 68, 68, 0.14);
  border-color: rgba(239, 68, 68, 0.28);
  color: var(--ag-danger, #f87171);
}
.ag-divider { border: 0; border-top: 1px solid var(--ag-border, rgba(255, 255, 255, 0.09)); margin: 4px 0; }
.ag-alert {
  padding: 10px 12px;
  border-radius: 9px;
  font-size: 12px;
  line-height: 1.5;
  background: rgba(56, 189, 248, 0.08);
  border: 1px solid rgba(56, 189, 248, 0.24);
  color: var(--ag-text, #f1f5f9);
}
.ag-alert[data-variant="danger"] {
  background: rgba(239, 68, 68, 0.1);
  border-color: rgba(239, 68, 68, 0.34);
  color: var(--ag-danger, #f87171);
}
.ag-alert[data-variant="warning"] {
  background: rgba(245, 158, 11, 0.1);
  border-color: rgba(245, 158, 11, 0.34);
  color: var(--ag-warning, #fbbf24);
}
.ag-alert[data-variant="success"] {
  background: rgba(34, 197, 94, 0.1);
  border-color: rgba(34, 197, 94, 0.34);
  color: var(--ag-success, #4ade80);
}
.ag-btn {
  appearance: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  border: 1px solid var(--ag-border-strong, rgba(255, 255, 255, 0.16));
  background: var(--ag-surface-elevated, rgba(255, 255, 255, 0.06));
  color: var(--ag-text, #f1f5f9);
  border-radius: 8px;
  min-height: 34px;
  padding: 7px 14px;
  font-size: 12.5px;
  font-weight: 500;
  font-family: inherit;
  cursor: pointer;
  transition: background-color 140ms ease, border-color 140ms ease, box-shadow 140ms ease, opacity 140ms ease;
}
.ag-btn:hover:not(:disabled) {
  background: var(--ag-surface-hover, rgba(255, 255, 255, 0.11));
  border-color: var(--ag-border-strong, #64748b);
}
.ag-btn:focus-visible {
  outline: 2px solid var(--ag-focus-ring-solid, #60a5fa);
  outline-offset: 2px;
}
.ag-btn[data-variant="primary"] {
  background: var(--ag-primary, #2563eb);
  color: var(--ag-primary-fg, #ffffff);
  border-color: transparent;
  font-weight: 600;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.24), inset 0 1px 0 rgba(255, 255, 255, 0.14);
}
.ag-btn[data-variant="primary"]:hover:not(:disabled) {
  background: var(--ag-primary-hover, #1d4ed8);
  border-color: transparent;
}
.ag-btn[data-variant="danger"] {
  background: rgba(239, 68, 68, 0.14);
  color: var(--ag-danger, #f87171);
  border-color: rgba(239, 68, 68, 0.34);
}
.ag-btn[data-variant="danger"]:hover:not(:disabled) {
  background: var(--ag-danger-solid, #b91c1c);
  color: var(--ag-danger-fg, #ffffff);
  border-color: transparent;
}
.ag-btn[data-variant="warning"] {
  background: var(--ag-warning-subtle, rgba(245, 158, 11, 0.14));
  color: var(--ag-warning, #fbbf24);
  border-color: rgba(245, 158, 11, 0.36);
}
.ag-btn[data-variant="warning"]:hover:not(:disabled) {
  background: var(--ag-warning, #fbbf24);
  color: var(--ag-warning-hover-fg, #0f172a);
  border-color: transparent;
}
.ag-btn:disabled { opacity: 0.45; cursor: not-allowed; }
.ag-field { display: flex; flex-direction: column; gap: 6px; }
.ag-field-label { font-size: 12px; font-weight: 500; color: var(--ag-text-muted, #94a3b8); }
.ag-toggle-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 2px 0;
  min-height: 28px;
  cursor: pointer;
}
.ag-toggle-row .ag-field-label {
  font-size: 13px;
  font-weight: 500;
  color: var(--ag-text, #f1f5f9);
}
.ag-toggle-row input[type="checkbox"] {
  appearance: none;
  -webkit-appearance: none;
  position: relative;
  width: 42px;
  height: 24px;
  margin: 0;
  border-radius: 999px;
  border: 1px solid var(--ag-toggle-off-border, #64748b);
  background: var(--ag-toggle-off-bg, #64748b);
  cursor: pointer;
  flex-shrink: 0;
  transition: background-color 150ms ease, border-color 150ms ease;
}
.ag-toggle-row input[type="checkbox"]::before {
  content: "";
  position: absolute;
  top: 2px;
  left: 2px;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: #ffffff;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.32);
  transition: transform 150ms ease;
}
.ag-toggle-row input[type="checkbox"]:checked {
  background: var(--ag-primary, #2563eb);
  border-color: var(--ag-primary, #2563eb);
}
.ag-toggle-row input[type="checkbox"]:checked::before {
  transform: translateX(18px);
}
.ag-toggle-row input[type="checkbox"]:focus-visible {
  outline: 2px solid var(--ag-focus-ring-solid, #60a5fa);
  outline-offset: 2px;
}
.ag-toggle-row input[type="checkbox"]:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.ag-field input[type="range"] {
  min-height: 24px;
  width: 100%;
  cursor: pointer;
}
.ag-field input[type="range"]:focus-visible {
  outline: 2px solid var(--ag-focus-ring-solid, #60a5fa);
  outline-offset: 2px;
}
.ag-input, .ag-textarea, .ag-select {
  width: 100%;
  background: var(--ag-input-bg, rgba(9, 12, 18, 0.78));
  color: var(--ag-text, #f1f5f9);
  border: 1px solid var(--ag-input-border, #64748b);
  border-radius: 8px;
  padding: 8px 11px;
  font-size: 13px;
  line-height: 1.45;
  font-family: inherit;
  transition: border-color 140ms ease, box-shadow 140ms ease, background-color 140ms ease;
}
.ag-input:hover:not(:disabled),
.ag-textarea:hover:not(:disabled),
.ag-select:hover:not(:disabled) {
  border-color: var(--ag-focus-ring-solid, #60a5fa);
}
.ag-input:focus,
.ag-textarea:focus,
.ag-select:focus {
  outline: 2px solid transparent;
  border-color: var(--ag-focus-ring-solid, #60a5fa);
  box-shadow: 0 0 0 3px var(--ag-focus-ring, rgba(59, 130, 246, 0.32));
}
.ag-textarea {
  resize: vertical;
  min-height: 92px;
  line-height: 1.55;
  scrollbar-width: thin;
  scrollbar-color: var(--ag-scrollbar-thumb, rgba(148, 163, 184, 0.28)) transparent;
}
.ag-select {
  appearance: none;
  -webkit-appearance: none;
  padding-right: 32px;
  cursor: pointer;
  background-image:
    linear-gradient(45deg, transparent 50%, var(--ag-text-muted, #94a3b8) 50%),
    linear-gradient(135deg, var(--ag-text-muted, #94a3b8) 50%, transparent 50%);
  background-position:
    calc(100% - 16px) calc(50% + 1px),
    calc(100% - 11px) calc(50% + 1px);
  background-size: 5px 5px, 5px 5px;
  background-repeat: no-repeat;
}
.ag-select option {
  background: var(--ag-surface, #161b24);
  color: var(--ag-text, #f1f5f9);
}
.ag-segmented {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  width: fit-content;
  max-width: 100%;
  flex-wrap: wrap;
  border-radius: 8px;
  border: 1px solid var(--ag-border-strong, rgba(255, 255, 255, 0.16));
  background: var(--ag-input-bg, rgba(9, 12, 18, 0.78));
}
.ag-segmented-btn {
  appearance: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: none;
  background: transparent;
  color: var(--ag-text-muted, #94a3b8);
  border-radius: 6px;
  min-height: 28px;
  padding: 5px 11px;
  font-size: 12px;
  font-weight: 600;
  font-family: inherit;
  line-height: 1.2;
  cursor: pointer;
  transition: background-color 140ms ease, color 140ms ease, opacity 140ms ease;
}
.ag-segmented-btn:hover:not(:disabled):not([aria-pressed="true"]) {
  color: var(--ag-text, #f1f5f9);
  background: var(--ag-surface-hover, rgba(255, 255, 255, 0.08));
}
.ag-segmented-btn[aria-pressed="true"] {
  background: var(--ag-primary, #2563eb);
  color: var(--ag-primary-fg, #ffffff);
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.24);
}
.ag-segmented-btn:focus-visible {
  outline: 2px solid var(--ag-focus-ring-solid, #60a5fa);
  outline-offset: 1px;
}
.ag-segmented-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.ag-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  border-bottom: 1px solid var(--ag-border, rgba(255, 255, 255, 0.09));
  padding-bottom: 6px;
}
.ag-tab-btn {
  appearance: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid transparent;
  background: transparent;
  color: var(--ag-text-muted, #94a3b8);
  border-radius: 7px;
  min-height: 30px;
  padding: 5px 12px;
  font-size: 12.5px;
  font-weight: 500;
  font-family: inherit;
  cursor: pointer;
  transition: background-color 140ms ease, color 140ms ease, border-color 140ms ease;
}
.ag-tab-btn:hover:not(:disabled):not([aria-selected="true"]) {
  color: var(--ag-text, #f1f5f9);
  background: var(--ag-surface-hover, rgba(255, 255, 255, 0.08));
}
.ag-tab-btn[aria-selected="true"] {
  background: var(--ag-accent-subtle, rgba(56, 189, 248, 0.14));
  color: var(--ag-accent, #38bdf8);
  border-color: rgba(56, 189, 248, 0.28);
  font-weight: 600;
}
.ag-tab-btn:focus-visible {
  outline: 2px solid var(--ag-focus-ring-solid, #60a5fa);
  outline-offset: 2px;
}
.ag-field-error {
  font-size: 11.5px;
  color: var(--ag-danger, #f87171);
  line-height: 1.4;
}
.ag-progress {
  appearance: none;
  -webkit-appearance: none;
  width: 100%;
  height: 6px;
  border: none;
  border-radius: 999px;
  overflow: hidden;
  background: var(--ag-border-strong, rgba(255, 255, 255, 0.14));
}
.ag-progress::-webkit-progress-bar {
  background: var(--ag-border-strong, rgba(255, 255, 255, 0.14));
  border-radius: 999px;
}
.ag-progress::-webkit-progress-value {
  background: var(--ag-primary-hover, #3b82f6);
  border-radius: 999px;
}
.ag-progress[data-variant="success"]::-webkit-progress-value { background: var(--ag-success, #4ade80); }
.ag-progress[data-variant="warning"]::-webkit-progress-value { background: var(--ag-warning, #fbbf24); }
.ag-progress[data-variant="danger"]::-webkit-progress-value { background: var(--ag-danger, #f87171); }
.ag-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
.ag-list-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid var(--ag-border, rgba(255, 255, 255, 0.09));
  background: var(--ag-surface-elevated, rgba(255, 255, 255, 0.03));
}
.ag-list-body {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
  flex: 1 1 auto;
}
.ag-list-head {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.ag-list-title {
  font-weight: 500;
  color: var(--ag-text, #f1f5f9);
}
.ag-list-subtitle {
  font-size: 11.5px;
  color: var(--ag-text-muted, #94a3b8);
  word-break: keep-all;
  overflow-wrap: break-word;
}
.ag-list-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}
@media (prefers-reduced-motion: reduce) {
  .ag-ui-lang-btn,
  .ag-ui-close,
  .ag-btn,
  .ag-toggle-row input[type="checkbox"],
  .ag-toggle-row input[type="checkbox"]::before,
  .ag-input,
  .ag-textarea,
  .ag-select,
  .ag-segmented-btn,
  .ag-tab-btn {
    transition: none;
  }
}
[hidden] { display: none !important; }
`;

function setStateField(state, fieldPath, nextVal) {
  if (!state || typeof state !== 'object' || typeof fieldPath !== 'string' || !fieldPath) return;
  const parts = _StringSplit(fieldPath, '.');
  let cur = state;
  for (let i = 0; i < parts.length - 1; i += 1) {
    const k = parts[i];
    if (!k || k === '__proto__' || k === 'constructor' || k === 'prototype') return;
    if (!_ObjectHasOwn(cur, k) || !cur[k] || typeof cur[k] !== 'object') {
      defineSafeDataProp(cur, k, _ObjectCreate(null));
    }
    cur = cur[k];
  }
  const last = parts[parts.length - 1];
  if (!last || last === '__proto__' || last === 'constructor' || last === 'prototype') return;
  defineSafeDataProp(cur, last, nextVal);
}

/**
 * Creates and returns a configured schema ui controller instance.
 *
 * @param {Record<string, unknown>} doc
 * @param {Record<string, unknown>} containerEl
 * @param {{ tree?: unknown, state?: Record<string, unknown>, onChange?: unknown | null, onAction?: unknown | null, onError?: unknown | null, themeAndI18n?: unknown | null }} [options]
 * @returns {Record<string, unknown>}
 */
function createSchemaUiController(doc, containerEl, options) {
  const tree = getOwn(options, 'tree');
  const rawState = getOwn(options, 'state');
  const onChange = getOwn(options, 'onChange') || null;
  const onAction = getOwn(options, 'onAction') || null;
  const onError = getOwn(options, 'onError') || null;
  const themeAndI18n = getOwn(options, 'themeAndI18n') || null;
  const validation = validateUiTree(tree);
  if (!validation.ok) {
    throw new _Error(`${validation.reason}: ${_ArrayJoin(validation.errors || [], '; ')}`);
  }

  let currentTree = tree;
  let currentState = rawState && typeof rawState === 'object' ? cloneStateNullProto(rawState) : _ObjectCreate(null);
  const knownPasswordFieldPaths = new _Set();
  collectPasswordFieldPaths(currentTree, knownPasswordFieldPaths);
  let lastUpdateSignature = null;
  let disposed = false;
  const elementsById = new _Map(); // nodeId -> { nodeType, wrapperEl, controlEl, labelEl }
  const refsByNode = new _WeakMap(); // nodeObj -> ref (supports state sync even without node.id)

  function reportCallbackError(kind, err) {
    if (typeof onError === 'function') {
      try {
        onError(err, kind);
        return;
      } catch (reportErr) {
        reportSafeWarn(`ui-schema-renderer:${kind}:onError`, reportErr);
      }
    }
    reportSafeWarn(`ui-schema-renderer:${kind}`, err);
  }

  function emitChange(field, value) {
    if (field) {
      setStateField(currentState, field, value);
    }
    lastUpdateSignature = null;
    if (typeof onChange === 'function') {
      try {
        onChange({ field, value, state: cloneStateNullProto(currentState) });
      } catch (err) {
        reportCallbackError('onChange', err);
      }
    }
    // Re-evaluate visibleWhen / disabledWhen across all mounted nodes in place
    syncVisibilityAndDisabled(currentTree);
  }

  function emitAction(actionId, payload) {
    if (typeof onAction === 'function') {
      try {
        onAction({ actionId, payload, state: cloneStateNullProto(currentState) });
      } catch (err) {
        reportCallbackError('onAction', err);
      }
    }
  }

  function applyCommonFlags(wrapperEl, controlEl, node) {
    const visibleWhen = getOwn(node, 'visibleWhen');
    const disabledWhen = getOwn(node, 'disabledWhen');
    const tooltip = getOwn(node, 'tooltip');
    const visible = visibleWhen ? evaluateUiCondition(visibleWhen, currentState) : true;
    const disabled = _Boolean(getOwn(node, 'disabled')) || (disabledWhen ? evaluateUiCondition(disabledWhen, currentState) : false);
    if (visible) {
      if (typeof wrapperEl.removeAttribute === 'function') wrapperEl.removeAttribute('hidden');
      wrapperEl.hidden = false;
    } else {
      if (typeof wrapperEl.setAttribute === 'function') wrapperEl.setAttribute('hidden', 'true');
      wrapperEl.hidden = true;
    }
    if (typeof tooltip === 'string' && tooltip) {
      if (typeof wrapperEl.setAttribute === 'function') wrapperEl.setAttribute('title', tooltip);
    } else if (typeof wrapperEl.removeAttribute === 'function') {
      wrapperEl.removeAttribute('title');
    }
    if (controlEl && 'disabled' in controlEl) {
      controlEl.disabled = disabled;
    }
    if (
      controlEl &&
      typeof controlEl.getAttribute === 'function' &&
      (controlEl.getAttribute('data-ag-segmented') === '1' || controlEl.getAttribute('data-ag-tabs') === '1')
    ) {
      if (typeof controlEl.setAttribute === 'function') {
        controlEl.setAttribute('aria-disabled', disabled ? 'true' : 'false');
      }
      const kids = controlEl.childNodes || [];
      const isTabsControl = controlEl.getAttribute('data-ag-tabs') === '1';
      let rovingTab = null;
      for (let i = 0; i < kids.length; i += 1) {
        const kid = kids[i];
        if (kid && 'disabled' in kid) {
          const optDisabled =
            typeof kid.getAttribute === 'function' && kid.getAttribute('data-ag-opt-disabled') === '1';
          kid.disabled = disabled || optDisabled;
        }
        if (isTabsControl && kid && typeof kid.setAttribute === 'function') {
          if (disabled) {
            kid.setAttribute('tabindex', '-1');
          } else if (!rovingTab && typeof kid.getAttribute === 'function' && kid.getAttribute('aria-selected') === 'true') {
            rovingTab = kid;
          }
        }
      }
      if (isTabsControl && !disabled) {
        if (!rovingTab && kids.length > 0) rovingTab = kids[0];
        for (let i = 0; i < kids.length; i += 1) {
          const kid = kids[i];
          if (kid && typeof kid.setAttribute === 'function') {
            kid.setAttribute('tabindex', kid === rovingTab ? '0' : '-1');
          }
        }
      }
    }
  }

  function focusElementSafe(el) {
    if (!el || typeof el.focus !== 'function') return;
    try {
      el.focus();
    } catch (err) {
      reportSafeWarn('ui-schema-renderer:focusElementSafe', err);
    }
  }

  function collectEnabledTabEntries(btnEntries) {
    const enabled = [];
    for (let k = 0; k < btnEntries.length; k += 1) {
      const candidate = btnEntries[k];
      if (candidate && candidate.btn && !candidate.btn.disabled) {
        pushSafeOwn(enabled, candidate);
      }
    }
    return enabled;
  }

  function resolveTablistTargetEntry(btnEntries, entry, key) {
    const enabled = collectEnabledTabEntries(btnEntries);
    if (enabled.length === 0) return null;
    if (key === 'Home') return enabled[0];
    if (key === 'End') return enabled[enabled.length - 1];
    if (key !== 'ArrowRight' && key !== 'ArrowLeft') return null;
    let curIdx = -1;
    for (let k = 0; k < enabled.length; k += 1) {
      if (enabled[k] === entry) {
        curIdx = k;
        break;
      }
    }
    if (curIdx < 0) return null;
    const step = key === 'ArrowRight' ? 1 : -1;
    return enabled[(curIdx + step + enabled.length) % enabled.length];
  }

  function renderOptionButtons(targetEl, optionsList, activeValue, fieldNameOrGetter, cfg) {
    while (targetEl.firstChild) targetEl.removeChild(targetEl.firstChild);
    const activeStr = activeValue !== undefined && activeValue !== null ? _String(activeValue) : '';
    const opts = _ArrayIsArray(optionsList) ? optionsList : [];
    const btnEntries = [];
    const resolveFieldName = () => (typeof fieldNameOrGetter === 'function' ? fieldNameOrGetter() : fieldNameOrGetter);
    const syncTabRovingTabindex = (selectedBtn) => {
      if (cfg.role !== 'tab') return;
      const kids = targetEl.childNodes || [];
      let matched = null;
      if (selectedBtn && !selectedBtn.disabled && typeof selectedBtn.setAttribute === 'function') {
        matched = selectedBtn;
      } else {
        for (let j = 0; j < kids.length; j += 1) {
          const kid = kids[j];
          if (kid && !kid.disabled && typeof kid.getAttribute === 'function' && kid.getAttribute(cfg.activeAttr) === 'true') {
            matched = kid;
            break;
          }
        }
        if (!matched) {
          for (let j = 0; j < kids.length; j += 1) {
            const kid = kids[j];
            if (kid && !kid.disabled) {
              matched = kid;
              break;
            }
          }
        }
      }
      for (let j = 0; j < kids.length; j += 1) {
        const kid = kids[j];
        if (kid && typeof kid.setAttribute === 'function') {
          kid.setAttribute('tabindex', kid === matched && !kid.disabled ? '0' : '-1');
        }
      }
    };
    const activateEntry = (entry) => {
      if (!entry || !entry.btn || entry.btn.disabled) return;
      const kids = targetEl.childNodes || [];
      for (let j = 0; j < kids.length; j += 1) {
        const kid = kids[j];
        if (kid && typeof kid.setAttribute === 'function') {
          kid.setAttribute(cfg.activeAttr, kid === entry.btn ? 'true' : 'false');
        }
      }
      syncTabRovingTabindex(entry.btn);
      emitChange(resolveFieldName(), entry.optVal);
    };
    const optsLen = opts.length > MAX_OPTIONS_PER_CONTROL ? MAX_OPTIONS_PER_CONTROL : opts.length;
    for (let i = 0; i < optsLen; i += 1) {
      if (!_ObjectHasOwn(opts, i)) continue;
      const o = opts[i];
      const isObjOpt = _Boolean(o && typeof o === 'object');
      const rawOptVal = isObjOpt ? getOwn(o, 'value') : o;
      const rawOptLabel = isObjOpt ? getOwn(o, 'label') || rawOptVal : o;
      const optVal = _String(rawOptVal);
      const optLabel = _String(rawOptLabel);
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = cfg.btnClass;
      if (cfg.role) {
        btn.setAttribute('role', cfg.role);
        if (cfg.role === 'tab' && isObjOpt) {
          const panelId = getOwn(o, 'panelId') || getOwn(o, 'controls');
          if (typeof panelId === 'string' && _StringTrim(panelId)) {
            btn.setAttribute('aria-controls', _StringTrim(panelId));
          }
        }
      }
      btn.setAttribute(cfg.valueAttr, optVal);
      btn.setAttribute(cfg.activeAttr, activeStr === optVal ? 'true' : 'false');
      if (isObjOpt && getOwn(o, 'disabled') === true) {
        btn.disabled = true;
        btn.setAttribute('data-ag-opt-disabled', '1');
      }
      btn.textContent = optLabel;
      const entry = { btn, optVal };
      pushSafeOwn(btnEntries, entry);
      btn.addEventListener('click', (ev) => {
        if (!isTrustedUiEvent(ev, btn)) return;
        activateEntry(entry);
      });
      if (cfg.role === 'tab') {
        btn.addEventListener('keydown', (ev) => {
          if (!isTrustedUiEvent(ev, btn)) return;
          const target = resolveTablistTargetEntry(btnEntries, entry, ev.key);
          if (!target) return;
          if (typeof ev.preventDefault === 'function') ev.preventDefault();
          focusElementSafe(target.btn);
          activateEntry(target);
        });
      }
      targetEl.appendChild(btn);
    }
    syncTabRovingTabindex(null);
  }

  function appendListBadge(parentEl, b) {
    if (b === null || b === undefined) return;
    const badgeEl = doc.createElement('span');
    badgeEl.className = 'ag-badge';
    if (typeof b === 'object') {
      const bVariant = getOwn(b, 'variant');
      const bLabel = getOwn(b, 'label');
      const bText = getOwn(b, 'text');
      if (bVariant) badgeEl.setAttribute('data-variant', _String(bVariant));
      badgeEl.textContent = _String(bLabel !== undefined ? bLabel : bText || '');
    } else {
      badgeEl.textContent = _String(b);
    }
    if (badgeEl.textContent) parentEl.appendChild(badgeEl);
  }

  function appendListActionButton(parentEl, act, defaultPayload, focusMeta) {
    const actId = getOwn(act, 'actionId');
    if (!act || !actId) return null;
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = 'ag-btn';
    const actVariant = getOwn(act, 'variant');
    if (actVariant) btn.setAttribute('data-variant', _String(actVariant));
    if (getOwn(act, 'disabled')) btn.disabled = true;
    if (focusMeta && focusMeta.itemId !== null && focusMeta.itemId !== undefined) {
      btn.setAttribute('data-ag-item-id', focusMeta.itemId);
    }
    btn.setAttribute('data-ag-action-id', _String(actId));
    if (focusMeta && focusMeta.actionIdx !== undefined) {
      btn.setAttribute('data-ag-action-idx', _String(focusMeta.actionIdx));
    }
    btn.textContent = _String(getOwn(act, 'label') || getOwn(act, 'actionLabel') || 'Open');
    const actPayload = getOwn(act, 'payload');
    btn.addEventListener('click', (ev) => {
      if (!isTrustedUiEvent(ev, btn)) return;
      emitAction(actId, actPayload !== undefined ? actPayload : defaultPayload);
    });
    parentEl.appendChild(btn);
    return btn;
  }

  function populateListItems(listEl, rawItems, listState, focusNewIndex = -1) {
    let focusedItemId = null;
    let focusedActionId = null;
    let focusedActionIdx = null;
    const listRoot = typeof listEl.getRootNode === 'function' ? listEl.getRootNode() : null;
    const activeEl = (listRoot && listRoot.activeElement) || doc.activeElement;
    if (
      focusNewIndex < 0 &&
      activeEl &&
      typeof activeEl.getAttribute === 'function' &&
      (typeof listEl.contains !== 'function' || listEl.contains(activeEl))
    ) {
      focusedItemId = activeEl.getAttribute('data-ag-item-id');
      focusedActionId = activeEl.getAttribute('data-ag-action-id');
      focusedActionIdx = activeEl.getAttribute('data-ag-action-idx');
    }
    while (listEl.firstChild) listEl.removeChild(listEl.firstChild);
    const items = _ArrayIsArray(rawItems) ? rawItems : [];
    const pageLimit =
      listState && _NumberIsInteger(listState.limit) && listState.limit > 0
        ? listState.limit
        : DEFAULT_LIST_PAGE_SIZE;
    const renderCount = items.length > pageLimit ? pageLimit : items.length;
    let restoreFocusEl = null;
    let restoreFallbackBtn = null;
    let restoreFallbackLi = null;
    let newFocusTarget = null;
    for (let i = 0; i < renderCount; i += 1) {
      if (!_ObjectHasOwn(items, i)) continue;
      const item = items[i];
      const li = doc.createElement('li');
      li.className = 'ag-list-item';
      const isObj = _Boolean(item && typeof item === 'object');
      const itemSubtitle = isObj ? getOwn(item, 'subtitle') : undefined;
      const itemBadges = isObj ? getOwn(item, 'badges') : undefined;
      const itemLabel = isObj ? getOwn(item, 'label') : undefined;
      const itemText = isObj ? getOwn(item, 'text') : undefined;
      const hasRichFields = _Boolean(isObj && (itemSubtitle || (_ArrayIsArray(itemBadges) && itemBadges.length > 0)));
      if (hasRichFields) {
        const bodyEl = doc.createElement('div');
        bodyEl.className = 'ag-list-body';
        const headEl = doc.createElement('div');
        headEl.className = 'ag-list-head';
        const titleSpan = doc.createElement('span');
        titleSpan.className = 'ag-list-title';
        titleSpan.textContent = _String(itemLabel || itemText || '');
        headEl.appendChild(titleSpan);
        if (_ArrayIsArray(itemBadges)) {
          for (let b = 0; b < itemBadges.length; b += 1) {
            if (_ObjectHasOwn(itemBadges, b)) appendListBadge(headEl, itemBadges[b]);
          }
        }
        bodyEl.appendChild(headEl);
        if (itemSubtitle) {
          const subEl = doc.createElement('span');
          subEl.className = 'ag-list-subtitle';
          subEl.textContent = _String(itemSubtitle);
          bodyEl.appendChild(subEl);
        }
        li.appendChild(bodyEl);
      } else {
        const textSpan = doc.createElement('span');
        textSpan.textContent = _String(isObj ? itemLabel || itemText || '' : item);
        li.appendChild(textSpan);
      }

      const rawActions = isObj ? getOwn(item, 'actions') : undefined;
      const actions = _ArrayIsArray(rawActions) ? rawActions : null;
      const itemId = isObj ? getOwn(item, 'id') : undefined;
      const liItemId = itemId !== undefined && itemId !== null ? _String(itemId) : null;
      if (liItemId) li.setAttribute('data-ag-item-id', liItemId);
      const itemActionId = isObj ? getOwn(item, 'actionId') : undefined;
      const isFocusedRow = _Boolean(focusedItemId && liItemId === focusedItemId);
      if (actions && actions.length > 0) {
        const actionsWrap = doc.createElement('div');
        actionsWrap.className = 'ag-list-actions';
        for (let a = 0; a < actions.length; a += 1) {
          if (!_ObjectHasOwn(actions, a)) continue;
          const actObj = actions[a];
          const actBtn = appendListActionButton(actionsWrap, actObj, itemId, {
            itemId: liItemId,
            actionIdx: a,
          });
          if (isFocusedRow && actBtn) {
            if (!restoreFallbackBtn) restoreFallbackBtn = actBtn;
            const actIdStr = _String(getOwn(actObj, 'actionId') || '');
            if (focusedActionId && actIdStr === focusedActionId) {
              restoreFocusEl = actBtn;
            } else if (!restoreFocusEl && focusedActionIdx !== null && _String(a) === focusedActionIdx) {
              restoreFocusEl = actBtn;
            }
          }
        }
        li.appendChild(actionsWrap);
      } else if (isObj && itemActionId) {
        const singleBtn = appendListActionButton(
          li,
          { actionId: itemActionId, label: getOwn(item, 'actionLabel') || 'Open', payload: getOwn(item, 'payload') },
          itemId,
          { itemId: liItemId, actionIdx: 0 }
        );
        if (isFocusedRow && singleBtn) {
          if (!restoreFallbackBtn) restoreFallbackBtn = singleBtn;
          if (focusedActionId && _String(itemActionId) === focusedActionId) {
            restoreFocusEl = singleBtn;
          }
        }
      }
      if (isFocusedRow) {
        restoreFallbackLi = li;
      }
      if (focusNewIndex >= 0 && i === focusNewIndex && !newFocusTarget) {
        newFocusTarget = li;
      }
      listEl.appendChild(li);
    }
    let nextMoreBtn = null;
    if (items.length > renderCount) {
      const remaining = items.length - renderCount;
      const moreRow = doc.createElement('li');
      moreRow.className = 'ag-list-item';
      const moreBtn = doc.createElement('button');
      moreBtn.type = 'button';
      moreBtn.className = 'ag-btn';
      moreBtn.setAttribute('data-ag-list-show-more', '1');
      moreBtn.textContent = isKoreanLocale(themeAndI18n)
        ? `더 보기 (${remaining}개 남음)`
        : `Show more (${remaining} more)`;
      moreBtn.addEventListener('click', (ev) => {
        if (!isTrustedUiEvent(ev, moreBtn)) return;
        const prevCount = renderCount;
        const nextState = listState || { limit: pageLimit };
        nextState.limit = pageLimit + DEFAULT_LIST_PAGE_SIZE;
        populateListItems(listEl, rawItems, nextState, prevCount);
      });
      nextMoreBtn = moreBtn;
      moreRow.appendChild(moreBtn);
      listEl.appendChild(moreRow);
    }
    const targetFocus =
      focusNewIndex >= 0
        ? newFocusTarget || nextMoreBtn
        : restoreFocusEl || restoreFallbackBtn || restoreFallbackLi;
    if (targetFocus && typeof targetFocus.focus === 'function') {
      if ((targetFocus === restoreFallbackLi || targetFocus === newFocusTarget) && typeof targetFocus.setAttribute === 'function') {
        targetFocus.setAttribute('tabindex', '-1');
      }
      try {
        targetFocus.focus();
      } catch (focusErr) {
        reportSafeWarn('ui-schema-renderer:restoreListFocus', focusErr);
      }
    }
  }

  function listWindowSignature(rawItems, limit) {
    const items = _ArrayIsArray(rawItems) ? rawItems : [];
    const cap = items.length > limit ? limit : items.length;
    const state = { nodes: 0, overflow: false };
    const parts = [];
    for (let i = 0; i < cap; i += 1) {
      if (!_ObjectHasOwn(items, i)) pushSafeOwn(parts, 'H');
      else pushSafeOwn(parts, encodeValueSignature(items[i], state, 1));
      if (state.overflow) return null;
    }
    return `L:${items.length}:${cap}:${_ArrayJoin(parts, ',')}`;
  }

  function syncFieldErrorEl(wrapperEl, ref, errorMsg) {
    const clean = typeof errorMsg === 'string' && _StringTrim(errorMsg) ? _StringTrim(errorMsg) : '';
    if (clean) {
      if (!ref.errorEl) {
        ref.errorEl = doc.createElement('span');
        ref.errorEl.className = 'ag-field-error';
        ref.errorEl.setAttribute('role', 'alert');
        moduleFieldAriaSeq += 1;
        ref.errorId = `ag-field-err-${moduleFieldAriaSeq}`;
        ref.errorEl.setAttribute('id', ref.errorId);
        wrapperEl.appendChild(ref.errorEl);
      }
      ref.errorEl.textContent = clean;
      if (ref.controlEl && typeof ref.controlEl.setAttribute === 'function') {
        ref.controlEl.setAttribute('aria-invalid', 'true');
        if (ref.errorId) ref.controlEl.setAttribute('aria-describedby', ref.errorId);
      }
    } else {
      if (ref.errorEl && ref.errorEl.parentNode) {
        ref.errorEl.parentNode.removeChild(ref.errorEl);
        ref.errorEl = null;
      }
      if (ref.controlEl && typeof ref.controlEl.removeAttribute === 'function') {
        ref.controlEl.removeAttribute('aria-invalid');
        ref.controlEl.removeAttribute('aria-describedby');
      }
    }
  }

  function syncLabelEl(ref, labelText, tagName, className) {
    const clean = labelText !== undefined && labelText !== null ? _String(labelText) : '';
    const targetParent = ref.labelParentEl || ref.wrapperEl;
    if (clean) {
      if (!ref.labelEl && targetParent) {
        ref.labelEl = doc.createElement(tagName);
        ref.labelEl.className = className;
        if (tagName === 'label' && ref.controlEl && typeof ref.controlEl.getAttribute === 'function') {
          const ctrlId = ref.controlEl.getAttribute('id');
          if (ctrlId) ref.labelEl.setAttribute('for', ctrlId);
        }
        if (targetParent.firstChild && typeof targetParent.insertBefore === 'function') {
          targetParent.insertBefore(ref.labelEl, targetParent.firstChild);
        } else if (typeof targetParent.appendChild === 'function') {
          targetParent.appendChild(ref.labelEl);
        }
      }
      if (ref.labelEl) ref.labelEl.textContent = clean;
    } else if (ref.labelEl && ref.labelEl.parentNode) {
      ref.labelEl.parentNode.removeChild(ref.labelEl);
      ref.labelEl = null;
    }
  }

  function createFieldContainer(tagName, labelText, labelTagName = 'span') {
    const wrapperEl = doc.createElement(tagName);
    wrapperEl.className = 'ag-field';
    let labelEl = null;
    if (labelText) {
      labelEl = doc.createElement(labelTagName);
      labelEl.className = 'ag-field-label';
      labelEl.textContent = _String(labelText);
      wrapperEl.appendChild(labelEl);
    }
    return { wrapperEl, labelEl };
  }

  function syncVisibilityAndDisabled(node) {
    if (!node || typeof node !== 'object') return;
    const nodeId = getOwn(node, 'id');
    const ref = (nodeId && _MapGet(elementsById, nodeId)) || _WeakMapGet(refsByNode, node) || null;
    if (ref) {
      patchExistingNode(ref, node);
    }
    const children = getOwn(node, 'children');
    if (_ArrayIsArray(children)) {
      for (let i = 0; i < children.length; i += 1) {
        if (_ObjectHasOwn(children, i)) syncVisibilityAndDisabled(children[i]);
      }
    }
  }

  function patchExistingNode(ref, node) {
    const nodeType = getOwn(node, 'type');
    if (!ref || ref.nodeType !== nodeType) return false;
    if (ref.liveSpec) {
      ref.liveSpec.current = node;
    }
    applyCommonFlags(ref.wrapperEl, ref.controlEl, node);
    const nodeField = getOwn(node, 'field');
    const nodeValue = getOwn(node, 'value');
    const nodeLabel = getOwn(node, 'label');
    const nodeText = getOwn(node, 'text');
    const nodeVariant = getOwn(node, 'variant');
    const val = nodeField ? readStateField(currentState, nodeField) : nodeValue;

    switch (nodeType) {
      case UI_NODE_TYPE.HEADING:
      case UI_NODE_TYPE.TEXT:
      case UI_NODE_TYPE.BADGE:
      case UI_NODE_TYPE.ALERT: {
        const nodeTone = getOwn(node, 'tone');
        ref.wrapperEl.textContent = _String(nodeText !== undefined ? nodeText : nodeLabel || '');
        if (nodeType === UI_NODE_TYPE.ALERT) {
          ref.wrapperEl.setAttribute('role', nodeVariant === 'danger' ? 'alert' : 'status');
        }
        if (nodeVariant) ref.wrapperEl.setAttribute('data-variant', _String(nodeVariant));
        else if (typeof ref.wrapperEl.removeAttribute === 'function') ref.wrapperEl.removeAttribute('data-variant');
        if (nodeTone) ref.wrapperEl.setAttribute('data-tone', _String(nodeTone));
        else if (typeof ref.wrapperEl.removeAttribute === 'function') ref.wrapperEl.removeAttribute('data-tone');
        return true;
      }
      case UI_NODE_TYPE.BUTTON:
        ref.controlEl.textContent = _String(nodeLabel || nodeText || 'Action');
        if (nodeVariant) ref.controlEl.setAttribute('data-variant', _String(nodeVariant));
        else if (typeof ref.controlEl.removeAttribute === 'function') ref.controlEl.removeAttribute('data-variant');
        return true;
      case UI_NODE_TYPE.TOGGLE:
        syncLabelEl(ref, nodeLabel, 'span', 'ag-field-label');
        if (ref.controlEl) ref.controlEl.checked = _Boolean(val);
        syncFieldErrorEl(ref.wrapperEl, ref, getOwn(node, 'error'));
        return true;
      case UI_NODE_TYPE.INPUT:
      case UI_NODE_TYPE.TEXTAREA: {
        const nodePlaceholder = getOwn(node, 'placeholder');
        const nodeInputType = getOwn(node, 'inputType');
        const nodeInputMode = getOwn(node, 'inputMode');
        const nodeRows = getOwn(node, 'rows');
        const nodeError = getOwn(node, 'error');
        syncLabelEl(ref, nodeLabel, 'label', 'ag-field-label');
        const activeEl =
          ref.controlEl &&
          typeof ref.controlEl.getRootNode === 'function' &&
          ref.controlEl.getRootNode() &&
          ref.controlEl.getRootNode().activeElement
            ? ref.controlEl.getRootNode().activeElement
            : doc.activeElement;
        if (ref.controlEl && activeEl !== ref.controlEl) {
          ref.controlEl.value = val !== undefined && val !== null ? _String(val) : '';
        }
        if (ref.controlEl) {
          if (nodePlaceholder !== undefined && nodePlaceholder !== null && _String(nodePlaceholder) !== '') {
            ref.controlEl.setAttribute('placeholder', _String(nodePlaceholder));
          } else if (typeof ref.controlEl.removeAttribute === 'function') {
            ref.controlEl.removeAttribute('placeholder');
          }
        }
        if (ref.controlEl && nodeType === UI_NODE_TYPE.INPUT) {
          const normInputType = typeof nodeInputType === 'string' ? _StringToLowerCase(_StringTrim(nodeInputType)) : '';
          ref.controlEl.type =
            normInputType === 'password' || normInputType === 'number' || normInputType === 'url'
              ? normInputType
              : 'text';
          if (normInputType === 'password' || normInputType === 'url') {
            ref.controlEl.setAttribute('spellcheck', 'false');
          } else if (typeof ref.controlEl.removeAttribute === 'function') {
            ref.controlEl.removeAttribute('spellcheck');
          }
          if (nodeInputMode) ref.controlEl.setAttribute('inputmode', _String(nodeInputMode));
          else if (typeof ref.controlEl.removeAttribute === 'function') ref.controlEl.removeAttribute('inputmode');
        }
        if (ref.controlEl && nodeType === UI_NODE_TYPE.TEXTAREA) {
          if (_NumberIsInteger(nodeRows) && nodeRows > 0) {
            ref.controlEl.setAttribute('rows', _String(nodeRows));
          } else if (typeof ref.controlEl.removeAttribute === 'function') {
            ref.controlEl.removeAttribute('rows');
          }
        }
        syncFieldErrorEl(ref.wrapperEl, ref, nodeError);
        return true;
      }
      case UI_NODE_TYPE.SELECT:
        syncLabelEl(ref, nodeLabel, 'label', 'ag-field-label');
        if (ref.controlEl) {
          // Rebuild options when signature changes (including in-place array mutations)
          const rawOptions = getOwn(node, 'options');
          const opts = _ArrayIsArray(rawOptions) ? rawOptions : [];
          const cappedLen = opts.length > MAX_OPTIONS_PER_CONTROL ? MAX_OPTIONS_PER_CONTROL : opts.length;
          const optSig = computeOptionsSignature(opts);
          if (optSig === null || ref.optSig !== optSig) {
            while (ref.controlEl.firstChild) ref.controlEl.removeChild(ref.controlEl.firstChild);
            for (let i = 0; i < cappedLen; i += 1) {
              if (!_ObjectHasOwn(opts, i)) continue;
              const o = opts[i];
              const isObjOpt = _Boolean(o && typeof o === 'object');
              const rawOptVal = isObjOpt ? getOwn(o, 'value') : o;
              const optEl = doc.createElement('option');
              optEl.value = _String(rawOptVal);
              optEl.textContent = _String(isObjOpt ? getOwn(o, 'label') || rawOptVal : o);
              ref.controlEl.appendChild(optEl);
            }
            ref.optSig = optSig;
            ref.optionsRef = opts;
          }
          if (val !== undefined && val !== null) ref.controlEl.value = _String(val);
        }
        syncFieldErrorEl(ref.wrapperEl, ref, getOwn(node, 'error'));
        return true;
      case UI_NODE_TYPE.SEGMENTED:
      case UI_NODE_TYPE.TABS: {
        syncLabelEl(ref, nodeLabel, 'span', 'ag-field-label');
        if (ref.controlEl) {
          if (nodeLabel) ref.controlEl.setAttribute('aria-label', _String(nodeLabel));
          else if (typeof ref.controlEl.removeAttribute === 'function') ref.controlEl.removeAttribute('aria-label');
          const isTabs = nodeType === UI_NODE_TYPE.TABS;
          const btnCfg = isTabs
            ? { btnClass: 'ag-tab-btn', valueAttr: 'data-ag-tab-value', activeAttr: 'aria-selected', role: 'tab' }
            : { btnClass: 'ag-segmented-btn', valueAttr: 'data-ag-segment-value', activeAttr: 'aria-pressed', role: null };
          const rawOptions = getOwn(node, 'options');
          const opts = _ArrayIsArray(rawOptions) ? rawOptions : [];
          const optSig = computeOptionsSignature(opts);
          if (optSig === null || ref.optSig !== optSig) {
            const getLiveField = () => {
              const cur = (ref.liveSpec && ref.liveSpec.current) || node;
              return getOwn(cur, 'field') || getOwn(cur, 'id');
            };
            renderOptionButtons(ref.controlEl, opts, val, getLiveField, btnCfg);
            ref.optSig = optSig;
            ref.optionsRef = opts;
          } else {
            const activeStr = val !== undefined && val !== null ? _String(val) : '';
            const kids = ref.controlEl.childNodes || [];
            let activeKid = null;
            for (let i = 0; i < kids.length; i += 1) {
              const kid = kids[i];
              if (kid && typeof kid.getAttribute === 'function' && typeof kid.setAttribute === 'function') {
                const isSelected = kid.getAttribute(btnCfg.valueAttr) === activeStr;
                kid.setAttribute(btnCfg.activeAttr, isSelected ? 'true' : 'false');
                if (isSelected && !activeKid) activeKid = kid;
              }
            }
            if (isTabs) {
              const rovingTarget = activeKid || (kids.length > 0 ? kids[0] : null);
              for (let i = 0; i < kids.length; i += 1) {
                const kid = kids[i];
                if (kid && typeof kid.setAttribute === 'function') {
                  kid.setAttribute('tabindex', kid === rovingTarget ? '0' : '-1');
                }
              }
            }
          }
          applyCommonFlags(ref.wrapperEl, ref.controlEl, node);
        }
        return true;
      }
      case UI_NODE_TYPE.SLIDER: {
        const nodeMin = getOwn(node, 'min');
        const nodeMax = getOwn(node, 'max');
        const nodeStep = getOwn(node, 'step');
        syncLabelEl(ref, nodeLabel, 'label', 'ag-field-label');
        if (ref.controlEl) {
          if (nodeMin !== undefined) ref.controlEl.setAttribute('min', _String(nodeMin));
          else if (typeof ref.controlEl.removeAttribute === 'function') ref.controlEl.removeAttribute('min');
          if (nodeMax !== undefined) ref.controlEl.setAttribute('max', _String(nodeMax));
          else if (typeof ref.controlEl.removeAttribute === 'function') ref.controlEl.removeAttribute('max');
          if (nodeStep !== undefined) ref.controlEl.setAttribute('step', _String(nodeStep));
          else if (typeof ref.controlEl.removeAttribute === 'function') ref.controlEl.removeAttribute('step');
          if (val !== undefined && val !== null) {
            ref.controlEl.value = _String(val);
          }
        }
        syncFieldErrorEl(ref.wrapperEl, ref, getOwn(node, 'error'));
        return true;
      }
      case UI_NODE_TYPE.PROGRESS: {
        const nodeMax = getOwn(node, 'max');
        const nodeId = getOwn(node, 'id');
        syncLabelEl(ref, nodeLabel, 'span', 'ag-field-label');
        if (ref.controlEl) {
          const progVal = nodeField ? val : nodeValue;
          const pvNum = typeof progVal === 'number' ? progVal : typeof progVal === 'string' && _StringTrim(progVal) !== '' ? _Number(progVal) : _NumberNaN;
          const pmNum = typeof nodeMax === 'number' ? nodeMax : typeof nodeMax === 'string' && _StringTrim(nodeMax) !== '' ? _Number(nodeMax) : _NumberNaN;
          ref.controlEl.value = _NumberIsFinite(pvNum) ? pvNum : 0;
          ref.controlEl.max = _NumberIsFinite(pmNum) && pmNum > 0 ? pmNum : 100;
          ref.controlEl.setAttribute('aria-label', _String(nodeLabel || nodeId || resolveDefaultProgressLabel(themeAndI18n)));
          if (nodeVariant) ref.controlEl.setAttribute('data-variant', _String(nodeVariant));
          else if (typeof ref.controlEl.removeAttribute === 'function') ref.controlEl.removeAttribute('data-variant');
        }
        return true;
      }
      case UI_NODE_TYPE.SECTION: {
        const nodeTitle = getOwn(node, 'title');
        syncLabelEl(ref, nodeTitle, 'div', 'ag-section-title');
        return true;
      }
      case UI_NODE_TYPE.LIST: {
        const nodeItems = getOwn(node, 'items');
        if (!ref.listState) ref.listState = { limit: DEFAULT_LIST_PAGE_SIZE };
        const listSig = listWindowSignature(nodeItems || [], ref.listState.limit);
        if ((listSig === null || ref.optSig !== listSig) && ref.wrapperEl) {
          populateListItems(ref.wrapperEl, nodeItems, ref.listState);
          ref.optSig = listSig;
        }
        return true;
      }
      default:
        return true;
    }
  }

  function buildNodeElement(node) {
    const liveSpec = _ObjectCreate(null);
    liveSpec.current = node;
    let wrapperEl = null;
    let controlEl = null;
    let labelEl = null;
    let labelParentEl = null;
    let errorEl = null;
    let errorId = null;
    let childrenMountEl = null;
    let optSig = null;
    let optionsRef = null;
    let listState = null;
    const nodeType = getOwn(node, 'type');
    const nodeId = getOwn(node, 'id');
    const nodeField = getOwn(node, 'field');
    const nodeValue = getOwn(node, 'value');
    const nodeLabel = getOwn(node, 'label');
    const nodeText = getOwn(node, 'text');
    const nodeVariant = getOwn(node, 'variant');
    const stateVal = nodeField ? readStateField(currentState, nodeField) : nodeValue;

    switch (nodeType) {
      case UI_NODE_TYPE.STACK: {
        wrapperEl = doc.createElement('div');
        wrapperEl.className = 'ag-stack';
        childrenMountEl = wrapperEl;
        break;
      }
      case UI_NODE_TYPE.ROW: {
        wrapperEl = doc.createElement('div');
        wrapperEl.className = 'ag-row';
        childrenMountEl = wrapperEl;
        break;
      }
      case UI_NODE_TYPE.SECTION: {
        wrapperEl = doc.createElement('section');
        wrapperEl.className = 'ag-section';
        const nodeTitle = getOwn(node, 'title');
        if (nodeTitle) {
          labelEl = doc.createElement('div');
          labelEl.className = 'ag-section-title';
          labelEl.textContent = _String(nodeTitle);
          wrapperEl.appendChild(labelEl);
        }
        childrenMountEl = wrapperEl;
        break;
      }
      case UI_NODE_TYPE.HEADING: {
        const rawLevel = getOwn(node, 'level');
        const level = _NumberIsInteger(rawLevel) && rawLevel >= 1 && rawLevel <= 6 ? rawLevel : 3;
        wrapperEl = doc.createElement(`h${level}`);
        wrapperEl.className = 'ag-heading';
        wrapperEl.textContent = _String(nodeText || '');
        break;
      }
      case UI_NODE_TYPE.TEXT: {
        wrapperEl = doc.createElement('p');
        wrapperEl.className = 'ag-text';
        const nodeTone = getOwn(node, 'tone');
        if (nodeTone) wrapperEl.setAttribute('data-tone', _String(nodeTone));
        wrapperEl.textContent = _String(nodeText || '');
        break;
      }
      case UI_NODE_TYPE.BADGE: {
        wrapperEl = doc.createElement('span');
        wrapperEl.className = 'ag-badge';
        if (nodeVariant) wrapperEl.setAttribute('data-variant', _String(nodeVariant));
        wrapperEl.textContent = _String(nodeText || '');
        break;
      }
      case UI_NODE_TYPE.DIVIDER: {
        wrapperEl = doc.createElement('hr');
        wrapperEl.className = 'ag-divider';
        break;
      }
      case UI_NODE_TYPE.ALERT: {
        wrapperEl = doc.createElement('div');
        wrapperEl.className = 'ag-alert';
        wrapperEl.setAttribute('role', nodeVariant === 'danger' ? 'alert' : 'status');
        if (nodeVariant) wrapperEl.setAttribute('data-variant', _String(nodeVariant));
        wrapperEl.textContent = _String(nodeText || '');
        break;
      }
      case UI_NODE_TYPE.BUTTON: {
        controlEl = doc.createElement('button');
        controlEl.type = 'button';
        controlEl.className = 'ag-btn';
        if (nodeVariant) controlEl.setAttribute('data-variant', _String(nodeVariant));
        controlEl.textContent = _String(nodeLabel || nodeText || 'Action');
        controlEl.addEventListener('click', (ev) => {
          if (!isTrustedUiEvent(ev, controlEl)) return;
          const cur = liveSpec.current || node;
          emitAction(getOwn(cur, 'actionId') || getOwn(cur, 'id') || 'action', getOwn(cur, 'payload'));
        });
        wrapperEl = controlEl;
        break;
      }
      case UI_NODE_TYPE.TOGGLE: {
        wrapperEl = doc.createElement('div');
        wrapperEl.className = 'ag-field';
        const toggleRowEl = doc.createElement('label');
        toggleRowEl.className = 'ag-toggle-row';
        labelParentEl = toggleRowEl;
        if (nodeLabel) {
          labelEl = doc.createElement('span');
          labelEl.className = 'ag-field-label';
          labelEl.textContent = _String(nodeLabel);
        }
        controlEl = doc.createElement('input');
        controlEl.type = 'checkbox';
        controlEl.checked = _Boolean(stateVal);
        controlEl.addEventListener('change', (ev) => {
          if (!isTrustedUiEvent(ev, controlEl)) return;
          const cur = liveSpec.current || node;
          emitChange(getOwn(cur, 'field') || getOwn(cur, 'id'), _Boolean(controlEl.checked));
        });
        if (labelEl) toggleRowEl.appendChild(labelEl);
        toggleRowEl.appendChild(controlEl);
        wrapperEl.appendChild(toggleRowEl);
        break;
      }
      case UI_NODE_TYPE.INPUT: {
        ({ wrapperEl, labelEl } = createFieldContainer('div', nodeLabel, 'label'));
        controlEl = doc.createElement('input');
        moduleFieldAriaSeq += 1;
        const inputControlId = `ag-ctrl-${moduleFieldAriaSeq}`;
        controlEl.setAttribute('id', inputControlId);
        if (labelEl) labelEl.setAttribute('for', inputControlId);
        const nodeInputType = getOwn(node, 'inputType');
        const normInputType = typeof nodeInputType === 'string' ? _StringToLowerCase(_StringTrim(nodeInputType)) : '';
        const nodeInputMode = getOwn(node, 'inputMode');
        const nodePlaceholder = getOwn(node, 'placeholder');
        const nodeError = getOwn(node, 'error');
        controlEl.type = normInputType === 'password' || normInputType === 'number' || normInputType === 'url' ? normInputType : 'text';
        if (normInputType === 'password' || normInputType === 'url') {
          controlEl.setAttribute('spellcheck', 'false');
        }
        controlEl.className = 'ag-input';
        if (nodeInputMode) controlEl.setAttribute('inputmode', _String(nodeInputMode));
        if (nodePlaceholder) controlEl.setAttribute('placeholder', _String(nodePlaceholder));
        controlEl.value = stateVal !== undefined && stateVal !== null ? _String(stateVal) : '';
        let isInputComposing = false;
        let inputCompositionEndAt = 0;
        controlEl.addEventListener('compositionstart', () => {
          isInputComposing = true;
        });
        controlEl.addEventListener('compositionend', () => {
          isInputComposing = false;
          inputCompositionEndAt = _DateNow();
        });
        controlEl.addEventListener('input', (ev) => {
          if (!isTrustedUiEvent(ev, controlEl)) return;
          const cur = liveSpec.current || node;
          const v = controlEl.type === 'number' && controlEl.value !== '' ? _Number(controlEl.value) : controlEl.value;
          emitChange(getOwn(cur, 'field') || getOwn(cur, 'id'), v);
        });
        controlEl.addEventListener('keydown', (ev) => {
          if (!ev || ev.key !== 'Enter') return;
          if (
            isInputComposing ||
            ev.isComposing ||
            ev.keyCode === 229 ||
            _DateNow() - inputCompositionEndAt < 50 ||
            !isTrustedUiEvent(ev, controlEl)
          ) {
            return;
          }
          const cur = liveSpec.current || node;
          const submitActionId = getOwn(cur, 'submitActionId');
          if (submitActionId) {
            emitAction(submitActionId, { value: controlEl.value });
          }
        });
        wrapperEl.appendChild(controlEl);
        if (typeof nodeError === 'string' && _StringTrim(nodeError)) {
          errorEl = doc.createElement('span');
          errorEl.className = 'ag-field-error';
          errorEl.setAttribute('role', 'alert');
          moduleFieldAriaSeq += 1;
          errorId = `ag-field-err-${moduleFieldAriaSeq}`;
          errorEl.setAttribute('id', errorId);
          errorEl.textContent = _StringTrim(nodeError);
          controlEl.setAttribute('aria-invalid', 'true');
          controlEl.setAttribute('aria-describedby', errorId);
          wrapperEl.appendChild(errorEl);
        }
        break;
      }
      case UI_NODE_TYPE.TEXTAREA: {
        ({ wrapperEl, labelEl } = createFieldContainer('div', nodeLabel, 'label'));
        controlEl = doc.createElement('textarea');
        moduleFieldAriaSeq += 1;
        const taControlId = `ag-ctrl-${moduleFieldAriaSeq}`;
        controlEl.setAttribute('id', taControlId);
        if (labelEl) labelEl.setAttribute('for', taControlId);
        controlEl.className = 'ag-textarea';
        const nodeRows = getOwn(node, 'rows');
        const nodePlaceholder = getOwn(node, 'placeholder');
        const nodeError = getOwn(node, 'error');
        if (_NumberIsInteger(nodeRows) && nodeRows > 0) controlEl.setAttribute('rows', _String(nodeRows));
        if (nodePlaceholder) controlEl.setAttribute('placeholder', _String(nodePlaceholder));
        controlEl.value = stateVal !== undefined && stateVal !== null ? _String(stateVal) : '';
        controlEl.addEventListener('input', (ev) => {
          if (!isTrustedUiEvent(ev, controlEl)) return;
          const cur = liveSpec.current || node;
          emitChange(getOwn(cur, 'field') || getOwn(cur, 'id'), controlEl.value);
        });
        wrapperEl.appendChild(controlEl);
        if (typeof nodeError === 'string' && _StringTrim(nodeError)) {
          errorEl = doc.createElement('span');
          errorEl.className = 'ag-field-error';
          errorEl.setAttribute('role', 'alert');
          moduleFieldAriaSeq += 1;
          errorId = `ag-field-err-${moduleFieldAriaSeq}`;
          errorEl.setAttribute('id', errorId);
          errorEl.textContent = _StringTrim(nodeError);
          controlEl.setAttribute('aria-invalid', 'true');
          controlEl.setAttribute('aria-describedby', errorId);
          wrapperEl.appendChild(errorEl);
        }
        break;
      }
      case UI_NODE_TYPE.SELECT: {
        ({ wrapperEl, labelEl } = createFieldContainer('div', nodeLabel, 'label'));
        controlEl = doc.createElement('select');
        moduleFieldAriaSeq += 1;
        const selControlId = `ag-ctrl-${moduleFieldAriaSeq}`;
        controlEl.setAttribute('id', selControlId);
        if (labelEl) labelEl.setAttribute('for', selControlId);
        controlEl.className = 'ag-select';
        const rawOptions = getOwn(node, 'options');
        const opts = _ArrayIsArray(rawOptions) ? rawOptions : [];
        const cappedLen = opts.length > MAX_OPTIONS_PER_CONTROL ? MAX_OPTIONS_PER_CONTROL : opts.length;
        optSig = computeOptionsSignature(opts);
        optionsRef = opts;
        for (let i = 0; i < cappedLen; i += 1) {
          if (!_ObjectHasOwn(opts, i)) continue;
          const o = opts[i];
          const isObjOpt = _Boolean(o && typeof o === 'object');
          const rawOptVal = isObjOpt ? getOwn(o, 'value') : o;
          const optEl = doc.createElement('option');
          optEl.value = _String(rawOptVal);
          optEl.textContent = _String(isObjOpt ? getOwn(o, 'label') || rawOptVal : o);
          controlEl.appendChild(optEl);
        }
        if (stateVal !== undefined && stateVal !== null) controlEl.value = _String(stateVal);
        controlEl.addEventListener('change', (ev) => {
          if (!isTrustedUiEvent(ev, controlEl)) return;
          const cur = liveSpec.current || node;
          emitChange(getOwn(cur, 'field') || getOwn(cur, 'id'), controlEl.value);
        });
        wrapperEl.appendChild(controlEl);
        break;
      }
      case UI_NODE_TYPE.SEGMENTED:
      case UI_NODE_TYPE.TABS: {
        const isTabs = nodeType === UI_NODE_TYPE.TABS;
        ({ wrapperEl, labelEl } = createFieldContainer('div', nodeLabel, 'span'));
        controlEl = doc.createElement('div');
        controlEl.className = isTabs ? 'ag-tabs' : 'ag-segmented';
        controlEl.setAttribute('role', isTabs ? 'tablist' : 'group');
        controlEl.setAttribute(isTabs ? 'data-ag-tabs' : 'data-ag-segmented', '1');
        if (nodeLabel) controlEl.setAttribute('aria-label', _String(nodeLabel));
        const rawOptions = getOwn(node, 'options');
        const opts = _ArrayIsArray(rawOptions) ? rawOptions : [];
        optSig = computeOptionsSignature(opts);
        optionsRef = opts;
        const getLiveField = () => {
          const cur = liveSpec.current || node;
          return getOwn(cur, 'field') || getOwn(cur, 'id');
        };
        renderOptionButtons(controlEl, opts, stateVal, getLiveField, {
          btnClass: isTabs ? 'ag-tab-btn' : 'ag-segmented-btn',
          valueAttr: isTabs ? 'data-ag-tab-value' : 'data-ag-segment-value',
          activeAttr: isTabs ? 'aria-selected' : 'aria-pressed',
          role: isTabs ? 'tab' : null,
        });
        wrapperEl.appendChild(controlEl);
        break;
      }
      case UI_NODE_TYPE.SLIDER: {
        ({ wrapperEl, labelEl } = createFieldContainer('div', nodeLabel, 'label'));
        controlEl = doc.createElement('input');
        moduleFieldAriaSeq += 1;
        const sliderControlId = `ag-ctrl-${moduleFieldAriaSeq}`;
        controlEl.setAttribute('id', sliderControlId);
        if (labelEl) labelEl.setAttribute('for', sliderControlId);
        controlEl.type = 'range';
        const nodeMin = getOwn(node, 'min');
        const nodeMax = getOwn(node, 'max');
        const nodeStep = getOwn(node, 'step');
        if (nodeMin !== undefined) controlEl.setAttribute('min', _String(nodeMin));
        if (nodeMax !== undefined) controlEl.setAttribute('max', _String(nodeMax));
        if (nodeStep !== undefined) controlEl.setAttribute('step', _String(nodeStep));
        controlEl.value = stateVal !== undefined && stateVal !== null ? _String(stateVal) : _String(nodeMin || 0);
        controlEl.addEventListener('input', (ev) => {
          if (!isTrustedUiEvent(ev, controlEl)) return;
          const cur = liveSpec.current || node;
          emitChange(getOwn(cur, 'field') || getOwn(cur, 'id'), _Number(controlEl.value));
        });
        wrapperEl.appendChild(controlEl);
        break;
      }
      case UI_NODE_TYPE.PROGRESS: {
        ({ wrapperEl, labelEl } = createFieldContainer('div', nodeLabel, 'span'));
        controlEl = doc.createElement('progress');
        controlEl.className = 'ag-progress';
        controlEl.setAttribute('aria-label', _String(nodeLabel || nodeId || resolveDefaultProgressLabel(themeAndI18n)));
        if (nodeVariant) controlEl.setAttribute('data-variant', _String(nodeVariant));
        const progVal = nodeField ? stateVal : nodeValue;
        const nodeMax = getOwn(node, 'max');
        const pvNum = typeof progVal === 'number' ? progVal : typeof progVal === 'string' && _StringTrim(progVal) !== '' ? _Number(progVal) : _NumberNaN;
        const pmNum = typeof nodeMax === 'number' ? nodeMax : typeof nodeMax === 'string' && _StringTrim(nodeMax) !== '' ? _Number(nodeMax) : _NumberNaN;
        controlEl.value = _NumberIsFinite(pvNum) ? pvNum : 0;
        controlEl.max = _NumberIsFinite(pmNum) && pmNum > 0 ? pmNum : 100;
        wrapperEl.appendChild(controlEl);
        break;
      }
      case UI_NODE_TYPE.LIST: {
        wrapperEl = doc.createElement('ul');
        wrapperEl.className = 'ag-list';
        const nodeItems = getOwn(node, 'items');
        listState = { limit: DEFAULT_LIST_PAGE_SIZE };
        populateListItems(wrapperEl, nodeItems, listState);
        optSig = listWindowSignature(nodeItems || [], listState.limit);
        break;
      }
      default:
        wrapperEl = doc.createElement('div');
    }

    const nodeRef = {
      nodeType,
      wrapperEl,
      controlEl,
      labelEl,
      labelParentEl,
      errorEl,
      errorId,
      childrenMountEl,
      optSig,
      optionsRef,
      listState,
      childRefs: [],
      liveSpec,
    };
    if (
      nodeType === UI_NODE_TYPE.TOGGLE ||
      nodeType === UI_NODE_TYPE.SELECT ||
      nodeType === UI_NODE_TYPE.SLIDER
    ) {
      syncFieldErrorEl(wrapperEl, nodeRef, getOwn(node, 'error'));
    }
    _WeakMapSet(refsByNode, node, nodeRef);
    if (nodeId) {
      wrapperEl.setAttribute('data-ag-node-id', nodeId);
      _MapSet(elementsById, nodeId, nodeRef);
    }
    applyCommonFlags(wrapperEl, controlEl, node);

    const nodeChildren = getOwn(node, 'children');
    if (childrenMountEl && _ArrayIsArray(nodeChildren)) {
      for (let i = 0; i < nodeChildren.length; i += 1) {
        if (_ObjectHasOwn(nodeChildren, i)) {
          const childNode = nodeChildren[i];
          const childEl = buildNodeElement(childNode);
          childrenMountEl.appendChild(childEl);
          pushSafeOwn(nodeRef.childRefs, _WeakMapGet(refsByNode, childNode) || null);
        }
      }
    }
    return wrapperEl;
  }

  let currentRootRef = null;

  function patchAndReconcileChildren(ref, node, nextSeenIds) {
    _WeakMapSet(refsByNode, node, ref);
    patchExistingNode(ref, node);
    const nodeChildren = getOwn(node, 'children');
    if (ref.childrenMountEl && _ArrayIsArray(nodeChildren)) {
      const prevChildRefs = ref.childRefs || [];
      const nextChildRefs = [];
      const desiredChildren = [];
      for (let i = 0; i < nodeChildren.length; i += 1) {
        if (_ObjectHasOwn(nodeChildren, i)) {
          const childNode = nodeChildren[i];
          const childId = getOwn(childNode, 'id');
          const fallbackRef = !childId && i < prevChildRefs.length ? prevChildRefs[i] : null;
          const childEl = reconcileNode(childNode, nextSeenIds, false, fallbackRef);
          pushSafeOwn(desiredChildren, childEl);
          pushSafeOwn(nextChildRefs, _WeakMapGet(refsByNode, childNode) || null);
        }
      }
      ref.childRefs = nextChildRefs;
      syncChildOrder(ref.childrenMountEl, desiredChildren, ref.labelEl);
    }
    return ref.wrapperEl;
  }

  function reconcileNode(node, nextSeenIds, isRoot = false, fallbackRef = null) {
    const nodeId = getOwn(node, 'id');
    const nodeType = getOwn(node, 'type');
    if (nodeId && _MapHas(elementsById, nodeId)) {
      const ref = _MapGet(elementsById, nodeId);
      if (ref.nodeType === nodeType) {
        _SetAdd(nextSeenIds, nodeId);
        return patchAndReconcileChildren(ref, node, nextSeenIds);
      }
    } else if (!nodeId && fallbackRef && fallbackRef.nodeType === nodeType && !getOwn(fallbackRef.liveSpec && fallbackRef.liveSpec.current, 'id')) {
      return patchAndReconcileChildren(fallbackRef, node, nextSeenIds);
    } else if (isRoot && !nodeId && currentRootRef && currentRootRef.nodeType === nodeType) {
      return patchAndReconcileChildren(currentRootRef, node, nextSeenIds);
    }
    const freshEl = buildNodeElement(node);
    if (isRoot) {
      currentRootRef = _WeakMapGet(refsByNode, node) || null;
    }
    if (nodeId) _SetAdd(nextSeenIds, nodeId);
    const nodeChildren = getOwn(node, 'children');
    if (_ArrayIsArray(nodeChildren)) {
      collectIds(node, nextSeenIds);
    }
    return freshEl;
  }

  function collectIds(node, outSet) {
    if (!node || typeof node !== 'object') return;
    const nodeId = getOwn(node, 'id');
    if (nodeId) _SetAdd(outSet, nodeId);
    const nodeChildren = getOwn(node, 'children');
    if (_ArrayIsArray(nodeChildren)) {
      for (let i = 0; i < nodeChildren.length; i += 1) {
        if (_ObjectHasOwn(nodeChildren, i)) collectIds(nodeChildren[i], outSet);
      }
    }
  }

  function syncChildOrder(mountEl, desiredChildren, keepFirstHeaderEl) {
    const startIdx = keepFirstHeaderEl && mountEl.firstChild === keepFirstHeaderEl ? 1 : 0;
    const desiredSet = new _Set();
    for (let i = 0; i < desiredChildren.length; i += 1) _SetAdd(desiredSet, desiredChildren[i]);
    const existing = [];
    for (let i = startIdx; i < mountEl.childNodes.length; i += 1) {
      pushSafeOwn(existing, mountEl.childNodes[i]);
    }
    for (let i = 0; i < existing.length; i += 1) {
      if (!_SetHas(desiredSet, existing[i])) {
        mountEl.removeChild(existing[i]);
      }
    }
    for (let i = 0; i < desiredChildren.length; i += 1) {
      const target = desiredChildren[i];
      const currentAtSlot = mountEl.childNodes[startIdx + i] || null;
      if (currentAtSlot !== target) {
        if (typeof mountEl.insertBefore === 'function') {
          mountEl.insertBefore(target, currentAtSlot);
        } else {
          mountEl.appendChild(target);
        }
      }
    }
  }

  // Initial mount
  while (containerEl.firstChild) containerEl.removeChild(containerEl.firstChild);
  const rootEl = buildNodeElement(currentTree);
  currentRootRef = _WeakMapGet(refsByNode, currentTree) || null;
  containerEl.appendChild(rootEl);

  lastUpdateSignature = safeSignature({ tree: currentTree, state: currentState });

  function update(nextTree, nextState) {
    if (disposed) return;
    if (nextTree) {
      const check = validateUiTree(nextTree);
      if (!check.ok) {
        throw new _Error(`${check.reason}: ${_ArrayJoin(check.errors || [], '; ')}`);
      }
    }
    const resolvedState = nextState && typeof nextState === 'object' ? cloneStateNullProto(nextState) : currentState;
    const resolvedTree = nextTree || currentTree;
    const nextSignature = safeSignature({ tree: resolvedTree, state: resolvedState });
    if (nextSignature !== null && nextSignature === lastUpdateSignature) {
      return;
    }
    if (nextState && typeof nextState === 'object') {
      currentState = resolvedState;
    }
    if (nextTree) {
      collectPasswordFieldPaths(nextTree, knownPasswordFieldPaths);
      const nextSeenIds = new _Set();
      const nextRootEl = reconcileNode(nextTree, nextSeenIds, true);
      if (nextRootEl !== containerEl.firstChild) {
        while (containerEl.firstChild) containerEl.removeChild(containerEl.firstChild);
        containerEl.appendChild(nextRootEl);
      }
      const oldIds = [];
      _MapForEach(elementsById, (_el, oldId) => { pushSafeOwn(oldIds, oldId); });
      for (let i = 0; i < oldIds.length; i += 1) {
        if (!_SetHas(nextSeenIds, oldIds[i])) _MapDelete(elementsById, oldIds[i]);
      }
      currentTree = nextTree;
    } else {
      syncVisibilityAndDisabled(currentTree);
    }
    lastUpdateSignature = nextSignature;
  }

  function getState() {
    return cloneStateNullProto(currentState);
  }

  function getMaskedState() {
    const cloned = cloneStateNullProto(currentState);
    const pwPaths = new _Set();
    _SetForEach(knownPasswordFieldPaths, (p) => _SetAdd(pwPaths, p));
    collectPasswordFieldPaths(currentTree, pwPaths);
    _SetForEach(pwPaths, (pathStr) => {
      setStateField(cloned, pathStr, null);
    });
    return cloned;
  }

  function getElementById(nodeId) {
    const ref = _MapGet(elementsById, nodeId);
    return ref ? ref.controlEl || ref.wrapperEl : null;
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    const oldIds = [];
    _MapForEach(elementsById, (_el, id) => { pushSafeOwn(oldIds, id); });
    for (let i = 0; i < oldIds.length; i += 1) {
      _MapDelete(elementsById, oldIds[i]);
    }
    currentRootRef = null;
    if (containerEl) {
      while (containerEl.firstChild) containerEl.removeChild(containerEl.firstChild);
    }
  }

  return _ObjectFreeze({
    update,
    getState,
    getMaskedState,
    getElementById,
    dispose,
  });
}

function normalizeHeaderLang(locale) {
  return _StringStartsWith(_StringToLowerCase(_StringTrim(_String(locale || ''))), 'ko') ? 'ko' : 'en';
}

/**
 * Creates and returns a configured header locale switch instance.
 *
 * @param {Record<string, unknown>} doc
 * @param {unknown} themeAndI18n
 * @returns {Record<string, unknown>}
 */
function createHeaderLocaleSwitch(doc, themeAndI18n) {
  const group = doc.createElement('div');
  group.className = 'ag-ui-lang-switch';
  group.setAttribute('role', 'group');
  group.setAttribute('aria-label', 'Language');
  group.setAttribute('data-addon-host-control', 'locale-switch');

  const defs = [
    { code: 'ko', label: '한국어' },
    { code: 'en', label: 'EN' },
  ];
  const buttons = [];
  const sync = (nextLocale) => {
    let rawLocale = nextLocale;
    if (rawLocale === undefined) {
      rawLocale = themeAndI18n && typeof themeAndI18n.getLocale === 'function' ? themeAndI18n.getLocale() : 'en';
    }
    const active = normalizeHeaderLang(rawLocale);
    group.setAttribute('aria-label', active === 'ko' ? '언어' : 'Language');
    for (let i = 0; i < buttons.length; i += 1) {
      const entry = buttons[i];
      entry.btn.setAttribute('aria-pressed', active === entry.code ? 'true' : 'false');
    }
  };

  for (let i = 0; i < defs.length; i += 1) {
    const def = defs[i];
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = 'ag-ui-lang-btn';
    btn.setAttribute('data-addon-host-lang', def.code);
    btn.setAttribute('lang', def.code);
    btn.textContent = def.label;
    btn.addEventListener('click', (ev) => {
      if (!isTrustedUiEvent(ev, btn)) return;
      if (themeAndI18n && typeof themeAndI18n.setLocale === 'function') {
        themeAndI18n.setLocale(def.code);
        sync();
      } else {
        sync(def.code);
      }
    });
    pushSafeOwn(buttons, { code: def.code, btn });
    group.appendChild(btn);
  }

  sync();

  let unsub = null;
  if (themeAndI18n && typeof themeAndI18n.onLocaleDidChange === 'function') {
    try {
      unsub = themeAndI18n.onLocaleDidChange((nextLocale) => {
        sync(nextLocale);
      });
    } catch (_e) {
      reportSafeWarn('ui-schema-renderer:localeSwitchSubscribe', _e);
      unsub = null;
    }
  }

  return _ObjectFreeze({
    element: group,
    sync,
    dispose() {
      if (typeof unsub === 'function') {
        try {
          unsub();
        } catch (err) {
          reportSafeWarn('ui-schema-renderer:localeSwitchDispose', err);
        }
        unsub = null;
      }
    },
  });
}

/**
 * Builds overlay chrome.
 *
 * @param {Record<string, unknown>} doc
 * @param {unknown} shadowRoot
 * @param {{ title?: unknown, displayName?: unknown, tokenCss?: unknown, closable?: boolean, closeLabel?: string, onClose?: unknown, showLocaleSwitch?: boolean, themeAndI18n?: unknown | null }} options
 * @returns {Record<string, unknown>}
 */
function buildOverlayChrome(doc, shadowRoot, options) {
  const title = getOwn(options, 'title');
  const displayName = getOwn(options, 'displayName');
  const tokenCss = getOwn(options, 'tokenCss');
  const closable = getOwn(options, 'closable') !== false;
  const closeLabel = getOwn(options, 'closeLabel') || null;
  const onClose = getOwn(options, 'onClose');
  const showLocaleSwitch = getOwn(options, 'showLocaleSwitch') === true;
  const themeAndI18n = getOwn(options, 'themeAndI18n') || null;
  const styleEl = doc.createElement('style');
  const updateTokenCss = (nextTokenCss) => {
    styleEl.textContent = `${nextTokenCss || ''}\n${SCHEMA_UI_CSS}`;
  };
  updateTokenCss(tokenCss);
  shadowRoot.appendChild(styleEl);

  let unsubTheme = null;
  if (themeAndI18n && typeof themeAndI18n.createThemeHandle === 'function') {
    try {
      const th = themeAndI18n.createThemeHandle();
      if (th && typeof th.onDidChange === 'function') {
        unsubTheme = th.onDidChange((snap) => {
          const snapMode = getOwn(snap, 'mode');
          const nextMode = snapMode || themeAndI18n.getSnapshot().mode;
          updateTokenCss(themeAndI18n.buildTokenCss(nextMode));
        });
      }
    } catch (err) {
      reportSafeWarn('ui-schema-renderer:chromeThemeSubscribe', err);
    }
  }

  const shell = doc.createElement('div');
  shell.className = 'ag-ui-shell';

  const header = doc.createElement('div');
  header.className = 'ag-ui-header';

  const meta = doc.createElement('div');
  meta.className = 'ag-ui-header-meta';

  let titleEl = null;
  if (title) {
    titleEl = doc.createElement('div');
    titleEl.className = 'ag-ui-title';
    const titleStr = _String(title);
    titleEl.textContent = titleStr;
    titleEl.setAttribute('title', titleStr);
    meta.appendChild(titleEl);
  }

  // Non-removable host-owned attribution badge
  const badge = doc.createElement('span');
  badge.className = 'ag-ui-attribution';
  badge.setAttribute('data-addon-host-attribution', '1');
  badge.textContent = `Addon: ${_String(displayName || 'Unknown')}`;
  meta.appendChild(badge);
  header.appendChild(meta);

  let localeSwitch = null;
  const actionsWrap = doc.createElement('div');
  actionsWrap.className = 'ag-ui-header-actions';
  if (showLocaleSwitch && themeAndI18n && typeof themeAndI18n.setLocale === 'function') {
    localeSwitch = createHeaderLocaleSwitch(doc, themeAndI18n);
    actionsWrap.appendChild(localeSwitch.element);
  }

  let closeBtn = null;
  let unsubCloseLocale = null;
  if (closable) {
    closeBtn = doc.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'ag-ui-close';
    const syncCloseLabel = () => {
      closeBtn.setAttribute('aria-label', _String(closeLabel || resolveDefaultCloseLabel(themeAndI18n)));
    };
    syncCloseLabel();
    if (!closeLabel && themeAndI18n && typeof themeAndI18n.onLocaleDidChange === 'function') {
      try {
        unsubCloseLocale = themeAndI18n.onLocaleDidChange(() => {
          syncCloseLabel();
        });
      } catch (err) {
        reportSafeWarn('ui-schema-renderer:closeLocaleSubscribe', err);
      }
    }
    closeBtn.textContent = '×';
    closeBtn.addEventListener('click', (ev) => {
      if (!isTrustedUiEvent(ev, closeBtn)) return;
      if (typeof onClose === 'function') onClose();
    });
    actionsWrap.appendChild(closeBtn);
  }

  if (actionsWrap.childNodes && actionsWrap.childNodes.length > 0) {
    header.appendChild(actionsWrap);
  }

  const body = doc.createElement('div');
  body.className = 'ag-ui-body';

  shell.appendChild(header);
  shell.appendChild(body);
  shadowRoot.appendChild(shell);

  const setTitle = (nextTitle) => {
    const text = _String(nextTitle || '');
    if (!titleEl && text) {
      titleEl = doc.createElement('div');
      titleEl.className = 'ag-ui-title';
      if (typeof meta.insertBefore === 'function') {
        meta.insertBefore(titleEl, badge);
      } else {
        meta.appendChild(titleEl);
      }
    }
    if (titleEl) {
      titleEl.textContent = text;
      if (text) titleEl.setAttribute('title', text);
      else if (typeof titleEl.removeAttribute === 'function') titleEl.removeAttribute('title');
    }
  };

  const disposeChrome = () => {
    if (typeof unsubTheme === 'function') {
      try {
        unsubTheme();
      } catch (err) {
        reportSafeWarn('ui-schema-renderer:disposeChromeTheme', err);
      }
      unsubTheme = null;
    }
    if (typeof unsubCloseLocale === 'function') {
      try {
        unsubCloseLocale();
      } catch (err) {
        reportSafeWarn('ui-schema-renderer:disposeChromeLocale', err);
      }
      unsubCloseLocale = null;
    }
    if (localeSwitch && typeof localeSwitch.dispose === 'function') {
      localeSwitch.dispose();
      localeSwitch = null;
    }
  };

  return { shell, header, body, badge, titleEl, styleEl, localeSwitch, closeBtn, updateTokenCss, setTitle, disposeChrome };
}

/**
 * Reads an element's viewport bounding box as a frozen plain DTO or `null`.
 *
 * @param {Record<string, unknown> | null | undefined} el
 * @returns {{ x: number, y: number, width: number, height: number } | null}
 */
function readElementViewportBox(el) {
  if (!el || typeof el.getBoundingClientRect !== 'function') return null;
  try {
    const r = el.getBoundingClientRect();
    if (!r || typeof r !== 'object') return null;
    const x = typeof r.x === 'number' ? r.x : typeof r.left === 'number' ? r.left : null;
    const y = typeof r.y === 'number' ? r.y : typeof r.top === 'number' ? r.top : null;
    const width = typeof r.width === 'number' ? r.width : null;
    const height = typeof r.height === 'number' ? r.height : null;
    if (x === null || y === null || width === null || height === null) return null;
    return _ObjectFreeze({ x, y, width, height });
  } catch (err) {
    reportSafeWarn('ui-schema-renderer:readElementViewportBox', err);
    return null;
  }
}

function queryFirstSafe(root, selector) {
  if (!root || typeof root.querySelector !== 'function') return null;
  try {
    return root.querySelector(selector) || null;
  } catch (err) {
    reportSafeWarn('ui-schema-renderer:queryFirstSafe', err);
    return null;
  }
}

function queryAllSafe(root, selector) {
  if (!root || typeof root.querySelectorAll !== 'function') return [];
  try {
    const list = root.querySelectorAll(selector);
    if (!list) return [];
    const out = [];
    for (let i = 0; i < list.length; i += 1) {
      if (list[i]) pushSafeOwn(out, list[i]);
    }
    return out;
  } catch (err) {
    reportSafeWarn('ui-schema-renderer:queryAllSafe', err);
    return [];
  }
}

/**
 * Reads the header locale-switch control state as a frozen DTO or `null`.
 *
 * @param {Record<string, unknown> | null | undefined} rootEl
 * @param {Record<string, unknown> | null | undefined} themeAndI18n
 * @returns {{ visible: boolean, locale: string, koPressed: boolean, enPressed: boolean, koLabel: string, enLabel: string } | null}
 */
function readLocaleSwitchSnapshot(rootEl, themeAndI18n) {
  const group = queryFirstSafe(rootEl, '[data-addon-host-control="locale-switch"]');
  if (!group) return null;
  const koBtn = queryFirstSafe(group, '[data-addon-host-lang="ko"]');
  const enBtn = queryFirstSafe(group, '[data-addon-host-lang="en"]');
  const locale =
    themeAndI18n && typeof themeAndI18n.getLocale === 'function' ? _String(themeAndI18n.getLocale() || 'en') : 'en';
  return _ObjectFreeze({
    visible: !group.hidden,
    locale,
    koPressed: _Boolean(koBtn && typeof koBtn.getAttribute === 'function' && koBtn.getAttribute('aria-pressed') === 'true'),
    enPressed: _Boolean(enBtn && typeof enBtn.getAttribute === 'function' && enBtn.getAttribute('aria-pressed') === 'true'),
    koLabel: koBtn ? _String(koBtn.textContent || '') : '',
    enLabel: enBtn ? _String(enBtn.textContent || '') : '',
  });
}

const INTEGER_STR_RE = /^-?\d+$/;

function escapeAttrSelectorValue(val) {
  let out = _StringReplace(_String(val), /\\/g, '\\\\');
  out = _StringReplace(out, /"/g, '\\"');
  out = _StringReplace(out, /\n/g, '\\a ');
  out = _StringReplace(out, /\r/g, '\\d ');
  out = _StringReplace(out, /\f/g, '\\c ');
  return out;
}

function unwrapFieldControl(el) {
  if (!el || typeof el.tagName !== 'string') return el;
  const tag = _StringToUpperCase(el.tagName);
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'BUTTON') return el;
  if (tag === 'DIV' || tag === 'LABEL') {
    const inner = queryFirstSafe(el, 'input, textarea, select, button');
    if (inner) return inner;
  }
  return el;
}

/**
 * Resolves an `OverlayTargetSelector` against an overlay shadow root and header root.
 *
 * @param {Record<string, unknown> | null | undefined} sr
 * @param {Record<string, unknown> | null | undefined} headerRoot
 * @param {string | Record<string, unknown> | null | undefined} target
 * @returns {Record<string, unknown> | null}
 */
function resolveOverlayTargetElement(sr, headerRoot, target) {
  if (!target) return null;
  const root = sr || headerRoot;
  if (typeof target === 'string') {
    const escaped = escapeAttrSelectorValue(target);
    return unwrapFieldControl(queryFirstSafe(root, `[data-ag-node-id="${escaped}"]`));
  }
  if (typeof target !== 'object') return null;
  const headerControl = getOwn(target, 'headerControl');
  if (headerControl === 'locale-ko') return queryFirstSafe(headerRoot || root, '[data-addon-host-lang="ko"]');
  if (headerControl === 'locale-en') return queryFirstSafe(headerRoot || root, '[data-addon-host-lang="en"]');
  if (headerControl === 'close') return queryFirstSafe(headerRoot || root, '.ag-ui-close');
  const nodeId = getOwn(target, 'nodeId');
  const itemId = getOwn(target, 'itemId');
  const actionId = getOwn(target, 'actionId');
  const optionValue = getOwn(target, 'optionValue');
  const listShowMore = getOwn(target, 'listShowMore') === true;
  let scope = root;
  if (typeof nodeId === 'string' && nodeId) {
    scope = queryFirstSafe(root, `[data-ag-node-id="${escapeAttrSelectorValue(nodeId)}"]`);
    if (!scope) return null;
  }
  if (typeof itemId === 'string' && itemId && typeof actionId === 'string' && actionId) {
    return queryFirstSafe(
      scope,
      `[data-ag-item-id="${escapeAttrSelectorValue(itemId)}"][data-ag-action-id="${escapeAttrSelectorValue(actionId)}"]`
    );
  }
  if (typeof itemId === 'string' && itemId) {
    return queryFirstSafe(scope, `[data-ag-item-id="${escapeAttrSelectorValue(itemId)}"]`);
  }
  if (typeof actionId === 'string' && actionId) {
    return queryFirstSafe(scope, `[data-ag-action-id="${escapeAttrSelectorValue(actionId)}"]`);
  }
  if (typeof optionValue === 'string') {
    const esc = escapeAttrSelectorValue(optionValue);
    return (
      queryFirstSafe(scope, `[data-ag-tab-value="${esc}"]`) ||
      queryFirstSafe(scope, `[data-ag-segment-value="${esc}"]`)
    );
  }
  if (listShowMore) {
    return queryFirstSafe(scope, '[data-ag-list-show-more="1"]');
  }
  return scope === root ? null : unwrapFieldControl(scope);
}

const HARNESS_ARIA_KEYS = _ObjectFreeze([
  'selected',
  'pressed',
  'disabled',
  'invalid',
  'describedby',
  'controls',
  'label',
  'current',
]);

function isShadowRootLike(root) {
  return _Boolean(root && typeof root === 'object' && (root.mode !== undefined || root.host !== undefined || root.tagName === '#shadow-root'));
}

function resolveFocusedElementInRoot(sr, doc, headerSr = null) {
  const bodyActive = sr && sr.activeElement ? sr.activeElement : null;
  if (
    bodyActive &&
    headerSr &&
    headerSr.activeElement &&
    ((headerSr.host && bodyActive === headerSr.host) ||
      (typeof bodyActive.getAttribute === 'function' && bodyActive.getAttribute('data-addon-host-attribution-host') === '1'))
  ) {
    return headerSr.activeElement;
  }
  if (bodyActive) return bodyActive;
  if (headerSr && headerSr.activeElement) return headerSr.activeElement;
  const docActive = doc && doc.activeElement ? doc.activeElement : null;
  if (!docActive) return null;
  if (isShadowRootLike(sr)) {
    if (typeof sr.contains === 'function' && sr.contains(docActive)) return docActive;
    if (headerSr && typeof headerSr.contains === 'function' && headerSr.contains(docActive)) return docActive;
    return null;
  }
  if (sr && typeof sr.contains === 'function') {
    if (sr.contains(docActive)) return docActive;
    if (headerSr && typeof headerSr.contains === 'function' && headerSr.contains(docActive)) return docActive;
    return null;
  }
  return docActive;
}

/**
 * Builds a frozen serializable snapshot DTO for an overlay node or control.
 *
 * @param {Record<string, unknown> | null | undefined} el
 * @param {Record<string, unknown> | null | undefined} sr
 * @param {Record<string, unknown> | null | undefined} doc
 * @param {Record<string, unknown> | null | undefined} [headerSr]
 * @returns {Record<string, unknown> | null}
 */
function buildOverlayNodeSnapshot(el, sr, doc, headerSr = null) {
  if (!el) return null;
  const getAttr = typeof el.getAttribute === 'function' ? (k) => el.getAttribute(k) : () => null;
  const ariaObj = _ObjectCreate(null);
  for (let i = 0; i < HARNESS_ARIA_KEYS.length; i += 1) {
    const k = HARNESS_ARIA_KEYS[i];
    const v = getAttr(`aria-${k}`);
    ariaObj[k] = v === undefined || v === null ? null : _String(v);
  }
  const active = resolveFocusedElementInRoot(sr, doc, headerSr);
  const tag = typeof el.tagName === 'string' ? _StringToUpperCase(el.tagName) : null;
  const isPassword = tag === 'INPUT' && isPasswordInputElement(el);
  const isCheckable = tag === 'INPUT' && (el.type === 'checkbox' || el.type === 'radio');
  const rawValue = isPassword ? null : tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' ? el.value : null;
  let isHidden = _Boolean(el.hidden || (el.hasAttribute && el.hasAttribute('hidden')));
  if (!isHidden) {
    let anc = el.parentNode || el.parentElement || null;
    let hops = 0;
    while (anc && anc !== sr && anc !== headerSr && hops < 32) {
      if (anc.hidden || (anc.hasAttribute && anc.hasAttribute('hidden'))) {
        isHidden = true;
        break;
      }
      anc = anc.parentNode || anc.parentElement || null;
      hops += 1;
    }
  }
  const rawTabIndex = getAttr('tabindex');
  let tabIndex = null;
  const trimmedTabIndex = typeof rawTabIndex === 'string' ? _StringTrim(rawTabIndex) : '';
  if (trimmedTabIndex && regexTestSafe(INTEGER_STR_RE, trimmedTabIndex)) {
    tabIndex = _Number(trimmedTabIndex);
  } else if (typeof el.tabIndex === 'number') {
    tabIndex = el.tabIndex;
  }
  return _ObjectFreeze({
    exists: true,
    tagName: tag,
    role: getAttr('role') || null,
    textContent: _String(el.textContent || ''),
    value: rawValue === undefined || rawValue === null ? null : _String(rawValue),
    checked: isCheckable ? _Boolean(el.checked) : null,
    disabled: _Boolean(el.disabled || (el.hasAttribute && el.hasAttribute('disabled')) || ariaObj.disabled === 'true'),
    hidden: isHidden,
    placeholder: getAttr('placeholder') || null,
    title: getAttr('title') || null,
    tabIndex,
    variant: getAttr('data-variant') || null,
    focused: _Boolean(active && active === el),
    aria: _ObjectFreeze(ariaObj),
  });
}

/**
 * Lists unique `data-ag-node-id` values within an overlay root.
 *
 * @param {Record<string, unknown> | null | undefined} sr
 * @returns {readonly string[]}
 */
function collectOverlayNodeIds(sr) {
  const nodes = queryAllSafe(sr, '[data-ag-node-id]');
  const ids = [];
  const seen = new _Set();
  for (let i = 0; i < nodes.length; i += 1) {
    const id = typeof nodes[i].getAttribute === 'function' ? nodes[i].getAttribute('data-ag-node-id') : null;
    if (id && !_SetHas(seen, id)) {
      _SetAdd(seen, id);
      pushSafeOwn(ids, _String(id));
    }
  }
  return _ObjectFreeze(ids);
}

/**
 * Returns the nearest `data-ag-node-id` containing the active element, or `null`.
 *
 * @param {Record<string, unknown> | null | undefined} sr
 * @param {Record<string, unknown> | null | undefined} doc
 * @param {Record<string, unknown> | null | undefined} [headerSr]
 * @returns {string | null}
 */
function findFocusedOverlayNodeId(sr, doc, headerSr = null) {
  let cur = resolveFocusedElementInRoot(sr, doc, headerSr);
  let hops = 0;
  while (cur && hops < 16) {
    const id = typeof cur.getAttribute === 'function' ? cur.getAttribute('data-ag-node-id') : null;
    if (id) return _String(id);
    cur = cur.parentNode || cur.parentElement || null;
    hops += 1;
  }
  return null;
}

/**
 * Normalizes a placement engine result into a frozen JSON-serializable DTO.
 *
 * @param {Record<string, unknown> | null | undefined} raw
 * @returns {{ zone: string | null, requestedZone: string | null, autoMobileSheet: boolean, left: number | null, top: number | null, width: number | null, height: number | null, side: string | null, corner: string | null, flipped: boolean } | null}
 */
function normalizeOverlayPlacementDto(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const numOrNull = (v) => (typeof v === 'number' && _NumberIsFinite(v) ? v : null);
  const strOrNull = (v) => (typeof v === 'string' && v ? v : null);
  return _ObjectFreeze({
    zone: strOrNull(getOwn(raw, 'zone')),
    requestedZone: strOrNull(getOwn(raw, 'requestedZone')),
    autoMobileSheet: _Boolean(getOwn(raw, 'autoMobileSheet')),
    left: numOrNull(getOwn(raw, 'left')),
    top: numOrNull(getOwn(raw, 'top')),
    width: numOrNull(getOwn(raw, 'width')),
    height: numOrNull(getOwn(raw, 'height')),
    side: strOrNull(getOwn(raw, 'side')),
    corner: strOrNull(getOwn(raw, 'corner')),
    flipped: _Boolean(getOwn(raw, 'flipped')),
  });
}

module.exports = {
  SCHEMA_UI_CSS,
  createSchemaUiController,
  createHeaderLocaleSwitch,
  buildOverlayChrome,
  readElementViewportBox,
  readLocaleSwitchSnapshot,
  resolveOverlayTargetElement,
  buildOverlayNodeSnapshot,
  collectOverlayNodeIds,
  findFocusedOverlayNodeId,
  normalizeOverlayPlacementDto,
};
