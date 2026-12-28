'use strict';

const assert = require('node:assert/strict');

const fs = require('node:fs');

const os = require('node:os');

const path = require('node:path');

const crypto = require('node:crypto');

const { execFileSync } = require('node:child_process');

const { CI_ELECTRON_FLAGS } = require('./electron-flags.cjs');

const { ANTIGRAVITY_REMOTE_WEB_PROFILE } = require('../../src/profiles/antigravity-remote-web');

const { buildDistRemote, buildAddonUserscript } = require('../../scripts/build-remote');

const { snapshotRendererBundleInMemory } = require('../../src/runtime/shared/renderer-bundle-snapshot');

let ELECTRON_BIN = null;

try {
  ELECTRON_BIN = require('electron');
} catch (_err) {
  ELECTRON_BIN = null;
}

function sha256(str) {
  return crypto.createHash('sha256').update(str, 'utf8').digest('hex');
}

const CLICK_SHADOW_TRUSTED_HELPER = `
async function ensureInputReady(win) {
  try { win.setOpacity(0); } catch (opErr) { console.warn('[e2e-setOpacity]', opErr && opErr.message ? opErr.message : opErr); }
  win.showInactive();
  win.webContents.focus();
  await new Promise((r) => setTimeout(r, 120));
  await win.webContents.executeJavaScript(
    'new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))'
  );
}

async function ensureCdp(win) {
  if (!win.webContents.debugger.isAttached()) {
    win.webContents.debugger.attach('1.3');
  }
  await win.webContents.debugger.sendCommand('DOM.enable');
}

function findNodeByIdAttr(node, targetId) {
  if (!node) return null;
  const attrs = Array.isArray(node.attributes) ? node.attributes : [];
  for (let i = 0; i < attrs.length; i += 2) {
    if (attrs[i] === 'id' && attrs[i + 1] === targetId) return node;
  }
  for (const ch of node.children || []) {
    const found = findNodeByIdAttr(ch, targetId);
    if (found) return found;
  }
  for (const sr of node.shadowRoots || []) {
    const found = findNodeByIdAttr(sr, targetId);
    if (found) return found;
  }
  return null;
}

async function evalInClosedDrawerShadow(win, fnSource, argValues = []) {
  await ensureCdp(win);
  const { root } = await win.webContents.debugger.sendCommand('DOM.getDocument', { depth: -1, pierce: true });
  const hostNode = findNodeByIdAttr(root, 'remote-addon-host-drawer-root');
  if (!hostNode || !Array.isArray(hostNode.shadowRoots) || hostNode.shadowRoots.length === 0) {
    return null;
  }
  const srNode = hostNode.shadowRoots[0];
  const { object } = await win.webContents.debugger.sendCommand('DOM.resolveNode', { backendNodeId: srNode.backendNodeId });
  const { result, exceptionDetails } = await win.webContents.debugger.sendCommand('Runtime.callFunctionOn', {
    objectId: object.objectId,
    functionDeclaration: fnSource,
    arguments: argValues.map((v) => ({ value: v })),
    returnByValue: true,
    awaitPromise: true,
  });
  if (exceptionDetails) {
    throw new Error('evalInClosedDrawerShadow failed: ' + JSON.stringify(exceptionDetails));
  }
  return result ? result.value : null;
}

async function clickShadowTrusted(win, _worldId, selector, index = 0) {
  let rect = null;
  const deadline = Date.now() + 1500;
  while (Date.now() < deadline) {
    rect = await evalInClosedDrawerShadow(
      win,
      \`function(sel, idx) {
        let els = Array.from(this.querySelectorAll(sel));
        if (els.length <= idx && this.host) {
          els = Array.from(this.host.querySelectorAll(sel));
        }
        const el = els[idx];
        if (!el) return null;
        if (typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'center', inline: 'center' });
        const r = el.getBoundingClientRect();
        return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), width: r.width, height: r.height };
      }\`,
      [selector, Number(index)]
    );
    if (rect && rect.width > 0 && rect.height > 0) break;
    await new Promise((r) => setTimeout(r, 40));
  }
  if (!rect || rect.width <= 0 || rect.height <= 0) {
    throw new Error('clickShadowTrusted target not visible: ' + selector + '[' + index + '] -> ' + JSON.stringify(rect));
  }
  win.webContents.focus();
  win.webContents.sendInputEvent({ type: 'mouseMove', x: rect.x, y: rect.y });
  win.webContents.sendInputEvent({ type: 'mouseDown', x: rect.x, y: rect.y, button: 'left', clickCount: 1 });
  win.webContents.sendInputEvent({ type: 'mouseUp', x: rect.x, y: rect.y, button: 'left', clickCount: 1 });
  await new Promise((r) => setTimeout(r, 90));
  await win.webContents.executeJavaScript(
    'new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))'
  );
  return rect;
}
`;

module.exports = {
  assert,
  fs,
  os,
  path,
  crypto,
  execFileSync,
  CI_ELECTRON_FLAGS,
  ANTIGRAVITY_REMOTE_WEB_PROFILE,
  buildDistRemote,
  buildAddonUserscript,
  snapshotRendererBundleInMemory,
  ELECTRON_BIN,
  sha256,
  CLICK_SHADOW_TRUSTED_HELPER,
};
