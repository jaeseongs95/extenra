'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  fs,
  path,
  acorn,
  EXTENSION_CONTENT_SCRIPT_FILENAME,
  verifyRemoteBundleAst,
  buildDistRemote,
  makeTmpDir,
} = require('./v23-remote-web-adapter.helpers');
veridgerKind('SEC');

test('TC-RW-009: build-remote.js produces deterministic host-only bundles, MV3 extension, and enforces expanded Acorn AST security gate', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0007', () => {
  // Negative AST security checks (direct + computed + global/Reflect + v2.6.0 TrustedTypes/CSP sinks)
  assert.equal(verifyRemoteBundleAst('el.innerHTML = "<b>x</b>";').ok, false);
  assert.equal(verifyRemoteBundleAst('el["outerHTML"] = "x";').ok, false);
  assert.equal(verifyRemoteBundleAst('el.setHTMLUnsafe("<b>x</b>");').ok, false);
  assert.equal(verifyRemoteBundleAst('frame.srcdoc = "<p>x</p>";').ok, false);
  assert.equal(verifyRemoteBundleAst('range.createContextualFragment("<b>x</b>");').ok, false);
  assert.equal(verifyRemoteBundleAst('parser.parseFromString("<b>x</b>", "text/html");').ok, false);
  assert.equal(verifyRemoteBundleAst('document.write("x");').ok, false);
  assert.equal(verifyRemoteBundleAst('document["write"]("x");').ok, false);
  assert.equal(verifyRemoteBundleAst('document["writeln"]("x");').ok, false);
  assert.equal(verifyRemoteBundleAst('window.document["write"]("x");').ok, false);
  assert.equal(verifyRemoteBundleAst('eval("1+1");').ok, false);
  assert.equal(verifyRemoteBundleAst('window.eval("1+1");').ok, false);
  assert.equal(verifyRemoteBundleAst('globalThis["eval"]("1+1");').ok, false);
  assert.equal(verifyRemoteBundleAst('new Function("return 1")();').ok, false);
  assert.equal(verifyRemoteBundleAst('new window.Function("return 1")();').ok, false);
  assert.equal(verifyRemoteBundleAst('Reflect.construct(Function, ["return 1"]);').ok, false);
  assert.equal(verifyRemoteBundleAst('Reflect.apply(eval, null, ["1"]);').ok, false);
  assert.equal(verifyRemoteBundleAst('require("node:fs");').ok, false);
  assert.equal(verifyRemoteBundleAst('trustedTypes.createPolicy("default", {});').ok, false);
  assert.equal(verifyRemoteBundleAst('trustedTypes["createPolicy"]("default", {});').ok, false);
  assert.equal(verifyRemoteBundleAst('trustedTypes.createPolicy(`default`, {});').ok, false);
  assert.equal(verifyRemoteBundleAst('setTimeout("alert(1)", 0);').ok, false);
  assert.equal(verifyRemoteBundleAst('window.setInterval(`tick()`, 50);').ok, false);
  assert.equal(verifyRemoteBundleAst('document.createElement("script");').ok, false);
  assert.equal(verifyRemoteBundleAst('document.createElementNS("http://www.w3.org/1999/xhtml", "script");').ok, false);
  assert.equal(verifyRemoteBundleAst('new Worker("worker.js");').ok, false);
  assert.equal(verifyRemoteBundleAst('new window.SharedWorker("shared.js");').ok, false);
  assert.equal(verifyRemoteBundleAst('el.setAttribute("onclick", "alert(1)");').ok, false);
  assert.equal(verifyRemoteBundleAst('el.setAttributeNS(null, "onload", "alert(1)");').ok, false);

  // Positive AST checks for legitimate browser calls
  assert.equal(
    verifyRemoteBundleAst('setTimeout(function() {}, 10); document.createElement("div"); el.setAttribute("data-onclick", "1");').ok,
    true
  );

  const dirA = makeTmpDir('agy-v26-dist-a-');
  const dirB = makeTmpDir('agy-v26-dist-b-');
  try {
    const resA = buildDistRemote({ targetDir: dirA, noAddons: true, hostVersion: '2.6.0' });
    const resB = buildDistRemote({ targetDir: dirB, noAddons: true, hostVersion: '2.6.0' });
    assert.equal(resA.ok, true);
    assert.equal(resA.buildManifest.mode, 'host-only');
    assert.equal(resA.buildManifest.addonCount, 0);
    assert.equal(resA.buildManifest.buildSha256, resB.buildManifest.buildSha256);

    const userJs = fs.readFileSync(path.join(dirA, 'antigravity-remote.user.js'), 'utf8');
    assert.ok(userJs.includes('// @match        https://antigravity.google.com/*'));
    assert.ok(userJs.includes('// @inject-into  content'));
    assert.ok(userJs.includes('// @grant        GM_getValue'));
    assert.ok(userJs.includes('// @grant        GM_setValue'));
    assert.ok(userJs.includes('// @grant        GM_deleteValue'));
    assert.equal(resA.buildManifest.userscript.injectInto, 'content');

    // v2.7.0 modular @require host library & .meta.js are deterministic and AST-clean
    const hostLibA = fs.readFileSync(path.join(dirA, 'antigravity-remote-host.lib.js'), 'utf8');
    const hostLibB = fs.readFileSync(path.join(dirB, 'antigravity-remote-host.lib.js'), 'utf8');
    const metaA = fs.readFileSync(path.join(dirA, 'antigravity-remote.meta.js'), 'utf8');
    const metaB = fs.readFileSync(path.join(dirB, 'antigravity-remote.meta.js'), 'utf8');
    assert.equal(hostLibA, hostLibB);
    assert.equal(metaA, metaB);
    assert.equal(hostLibA.includes('==UserScript=='), false);
    assert.ok(metaA.includes('// ==UserScript=='));
    assert.ok(metaA.includes('// @inject-into  content'));
    assert.equal(verifyRemoteBundleAst(hostLibA, { isHostBundle: true }).ok, true);
    assert.doesNotThrow(() => acorn.parse(hostLibA, { ecmaVersion: 'latest', sourceType: 'script' }));

    // MV3 unpacked browser extension output is deterministic, AST-clean, and ISOLATED world
    const extManifestRawA = fs.readFileSync(path.join(dirA, 'extension', 'manifest.json'), 'utf8');
    const extManifestRawB = fs.readFileSync(path.join(dirB, 'extension', 'manifest.json'), 'utf8');
    const extScriptA = fs.readFileSync(path.join(dirA, 'extension', EXTENSION_CONTENT_SCRIPT_FILENAME), 'utf8');
    const extScriptB = fs.readFileSync(path.join(dirB, 'extension', EXTENSION_CONTENT_SCRIPT_FILENAME), 'utf8');
    assert.equal(extManifestRawA, extManifestRawB);
    assert.equal(extScriptA, extScriptB);
    const extManifest = JSON.parse(extManifestRawA);
    const expectedContentSha8 = resA.buildManifest.files[`extension/${EXTENSION_CONTENT_SCRIPT_FILENAME}`].slice(0, 8);
    assert.equal(extManifest.manifest_version, 3);
    assert.equal(extManifest.version, '2.6.0');
    assert.equal(extManifest.version_name, `2.6.0 (${expectedContentSha8})`);
    assert.equal(resA.buildManifest.extension.versionName, extManifest.version_name);
    assert.equal(extManifest.content_scripts[0].world, 'ISOLATED');
    assert.deepEqual(extManifest.content_scripts[0].js, [EXTENSION_CONTENT_SCRIPT_FILENAME]);
    assert.deepEqual(extManifest.permissions, ['storage']);
    assert.equal('host_permissions' in extManifest, false);
    assert.equal('background' in extManifest, false);
    assert.equal('web_accessible_resources' in extManifest, false);
    const extAst = verifyRemoteBundleAst(extScriptA, { isHostBundle: true });
    assert.equal(extAst.ok, true, `extension content-script AST failed: ${JSON.stringify(extAst.violations)}`);
    assert.doesNotThrow(() => acorn.parse(extScriptA, { ecmaVersion: 'latest', sourceType: 'script' }));

    // v5.0.0 retired bookmarklet generation completely; bookmarklet.txt is never emitted and stale legacy bookmarklet.txt is pruned
    assert.equal(fs.existsSync(path.join(dirA, 'bookmarklet.txt')), false);
    assert.equal('bookmarklet' in resA.buildManifest, false);

    // In-place rebuild prunes stale legacy bookmarklet.txt without deleting extension dir
    fs.writeFileSync(path.join(dirA, 'bookmarklet.txt'), 'javascript:void(0);', 'utf8');
    const rebuildRes = buildDistRemote({ targetDir: dirA, noAddons: true, hostVersion: '5.0.0' });
    assert.equal(rebuildRes.ok, true);
    assert.equal(fs.existsSync(path.join(dirA, 'bookmarklet.txt')), false);
    assert.equal(fs.existsSync(path.join(dirA, 'extension', 'manifest.json')), true);
  } finally {
    fs.rmSync(dirA, { recursive: true, force: true });
    fs.rmSync(dirB, { recursive: true, force: true });
  }
}));
