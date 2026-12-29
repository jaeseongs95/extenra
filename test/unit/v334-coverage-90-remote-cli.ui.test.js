'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const { assert, createRemoteHostTransport, bootRemoteWebHost, createRendererKernel } = require('./v334-coverage-90-remote-cli.helpers');
veridgerKind('UI');

test('TC-COV90-RC04: remote-bootstrap drawer bridge connect/manual-connect/disconnect UI and error paths', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UI-0051', async () => {
  function makeMockEl(tag) {
    const attrs = new Map();
    const listeners = new Map();
    const childNodes = [];
    let textVal = '';
    const el = {
      nodeType: 1,
      tagName: String(tag || 'div').toUpperCase(),
      className: '',
      type: '',
      value: '',
      disabled: false,
      hidden: false,
      isConnected: true,
      style: {},
      parentNode: null,
      childNodes,
      get firstChild() { return childNodes[0] || null; },
      get textContent() { return childNodes.length === 0 ? textVal : textVal + childNodes.map((c) => c.textContent || '').join(''); },
      set textContent(v) { textVal = String(v == null ? '' : v); childNodes.length = 0; },
      setAttribute(k, v) { attrs.set(k, String(v)); if (k === 'class') el.className = String(v); if (k === 'value') el.value = String(v); },
      getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
      hasAttribute(k) { return attrs.has(k); },
      removeAttribute(k) { attrs.delete(k); },
      appendChild(c) { c.parentNode = el; childNodes.push(c); return c; },
      removeChild(c) { const i = childNodes.indexOf(c); if (i >= 0) { childNodes.splice(i, 1); c.parentNode = null; } return c; },
      addEventListener(t, fn) { if (!listeners.has(t)) listeners.set(t, new Set()); listeners.get(t).add(fn); },
      removeEventListener(t, fn) { if (listeners.has(t)) listeners.get(t).delete(fn); },
      dispatchEvent(ev) { const s = listeners.get(ev && ev.type); if (s) for (const fn of Array.from(s)) fn(ev); },
      attachShadow(init) { const mode = init && init.mode === 'closed' ? 'closed' : 'open'; const sr = makeMockEl('shadow-root'); sr.mode = mode; el.shadowRoot = mode === 'open' ? sr : null; return sr; },
      querySelectorAll(sel) {
        const out = [];
        const attrM = /^\[([^=\]]+)(?:="([^"]*)")?\]$/.exec(sel);
        const matchNode = (c) => {
          if (!c || c.nodeType !== 1) return false;
          if (sel.startsWith('#')) return c.getAttribute && c.getAttribute('id') === sel.slice(1);
          if (sel.startsWith('.')) return String((c.getAttribute && c.getAttribute('class')) || c.className || '').split(/\s+/).includes(sel.slice(1));
          if (attrM) {
            const v = c.getAttribute && c.getAttribute(attrM[1]);
            return v !== null && (attrM[2] === undefined || v === attrM[2]);
          }
          return String(c.tagName || '').toLowerCase() === sel.toLowerCase();
        };
        const walk = (n) => {
          for (const c of n.childNodes || []) {
            if (matchNode(c)) out.push(c);
            walk(c);
          }
        };
        walk(el);
        return out;
      },
      querySelector(sel) {
        return el.querySelectorAll(sel)[0] || null;
      },
    };
    return el;
  }

  const docListeners = new Map();
  const doc = {
    documentElement: makeMockEl('html'),
    head: makeMockEl('head'),
    body: makeMockEl('body'),
    createElement: (t) => makeMockEl(t),
    createTextNode: (t) => ({ nodeType: 3, textContent: String(t || '') }),
    getElementById: (id) => doc.body.querySelector(`#${id}`),
    querySelector: (s) => doc.body.querySelector(s),
    querySelectorAll: (s) => doc.body.querySelectorAll(s),
    addEventListener(t, fn) {
      if (!docListeners.has(t)) docListeners.set(t, new Set());
      docListeners.get(t).add(fn);
    },
    removeEventListener(t, fn) {
      if (docListeners.has(t)) docListeners.get(t).delete(fn);
    },
  };
  doc.documentElement.appendChild(doc.head);
  doc.documentElement.appendChild(doc.body);

  let mode = 'ok';
  let connected = false;
  let fetchCalls = 0;
  const fakeFetch = async () => {
    fetchCalls += 1;
    if (mode === 'ok') {
      connected = true;
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ ok: true, hostVersion: '3.3.4', buildSha8: '3c90b890', activePlugins: [] }),
      };
    }
    if (mode === 'fail') {
      return { ok: false, status: 401, text: async () => JSON.stringify({ ok: false, reason: 'ERR_UNAUTHORIZED' }) };
    }
    throw new Error('NET_DOWN');
  };
  const winListeners = new Map();
  const win = {
    document: doc,
    location: { href: 'https://antigravity.google.com/', origin: 'https://antigravity.google.com', protocol: 'https:', hostname: 'antigravity.google.com' },
    innerWidth: 1280,
    innerHeight: 800,
    addEventListener(t, fn) {
      if (!winListeners.has(t)) winListeners.set(t, new Set());
      winListeners.get(t).add(fn);
    },
    removeEventListener(t, fn) {
      if (winListeners.has(t)) winListeners.get(t).delete(fn);
    },
    crypto: globalThis.crypto,
    fetch: fakeFetch,
  };

  const remoteTransport = createRemoteHostTransport({ win, fetchFn: fakeFetch });
  const boot = await bootRemoteWebHost({
    doc,
    win,
    kernel: createRendererKernel(doc, win),
    profile: {
      id: 'antigravity-remote-web',
      allowedOrigins: ['https://antigravity.google.com'],
      allowedUrlProtocols: ['https:'],
      allowedUrlHosts: ['antigravity.google.com'],
      uiAnchors: {},
      uiSurfaces: {},
    },
    packedAddons: [],
    remoteTransport,
  });
  assert.equal(boot.ok, true);

  // Open drawer by clicking the real launcher pill in #remote-addon-host-drawer-root shadowRoot
  const drawerHost = doc.getElementById('remote-addon-host-drawer-root');
  assert.ok(drawerHost);
  assert.equal(drawerHost.shadowRoot, null);
  const sr = boot.controller.drawerUi.shadowRoot;
  assert.ok(sr);

  const drawerPanel = sr.querySelector('#rah-drawer-panel');
  const pillBtn = sr.querySelector('.rah-pill');
  assert.ok(drawerPanel);
  assert.ok(pillBtn);
  assert.equal(pillBtn.getAttribute('aria-expanded'), 'false');
  assert.equal(drawerPanel.hasAttribute('hidden'), true);
  pillBtn.dispatchEvent({ type: 'click', isTrusted: true });
  assert.equal(pillBtn.getAttribute('aria-expanded'), 'true');
  assert.equal(drawerPanel.hasAttribute('hidden'), false);

  // Switch to the Host Bridge tab and verify pane visibility transition
  const bridgeTab = sr.querySelectorAll('[role="tab"]').find((tab) => tab.textContent === 'Host Bridge');
  const bridgePane = sr.querySelector('[data-rah-pane="bridge"]');
  assert.ok(bridgeTab);
  assert.ok(bridgePane);
  assert.equal(bridgePane.hasAttribute('hidden'), true);
  bridgeTab.dispatchEvent({ type: 'click', isTrusted: true });
  assert.equal(bridgeTab.getAttribute('aria-selected'), 'true');
  assert.equal(bridgePane.hasAttribute('hidden'), false);

  const initialStatus = sr.querySelector('[data-rah-bridge-status]');
  assert.ok(initialStatus);
  assert.equal(initialStatus.getAttribute('data-rah-bridge-status'), 'disconnected');
  assert.equal(connected, false);

  // Pairing code flow: untrusted ignored -> empty rejected -> invalid format -> network throw -> valid ok
  const pairInput = sr.querySelector('[data-rah-bridge-pairing-input="1"]');
  const connectBtn = sr.querySelector('[data-rah-bridge-connect="1"]');
  const errEl = sr.querySelector('[data-rah-bridge-error="1"]');
  assert.ok(pairInput);
  assert.ok(connectBtn);
  assert.ok(errEl);
  assert.equal(errEl.hasAttribute('hidden'), true);

  connectBtn.dispatchEvent({ type: 'click', isTrusted: false });
  assert.equal(errEl.hasAttribute('hidden'), true);
  assert.equal(fetchCalls, 0);

  pairInput.value = '';
  connectBtn.dispatchEvent({ type: 'click', isTrusted: true });
  assert.equal(errEl.hasAttribute('hidden'), false);
  assert.equal(errEl.textContent, 'Enter a valid pairing code.');

  mode = 'fail';
  pairInput.value = 'agb1.invalid';
  connectBtn.dispatchEvent({ type: 'click', isTrusted: true });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(sr.querySelector('[data-rah-bridge-error="1"]').hasAttribute('hidden'), false);
  assert.equal(sr.querySelector('[data-rah-bridge-error="1"]').textContent, 'Enter a valid pairing code.');
  assert.equal(connected, false);

  const sampleHexA = 'a'.repeat(64);
  const validPair = 'ag-bridge-v1:' + Buffer.from(JSON.stringify({ v: 1, url: 'http://127.0.0.1:19384', token: sampleHexA })).toString('base64url');
  mode = 'throw';
  const pairInputThrow = sr.querySelector('[data-rah-bridge-pairing-input="1"]');
  const connectBtnThrow = sr.querySelector('[data-rah-bridge-connect="1"]');
  assert.ok(pairInputThrow);
  assert.ok(connectBtnThrow);
  pairInputThrow.value = validPair;
  connectBtnThrow.dispatchEvent({ type: 'click', isTrusted: true });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(connected, false);
  assert.equal(remoteTransport.isConnected(), false);
  assert.equal(sr.querySelector('[data-rah-bridge-status]').getAttribute('data-rah-bridge-status'), 'disconnected');
  assert.equal(sr.querySelector('[data-rah-bridge-error="1"]').hasAttribute('hidden'), false);

  mode = 'ok';
  const pairInputOk = sr.querySelector('[data-rah-bridge-pairing-input="1"]');
  const connectBtnOk = sr.querySelector('[data-rah-bridge-connect="1"]');
  assert.ok(pairInputOk);
  assert.ok(connectBtnOk);
  pairInputOk.value = validPair;
  connectBtnOk.dispatchEvent({ type: 'click', isTrusted: true });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(connected, true);
  assert.equal(remoteTransport.isConnected(), true);
  assert.equal(sr.querySelector('[data-rah-bridge-status]').getAttribute('data-rah-bridge-status'), 'connected');
  assert.equal(sr.querySelector('[data-rah-bridge-error="1"]').hasAttribute('hidden'), true);

  // Manual URL & auth-key flow: untrusted ignored -> 401 fail -> network throw -> valid ok
  const sampleHexB = 'b'.repeat(64);
  const urlInput = sr.querySelector('[data-rah-bridge-url-input="1"]');
  const tokInput = sr.querySelector('[data-rah-bridge-token-input="1"]');
  const manualBtn = sr.querySelector('[data-rah-bridge-manual-connect="1"]');
  assert.ok(urlInput);
  assert.ok(tokInput);
  assert.ok(manualBtn);

  const callsBeforeUntrusted = fetchCalls;
  manualBtn.dispatchEvent({ type: 'click', isTrusted: false });
  assert.equal(fetchCalls, callsBeforeUntrusted);

  urlInput.value = 'http://127.0.0.1:19384';
  tokInput.value = sampleHexB;
  mode = 'fail';
  manualBtn.dispatchEvent({ type: 'click', isTrusted: true });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(sr.querySelector('[data-rah-bridge-error="1"]').hasAttribute('hidden'), false);

  const urlInputThrow = sr.querySelector('[data-rah-bridge-url-input="1"]');
  const tokInputThrow = sr.querySelector('[data-rah-bridge-token-input="1"]');
  const manualBtnThrow = sr.querySelector('[data-rah-bridge-manual-connect="1"]');
  assert.ok(urlInputThrow);
  assert.ok(tokInputThrow);
  assert.ok(manualBtnThrow);
  urlInputThrow.value = 'http://127.0.0.1:19384';
  tokInputThrow.value = sampleHexB;
  mode = 'throw';
  manualBtnThrow.dispatchEvent({ type: 'click', isTrusted: true });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(sr.querySelector('[data-rah-bridge-error="1"]').hasAttribute('hidden'), false);

  const urlInputOk = sr.querySelector('[data-rah-bridge-url-input="1"]');
  const tokInputOk = sr.querySelector('[data-rah-bridge-token-input="1"]');
  const manualBtnOk = sr.querySelector('[data-rah-bridge-manual-connect="1"]');
  assert.ok(urlInputOk);
  assert.ok(tokInputOk);
  assert.ok(manualBtnOk);
  urlInputOk.value = 'http://127.0.0.1:19384';
  tokInputOk.value = sampleHexB;
  mode = 'ok';
  manualBtnOk.dispatchEvent({ type: 'click', isTrusted: true });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(remoteTransport.isConnected(), true);
  assert.equal(sr.querySelector('[data-rah-bridge-status]').getAttribute('data-rah-bridge-status'), 'connected');
  assert.equal(sr.querySelector('[data-rah-bridge-error="1"]').hasAttribute('hidden'), true);

  // Test Connection and Disconnect controls
  const testBtn = sr.querySelector('[data-rah-bridge-test="1"]');
  assert.ok(testBtn);
  const callsBeforePing = fetchCalls;
  testBtn.dispatchEvent({ type: 'click', isTrusted: true });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(fetchCalls, callsBeforePing + 1);
  assert.equal(remoteTransport.isConnected(), true);

  const discBtn = sr.querySelector('[data-rah-bridge-disconnect="1"]');
  assert.ok(discBtn);
  discBtn.dispatchEvent({ type: 'click', isTrusted: true });
  assert.equal(remoteTransport.isConnected(), false);
  assert.equal(sr.querySelector('[data-rah-bridge-status]').getAttribute('data-rah-bridge-status'), 'disconnected');
  assert.equal(sr.querySelector('[data-rah-bridge-disconnect="1"]'), null);
  assert.equal(connected, true);
  boot.controller.dispose();
}));
