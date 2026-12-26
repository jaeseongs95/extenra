'use strict';

/**
 * Extenra v3.10.1 Regression Suite:
 * 1. In-place plugin update stages & backs up outside `plugins/` (`.extenra-plugin-sync`),
 *    never exposing `.extenra-stage.*` or `.extenra-bak.*` (`plugin.json`) inside `plugins/`,
 *    with strict symlink/junction/UNC/cross-device/shared-tmp guards and lock-leak prevention.
 * 2. Disabled plugin (`SKIPPED_DISABLED` / `DISABLED_IN_CONFIG`) renders accurate
 *    `config.json` disabled remote reason (never false "Not supported on Remote Web" / "원격 웹 미지원")
 *    and explicit `config.json` guidance on the Desktop disabled badge.
 * 3. Raw `AddonManifest.v3` fallback (`desktopActive === null`) preserves `hasConfigBridge`
 *    and `isOfflineConfigBridgeManifest` detection from `manifest.permissions.configBridge`.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const {
  PLUGIN_SYNC_WORK_DIR,
  resolvePluginSyncTempRoot,
  syncPluginDirectoryPreservingData,
  installAddonFromGitHub,
} = require('../../src/runtime/main/github-addon-installer');
const { createHostAdminService } = require('../../src/runtime/main/host-admin-service');
const { planAddonExecution } = require('../../src/core/lifecycle-coordinator');
const { createNodeFileSystemPort } = require('../../src/adapters/node-fs-port');
const { ANTIGRAVITY_HOST_PROFILE } = require('../../src/profiles/antigravity');
const { createHostSettingsUi } = require('../../src/runtime/renderer/host-settings-ui');
const { buildDeterministicTarGz } = require('../../scripts/pack-runtime-release');
const { computeRendererBundleSha256 } = require('../../src/runtime/shared/renderer-bundle-snapshot');

const LINK_TYPE_DIR = process.platform === 'win32' ? 'junction' : 'dir';

function createMiniElement(tagName, ownerDocument) {
  const attrs = new Map();
  const listeners = new Map();
  const children = [];
  const styleStore = new Map();
  const style = new Proxy(
    {
      setProperty(k, v) {
        styleStore.set(k, String(v));
      },
      removeProperty(k) {
        styleStore.delete(k);
      },
      getPropertyValue(k) {
        return styleStore.get(k) || '';
      },
    },
    {
      get(target, prop) {
        if (prop in target) return target[prop];
        const kebab = String(prop).replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
        return styleStore.get(kebab) || '';
      },
      set(target, prop, val) {
        if (prop in target) {
          target[prop] = val;
          return true;
        }
        const kebab = String(prop).replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
        if (val === '' || val === null || val === undefined) styleStore.delete(kebab);
        else styleStore.set(kebab, String(val));
        return true;
      },
    }
  );

  let shadowRoot = null;
  let textVal = '';

  const el = {
    nodeType: 1,
    tagName: String(tagName || 'DIV').toUpperCase(),
    ownerDocument,
    parentNode: null,
    parentElement: null,
    style,
    className: '',
    disabled: false,
    value: '',
    get isConnected() {
      let cur = el;
      while (cur) {
        if (cur === ownerDocument.body || cur === ownerDocument.documentElement) return true;
        cur = cur.parentNode;
      }
      return false;
    },
    get childNodes() {
      return children.slice();
    },
    get children() {
      return children.filter((c) => c && c.nodeType === 1);
    },
    get firstChild() {
      return children[0] || null;
    },
    get textContent() {
      if (children.length === 0) return textVal;
      return children.map((c) => (c.nodeType === 3 ? c.nodeValue : c.textContent)).join('');
    },
    set textContent(v) {
      children.length = 0;
      textVal = v === null || v === undefined ? '' : String(v);
    },
    setAttribute(k, v) {
      attrs.set(String(k), String(v));
      if (k === 'class') el.className = String(v);
    },
    getAttribute(k) {
      if (k === 'class') return el.className || null;
      return attrs.has(String(k)) ? attrs.get(String(k)) : null;
    },
    removeAttribute(k) {
      attrs.delete(String(k));
      if (k === 'class') el.className = '';
    },
    appendChild(child) {
      if (!child) return child;
      if (child.parentNode && typeof child.parentNode.removeChild === 'function') {
        child.parentNode.removeChild(child);
      }
      child.parentNode = el;
      child.parentElement = el.nodeType === 1 ? el : null;
      children.push(child);
      return child;
    },
    insertBefore(child, refNode) {
      if (!refNode) return el.appendChild(child);
      const idx = children.indexOf(refNode);
      if (idx === -1) return el.appendChild(child);
      if (child.parentNode && typeof child.parentNode.removeChild === 'function') {
        child.parentNode.removeChild(child);
      }
      child.parentNode = el;
      child.parentElement = el.nodeType === 1 ? el : null;
      children.splice(idx, 0, child);
      return child;
    },
    removeChild(child) {
      const idx = children.indexOf(child);
      if (idx !== -1) {
        children.splice(idx, 1);
        child.parentNode = null;
        child.parentElement = null;
      }
      return child;
    },
    cloneNode(deep = false) {
      const copy = createMiniElement(el.tagName, ownerDocument);
      copy.className = el.className;
      for (const [k, v] of attrs.entries()) copy.setAttribute(k, v);
      if (deep) {
        if (children.length === 0 && textVal) copy.textContent = textVal;
        for (const ch of children) {
          if (ch.nodeType === 3) copy.appendChild(ownerDocument.createTextNode(ch.nodeValue));
          else if (typeof ch.cloneNode === 'function') copy.appendChild(ch.cloneNode(true));
        }
      }
      return copy;
    },
    attachShadow() {
      if (!shadowRoot) {
        shadowRoot = createMiniElement('#shadow-root', ownerDocument);
        shadowRoot.nodeType = 11;
      }
      return shadowRoot;
    },
    get shadowRoot() {
      return shadowRoot;
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const arr = listeners.get(type);
      if (!arr) return;
      const idx = arr.indexOf(fn);
      if (idx !== -1) arr.splice(idx, 1);
    },
    dispatchClick() {
      const ev = {
        type: 'click',
        currentTarget: el,
        target: el,
        preventDefault() {},
        stopPropagation() {},
      };
      Object.defineProperty(ev, 'isTrusted', { value: true, writable: false, configurable: false });
      for (const fn of (listeners.get('click') || []).slice()) fn(ev);
    },
    getBoundingClientRect() {
      return { top: 0, left: 0, right: 200, bottom: 40, width: 200, height: 40 };
    },
    closest(sel) {
      let cur = el;
      while (cur && cur.nodeType === 1) {
        if (matchesMiniSelector(cur, sel)) return cur;
        cur = cur.parentElement;
      }
      return null;
    },
    querySelectorAll(sel) {
      const out = [];
      const parts = String(sel)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      function walk(node) {
        for (const ch of node.children || []) {
          if (parts.some((p) => matchesMiniSelector(ch, p))) out.push(ch);
          walk(ch);
        }
      }
      walk(el);
      return out;
    },
    querySelector(sel) {
      return el.querySelectorAll(sel)[0] || null;
    },
  };
  return el;
}

function matchesMiniSelector(el, sel) {
  if (!el || el.nodeType !== 1) return false;
  if (sel.startsWith('.')) {
    const cls = sel.slice(1);
    return String(el.className || '')
      .split(/\s+/)
      .includes(cls);
  }
  const attrExact = /^\[([^=\]]+)="([^"]*)"\]$/.exec(sel);
  if (attrExact) {
    return el.getAttribute(attrExact[1]) === attrExact[2];
  }
  const attrHas = /^\[([^=\]]+)\]$/.exec(sel);
  if (attrHas) {
    return el.getAttribute(attrHas[1]) !== null;
  }
  return el.tagName.toLowerCase() === sel.toLowerCase();
}

function createMiniSettingsDom(lang = 'ko') {
  const doc = {
    readyState: 'complete',
    createElement(tag) {
      return createMiniElement(tag, doc);
    },
    createTextNode(txt) {
      return { nodeType: 3, nodeValue: String(txt), textContent: String(txt), parentNode: null };
    },
    querySelectorAll(sel) {
      return doc.body.querySelectorAll(sel);
    },
    querySelector(sel) {
      return doc.body.querySelector(sel);
    },
  };
  doc.documentElement = createMiniElement('html', doc);
  doc.documentElement.lang = lang;
  doc.body = createMiniElement('body', doc);
  doc.documentElement.appendChild(doc.body);

  const modal = doc.createElement('div');
  modal.className = 'settings-modal-container';
  const split = doc.createElement('div');
  const sidebar = doc.createElement('div');
  const navGeneral = doc.createElement('button');
  navGeneral.textContent = '일반';
  const navModels = doc.createElement('button');
  navModels.textContent = '모델';
  sidebar.appendChild(navGeneral);
  sidebar.appendChild(navModels);
  const contentPane = doc.createElement('div');
  contentPane.getBoundingClientRect = () => ({ top: 0, left: 200, right: 900, bottom: 600, width: 700, height: 600 });
  const nativeBody = doc.createElement('div');
  nativeBody.textContent = 'Native Settings';
  contentPane.appendChild(nativeBody);
  split.appendChild(sidebar);
  split.appendChild(contentPane);
  modal.appendChild(split);
  doc.body.appendChild(modal);

  const storageMap = new Map();
  const win = {
    navigator: { language: lang },
    localStorage: {
      getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
      setItem: (k, v) => storageMap.set(k, String(v)),
    },
    getComputedStyle: () => ({ backgroundColor: 'transparent', color: '#cbd5e1' }),
  };
  return { doc, win };
}

test('TC-V3101-01: in-place plugin update isolates staging & backup outside plugins/ so .extenra-stage.* / .extenra-bak.* never appear in plugins/', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-v3101-stage-iso-'));
  try {
    const configDir = path.join(root, '.gemini', 'config');
    const pluginsDir = path.join(configDir, 'plugins');
    const addonsDir = path.join(root, '.gemini', 'antigravity', 'addons.d');
    fs.mkdirSync(pluginsDir, { recursive: true });
    fs.mkdirSync(addonsDir, { recursive: true });

    const pluginId = 'demo-mcp-manager';
    const targetPluginDir = path.join(pluginsDir, pluginId);
    fs.mkdirSync(path.join(targetPluginDir, 'dist'), { recursive: true });
    fs.mkdirSync(path.join(targetPluginDir, 'data'), { recursive: true });
    fs.writeFileSync(
      path.join(targetPluginDir, 'plugin.json'),
      JSON.stringify({ name: pluginId, version: '1.0.0' }, null, 2) + '\n',
      'utf8'
    );
    fs.writeFileSync(path.join(targetPluginDir, 'dist', 'renderer.js'), 'export default () => 1;\n', 'utf8');
    fs.writeFileSync(path.join(targetPluginDir, 'data', 'state.json'), '{"saved":true}\n', 'utf8');

    // Plant crashed orphan temp dirs in BOTH legacy plugins/ and external .extenra-plugin-sync/
    const legacyOrphanStage = path.join(pluginsDir, `.${pluginId}.extenra-stage.99999999.deadbeef`);
    const externalSyncDir = path.join(configDir, PLUGIN_SYNC_WORK_DIR);
    const externalOrphanBak = path.join(externalSyncDir, `.${pluginId}.extenra-bak.99999999.deadcafe`);
    fs.mkdirSync(legacyOrphanStage, { recursive: true });
    fs.mkdirSync(externalOrphanBak, { recursive: true });

    const stagedNext = path.join(root, 'incoming-v110');
    fs.mkdirSync(path.join(stagedNext, 'dist'), { recursive: true });
    fs.writeFileSync(
      path.join(stagedNext, 'plugin.json'),
      JSON.stringify({ name: pluginId, version: '1.1.0' }, null, 2) + '\n',
      'utf8'
    );
    fs.writeFileSync(path.join(stagedNext, 'dist', 'renderer.js'), 'export default () => 2;\n', 'utf8');

    // Intercept every mkdirSync / copyFileSync / rename inside pluginsDir to prove zero stage/backup exposure
    const observedPluginSubdirs = new Set();
    const recordIfInsidePlugins = (candidatePath) => {
      const rel = path.relative(pluginsDir, path.resolve(String(candidatePath)));
      if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
        const topSeg = rel.split(path.sep)[0];
        // Ignore the pre-planted legacy orphan being swept
        if (topSeg !== path.basename(legacyOrphanStage)) {
          observedPluginSubdirs.add(topSeg);
        }
      }
    };

    let observedExternalStageDuringSwap = false;
    let observedExternalBackupDuringSwap = false;
    const spiedFsSync = {
      ...fs,
      mkdirSync(p, o) {
        recordIfInsidePlugins(p);
        return fs.mkdirSync(p, o);
      },
      copyFileSync(s, d) {
        recordIfInsidePlugins(d);
        return fs.copyFileSync(s, d);
      },
    };
    const spiedFsPromises = {
      ...fs.promises,
      async rename(s, d) {
        recordIfInsidePlugins(s);
        recordIfInsidePlugins(d);
        if (String(d).includes('.extenra-bak.')) {
          observedExternalBackupDuringSwap = path.dirname(path.resolve(d)) === path.resolve(externalSyncDir);
        }
        if (String(s).includes('.extenra-stage.')) {
          observedExternalStageDuringSwap = path.dirname(path.resolve(s)) === path.resolve(externalSyncDir);
        }
        return fs.promises.rename(s, d);
      },
    };

    const res = await syncPluginDirectoryPreservingData(stagedNext, targetPluginDir, {
      fsSync: spiedFsSync,
      fsPromises: spiedFsPromises,
    });
    assert.equal(res.mode, 'atomic-swap');
    assert.equal(res.backupCleaned, true);
    assert.equal(observedExternalStageDuringSwap, true, 'stageDir must live in external .extenra-plugin-sync');
    assert.equal(observedExternalBackupDuringSwap, true, 'backupDir must live in external .extenra-plugin-sync');

    for (const seen of observedPluginSubdirs) {
      assert.equal(
        seen.includes('.extenra-stage.') || seen.includes('.extenra-bak.'),
        false,
        `Temporary plugin directory leaked into plugins/: ${seen}`
      );
    }

    // Both legacy and external orphan dirs swept, and empty .extenra-plugin-sync cleaned up
    assert.equal(fs.existsSync(legacyOrphanStage), false);
    assert.equal(fs.existsSync(externalOrphanBak), false);
    assert.equal(fs.existsSync(externalSyncDir), false);
    assert.equal(fs.readFileSync(path.join(targetPluginDir, 'dist', 'renderer.js'), 'utf8'), 'export default () => 2;\n');
    assert.equal(fs.readFileSync(path.join(targetPluginDir, 'data', 'state.json'), 'utf8'), '{"saved":true}\n');

    // End-to-end installAddonFromGitHub in-place update also keeps plugins/ free of temp dirs
    const rendererV120 = 'module.exports = () => "v120";\n';
    const rendererV120Buf = Buffer.from(rendererV120, 'utf8');
    const rendererBundleSha = computeRendererBundleSha256(
      new Map([['renderer.js', { buf: rendererV120Buf, sha256: crypto.hash('sha256', rendererV120Buf, 'hex') }]]),
      'cjs',
      'renderer.js'
    );
    const manifestV120 = {
      schemaVersion: 4,
      pluginId,
      displayName: 'Demo MCP Manager',
      version: '1.2.0',
      trustLevel: 'restricted',
      capabilities: ['renderer'],
      entry: { rendererBundle: { rootDir: 'dist', entryFile: 'renderer.js', format: 'cjs' } },
      integrity: { rendererBundleSha256: rendererBundleSha },
      update: { github: 'jaeseongs95/demo-mcp-manager' },
    };
    fs.writeFileSync(
      path.join(addonsDir, `${pluginId}.json`),
      JSON.stringify({ ...manifestV120, version: '1.1.0' }, null, 2) + '\n',
      'utf8'
    );
    const tarBuf = buildDeterministicTarGz([
      { name: 'repo-v1.2.0/addon-manifest.v4.json', content: JSON.stringify(manifestV120, null, 2) + '\n' },
      { name: 'repo-v1.2.0/plugin.json', content: JSON.stringify({ name: pluginId, version: '1.2.0' }) + '\n' },
      { name: 'repo-v1.2.0/dist/renderer.js', content: rendererV120 },
    ]);
    const tarSha = crypto.createHash('sha256').update(tarBuf).digest('hex');

    const ghRes = await installAddonFromGitHub({
      repoUrl: 'https://github.com/jaeseongs95/demo-mcp-manager',
      expectedPluginId: pluginId,
      addonsDir,
      pluginsRootDir: pluginsDir,
      profile: ANTIGRAVITY_HOST_PROFILE,
      trustedSourcesPolicy: {
        schemaVersion: 1,
        mode: 'strict',
        allowPrerelease: false,
        requireImmutableRelease: true,
        requireSignedRelease: false,
        trustedOwners: ['jaeseongs95'],
        trustedRepos: [],
      },
      fetchJson: async () => ({
        ok: true,
        status: 200,
        data: {
          tag_name: 'v1.2.0',
          draft: false,
          prerelease: false,
          assets: [
            {
              name: `${pluginId}-v1.2.0.tar.gz`,
              browser_download_url: `https://github.com/jaeseongs95/demo-mcp-manager/releases/download/v1.2.0/${pluginId}-v1.2.0.tar.gz`,
              digest: `sha256:${tarSha}`,
            },
          ],
        },
      }),
      fetchBuffer: async () => ({ ok: true, status: 200, buffer: tarBuf }),
    });
    assert.equal(ghRes.ok, true);
    assert.equal(ghRes.version, '1.2.0');
    assert.deepEqual(fs.readdirSync(pluginsDir), [pluginId]);
    assert.equal(fs.existsSync(externalSyncDir), false);
    assert.equal(fs.readFileSync(path.join(targetPluginDir, 'data', 'state.json'), 'utf8'), '{"saved":true}\n');
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 40 });
  }
});

test('TC-V3101-02: resolvePluginSyncTempRoot enforces symlink/junction/UNC/lock-release and cross-device/read-only/shared-tmp boundaries', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-v3101-temproot-'));
  try {
    const configDir = path.join(root, 'cfg');
    const pluginsDir = path.join(configDir, 'plugins');
    fs.mkdirSync(pluginsDir, { recursive: true });

    const stagedSrc = path.join(root, 'staged');
    fs.mkdirSync(stagedSrc, { recursive: true });
    fs.writeFileSync(path.join(stagedSrc, 'index.js'), 'ok\n', 'utf8');

    // 1. Explicit tempRootDir works when safe, rejects mixed-slash UNC & NTFS junction without leaking sync lock
    const customTemp = path.join(root, 'custom-sync-work');
    const resolvedExplicit = resolvePluginSyncTempRoot(pluginsDir, { tempRootDir: customTemp });
    assert.equal(resolvedExplicit, path.resolve(customTemp));

    assert.throws(
      () => resolvePluginSyncTempRoot('\\/evil.example/share/plugins'),
      /ERR_PLUGIN_DIR_NON_REGULAR_OR_SYMLINK/
    );
    assert.throws(
      () => resolvePluginSyncTempRoot(pluginsDir, { tempRootDir: '\\/evil.example/share/sync' }),
      /ERR_PLUGIN_DIR_NON_REGULAR_OR_SYMLINK/
    );

    const outsideDir = path.join(root, 'outside');
    fs.mkdirSync(outsideDir, { recursive: true });
    const juncWorkDir = path.join(configDir, PLUGIN_SYNC_WORK_DIR);
    fs.symlinkSync(outsideDir, juncWorkDir, LINK_TYPE_DIR);

    await assert.rejects(
      () => syncPluginDirectoryPreservingData(stagedSrc, path.join(pluginsDir, 'plug-a')),
      /ERR_PLUGIN_DIR_NON_REGULAR_OR_SYMLINK/
    );
    // Sync lock must NOT leak when tempRootDir validation fails
    assert.deepEqual(fs.readdirSync(pluginsDir), []);
    fs.rmSync(juncWorkDir, { recursive: true, force: true });

    // 2. Regular file planted at .extenra-plugin-sync also fails closed
    fs.writeFileSync(juncWorkDir, 'not-a-dir', 'utf8');
    assert.throws(
      () => resolvePluginSyncTempRoot(pluginsDir),
      /ERR_PLUGIN_DIR_NON_REGULAR_OR_SYMLINK/
    );
    fs.unlinkSync(juncWorkDir);

    // 3. Post-mkdir TOCTOU symlink replacement fails closed
    let lstatCalls = 0;
    assert.throws(
      () =>
        resolvePluginSyncTempRoot(pluginsDir, {
          fsSync: {
            ...fs,
            mkdirSync() {},
            lstatSync(p) {
              if (path.resolve(p) === path.resolve(juncWorkDir)) {
                lstatCalls += 1;
                if (lstatCalls === 1) {
                  throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
                }
                return { isSymbolicLink: () => true, isDirectory: () => false };
              }
              return fs.lstatSync(p);
            },
          },
        }),
      /ERR_PLUGIN_DIR_NON_REGULAR_OR_SYMLINK/
    );

    // 4. EACCES / EROFS on grandParent falls back cleanly to parentDir
    const roFallback = resolvePluginSyncTempRoot(pluginsDir, {
      fsSync: {
        ...fs,
        mkdirSync(p, o) {
          if (path.resolve(p) === path.resolve(juncWorkDir)) {
            throw Object.assign(new Error('EROFS'), { code: 'EROFS' });
          }
          return fs.mkdirSync(p, o);
        },
      },
    });
    assert.equal(roFallback, path.resolve(pluginsDir));

    // 5. Cross-filesystem mountpoint (different non-zero st.dev) cleans candidateRoot & falls back to parentDir
    const xdevFallback = resolvePluginSyncTempRoot(pluginsDir, {
      fsSync: {
        ...fs,
        lstatSync(p) {
          const st = fs.lstatSync(p);
          const resolved = path.resolve(p);
          if (resolved === path.resolve(pluginsDir)) {
            return Object.assign(Object.create(Object.getPrototypeOf(st)), st, { dev: 101 });
          }
          if (resolved === path.resolve(juncWorkDir)) {
            return Object.assign(Object.create(Object.getPrototypeOf(st)), st, { dev: 202 });
          }
          return st;
        },
      },
    });
    assert.equal(xdevFallback, path.resolve(pluginsDir));
    assert.equal(fs.existsSync(juncWorkDir), false);

    // 6. Direct child of os.tmpdir() avoids creating shared .extenra-plugin-sync in os.tmpdir();
    //    dev=0 stat & unresolvable realpathSync(os.tmpdir()) preserve sibling staging safely
    assert.equal(resolvePluginSyncTempRoot(root), path.resolve(root));
    const devZeroResolved = resolvePluginSyncTempRoot(pluginsDir, {
      fsSync: {
        ...fs,
        realpathSync() {
          throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
        },
        lstatSync(p) {
          const st = fs.lstatSync(p);
          return Object.assign(Object.create(Object.getPrototypeOf(st)), st, { dev: 0 });
        },
      },
    });
    assert.equal(devZeroResolved, path.resolve(juncWorkDir));
    fs.rmdirSync(juncWorkDir);

    // 7. Unsafe stagedDir & post-mkdirSync ancestor junction race in syncPluginDirectoryPreservingData fail closed
    await assert.rejects(
      () => syncPluginDirectoryPreservingData('\\/evil.example/share/staged', path.join(pluginsDir, 'plug-u')),
      /ERR_PLUGIN_DIR_NON_REGULAR_OR_SYMLINK/
    );
    const raceParent = path.join(root, 'race-parent');
    await assert.rejects(
      () =>
        syncPluginDirectoryPreservingData(stagedSrc, path.join(raceParent, 'plug-r'), {
          fsSync: {
            ...fs,
            mkdirSync(p, o) {
              if (path.resolve(p) === path.resolve(raceParent)) {
                fs.symlinkSync(outsideDir, raceParent, LINK_TYPE_DIR);
                return;
              }
              return fs.mkdirSync(p, o);
            },
          },
        }),
      /ERR_PLUGIN_DIR_NON_REGULAR_OR_SYMLINK/
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 40 });
  }
});

test('TC-V3101-03: disabled AddonManifest.v4 plugin preserves configBridge badge and displays config.json disabled reason on Desktop & Remote Web UI', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-v3101-ui-dis-'));
  try {
    const hostDataDir = path.join(root, 'antigravity');
    const addonsDir = path.join(hostDataDir, 'addons.d');
    const pluginsRootDir = path.join(root, 'config', 'plugins');
    const trustPolicyPath = path.join(hostDataDir, 'trust-policy.json');
    fs.mkdirSync(addonsDir, { recursive: true });
    fs.mkdirSync(pluginsRootDir, { recursive: true });

    const rendererCode = 'module.exports = function activate() {};\n';
    const rendererBuf = Buffer.from(rendererCode, 'utf8');
    const rendererBundleSha = computeRendererBundleSha256(
      new Map([['renderer.js', { buf: rendererBuf, sha256: crypto.hash('sha256', rendererBuf, 'hex') }]]),
      'cjs',
      'renderer.js'
    );

    // Plugin 1: Remote-capable v4 plugin with permissions.configBridge (no top-level configBridge), disabled in config.json
    const mcpPluginId = 'mcp-manager-v3';
    fs.mkdirSync(path.join(pluginsRootDir, mcpPluginId, 'dist'), { recursive: true });
    fs.writeFileSync(path.join(pluginsRootDir, mcpPluginId, 'dist', 'renderer.js'), rendererCode, 'utf8');
    const rawV3RemoteManifest = {
      schemaVersion: 4,
      pluginId: mcpPluginId,
      displayName: 'MCP Manager V3',
      version: '4.10.5',
      trustLevel: 'trusted',
      compatibility: {
        hostProfiles: ['antigravity-desktop', 'antigravity-remote-web'],
      },
      capabilities: ['renderer'],
      entry: { rendererBundle: { rootDir: 'dist', entryFile: 'renderer.js', format: 'cjs' } },
      permissions: {
        configBridge: {
          scopes: [{ scopeId: 'antigravity:mcp-config', access: 'rw' }],
        },
      },
    };

    // Plugin 2: Desktop-excluded v4 plugin with permissions.configBridge (desktopActive === null) and NO explicit remote opt-in
    const localOnlyId = 'local-cfg-v3';
    fs.mkdirSync(path.join(pluginsRootDir, localOnlyId, 'dist'), { recursive: true });
    fs.writeFileSync(path.join(pluginsRootDir, localOnlyId, 'dist', 'renderer.js'), rendererCode, 'utf8');
    const rawV3OfflineCfgManifest = {
      schemaVersion: 4,
      pluginId: localOnlyId,
      displayName: 'Local Config V3',
      version: '1.0.0',
      trustLevel: 'trusted',
      compatibility: {
        excludeHostProfiles: ['antigravity-desktop'],
      },
      capabilities: ['renderer'],
      entry: { rendererBundle: { rootDir: 'dist', entryFile: 'renderer.js', format: 'cjs' } },
      permissions: {
        configBridge: {
          scopes: [{ scopeId: 'antigravity:mcp-config', access: 'ro' }],
        },
      },
    };

    fs.writeFileSync(path.join(addonsDir, `${mcpPluginId}.json`), JSON.stringify(rawV3RemoteManifest), 'utf8');
    fs.writeFileSync(path.join(addonsDir, `${localOnlyId}.json`), JSON.stringify(rawV3OfflineCfgManifest), 'utf8');
    fs.writeFileSync(
      trustPolicyPath,
      JSON.stringify({
        schemaVersion: 2,
        approved: {
          [mcpPluginId]: { pluginId: mcpPluginId, version: '4.10.5', rendererMode: 'bundle', rendererBundleSha256: rendererBundleSha },
          [localOnlyId]: { pluginId: localOnlyId, version: '1.0.0', rendererMode: 'bundle', rendererBundleSha256: rendererBundleSha },
        },
      }),
      'utf8'
    );

    const rawEntries = [
      { source: path.join(addonsDir, `${mcpPluginId}.json`), manifest: rawV3RemoteManifest },
      { source: path.join(addonsDir, `${localOnlyId}.json`), manifest: rawV3OfflineCfgManifest },
    ];
    const fsPort = createNodeFileSystemPort();
    const isEnabled = (id) => id !== mcpPluginId;

    const adminService = createHostAdminService({
      hostVersion: '3.10.1',
      buildSha8: '3101abcd',
      profile: ANTIGRAVITY_HOST_PROFILE,
      addonsDir,
      pluginsRootDir,
      trustPolicyPath,
      fsPort,
      isEnabledInDesktopConfig: isEnabled,
      loadRawManifests: () => rawEntries,
      planDesktopAddons: () =>
        planAddonExecution(rawEntries, {
          pluginsRootDir,
          checkFilesExist: true,
          hostProfileId: ANTIGRAVITY_HOST_PROFILE.id,
          supportedCapabilities: ANTIGRAVITY_HOST_PROFILE.supportedCapabilities,
          forbiddenNetHosts: ANTIGRAVITY_HOST_PROFILE.forbiddenNetHosts,
          hostVersion: '3.10.1',
          strictTrustPolicy: true,
          fsPort,
          isEnabled,
        }),
      readCurrentPolicy: () => JSON.parse(fs.readFileSync(trustPolicyPath, 'utf8')),
    });

    const state = adminService.getState();
    const mcpState = state.addons.find((a) => a.pluginId === mcpPluginId);
    const localCfgState = state.addons.find((a) => a.pluginId === localOnlyId);
    assert.ok(mcpState);
    assert.equal(mcpState.desktopStatus, 'disabled');
    assert.equal(mcpState.desktopReason, 'SKIPPED_DISABLED');
    assert.equal(mcpState.remoteBlockedReason, 'SKIPPED_DISABLED');
    assert.equal(mcpState.hasConfigBridge, true, 'Raw v3 permissions.configBridge must set hasConfigBridge: true when disabled');

    assert.ok(localCfgState);
    assert.equal(localCfgState.desktopStatus, 'rejected');
    assert.equal(localCfgState.hasConfigBridge, true);
    assert.equal(
      localCfgState.remoteBlockedReason,
      'ERR_REMOTE_REQUIRES_LOCAL_CONFIG_BRIDGE',
      'isOfflineConfigBridgeManifest must also detect raw v3 permissions.configBridge'
    );

    // Also include a synthetic custom-disabled entry to verify non-config disabled badge fallback
    const uiState = {
      ...state,
      addons: [
        ...state.addons,
        {
          pluginId: 'custom-disabled-addon',
          displayName: 'Custom Disabled',
          version: '1.0.0',
          desktopStatus: 'disabled',
          desktopReason: 'MANUAL_HOLD',
          trustLevel: 'restricted',
          capabilities: ['renderer'],
          hasSettingsBridge: false,
          hasConfigBridge: false,
          remoteEligible: false,
          remoteEnabled: false,
          remoteToggleable: false,
          remoteBlockedReason: 'SKIPPED_DISABLED',
        },
      ],
    };

    const { doc, win } = createMiniSettingsDom('ko');
    const ui = createHostSettingsUi(doc, win, {
      settingsUi: ANTIGRAVITY_HOST_PROFILE.settingsUi,
      hostBridge: {
        getHostAdminState: async () => uiState,
      },
    });
    assert.equal(ui.ensureMount(), true);
    assert.equal(ui.openPanel(), true);
    await ui.refresh();

    const sr = ui.getClosedShadowRoots()[0];
    const mcpCard = sr.querySelector(`[data-plugin-id="${mcpPluginId}"]`);
    assert.ok(mcpCard);

    // Korean assertions: never "원격 웹 미지원", shows config.json disabled label + desktop badge + 구성 브리지 badge
    const koHint = mcpCard.querySelector('.ah-toggle-hint').textContent;
    assert.equal(koHint, 'config.json에서 비활성화됨');
    assert.equal(koHint.includes('미지원'), false);

    const koStatusBadge = mcpCard.querySelector('[data-ah-status-reason="SKIPPED_DISABLED"]');
    assert.ok(koStatusBadge, 'Desktop disabled badge must expose data-ah-status-reason');
    assert.equal(koStatusBadge.textContent, '비활성 (config.json)');
    assert.ok(koStatusBadge.getAttribute('title').includes('config.json'));

    const koBadgeTexts = mcpCard.querySelectorAll('.ah-badge').map((b) => b.textContent);
    assert.ok(koBadgeTexts.includes('구성 브리지'), `Expected 구성 브리지 badge, got: ${JSON.stringify(koBadgeTexts)}`);

    const customCardKo = sr.querySelector('[data-plugin-id="custom-disabled-addon"]');
    assert.equal(customCardKo.querySelector('[data-ah-status-reason]'), null);
    assert.equal(customCardKo.querySelectorAll('.ah-badge')[0].textContent, '비활성');

    // Switch to English and verify parity
    ui.setLanguage('en');
    const mcpCardEn = sr.querySelector(`[data-plugin-id="${mcpPluginId}"]`);
    const enHint = mcpCardEn.querySelector('.ah-toggle-hint').textContent;
    assert.equal(enHint, 'Disabled in config.json');
    assert.equal(enHint.includes('Not supported'), false);

    const enStatusBadge = mcpCardEn.querySelector('[data-ah-status-reason="SKIPPED_DISABLED"]');
    assert.ok(enStatusBadge);
    assert.equal(enStatusBadge.textContent, 'Disabled (config.json)');
    assert.ok(enStatusBadge.getAttribute('title').includes('config.json'));

    const enBadgeTexts = mcpCardEn.querySelectorAll('.ah-badge').map((b) => b.textContent);
    assert.ok(enBadgeTexts.includes('Config'), `Expected Config badge, got: ${JSON.stringify(enBadgeTexts)}`);

    ui.dispose();
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 40 });
  }
});
