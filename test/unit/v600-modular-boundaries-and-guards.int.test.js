'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const { assert, verifyRemoteBundleAst, REMOTE_PARAM_STR } = require('./v600-modular-boundaries-and-guards.helpers');
veridgerKind('INT');

test('TC-V600-36: verifyRemoteBundleAst blocks host-closure descriptors, registerModules param capture, dangerous JSON keys/BigInt, and computed boot warn members', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-INT-0009', () => {
  const validBody = `function(${REMOTE_PARAM_STR}) { 'use strict'; module.exports = function() {}; }`;

  // 1. Host bundle descriptor inside host closure capturing __capturedGm
  const hostClosureSrc = `
    (function(__hostMods, __packedAddons) {
      'use strict';
      const __capturedGm = { GM_xmlhttpRequest() {} };
      const PACKED_ADDONS = Object.freeze([{
        pluginMeta: { pluginId: "com.ex.hcap" },
        entryKey: "index.js",
        registerModules: function(defineJs, defineJson) {
          'use strict';
          defineJs("index.js", function(${REMOTE_PARAM_STR}) {
            'use strict';
            module.exports = function() { __capturedGm.GM_xmlhttpRequest({}); };
          });
        }
      }]);
      void PACKED_ADDONS;
    })({}, Object.freeze([]));
  `;
  assert.equal(verifyRemoteBundleAst(hostClosureSrc, { isHostBundle: true }).ok, false);

  // 1b. Host bundle canonical 2nd IIFE argument capturing top-level outer binding or registerModules params (defineJs/defineJson)
  const hostOuterLexicalSrc = `
    const __leakedSecret = { token: 'secret' };
    (function(__hostMods, __packedAddons) {
      'use strict';
      void __hostMods;
      void __packedAddons;
    })({}, Object.freeze([{
      pluginMeta: { pluginId: "com.ex.outercap" },
      entryKey: "index.js",
      registerModules: function(defineJs, defineJson) {
        'use strict';
        defineJs("index.js", function(${REMOTE_PARAM_STR}) {
          'use strict';
          module.exports = function() { return __leakedSecret.token; };
        });
      }
    }]));
  `;
  const outerLexRes = verifyRemoteBundleAst(hostOuterLexicalSrc, { isHostBundle: true });
  assert.equal(outerLexRes.ok, false);
  assert.ok(outerLexRes.violations.some((v) => v.includes('FORBIDDEN_OUTER_LEXICAL_CAPTURE')));

  const hostDefineParamCaptureSrc = `
    (function(__hostMods, __packedAddons) {
      'use strict';
      void __hostMods;
      void __packedAddons;
    })({}, Object.freeze([{
      pluginMeta: { pluginId: "com.ex.defparamcap" },
      entryKey: "index.js",
      registerModules: function(defineJs, defineJson) {
        'use strict';
        defineJs("index.js", function(${REMOTE_PARAM_STR}) {
          'use strict';
          module.exports = function() { return [defineJs, defineJson]; };
        });
      }
    }]));
  `;
  const defParamRes = verifyRemoteBundleAst(hostDefineParamCaptureSrc, { isHostBundle: true });
  assert.equal(defParamRes.ok, false);
  assert.ok(defParamRes.violations.some((v) => v.includes('FORBIDDEN_OUTER_LEXICAL_CAPTURE')));

  // 2. Non-host module capturing registerModules parameter defineJs / defineJson
  const captureDefineJsSrc = `
    (function(d) {
      'use strict';
      const rt = globalThis.__addonHostRemoteRuntime;
      if (!rt) { return; }
      rt.registerAddon(d);
    })({
      pluginMeta: { pluginId: "com.ex.defcap" },
      entryKey: "index.js",
      registerModules: function(defineJs, defineJson) {
        'use strict';
        defineJs("index.js", function(${REMOTE_PARAM_STR}) {
          'use strict';
          module.exports = function() { return defineJs; };
        });
      }
    });
  `;
  assert.equal(verifyRemoteBundleAst(captureDefineJsSrc).ok, false);

  // 3. Static JSON literal forbidden keys (__proto__, constructor, prototype) and BigInt literal (1n)
  const wrapMeta = (metaExpr) => `
    (function(d) {
      'use strict';
      const rt = globalThis.__addonHostRemoteRuntime;
      if (!rt) { return; }
      rt.registerAddon(d);
    })({
      pluginMeta: ${metaExpr},
      entryKey: "index.js",
      registerModules: function(defineJs, defineJson) {
        'use strict';
        defineJs("index.js", ${validBody});
      }
    });
  `;
  assert.equal(verifyRemoteBundleAst(wrapMeta('{ "__proto__": { trustLevel: "trusted" } }')).ok, false);
  assert.equal(verifyRemoteBundleAst(wrapMeta('{ "constructor": 1 }')).ok, false);
  assert.equal(verifyRemoteBundleAst(wrapMeta('{ "prototype": 1 }')).ok, false);
  assert.equal(verifyRemoteBundleAst(wrapMeta('{ count: 1n }')).ok, false);

  // 4. Computed err[message] inside boot catch console.warn guard
  const computedWarnSrc = `
    (function(d) {
      'use strict';
      const rt = globalThis.__addonHostRemoteRuntime;
      if (!rt) { return; }
      rt.registerAddon(d);
      Promise.resolve(rt.bootRemoteWebHost()).catch(function(err) {
        if (typeof console !== 'undefined' && typeof console.warn === 'function') {
          console.warn('[extenra]', err && err[message] ? err[message] : String(err));
        }
      });
    })({
      pluginMeta: { pluginId: "com.ex.cwarn" },
      entryKey: "index.js",
      registerModules: function(defineJs, defineJson) {
        'use strict';
        defineJs("index.js", ${validBody});
      }
    });
  `;
  assert.equal(verifyRemoteBundleAst(computedWarnSrc).ok, false);
}));
