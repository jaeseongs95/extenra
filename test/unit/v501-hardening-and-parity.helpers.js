'use strict';

const assert = require('node:assert/strict');

const fs = require('node:fs');

const os = require('node:os');

const path = require('node:path');

const crypto = require('node:crypto');

const REPO_ROOT = path.resolve(__dirname, '..', '..');

const { HOST_VERSION } = require('../../src/runtime/shared/constants');

const {
  TRUST_LEVELS,
  LOCK_ERROR_CODES,
  ASSET_VERIFICATION_TIERS,
} = require('../../src/core/domain-enums');

const {
  REGISTERED_DIAGNOSTIC_CODES,
  isRegisteredDiagnosticCode,
} = require('../../src/core/diagnostic-code-allowlist');

const {
  normalizeHostDiagnostic,
  sanitizeError,
  isStrictDiagnosticCode,
} = require('../../src/core/diagnostic-normalizer');

const { redactSensitiveText } = require('../../src/core/text-redactor');

const { safeJsonStringify } = require('../../src/core/primordial-json');

const { parseSafeJson, hasDangerousProtoKey } = require('../../src/runtime/shared/safe-json');

const { validateServiceName, sanitizeBusPayload } = require('../../src/core/service-bus-policy');

const { validateUiTree } = require('../../src/core/ui-schema-validator');

const { normalizeManifest } = require('../../src/core/manifest-normalizer');

const {
  validateRawUrlSyntax,
  normalizeHostName,
  sanitizeNetHeaders,
} = require('../../src/core/net-policy');

const { isPortDenied, sanitizePublicLeaseView } = require('../../src/core/port-allocation-policy');

const {
  isUnsafePlatformPath,
  readFileBoundedNoFollowSync,
  readFileBoundedNoFollowAsync,
} = require('../../src/adapters/fs-safety');

const {
  acquireExclusiveLockDetailed,
  acquireExclusiveLock,
  releaseExclusiveLock,
  writeAtomicSync,
} = require('../../src/adapters/fs-lock-atomic');

const { createAddonContextV3 } = require('../../src/runtime/renderer/context-v3');

const { analyzeEstreeProgram } = require('../../packages/sdk/src/js-sink-analyzer');

const sdkEntry = require('../../packages/sdk/src/index');

const {
  scanUnsafeSinksAst,
  cmdInit,
  cmdCheck,
  cmdBuildOrPack,
} = require('../../packages/sdk/bin/ag-addon');

const buildRuntime = require('../../scripts/build-runtime');

const buildRemote = require('../../scripts/build-remote');

const buildHub = require('../../scripts/build-hub');

const packRuntimeRelease = require('../../scripts/pack-runtime-release');

function makeTmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function rmSafe(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 25 });
  } catch (rmErr) { if (rmErr && !['ENOENT', 'EBUSY', 'EPERM'].includes(rmErr.code)) throw rmErr; }
}

function makeFakeDomDocument() {
  function makeEl(tag, ownerDoc) {
    const attrs = new Map();
    const listeners = new Map();
    const children = [];
    const el = {
      nodeType: 1,
      tagName: String(tag || 'div').toUpperCase(),
      ownerDocument: ownerDoc,
      parentNode: null,
      childNodes: children,
      style: {},
      className: '',
      textContent: '',
      isConnected: true,
      shadowRoot: null,
      focusedCount: 0,
      setAttribute(k, v) {
        attrs.set(String(k), String(v));
        if (k === 'class') el.className = String(v);
      },
      getAttribute(k) {
        return attrs.has(String(k)) ? attrs.get(String(k)) : null;
      },
      hasAttribute(k) {
        return attrs.has(String(k));
      },
      removeAttribute(k) {
        attrs.delete(String(k));
      },
      appendChild(child) {
        if (child && child.parentNode && Array.isArray(child.parentNode.childNodes)) {
          const idx = child.parentNode.childNodes.indexOf(child);
          if (idx >= 0) child.parentNode.childNodes.splice(idx, 1);
        }
        child.parentNode = el;
        children.push(child);
        return child;
      },
      removeChild(child) {
        const idx = children.indexOf(child);
        if (idx >= 0) {
          children.splice(idx, 1);
          child.parentNode = null;
        }
        return child;
      },
      remove() {
        if (el.parentNode && typeof el.parentNode.removeChild === 'function') {
          el.parentNode.removeChild(el);
        }
        el.isConnected = false;
      },
      attachShadow() {
        const sr = makeEl('shadow-root', ownerDoc);
        sr.host = el;
        sr.activeElement = null;
        sr.querySelectorAll = (sel) => {
          const out = [];
          const wantFocusables = typeof sel === 'string' && sel.includes('button');
          const walk = (n) => {
            for (const c of n.childNodes || []) {
              if (wantFocusables && (c.tagName === 'BUTTON' || c.tagName === 'INPUT') && !c.disabled) {
                out.push(c);
              }
              walk(c);
            }
          };
          walk(sr);
          return out;
        };
        el.shadowRoot = sr;
        return sr;
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type).add(fn);
      },
      removeEventListener(type, fn) {
        if (listeners.has(type)) listeners.get(type).delete(fn);
      },
      dispatchEvent(ev) {
        const set = listeners.get(ev && ev.type);
        if (set) {
          for (const fn of Array.from(set)) fn(ev);
        }
      },
      focus() {
        el.focusedCount += 1;
        let cur = el.parentNode;
        while (cur && cur.tagName !== 'SHADOW-ROOT') cur = cur.parentNode;
        if (cur && cur.tagName === 'SHADOW-ROOT') {
          cur.activeElement = el;
        }
        ownerDoc.activeElement = el;
      },
      showModal() {
        el.open = true;
      },
      showPopover() {},
      hidePopover() {},
      close() {
        el.open = false;
      },
      getBoundingClientRect() {
        return { left: 0, top: 0, width: 320, height: 240, right: 320, bottom: 240 };
      },
    };
    return el;
  }

  const doc = {
    nodeType: 9,
    activeElement: null,
    head: null,
    body: null,
    documentElement: null,
    createElement(tag) {
      return makeEl(tag, doc);
    },
    createTextNode(text) {
      return { nodeType: 3, textContent: String(text || '') };
    },
    addEventListener() {},
    removeEventListener() {},
    querySelector() {
      return null;
    },
    querySelectorAll() {
      return [];
    },
  };
  doc.documentElement = makeEl('html', doc);
  doc.head = makeEl('head', doc);
  doc.body = makeEl('body', doc);
  doc.documentElement.appendChild(doc.head);
  doc.documentElement.appendChild(doc.body);
  return doc;
}

function makeFakeWin(doc) {
  return {
    document: doc,
    innerWidth: 1280,
    innerHeight: 800,
    addEventListener() {},
    removeEventListener() {},
    requestAnimationFrame(cb) {
      cb();
      return 1;
    },
    cancelAnimationFrame() {},
    getComputedStyle() {
      return { color: 'rgb(255, 255, 255)', backgroundColor: 'rgb(20, 20, 20)' };
    },
  };
}

module.exports = {
  assert,
  fs,
  os,
  path,
  crypto,
  REPO_ROOT,
  HOST_VERSION,
  TRUST_LEVELS,
  LOCK_ERROR_CODES,
  ASSET_VERIFICATION_TIERS,
  REGISTERED_DIAGNOSTIC_CODES,
  isRegisteredDiagnosticCode,
  normalizeHostDiagnostic,
  sanitizeError,
  isStrictDiagnosticCode,
  redactSensitiveText,
  safeJsonStringify,
  parseSafeJson,
  hasDangerousProtoKey,
  validateServiceName,
  sanitizeBusPayload,
  validateUiTree,
  normalizeManifest,
  validateRawUrlSyntax,
  normalizeHostName,
  sanitizeNetHeaders,
  isPortDenied,
  sanitizePublicLeaseView,
  isUnsafePlatformPath,
  readFileBoundedNoFollowSync,
  readFileBoundedNoFollowAsync,
  acquireExclusiveLockDetailed,
  acquireExclusiveLock,
  releaseExclusiveLock,
  writeAtomicSync,
  createAddonContextV3,
  analyzeEstreeProgram,
  sdkEntry,
  scanUnsafeSinksAst,
  cmdInit,
  cmdCheck,
  cmdBuildOrPack,
  buildRuntime,
  buildRemote,
  buildHub,
  packRuntimeRelease,
  makeTmpDir,
  rmSafe,
  makeFakeDomDocument,
  makeFakeWin,
};
