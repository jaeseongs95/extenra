'use strict';

const assert = require('node:assert/strict');

const fs = require('node:fs');

const os = require('node:os');

const path = require('node:path');

const http = require('node:http');

const { EventEmitter } = require('node:events');

function extractHostCfgFromShimAst(shimSrc, shimDir = '') {
  const ast = acorn.parse(shimSrc, { ecmaVersion: 'latest', sourceType: 'script' });
  const env = new Map();
  const evalNode = (node) => {
    if (!node) return undefined;
    switch (node.type) {
      case 'Literal':
        return node.value;
      case 'Identifier':
        if (node.name === 'undefined') return undefined;
        if (node.name === '__dirname') return shimDir;
        if (env.has(node.name)) return env.get(node.name);
        throw new Error(`Unexpected identifier in shim AST: ${node.name}`);
      case 'CallExpression':
        if (
          node.callee &&
          node.callee.type === 'MemberExpression' &&
          node.callee.property &&
          (node.callee.property.name === 'join' || node.callee.property.name === 'resolve')
        ) {
          const fn = node.callee.property.name === 'resolve' ? path.resolve : path.join;
          return fn(...node.arguments.map((a) => String(evalNode(a))));
        }
        if (node.callee && node.callee.type === 'Identifier' && node.callee.name === 'require') {
          return null;
        }
        throw new Error(`Unexpected call expression in shim AST`);
      case 'UnaryExpression':
        if (node.operator === '!') return !evalNode(node.argument);
        if (node.operator === '-') return -evalNode(node.argument);
        if (node.operator === '+') return +evalNode(node.argument);
        if (node.operator === 'void') {
          evalNode(node.argument);
          return undefined;
        }
        throw new Error(`Unexpected unary op in shim AST: ${node.operator}`);
      case 'BinaryExpression':
        if (node.operator === '+') return evalNode(node.left) + evalNode(node.right);
        throw new Error(`Unexpected binary op in shim AST: ${node.operator}`);
      case 'ArrayExpression':
        return node.elements.map((el) => (el && el.type === 'SpreadElement' ? evalNode(el.argument) : evalNode(el))).flat();
      case 'ObjectExpression': {
        const obj = {};
        for (const prop of node.properties) {
          if (prop.type === 'SpreadElement') {
            Object.assign(obj, evalNode(prop.argument));
          } else {
            const key = prop.computed
              ? String(evalNode(prop.key))
              : prop.key.type === 'Identifier'
                ? prop.key.name
                : String(prop.key.value);
            obj[key] = evalNode(prop.value);
          }
        }
        return obj;
      }
      default:
        throw new Error(`Unexpected node type in shim AST: ${node.type}`);
    }
  };
  for (const stmt of ast.body) {
    if (stmt.type === 'VariableDeclaration') {
      for (const decl of stmt.declarations) {
        if (decl.id && decl.id.type === 'Identifier') {
          if (decl.id.name === 'R') continue;
          const val = evalNode(decl.init);
          env.set(decl.id.name, val);
          if (decl.id.name === 'H') return val;
        }
      }
    }
  }
  return env.get('H');
}

const {
  parseLoopbackBaseUrl,
  validatePostWriteRpcSpec,
  resolveCachedHostModule,
  deriveSiblingRpcSpec,
  invokePostWriteRpc,
  invokeLoopbackConnectRpcJson,
} = require('../../src/runtime/main/config-post-write-rpc');

const {
  WINDOW_ORIGIN,
  ANTIGRAVITY_HOST_PROFILE,
} = require('../../src/profiles/antigravity');

const { buildHostLoaderScriptSource } = require('../../src/adapters/electron/host-loader-builder');

const {
  reconcilePluginUpdateRecord,
  createUpdateManager,
  DEFAULT_UPDATE_STATE_FILENAME,
} = require('../../src/runtime/main/update-manager');

const { createHostAdminService } = require('../../src/runtime/main/host-admin-service');

const { buildDistRemote } = require('../../scripts/build-remote');

const { ANTIGRAVITY_REMOTE_WEB_PROFILE } = require('../../src/profiles/antigravity-remote-web');

const { analyzeModuleGraph } = require('../../packages/sdk/src/js-sink-analyzer');

const acorn = require('acorn');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function startLoopbackHttpServer(handler) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(handler);
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        server,
        port: addr.port,
        close: () => new Promise((res) => server.close(() => res())),
      });
    });
  });
}

module.exports = {
  assert,
  fs,
  os,
  path,
  http,
  EventEmitter,
  extractHostCfgFromShimAst,
  parseLoopbackBaseUrl,
  validatePostWriteRpcSpec,
  resolveCachedHostModule,
  deriveSiblingRpcSpec,
  invokePostWriteRpc,
  invokeLoopbackConnectRpcJson,
  WINDOW_ORIGIN,
  ANTIGRAVITY_HOST_PROFILE,
  buildHostLoaderScriptSource,
  reconcilePluginUpdateRecord,
  createUpdateManager,
  DEFAULT_UPDATE_STATE_FILENAME,
  createHostAdminService,
  buildDistRemote,
  ANTIGRAVITY_REMOTE_WEB_PROFILE,
  analyzeModuleGraph,
  acorn,
  makeTempDir,
  startLoopbackHttpServer,
};
