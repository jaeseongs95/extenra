'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createUpdateManager } = require('../../src/runtime/main/update-manager');
const { createMainHookRunner } = require('../../src/runtime/main/main-hook-runner');
const { validateSafeCssText } = require('../../src/runtime/renderer/style-manager');
const { verifyRemoteBundleAst } = require('../../scripts/build-remote');
const {
  acquireExclusiveLockDetailed,
  acquireExclusiveLockDetailedAsync,
  releaseExclusiveLock,
  releaseExclusiveLockAsync,
  getLockDiagnostics,
} = require('../../src/adapters/fs-lock-atomic');
const { createRendererKernel } = require('../../src/runtime/renderer/kernel');
const { ANTIGRAVITY_HOST_PROFILE } = require('../../src/profiles/antigravity');
const { ANTIGRAVITY_REMOTE_WEB_PROFILE } = require('../../src/profiles/antigravity-remote-web');
const { buildHostLoaderScriptSource } = require('../../src/adapters/electron/host-loader-builder');
const { packRuntimeRelease } = require('../../scripts/pack-runtime-release');
const {
  MOUNTED_PLUGINS_ATTR,
  registerAddon,
  bootRemoteWebHost,
} = require('../../src/adapters/remote-web/remote-bootstrap');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
veridgerKind('UNIT');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const BUILD_RUNTIME_SCRIPT = path.join(REPO_ROOT, 'scripts', 'build-runtime.js');

function makeTempDir(prefix = 'extenra-v605-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeCodedError(code, message) {
  const err = new Error(message || code);
  err.code = code;
  return err;
}

function makeDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function withPatchedProps(target, patchMap, fn) {
  const saved = new Map();
  for (const [key, val] of Object.entries(patchMap)) {
    saved.set(key, Object.getOwnPropertyDescriptor(target, key));
    Object.defineProperty(target, key, {
      value: val,
      configurable: true,
      writable: true,
      enumerable: true,
    });
  }
  const restore = () => {
    for (const [key, desc] of saved.entries()) {
      if (desc) Object.defineProperty(target, key, desc);
      else delete target[key];
    }
  };
  let result;
  try {
    result = fn();
  } catch (err) {
    restore();
    throw err;
  }
  if (result && typeof result.then === 'function') {
    return result.finally(restore);
  }
  restore();
  return result;
}

function loadFreshModule(relPath) {
  const full = require.resolve(relPath);
  const saved = require.cache[full];
  delete require.cache[full];
  try {
    return require(full);
  } finally {
    if (saved) require.cache[full] = saved;
    else delete require.cache[full];
  }
}

function makeMemoryStorage() {
  const map = new Map();
  return {
    getItem(k) {
      return map.has(k) ? map.get(k) : null;
    },
    setItem(k, v) {
      map.set(String(k), String(v));
    },
    removeItem(k) {
      map.delete(String(k));
    },
  };
}

function makeFakeDom() {
  const byId = new Map();
  const winListeners = new Map();

  function makeEl(tagName, namespaceURI = null) {
    const attrs = new Map();
    const listeners = new Map();
    const children = [];
    const el = {
      tagName: namespaceURI ? String(tagName || '') : String(tagName || '').toUpperCase(),
      namespaceURI,
      nodeType: tagName === '#shadow-root' ? 11 : 1,
      style: {
        setProperty(k, v) {
          this[k] = v;
        },
        removeProperty(k) {
          delete this[k];
        },
      },
      className: '',
      textContent: '',
      value: '',
      hidden: false,
      disabled: false,
      open: false,
      isConnected: true,
      parentNode: null,
      parentElement: null,
      nextSibling: null,
      children,
      childNodes: children,
      shadowRoot: null,
      get attributes() {
        return Array.from(attrs.entries()).map(([name, value]) => ({ name, value }));
      },
      setAttribute(k, v) {
        const key = String(k);
        const val = String(v);
        if (key === 'id') {
          const prev = attrs.get('id');
          if (prev && byId.get(prev) === el) byId.delete(prev);
          attrs.set('id', val);
          byId.set(val, el);
          return;
        }
        if (key === 'class') el.className = val;
        if (key === 'hidden') el.hidden = true;
        if (key === 'disabled') el.disabled = true;
        if (key === 'open') el.open = true;
        attrs.set(key, val);
      },
      getAttribute(k) {
        const key = String(k);
        return attrs.has(key) ? attrs.get(key) : null;
      },
      hasAttribute(k) {
        return attrs.has(String(k));
      },
      removeAttribute(k) {
        const key = String(k);
        if (key === 'id') {
          const prev = attrs.get('id');
          if (prev && byId.get(prev) === el) byId.delete(prev);
        }
        if (key === 'hidden') el.hidden = false;
        if (key === 'disabled') el.disabled = false;
        if (key === 'open') el.open = false;
        attrs.delete(key);
      },
      appendChild(child) {
        if (!child) return child;
        if (child.parentNode && typeof child.parentNode.removeChild === 'function') {
          child.parentNode.removeChild(child);
        }
        child.parentNode = el;
        child.parentElement = el.nodeType === 1 ? el : null;
        if (children.length > 0) children[children.length - 1].nextSibling = child;
        child.nextSibling = null;
        children.push(child);
        return child;
      },
      insertBefore(child, ref) {
        if (!child) return child;
        if (child.parentNode && typeof child.parentNode.removeChild === 'function') {
          child.parentNode.removeChild(child);
        }
        const idx = ref ? children.indexOf(ref) : -1;
        child.parentNode = el;
        child.parentElement = el.nodeType === 1 ? el : null;
        if (idx >= 0) children.splice(idx, 0, child);
        else children.push(child);
        for (let i = 0; i < children.length; i += 1) {
          children[i].nextSibling = children[i + 1] || null;
        }
        return child;
      },
      removeChild(child) {
        const idx = children.indexOf(child);
        if (idx >= 0) {
          children.splice(idx, 1);
          child.parentNode = null;
          child.parentElement = null;
          child.nextSibling = null;
          for (let i = 0; i < children.length; i += 1) {
            children[i].nextSibling = children[i + 1] || null;
          }
        }
        return child;
      },
      contains(target) {
        let cur = target;
        while (cur) {
          if (cur === el) return true;
          cur = cur.parentNode;
        }
        return false;
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      removeEventListener(type, fn) {
        const list = listeners.get(type);
        if (!list) return;
        const idx = list.indexOf(fn);
        if (idx >= 0) list.splice(idx, 1);
      },
      dispatchEvent(ev) {
        const list = (listeners.get(ev.type) || []).slice();
        for (const fn of list) fn(ev);
        return !ev.defaultPrevented;
      },
      click() {
        this.dispatchEvent({ type: 'click', isTrusted: true, preventDefault() {}, stopPropagation() {} });
      },
      focus() {},
      get firstChild() {
        return children[0] || null;
      },
      attachShadow(init) {
        const sr = makeEl('#shadow-root');
        sr.mode = init && init.mode === 'closed' ? 'closed' : 'open';
        sr.host = el;
        if (sr.mode === 'open') el.shadowRoot = sr;
        return sr;
      },
      querySelector(sel) {
        return this.querySelectorAll(sel)[0] || null;
      },
      querySelectorAll(sel) {
        const parts = String(sel)
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        const matches = [];
        const matchOne = (node, p) => {
          if (!node || node.nodeType !== 1) return false;
          if (p.startsWith('#')) return node.getAttribute('id') === p.slice(1);
          if (p.startsWith('.')) {
            const cls = String(node.getAttribute('class') || '').split(/\s+/);
            return cls.includes(p.slice(1));
          }
          let rest = p;
          const attrIdx = rest.indexOf('[');
          const tagPart = (attrIdx >= 0 ? rest.slice(0, attrIdx) : rest).toUpperCase();
          if (tagPart && tagPart !== '*' && String(node.tagName || '').toUpperCase() !== tagPart) return false;
          while (rest.includes('[')) {
            const start = rest.indexOf('[');
            const end = rest.indexOf(']', start + 1);
            if (end < 0) return false;
            const inner = rest.slice(start + 1, end);
            const eq = inner.indexOf('=');
            if (eq < 0) {
              if (!node.hasAttribute(inner)) return false;
            } else {
              const k = inner.slice(0, eq);
              const v = inner.slice(eq + 1).replace(/^"|"$/g, '');
              if (node.getAttribute(k) !== v) return false;
            }
            rest = rest.slice(end + 1);
          }
          return true;
        };
        const visited = new Set();
        const walk = (node) => {
          if (!node || visited.has(node)) return;
          visited.add(node);
          for (const ch of node.children || []) {
            if (parts.some((p) => matchOne(ch, p))) matches.push(ch);
            walk(ch);
          }
        };
        walk(el);
        return matches;
      },
    };
    return el;
  }

  const docEl = makeEl('html');
  const head = makeEl('head');
  const body = makeEl('body');
  docEl.appendChild(head);
  docEl.appendChild(body);

  const doc = {
    documentElement: docEl,
    head,
    body,
    readyState: 'complete',
    activeElement: body,
    createElement: (tag) => makeEl(tag),
    createElementNS: (ns, tag) => makeEl(tag, ns),
    createTextNode: (text) => ({ nodeType: 3, textContent: String(text || ''), parentNode: null }),
    getElementById: (id) => byId.get(id) || null,
    querySelector: (sel) => docEl.querySelector(sel),
    querySelectorAll: (sel) => docEl.querySelectorAll(sel),
    addEventListener() {},
    removeEventListener() {},
  };
  const win = {
    document: doc,
    location: { origin: 'https://antigravity.google.com', href: 'https://antigravity.google.com/' },
    navigator: { language: 'en-US' },
    localStorage: makeMemoryStorage(),
    crypto: globalThis.crypto,
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = winListeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    getComputedStyle: () => ({ position: 'static', display: 'block', visibility: 'visible', opacity: '1' }),
    requestAnimationFrame: (cb) => setTimeout(cb, 0),
    cancelAnimationFrame: (id) => clearTimeout(id),
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
  };
  return { doc, win, makeEl };
}

function makeModuleBundleAddon(pluginMeta, activateFn) {
  return {
    pluginMeta,
    entryKey: 'index.js',
    registerModules(reg) {
      reg('index.js', (module) => {
        module.exports = activateFn;
      });
    },
  };
}

function countTreeElements(node) {
  let total = 1;
  for (const ch of node.children || []) {
    total += countTreeElements(ch);
  }
  return total;
}

function makeUpdateFixture(root) {
  const addonsDir = path.join(root, 'addons.d');
  const pluginsRootDir = path.join(root, 'plugins');
  const loaderPath = path.join(root, 'addon-host-loader.js');
  const trustedPath = path.join(root, 'trusted-sources.json');
  const pluginSourcesPath = path.join(root, 'plugin-sources.json');
  const updateStatePath = path.join(root, 'update-state.json');
  fs.mkdirSync(addonsDir, { recursive: true });
  fs.mkdirSync(pluginsRootDir, { recursive: true });
  fs.writeFileSync(
    loaderPath,
    buildHostLoaderScriptSource(
      { HOST_DATA_DIR: root, LOADER_SCRIPT_PATH: loaderPath, ADDONS_DIR: addonsDir, PLUGINS_ROOT_DIR: pluginsRootDir },
      ANTIGRAVITY_HOST_PROFILE,
      { hostVersion: '3.6.0', buildSha8: 'old12345', runtimeEntryDir: path.join(root, 'runtime', 'dev') }
    ),
    'utf8'
  );
  return { addonsDir, pluginsRootDir, loaderPath, trustedPath, pluginSourcesPath, updateStatePath };
}

// =============================================================================
// 1. update-manager: recordPluginSourceAsync allowWhenDisposed contract
// =============================================================================

test('update-manager recordPluginSourceAsync refuses after dispose by default and persists when allowWhenDisposed is true', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0643', async (t) => {
  const root = makeTempDir('extenra-upd-disposed-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const fx = makeUpdateFixture(root);

  const mgr = createUpdateManager({
    hostVersion: '3.6.0',
    buildSha8: 'old12345',
    hostDataDir: root,
    loaderScriptPath: fx.loaderPath,
    runtimeBaseDir: path.join(root, 'runtime'),
    addonsDir: fx.addonsDir,
    pluginsRootDir: fx.pluginsRootDir,
    pluginSourcesPath: fx.pluginSourcesPath,
    updateStatePath: fx.updateStatePath,
    trustedSourcesPath: fx.trustedPath,
    disableScheduler: true,
  });

  await mgr.dispose();

  const refusedDefault = await mgr.recordPluginSourceAsync('sample-plugin', {
    source: { owner: 'acme', repo: 'sample-plugin' },
    version: '1.2.3',
  });
  assert.equal(refusedDefault.ok, false);
  assert.equal(refusedDefault.reason, 'ERR_UPDATE_MANAGER_DISPOSED');
  assert.equal(fs.existsSync(fx.pluginSourcesPath), false);

  const refusedExplicit = await mgr.recordPluginSourceAsync(
    'sample-plugin',
    {
      source: { owner: 'acme', repo: 'sample-plugin' },
      version: '1.2.3',
    },
    { allowWhenDisposed: false }
  );
  assert.equal(refusedExplicit.ok, false);
  assert.equal(refusedExplicit.reason, 'ERR_UPDATE_MANAGER_DISPOSED');
  assert.equal(fs.existsSync(fx.pluginSourcesPath), false);

  const allowedRes = await mgr.recordPluginSourceAsync(
    'sample-plugin',
    {
      source: { owner: 'acme', repo: 'sample-plugin' },
      version: '1.2.3',
      releaseTag: 'v1.2.3',
    },
    { allowWhenDisposed: true }
  );
  assert.equal(allowedRes.ok, true, `expected allowWhenDisposed=true to persist, got ${JSON.stringify(allowedRes)}`);
  assert.equal(allowedRes.pluginId, 'sample-plugin');
  assert.equal(allowedRes.entry.version, '1.2.3');
  const persisted = JSON.parse(fs.readFileSync(fx.pluginSourcesPath, 'utf8'));
  assert.equal(persisted.plugins['sample-plugin'].owner, 'acme');
  assert.equal(persisted.plugins['sample-plugin'].repo, 'sample-plugin');
  assert.equal(persisted.plugins['sample-plugin'].releaseTag, 'v1.2.3');
}));

// =============================================================================
// 2. remote-bootstrap: cloneSafeSvgIcon caps at 24 nodes, sets aria-hidden, strips unsafe tags/attrs
// =============================================================================

test('remote-bootstrap cloneSafeSvgIcon enforces maxNodes=24, sets aria-hidden=true, and strips unsafe tags and attributes', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0644', async (t) => {
  const { doc, win, makeEl } = makeFakeDom();
  const dialog = makeEl('div');
  dialog.setAttribute('role', 'dialog');
  const sidebar = makeEl('nav');
  sidebar.setAttribute('data-settings-sidebar', '1');
  const tmplBtn = makeEl('button');
  tmplBtn.setAttribute('data-settings-nav-item', '1');
  const tmplLabel = makeEl('span');
  tmplLabel.className = 'nav-lbl';
  tmplLabel.textContent = 'General';
  tmplBtn.appendChild(tmplLabel);

  const srcSvg = makeEl('svg', 'http://www.w3.org/2000/svg');
  srcSvg.setAttribute('viewBox', '0 0 24 24');
  srcSvg.setAttribute('fill', 'none');
  srcSvg.setAttribute('onclick', 'alert(1)');
  srcSvg.setAttribute('style', 'color:red');

  // Disallowed sibling tags must be stripped without consuming the 24-node budget.
  const badScript = makeEl('script', 'http://www.w3.org/2000/svg');
  badScript.setAttribute('href', 'https://evil.example/x.js');
  srcSvg.appendChild(badScript);
  const badForeign = makeEl('foreignObject', 'http://www.w3.org/2000/svg');
  srcSvg.appendChild(badForeign);

  // Add a nested branch deeper than maxDepth=4 (depth 0=svg, 1..4 allowed, 5 stripped).
  let deepParent = srcSvg;
  for (let d = 1; d <= 5; d += 1) {
    const g = makeEl('g', 'http://www.w3.org/2000/svg');
    g.setAttribute('transform', `translate(${d},0)`);
    g.setAttribute('data-depth', String(d));
    deepParent.appendChild(g);
    deepParent = g;
  }

  // Include every allowlisted SVG primitive shape so cloneSafeSvgIcon preserves all 8 safe tags
  // while still stripping unsafe attributes from each cloned element.
  const shapePolyline = makeEl('polyline', 'http://www.w3.org/2000/svg');
  shapePolyline.setAttribute('points', '0,0 10,10');
  shapePolyline.setAttribute('onclick', 'evil()');
  srcSvg.appendChild(shapePolyline);

  const shapePolygon = makeEl('polygon', 'http://www.w3.org/2000/svg');
  shapePolygon.setAttribute('points', '0,0 10,0 5,10');
  shapePolygon.setAttribute('href', 'javascript:void(0)');
  srcSvg.appendChild(shapePolygon);

  const shapeLine = makeEl('line', 'http://www.w3.org/2000/svg');
  shapeLine.setAttribute('x1', '1');
  shapeLine.setAttribute('y1', '2');
  shapeLine.setAttribute('x2', '10');
  shapeLine.setAttribute('y2', '12');
  srcSvg.appendChild(shapeLine);

  const shapeCircle = makeEl('circle', 'http://www.w3.org/2000/svg');
  shapeCircle.setAttribute('cx', '12');
  shapeCircle.setAttribute('cy', '12');
  shapeCircle.setAttribute('r', '5');
  srcSvg.appendChild(shapeCircle);

  const shapeRect = makeEl('rect', 'http://www.w3.org/2000/svg');
  shapeRect.setAttribute('x', '2');
  shapeRect.setAttribute('y', '2');
  shapeRect.setAttribute('width', '20');
  shapeRect.setAttribute('height', '20');
  shapeRect.setAttribute('rx', '3');
  srcSvg.appendChild(shapeRect);

  // Add 30 valid path siblings so total allowed nodes exceed maxNodes=24.
  for (let i = 0; i < 30; i += 1) {
    const p = makeEl('path', 'http://www.w3.org/2000/svg');
    p.setAttribute('d', `M0 ${i}h10`);
    p.setAttribute('onmouseover', 'evil()');
    p.setAttribute('href', 'javascript:void(0)');
    srcSvg.appendChild(p);
  }
  tmplBtn.appendChild(srcSvg);
  sidebar.appendChild(tmplBtn);
  dialog.appendChild(sidebar);
  doc.body.appendChild(dialog);

  const profile = {
    ...ANTIGRAVITY_REMOTE_WEB_PROFILE,
    settingsUi: {
      dialogSelector: '[role="dialog"]',
      sidebarSelector: '[data-settings-sidebar="1"]',
      navItemSelector: '[data-settings-nav-item="1"]',
    },
  };

  const regSvg = registerAddon(
    makeModuleBundleAddon(
      {
        schemaVersion: 4,
        pluginId: 'svg-cap-addon',
        displayName: 'SVG Cap Addon',
        version: '1.0.0',
        trustLevel: 'restricted',
        capabilities: ['renderer'],
        uiSlots: [],
      },
      () => {}
    ),
    { win }
  );
  assert.equal(regSvg.ok, true);

  const boot = await bootRemoteWebHost({
    doc,
    win,
    profile,
    kernel: createRendererKernel(doc, win),
  });
  assert.equal(boot.ok, true);
  t.after(() => boot.controller.dispose());

  const injectedBtn = dialog.querySelector('[data-rah-settings-nav="1"]');
  assert.ok(injectedBtn, 'settings nav button should be injected');
  const clonedSvg = injectedBtn.querySelector('svg');
  assert.ok(clonedSvg, 'sanitized svg icon should be cloned onto nav button');
  assert.equal(clonedSvg.getAttribute('aria-hidden'), 'true');
  assert.equal(clonedSvg.getAttribute('viewBox'), '0 0 24 24');
  assert.equal(clonedSvg.getAttribute('fill'), 'none');
  assert.equal(clonedSvg.getAttribute('onclick'), null);
  assert.equal(clonedSvg.getAttribute('style'), null);
  assert.equal(countTreeElements(clonedSvg), 24);
  assert.equal(clonedSvg.querySelector('script'), null);
  assert.equal(clonedSvg.querySelector('foreignObject'), null);

  const clonedPolyline = clonedSvg.querySelector('polyline');
  const clonedPolygon = clonedSvg.querySelector('polygon');
  const clonedLine = clonedSvg.querySelector('line');
  const clonedCircle = clonedSvg.querySelector('circle');
  const clonedRect = clonedSvg.querySelector('rect');
  assert.ok(clonedPolyline, 'allowlisted polyline should be cloned');
  assert.equal(clonedPolyline.getAttribute('points'), '0,0 10,10');
  assert.equal(clonedPolyline.getAttribute('onclick'), null);
  assert.ok(clonedPolygon, 'allowlisted polygon should be cloned');
  assert.equal(clonedPolygon.getAttribute('points'), '0,0 10,0 5,10');
  assert.equal(clonedPolygon.getAttribute('href'), null);
  assert.ok(clonedLine, 'allowlisted line should be cloned');
  assert.equal(clonedLine.getAttribute('x1'), '1');
  assert.equal(clonedLine.getAttribute('y2'), '12');
  assert.ok(clonedCircle, 'allowlisted circle should be cloned');
  assert.equal(clonedCircle.getAttribute('cx'), '12');
  assert.equal(clonedCircle.getAttribute('r'), '5');
  assert.ok(clonedRect, 'allowlisted rect should be cloned');
  assert.equal(clonedRect.getAttribute('rx'), '3');
  assert.equal(clonedRect.getAttribute('width'), '20');

  const allNodes = [clonedSvg];
  const walk = (n) => {
    for (const ch of n.children || []) {
      allNodes.push(ch);
      walk(ch);
    }
  };
  walk(clonedSvg);
  assert.equal(allNodes.length, 24);
  assert.ok(allNodes.every((n) => n.getAttribute('onmouseover') === null));
  assert.ok(allNodes.every((n) => n.getAttribute('href') === null));
  assert.ok(allNodes.every((n) => n.getAttribute('data-depth') === null));
}));

// =============================================================================
// 3. main-hook-runner: timed-out activation late cleanup and late rejection
// =============================================================================

test('main-hook-runner handles timed-out late cleanup functions, late dispose objects, and late rejections without crashing', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0645', async (t) => {
  const pluginsRootDir = makeTempDir('extenra-mh-late-');
  t.after(() => fs.rmSync(pluginsRootDir, { recursive: true, force: true }));

  const unhandled = [];
  const onUnhandled = (reason) => unhandled.push(reason);
  process.on('unhandledRejection', onUnhandled);
  t.after(() => process.removeListener('unhandledRejection', onUnhandled));

  const makePlugin = (id, source) => {
    const dir = path.join(pluginsRootDir, id);
    fs.mkdirSync(dir, { recursive: true });
    const entry = path.join(dir, 'main-hook.cjs');
    fs.writeFileSync(entry, source, 'utf8');
    return {
      pluginId: id,
      manifest: { pluginId: id, trustLevel: 'trusted', capabilities: ['mainHook'] },
      resolvedEntries: { mainHookScript: entry },
    };
  };

  const markerFile = path.join(pluginsRootDir, 'late-called.log');
  const diags = [];
  const runner = createMainHookRunner({
    pluginsRootDir,
    strictTrustPolicy: false,
    mainHookTimeoutMs: 25,
    recordDiag: (level, code, detail) => diags.push({ level, code, detail }),
  });

  const plugins = [
    makePlugin(
      'late-fn-ok',
      `'use strict'; const fs = require('node:fs'); module.exports = async () => { await new Promise((r) => setTimeout(r, 60)); return () => fs.appendFileSync(${JSON.stringify(markerFile)}, 'fn\\n'); };`
    ),
    makePlugin(
      'late-obj-ok',
      `'use strict'; const fs = require('node:fs'); module.exports = async () => { await new Promise((r) => setTimeout(r, 60)); return { dispose() { fs.appendFileSync(${JSON.stringify(markerFile)}, 'obj\\n'); } }; };`
    ),
    makePlugin(
      'late-fn-throw',
      "'use strict'; module.exports = async () => { await new Promise((r) => setTimeout(r, 60)); return () => { const e = new Error('late fn'); e.code = 'E_LATE_FN_DISP'; throw e; }; };"
    ),
    makePlugin(
      'late-obj-throw',
      "'use strict'; module.exports = async () => { await new Promise((r) => setTimeout(r, 60)); return { dispose() { throw new Error('no code'); } }; };"
    ),
    makePlugin(
      'late-rej-coded',
      "'use strict'; module.exports = async () => { await new Promise((r) => setTimeout(r, 60)); const e = new Error('late rej'); e.code = 'E_LATE_REJ_CODE'; throw e; };"
    ),
    makePlugin(
      'late-rej-uncoded',
      "'use strict'; module.exports = async () => { await new Promise((r) => setTimeout(r, 60)); throw new Error('plain rej'); };"
    ),
  ];

  await runner.reconcile(plugins, {});
  assert.deepEqual(runner.getActivePluginIds(), []);
  await new Promise((r) => setTimeout(r, 120));
  await runner.disposeAll();

  const called = fs.readFileSync(markerFile, 'utf8').trim().split(/\r?\n/).sort();
  assert.deepEqual(called, ['fn', 'obj']);
  assert.ok(diags.some((d) => d.code === 'MAIN_HOOK_LATE_DISPOSE_ERR' && d.detail.includes('late-fn-throw: E_LATE_FN_DISP')));
  assert.ok(diags.some((d) => d.code === 'MAIN_HOOK_LATE_DISPOSE_ERR' && d.detail.includes('late-obj-throw: ERR_LATE_DISPOSE')));
  assert.ok(diags.some((d) => d.code === 'MAIN_HOOK_LATE_REJECT_ERR' && d.detail.includes('late-rej-coded: E_LATE_REJ_CODE')));
  assert.ok(diags.some((d) => d.code === 'MAIN_HOOK_LATE_REJECT_ERR' && d.detail.includes('late-rej-uncoded: ERR_LATE_REJECT')));
  assert.equal(unhandled.length, 0);
}));

// =============================================================================
// 4. style-manager: owner url() guard loop edge cases
// =============================================================================

test('style-manager owner url() guard handles escaped quotes, outside escapes, identifier prefixes, mixed local/external urls, and unclosed url(', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0646', () => {
  // Escaped quotes inside a quoted string must be skipped cleanly without corrupting subsequent url(#clip).
  assert.deepEqual(
    validateSafeCssText('.a { content: "hi \\"quote\\""; clip-path: url(#clip); }', { scope: 'owner' }),
    { ok: true }
  );
  assert.deepEqual(
    validateSafeCssText(".a { content: 'hi \\'quote\\''; clip-path: url(#clip); }", { scope: 'owner' }),
    { ok: true }
  );
  // Raw-decoded escape normalization still rejects obfuscated url(...) text conservatively.
  assert.equal(
    validateSafeCssText('.a { content: "prefix \\"url(https://evil.example)\\" suffix"; }', { scope: 'owner' }).ok,
    false
  );

  // Backslash escape outside quotes must be skipped safely.
  assert.deepEqual(
    validateSafeCssText('.a\\-b { clip-path: url(#clip); }', { scope: 'owner' }),
    { ok: true }
  );

  // Identifier-prefixed my-url(...) is not the CSS url() function.
  assert.deepEqual(
    validateSafeCssText('.a { background: my-url(https://allowed-custom.example/x); }', { scope: 'owner' }),
    { ok: true }
  );

  // Valid local fragment url(#clip) followed by disallowed url(https://evil.example) must reject.
  const mixedRes = validateSafeCssText(
    '.a { clip-path: url(#clip); background-image: url(https://evil.example/tracker.png); }',
    { scope: 'owner' }
  );
  assert.equal(mixedRes.ok, false);
  assert.equal(mixedRes.reason, 'ERR_UNSAFE_CSS_CONSTRUCT');

  // Unclosed url( must be rejected whether starting with fragment or external target.
  const unclosedExt = validateSafeCssText('.a { background: url(https://evil.example', { scope: 'owner' });
  assert.equal(unclosedExt.ok, false);
  const unclosedFrag = validateSafeCssText('.a { clip-path: url(#clip', { scope: 'owner' });
  assert.equal(unclosedFrag.ok, false);
}));

// =============================================================================
// 5. scripts/build-runtime.js: atomic swap, rollback, unsafe target, cleanup warnings, lstatOrNull
// =============================================================================

test('build-runtime main swaps atomically, rejects symlink targets, rolls back on rename failure, and warns on cleanup errors in isolated temp dir', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0647', (t) => {
  const repoManifestPath = path.join(REPO_ROOT, 'dist', 'runtime', 'build-manifest.json');
  const beforeRepoManifest = fs.readFileSync(repoManifestPath);
  const beforeRepoStat = fs.statSync(repoManifestPath);

  const tmp = makeTempDir('extenra-buildrt-');
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const redirectDistRoot = path.join(tmp, 'dist');
  const redirectRuntimeDir = path.join(redirectDistRoot, 'runtime');
  const preloadPath = path.join(tmp, 'redirect-dist.cjs');
  const origDistRoot = path.resolve(REPO_ROOT, 'dist');

  fs.writeFileSync(
    preloadPath,
    `'use strict';
const fs = require('node:fs');
const path = require('node:path');
const origDist = ${JSON.stringify(origDistRoot)};
const fakeDist = ${JSON.stringify(redirectDistRoot)};
const mode = process.env.TEST_SWAP_MODE || 'normal';
function remap(p) {
  if (typeof p !== 'string') return p;
  const res = path.resolve(p);
  if (res === origDist) return fakeDist;
  if (res.startsWith(origDist + path.sep)) return path.join(fakeDist, res.slice(origDist.length + 1));
  return p;
}
const origMkdirSync = fs.mkdirSync.bind(fs);
const origLstatSync = fs.lstatSync.bind(fs);
const origRenameSync = fs.renameSync.bind(fs);
const origRmSync = fs.rmSync.bind(fs);
const origWriteFileSync = fs.writeFileSync.bind(fs);
const origReaddirSync = fs.readdirSync.bind(fs);
const origReadFileSync = fs.readFileSync.bind(fs);
const origCopyFileSync = fs.copyFileSync.bind(fs);
fs.mkdirSync = (p, o) => origMkdirSync(remap(p), o);
fs.lstatSync = (p, o) => {
  const mapped = remap(p);
  if (mode === 'lstat-eacces' && path.resolve(String(mapped)) === path.join(fakeDist, 'runtime')) {
    const e = new Error('stat denied');
    e.code = 'EACCES';
    throw e;
  }
  return origLstatSync(mapped, o);
};
fs.renameSync = (a, b) => {
  const ma = remap(a);
  const mb = remap(b);
  if (mode === 'swap-fail' && path.basename(ma).startsWith('.runtime-stage-') && path.resolve(mb) === path.join(fakeDist, 'runtime')) {
    const e = new Error('swap denied');
    e.code = 'EPERM';
    throw e;
  }
  return origRenameSync(ma, mb);
};
fs.rmSync = (p, o) => {
  const mapped = remap(p);
  if (mode === 'swap-fail' && path.basename(String(mapped)).startsWith('.runtime-stage-')) {
    origRmSync(mapped, o);
    const e = new Error('stage rm denied');
    e.code = 'EPERM';
    throw e;
  }
  if (mode === 'bak-rm-fail' && path.basename(String(mapped)).startsWith('.runtime-bak-')) {
    origRmSync(mapped, o);
    const e = new Error('bak rm denied');
    e.code = 'EPERM';
    throw e;
  }
  return origRmSync(mapped, o);
};
fs.writeFileSync = (p, d, o) => origWriteFileSync(remap(p), d, o);
fs.readdirSync = (p, o) => origReaddirSync(remap(p), o);
fs.readFileSync = (p, o) => origReadFileSync(remap(p), o);
fs.copyFileSync = (a, b, m) => origCopyFileSync(remap(a), remap(b), m);
`,
    'utf8'
  );

  const runBuild = (mode) =>
    execFileSync(process.execPath, ['-r', preloadPath, BUILD_RUNTIME_SCRIPT], {
      cwd: REPO_ROOT,
      env: { ...process.env, TEST_SWAP_MODE: mode },
      encoding: 'utf8',
    });

  const runBuildExpectFail = (mode) => {
    try {
      runBuild(mode);
      assert.fail(`expected mode=${mode} to fail`);
    } catch (err) {
      return { status: err.status, stderr: String(err.stderr || '') };
    }
  };

  // Fresh install into empty temp dist/runtime (hits mkdir + lstat ENOENT -> null + first rename).
  const firstOut = JSON.parse(runBuild('normal'));
  assert.equal(firstOut.ok, true);
  assert.equal(firstOut.mode, 'build');
  assert.ok(fs.existsSync(path.join(redirectRuntimeDir, 'build-manifest.json')));

  // Rebuild over existing dir with backup cleanup warning (hits backup branch + lines 708-711).
  const bakRun = spawnSync(process.execPath, ['-r', preloadPath, BUILD_RUNTIME_SCRIPT], {
    cwd: REPO_ROOT,
    env: { ...process.env, TEST_SWAP_MODE: 'bak-rm-fail' },
    encoding: 'utf8',
  });
  assert.equal(bakRun.status, 0);
  assert.match(bakRun.stderr, /backup cleanup warning: bak rm denied/);

  // Swap rename failure rolls back original runtime dir and emits stage cleanup warning (lines 692-704).
  const sentinelPath = path.join(redirectRuntimeDir, 'sentinel.txt');
  fs.writeFileSync(sentinelPath, 'keep-me', 'utf8');
  const swapFailRun = runBuildExpectFail('swap-fail');
  assert.notEqual(swapFailRun.status, 0);
  assert.match(swapFailRun.stderr, /swap denied/);
  assert.match(swapFailRun.stderr, /stage cleanup warning: stage rm denied/);
  assert.equal(fs.readFileSync(sentinelPath, 'utf8'), 'keep-me');

  // Non-ENOENT lstatSync error is rethrown by lstatOrNull (line 86).
  const statFailRun = runBuildExpectFail('lstat-eacces');
  assert.notEqual(statFailRun.status, 0);
  assert.match(statFailRun.stderr, /stat denied/);

  // Non-directory target at dist/runtime is rejected with ERR_DIST_RUNTIME_UNSAFE_TARGET (lines 685-687).
  fs.rmSync(redirectRuntimeDir, { recursive: true, force: true });
  fs.writeFileSync(redirectRuntimeDir, 'not-a-dir', 'utf8');
  const unsafeRes = runBuildExpectFail('normal');
  assert.notEqual(unsafeRes.status, 0);
  assert.match(unsafeRes.stderr, /ERR_DIST_RUNTIME_UNSAFE_TARGET/);
  assert.equal(fs.readFileSync(redirectRuntimeDir, 'utf8'), 'not-a-dir');

  // Confirm repo dist/runtime/build-manifest.json was never modified.
  const afterRepoManifest = fs.readFileSync(repoManifestPath);
  const afterRepoStat = fs.statSync(repoManifestPath);
  assert.deepEqual(afterRepoManifest, beforeRepoManifest);
  assert.equal(afterRepoStat.mtimeMs, beforeRepoStat.mtimeMs);
}));

// =============================================================================
// 6. scripts/build-remote.js: static replace / replaceAll expansion caps
// =============================================================================

test('build-remote verifyRemoteBundleAst enforces static replace and replaceAll expansion caps while catching in-bounds sinks', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0648', () => {
  // In-bounds replaceAll producing a forbidden sink is rejected.
  const inBoundsReplaceAll = verifyRemoteBundleAst(
    "const k = 'iXXaHTML'.replaceAll('X', 'n').replace('a', 'er'); el[k] = 'x';",
    { requireCanonicalWrapper: false }
  );
  assert.equal(inBoundsReplaceAll.ok, false);

  // Empty-needle replaceAll exceeding 4096 chars safely bails out (returns null) without crashing.
  const hugeEmpty = verifyRemoteBundleAst(
    `const s = 'a'.replaceAll('', ${JSON.stringify('x'.repeat(2048))}); void s;`,
    { requireCanonicalWrapper: false }
  );
  assert.equal(hugeEmpty.ok, true);

  // Non-empty replaceAll where repl.length > find.length exceeding 4096 chars on match 2 bails out safely.
  const hugeMulti = verifyRemoteBundleAst(
    `const s = 'aa'.replaceAll('a', ${JSON.stringify('y'.repeat(2050))}); void s;`,
    { requireCanonicalWrapper: false }
  );
  assert.equal(hugeMulti.ok, true);

  // Single replace where repl.length > find.length exceeding 4096 chars bails out safely.
  const hugeSingle = verifyRemoteBundleAst(
    `const s = ${JSON.stringify('z'.repeat(2500) + 'Q')}.replace('Q', ${JSON.stringify('w'.repeat(2500))}); void s;`,
    { requireCanonicalWrapper: false }
  );
  assert.equal(hugeSingle.ok, true);

  // Non-matching single replace stays in bounds and detects subsequent forbidden sink.
  const noMatchReplace = verifyRemoteBundleAst(
    `const s = ${JSON.stringify('z'.repeat(2500))}.replace('Q', ${JSON.stringify('w'.repeat(2500))}); const ev = 'eVal'.replace('V', 'v').toLowerCase(); globalThis[ev]('1'); void s;`,
    { requireCanonicalWrapper: false }
  );
  assert.equal(noMatchReplace.ok, false);
}));

// =============================================================================
// 7. remote-bootstrap: composite readPluginStorage, net consent UI updates, stale card removal, abortDisposedMount
// =============================================================================

test('remote-bootstrap routes readPluginStorage, updates net consent UI for persistent storage/errors, removes stale primary cards, and cleans bridgeByPluginId on disposed mount', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0649', async (t) => {
  const { doc, win } = makeFakeDom();
  const winPeer = { ...win };
  const readCalls = [];
  const fakeTransport = {
    isConnected: () => true,
    getStatus: () => ({ connected: true, configured: true, baseUrl: 'https://bridge.example.test' }),
    readSettings: async () => ({ ok: true, snapshot: null }),
    readPluginStorage: async (pid) => {
      readCalls.push(pid);
      return { ok: true, data: '{"count":7}' };
    },
    writePluginStorage: async () => ({ ok: true }),
    readUserAllowedHttpsHosts: async () => ({ ok: true, hosts: [] }),
  };

  let capturedHostBridge = null;
  const realKernel = createRendererKernel(doc, win);
  const wrappedKernel = {
    ...realKernel,
    boot(opts) {
      if (opts && opts.hostBridge) capturedHostBridge = opts.hostBridge;
      return realKernel.boot(opts);
    },
  };

  const regPrimary = registerAddon(
    makeModuleBundleAddon(
      {
        schemaVersion: 4,
        pluginId: 'primary-net',
        displayName: 'Primary Net',
        version: '1.0.0',
        trustLevel: 'restricted',
        capabilities: ['renderer'],
        permissions: { net: { userApprovedHttps: true } },
        uiSlots: [],
      },
      () => {}
    ),
    { win }
  );
  assert.equal(regPrimary.ok, true);

  const bootA = await bootRemoteWebHost({
    doc,
    win,
    profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
    kernel: wrappedKernel,
    remoteTransport: fakeTransport,
    storage: win.localStorage,
  });
  assert.equal(bootA.ok, true);
  assert.ok(capturedHostBridge, 'swappable host bridge should be captured during boot');

  // Line 642: composite port routes readPluginStorage to plugin's bridge port.
  const storageRes = await capturedHostBridge.readPluginStorage('primary-net');
  assert.equal(storageRes.ok, true);

  // Lines 2052-2061: persistent storage hides ephemeral notice; invalid host error persists across re-render/locale change.
  const sr = bootA.controller.drawerUi.shadowRoot;
  sr.querySelector('.rah-pill').click();
  const netBox = sr.querySelector('[data-rah-net-consent-plugin="primary-net"]');
  assert.ok(netBox, 'net consent box should render for userApprovedHttps addon');
  const ephemeralEl = netBox.querySelector('[data-rah-net-ephemeral="1"]');
  assert.ok(ephemeralEl, 'ephemeral notice node should exist');
  assert.equal(ephemeralEl.hasAttribute('hidden'), true);
  assert.equal(ephemeralEl.textContent, '');
  const hostInput = netBox.querySelector('input');
  const addBtn = netBox.querySelector('button');
  hostInput.value = 'http://insecure.example';
  addBtn.click();
  const errLine = netBox.querySelector('.rah-net-err');
  assert.ok(errLine, 'net consent error line should exist');
  assert.equal(errLine.hasAttribute('hidden'), false);
  const enErrText = errLine.textContent;
  assert.ok(enErrText.length > 0);
  bootA.controller.setHostLocale('ko');
  assert.equal(errLine.hasAttribute('hidden'), false);
  assert.ok(errLine.textContent.length > 0);

  // Mount peer addon so disposing primary triggers detachPrimary() -> stale card removal (lines 2159-2164).
  const regPeer = registerAddon(
    makeModuleBundleAddon(
      {
        schemaVersion: 4,
        pluginId: 'peer-addon',
        displayName: 'Peer Addon',
        version: '1.0.0',
        trustLevel: 'restricted',
        capabilities: ['renderer'],
        uiSlots: [],
      },
      () => {}
    ),
    { win: winPeer }
  );
  assert.equal(regPeer.ok, true);
  const bootB = await bootRemoteWebHost({
    doc,
    win: winPeer,
    profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
    kernel: createRendererKernel(doc, winPeer),
    remoteTransport: fakeTransport,
    storage: win.localStorage,
  });
  assert.equal(bootB.ok, true);
  assert.equal(bootB.peerCoexist, true);
  t.after(() => bootB.controller.dispose());

  // Dispose primary while peer stays alive: primary card must be removed from primary list.
  bootA.controller.dispose();
  assert.equal(doc.documentElement.getAttribute(MOUNTED_PLUGINS_ATTR), 'peer-addon');
  assert.equal(sr.querySelector('[data-rah-count-badge]').textContent, '1/1');
  const primaryCardsLeft = sr.querySelectorAll('.rah-card').filter((c) => c.querySelector('[data-rah-net-consent-plugin="primary-net"]') !== null);
  assert.equal(primaryCardsLeft.length, 0);

  // Lines 4558-4559: dispose during pending hydrateSettings aborts mount and deletes bridgeByPluginId entry.
  const deferredSettings = makeDeferred();
  const abortTransport = {
    isConnected: () => true,
    getStatus: () => ({ connected: true, configured: true, baseUrl: 'https://bridge.example.test' }),
    readSettings: () => deferredSettings.promise,
    readUserAllowedHttpsHosts: async () => ({ ok: true, hosts: [] }),
  };
  const { doc: doc2, win: win2 } = makeFakeDom();
  const bootC = await bootRemoteWebHost({
    doc: doc2,
    win: win2,
    profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
    kernel: createRendererKernel(doc2, win2),
    remoteTransport: abortTransport,
    storage: win2.localStorage,
  });
  assert.equal(bootC.ok, true);
  const mountP = bootC.controller.mountAddon(
    makeModuleBundleAddon(
      {
        pluginId: 'abort-mount-addon',
        displayName: 'Abort Mount',
        version: '1.0.0',
        trustLevel: 'trusted',
        capabilities: ['renderer', 'settingsBridge'],
        hasSettingsBridge: true,
        uiSlots: [],
      },
      () => {}
    )
  );
  bootC.controller.dispose();
  deferredSettings.resolve({ ok: true, snapshot: null });
  const abortRes = await mountP;
  assert.equal(abortRes.ok, false);
  assert.equal(abortRes.reason, 'ERR_REMOTE_HOST_DISPOSED');
  assert.equal(doc2.documentElement.getAttribute(MOUNTED_PLUGINS_ATTR), null);
}));

// =============================================================================
// 8. fs-lock-atomic: heartbeat warnings, release catch warnings, async reclaim race
// =============================================================================

test('fs-lock-atomic logs heartbeat lutimes/close failures, release failures, and aborts async stale reclaim on recheck freshness', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0650', async (t) => {
  const tmp = makeTempDir('extenra-lock-');
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  // Heartbeat with effectiveStaleMs=2000 (intervalMs=666): tick(700) triggers DIR_LUTIMES_FAILED and OWNER_FD_CLOSE_FAILED.
  const lockHb = path.join(tmp, 'hb.lock');
  const origCloseSync = fs.closeSync;
  let acq = null;
  t.mock.timers.enable({ apis: ['setInterval'] });
  try {
    acq = acquireExclusiveLockDetailed(lockHb, 1500);
    assert.equal(acq.ok, true);
    withPatchedProps(
      fs,
      {
        lutimesSync() {
          throw makeCodedError('EPERM', 'lutimes denied');
        },
        closeSync(fd) {
          const stack = new Error().stack || '';
          const ret = origCloseSync.call(fs, fd);
          if (stack.includes('refreshOwnedLockActivitySafe')) {
            throw makeCodedError('EIO', 'close failed');
          }
          return ret;
        },
      },
      () => {
        t.mock.timers.tick(700);
      }
    );
  } finally {
    t.mock.timers.reset();
  }
  let ops = getLockDiagnostics().map((d) => d.op);
  assert.ok(ops.includes('DIR_LUTIMES_FAILED'), `expected DIR_LUTIMES_FAILED in ${JSON.stringify(ops)}`);
  assert.ok(ops.includes('OWNER_FD_CLOSE_FAILED'), `expected OWNER_FD_CLOSE_FAILED in ${JSON.stringify(ops)}`);

  // Sync releaseExclusiveLock catch block (lines 535-536) when clearInterval throws after clearing real timer.
  const origClearInterval = globalThis.clearInterval;
  withPatchedProps(
    globalThis,
    {
      clearInterval(id) {
        origClearInterval(id);
        throw makeCodedError('E_SYNC_REL', 'sync clear failed');
      },
    },
    () => {
      releaseExclusiveLock(lockHb, acq.token);
    }
  );
  ops = getLockDiagnostics().map((d) => d.op);
  assert.ok(ops.includes('LOCK_RELEASE_FAILED'));

  // Async stale reclaim race (lines 618-619): 3rd lstat (recheckDir) reports fresh mtimeMs so reclaim aborts with LOCK_BUSY.
  const lockStale = path.join(tmp, 'stale.lock');
  fs.mkdirSync(lockStale, { recursive: true });
  const oldTime = new Date(Date.now() - 120_000);
  fs.utimesSync(lockStale, oldTime, oldTime);
  let lockStatCount = 0;
  const racingFsp = {
    ...fs.promises,
    async lstat(p, opts) {
      const st = await fs.promises.lstat(p, opts);
      if (path.resolve(String(p)) === path.resolve(lockStale)) {
        lockStatCount += 1;
        if (lockStatCount >= 3) {
          const fresh = Date.now();
          return new Proxy(st, {
            get(target, prop) {
              if (prop === 'mtimeMs' || prop === 'ctimeMs') return fresh;
              const val = Reflect.get(target, prop, target);
              return typeof val === 'function' ? val.bind(target) : val;
            },
          });
        }
      }
      return st;
    },
  };
  const raceRes = await acquireExclusiveLockDetailedAsync(lockStale, 2000, {
    fsPromises: racingFsp,
    retryDelaysMs: [],
  });
  assert.equal(raceRes.ok, false);
  assert.equal(raceRes.code, 'LOCK_BUSY');
  assert.equal(fs.existsSync(lockStale), true);

  // Async releaseExclusiveLockAsync catch block (line 783) when clearInterval throws after clearing real timer.
  const lockAsyncRel = path.join(tmp, 'async-rel.lock');
  const acqAsync = await acquireExclusiveLockDetailedAsync(lockAsyncRel, 10000);
  assert.equal(acqAsync.ok, true);
  const beforeLen = getLockDiagnostics().length;
  await withPatchedProps(
    globalThis,
    {
      clearInterval(id) {
        origClearInterval(id);
        throw makeCodedError('E_ASYNC_REL', 'async clear failed');
      },
    },
    async () => {
      await releaseExclusiveLockAsync(lockAsyncRel, acqAsync.token);
    }
  );
  const tailDiag = getLockDiagnostics().slice(beforeLen - 1);
  assert.ok(tailDiag.some((d) => d.op === 'LOCK_RELEASE_FAILED' && d.code === 'E_ASYNC_REL'));
}));

// =============================================================================
// 9. promise-safe: warning sink failure and revoked callable Proxy signature check
// =============================================================================

test('promise-safe tolerates throwing console.warn and revoked callable Proxy constructors without throwing', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0651', () => {
  // Line 30: throwing console.warn captured at module load must be swallowed safely.
  const freshPs = withPatchedProps(
    console,
    {
      warn() {
        throw new Error('warn sink down');
      },
    },
    () => loadFreshModule('../../src/runtime/renderer/promise-safe')
  );
  const realP = Promise.resolve(1);
  const failDefineProxy = new Proxy(realP, {
    getPrototypeOf: (target) => Object.getPrototypeOf(target),
    isExtensible: () => true,
    getOwnPropertyDescriptor: (target, prop) => Object.getOwnPropertyDescriptor(target, prop),
    defineProperty() {
      throw new TypeError('cannot pin');
    },
  });
  assert.doesNotThrow(() => freshPs.pinSafePromiseConstructor(failDefineProxy, 'ERR_PIN'));

  // Lines 111-112: revoked callable Proxy as own constructor on null-proto object hits Function.prototype.toString catch safely.
  const revocable = Proxy.revocable(() => {}, {});
  revocable.revoke();
  const objWithRevoked = Object.create(null);
  objWithRevoked.constructor = revocable.proxy;
  objWithRevoked.then = (resolve) => resolve(42);
  const obs = freshPs.observeAsyncValue(objWithRevoked);
  assert.equal(obs.isAsync, true);
}));

// =============================================================================
// 10. update-manager: fallback manifest errors, stale host epoch skip, scheduler tick catch
// =============================================================================

test('update-manager fallback manifest readers survive readdir/lstat/JSON errors, skips stale host update check, and logs scheduler tick rejections', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0652', async (t) => {
  const root = makeTempDir('extenra-upd-edge-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const fx = makeUpdateFixture(root);

  // Write invalid JSON manifest + valid manifest so sync fallback encounters parse error (lines 206-209).
  fs.writeFileSync(path.join(fx.addonsDir, '00-broken.json'), '{not-json', 'utf8');
  fs.writeFileSync(
    path.join(fx.addonsDir, '01-valid.json'),
    JSON.stringify({
      schemaVersion: 4,
      pluginId: 'valid-p',
      displayName: 'Valid',
      version: '2.0.0',
      trustLevel: 'restricted',
      capabilities: ['renderer'],
      entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' } },
    }),
    'utf8'
  );
  fs.writeFileSync(
    fx.updateStatePath,
    JSON.stringify({
      schemaVersion: 1,
      host: null,
      plugins: { 'valid-p': { ok: true, currentVersion: '1.0.0', latestVersion: '2.0.0', updateAvailable: true } },
    }),
    'utf8'
  );
  const diags = [];
  const mgrParse = createUpdateManager({
    hostVersion: '3.6.0',
    buildSha8: 'old12345',
    hostDataDir: root,
    loaderScriptPath: fx.loaderPath,
    runtimeBaseDir: path.join(root, 'runtime'),
    addonsDir: fx.addonsDir,
    pluginsRootDir: fx.pluginsRootDir,
    pluginSourcesPath: fx.pluginSourcesPath,
    updateStatePath: fx.updateStatePath,
    trustedSourcesPath: fx.trustedPath,
    disableScheduler: true,
    recordDiag: (level, code, detail) => diags.push({ level, code, detail }),
  });
  const cachedAfterParse = mgrParse.getCachedState();
  assert.equal(cachedAfterParse.plugins['valid-p'].updateAvailable, false);
  await mgrParse.dispose();

  // Sync fallback handles non-ENOENT lstatSync error on addonsDir (lines 186-188) and records UPDATE_MANIFEST_STAT_ERR.
  const origLstatSync = fs.lstatSync;
  const statDiags = [];
  withPatchedProps(
    fs,
    {
      lstatSync(p, opts) {
        if (
          path.resolve(String(p)) === path.resolve(fx.addonsDir) &&
          !String(new Error().stack || '').includes('hasUnsafeAncestorDirectory')
        ) {
          throw makeCodedError('EACCES', 'addons dir denied');
        }
        return origLstatSync.call(fs, p, opts);
      },
    },
    () => {
      const mgrStat = createUpdateManager({
        hostVersion: '3.6.0',
        buildSha8: 'old12345',
        hostDataDir: root,
        loaderScriptPath: fx.loaderPath,
        runtimeBaseDir: path.join(root, 'runtime'),
        addonsDir: fx.addonsDir,
        pluginsRootDir: fx.pluginsRootDir,
        pluginSourcesPath: fx.pluginSourcesPath,
        updateStatePath: fx.updateStatePath,
        trustedSourcesPath: fx.trustedPath,
        disableScheduler: true,
        recordDiag: (level, code, detail) => statDiags.push({ level, code, detail }),
      });
      assert.ok(mgrStat.getCachedState().plugins['valid-p']);
      return mgrStat.dispose();
    }
  );
  assert.ok(
    statDiags.some((d) => d.code === 'UPDATE_MANIFEST_STAT_ERR'),
    `expected UPDATE_MANIFEST_STAT_ERR, got ${JSON.stringify(statDiags)}`
  );

  // Async fallback handles non-ENOENT readdir rejection on addonsDir (lines 155-156).
  const packedDir = path.join(root, 'packed-host');
  const hostPack = packRuntimeRelease({ outDir: packedDir });
  fs.writeFileSync(
    fx.trustedPath,
    JSON.stringify({
      schemaVersion: 1,
      hostSource: { owner: 'jaeseongs95', repo: 'extenra' },
      trustedOwners: ['jaeseongs95'],
      trustedRepos: [],
      requireSignedChecksums: false,
      autoUpdate: { enabled: true, checkIntervalHours: 1, autoApplyHost: false, autoApplyRestrictedPlugins: false },
    }),
    'utf8'
  );

  const origReaddir = fs.promises.readdir;
  const readdirDiags = [];
  const mgrReaddir = createUpdateManager({
    hostVersion: '3.6.0',
    buildSha8: 'old12345',
    hostDataDir: root,
    loaderScriptPath: fx.loaderPath,
    runtimeBaseDir: path.join(root, 'runtime'),
    addonsDir: fx.addonsDir,
    pluginsRootDir: fx.pluginsRootDir,
    pluginSourcesPath: fx.pluginSourcesPath,
    updateStatePath: fx.updateStatePath,
    trustedSourcesPath: fx.trustedPath,
    disableScheduler: true,
    recordDiag: (level, code, detail) => readdirDiags.push({ level, code, detail }),
  });
  await withPatchedProps(
    fs.promises,
    {
      async readdir(p, opts) {
        if (path.resolve(String(p)) === path.resolve(fx.addonsDir)) {
          throw makeCodedError('EACCES', 'readdir denied');
        }
        return origReaddir.call(fs.promises, p, opts);
      },
    },
    async () => {
      // Explicit contract: fallback readdir EACCES records UPDATE_MANIFEST_READDIR_ERR and yields empty plugin check list without crashing.
      const chk = await mgrReaddir.checkAllUpdates({ target: 'plugins' });
      assert.equal(chk.ok, true);
      assert.deepEqual(chk.plugins, {});
    }
  );
  assert.ok(
    readdirDiags.some((d) => d.code === 'UPDATE_MANIFEST_READDIR_ERR'),
    `expected UPDATE_MANIFEST_READDIR_ERR, got ${JSON.stringify(readdirDiags)}`
  );
  assert.ok(
    diags.some((d) => d.code === 'UPDATE_MANIFEST_PARSE_ERR'),
    `expected UPDATE_MANIFEST_PARSE_ERR in diags, got ${JSON.stringify(diags)}`
  );
  await mgrReaddir.dispose();

  // Stale host update check result is skipped when applyHostUpdate increments hostStateEpoch mid-flight (lines 1078-1079).
  const deferredHostCheck = makeDeferred();
  let hostFetchCount = 0;
  const mgrEpoch = createUpdateManager({
    hostVersion: '3.6.0',
    buildSha8: 'old12345',
    hostDataDir: root,
    loaderScriptPath: fx.loaderPath,
    runtimeBaseDir: path.join(root, 'runtime'),
    addonsDir: fx.addonsDir,
    pluginsRootDir: fx.pluginsRootDir,
    pluginSourcesPath: fx.pluginSourcesPath,
    updateStatePath: fx.updateStatePath,
    trustedSourcesPath: fx.trustedPath,
    disableScheduler: true,
    fetchJson: async (u) => {
      if (u.includes('/extenra/releases/latest')) {
        hostFetchCount += 1;
        if (hostFetchCount === 1) {
          return deferredHostCheck.promise;
        }
        return {
          ok: true,
          status: 200,
          data: {
            tag_name: `v${hostPack.version}`,
            assets: [
              {
                name: hostPack.tarballName,
                browser_download_url: `https://release-assets.githubusercontent.com/${hostPack.tarballName}`,
                digest: `sha256:${hostPack.tarballSha256}`,
              },
              { name: 'SHA256SUMS.txt', browser_download_url: 'https://release-assets.githubusercontent.com/SHA256SUMS.txt' },
            ],
          },
        };
      }
      return { ok: true, status: 200, data: { tag_name: 'v1.0.0', assets: [] } };
    },
    fetchBuffer: async (u) => {
      if (u.endsWith('SHA256SUMS.txt')) return { ok: true, status: 200, buffer: fs.readFileSync(hostPack.checksumPath) };
      return { ok: true, status: 200, buffer: fs.readFileSync(hostPack.tarballPath) };
    },
  });
  const pendingCheck = mgrEpoch.checkAllUpdates({ target: 'host' });
  await new Promise((r) => setImmediate(r));
  const applyRes = await mgrEpoch.applyHostUpdate();
  assert.equal(applyRes.ok, true);
  assert.equal(applyRes.applied, true);
  deferredHostCheck.resolve({
    ok: true,
    status: 200,
    data: { tag_name: 'v9.9.9', assets: [] },
  });
  const checkRes = await pendingCheck;
  assert.equal(checkRes.ok, true);
  assert.equal(checkRes.host.stagedVersion, hostPack.version);
  assert.notEqual(checkRes.host.latestVersion, '9.9.9');
  await mgrEpoch.dispose();

  // Scheduler startup and interval tick rejections log UPDATE_SCHEDULER_TICK_ERR (lines 1594, 1603).
  fs.writeFileSync(
    fx.trustedPath,
    JSON.stringify({
      schemaVersion: 1,
      hostSource: { owner: 'jaeseongs95', repo: 'extenra' },
      trustedOwners: ['jaeseongs95'],
      trustedRepos: [],
      requireSignedChecksums: false,
      autoUpdate: { enabled: true, checkIntervalHours: 1, autoApplyHost: false, autoApplyRestrictedPlugins: true },
    }),
    'utf8'
  );
  const schedDiags = [];
  let manifestCall = 0;
  const origSetTimeout = globalThis.setTimeout;
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const mgrSched = createUpdateManager({
    hostVersion: '3.6.0',
    buildSha8: 'old12345',
    hostDataDir: root,
    loaderScriptPath: fx.loaderPath,
    runtimeBaseDir: path.join(root, 'runtime'),
    addonsDir: fx.addonsDir,
    pluginsRootDir: fx.pluginsRootDir,
    pluginSourcesPath: fx.pluginSourcesPath,
    updateStatePath: fx.updateStatePath,
    trustedSourcesPath: fx.trustedPath,
    disableScheduler: false,
    initialDelayMs: 50,
    fetchJson: async () => ({ ok: true, status: 200, data: { tag_name: 'v3.6.0', assets: [] } }),
    loadRawManifestsAsync: async () => {
      manifestCall += 1;
      if (manifestCall % 2 === 0) {
        throw makeCodedError('E_TICK_FAIL', 'forced tick reject');
      }
      return [];
    },
    recordDiag: (level, code, detail) => schedDiags.push({ level, code, detail }),
  });
  const waitForTickErrs = async (expectedCount) => {
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
      const count = schedDiags.filter((d) => d.code === 'UPDATE_SCHEDULER_TICK_ERR' && d.detail === 'E_TICK_FAIL').length;
      if (count >= expectedCount) return;
      await new Promise((r) => origSetTimeout(r, 15));
    }
  };
  mgrSched.startScheduler();
  try {
    t.mock.timers.tick(50);
    await waitForTickErrs(1);
    t.mock.timers.tick(3600 * 1000);
    await waitForTickErrs(2);
  } finally {
    t.mock.timers.reset();
  }
  await mgrSched.dispose();
  const tickErrs = schedDiags.filter((d) => d.code === 'UPDATE_SCHEDULER_TICK_ERR' && d.detail === 'E_TICK_FAIL');
  assert.equal(tickErrs.length, 2, `expected 2 tick errors, got ${JSON.stringify(schedDiags)}`);
}));
