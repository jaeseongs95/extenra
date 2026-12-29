'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { veridgerKind, veridgerCase } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const { analyzeModuleGraph } = require('../../packages/sdk/src/js-sink-analyzer');

veridgerKind('UNIT');

test(
  'plain Object.freeze lookup maps and non-.bind calls do not trigger spurious FOLD_OVERFLOW past depth 8',
  veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0759', () => {
    // Reproduces the exact multi-module pattern where Object.freeze({...}) and non-.bind calls
    // are evaluated inside nested call chains (depth > 8) with zero coercion methods on the map.
    const modules = {
      'index.js': `
        'use strict';
        const { resolveScopeDisplayPath, HOST_CONFIG_SCOPES, runLocalizer } = require('./store.js');
        exports.mount = function mount(ctx, root) {
          const p1 = resolveScopeDisplayPath(ctx.configBridge, HOST_CONFIG_SCOPES.GLOBAL_MCP, null);
          const p2 = resolveScopeDisplayPath(ctx.configBridge, HOST_CONFIG_SCOPES.LEGACY_MCP, null);
          runLocalizer(root, ['a', 'b']);
          return { p1, p2 };
        };
      `,
      'store.js': `
        'use strict';
        const _objCreate = Object.create;
        const _objFreeze = Object.freeze;
        const HOST_CONFIG_SCOPES = _objFreeze({
          GLOBAL_MCP: 'antigravity:mcp-config',
          PLUGIN_MCP: 'antigravity:plugin-mcp-configs',
          LEGACY_MCP: 'antigravity:mcp-config-legacy',
        });
        const DEFAULT_DISPLAY_PATHS = _objFreeze({
          [HOST_CONFIG_SCOPES.GLOBAL_MCP]: '~/.gemini/config/mcp_config.json',
          [HOST_CONFIG_SCOPES.LEGACY_MCP]: '~/.gemini/antigravity/mcp_config.json',
        });
        // Nested non-bind calls and plain Object.assign chains exercise collectBindCallFromCallExpr
        // and populateCoercedObjectStrings past depth 8 with zero coercion methods on plain objects
        function p1(x) { return x; }
        function p2(x) { return x; }
        const DEEP_PLAIN = p1(p2({
          GLOBAL_MCP: 'antigravity:mcp-config',
          LEGACY_MCP: 'antigravity:mcp-config-legacy',
        }));
        const DEEP_ASSIGN_ARR = [
          Object.assign(
            {},
            Object.assign(
              {},
              Object.assign(
                {},
                Object.assign({}, Object.assign({}, { GLOBAL_MCP: 'antigravity:mcp-config' }))
              )
            )
          ),
        ];
        function resolveScopeDisplayPath(configBridge, scopeId, res = null) {
          if (typeof res?.displayPath === 'string' && res.displayPath.trim()) {
            return res.displayPath.trim();
          }
          const fallback = DEFAULT_DISPLAY_PATHS[scopeId] || '';
          const deepFallback = DEFAULT_DISPLAY_PATHS[DEEP_PLAIN.GLOBAL_MCP] || '';
          const assignFallback = DEFAULT_DISPLAY_PATHS[DEEP_ASSIGN_ARR[0].GLOBAL_MCP] || '';
          return fallback || deepFallback || assignFallback;
        }
        exports.DEEP_PLAIN = DEEP_PLAIN;
        function runLocalizer(el, values) {
          const strTable = _objCreate(null);
          for (const raw of values) {
            if (typeof raw === 'string' && strTable[raw] !== true) {
              strTable[raw] = true;
            }
          }
          if (el && typeof el.closest === 'function') {
            return el.closest('.font-mono');
          }
          return null;
        }
        exports.HOST_CONFIG_SCOPES = HOST_CONFIG_SCOPES;
        exports.resolveScopeDisplayPath = resolveScopeDisplayPath;
        exports.runLocalizer = runLocalizer;
      `,
    };

    const res = analyzeModuleGraph(modules, 'index.js', { collectDiagnostics: true });
    assert.equal(res.ok, true, `expected 0 false positives, got: ${JSON.stringify(res.diagnostics)}`);
    assert.deepEqual(res.violations, []);
  })
);
