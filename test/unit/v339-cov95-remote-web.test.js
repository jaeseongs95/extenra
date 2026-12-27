'use strict';

/**
 * High-coverage Unit Test Suite for Remote Web Adapter & Builder Modules (v3.3.9).
 *
 * Targets line & branch coverage across:
 * 1. src/adapters/remote-web/dom-guard.js
 * 2. src/adapters/remote-web/extension-manifest.js
 * 3. src/adapters/remote-web/remote-lan-server.js
 * 4. src/adapters/remote-web/addon-collector.js
 * 5. src/adapters/remote-web/remote-host-transport.js
 * 6. src/adapters/remote-web/remote-host-bridge.js
 * 7. src/adapters/remote-web/remote-bootstrap.js
 * 8. scripts/build-remote.js
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const domGuard = require('../../src/adapters/remote-web/dom-guard');
const extManifest = require('../../src/adapters/remote-web/extension-manifest');
const lanServer = require('../../src/adapters/remote-web/remote-lan-server');
const addonCollector = require('../../src/adapters/remote-web/addon-collector');
const remoteTransportMod = require('../../src/adapters/remote-web/remote-host-transport');
const remoteBridgeMod = require('../../src/adapters/remote-web/remote-host-bridge');
const remoteBootstrapMod = require('../../src/adapters/remote-web/remote-bootstrap');
const buildRemoteMod = require('../../scripts/build-remote');
const { ANTIGRAVITY_REMOTE_WEB_PROFILE } = require('../../src/profiles/antigravity-remote-web');
const { createRendererKernel } = require('../../src/runtime/renderer/kernel');

function sha256Hex(bufOrStr) {
  return crypto.createHash('sha256').update(bufOrStr).digest('hex');
}

function makeTmpDir(prefix = 'extenra-v339-rw-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function encodePairingCode(payloadObj) {
  const b64 = Buffer.from(JSON.stringify(payloadObj), 'utf8').toString('base64url');
  return `${remoteTransportMod.PAIRING_CODE_PREFIX}${b64}`;
}

function httpRequest(url, method = 'GET') {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        resolve({
          statusCode: res.statusCode,
          headers: res.headers,
          body: Buffer.concat(chunks).toString('utf8'),
        });
      });
    });
    req.on('error', reject);
    req.end();
  });
}

function makeFakeDom({ href = 'https://antigravity.google.com/workspace', allowShadow = true } = {}) {
  const storageMap = new Map();
  const winListeners = new Map();
  const docListeners = new Map();

  function makeEl(tagName) {
    const attrs = new Map();
    const listeners = new Map();
    const childNodes = [];
    const style = {
      setProperty(k, v) {
        this[k] = v;
      },
      removeProperty(k) {
        delete this[k];
      },
    };
    let textContentValue = '';
    let shadowRoot = null;

    const el = {
      tagName: String(tagName || 'div').toUpperCase(),
      nodeName: String(tagName || 'div').toUpperCase(),
      nodeType: 1,
      parentNode: null,
      get parentElement() {
        return el.parentNode && el.parentNode.nodeType === 1 ? el.parentNode : null;
      },
      childNodes,
      get children() {
        return childNodes.filter((c) => c && c.nodeType === 1);
      },
      get firstChild() {
        return childNodes[0] || null;
      },
      get nextSibling() {
        if (!el.parentNode) return null;
        const siblings = el.parentNode.childNodes;
        const idx = siblings.indexOf(el);
        return idx >= 0 && idx + 1 < siblings.length ? siblings[idx + 1] : null;
      },
      style,
      className: '',
      id: '',
      value: '',
      disabled: false,
      hidden: false,
      isConnected: true,
      focusedCount: 0,
      get shadowRoot() {
        return shadowRoot;
      },
      get textContent() {
        if (childNodes.length === 0) return textContentValue;
        return textContentValue + childNodes.map((c) => c.textContent || '').join('');
      },
      set textContent(v) {
        textContentValue = String(v === undefined || v === null ? '' : v);
        childNodes.length = 0;
      },
      setAttribute(k, v) {
        const key = String(k);
        const val = String(v);
        attrs.set(key, val);
        if (key === 'class') el.className = val;
        if (key === 'id') el.id = val;
        if (key === 'hidden') el.hidden = true;
        if (key === 'value') el.value = val;
      },
      getAttribute(k) {
        return attrs.has(String(k)) ? attrs.get(String(k)) : null;
      },
      removeAttribute(k) {
        const key = String(k);
        attrs.delete(key);
        if (key === 'class') el.className = '';
        if (key === 'id') el.id = '';
        if (key === 'hidden') el.hidden = false;
      },
      hasAttribute(k) {
        return attrs.has(String(k));
      },
      appendChild(child) {
        if (!child) return child;
        if (child.parentNode && typeof child.parentNode.removeChild === 'function') {
          child.parentNode.removeChild(child);
        }
        child.parentNode = el;
        childNodes.push(child);
        return child;
      },
      insertBefore(child, refNode) {
        if (!child) return child;
        if (child.parentNode && typeof child.parentNode.removeChild === 'function') {
          child.parentNode.removeChild(child);
        }
        const idx = refNode ? childNodes.indexOf(refNode) : -1;
        child.parentNode = el;
        if (idx === -1) childNodes.push(child);
        else childNodes.splice(idx, 0, child);
        return child;
      },
      removeChild(child) {
        const idx = childNodes.indexOf(child);
        if (idx !== -1) {
          childNodes.splice(idx, 1);
          child.parentNode = null;
        }
        return child;
      },
      contains(target) {
        if (target === el) return true;
        for (let i = 0; i < childNodes.length; i += 1) {
          if (childNodes[i] === target || (typeof childNodes[i].contains === 'function' && childNodes[i].contains(target))) {
            return true;
          }
        }
        return false;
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
        return true;
      },
      click(opts = {}) {
        return el.dispatchEvent({
          type: 'click',
          isTrusted: opts.isTrusted !== undefined ? opts.isTrusted : true,
          preventDefault() {},
          stopPropagation() {},
        });
      },
      focus() {
        el.focusedCount += 1;
        doc.activeElement = el;
      },
      setSelectionRange(start, end) {
        el.selectionStart = start;
        el.selectionEnd = end;
      },
      querySelector(sel) {
        return el.querySelectorAll(sel)[0] || null;
      },
      querySelectorAll(sel) {
        const out = [];
        const parts = String(sel || '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        const matchOne = (node, p) => {
          if (!node || node.nodeType !== 1) return false;
          const notMatches = [];
          const base = p.replace(/:not\(\[([^=\]]+)(?:="([^"]*)")?\]\)/g, (_m, k, v) => {
            notMatches.push([k, v]);
            return '';
          });
          for (const [k, v] of notMatches) {
            const actual = node.getAttribute(k);
            if (actual !== null && (v === undefined || actual === v)) return false;
            if (k === 'disabled' && node.disabled === true) return false;
          }
          const attrM = base.match(/^\[([^=\]]+)(?:="([^"]*)")?\]$/);
          if (attrM) {
            const val = node.getAttribute(attrM[1]);
            return val !== null && (attrM[2] === undefined || val === attrM[2]);
          }
          if (base.startsWith('.')) {
            return String(node.className || '').split(/\s+/).includes(base.slice(1));
          }
          if (base.startsWith('#')) {
            return node.getAttribute('id') === base.slice(1);
          }
          const tagWithAttr = base.match(/^([a-z0-9-]+)\[([^=\]]+)\]$/i);
          if (tagWithAttr) {
            return node.tagName.toLowerCase() === tagWithAttr[1].toLowerCase() && node.getAttribute(tagWithAttr[2]) !== null;
          }
          return node.tagName.toLowerCase() === base.toLowerCase();
        };
        const walk = (n) => {
          for (const c of n.childNodes || []) {
            if (!c || c.nodeType !== 1) continue;
            if (parts.some((p) => matchOne(c, p))) out.push(c);
            walk(c);
          }
        };
        walk(el);
        return out;
      },
    };

    if (allowShadow) {
      el.attachShadow = ({ mode } = {}) => {
        const sr = makeEl('#shadow-root');
        sr.mode = mode || 'open';
        sr.host = el;
        if (mode !== 'closed') shadowRoot = sr;
        return sr;
      };
    }

    return el;
  }

  const doc = {
    activeElement: null,
    createElement: (tag) => makeEl(tag),
    createTextNode: (text) => ({
      nodeType: 3,
      nodeName: '#text',
      textContent: String(text || ''),
      nodeValue: String(text || ''),
    }),
    getElementById(id) {
      return doc.documentElement.querySelector(`#${id}`);
    },
    querySelector: (sel) => doc.documentElement.querySelector(sel),
    querySelectorAll: (sel) => doc.documentElement.querySelectorAll(sel),
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      if (docListeners.has(type)) docListeners.get(type).delete(fn);
    },
  };
  doc.documentElement = makeEl('html');
  doc.head = makeEl('head');
  doc.body = makeEl('body');
  doc.documentElement.appendChild(doc.head);
  doc.documentElement.appendChild(doc.body);

  const parsed = href ? new URL(href) : null;
  const win = {
    document: doc,
    location: parsed ? { href: parsed.href, origin: parsed.origin, protocol: parsed.protocol } : {},
    localStorage: {
      getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
      setItem: (k, v) => storageMap.set(String(k), String(v)),
      removeItem: (k) => storageMap.delete(String(k)),
    },
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      if (winListeners.has(type)) winListeners.get(type).delete(fn);
    },
    dispatchWinEvent(ev) {
      const set = winListeners.get(ev && ev.type);
      if (set) {
        for (const fn of Array.from(set)) fn(ev);
      }
    },
  };

  return { doc, win, storageMap, winListeners };
}

function makeValidProfile(overrides = {}) {
  return {
    id: 'test-remote-web',
    displayName: 'Test Remote Web',
    surface: 'remote-web',
    allowedOrigins: ['https://antigravity.google.com'],
    excludedUrlProtocols: ['chrome:', 'about:'],
    supportedCapabilities: ['renderer'],
    compatibleHostProfiles: ['antigravity-desktop'],
    forbiddenNetHosts: ['accounts.google.com'],
    uiAnchors: {
      'status-bar': '[data-remote-addon-host-slot-host="status-bar"]',
    },
    uiSurfaces: {},
    uiSectionTargets: {},
    extraNoTranslateAttributes: ['data-no-translate', 'onclick', ''],
    ...overrides,
  };
}

// ============================================================================
// 1. src/adapters/remote-web/dom-guard.js
// ============================================================================

test('DOM-GUARD: url scheme checks, attr name validation, element/style/text/children guards', () => {
  assert.equal(domGuard.hasForbiddenUrlScheme(null), false);
  assert.equal(domGuard.hasForbiddenUrlScheme(undefined), false);
  assert.equal(domGuard.hasForbiddenUrlScheme(''), false);
  assert.equal(domGuard.hasForbiddenUrlScheme('https://example.com/a'), false);
  assert.equal(domGuard.hasForbiddenUrlScheme(' \t j a v a s c r i p t :alert(1)'), true);
  assert.equal(domGuard.hasForbiddenUrlScheme('VbScRiPt:msgbox(1)'), true);
  assert.equal(domGuard.hasForbiddenUrlScheme('DATA:text/html,<h1>x</h1>'), true);

  assert.equal(domGuard.isSafeExtraAttrName(null), false);
  assert.equal(domGuard.isSafeExtraAttrName(123), false);
  assert.equal(domGuard.isSafeExtraAttrName('   '), false);
  assert.equal(domGuard.isSafeExtraAttrName('1invalid'), false);
  assert.equal(domGuard.isSafeExtraAttrName('bad_attr'), false);
  assert.equal(domGuard.isSafeExtraAttrName('onclick'), false);
  assert.equal(domGuard.isSafeExtraAttrName('OnMouseOver'), false);
  assert.equal(domGuard.isSafeExtraAttrName('data-safe-flag'), true);

  assert.throws(
    () => domGuard.createElementSafe(null, 'div'),
    (err) => err.code === 'ERR_INVALID_DOCUMENT'
  );
  assert.throws(
    () => domGuard.createElementSafe({}, 'div'),
    (err) => err.code === 'ERR_INVALID_DOCUMENT'
  );

  const { doc } = makeFakeDom();
  assert.throws(
    () => domGuard.createElementSafe(doc, null),
    (err) => err.code === 'ERR_FORBIDDEN_DOM_TAG'
  );
  assert.throws(
    () => domGuard.createElementSafe(doc, ''),
    (err) => err.code === 'ERR_FORBIDDEN_DOM_TAG'
  );
  assert.throws(
    () => domGuard.createElementSafe(doc, 'script'),
    (err) => err.code === 'ERR_FORBIDDEN_DOM_TAG'
  );
  assert.throws(
    () => domGuard.createElementSafe(doc, 'div', { onclick: 'alert(1)' }),
    (err) => err.code === 'ERR_FORBIDDEN_INLINE_HANDLER_ATTR'
  );
  assert.throws(
    () => domGuard.createElementSafe(doc, 'a', { href: 'javascript:alert(1)' }),
    (err) => err.code === 'ERR_FORBIDDEN_URL_ATTR_SCHEME'
  );

  const el = domGuard.createElementSafe(
    doc,
    'a',
    { href: 'https://example.com', title: null, 'data-empty': undefined, 'data-ok': '1' },
    'Click'
  );
  assert.equal(el.getAttribute('href'), 'https://example.com');
  assert.equal(el.getAttribute('title'), null);
  assert.equal(el.getAttribute('data-empty'), null);
  assert.equal(el.getAttribute('data-ok'), '1');
  assert.equal(el.textContent, 'Click');

  domGuard.clearChildrenSafe(null);
  const parent = domGuard.createElementSafe(doc, 'div');
  parent.appendChild(el);
  assert.equal(parent.children.length, 1);
  domGuard.clearChildrenSafe(parent);
  assert.equal(parent.children.length, 0);

  domGuard.setTextSafe(null, 'ignored');
  domGuard.setTextSafe(parent, undefined);
  assert.equal(parent.textContent, '');
  domGuard.setTextSafe(parent, null);
  assert.equal(parent.textContent, '');
  domGuard.setTextSafe(parent, 42);
  assert.equal(parent.textContent, '42');

  assert.throws(
    () => domGuard.createStyleElementSafe(null, 'a{}'),
    (err) => err.code === 'ERR_INVALID_DOCUMENT'
  );
  const stEmpty = domGuard.createStyleElementSafe(doc, null);
  assert.equal(stEmpty.tagName, 'STYLE');
  assert.equal(stEmpty.textContent, '');
  const stCss = domGuard.createStyleElementSafe(doc, '.x{color:red}');
  assert.equal(stCss.textContent, '.x{color:red}');
});

test('DOM-GUARD: createShadowContainer error paths, reuse, closed mode, and non-shadow fallback', () => {
  assert.throws(
    () => domGuard.createShadowContainer(null, 'host-1'),
    (err) => err.code === 'ERR_INVALID_DOCUMENT'
  );

  const brokenDoc = { createElement: () => ({}), body: null, documentElement: null };
  assert.throws(
    () => domGuard.createShadowContainer(brokenDoc, 'host-1'),
    (err) => err.code === 'ERR_NO_DOM_MOUNT_PARENT'
  );

  // Fallback to doc.documentElement when doc.body is null; doc without getElementById
  const { doc } = makeFakeDom();
  doc.body = null;
  const origGetById = doc.getElementById;
  doc.getElementById = undefined;
  const created = domGuard.createShadowContainer(doc, 'shadow-host-1', {
    mode: 'open',
    noTranslateAttrs: ['data-notranslate', 'onclick', null],
    cssText: '.a{display:block}',
  });
  assert.equal(created.reused, false);
  assert.equal(created.hostEl.getAttribute('data-notranslate'), 'true');
  assert.equal(created.hostEl.getAttribute('onclick'), null);
  assert.equal(created.shadowRoot.children.length, 1);

  // Reuse existing hostEl with shadowRoot
  doc.getElementById = origGetById;
  const reused = domGuard.createShadowContainer(doc, 'shadow-host-1');
  assert.equal(reused.reused, true);
  assert.equal(reused.hostEl, created.hostEl);
  assert.equal(reused.shadowRoot, created.shadowRoot);

  // Closed shadow mode without cssText
  const closed = domGuard.createShadowContainer(doc, 'shadow-host-closed', {
    mode: 'closed',
    cssText: '',
  });
  assert.equal(closed.reused, false);
  assert.equal(closed.shadowRoot.mode, 'closed');
  assert.equal(closed.hostEl.shadowRoot, null);
  assert.equal(closed.shadowRoot.children.length, 0);

  // Non-shadow DOM fallback (attachShadow unavailable) WITH and WITHOUT cssText
  const { doc: noShadowDoc } = makeFakeDom({ allowShadow: false });
  const fbWithCss = domGuard.createShadowContainer(noShadowDoc, 'no-shadow-css', {
    cssText: '.fb{color:#fff}',
  });
  assert.equal(fbWithCss.reused, false);
  assert.equal(fbWithCss.shadowRoot, fbWithCss.hostEl);
  assert.equal(fbWithCss.hostEl.children.length, 1);
  assert.equal(fbWithCss.hostEl.children[0].tagName, 'STYLE');

  const fbNoCss = domGuard.createShadowContainer(noShadowDoc, 'no-shadow-plain', {
    cssText: '',
  });
  assert.equal(fbNoCss.shadowRoot, fbNoCss.hostEl);
  assert.equal(fbNoCss.hostEl.children.length, 0);
});

// ============================================================================
// 2. src/adapters/remote-web/extension-manifest.js
// ============================================================================

test('EXT-MANIFEST: version normalization, match pattern fail-closed checks, and MV3 manifest fallbacks', () => {
  assert.equal(extManifest.normalizeMv3Version('v2.7.1-beta.1+sha'), '2.7.1');
  assert.throws(
    () => extManifest.normalizeMv3Version(''),
    (err) => err.code === 'ERR_INVALID_EXTENSION_VERSION'
  );
  assert.throws(
    () => extManifest.normalizeMv3Version('abc'),
    (err) => err.code === 'ERR_INVALID_EXTENSION_VERSION'
  );
  assert.throws(
    () => extManifest.normalizeMv3Version('1.70000.0'),
    (err) => err.code === 'ERR_INVALID_EXTENSION_VERSION'
  );
  assert.throws(
    () => extManifest.normalizeMv3Version('0.0.0'),
    (err) => err.code === 'ERR_INVALID_EXTENSION_VERSION'
  );

  // buildExtensionMatchPatterns fail-closed checks
  assert.throws(
    () => extManifest.buildExtensionMatchPatterns([]),
    (err) => err.code === 'ERR_EXTENSION_ALLOWED_ORIGINS_EMPTY'
  );
  assert.throws(
    () => extManifest.buildExtensionMatchPatterns([123]),
    (err) => err.code === 'ERR_EXTENSION_ALLOWED_ORIGINS_INVALID'
  );
  assert.throws(
    () => extManifest.buildExtensionMatchPatterns(['https://*.example.com']),
    (err) => err.code === 'ERR_EXTENSION_ALLOWED_ORIGINS_INVALID'
  );
  assert.throws(
    () => extManifest.buildExtensionMatchPatterns(['not-a-url']),
    (err) => err.code === 'ERR_EXTENSION_ALLOWED_ORIGINS_INVALID'
  );
  assert.throws(
    () => extManifest.buildExtensionMatchPatterns(['http://example.com']),
    (err) => err.code === 'ERR_EXTENSION_ALLOWED_ORIGINS_INVALID'
  );
  assert.throws(
    () => extManifest.buildExtensionMatchPatterns(['https://u:p@example.com']),
    (err) => err.code === 'ERR_EXTENSION_ALLOWED_ORIGINS_INVALID'
  );
  assert.throws(
    () => extManifest.buildExtensionMatchPatterns(['https://example.com:8443']),
    (err) => err.code === 'ERR_EXTENSION_ALLOWED_ORIGINS_INVALID'
  );
  assert.throws(
    () => extManifest.buildExtensionMatchPatterns(['https://example.com/path']),
    (err) => err.code === 'ERR_EXTENSION_ALLOWED_ORIGINS_INVALID'
  );
  assert.throws(
    () => extManifest.buildExtensionMatchPatterns(['https://example.com.']),
    (err) => err.code === 'ERR_EXTENSION_ALLOWED_ORIGINS_INVALID'
  );

  const patterns = extManifest.buildExtensionMatchPatterns([
    'https://b.example.com',
    'https://a.example.com',
    'https://A.EXAMPLE.COM',
  ]);
  assert.deepEqual(patterns, ['https://a.example.com/*', 'https://b.example.com/*']);

  // buildMv3ExtensionManifest error & fallback branches
  assert.throws(
    () => extManifest.buildMv3ExtensionManifest(),
    (err) => err.code === 'ERR_INVALID_HOST_PROFILE'
  );
  assert.throws(
    () =>
      extManifest.buildMv3ExtensionManifest({
        profile: { id: 'p', allowedOrigins: ['https://a.example.com'] },
        version: '1.0.0',
        contentScriptFile: '../evil.js',
      }),
    (err) => err.code === 'ERR_INVALID_EXTENSION_SCRIPT_FILE'
  );
  assert.throws(
    () =>
      extManifest.buildMv3ExtensionManifest({
        profile: { id: 'p', allowedOrigins: ['https://a.example.com'] },
        version: '1.0.0',
        contentScriptFile: 'a..b.js',
      }),
    (err) => err.code === 'ERR_INVALID_EXTENSION_SCRIPT_FILE'
  );

  // Profile with only id (no displayName) + invalid sha8
  const m1 = extManifest.buildMv3ExtensionManifest({
    profile: { id: 'custom-profile', allowedOrigins: ['https://a.example.com'] },
    version: 'v1.2.3',
    contentSha8: 'not-hex!',
  });
  assert.equal(m1.name, 'custom-profile Addon Host');
  assert.equal(m1.version_name, '1.2.3');

  // Profile with neither displayName nor id + valid sha8
  const m2 = extManifest.buildMv3ExtensionManifest({
    profile: { allowedOrigins: ['https://a.example.com'] },
    version: '3.0.0',
    contentSha8: 'ABCDEF12',
  });
  assert.equal(m2.name, 'Remote Web Addon Host');
  assert.equal(m2.version_name, '3.0.0 (abcdef12)');
});

// ============================================================================
// 3. src/adapters/remote-web/remote-lan-server.js
// ============================================================================

test('LAN-SERVER: pickLanIpv4Address edge branches and resolveDistAssets validation', () => {
  // Default OS networkInterfaces call
  const osIp = lanServer.pickLanIpv4Address();
  assert.equal(typeof osIp, 'string');
  assert.ok(osIp.length > 0);

  // Only public / non-RFC1918 IP (including 172.32.x.x outside 172.16-31) + invalid/internal/APIPA entries
  const publicOnly = lanServer.pickLanIpv4Address({
    badIface: null,
    eth0: [
      null,
      { internal: true, family: 'IPv4', address: '127.0.0.1' },
      { internal: false, family: 'IPv6', address: 'fe80::1' },
      { internal: false, family: 4, address: '' },
      { internal: false, family: 4, address: '169.254.10.20' },
      { internal: false, family: 'IPv4', address: '172.32.1.5' },
    ],
    vEthernet: [{ internal: false, family: 'IPv4', address: '203.0.113.9' }],
  });
  assert.equal(publicOnly, '172.32.1.5');

  // 172.16.x.x IS private RFC1918
  const rfc1918_172 = lanServer.pickLanIpv4Address({
    wsl0: [{ internal: false, family: 'IPv4', address: '172.20.0.2' }],
    wlan0: [{ internal: false, family: 4, address: '172.16.5.9' }],
  });
  assert.equal(rfc1918_172, '172.16.5.9');

  // No usable candidates -> 127.0.0.1
  assert.equal(lanServer.pickLanIpv4Address({}), '127.0.0.1');

  // resolveDistAssets errors
  assert.throws(() => lanServer.resolveDistAssets(''), /ERR_REMOTE_DIST_DIR_REQUIRED/);
  assert.throws(() => lanServer.resolveDistAssets(null), /ERR_REMOTE_DIST_DIR_REQUIRED/);

  const tmpDir = makeTmpDir('extenra-lan-');
  try {
    assert.throws(
      () => lanServer.resolveDistAssets(path.join(tmpDir, 'missing-dir')),
      /ERR_REMOTE_DIST_NOT_FOUND/
    );

    // Corrupt build-manifest.json + 0-byte .user.js (rejected by isRegularNonSymlinkFile)
    fs.writeFileSync(path.join(tmpDir, 'build-manifest.json'), '{not-valid-json', 'utf8');
    fs.writeFileSync(path.join(tmpDir, 'empty.user.js'), '', 'utf8');
    assert.throws(
      () => lanServer.resolveDistAssets(tmpDir),
      /ERR_REMOTE_USERSCRIPT_NOT_FOUND/
    );

    // Valid non-empty .user.js without .meta.js or .lib.js or valid manifest
    fs.writeFileSync(path.join(tmpDir, 'empty.user.js'), '// ==UserScript==\n', 'utf8');
    const assets = lanServer.resolveDistAssets(tmpDir);
    assert.equal(assets.buildSha8, null);
    assert.equal(assets.addonCount, null);
    assert.equal(assets.meta, null);
    assert.equal(assets.hostLib, null);
    assert.equal(assets.userscript.fileName, 'empty.user.js');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('LAN-SERVER: HTTP HEAD, 405, traversal 404, 500 read failure, explicit token, throwing callbacks, and once mode', async () => {
  const tmpDir = makeTmpDir('extenra-lan-http-');
  let srv = null;
  const origPromisesOpen = fs.promises.open;
  try {
    const usPath = path.join(tmpDir, 'demo.user.js');
    fs.writeFileSync(usPath, '// ==UserScript==\nconsole.log("ok");\n', 'utf8');

    const explicitToken = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
    let closeCbFired = false;
    srv = await lanServer.startRemoteLanServer({
      distDir: tmpDir,
      bindHost: '127.0.0.1',
      port: 0,
      ttlSec: 'not-a-number',
      token: explicitToken.toUpperCase(),
      once: true,
      onDownload() {
        throw new Error('download_cb_boom');
      },
      onClose() {
        closeCbFired = true;
        throw new Error('close_cb_boom');
      },
    });

    assert.equal(srv.token, explicitToken);
    assert.equal(srv.ttlSec, lanServer.DEFAULT_TTL_SEC);
    assert.equal(srv.advertiseHost, '127.0.0.1');
    assert.equal(srv.metaUrl, null);
    assert.equal(srv.hostLibUrl, null);

    // GET landing page without buildSha8 / addonCount / metaUrl
    const landing = await httpRequest(srv.installUrl, 'GET');
    assert.equal(landing.statusCode, 200);
    assert.ok(landing.body.includes('Local bundle'));
    assert.ok(landing.body.includes('Local'));
    assert.ok(!landing.body.includes('.meta.js'));

    // HEAD on install route and userscript route (HEAD does not count as download)
    const headInstall = await httpRequest(`http://127.0.0.1:${srv.port}/${explicitToken}/install`, 'HEAD');
    assert.equal(headInstall.statusCode, 200);
    assert.equal(headInstall.body, '');

    const headUs = await httpRequest(srv.userscriptUrl, 'HEAD');
    assert.equal(headUs.statusCode, 200);
    assert.equal(headUs.body, '');
    assert.equal(srv.getDownloadCount(), 0);

    // Non-GET/HEAD -> 405
    const postRes = await httpRequest(srv.userscriptUrl, 'POST');
    assert.equal(postRes.statusCode, 405);

    // Traversal / encoded traversal -> 404
    const trav1 = await httpRequest(`http://127.0.0.1:${srv.port}/${explicitToken}/..%2fsecret`, 'GET');
    assert.equal(trav1.statusCode, 404);
    const trav2 = await httpRequest(`http://127.0.0.1:${srv.port}/wrongtoken/demo.user.js`, 'GET');
    assert.equal(trav2.statusCode, 404);

    // Simulate fs.promises.open failure (readFileBoundedNoFollowAsync) -> HTTP 500
    let err500;
    try {
      fs.promises.open = async function patchedOpenAsync(p, ...args) {
        if (path.resolve(String(p)) === path.resolve(usPath)) {
          const err = new Error('EACCES mock');
          err.code = 'EACCES';
          throw err;
        }
        return origPromisesOpen.call(fs.promises, p, ...args);
      };
      err500 = await httpRequest(srv.userscriptUrl, 'GET');
    } finally {
      fs.promises.open = origPromisesOpen;
    }
    assert.equal(err500.statusCode, 500);

    // Actual GET download with once:true + throwing onDownload
    const getUs = await httpRequest(srv.userscriptUrl, 'GET');
    assert.equal(getUs.statusCode, 200);
    assert.ok(getUs.body.includes('console.log("ok")'));
    assert.equal(srv.getDownloadCount(), 1);

    // Wait briefly for once auto-shutdown (150ms) and verify idempotent close()
    await new Promise((r) => setTimeout(r, 250));
    assert.equal(srv.isClosed(), true);
    assert.equal(closeCbFired, true);
    const secondClose = await srv.close('already');
    assert.equal(secondClose.ok, true);
  } finally {
    fs.promises.open = origPromisesOpen;
    if (srv) await srv.close('cleanup');
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// ============================================================================
// 4. src/adapters/remote-web/addon-collector.js
// ============================================================================

test('ADDON-COLLECTOR: buildPackedPluginMeta & isOfflineConfigBridgeAddon branches', () => {
  // Trusted v3 addon with full permissions (secrets, net, dom, ui, storage, events, services)
  const trustedMeta = addonCollector.buildPackedPluginMeta(
    {
      pluginId: 'full-trusted',
      hasDocumentTransformSlot: true,
      skippedCapabilities: ['mainHook'],
      manifest: {
        schemaVersion: 3,
        displayName: '   ', // falls back to pluginId
        capabilities: ['renderer', 'mainHook'],
        settingsBridge: { fileName: 'settings.json', maxBytes: 4096 },
        configBridge: { scopes: [{ scopeId: 'cfg', access: 'read', maxBytes: 2048 }] },
        permissions: {
          ui: { slots: ['status-bar'] },
          storage: { namespace: 'full' },
          secrets: { maxKeys: 8, maxBytes: 8192, allowRead: true },
          events: { emit: ['x'] },
          services: { provide: ['svc'] },
          net: { httpsHosts: ['api.example.com'], localLoopback: [8080], userApprovedHttps: true },
          dom: { anchors: ['status-bar'], documentTransform: true },
        },
      },
    },
    { effectiveTrustLevel: 'trusted' }
  );
  assert.equal(trustedMeta.pluginMeta.displayName, 'full-trusted');
  assert.equal(trustedMeta.pluginMeta.version, '0.0.0');
  assert.equal(trustedMeta.pluginMeta.apiVersion, 3);
  assert.equal(trustedMeta.pluginMeta.hasSettingsBridge, true);
  assert.equal(trustedMeta.pluginMeta.hasConfigBridge, true);
  assert.deepEqual(trustedMeta.pluginMeta.permissions.secrets, { maxKeys: 8, maxBytes: 8192, allowRead: true });
  assert.deepEqual(trustedMeta.pluginMeta.permissions.net, {
    httpsHosts: ['api.example.com'],
    localLoopback: [8080],
    userApprovedHttps: true,
  });
  assert.deepEqual(trustedMeta.pluginMeta.permissions.dom, {
    anchors: ['status-bar'],
    documentTransform: true,
  });

  // Restricted addon strips secrets, localLoopback, documentTransform, settingsBridge, configBridge
  const restrictedMeta = addonCollector.buildPackedPluginMeta(
    {
      pluginId: 'restricted-addon',
      manifest: {
        sourceSchemaVersion: 3,
        displayName: 'Restricted',
        version: '1.1.0',
        permissions: {
          secrets: { maxKeys: 4, maxBytes: 4096, allowRead: true },
          net: { httpsHosts: null, localLoopback: [9090] },
          dom: { anchors: null, documentTransform: true },
        },
      },
    },
    { effectiveTrustLevel: 'restricted' }
  );
  assert.equal(restrictedMeta.pluginMeta.apiVersion, 3);
  assert.equal(restrictedMeta.pluginMeta.permissions.secrets, undefined);
  assert.deepEqual(restrictedMeta.pluginMeta.permissions.net, { httpsHosts: [], localLoopback: [] });
  assert.deepEqual(restrictedMeta.pluginMeta.permissions.dom, { anchors: [], documentTransform: false });
  assert.deepEqual(restrictedMeta.pluginMeta.uiSlots, []);
  assert.deepEqual(restrictedMeta.pluginMeta.skippedCapabilities, []);
  assert.equal(restrictedMeta.settingsSpec, null);

  // isOfflineConfigBridgeAddon branches
  assert.equal(addonCollector.isOfflineConfigBridgeAddon(null, 'remote-p'), false);
  assert.equal(addonCollector.isOfflineConfigBridgeAddon({ pluginId: 'a' }, 'remote-p'), false);
  assert.equal(
    addonCollector.isOfflineConfigBridgeAddon(
      { configBridge: { scopes: [{ scopeId: 's' }] } },
      'remote-p'
    ),
    true
  );
  assert.equal(
    addonCollector.isOfflineConfigBridgeAddon(
      { configBridge: { scopes: [{ scopeId: 's' }] }, compatibility: { hostProfile: 'remote-p' } },
      'remote-p'
    ),
    false
  );
  assert.equal(
    addonCollector.isOfflineConfigBridgeAddon(
      { configBridge: { scopes: [{ scopeId: 's' }] }, compatibility: { hostProfiles: ['remote-p'] } },
      'remote-p'
    ),
    false
  );
});

test('ADDON-COLLECTOR: collectRemoteWebAddons config-disabled, rejected, missing rendererScript, and profile.resolvePaths', () => {
  const tmpDir = makeTmpDir('extenra-collector-');
  try {
    const addonsDir = path.join(tmpDir, 'addons');
    const pluginsRoot = path.join(tmpDir, 'plugins');
    fs.mkdirSync(addonsDir, { recursive: true });
    fs.mkdirSync(path.join(pluginsRoot, 'ok-addon', 'src'), { recursive: true });
    fs.mkdirSync(path.join(pluginsRoot, 'disabled-addon', 'src'), { recursive: true });
    fs.mkdirSync(path.join(pluginsRoot, 'mainhook-only'), { recursive: true });

    const okScript = path.join(pluginsRoot, 'ok-addon', 'src', 'index.js');
    fs.writeFileSync(okScript, 'module.exports = function (addonHost) { addonHost.log("ok"); };\n', 'utf8');
    const disScript = path.join(pluginsRoot, 'disabled-addon', 'src', 'index.js');
    fs.writeFileSync(disScript, 'module.exports = function (addonHost) { addonHost.log("dis"); };\n', 'utf8');
    const hookScript = path.join(pluginsRoot, 'mainhook-only', 'hook.js');
    fs.writeFileSync(hookScript, 'module.exports = function() {};\n', 'utf8');

    fs.writeFileSync(
      path.join(addonsDir, 'ok-addon.json'),
      JSON.stringify({
        schemaVersion: 4,
        apiVersion: 3,
        pluginId: 'ok-addon',
        displayName: 'OK Addon',
        version: '1.0.0',
        trustLevel: 'restricted',
        capabilities: ['renderer'],
        entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' } },
        isolation: { noTranslate: true, i18nSelfManaged: false },
      }),
      'utf8'
    );
    fs.writeFileSync(
      path.join(addonsDir, 'disabled-addon.json'),
      JSON.stringify({
        schemaVersion: 4,
        apiVersion: 3,
        pluginId: 'disabled-addon',
        displayName: 'Disabled Addon',
        version: '1.0.0',
        trustLevel: 'restricted',
        capabilities: ['renderer'],
        entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' } },
        isolation: { noTranslate: true, i18nSelfManaged: false },
      }),
      'utf8'
    );
    fs.writeFileSync(
      path.join(addonsDir, 'mainhook-only.json'),
      JSON.stringify({
        schemaVersion: 4,
        apiVersion: 3,
        pluginId: 'mainhook-only',
        displayName: 'MainHook Only',
        version: '1.0.0',
        trustLevel: 'trusted',
        capabilities: ['mainHook'],
        entry: { mainHookScript: 'hook.js' },
        isolation: { noTranslate: true, i18nSelfManaged: false },
      }),
      'utf8'
    );
    fs.writeFileSync(
      path.join(addonsDir, 'broken.json'),
      JSON.stringify({ schemaVersion: 4, pluginId: 'BAD ID!!' }),
      'utf8'
    );

    const configPath = path.join(tmpDir, 'config.json');
    fs.writeFileSync(
      configPath,
      JSON.stringify({ plugins: { 'disabled-addon': { enabled: false }, 'ok-addon': { enabled: true } } }),
      'utf8'
    );

    const customProfile = {
      ...ANTIGRAVITY_REMOTE_WEB_PROFILE,
      id: 'custom-remote-collector',
      // Allow mainHook in supportedCapabilities so mainhook-only reaches active plan with rendererScript=null -> ERR_MISSING_RENDERER_ENTRY
      supportedCapabilities: ['renderer', 'mainHook'],
      compatibleHostProfiles: undefined,
      forbiddenNetHosts: undefined,
      resolvePaths() {
        return {
          ADDONS_DIR: addonsDir,
          PLUGINS_ROOT_DIR: pluginsRoot,
          CONFIG_JSON_PATH: configPath,
          TRUST_POLICY_PATH: path.join(tmpDir, 'trust-policy.json'),
          REMOTE_PREFS_PATH: null,
          HOST_DATA_DIR: tmpDir,
        };
      },
    };

    const res = addonCollector.collectRemoteWebAddons({
      profile: customProfile,
      strictTrustPolicy: false,
    });
    assert.equal(res.ok, true);
    assert.equal(res.addons.length, 1);
    assert.equal(res.addons[0].pluginMeta.pluginId, 'ok-addon');
    assert.ok(res.disabled.some((d) => d.pluginId === 'disabled-addon'));
    assert.ok(res.rejected.some((r) => r.pluginId === 'mainhook-only' && r.reason === 'ERR_MISSING_RENDERER_ENTRY'));
    assert.ok(res.rejected.some((r) => r.reason !== 'ERR_MISSING_RENDERER_ENTRY'));

    // Also test profile with resolvePaths returning empty object and no configJsonPath file
    const minimalProfile = {
      ...ANTIGRAVITY_REMOTE_WEB_PROFILE,
      id: 'minimal-remote-collector',
      resolvePaths: () => ({}),
      supportedCapabilities: undefined,
    };
    const res2 = addonCollector.collectRemoteWebAddons({
      profile: minimalProfile,
      addonsDir,
      pluginsRootDir: pluginsRoot,
      configJsonPath: null,
      trustPolicyPath: null,
      remotePrefsPath: null,
      strictTrustPolicy: false,
    });
    assert.equal(res2.ok, true);
    assert.equal(res2.addons.length, 2); // both ok-addon and disabled-addon enabled when configJsonPath is null
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// ============================================================================
// 5. src/adapters/remote-web/remote-host-transport.js
// ============================================================================

test('TRANSPORT: pairing code parsing, base64url TextDecoder fallback, proto-pollution & URL normalization', () => {
  const validToken = 'a'.repeat(48);

  // normalizeBridgeBaseUrl edge cases
  assert.equal(remoteTransportMod.normalizeBridgeBaseUrl('').reason, 'ERR_REMOTE_BRIDGE_INVALID_URL');
  assert.equal(remoteTransportMod.normalizeBridgeBaseUrl('not-a-url').reason, 'ERR_REMOTE_BRIDGE_INVALID_URL');
  assert.equal(remoteTransportMod.normalizeBridgeBaseUrl('https://u:p@example.com').reason, 'ERR_REMOTE_BRIDGE_INVALID_URL');
  assert.equal(remoteTransportMod.normalizeBridgeBaseUrl('http://localhost:19384///').baseUrl, 'http://localhost:19384');
  assert.equal(remoteTransportMod.normalizeBridgeBaseUrl('http://[::1]:19384/').baseUrl, 'http://[::1]:19384');
  assert.equal(remoteTransportMod.normalizeBridgeBaseUrl('http://example.com:8080').reason, 'ERR_REMOTE_BRIDGE_HTTPS_REQUIRED');
  assert.equal(remoteTransportMod.normalizeBridgeBaseUrl('ftp://127.0.0.1:21').reason, 'ERR_REMOTE_BRIDGE_HTTPS_REQUIRED');

  // parsePairingCode edge cases
  assert.equal(remoteTransportMod.parsePairingCode(123).reason, 'ERR_INVALID_PAIRING_CODE');
  assert.equal(remoteTransportMod.parsePairingCode('bad-prefix').reason, 'ERR_INVALID_PAIRING_CODE');
  assert.equal(remoteTransportMod.parsePairingCode('ag-bridge-v1:').reason, 'ERR_INVALID_PAIRING_CODE');
  assert.equal(remoteTransportMod.parsePairingCode(`ag-bridge-v1:${'A'.repeat(4097)}`).reason, 'ERR_INVALID_PAIRING_CODE');
  assert.equal(remoteTransportMod.parsePairingCode('ag-bridge-v1:!!!bad!!!').reason, 'ERR_INVALID_PAIRING_CODE');
  assert.equal(remoteTransportMod.parsePairingCode(encodePairingCode([1, 2])).reason, 'ERR_INVALID_PAIRING_CODE');
  assert.equal(
    remoteTransportMod.parsePairingCode(
      `ag-bridge-v1:${Buffer.from('{"v":1,"arr":[{"__proto__":{"polluted":true}}],"url":"https://a.example.com","token":"' + validToken + '"}').toString('base64url')}`
    ).reason,
    'ERR_INVALID_PAIRING_CODE'
  );
  assert.equal(
    remoteTransportMod.parsePairingCode(encodePairingCode({ v: 1, url: 'https://a.example.com', token: 999 })).reason,
    'ERR_INVALID_PAIRING_CODE_TOKEN'
  );

  // decodeBase64UrlToUtf8 fallback when TextDecoder is unavailable (valid UTF-8 + invalid UTF-8 bytes)
  const origTD = globalThis.TextDecoder;
  try {
    globalThis.TextDecoder = undefined;
    const okCode = encodePairingCode({ v: 1, url: 'https://bridge.example.com/', token: validToken });
    const parsed = remoteTransportMod.parsePairingCode(okCode);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.baseUrl, 'https://bridge.example.com');

    // Invalid UTF-8 byte sequence 0xff 0xfe hits decodeURIComponent catch branch
    const badUtf8 = Buffer.from([0xff, 0xfe, 0x80]).toString('base64url');
    const badRes = remoteTransportMod.parsePairingCode(`ag-bridge-v1:${badUtf8}`);
    assert.equal(badRes.ok, false);
  } finally {
    globalThis.TextDecoder = origTD;
  }
});

test('TRANSPORT: GM sync/async storage resolution, loadStoredConfig edge cases, and fallback storage', async () => {
  const validToken = 'b'.repeat(48);

  // 1. Sync GM storage WITHOUT GM_deleteValue
  const gmMap = new Map();
  const winSyncGm = {
    GM_getValue: (k, d) => (gmMap.has(k) ? gmMap.get(k) : d),
    GM_setValue: (k, v) => {
      if (v === null) gmMap.delete(k);
      else gmMap.set(k, v);
    },
  };
  const tSync = remoteTransportMod.createRemoteHostTransport({
    win: winSyncGm,
    fetchFn: async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ ok: true, hostVersion: '3.3.9' }) }),
  });
  const connRes = await tSync.connect({ baseUrl: 'https://sync.example.com', token: validToken });
  assert.equal(connRes.ok, true);
  assert.equal(gmMap.size, 1);
  tSync.disconnect();
  assert.equal(gmMap.size, 0);

  // 2. Async GM storage with hydrate success, reject, null, setValue/deleteValue throwing & rejecting
  let asyncVal = JSON.stringify({ v: 1, baseUrl: 'https://async.example.com', token: validToken });
  let shouldRejectGet = false;
  let shouldThrowSet = false;
  const winAsyncGm = {
    get GM_getValue() {
      throw new Error('sync_gm_probe_fail');
    },
    GM: {
      async getValue() {
        if (shouldRejectGet) throw new Error('async_get_err');
        return asyncVal;
      },
      setValue() {
        if (shouldThrowSet) throw new Error('async_set_sync_err');
        return Promise.reject(new Error('async_set_reject'));
      },
    },
  };
  const tAsync = remoteTransportMod.createRemoteHostTransport({
    win: winAsyncGm,
    fetchFn: async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ ok: true }) }),
  });
  const st1 = await tAsync.hydrate();
  assert.equal(st1.configured, true);
  assert.equal(st1.baseUrl, 'https://async.example.com');

  shouldRejectGet = true;
  await tAsync.hydrate();
  shouldRejectGet = false;
  asyncVal = null;
  await tAsync.hydrate();

  // Trigger setItem (rejecting promise) and removeItem (no deleteValue, throws synchronously)
  await tAsync.connect({ baseUrl: 'https://async2.example.com', token: validToken });
  shouldThrowSet = true;
  tAsync.disconnect();

  // 3. Throwing GM getter (on initial probe) + throwing localStorage getter -> memory fallback
  let gmProbeCount = 0;
  const winBlocked = {
    get GM() {
      gmProbeCount += 1;
      if (gmProbeCount === 1) throw new Error('gm_blocked');
      return null;
    },
    get localStorage() {
      throw new Error('ls_blocked');
    },
  };
  const tMem = remoteTransportMod.createRemoteHostTransport({
    win: winBlocked,
    fetchFn: async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ ok: true }) }),
  });
  assert.equal(tMem.getStatus().configured, false);
  await tMem.connect({ baseUrl: 'https://mem.example.com', token: validToken });
  assert.equal(tMem.getStatus().configured, true);
  tMem.disconnect();
  assert.equal(tMem.getStatus().configured, false);

  // 4. Storage without removeItem + throwing setItem / getItem + bad stored configs
  let throwOnSet = false;
  const storeNoRemove = {
    val: 'not-json',
    getItem() {
      return this.val;
    },
    setItem(_k, v) {
      if (throwOnSet) throw new Error('quota_full');
      this.val = v;
    },
  };
  const tCorrupt = remoteTransportMod.createRemoteHostTransport({ storage: storeNoRemove });
  assert.equal(tCorrupt.getStatus().configured, false);

  storeNoRemove.val = JSON.stringify({ baseUrl: 'https://ok.example.com', token: 'short' });
  await tCorrupt.hydrate();
  assert.equal(tCorrupt.getStatus().configured, false);

  storeNoRemove.val = JSON.stringify({ baseUrl: 'https://ok.example.com', token: validToken });
  await tCorrupt.hydrate();
  assert.equal(tCorrupt.getStatus().configured, true);
  // clearStoredConfig uses store.setItem(key, '') when removeItem missing
  tCorrupt.disconnect();
  assert.equal(storeNoRemove.val, '');

  // Throwing setItem during persistConfig and clearStoredConfig
  throwOnSet = true;
  const tThrowSet = remoteTransportMod.createRemoteHostTransport({
    storage: storeNoRemove,
    fetchFn: async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ ok: true }) }),
  });
  const cRes = await tThrowSet.connect({ baseUrl: 'https://ok.example.com', token: validToken });
  assert.equal(cRes.ok, true);
  tThrowSet.disconnect();

  // Throwing getItem during loadStoredConfig
  const tThrowGet = remoteTransportMod.createRemoteHostTransport({
    storage: {
      getItem() {
        throw new Error('read_boom');
      },
      setItem() {},
    },
  });
  assert.equal(tThrowGet.getStatus().configured, false);
});

test('TRANSPORT: fetch timeout/AbortController, GM_xmlhttpRequest detection, and all 10 RPC error paths', async () => {
  const validToken = 'c'.repeat(48);

  // Unconfigured ping -> ERR_REMOTE_HOST_NOT_CONFIGURED
  const tUnconf = remoteTransportMod.createRemoteHostTransport({ fetchFn: async () => ({ ok: true }) });
  assert.equal((await tUnconf.ping()).reason, 'ERR_REMOTE_HOST_NOT_CONFIGURED');
  assert.equal((await tUnconf.connect({ baseUrl: 'https://ok.example.com', token: 123 })).reason, 'ERR_REMOTE_BRIDGE_INVALID_TOKEN');

  // onStatusChange with non-function + throwing listener
  const noopUnsub = tUnconf.onStatusChange(null);
  assert.equal(typeof noopUnsub, 'function');
  noopUnsub();
  const unsubThrow = tUnconf.onStatusChange(() => {
    throw new Error('listener_boom');
  });
  tUnconf.disconnect();
  unsubThrow();

  // Timeout via AbortController
  const tTimeout = remoteTransportMod.createRemoteHostTransport({
    timeoutMs: 15,
    fetchFn: (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => {
          const err = new Error('aborted');
          err.name = 'AbortError';
          reject(err);
        });
      }),
  });
  const timeoutRes = await tTimeout.connect({ baseUrl: 'https://slow.example.com', token: validToken });
  assert.equal(timeoutRes.ok, false);
  assert.equal(timeoutRes.reason, 'ERR_REMOTE_BRIDGE_TIMEOUT');

  // Without AbortController + response missing .text() & status 0
  const origAC = globalThis.AbortController;
  try {
    globalThis.AbortController = undefined;
    const tNoAc = remoteTransportMod.createRemoteHostTransport({
      fetchFn: async () => ({ ok: true, status: 0 }),
    });
    const pRes = await tNoAc.ping({ baseUrl: 'https://ok.example.com', token: validToken });
    assert.equal(pRes.ok, false);
    assert.equal(pRes.reason, 'ERR_REMOTE_BRIDGE_INVALID_JSON');
  } finally {
    globalThis.AbortController = origAC;
  }

  // globalThis.GM_xmlhttpRequest & win.GM.xmlHttpRequest detection + error/timeout/throw/500/200-empty
  const origGmXhr = globalThis.GM_xmlhttpRequest;
  try {
    let xhrMode = '500';
    globalThis.GM_xmlhttpRequest = (opts) => {
      if (xhrMode === '500') opts.onload({ status: 500, responseText: 'plain error' });
      else if (xhrMode === '200-empty') opts.onload({ status: 200, responseText: '' });
      else if (xhrMode === 'err') opts.onerror();
      else if (xhrMode === 'timeout') opts.ontimeout();
      else if (xhrMode === 'throw') throw new Error('xhr_sync_boom');
    };
    const tGlobGm = remoteTransportMod.createRemoteHostTransport({});
    assert.equal((await tGlobGm.ping({ baseUrl: 'https://gm.example.com', token: validToken })).reason, 'ERR_REMOTE_BRIDGE_HTTP_500');
    xhrMode = '200-empty';
    assert.equal((await tGlobGm.ping({ baseUrl: 'https://gm.example.com', token: validToken })).reason, 'ERR_REMOTE_BRIDGE_INVALID_JSON');
    xhrMode = 'err';
    assert.equal((await tGlobGm.ping({ baseUrl: 'https://gm.example.com', token: validToken })).reason, 'ERR_REMOTE_BRIDGE_UNREACHABLE');
    xhrMode = 'timeout';
    assert.equal((await tGlobGm.ping({ baseUrl: 'https://gm.example.com', token: validToken })).reason, 'ERR_REMOTE_BRIDGE_TIMEOUT');
    xhrMode = 'throw';
    assert.equal((await tGlobGm.ping({ baseUrl: 'https://gm.example.com', token: validToken })).reason, 'ERR_REMOTE_BRIDGE_UNREACHABLE');
  } finally {
    globalThis.GM_xmlhttpRequest = origGmXhr;
  }

  // win.GM.xmlHttpRequest & win.fetch & ERR_REMOTE_TRANSPORT_UNAVAILABLE
  const tWinGm = remoteTransportMod.createRemoteHostTransport({
    win: {
      GM: {
        xmlHttpRequest(opts) {
          opts.onload({ status: 200, responseText: JSON.stringify({ ok: true }) });
        },
      },
    },
  });
  assert.equal((await tWinGm.ping({ baseUrl: 'https://wingm.example.com', token: validToken })).ok, true);

  const tWinFetch = remoteTransportMod.createRemoteHostTransport({
    win: {
      fetch: async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ ok: true }) }),
    },
  });
  assert.equal((await tWinFetch.ping({ baseUrl: 'https://winf.example.com', token: validToken })).ok, true);

  const origFetch = globalThis.fetch;
  try {
    globalThis.fetch = undefined;
    const tNone = remoteTransportMod.createRemoteHostTransport({ win: {} });
    assert.equal((await tNone.ping({ baseUrl: 'https://none.example.com', token: validToken })).reason, 'ERR_REMOTE_TRANSPORT_UNAVAILABLE');
  } finally {
    globalThis.fetch = origFetch;
  }

  // Connected transport where subsequent RPC calls return HTTP 500 with empty reason -> test all 10 RPC error paths
  let failCalls = false;
  const tRpc = remoteTransportMod.createRemoteHostTransport({
    fetchFn: async (_url, init) => {
      if (!failCalls) {
        return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, activePlugins: ['p1'] }) };
      }
      return { ok: false, status: 502, text: async () => '' };
    },
  });
  assert.equal((await tRpc.connect({ baseUrl: 'https://rpc.example.com', token: validToken })).ok, true);
  failCalls = true;

  assert.equal((await tRpc.readSettings('p1')).reason, 'ERR_REMOTE_BRIDGE_HTTP_502');
  assert.equal((await tRpc.saveSettings('p1', '{}')).reason, 'ERR_REMOTE_BRIDGE_HTTP_502');
  const rc = await tRpc.readConfigScope('p1', '');
  assert.equal(rc.ok, false);
  assert.equal(rc.status, 'error');
  assert.equal(rc.reason, 'ERR_REMOTE_BRIDGE_HTTP_502');
  assert.equal((await tRpc.writeConfigScope('p1', 's1', '{}', { expectedSha256: 'abc' })).reason, 'ERR_REMOTE_BRIDGE_HTTP_502');
  assert.equal((await tRpc.netFetch('p1', null, null)).reason, 'ERR_REMOTE_BRIDGE_HTTP_502');
  assert.equal((await tRpc.secretsSet('p1', 'k', 'v')).reason, 'ERR_REMOTE_BRIDGE_HTTP_502');
  assert.equal((await tRpc.secretsGet('p1', 'k')).reason, 'ERR_REMOTE_BRIDGE_HTTP_502');
  assert.equal((await tRpc.secretsHas('p1', 'k')).reason, 'ERR_REMOTE_BRIDGE_HTTP_502');
  assert.equal((await tRpc.secretsDelete('p1', 'k')).reason, 'ERR_REMOTE_BRIDGE_HTTP_502');
  assert.equal((await tRpc.secretsList('p1')).reason, 'ERR_REMOTE_BRIDGE_HTTP_502');
});

// ============================================================================
// 6. src/adapters/remote-web/remote-host-bridge.js
// ============================================================================

test('BRIDGE: helpers, utf8ByteLength fallbacks, storage adapters, Map bindings, and user HTTPS host limits', async () => {
  assert.equal(remoteBridgeMod.redactSecrets(null), '');
  assert.equal(remoteBridgeMod.redactSecrets(undefined), '');
  assert.equal(remoteBridgeMod.deterministicHexDigest(null).length, 64);
  assert.equal(remoteBridgeMod.parseSafeJsonObject(123).reason, 'ERR_SETTINGS_INVALID_JSON');
  assert.equal(remoteBridgeMod.parseSafeJsonObject('{"a":[{"__proto__":{}}]}').reason, 'ERR_SETTINGS_UNSAFE_PROTO_KEY');

  // utf8ByteLength fallback without TextEncoder (uses Buffer) and without Buffer (uses unescape/encodeURIComponent)
  const bUtil = remoteBridgeMod.createRemoteHostBridge({
    settingsBindings: new Map([
      ['p-clamp-lo', { maxBytes: 100 }],
      ['p-clamp-hi', { maxBytes: 999999 }],
      ['p-clamp-bad', { maxBytes: 'abc' }],
    ]),
    netBindings: new Map([['p-clamp-lo', { httpsHosts: ['api.example.com'], userApprovedHttps: true }]]),
    configScopeSnapshots: new Map([['p-clamp-lo:s1', { rawText: '{}' }]]),
    forbiddenNetHosts: null,
  });
  const origTE = globalThis.TextEncoder;
  const origBuf = globalThis.Buffer;
  try {
    globalThis.TextEncoder = undefined;
    const s1 = await bUtil.port.saveSettings('p-clamp-lo', '{"a":"한글"}');
    assert.equal(s1.ok, true);
    globalThis.Buffer = undefined;
    const s2 = await bUtil.port.saveSettings('p-clamp-lo', '{"a":"한글2"}');
    assert.equal(s2.ok, true);
  } finally {
    globalThis.TextEncoder = origTE;
    globalThis.Buffer = origBuf;
  }

  // Packed config scope with undefined data
  const cfgSnap = await bUtil.port.readConfigScope('p-clamp-lo', 's1');
  assert.equal(cfgSnap.ok, true);
  assert.equal(cfgSnap.data, null);

  // Storage adapter resolution: GM sync, GM async (hydrate non-string & reject, setValue throw), throwing getters -> memory-ephemeral
  const gmSyncBridge = remoteBridgeMod.createRemoteHostBridge({
    win: {
      GM_getValue: () => 12345,
      GM_setValue: () => {},
    },
  });
  assert.equal(gmSyncBridge.getStatus().storageKind, 'gm-sync');
  assert.equal(gmSyncBridge.loadPersistedSettings('p-1'), null); // 12345 -> invalid object

  let asyncMode = 'num';
  const gmAsyncBridge = remoteBridgeMod.createRemoteHostBridge({
    win: {
      get GM_getValue() {
        throw new Error('no_sync_gm');
      },
      GM: {
        async getValue() {
          if (asyncMode === 'reject') throw new Error('gm_get_fail');
          return 999;
        },
        setValue() {
          throw new Error('gm_set_sync_fail');
        },
      },
    },
  });
  assert.equal(gmAsyncBridge.getStatus().storageKind, 'gm-async');
  await gmAsyncBridge.hydrateSettings('p-1');
  asyncMode = 'reject';
  await gmAsyncBridge.hydrateSettings('p-1');
  await gmAsyncBridge.hydrateUserAllowedHttpsHosts();
  gmAsyncBridge.bindSettingsPlugin('p-1', { revision: 2 });
  assert.equal((await gmAsyncBridge.port.saveSettings('p-1', '{"x":1}')).ok, false); // failClosedWrite: sync throw fails closed

  const memBridge = remoteBridgeMod.createRemoteHostBridge({
    win: {
      get GM() {
        throw new Error('no_async_gm');
      },
      get localStorage() {
        throw new Error('no_ls');
      },
    },
    remoteTransport: {
      // No isConnected and no getStatus -> defaults to connected=true & default status object
      async saveSettings() {
        return { ok: false };
      },
      async readConfigScope() {
        throw 'raw_read_string_err';
      },
      async writeConfigScope() {
        throw 'raw_write_string_err';
      },
    },
  });
  assert.equal(memBridge.getStatus().storageKind, 'memory-ephemeral');
  assert.equal(memBridge.getStatus().mode, 'remote-sync');
  assert.equal(memBridge.getRemoteBridgeStatus().configured, true);
  assert.equal(memBridge.getRemoteBridgeStatus().connected, true);

  memBridge.bindSettingsPlugin('p-1', {});
  assert.equal((await memBridge.port.saveSettings('p-1', '{"a":1}')).reason, 'ERR_REMOTE_SETTINGS_SAVE_FAILED');
  assert.equal((await memBridge.port.readConfigScope('p-1', '')).reason, 'ERR_REMOTE_CONFIG_READ_FAILED');
  assert.equal((await memBridge.port.writeConfigScope('p-1', 's1', '{}')).reason, 'ERR_REMOTE_CONFIG_WRITE_FAILED');

  // User-allowed HTTPS hosts edge cases: invalid pluginId, empty input, corrupted map, 16-host limit, write failure
  let failWrite = false;
  const hostStoreMap = new Map();
  const hostStore = {
    getItem: (k) => (hostStoreMap.has(k) ? hostStoreMap.get(k) : null),
    setItem: (k, v) => {
      if (failWrite) throw new Error('write_denied');
      hostStoreMap.set(k, v);
    },
    async hydrateKey() {
      throw new Error('hydrate_boom');
    },
  };
  const bHosts = remoteBridgeMod.createRemoteHostBridge({ storage: hostStore });
  await bHosts.hydrateUserAllowedHttpsHosts(); // catches hydrateKey error
  assert.deepEqual(bHosts.listUserAllowedHttpsHosts('BAD ID!'), []);
  assert.equal(bHosts.addUserAllowedHttpsHost('BAD ID!', 'a.example.com').reason, 'ERR_INVALID_PLUGIN_ID');
  assert.equal(bHosts.addUserAllowedHttpsHost('p-1', '').reason, 'ERR_NET_INVALID_URL');
  assert.equal(bHosts.addUserAllowedHttpsHost('p-1', null).reason, 'ERR_NET_INVALID_URL');
  assert.equal(bHosts.removeUserAllowedHttpsHost('BAD ID!', 'a.example.com').reason, 'ERR_INVALID_PLUGIN_ID');
  assert.equal(bHosts.removeUserAllowedHttpsHost('p-1', 'a.example.com').ok, true);

  // Corrupted map entries (invalid plugin key + non-array list)
  hostStoreMap.set(
    'remote-addon-host:v2:__host__:user-allowed-https-hosts',
    JSON.stringify({ 'BAD KEY!': ['a.example.com'], 'p-badlist': 'not-array', 'p-1': ['z.example.com', 'a.example.com'] })
  );
  assert.deepEqual(bHosts.listUserAllowedHttpsHosts('p-1'), ['a.example.com', 'z.example.com']);

  // Fill up to 16 hosts then hit limit
  for (let i = 0; i < 14; i += 1) {
    assert.equal(bHosts.addUserAllowedHttpsHost('p-1', `h${i}.example.com`).ok, true);
  }
  assert.equal(bHosts.addUserAllowedHttpsHost('p-1', 'h0.example.com').ok, true); // duplicate ok
  assert.equal(bHosts.addUserAllowedHttpsHost('p-1', 'overflow.example.com').reason, 'ERR_NET_USER_HTTPS_HOST_LIMIT_EXCEEDED');

  failWrite = true;
  assert.equal(bHosts.removeUserAllowedHttpsHost('p-1', 'h0.example.com').reason, 'ERR_SETTINGS_STORAGE_WRITE_FAILED');
  assert.equal(bHosts.addUserAllowedHttpsHost('p-2', 'x.example.com').reason, 'ERR_SETTINGS_STORAGE_WRITE_FAILED');
});

test('BRIDGE: saveSettings canonical size, errors cap, portal claims, secrets quota/errors, and netFetch edge branches', async () => {
  const { doc } = makeFakeDom();
  let throwOnSetItem = false;
  let throwOnGetItem = false;
  const map = new Map();
  const storage = {
    getItem(k) {
      if (throwOnGetItem) throw new Error('get_boom');
      return map.has(k) ? map.get(k) : null;
    },
    setItem(k, v) {
      if (throwOnSetItem) throw new Error('set_boom');
      map.set(k, v);
    },
  };

  const b = remoteBridgeMod.createRemoteHostBridge({
    doc,
    storage,
    onError() {
      throw new Error('on_error_boom');
    },
    onPortalClaimsChanged() {
      throw new Error('portal_cb_boom');
    },
    onSettingsSaved() {
      throw new Error('saved_cb_boom');
    },
  });

  // Portal claim empty id & throwing listener
  assert.equal(b.port.setPortalClaim('   ', true).reason, 'ERR_INVALID_PORTAL_CLAIM_ID');
  assert.equal(b.port.setPortalClaim('modal-1', true).ok, true);
  assert.equal(b.port.setPortalClaim('modal-1', false).ok, true);

  // Error cap (>200 entries) + null pluginId/detail
  for (let i = 0; i < 205; i += 1) {
    b.port.reportError(i === 0 ? null : 'p-err', i === 0 ? null : `err-${i}`);
  }
  assert.equal(b.getErrors().length, 200);

  // saveSettings validation & canonical byte overflow (1e20 expands when serialized)
  assert.equal((await b.port.saveSettings('BAD ID', '{}')).reason, 'ERR_INVALID_PLUGIN_ID');
  b.bindSettingsPlugin('p-canon', { maxBytes: 1024 });
  assert.equal((await b.port.saveSettings('p-canon', 123)).reason, 'ERR_SETTINGS_INVALID_JSON');

  // Build JSON <= 1024 bytes raw whose JSON.stringify(JSON.parse(raw)) > 1024 bytes
  const entries = [];
  for (let i = 0; i < 65; i += 1) {
    entries.push(`"k${i}":1e20`);
  }
  const compactJson = `{${entries.join(',')}}`;
  assert.ok(Buffer.byteLength(compactJson, 'utf8') <= 1024);
  assert.ok(Buffer.byteLength(JSON.stringify(JSON.parse(compactJson)), 'utf8') > 1024);
  assert.equal((await b.port.saveSettings('p-canon', compactJson)).reason, 'ERR_SETTINGS_FILE_TOO_LARGE');

  // Successful save with throwing onSettingsSaved
  assert.equal((await b.port.saveSettings('p-canon', '{"ok":true}')).ok, true);

  // loadPersistedSettings edge cases: invalid id, array data, missing sha256/revision/updatedAt, getItem throw
  assert.equal(b.loadPersistedSettings('BAD ID'), null);
  map.set('remote-addon-host:v2:settings:p-canon', JSON.stringify({ data: [1, 2] }));
  assert.equal(b.loadPersistedSettings('p-canon'), null);
  map.set('remote-addon-host:v2:settings:p-canon', JSON.stringify({ data: { a: 1 } }));
  const restored = b.loadPersistedSettings('p-canon');
  assert.equal(restored.status, 'ok');
  assert.equal(restored.revision, 1);
  assert.equal(restored.sha256.length, 64);

  throwOnGetItem = true;
  assert.equal(b.loadPersistedSettings('p-canon'), null);
  throwOnGetItem = false;

  // Remote saveSettings rejecting + caching setItem throwing
  throwOnSetItem = true;
  const bRemoteFail = remoteBridgeMod.createRemoteHostBridge({
    storage,
    remoteTransport: {
      isConnected: () => true,
      async saveSettings(pid) {
        if (pid === 'p-ok') return { ok: true, snapshot: { status: 'ok', data: { x: 1 } } };
        throw new Error('remote_save_err');
      },
      async secretsSet() {
        return { ok: false, reason: 'ERR_REMOTE_DENY' };
      },
      async secretsHas() {
        return { ok: false, reason: 'ERR_REMOTE_DENY' };
      },
      async secretsGet() {
        return { ok: false, reason: 'ERR_REMOTE_DENY' };
      },
      async secretsList() {
        return { ok: false, reason: 'ERR_REMOTE_DENY' };
      },
    },
  });
  bRemoteFail.bindSettingsPlugin('p-ok', {});
  bRemoteFail.bindSettingsPlugin('p-bad', {});
  assert.equal((await bRemoteFail.port.saveSettings('p-ok', '{"x":1}')).ok, true);
  assert.equal((await bRemoteFail.port.saveSettings('p-bad', '{"x":1}')).reason, 'ERR_REMOTE_SETTINGS_SAVE_FAILED');

  bRemoteFail.bindSecretsPlugin('p-sec', { maxKeys: 'bad', maxBytes: 'bad', allowRead: true });
  assert.equal((await bRemoteFail.port.secretsSet('p-sec', 'API_KEY', 'val')).ok, false);
  assert.equal((await bRemoteFail.port.secretsHas('p-sec', 'API_KEY')).ok, false);
  assert.equal((await bRemoteFail.port.secretsGet('p-sec', 'API_KEY')).ok, false);
  assert.equal((await bRemoteFail.port.secretsList('p-sec')).ok, false);
  throwOnSetItem = false;

  // Local secretsSet/Has/Get/Delete/List validation & quota errors
  assert.equal(b.bindNetPlugin('BAD ID', {}), false);
  assert.equal(b.bindSecretsPlugin('BAD ID', {}), false);

  assert.equal((await b.port.secretsSet('BAD ID', 'K', 'v')).reason, 'ERR_INVALID_PLUGIN_ID');
  assert.equal((await b.port.secretsSet('p-unreg', 'K', 'v')).reason, 'ERR_SECRETS_NOT_DECLARED');
  assert.equal((await b.port.secretsHas('BAD ID', 'K')).reason, 'ERR_INVALID_PLUGIN_ID');
  assert.equal((await b.port.secretsHas('p-unreg', 'K')).reason, 'ERR_SECRETS_NOT_DECLARED');
  assert.equal((await b.port.secretsGet('BAD ID', 'K')).reason, 'ERR_INVALID_PLUGIN_ID');
  assert.equal((await b.port.secretsGet('p-unreg', 'K')).reason, 'ERR_SECRETS_NOT_DECLARED');
  assert.equal((await b.port.secretsDelete('BAD ID', 'K')).reason, 'ERR_INVALID_PLUGIN_ID');
  assert.equal((await b.port.secretsDelete('p-unreg', 'K')).reason, 'ERR_SECRETS_NOT_DECLARED');
  assert.equal((await b.port.secretsList('BAD ID')).reason, 'ERR_INVALID_PLUGIN_ID');
  assert.equal((await b.port.secretsList('p-unreg')).reason, 'ERR_SECRETS_NOT_DECLARED');

  b.bindSecretsPlugin('p-sec-local', { maxKeys: 4, maxBytes: 1024, allowRead: true });
  assert.equal((await b.port.secretsSet('p-sec-local', 'bad key!', 'v')).ok, false);
  assert.equal((await b.port.secretsSet('p-sec-local', 'VALID_KEY', 123)).ok, false);
  assert.equal((await b.port.secretsHas('p-sec-local', 'bad key!')).ok, false);
  assert.equal((await b.port.secretsGet('p-sec-local', 'bad key!')).ok, false);
  assert.equal((await b.port.secretsDelete('p-sec-local', 'bad key!')).ok, false);
  assert.deepEqual((await b.port.secretsList('p-sec-local')).keys, []);
  const missGet = await b.port.secretsGet('p-sec-local', 'MISSING_KEY');
  assert.equal(missGet.ok, true);
  assert.equal(missGet.exists, false);

  assert.equal((await b.port.secretsSet('p-sec-local', 'B_KEY', 'x'.repeat(600))).ok, true);
  assert.equal((await b.port.secretsSet('p-sec-local', 'A_KEY', 'y'.repeat(600))).reason, 'ERR_SECRETS_QUOTA_EXCEEDED');
  assert.equal((await b.port.secretsSet('p-sec-local', 'A_KEY', 'short')).ok, true);
  assert.deepEqual((await b.port.secretsList('p-sec-local')).keys, ['A_KEY', 'B_KEY']);

  // netFetch edge branches: invalid pluginId, undeclared plugin, invalid URL, secretHeaders undeclared/missing/override, no xhrFn, globalThis.GM_xmlhttpRequest & win.GM.xmlHttpRequest
  assert.equal((await b.port.netFetch('BAD ID', 'https://api.example.com')).reason, 'ERR_INVALID_PLUGIN_ID');
  assert.equal((await b.port.netFetch('p-unreg', 'https://api.example.com')).reason, 'ERR_NET_NOT_DECLARED');

  b.bindNetPlugin('p-net-nosec', { httpsHosts: ['api.example.com'] });
  assert.equal((await b.port.netFetch('p-net-nosec', 'not-a-url')).ok, false);
  assert.equal(
    (await b.port.netFetch('p-net-nosec', 'https://api.example.com/a', { secretHeaders: { 'X-Api-Key': { secretKey: 'K' } } })).reason,
    'ERR_SECRETS_NOT_DECLARED'
  );
  // No GM_xmlhttpRequest -> ERR_REMOTE_NET_TRANSPORT_UNAVAILABLE
  assert.equal(
    (await b.port.netFetch('p-net-nosec', 'https://api.example.com/a')).reason,
    'ERR_REMOTE_NET_TRANSPORT_UNAVAILABLE'
  );

  // secretHeaders missing key & header override using globalThis.GM_xmlhttpRequest
  b.bindNetPlugin('p-sec-local', { httpsHosts: ['api.example.com'] });
  assert.equal(
    (await b.port.netFetch('p-sec-local', 'https://api.example.com/a', { secretHeaders: { Authorization: { secretKey: 'NOPE' } } })).reason,
    'ERR_SECRET_NOT_FOUND:NOPE'
  );

  const origGmXhr = globalThis.GM_xmlhttpRequest;
  try {
    let seenHeaders = null;
    globalThis.GM_xmlhttpRequest = (opts) => {
      seenHeaders = opts.headers;
      opts.onload({ status: 0, statusText: '', responseText: '' });
    };
    // Pre-init bridge must NOT pick up post-init globalThis.GM_xmlhttpRequest mutations
    const postInitBlocked = await b.port.netFetch('p-sec-local', 'https://api.example.com/v1', {
      headers: { Authorization: 'spoofed', 'X-Keep': 'yes' },
      secretHeaders: { Authorization: { secretKey: 'A_KEY', prefix: 'Bearer ' } },
    });
    assert.equal(postInitBlocked.ok, false);
    assert.equal(postInitBlocked.reason, 'ERR_REMOTE_NET_TRANSPORT_UNAVAILABLE');
    assert.equal(seenHeaders, null);

    // Bridge initialized while globalThis.GM_xmlhttpRequest exists captures it once at init
    const bGlobalGm = remoteBridgeMod.createRemoteHostBridge({
      doc,
      storage,
      netBindings: { 'p-sec-local': { httpsHosts: ['api.example.com'] } },
    });
    bGlobalGm.bindSecretsPlugin('p-sec-local', { maxKeys: 4, maxBytes: 1024, allowRead: true });
    assert.equal((await bGlobalGm.port.secretsSet('p-sec-local', 'A_KEY', 'short')).ok, true);
    const netOk = await bGlobalGm.port.netFetch('p-sec-local', 'https://api.example.com/v1', {
      headers: { Authorization: 'spoofed', 'X-Keep': 'yes' },
      secretHeaders: { Authorization: { secretKey: 'A_KEY', prefix: 'Bearer ' } },
      timeoutMs: 1000,
      maxResponseBytes: 4096,
    });
    assert.equal(netOk.ok, true);
    assert.equal(seenHeaders.Authorization, 'Bearer short');
    assert.equal(seenHeaders['X-Keep'], 'yes');
  } finally {
    globalThis.GM_xmlhttpRequest = origGmXhr;
  }

  // win.GM.xmlHttpRequest & synchronous throw with non-Error
  const bWinGmXhr = remoteBridgeMod.createRemoteHostBridge({
    win: {
      GM: {
        xmlHttpRequest() {
          throw 'string_xhr_error';
        },
      },
    },
    netBindings: { 'p-x': { httpsHosts: ['api.example.com'] } },
  });
  const errXhr = await bWinGmXhr.port.netFetch('p-x', 'https://api.example.com/z');
  assert.equal(errXhr.ok, false);
  assert.equal(errXhr.reason, 'ERR_REMOTE_NET_REQUEST_FAILED');
  assert.equal(errXhr.reason.includes('string_xhr_error'), false);
  assert.equal(errXhr.diagnostic && errXhr.diagnostic.code, 'ERR_REMOTE_NET_REQUEST_FAILED');
});

// ============================================================================
// 7. src/adapters/remote-web/remote-bootstrap.js
// ============================================================================

test('BOOTSTRAP: default registry host, early validation returns, swappable bridge port (active & disposed), and minimal stub kernel', async () => {
  // Default win = null -> globalThis registry host
  const globalList = remoteBootstrapMod.getRegisteredAddons();
  assert.ok(Array.isArray(globalList));

  // Early boot validation failures
  assert.equal((await remoteBootstrapMod.bootRemoteWebHost({ profile: null })).reason, 'ERR_INVALID_HOST_PROFILE');
  assert.equal(
    (await remoteBootstrapMod.bootRemoteWebHost({ profile: makeValidProfile(), doc: null, win: null })).reason,
    'ERR_DOM_UNAVAILABLE'
  );

  // win.location with only origin (no href) & missing kernel
  const { doc: d1, win: w1 } = makeFakeDom();
  w1.location = { origin: 'https://antigravity.google.com' };
  const noKernel = await remoteBootstrapMod.bootRemoteWebHost({
    doc: d1,
    win: w1,
    profile: makeValidProfile(),
    kernel: null,
  });
  assert.equal(noKernel.ok, false);
  assert.equal(noKernel.reason, 'ERR_RENDERER_KERNEL_UNAVAILABLE');

  // Kernel.boot failure rolls back cleanly
  const failBootKernel = {
    boot() {
      return { ok: false, reason: 'ERR_MOCK_KERNEL_BOOT_DENIED' };
    },
  };
  const fbRes = await remoteBootstrapMod.bootRemoteWebHost({
    doc: d1,
    win: w1,
    profile: makeValidProfile(),
    kernel: failBootKernel,
  });
  assert.equal(fbRes.ok, false);
  assert.equal(fbRes.reason, 'ERR_MOCK_KERNEL_BOOT_DENIED');

  // Minimal stub kernel (NO listSettingsTabs, NO selectSettingsTab, NO invokeHostAction, NO getHostLocale/setHostLocale, NO reportPluginError)
  // Also captures hostBridge to exercise EVERY method of createSwappableBridgePort before & after dispose!
  let capturedHostBridge = null;
  let stageBehavior = 'ok';
  const stubKernel = {
    boot(opts) {
      capturedHostBridge = opts.hostBridge;
      return { ok: true };
    },
    stagePluginHandle(meta) {
      if (stageBehavior === 'throw') throw new Error('stage_sync_boom');
      if (stageBehavior === 'fail') return { ok: false, reason: 'ERR_STAGE_DENIED' };
      return { ok: true, runNonce: `nonce-${meta.pluginId}` };
    },
    async runStagedModuleBundle(nonce, registerModulesFn, entryKey) {
      const handle = {
        nonce,
        dispose() {
          throw new Error('handle_dispose_boom');
        },
      };
      const mods = new Map();
      registerModulesFn((k, factory) => mods.set(k, factory), () => {});
      const mod = { exports: {} };
      mods.get(entryKey)(mod, mod.exports, () => ({}));
      if (typeof mod.exports === 'function') await mod.exports(handle);
      return { ok: true };
    },
    clearStagedHandle() {},
    disposePlugin() {},
    getBridgeStatus() {
      return { kernelOk: true };
    },
  };

  const { doc: d2, win: w2 } = makeFakeDom();
  const bootStub = await remoteBootstrapMod.bootRemoteWebHost({
    doc: d2,
    win: w2,
    profile: makeValidProfile(),
    kernel: stubKernel,
    remoteTransport: {
      getStatus: () => ({ configured: true, connected: false, baseUrl: null, lastError: null }),
    },
    packedAddons: [
      {
        pluginMeta: {
          schemaVersion: 4,
          pluginId: 'trusted-sec-addon',
          displayName: 'Trusted Sec',
          version: '1.0.0',
          trustLevel: 'trusted',
          permissions: { secrets: { maxKeys: 4, maxBytes: 4096, allowRead: true } },
        },
        entryKey: 'index.js',
        registerModules(defineJs) {
          defineJs('index.js', (module) => {
            module.exports = async () => {
              await Promise.resolve();
            };
          });
        },
      },
    ],
  });
  assert.equal(bootStub.ok, true);
  const ctrl = bootStub.controller;

  // Already booted on same win & docGenId
  const dupBoot = await remoteBootstrapMod.bootRemoteWebHost({
    doc: d2,
    win: w2,
    profile: makeValidProfile(),
    kernel: stubKernel,
  });
  assert.equal(dupBoot.ok, true);
  assert.equal(dupBoot.alreadyBooted, true);
  assert.equal(dupBoot.controller, null);

  // Swappable bridge port while ACTIVE
  assert.equal(capturedHostBridge.docGenId, 1);
  assert.equal(capturedHostBridge.profileId, 'test-remote-web');
  assert.equal(capturedHostBridge.setPortalClaim('c1', true).ok, true);
  assert.equal((await capturedHostBridge.ping()).ok, true);
  assert.equal((await capturedHostBridge.secretsSet('trusted-sec-addon', 'MY_KEY', 'val')).ok, true);
  assert.equal((await capturedHostBridge.secretsHas('trusted-sec-addon', 'MY_KEY')).exists, true);
  assert.equal((await capturedHostBridge.secretsGet('trusted-sec-addon', 'MY_KEY')).value, 'val');
  assert.deepEqual((await capturedHostBridge.secretsList('trusted-sec-addon')).keys, ['MY_KEY']);
  assert.equal((await capturedHostBridge.secretsDelete('trusted-sec-addon', 'MY_KEY')).deleted, true);
  assert.equal((await capturedHostBridge.saveSettings('trusted-sec-addon', '{}')).ok, false);
  capturedHostBridge.reportError('trusted-sec-addon', 'minor');
  assert.equal((await capturedHostBridge.readConfigScope('trusted-sec-addon', 's')).ok, false);
  assert.equal((await capturedHostBridge.writeConfigScope('trusted-sec-addon', 's', '{}')).ok, false);
  assert.equal((await capturedHostBridge.refreshConfigScope('trusted-sec-addon', 's')).ok, false);
  assert.equal((await capturedHostBridge.invokeConfigAction('trusted-sec-addon', 's', 'a', {})).ok, false);
  assert.equal((await capturedHostBridge.listConfigBackups('trusted-sec-addon', 's')).ok, false);
  assert.equal((await capturedHostBridge.restoreConfigBackup('trusted-sec-addon', 's', {})).ok, false);
  const actPort = await capturedHostBridge.resolveNetPort('trusted-sec-addon', 'api');
  assert.equal(actPort.ok, false);
  assert.equal(actPort.reason, 'ERR_PORT_ALLOC_NOT_DECLARED');
  assert.equal(actPort.diagnostic && actPort.diagnostic.code, 'ERR_PORT_ALLOC_NOT_DECLARED');
  const actPorts = await capturedHostBridge.listNetPorts('trusted-sec-addon');
  assert.equal(actPorts.ok, false);
  assert.equal(actPorts.diagnostic && actPorts.diagnostic.code, actPorts.reason);
  assert.equal((await capturedHostBridge.netFetch('trusted-sec-addon', 'https://a.example.com')).ok, false);
  assert.equal(capturedHostBridge.getRemoteBridgeStatus().configured, true);

  // mountAddon edge cases: invalid meta, duplicate, stage throw, stage fail, missing run fn, run throw with throwing handle.dispose()
  assert.equal((await ctrl.mountAddon({})).error, 'ERR_INVALID_ADDON_META');
  assert.equal((await ctrl.mountAddon({ pluginMeta: { pluginId: 'trusted-sec-addon' } })).error, 'ERR_DUPLICATE_ADDON_ID');

  const dummyBundle = {
    entryKey: 'index.js',
    registerModules(defineJs) {
      defineJs('index.js', (m) => {
        m.exports = () => {};
      });
    },
  };
  stageBehavior = 'throw';
  assert.equal((await ctrl.mountAddon({ pluginMeta: { pluginId: 'p-stage-throw' }, ...dummyBundle })).error, 'stage_sync_boom');
  stageBehavior = 'fail';
  assert.equal((await ctrl.mountAddon({ pluginMeta: { pluginId: 'p-stage-fail' }, ...dummyBundle })).error, 'ERR_STAGE_DENIED');
  stageBehavior = 'ok';
  assert.equal((await ctrl.mountAddon({ pluginMeta: { pluginId: 'p-norun' } })).error, 'ERR_PACKED_ADDON_BUNDLE_INVALID');
  const runThrowRes = await ctrl.mountAddon({
    pluginMeta: { pluginId: 'p-run-throw' },
    entryKey: 'index.js',
    registerModules(defineJs) {
      defineJs('index.js', (m) => {
        m.exports = () => {
          throw new Error('run_boom');
        };
      });
    },
  });
  assert.equal(runThrowRes.ok, false);
  assert.equal(runThrowRes.error, 'run_boom');

  // Missing optional methods on remoteTransport & stubKernel
  assert.equal((await ctrl.connectRemoteHost(12345)).reason, 'ERR_INVALID_PAIRING_CODE');
  assert.equal(ctrl.disconnectRemoteHost().reason, 'ERR_REMOTE_TRANSPORT_UNAVAILABLE');
  assert.equal(ctrl.selectSettingsTab('p', 't').reason, 'ERR_REMOTE_HOST_DISPOSED');
  assert.deepEqual(ctrl.listHostActions(), []);
  assert.equal(ctrl.invokeHostAction('p', 'a').reason, 'ERR_REMOTE_HOST_DISPOSED');
  assert.equal(ctrl.getHostLocale(), 'en');
  assert.equal(ctrl.setHostLocale('ko'), 'en');
  assert.equal(ctrl.getBridgeStatus().kernelOk, true);

  // Click Test Connection button when remoteTransport has no ping() -> hits ERR_REMOTE_TRANSPORT_UNAVAILABLE
  const testConnBtn = ctrl.drawerUi.shadowRoot.querySelector('[data-rah-bridge-test="1"]');
  assert.ok(testConnBtn);
  testConnBtn.click({ isTrusted: false });
  testConnBtn.click({ isTrusted: true });
  await new Promise((r) => setTimeout(r, 10));

  // Dispose controller and verify swappable bridge port + controller methods fail closed
  ctrl.dispose();
  ctrl.dispose(); // idempotent second dispose

  assert.equal(capturedHostBridge.setPortalClaim('c1', false).reason, 'ERR_REMOTE_HOST_DISPOSED');
  assert.equal((await capturedHostBridge.saveSettings('p', '{}')).reason, 'ERR_REMOTE_HOST_DISPOSED');
  assert.equal(capturedHostBridge.reportError('p', 'x').reason, 'ERR_REMOTE_HOST_DISPOSED');
  assert.equal((await capturedHostBridge.ping()).reason, 'ERR_REMOTE_HOST_DISPOSED');
  assert.equal((await capturedHostBridge.readConfigScope('p', 's')).reason, 'ERR_REMOTE_HOST_DISPOSED');
  assert.equal((await capturedHostBridge.writeConfigScope('p', 's', '{}')).reason, 'ERR_REMOTE_HOST_DISPOSED');
  const dispRef = await capturedHostBridge.refreshConfigScope('p', 's');
  assert.equal(dispRef.reason, 'ERR_REMOTE_HOST_DISPOSED');
  assert.equal(dispRef.diagnostic && dispRef.diagnostic.code, 'ERR_REMOTE_HOST_DISPOSED');
  assert.equal(dispRef.hostRefreshDiagnostic && dispRef.hostRefreshDiagnostic.code, 'ERR_REMOTE_HOST_DISPOSED');
  assert.equal((await capturedHostBridge.invokeConfigAction('p', 's', 'a', {})).reason, 'ERR_REMOTE_HOST_DISPOSED');
  assert.equal((await capturedHostBridge.listConfigBackups('p', 's')).reason, 'ERR_REMOTE_HOST_DISPOSED');
  assert.equal((await capturedHostBridge.restoreConfigBackup('p', 's', {})).reason, 'ERR_REMOTE_HOST_DISPOSED');
  const dispPort = await capturedHostBridge.resolveNetPort('p', 'api');
  assert.equal(dispPort.reason, 'ERR_REMOTE_HOST_DISPOSED');
  assert.equal(dispPort.diagnostic && dispPort.diagnostic.code, 'ERR_REMOTE_HOST_DISPOSED');
  const dispPorts = await capturedHostBridge.listNetPorts('p');
  assert.equal(dispPorts.reason, 'ERR_REMOTE_HOST_DISPOSED');
  assert.equal((await capturedHostBridge.netFetch('p', 'https://a.example.com')).reason, 'ERR_REMOTE_HOST_DISPOSED');
  assert.equal((await capturedHostBridge.secretsSet('p', 'k', 'v')).reason, 'ERR_REMOTE_HOST_DISPOSED');
  assert.equal((await capturedHostBridge.secretsGet('p', 'k')).reason, 'ERR_REMOTE_HOST_DISPOSED');
  assert.equal((await capturedHostBridge.secretsHas('p', 'k')).reason, 'ERR_REMOTE_HOST_DISPOSED');
  assert.equal((await capturedHostBridge.secretsDelete('p', 'k')).reason, 'ERR_REMOTE_HOST_DISPOSED');
  assert.equal((await capturedHostBridge.secretsList('p')).reason, 'ERR_REMOTE_HOST_DISPOSED');
  assert.equal(capturedHostBridge.getRemoteBridgeStatus().configured, false);

  assert.deepEqual(ctrl.listUserAllowedHttpsHosts('p'), []);
  assert.equal(ctrl.addUserAllowedHttpsHost('p', 'a.example.com').reason, 'ERR_REMOTE_HOST_DISPOSED');
  assert.equal(ctrl.removeUserAllowedHttpsHost('p', 'a.example.com').reason, 'ERR_REMOTE_HOST_DISPOSED');
});

test('BOOTSTRAP: drawer UI interactions (close, Escape, lang, net-consent approve/revoke, settings tab fail, bridge connect rejections, peer setOpen)', async () => {
  const { doc, win } = makeFakeDom();
  const baseKernel = createRendererKernel(doc, win);

  // Wrap frozen kernel to test failure branch on selectSettingsTab and disabled tab entry
  let failTabSelect = false;
  let includeDisabledTab = false;
  const selectTabCalls = [];
  const kernel = {
    ...baseKernel,
    selectSettingsTab(pid, tabId, token) {
      selectTabCalls.push([pid, tabId]);
      if (failTabSelect) return { ok: false, reason: 'ERR_TAB_FAIL' };
      return baseKernel.selectSettingsTab(pid, tabId, token);
    },
    listSettingsTabs(token) {
      const base = baseKernel.listSettingsTabs(token);
      if (!includeDisabledTab) return base;
      return [
        ...base,
        { pluginId: 'ui-interactive-addon', tabId: 'tab-ok', label: 'Tab OK', selectable: true },
        { pluginId: 'ui-interactive-addon', tabId: 'tab-disabled', label: 'Disabled Tab', selectable: false },
      ];
    },
  };

  let rejectConnect = false;
  const transportCalls = { pair: [], manual: [], disconnect: 0 };
  const customTransport = {
    getStatus: () => ({ configured: true, connected: false, baseUrl: 'https://host.example.com', lastError: null }),
    isConnected: () => false,
    async connectWithPairingCode(code) {
      transportCalls.pair.push(code);
      if (rejectConnect) throw new Error('pair_reject_boom');
      return { ok: false, reason: '' };
    },
    async connect(cfg) {
      transportCalls.manual.push(cfg);
      if (rejectConnect) throw new Error('manual_reject_boom');
      return { ok: false, reason: '' };
    },
    disconnect() {
      transportCalls.disconnect += 1;
      return { ok: true };
    },
    async ping() {
      return { ok: false, reason: 'ERR_PING' };
    },
  };

  const boot = await remoteBootstrapMod.bootRemoteWebHost({
    doc,
    win,
    profile: makeValidProfile(),
    kernel,
    remoteTransport: customTransport,
    packedAddons: [
      {
        pluginMeta: {
          schemaVersion: 3,
          pluginId: 'ui-interactive-addon',
          displayName: 'UI Interactive',
          version: '1.0.0',
          trustLevel: 'restricted',
          capabilities: ['renderer'],
          permissions: {
            net: { httpsHosts: [], userApprovedHttps: true },
          },
          uiSlots: [],
        },
        run(addonHost) {
          if (typeof addonHost.registerSettingsTab === 'function') {
            addonHost.registerSettingsTab({ id: 'tab-ok', label: 'Tab OK', render() {} });
          }
        },
      },
    ],
  });
  assert.equal(boot.ok, true);
  const ctrl = boot.controller;
  const sr = ctrl.drawerUi.shadowRoot;

  // Open drawer from an external opener to verify focus trap (Tab/Shift+Tab) and close focus restore
  const pillBtn = sr.querySelector('.rah-pill');
  const closeBtn = sr.querySelector('[aria-label="Close remote addon host panel"]');
  const externalOpener = doc.createElement('button');
  externalOpener.isConnected = true;
  doc.body.appendChild(externalOpener);
  externalOpener.focus();
  ctrl.drawerUi.setOpen(true);
  const drawerEl = sr.querySelector('#rah-drawer-panel');
  const focusables = drawerEl
    .querySelectorAll(
      'button:not([disabled]):not([hidden]), input:not([disabled]):not([hidden]), summary, a[href], [tabindex]:not([tabindex="-1"])'
    )
    .filter((el) => {
      let cur = el;
      while (cur && cur !== drawerEl) {
        if (cur.getAttribute && (cur.getAttribute('hidden') !== null || cur.getAttribute('aria-hidden') === 'true')) {
          return false;
        }
        cur = cur.parentNode;
      }
      return true;
    });
  assert.ok(focusables.length >= 2);
  let tabPrevented = 0;
  sr.activeElement = focusables[0];
  win.dispatchWinEvent({
    type: 'keydown',
    key: 'Tab',
    shiftKey: true,
    isTrusted: true,
    preventDefault() {
      tabPrevented += 1;
    },
  });
  assert.equal(tabPrevented, 1);
  assert.equal(doc.activeElement, focusables[focusables.length - 1]);

  sr.activeElement = focusables[focusables.length - 1];
  win.dispatchWinEvent({
    type: 'keydown',
    key: 'Tab',
    shiftKey: false,
    isTrusted: true,
    preventDefault() {
      tabPrevented += 1;
    },
  });
  assert.equal(tabPrevented, 2);
  assert.equal(doc.activeElement, focusables[0]);

  // Verify focused input value and caret selection survive live drawer re-render
  const draftNetInput = sr.querySelector('[data-rah-net-input="ui-interactive-addon"]');
  if (draftNetInput) {
    draftNetInput.value = 'https://draft.example.com';
    draftNetInput.selectionStart = 2;
    draftNetInput.selectionEnd = 8;
    sr.activeElement = draftNetInput;
    ctrl.drawerUi.render();
    const restoredNetInput = sr.querySelector('[data-rah-net-input="ui-interactive-addon"]');
    assert.equal(restoredNetInput.value, 'https://draft.example.com');
    assert.equal(restoredNetInput.selectionStart, 2);
    assert.equal(restoredNetInput.selectionEnd, 8);
  }
  sr.activeElement = null;

  // Escape closes drawer and restores focus to externalOpener
  win.dispatchWinEvent({ type: 'keydown', key: 'Escape', isTrusted: true });
  assert.equal(pillBtn.getAttribute('aria-expanded'), 'false');
  assert.ok(externalOpener.focusedCount >= 2);
  doc.activeElement = null;

  // Open drawer via pill click, test Escape keydown, open again and click closeBtn
  pillBtn.click({ isTrusted: false }); // ignored
  pillBtn.click({ isTrusted: true }); // opens
  assert.equal(pillBtn.getAttribute('aria-expanded'), 'true');
  win.dispatchWinEvent({ type: 'keydown', key: 'Escape', isTrusted: true });
  assert.equal(pillBtn.getAttribute('aria-expanded'), 'false');

  pillBtn.click({ isTrusted: true });
  closeBtn.click({ isTrusted: false }); // ignored
  closeBtn.click({ isTrusted: true }); // closes & focuses pillBtn
  assert.equal(pillBtn.getAttribute('aria-expanded'), 'false');
  assert.ok(pillBtn.focusedCount >= 2);

  // Language buttons (untrusted & trusted)
  const koBtn = sr.querySelector('[data-rah-lang="ko"]');
  const enBtn = sr.querySelector('[data-rah-lang="en"]');
  koBtn.click({ isTrusted: false });
  koBtn.click({ isTrusted: true });
  assert.equal(ctrl.getHostLocale(), 'ko');
  enBtn.click({ isTrusted: true });
  assert.equal(ctrl.getHostLocale(), 'en');
  assert.equal(ctrl.setHostLocale('ko'), 'ko');

  // Net consent UI: invalid host error display, valid host approve, then chip revoke
  const netInput = sr.querySelector('[data-rah-net-input="ui-interactive-addon"]');
  const netAddBtn = sr.querySelector('[data-rah-net-add="ui-interactive-addon"]');
  netInput.value = 'http://evil.local';
  netAddBtn.click({ isTrusted: false });
  netAddBtn.click({ isTrusted: true });
  const errEl = sr.querySelector('.rah-net-err');
  assert.equal(errEl.hasAttribute('hidden'), false);

  netInput.value = 'https://sidecar.example.com';
  netAddBtn.click({ isTrusted: true });
  assert.deepEqual(ctrl.listUserAllowedHttpsHosts('ui-interactive-addon'), ['sidecar.example.com']);

  const delChipBtn = sr.querySelector('[data-rah-net-remove-host="sidecar.example.com"]');
  assert.ok(delChipBtn);
  delChipBtn.click({ isTrusted: false });
  delChipBtn.click({ isTrusted: true });
  assert.deepEqual(ctrl.listUserAllowedHttpsHosts('ui-interactive-addon'), []);

  // Also test controller add/remove helpers
  assert.equal(ctrl.addUserAllowedHttpsHost('ui-interactive-addon', 'api2.example.com').ok, true);
  assert.equal(ctrl.removeUserAllowedHttpsHost('ui-interactive-addon', 'api2.example.com').ok, true);

  // Settings tab card click (fail branch + disabled selectable:false branch)
  includeDisabledTab = true;
  ctrl.drawerUi.render();
  const disabledCard = sr.querySelector('[data-settings-tab-id="tab-disabled"]');
  assert.ok(disabledCard);
  assert.equal(disabledCard.disabled, true);

  failTabSelect = true;
  const okCard = sr.querySelector('[data-settings-tab-id="tab-ok"]');
  assert.ok(okCard);
  okCard.click({ isTrusted: false });
  assert.equal(selectTabCalls.length, 0);
  okCard.click({ isTrusted: true });
  assert.equal(selectTabCalls.length, 1);
  assert.deepEqual(selectTabCalls[0], ['ui-interactive-addon', 'tab-ok']);
  failTabSelect = false;

  // Bridge pane: empty pairing input, pairing connect reject, manual connect reject, disconnect
  const pairInput = sr.querySelector('[data-rah-bridge-pairing-input="1"]');
  const pairBtn = sr.querySelector('[data-rah-bridge-connect="1"]');
  const manualUrl = sr.querySelector('[data-rah-bridge-url-input="1"]');
  const manualTok = sr.querySelector('[data-rah-bridge-token-input="1"]');
  const manualBtn = sr.querySelector('[data-rah-bridge-manual-connect="1"]');
  const bridgeErrEl = sr.querySelector('[data-rah-bridge-error="1"]');
  assert.ok(bridgeErrEl);

  pairInput.value = '';
  pairBtn.click({ isTrusted: true }); // localized ERR_INVALID_PAIRING_CODE (ko)
  assert.equal(transportCalls.pair.length, 0);
  assert.equal(bridgeErrEl.hasAttribute('hidden'), false);
  assert.equal(bridgeErrEl.textContent, '올바른 페어링 코드를 입력하세요.');

  rejectConnect = true;
  pairInput.value = 'ag-bridge-v1:abc';
  pairBtn.click({ isTrusted: true });
  await new Promise((r) => setTimeout(r, 15));
  assert.deepEqual(transportCalls.pair, ['ag-bridge-v1:abc']);
  assert.equal(pairBtn.disabled, false);
  assert.equal(bridgeErrEl.hasAttribute('hidden'), false);
  assert.equal(bridgeErrEl.textContent, 'pair_reject_boom');

  manualUrl.value = 'https://host.example.com';
  manualTok.value = 't'.repeat(40);
  manualBtn.click({ isTrusted: false });
  assert.equal(transportCalls.manual.length, 0);
  manualBtn.click({ isTrusted: true });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(transportCalls.manual.length, 1);
  assert.equal(transportCalls.manual[0].baseUrl, 'https://host.example.com');
  assert.equal(manualBtn.disabled, false);
  assert.equal(bridgeErrEl.hasAttribute('hidden'), false);
  assert.equal(bridgeErrEl.textContent, 'manual_reject_boom');

  rejectConnect = false;
  pairInput.value = 'ag-bridge-v1:abc';
  pairBtn.click({ isTrusted: true });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(transportCalls.pair.length, 2);
  assert.equal(pairBtn.disabled, false);

  const manualBtn2 = sr.querySelector('[data-rah-bridge-manual-connect="1"]');
  const manualUrl2 = sr.querySelector('[data-rah-bridge-url-input="1"]');
  const manualTok2 = sr.querySelector('[data-rah-bridge-token-input="1"]');
  manualUrl2.value = 'https://host.example.com';
  manualTok2.value = 't'.repeat(40);
  manualBtn2.click({ isTrusted: true });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(transportCalls.manual.length, 2);
  assert.equal(manualBtn2.disabled, false);

  const discBtn2 = sr.querySelector('[data-rah-bridge-disconnect="1"]');
  assert.ok(discBtn2);
  discBtn2.click({ isTrusted: false });
  assert.equal(transportCalls.disconnect, 0);
  discBtn2.click({ isTrusted: true });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(transportCalls.disconnect, 1);

  // Peer coexist host on same doc -> exercise attachPeerDrawerContributor.setOpen(true/false) & dispose
  const peerWin = {
    document: doc,
    location: win.location,
    localStorage: win.localStorage,
    addEventListener() {},
    removeEventListener() {},
  };
  const peerKernel = createRendererKernel(doc, peerWin);
  const peerBoot = await remoteBootstrapMod.bootRemoteWebHost({
    doc,
    win: peerWin,
    profile: makeValidProfile(),
    kernel: peerKernel,
    packedAddons: [
      {
        pluginMeta: {
          schemaVersion: 3,
          apiVersion: 3,
          pluginId: 'peer-addon-1',
          displayName: 'Peer Addon',
          version: '1.0.0',
          trustLevel: 'restricted',
          capabilities: ['renderer'],
          uiSlots: [],
        },
        run() {},
      },
    ],
  });
  assert.equal(peerBoot.ok, true);
  assert.equal(peerBoot.peerCoexist, true);
  assert.ok(peerBoot.controller && peerBoot.controller.drawerUi);
  ctrl.drawerUi.setOpen(true);
  assert.equal(sr.querySelector('#rah-drawer-panel').hasAttribute('hidden'), false);
  peerBoot.controller.drawerUi.setOpen(false);
  assert.equal(sr.querySelector('#rah-drawer-panel').hasAttribute('hidden'), true);

  peerBoot.controller.dispose();
  ctrl.dispose();
});

// ============================================================================
// 8. scripts/build-remote.js
// ============================================================================

test('BUILD-REMOTE: URL/connect normalization, AST security verifier, and CLI parser', () => {
  // normalizeUpdateBaseUrl
  assert.equal(buildRemoteMod.normalizeUpdateBaseUrl(null), null);
  assert.equal(buildRemoteMod.normalizeUpdateBaseUrl('https://cdn.example.com/dist///'), 'https://cdn.example.com/dist');
  assert.throws(() => buildRemoteMod.normalizeUpdateBaseUrl('not-a-url'), /ERR_INVALID_UPDATE_BASE_URL/);
  assert.throws(() => buildRemoteMod.normalizeUpdateBaseUrl('http://cdn.example.com'), /ERR_UPDATE_BASE_URL_MUST_BE_HTTPS/);
  assert.throws(() => buildRemoteMod.normalizeUpdateBaseUrl('https://u:p@cdn.example.com'), /ERR_UPDATE_BASE_URL_UNSAFE/);
  assert.throws(() => buildRemoteMod.normalizeUpdateBaseUrl('https://cdn.example.com/?a=1'), /ERR_UPDATE_BASE_URL_UNSAFE/);
  assert.throws(() => buildRemoteMod.normalizeUpdateBaseUrl('https://cdn.example.com/#frag'), /ERR_UPDATE_BASE_URL_UNSAFE/);

  // normalizeHostLibUrl
  assert.throws(() => buildRemoteMod.normalizeHostLibUrl('not-a-url'), /ERR_INVALID_HOST_LIB_URL/);
  assert.throws(() => buildRemoteMod.normalizeHostLibUrl('http://cdn.example.com/lib.js'), /ERR_HOST_LIB_URL_MUST_BE_HTTPS/);
  assert.throws(() => buildRemoteMod.normalizeHostLibUrl('https://u:p@cdn.example.com/lib.js'), /ERR_HOST_LIB_URL_UNSAFE/);
  assert.throws(() => buildRemoteMod.normalizeHostLibUrl('https://cdn.example.com/lib.js?x=1'), /ERR_HOST_LIB_URL_UNSAFE/);
  assert.throws(() => buildRemoteMod.normalizeHostLibUrl('https://cdn.example.com/lib.js#bad'), /ERR_HOST_LIB_URL_UNSAFE/);
  const shaA = 'a'.repeat(64);
  assert.equal(
    buildRemoteMod.normalizeHostLibUrl(`https://cdn.example.com/lib.js#sha256=${shaA}`),
    `https://cdn.example.com/lib.js#sha256=${shaA}`
  );

  // normalizeConnectHosts
  assert.deepEqual(buildRemoteMod.normalizeConnectHosts(['', '  ', 'API.Example.com', 'api.example.com']), ['api.example.com']);
  assert.throws(() => buildRemoteMod.normalizeConnectHosts(['bad host']), /ERR_INVALID_CONNECT_HOST/);
  assert.throws(() => buildRemoteMod.normalizeConnectHosts(['accounts.google.com']), /ERR_FORBIDDEN_CONNECT_HOST/);
  assert.throws(() => buildRemoteMod.normalizeConnectHosts(['my.local']), /ERR_FORBIDDEN_CONNECT_HOST/);

  // verifyRemoteBundleAst: syntax error & all forbidden patterns
  const parseErr = buildRemoteMod.verifyRemoteBundleAst('function ( {');
  assert.equal(parseErr.ok, false);
  assert.ok(parseErr.violations[0].startsWith('AST_PARSE_ERROR:'));

  const badSnippets = [
    ["import('./x.js');", 'FORBIDDEN_DYNAMIC_IMPORT'],
    ["Function('return 1');", 'FORBIDDEN_FUNCTION_CONSTRUCTOR'],
    ["new window.Function('return 1');", 'FORBIDDEN_NEW_FUNCTION'],
    ["new Worker('w.js');", 'FORBIDDEN_WORKER_CONSTRUCTOR:Worker'],
    ["new window.SharedWorker('sw.js');", 'FORBIDDEN_WORKER_CONSTRUCTOR:SharedWorker'],
    ['el[`innerHTML`] = "x";', 'FORBIDDEN_HTML_SINK:innerHTML'],
    ["Reflect.apply(window.eval, null, ['1']);", 'FORBIDDEN_REFLECT_APPLY_EVAL'],
    ["Reflect.construct(Function, ['1']);", 'FORBIDDEN_REFLECT_CONSTRUCT_FUNCTION'],
    ["document.createElement('script');", 'FORBIDDEN_SCRIPT_ELEMENT_CREATE'],
    ["document.createElementNS('http://www.w3.org/1999/xhtml', 'script');", 'FORBIDDEN_SCRIPT_ELEMENT_CREATE'],
    ['el.setAttribute(`onclick`, "1");', 'FORBIDDEN_INLINE_EVENT_ATTR'],
    ["el.setAttributeNS(null, 'onload', '1');", 'FORBIDDEN_INLINE_EVENT_ATTR'],
    ["trustedTypes.createPolicy('default', {});", 'FORBIDDEN_DEFAULT_TRUSTED_TYPES_POLICY'],
    ["setTimeout('alert(1)', 1);", 'FORBIDDEN_STRING_TIMER:setTimeout'],
    ["window.setInterval(`alert(1)`, 1);", 'FORBIDDEN_STRING_TIMER:setInterval'],
    ["window.eval('1');", 'FORBIDDEN_GLOBAL_CALL:eval'],
    ["window.Function('1');", 'FORBIDDEN_FUNCTION_CONSTRUCTOR'],
    ["require('node:fs');", 'FORBIDDEN_EXTERNAL_REQUIRE:node:fs'],
    ['require(dynVar);', 'FORBIDDEN_DYNAMIC_REQUIRE'],
    ['mod.createRequire();', 'FORBIDDEN_NODE_CAPABILITY:createRequire'],
    ['new DOMParser().parseFromString("a", "text/html");', 'FORBIDDEN_DOM_PARSER_SINK:parseFromString'],
  ];
  for (const [code, expected] of badSnippets) {
    const res = buildRemoteMod.verifyRemoteBundleAst(code);
    assert.equal(res.ok, false, `Expected violation for: ${code}`);
    assert.ok(res.violations.includes(expected), `Expected ${expected} in ${JSON.stringify(res.violations)}`);
  }

  // Safe code covering non-document write, non-eval Reflect.apply, non-worker new, static setAttribute
  // while dynamic setAttribute(attrVar, ...) fails closed for addons and is allowed only for host bundles
  const safeRes = buildRemoteMod.verifyRemoteBundleAst(
    'other.write("x"); Reflect.apply(other.fn, null, []); new Date(); el.setAttribute("data-safe", "1");'
  );
  assert.equal(safeRes.ok, true);
  const dynAttrAddonRes = buildRemoteMod.verifyRemoteBundleAst('el.setAttribute(attrVar, "1");');
  assert.equal(dynAttrAddonRes.ok, false);
  const dynAttrHostRes = buildRemoteMod.verifyRemoteBundleAst('el.setAttribute(attrVar, "1");', { isHostBundle: true });
  assert.equal(dynAttrHostRes.ok, true);

  // buildRemoteRuntimeBundleSource with packedAddons: null & closed shadow mode
  const closedBundle = buildRemoteMod.buildRemoteRuntimeBundleSource({
    packedAddons: null,
    drawerShadowMode: 'closed',
  });
  assert.ok(closedBundle.includes('"closed"'));

  // buildModularAddonUserscriptMetaHeader with minimal manifest fields
  const minMeta = buildRemoteMod.buildModularAddonUserscriptMetaHeader({
    manifest: { schemaVersion: 4, pluginId: 'min-p' },
    hostLibUrl: 'https://cdn.example.com/lib.js',
  });
  assert.ok(minMeta.includes('@version      1.0.0'));
  assert.ok(minMeta.includes('min-p'));

  // parseCliArgs covering every flag
  const parsedArgs = buildRemoteMod.parseCliArgs([
    '--build-addon-userscript',
    '--manifest', 'm.json',
    '--plugin-dir', 'pdir',
    '--host-lib-url', 'https://cdn.example.com/lib.js',
    '--host-lib-sha256', shaA,
    '--host-lib-file', 'lib.js',
    '--allow-unpinned-trusted',
    '--connect', 'api.example.com',
    '--grant-xhr',
    '--namespace', 'https://ns.example.com',
    '--check',
    '--no-addons',
    '--include-settings-snapshots',
    '--include-offline-config-bridge',
    '--allow-untrusted-dev',
    '--update-base-url', 'https://upd.example.com',
    '--out-dir', 'out',
    '--addons-dir', 'ad',
    '--plugins-root', 'pr',
    '--config-json', 'cfg.json',
    '--trust-policy', 'tp.json',
    '--remote-prefs', 'rp.json',
  ]);
  assert.equal(parsedArgs.buildAddonUserscript, true);
  assert.equal(parsedArgs.allowUnpinnedTrusted, true);
  assert.equal(parsedArgs.grantXhr, true);
  assert.equal(parsedArgs.check, true);
  assert.equal(parsedArgs.noAddons, true);
  assert.equal(parsedArgs.includeSettingsSnapshots, true);
  assert.equal(parsedArgs.includeOfflineConfigBridge, true);
  assert.equal(parsedArgs.strictTrustPolicy, false);
  assert.deepEqual(parsedArgs.connectHosts, ['api.example.com']);
  assert.equal(parsedArgs.namespace, 'https://ns.example.com');
});

test('BUILD-REMOTE: buildAddonUserscript error/trusted/v3 paths, syncRemoteDistInPlace pruning & EBUSY retry, and buildDistRemote AST failure', async (t) => {
  const tmpDir = makeTmpDir('extenra-build-remote-');
  const origWriteFileSync = fs.writeFileSync;
  const origReaddirSync = fs.readdirSync;
  try {
    // Missing args
    assert.throws(() => buildRemoteMod.buildAddonUserscript({}), /ERR_MANIFEST_PATH_REQUIRED/);
    assert.throws(() => buildRemoteMod.buildAddonUserscript({ manifestPath: 'x.json' }), /ERR_TARGET_DIR_REQUIRED/);

    const pluginDir = path.join(tmpDir, 'my-plugin');
    const outDir = path.join(tmpDir, 'out');
    fs.mkdirSync(pluginDir, { recursive: true });

    // Invalid manifest
    const badManifest = path.join(pluginDir, 'bad.json');
    fs.writeFileSync(badManifest, JSON.stringify({ schemaVersion: 4, pluginId: 'INVALID!!' }), 'utf8');
    assert.throws(
      () => buildRemoteMod.buildAddonUserscript({ manifestPath: badManifest, targetDir: outDir }),
      /ERR_INVALID_ADDON_MANIFEST/
    );

    // Non-renderer capability on profile permitting mainHook
    const hookOnlyManifest = path.join(pluginDir, 'hook-only.json');
    fs.writeFileSync(
      hookOnlyManifest,
      JSON.stringify({
        schemaVersion: 4,
        apiVersion: 3,
        pluginId: 'hook-only-p',
        displayName: 'Hook Only',
        version: '1.0.0',
        trustLevel: 'trusted',
        capabilities: ['mainHook'],
        entry: { mainHookScript: 'hook.js' },
        isolation: { noTranslate: true, i18nSelfManaged: false },
      }),
      'utf8'
    );
    assert.throws(
      () =>
        buildRemoteMod.buildAddonUserscript({
          manifestPath: hookOnlyManifest,
          targetDir: outDir,
          profile: { ...ANTIGRAVITY_REMOTE_WEB_PROFILE, supportedCapabilities: ['renderer', 'mainHook'] },
        }),
      /ERR_UNSUPPORTED_HOST_CAPABILITY/
    );

    // Directory junction escape outside pluginDir -> ERR_BUNDLE_SYMLINK_ESCAPE
    const outsideDir = path.join(tmpDir, 'outside-dir');
    fs.mkdirSync(outsideDir, { recursive: true });
    fs.writeFileSync(path.join(outsideDir, 'evil.js'), 'module.exports = function (addonHost) { addonHost.log("escaped"); };\n', 'utf8');
    const junctionPath = path.join(pluginDir, 'ext-link');
    let junctionCreated = false;
    let junctionErr = null;
    try {
      fs.symlinkSync(outsideDir, junctionPath, 'junction');
      junctionCreated = true;
    } catch (err) {
      junctionCreated = false;
      junctionErr = err;
    }
    await t.test('directory junction escape outside pluginDir is rejected', (sub) => {
      if (!junctionCreated) {
        if (junctionErr && (junctionErr.code === 'EPERM' || junctionErr.code === 'EACCES')) {
          sub.skip(`OS denied symlink/junction creation (${junctionErr.code})`);
          return;
        }
        throw junctionErr || new Error('Failed to create test junction');
      }
      const escManifest = path.join(pluginDir, 'escape.json');
      fs.writeFileSync(
        escManifest,
        JSON.stringify({
          schemaVersion: 4,
          apiVersion: 3,
          pluginId: 'escape-addon',
          displayName: 'Escape',
          version: '1.0.0',
          capabilities: ['renderer'],
          entry: { rendererBundle: { rootDir: 'ext-link', entryFile: 'evil.js', format: 'cjs' } },
          isolation: { noTranslate: true, i18nSelfManaged: false },
        }),
        'utf8'
      );
      assert.throws(
        () => buildRemoteMod.buildAddonUserscript({ manifestPath: escManifest, pluginDir, targetDir: outDir }),
        /ERR_BUNDLE_SYMLINK_ESCAPE/
      );
      assert.equal(fs.existsSync(path.join(outDir, 'escape-addon.user.js')), false);
    });

    // Valid trusted v4 addon with allowUnpinnedTrusted: true, permissions.net, permissions.dom, settingsBridge
    fs.mkdirSync(path.join(pluginDir, 'src'), { recursive: true });
    const rendererPath = path.join(pluginDir, 'src', 'index.js');
    fs.writeFileSync(rendererPath, 'module.exports = function (addonHost) { addonHost.log("trusted-v4"); };\n', 'utf8');
    const v3Manifest = path.join(pluginDir, 'v4-trusted.json');
    fs.writeFileSync(
      v3Manifest,
      JSON.stringify({
        schemaVersion: 4,
        pluginId: 'trusted-v3-addon',
        displayName: 'Trusted V3',
        version: '2.0.0',
        trustLevel: 'trusted',
        capabilities: ['renderer'],
        entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' } },
        settingsBridge: { fileName: 'trusted-v3.json', maxBytes: 4096 },
        permissions: {
          ui: { toasts: true, statusItems: true },
          storage: { namespace: 'tv3', maxBytes: 4096 },
          events: { emit: ['ev1'] },
          services: { provide: [{ name: 'trusted-v3-addon.ping' }] },
          net: { httpsHosts: ['api.example.com'], localLoopback: [18080], userApprovedHttps: true },
          dom: { anchors: ['status-bar'], documentTransform: true },
        },
      }),
      'utf8'
    );
    const built = buildRemoteMod.buildAddonUserscript({
      manifestPath: v3Manifest,
      pluginDir,
      targetDir: outDir,
      allowUnpinnedTrusted: true,
      connectHosts: ['api.example.com'],
      grantXhr: true,
    });
    assert.equal(built.ok, true);
    assert.equal(built.buildManifest.trustPinned, true);
    assert.equal(built.buildManifest.hasSettingsBridge, true);
    const builtSrc = fs.readFileSync(built.userscriptPath, 'utf8');
    assert.ok(builtSrc.includes('GM_xmlhttpRequest'));
    assert.ok(builtSrc.includes('userApprovedHttps'));

    // syncRemoteDistInPlace: stale files + stale nested dirs + EBUSY retry + non-retryable throw + unreadable dir catch
    const syncDir = path.join(tmpDir, 'sync-test');
    fs.mkdirSync(path.join(syncDir, 'stale-sub'), { recursive: true });
    fs.writeFileSync(path.join(syncDir, 'stale.txt'), 'old', 'utf8');
    fs.writeFileSync(path.join(syncDir, 'stale-sub', 'old.js'), 'old', 'utf8');

    let ebusyOnce = true;
    const origRenameSync = fs.renameSync;
    try {
      fs.renameSync = function patchedRename(srcP, dstP) {
        if (ebusyOnce && String(dstP).endsWith('fresh.js')) {
          ebusyOnce = false;
          const err = new Error('EBUSY mock');
          err.code = 'EBUSY';
          throw err;
        }
        return origRenameSync.call(fs, srcP, dstP);
      };
      buildRemoteMod.syncRemoteDistInPlace(syncDir, { 'fresh.js': 'var x = 1;\n' });
    } finally {
      fs.renameSync = origRenameSync;
    }
    assert.equal(ebusyOnce, false);
    assert.equal(fs.existsSync(path.join(syncDir, 'fresh.js')), true);
    assert.equal(fs.existsSync(path.join(syncDir, 'stale.txt')), false);
    assert.equal(fs.existsSync(path.join(syncDir, 'stale-sub')), false);

    // Non-retryable writeFileSync error propagates immediately
    try {
      fs.writeFileSync = function patchedWriteFail() {
        const err = new Error('ENOSPC mock');
        err.code = 'ENOSPC';
        throw err;
      };
      assert.throws(
        () => buildRemoteMod.syncRemoteDistInPlace(syncDir, { 'fail.js': 'var y = 2;\n' }),
        /ENOSPC mock/
      );
    } finally {
      fs.writeFileSync = origWriteFileSync;
    }

    // Persistent EBUSY exhausts all 4 attempts and throws lastErr
    try {
      fs.writeFileSync = function patchedWriteBusyForever() {
        const err = new Error('EBUSY persistent');
        err.code = 'EBUSY';
        throw err;
      };
      assert.throws(
        () => buildRemoteMod.syncRemoteDistInPlace(syncDir, { 'busy.js': 'var z = 3;\n' }),
        /EBUSY persistent/
      );
    } finally {
      fs.writeFileSync = origWriteFileSync;
    }

    // pruneStale non-ENOENT readdirSync throw propagates fail-closed
    try {
      fs.readdirSync = function patchedReaddir(p, opts) {
        if (String(p) === syncDir) {
          throw new Error('readdir_boom');
        }
        return origReaddirSync.call(fs, p, opts);
      };
      assert.throws(
        () => buildRemoteMod.syncRemoteDistInPlace(syncDir, { 'fresh2.js': 'var a = 1;\n' }),
        /readdir_boom/
      );
    } finally {
      fs.readdirSync = origReaddirSync;
    }
    assert.equal(fs.existsSync(path.join(syncDir, 'fresh2.js')), true);

    // buildDistRemote with an addon containing AST violation -> REMOTE_RUNTIME_AST_VIOLATIONS
    const badAddonsDir = path.join(tmpDir, 'bad-addons');
    const badPluginsRoot = path.join(tmpDir, 'bad-plugins');
    fs.mkdirSync(badAddonsDir, { recursive: true });
    fs.mkdirSync(path.join(badPluginsRoot, 'evil-ast', 'src'), { recursive: true });
    fs.writeFileSync(path.join(badPluginsRoot, 'evil-ast', 'src', 'index.js'), 'eval("1");\n', 'utf8');
    fs.writeFileSync(
      path.join(badAddonsDir, 'evil-ast.json'),
      JSON.stringify({
        schemaVersion: 4,
        apiVersion: 3,
        pluginId: 'evil-ast',
        displayName: 'Evil AST',
        version: '1.0.0',
        trustLevel: 'restricted',
        capabilities: ['renderer'],
        entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' } },
        isolation: { noTranslate: true, i18nSelfManaged: false },
      }),
      'utf8'
    );
    assert.throws(
      () =>
        buildRemoteMod.buildDistRemote({
          targetDir: path.join(tmpDir, 'dist-bad'),
          noAddons: false,
          addonsDir: badAddonsDir,
          pluginsRootDir: badPluginsRoot,
          configJsonPath: null,
          trustPolicyPath: null,
          remotePrefsPath: null,
          strictTrustPolicy: false,
        }),
      /PACKED_ADDON_AST_VIOLATIONS|REMOTE_RUNTIME_AST_VIOLATIONS/
    );
  } finally {
    fs.writeFileSync = origWriteFileSync;
    fs.readdirSync = origReaddirSync;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// ============================================================================
// 9. Second-Pass Gap Closure Across All 8 Remote Web Modules
// ============================================================================

test('GAP-PASS: lan-server bindHost 0.0.0.0 auto-advertise & addon-collector prefs/skip-mainHook/untrusted/settings-snapshot', async () => {
  const tmpDir = makeTmpDir('extenra-gap1-');
  let srv = null;
  try {
    // 1. lan-server bindHost '0.0.0.0' without advertiseHost hits pickLanIpv4Address()
    const distDir = path.join(tmpDir, 'dist');
    fs.mkdirSync(distDir, { recursive: true });
    fs.writeFileSync(path.join(distDir, 'app.user.js'), '// ==UserScript==\nconsole.log(1);\n', 'utf8');
    srv = await lanServer.startRemoteLanServer({ distDir, bindHost: '0.0.0.0', port: 0, ttlSec: 30 });
    assert.equal(srv.ok, true);
    assert.ok(typeof srv.advertiseHost === 'string' && srv.advertiseHost.length > 0);
    await srv.close('done');
    srv = null;

    // 2. addon-collector: remotePrefs disabled, dual-cap mainHook skip, untrusted rejected, settings snapshot packed
    const addonsDir = path.join(tmpDir, 'addons');
    const pluginsRoot = path.join(tmpDir, 'plugins');
    const settingsDir = path.join(tmpDir, 'data');
    fs.mkdirSync(addonsDir, { recursive: true });
    fs.mkdirSync(settingsDir, { recursive: true });
    fs.mkdirSync(path.join(pluginsRoot, 'pref-off', 'src'), { recursive: true });
    fs.mkdirSync(path.join(pluginsRoot, 'dual-trusted', 'src'), { recursive: true });
    fs.mkdirSync(path.join(pluginsRoot, 'unapproved-trusted', 'src'), { recursive: true });

    const prefScript = path.join(pluginsRoot, 'pref-off', 'src', 'index.js');
    fs.writeFileSync(prefScript, 'module.exports = function (addonHost) { addonHost.log("pref"); };\n', 'utf8');
    const dualScript = path.join(pluginsRoot, 'dual-trusted', 'src', 'index.js');
    const dualSrc = 'module.exports = function (addonHost) { addonHost.log("dual"); };\n';
    fs.writeFileSync(dualScript, dualSrc, 'utf8');
    fs.writeFileSync(path.join(pluginsRoot, 'dual-trusted', 'hook.js'), 'module.exports = () => {};\n', 'utf8');
    const unappScript = path.join(pluginsRoot, 'unapproved-trusted', 'src', 'index.js');
    fs.writeFileSync(unappScript, 'module.exports = function (addonHost) { addonHost.log("unapp"); };\n', 'utf8');

    const stdBundleSpec = { rootDir: 'src', entryFile: 'index.js', format: 'cjs' };
    const { snapshotRendererBundleInMemory } = require('../../src/runtime/shared/renderer-bundle-snapshot');
    const dualBundleSha = snapshotRendererBundleInMemory(
      path.join(pluginsRoot, 'dual-trusted'),
      stdBundleSpec,
      { mainHookScript: 'hook.js' }
    ).bundleSha256;

    fs.writeFileSync(
      path.join(addonsDir, 'pref-off.json'),
      JSON.stringify({
        schemaVersion: 4,
        apiVersion: 3,
        pluginId: 'pref-off',
        displayName: 'Pref Off',
        version: '1.0.0',
        trustLevel: 'restricted',
        capabilities: ['renderer'],
        entry: { rendererBundle: stdBundleSpec },
        isolation: { noTranslate: true, i18nSelfManaged: false },
      }),
      'utf8'
    );
    fs.writeFileSync(
      path.join(addonsDir, 'dual-trusted.json'),
      JSON.stringify({
        schemaVersion: 4,
        apiVersion: 3,
        pluginId: 'dual-trusted',
        displayName: 'Dual Trusted',
        version: '1.0.0',
        trustLevel: 'trusted',
        capabilities: ['renderer', 'mainHook'],
        entry: { rendererBundle: stdBundleSpec, mainHookScript: 'hook.js' },
        settingsBridge: { fileName: 'dual-settings.json', maxBytes: 4096 },
        isolation: { noTranslate: true, i18nSelfManaged: false },
      }),
      'utf8'
    );
    fs.writeFileSync(
      path.join(addonsDir, 'unapproved-trusted.json'),
      JSON.stringify({
        schemaVersion: 4,
        apiVersion: 3,
        pluginId: 'unapproved-trusted',
        displayName: 'Unapproved Trusted',
        version: '1.0.0',
        trustLevel: 'trusted',
        capabilities: ['renderer'],
        entry: { rendererBundle: stdBundleSpec },
        isolation: { noTranslate: true, i18nSelfManaged: false },
      }),
      'utf8'
    );

    const trustPolicyPath = path.join(tmpDir, 'trust-policy.json');
    fs.writeFileSync(
      trustPolicyPath,
      JSON.stringify({
        schemaVersion: 2,
        approved: {
          'dual-trusted': { rendererMode: 'bundle', rendererBundleSha256: dualBundleSha },
        },
      }),
      'utf8'
    );
    const remotePrefsPath = path.join(tmpDir, 'remote-preferences.json');
    fs.writeFileSync(
      remotePrefsPath,
      JSON.stringify({ schemaVersion: 1, addons: { 'pref-off': { enabled: false } } }),
      'utf8'
    );
    fs.writeFileSync(path.join(settingsDir, 'dual-settings.json'), JSON.stringify({ theme: 'dark' }), 'utf8');

    const res = addonCollector.collectRemoteWebAddons({
      profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
      addonsDir,
      pluginsRootDir: pluginsRoot,
      configJsonPath: null,
      trustPolicyPath,
      remotePrefsPath,
      settingsDataDir: settingsDir,
      strictTrustPolicy: true,
      includeSettingsSnapshots: true,
    });
    assert.equal(res.ok, true);
    assert.equal(res.addons.length, 1);
    assert.equal(res.addons[0].pluginMeta.pluginId, 'dual-trusted');
    assert.deepEqual(res.addons[0].initialSettingsSnapshot.data, { theme: 'dark' });
    assert.deepEqual(res.skippedMainHookPlugins, ['dual-trusted']);
    assert.ok(res.disabled.some((d) => d.pluginId === 'pref-off' && d.reason === 'DISABLED_BY_REMOTE_PREFERENCES'));
    assert.ok(res.rejected.some((r) => r.pluginId === 'unapproved-trusted'));
  } finally {
    if (srv) await srv.close('cleanup');
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('GAP-PASS: transport direct ping state update & GM_deleteValue; bridge URL/settings/secrets/redirect/size edges', async () => {
  const validToken = 'd'.repeat(48);

  // Transport: GM sync WITH GM_deleteValue + direct ping() without overrideCreds updating hostVersion/buildSha8/activePlugins
  const gmMap = new Map();
  let delCalled = false;
  const tGmDel = remoteTransportMod.createRemoteHostTransport({
    win: {
      GM_getValue: (k, d) => (gmMap.has(k) ? gmMap.get(k) : d),
      GM_setValue: (k, v) => gmMap.set(k, v),
      GM_deleteValue: (k) => {
        delCalled = true;
        gmMap.delete(k);
      },
    },
    fetchFn: async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ ok: true, hostVersion: '3.3.9', buildSha8: 'deadbeef', activePlugins: ['a', 'b'] }),
    }),
  });
  assert.equal((await tGmDel.connect({ baseUrl: 'http://127.0.0.1:19384', token: validToken })).ok, true);
  const directPing = await tGmDel.ping();
  assert.equal(directPing.ok, true);
  assert.equal(tGmDel.getStatus().hostVersion, '3.3.9');
  assert.equal(tGmDel.getStatus().buildSha8, 'deadbeef');
  assert.deepEqual(tGmDel.getStatus().activePlugins, ['a', 'b']);
  tGmDel.disconnect();
  assert.equal(delCalled, true);

  // Stored config with non-string token
  const tBadTok = remoteTransportMod.createRemoteHostTransport({
    storage: {
      getItem: () => JSON.stringify({ baseUrl: 'https://x.example.com', token: 99999 }),
      setItem() {},
    },
  });
  assert.equal(tBadTok.getStatus().configured, false);

  // Bridge: parseUserAllowedHttpsHostInput error branches, saveSettings size & parse error, secretsGet allowRead:false, netFetch redirect & response size & remote secretHeaders
  let remoteNetCalled = false;
  let xhrRedirectUrl = 'https://evil.example.com/pwn';
  let xhrBodyText = 'ok';
  const b = remoteBridgeMod.createRemoteHostBridge({
    netTransport(opts) {
      opts.onload({
        status: 200,
        statusText: 'OK',
        finalUrl: xhrRedirectUrl,
        responseText: xhrBodyText,
      });
    },
  });

  // parseUserAllowedHttpsHostInput
  assert.equal(b.addUserAllowedHttpsHost('p-1', 'https://[invalid').reason, 'ERR_NET_INVALID_URL');
  assert.equal(b.addUserAllowedHttpsHost('p-1', 'https://u:p@api.example.com').reason, 'ERR_NET_CREDENTIALS_IN_URL_FORBIDDEN');
  assert.equal(b.addUserAllowedHttpsHost('p-1', 'https://api.example.com:8443').reason, 'ERR_NET_NON_STANDARD_HTTPS_PORT_FORBIDDEN');
  assert.equal(b.addUserAllowedHttpsHost('p-1', 'bad host/path').reason, 'ERR_NET_HOST_FORBIDDEN');

  // saveSettings raw size overflow & invalid JSON
  b.bindSettingsPlugin('p-1', { maxBytes: 1024 });
  assert.equal((await b.port.saveSettings('p-1', `{"a":"${'x'.repeat(1200)}"}`)).reason, 'ERR_SETTINGS_FILE_TOO_LARGE');
  assert.equal((await b.port.saveSettings('p-1', '{not-json')).reason, 'ERR_SETTINGS_INVALID_JSON');

  // secretsGet with allowRead:false + secretsSet updating existing key
  b.bindSecretsPlugin('p-noread', { maxKeys: 2, maxBytes: 1024, allowRead: false });
  assert.equal((await b.port.secretsSet('p-noread', 'K1', 'v1')).ok, true);
  assert.equal((await b.port.secretsSet('p-noread', 'K1', 'v2')).ok, true); // updates existing key (line 858 continue)
  assert.equal((await b.port.secretsGet('p-noread', 'K1')).reason, 'ERR_SECRETS_READ_NOT_ALLOWED');

  // netFetch with zero effective httpsHosts (userApprovedHttps true vs false)
  b.bindNetPlugin('p-user-only', { httpsHosts: [], userApprovedHttps: true });
  assert.equal((await b.port.netFetch('p-user-only', 'https://api.example.com/a')).reason, 'ERR_NET_USER_HTTPS_HOST_NOT_APPROVED');
  b.bindNetPlugin('p-empty-net', { httpsHosts: [], userApprovedHttps: false });
  assert.equal((await b.port.netFetch('p-empty-net', 'https://api.example.com/a')).reason, 'ERR_NET_NOT_DECLARED');

  // netFetch forbidden redirect, allowed redirect, and response too large
  b.bindNetPlugin('p-redir', { httpsHosts: ['api.example.com'] });
  const rForb = await b.port.netFetch('p-redir', 'https://api.example.com/start');
  assert.equal(rForb.ok, false);
  assert.ok(rForb.reason.startsWith('ERR_NET_REDIRECT_FORBIDDEN:'));

  xhrRedirectUrl = 'https://api.example.com/final';
  xhrBodyText = 'z'.repeat(2048);
  const rLarge = await b.port.netFetch('p-redir', 'https://api.example.com/start', { maxResponseBytes: 1024 });
  assert.equal(rLarge.reason, 'ERR_NET_RESPONSE_TOO_LARGE');

  xhrBodyText = 'small';
  const rOk = await b.port.netFetch('p-redir', 'https://api.example.com/start', { maxResponseBytes: 1024 });
  assert.equal(rOk.ok, true);
  assert.equal(rOk.url, 'https://api.example.com/final');

  // netFetch with secretHeaders delegating to connected remoteTransport (requires explicit bindSecretsPlugin)
  const bRemSec = remoteBridgeMod.createRemoteHostBridge({
    netBindings: { 'p-rs': { httpsHosts: ['api.example.com'] } },
    remoteTransport: {
      isConnected: () => true,
      async netFetch() {
        remoteNetCalled = true;
        return { ok: true, status: 200, bodyText: 'proxied' };
      },
    },
  });
  const deniedWithoutSecrets = await bRemSec.port.netFetch('p-rs', 'https://api.example.com/x', {
    secretHeaders: { Authorization: { secretKey: 'K1', prefix: 'Bearer ' } },
  });
  assert.equal(deniedWithoutSecrets.ok, false);
  assert.equal(deniedWithoutSecrets.reason, 'ERR_SECRETS_NOT_DECLARED');
  assert.equal(remoteNetCalled, false);

  bRemSec.bindSecretsPlugin('p-rs', { maxKeys: 10, maxBytes: 4096 });
  const remRes = await bRemSec.port.netFetch('p-rs', 'https://api.example.com/x', {
    secretHeaders: { Authorization: { secretKey: 'K1', prefix: 'Bearer ' } },
  });
  assert.equal(remRes.ok, true);
  assert.equal(remoteNetCalled, true);
});

test('GAP-PASS: bootstrap disallowed origin, webcrypto unavailable, active controller methods, persisted settings, peer closeSharedDrawer, and Test Connection ping', async () => {
  // 1. Disallowed origin catch
  const { doc: dBad, win: wBad } = makeFakeDom({ href: 'https://evil.example.org/app' });
  const badOrigin = await remoteBootstrapMod.bootRemoteWebHost({
    doc: dBad,
    win: wBad,
    profile: makeValidProfile(),
    kernel: createRendererKernel(dBad, wBad),
  });
  assert.equal(badOrigin.ok, false);
  assert.equal(badOrigin.reason, 'ERR_ORIGIN_NOT_ALLOWED');

  // 2. WebCrypto unavailable throws ERR_WEBCRYPTO_UNAVAILABLE
  const origCryptoDesc = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  const { doc: dCry, win: wCry } = makeFakeDom();
  try {
    Object.defineProperty(globalThis, 'crypto', { value: undefined, configurable: true, writable: true });
    const bootPath = require.resolve('../../src/adapters/remote-web/remote-bootstrap');
    delete require.cache[bootPath];
    const { bootRemoteWebHost: bootRemoteNoCrypto } = require(bootPath);
    try {
      await assert.rejects(
        () =>
          bootRemoteNoCrypto({
            doc: dCry,
            win: wCry,
            profile: makeValidProfile(),
            kernel: createRendererKernel(dCry, wCry),
          }),
        /ERR_WEBCRYPTO_UNAVAILABLE/
      );
    } finally {
      delete require.cache[bootPath];
    }
  } finally {
    if (origCryptoDesc) Object.defineProperty(globalThis, 'crypto', origCryptoDesc);
  }

  // 3. Active controller methods, persisted settings hydration, selectable/failing settings tab, hostActions, Test Connection ping, and peer closeSharedDrawer
  const { doc, win, storageMap } = makeFakeDom();
  storageMap.set(
    'remote-addon-host:test-remote-web:settings:trusted-persisted',
    JSON.stringify({ status: 'ok', data: { persisted: true }, revision: 3 })
  );
  const baseKernel = createRendererKernel(doc, win);
  let failSelect = true;
  let hostActionInvoked = 0;
  const wrappedKernel = {
    ...baseKernel,
    listSettingsTabs: () => [
      { pluginId: 'trusted-persisted', tabId: 'tab-1', label: 'Tab 1', selectable: true },
    ],
    selectSettingsTab: () => (failSelect ? { ok: false, reason: 'ERR_FAIL' } : { ok: true }),
    listHostActions: () => [
      { pluginId: 'trusted-persisted', actionId: 'act-run', label: 'Run', runnable: true },
      { pluginId: 'trusted-persisted', actionId: 'act-off', label: 'Off', runnable: false },
    ],
    invokeHostAction: () => {
      hostActionInvoked += 1;
      return { ok: true };
    },
  };

  let pingCalled = 0;
  let runCalled = false;
  let capturedInitSettings = null;
  const boot = await remoteBootstrapMod.bootRemoteWebHost({
    doc,
    win,
    profile: makeValidProfile(),
    kernel: wrappedKernel,
    remoteTransport: {
      getStatus: () => ({ configured: true, connected: false, baseUrl: 'https://h.example.com', lastError: null }),
      isConnected: () => false,
      async ping() {
        pingCalled += 1;
        return { ok: true };
      },
      async connectWithPairingCode() {
        throw 'non_error_pair_fail';
      },
      async connect() {
        throw 'non_error_manual_fail';
      },
      disconnect: () => ({ ok: true }),
    },
    packedAddons: [
      {
        pluginMeta: {
          schemaVersion: 4,
          apiVersion: 3,
          pluginId: 'trusted-persisted',
          displayName: 'Trusted Persisted',
          version: '1.0.0',
          trustLevel: 'trusted',
          hasSettingsBridge: true,
          capabilities: ['renderer'],
          uiSlots: [],
        },
        settingsSpec: { fileName: 'tp.json', maxBytes: 4096 },
        entryKey: 'index.js',
        registerModules(defineJs) {
          defineJs('index.js', (module) => {
            module.exports = (handle) => {
              runCalled = true;
              capturedInitSettings =
                handle && handle.settingsBridge && typeof handle.settingsBridge.getSettings === 'function'
                  ? handle.settingsBridge.getSettings()
                  : null;
            };
          });
        },
      },
    ],
  });
  assert.equal(boot.ok, true);
  const ctrl = boot.controller;
  assert.equal(runCalled, true);
  assert.ok(capturedInitSettings && capturedInitSettings.data);
  assert.equal(capturedInitSettings.status, 'ok');
  assert.deepEqual(capturedInitSettings.data, { persisted: true });
  assert.equal(capturedInitSettings.revision, 3);
  assert.equal(capturedInitSettings.reason, null);
  assert.equal(capturedInitSettings.persistence, 'localStorage');

  // Active controller methods (lines 1981, 1985, 1991)
  assert.equal(ctrl.selectSettingsTab('trusted-persisted', 'tab-1').ok, false);
  assert.equal(ctrl.listHostActions().length, 2);
  assert.equal(ctrl.invokeHostAction('trusted-persisted', 'act-run').ok, true);
  assert.equal(hostActionInvoked, 1);

  const sr = ctrl.drawerUi.shadowRoot;
  // Click failing settings tab (hits lines 916-917 onSelectedFail)
  const tabCard = sr.querySelector('[data-settings-tab-id="tab-1"]');
  assert.ok(tabCard);
  tabCard.click({ isTrusted: true });

  // Click host action button (untrusted & trusted) and verify runnable:false button is disabled
  const runActBtn = sr.querySelector('[data-host-action-id="act-run"]');
  const offActBtn = sr.querySelector('[data-host-action-id="act-off"]');
  assert.equal(offActBtn.disabled, true);
  runActBtn.click({ isTrusted: false });
  runActBtn.click({ isTrusted: true });
  assert.equal(hostActionInvoked, 2);

  // Click Test Connection button -> invokes ping() (lines 1798-1800)
  const testBtn = sr.querySelector('[data-rah-bridge-test="1"]');
  testBtn.click({ isTrusted: true });
  // Also click drawer tab with isTrusted: false (line 1257)
  const firstTabBtn = sr.querySelector('.rah-tab');
  firstTabBtn.click({ isTrusted: false });
  firstTabBtn.click({ isTrusted: true });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(pingCalled, 1);

  // Peer coexist with selectable settings tab -> clicking peer tab triggers closeSharedDrawer (lines 1456-1463)
  const peerWin = {
    document: doc,
    location: win.location,
    localStorage: win.localStorage,
    addEventListener() {},
    removeEventListener() {},
  };
  const peerBase = createRendererKernel(doc, peerWin);
  const peerKernel = {
    ...peerBase,
    listSettingsTabs: () => [{ pluginId: 'peer-tab-addon', tabId: 'peer-t1', label: 'Peer T1', selectable: true }],
    selectSettingsTab: () => ({ ok: true }),
  };
  const peerBoot = await remoteBootstrapMod.bootRemoteWebHost({
    doc,
    win: peerWin,
    profile: makeValidProfile(),
    kernel: peerKernel,
    packedAddons: [
      {
        pluginMeta: {
          schemaVersion: 4,
          apiVersion: 3,
          pluginId: 'peer-tab-addon',
          displayName: 'Peer Tab Addon',
          version: '1.0.0',
          trustLevel: 'restricted',
          capabilities: ['renderer'],
          uiSlots: [],
        },
        entryKey: 'index.js',
        registerModules(defineJs) {
          defineJs('index.js', (module) => {
            module.exports = () => {};
          });
        },
      },
    ],
  });
  assert.equal(peerBoot.ok, true);
  assert.ok(peerBoot.controller && peerBoot.controller.drawerUi);
  ctrl.drawerUi.setOpen(true);
  const drawerHostEl = doc.getElementById('remote-addon-host-drawer-root');
  const peerTabCard =
    sr.querySelector('[data-settings-tab-id="peer-t1"]') ||
    (drawerHostEl && drawerHostEl.querySelector('[data-settings-tab-id="peer-t1"]'));
  assert.ok(peerTabCard);
  peerTabCard.click({ isTrusted: true });
  assert.equal(sr.querySelector('#rah-drawer-panel').hasAttribute('hidden'), true);

  peerBoot.controller.dispose();
  ctrl.dispose();
});

test('GAP-PASS: build-remote hostLibSha256/File, trustPolicyPath, window.document.write AST, packed buildDistRemote, and CLI main()', () => {
  const tmpDir = makeTmpDir('extenra-build-gap-');
  try {
    // 1. normalizeHostLibUrl with hostLibSha256 & hostLibFile & mismatches
    const libFile = path.join(tmpDir, 'host.lib.js');
    fs.writeFileSync(libFile, 'console.log("hostlib");\n', 'utf8');
    const fileSha = sha256Hex(fs.readFileSync(libFile));
    const wrongSha = 'f'.repeat(64);

    assert.throws(
      () => buildRemoteMod.normalizeHostLibUrl('https://cdn.example.com/lib.js', ANTIGRAVITY_REMOTE_WEB_PROFILE, { hostLibSha256: 'bad' }),
      /ERR_INVALID_HOST_LIB_SHA256/
    );
    assert.throws(
      () => buildRemoteMod.normalizeHostLibUrl('https://cdn.example.com/lib.js', ANTIGRAVITY_REMOTE_WEB_PROFILE, { hostLibFile: path.join(tmpDir, 'nope.js') }),
      /ERR_HOST_LIB_FILE_NOT_FOUND/
    );
    assert.throws(
      () => buildRemoteMod.normalizeHostLibUrl('https://cdn.example.com/lib.js', ANTIGRAVITY_REMOTE_WEB_PROFILE, { hostLibSha256: wrongSha, hostLibFile: libFile }),
      /ERR_HOST_LIB_SHA256_MISMATCH/
    );
    assert.throws(
      () => buildRemoteMod.normalizeHostLibUrl(`https://cdn.example.com/lib.js#sha256=${wrongSha}`, ANTIGRAVITY_REMOTE_WEB_PROFILE, { hostLibSha256: fileSha }),
      /ERR_HOST_LIB_SHA256_MISMATCH/
    );
    const pinnedUrl = buildRemoteMod.normalizeHostLibUrl('https://cdn.example.com/lib.js', ANTIGRAVITY_REMOTE_WEB_PROFILE, {
      hostLibSha256: fileSha,
      hostLibFile: libFile,
    });
    assert.equal(pinnedUrl, `https://cdn.example.com/lib.js#sha256=${fileSha}`);

    // 2. buildModularAddonUserscriptMetaHeader with updateBaseUrl
    const withUpd = buildRemoteMod.buildModularAddonUserscriptMetaHeader({
      manifest: { schemaVersion: 4, pluginId: 'upd-p', displayName: 'Upd', version: '1.0.0' },
      hostLibUrl: 'https://cdn.example.com/lib.js',
      updateBaseUrl: 'https://upd.example.com/rel/',
    });
    assert.ok(withUpd.includes('@updateURL    https://upd.example.com/rel/upd-p.meta.js'));
    assert.ok(withUpd.includes('@downloadURL  https://upd.example.com/rel/upd-p.user.js'));

    // 3. verifyRemoteBundleAst window.document.write
    const docWriteRes = buildRemoteMod.verifyRemoteBundleAst('window.document.write("<h1>x</h1>");');
    assert.equal(docWriteRes.ok, false);
    assert.ok(docWriteRes.violations.includes('FORBIDDEN_DOCUMENT_SINK:document.write'));

    // 4. buildAddonUserscript with trustPolicyPath (invalid policy, unpinned mismatch, approved, and AST violation)
    const pluginDir = path.join(tmpDir, 'p-trust');
    const outDir = path.join(tmpDir, 'out-trust');
    fs.mkdirSync(path.join(pluginDir, 'src'), { recursive: true });
    const goodSrc = 'module.exports = function (addonHost) { addonHost.log("approved"); };\n';
    fs.writeFileSync(path.join(pluginDir, 'src', 'index.js'), goodSrc, 'utf8');
    const stdBundle = { rootDir: 'src', entryFile: 'index.js', format: 'cjs' };
    const { snapshotRendererBundleInMemory } = require('../../src/runtime/shared/renderer-bundle-snapshot');
    const goodBundleSha = snapshotRendererBundleInMemory(pluginDir, stdBundle).bundleSha256;
    const manifestPath = path.join(pluginDir, 'manifest.json');
    fs.writeFileSync(
      manifestPath,
      JSON.stringify({
        schemaVersion: 4,
        apiVersion: 3,
        pluginId: 'p-trust',
        displayName: 'P Trust',
        version: '1.0.0',
        trustLevel: 'trusted',
        capabilities: ['renderer'],
        entry: { rendererBundle: stdBundle },
        isolation: { noTranslate: true, i18nSelfManaged: false },
      }),
      'utf8'
    );

    const badPolicy = path.join(tmpDir, 'bad-policy.json');
    fs.writeFileSync(badPolicy, '{corrupt', 'utf8');
    assert.throws(
      () => buildRemoteMod.buildAddonUserscript({ manifestPath, pluginDir, targetDir: outDir, trustPolicyPath: badPolicy }),
      /ERR_ADDON_TRUST_NOT_APPROVED/
    );

    const wrongPolicy = path.join(tmpDir, 'wrong-policy.json');
    fs.writeFileSync(
      wrongPolicy,
      JSON.stringify({ schemaVersion: 2, approved: { 'p-trust': { rendererMode: 'bundle', rendererBundleSha256: wrongSha } } }),
      'utf8'
    );
    assert.throws(
      () => buildRemoteMod.buildAddonUserscript({ manifestPath, pluginDir, targetDir: outDir, trustPolicyPath: wrongPolicy }),
      /ERR_ADDON_TRUST_NOT_APPROVED:p-trust:/
    );

    const okPolicy = path.join(tmpDir, 'ok-policy.json');
    fs.writeFileSync(
      okPolicy,
      JSON.stringify({ schemaVersion: 2, approved: { 'p-trust': { rendererMode: 'bundle', rendererBundleSha256: goodBundleSha } } }),
      'utf8'
    );
    const approvedBuilt = buildRemoteMod.buildAddonUserscript({
      manifestPath,
      pluginDir,
      targetDir: outDir,
      trustPolicyPath: okPolicy,
      updateBaseUrl: 'https://upd.example.com',
    });
    assert.equal(approvedBuilt.ok, true);
    assert.equal(approvedBuilt.buildManifest.trustPinned, true);

    // AST violation in buildAddonUserscript
    const badAstDir = path.join(tmpDir, 'p-bad-ast');
    fs.mkdirSync(path.join(badAstDir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(badAstDir, 'src', 'index.js'), 'eval("boom");\n', 'utf8');
    const badAstManifest = path.join(badAstDir, 'manifest.json');
    fs.writeFileSync(
      badAstManifest,
      JSON.stringify({
        schemaVersion: 4,
        apiVersion: 3,
        pluginId: 'p-bad-ast',
        displayName: 'Bad AST',
        version: '1.0.0',
        trustLevel: 'restricted',
        capabilities: ['renderer'],
        entry: { rendererBundle: stdBundle },
        isolation: { noTranslate: true, i18nSelfManaged: false },
      }),
      'utf8'
    );
    assert.throws(
      () => buildRemoteMod.buildAddonUserscript({ manifestPath: badAstManifest, pluginDir: badAstDir, targetDir: outDir }),
      /PACKED_ADDON_AST_VIOLATIONS|MODULAR_ADDON_USERSCRIPT_AST_VIOLATIONS/
    );

    // 5. buildDistRemote packed mode with 1 valid addon + 1 rejected addon
    const packAddons = path.join(tmpDir, 'pack-addons');
    const packPlugins = path.join(tmpDir, 'pack-plugins');
    fs.mkdirSync(packAddons, { recursive: true });
    fs.mkdirSync(path.join(packPlugins, 'good-one', 'src'), { recursive: true });
    fs.writeFileSync(path.join(packPlugins, 'good-one', 'src', 'index.js'), 'module.exports = function (addonHost) { addonHost.log("hi"); };\n', 'utf8');
    fs.writeFileSync(
      path.join(packAddons, 'good-one.json'),
      JSON.stringify({
        schemaVersion: 4,
        apiVersion: 3,
        pluginId: 'good-one',
        displayName: 'Good One',
        version: '1.0.0',
        trustLevel: 'restricted',
        capabilities: ['renderer'],
        entry: { rendererBundle: stdBundle },
        isolation: { noTranslate: true, i18nSelfManaged: false },
      }),
      'utf8'
    );
    fs.writeFileSync(path.join(packAddons, 'bad-one.json'), JSON.stringify({ schemaVersion: 2, pluginId: 'BAD!!' }), 'utf8');
    const packedDist = buildRemoteMod.buildDistRemote({
      targetDir: path.join(tmpDir, 'dist-packed'),
      noAddons: false,
      addonsDir: packAddons,
      pluginsRootDir: packPlugins,
      configJsonPath: null,
      trustPolicyPath: null,
      remotePrefsPath: null,
      strictTrustPolicy: false,
    });
    assert.equal(packedDist.ok, true);
    assert.equal(packedDist.buildManifest.addonCount, 1);
    assert.equal(packedDist.buildManifest.rejectedCount, 1);

    // 6. CLI main() invocations via child Node process (covered by Node V8 coverage!)
    const scriptPath = path.resolve(__dirname, '../../scripts/build-remote.js');
    const cliAddonOut = path.join(tmpDir, 'cli-addon-out');
    const cliDistOut = path.join(tmpDir, 'cli-dist-out');

    const checkAddonJson = JSON.parse(
      execFileSync(
        process.execPath,
        [scriptPath, '--build-addon-userscript', '--check', '--manifest', manifestPath, '--plugin-dir', pluginDir, '--trust-policy', okPolicy],
        { encoding: 'utf8' }
      )
    );
    assert.equal(checkAddonJson.ok, true);
    assert.equal(checkAddonJson.mode, 'check');

    const buildAddonJson = JSON.parse(
      execFileSync(
        process.execPath,
        [scriptPath, '--build-addon-userscript', '--manifest', manifestPath, '--plugin-dir', pluginDir, '--trust-policy', okPolicy, '--out-dir', cliAddonOut],
        { encoding: 'utf8' }
      )
    );
    assert.equal(buildAddonJson.ok, true);
    assert.equal(buildAddonJson.mode, 'build');

    const buildDistJson = JSON.parse(
      execFileSync(process.execPath, [scriptPath, '--no-addons', '--out-dir', cliDistOut], { encoding: 'utf8' })
    );
    assert.equal(buildDistJson.ok, true);
    assert.equal(buildDistJson.mode, 'build');

    const checkDistJson = JSON.parse(
      execFileSync(process.execPath, [scriptPath, '--no-addons', '--check', '--out-dir', cliDistOut], { encoding: 'utf8' })
    );
    assert.equal(checkDistJson.ok, true);
    assert.equal(checkDistJson.comparedCommittedManifest, true);

    // Drift detection branch in CLI --check
    const mfPath = path.join(cliDistOut, 'build-manifest.json');
    const drifted = JSON.parse(fs.readFileSync(mfPath, 'utf8'));
    drifted.buildSha256 = '0'.repeat(64);
    fs.writeFileSync(mfPath, JSON.stringify(drifted, null, 2), 'utf8');
    let driftFailed = false;
    try {
      execFileSync(process.execPath, [scriptPath, '--no-addons', '--check', '--out-dir', cliDistOut], { encoding: 'utf8', stdio: 'pipe' });
    } catch (err) {
      driftFailed = err.status === 1 && String(err.stderr || '').includes('REMOTE_BUILD_DRIFT_DETECTED');
    }
    assert.equal(driftFailed, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
