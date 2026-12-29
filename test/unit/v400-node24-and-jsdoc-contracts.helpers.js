'use strict';

const assert = require('node:assert/strict');

const fs = require('node:fs');

const os = require('node:os');

const path = require('node:path');

const http = require('node:http');

const crypto = require('node:crypto');

const { spawnSync } = require('node:child_process');

const acorn = require('acorn');

const {
  MIN_NODE_MAJOR,
  MIN_NODE_RANGE,
  parseNodeMajor,
  checkNodeVersion,
  assertSupportedNodeVersion,
} = require('../../src/core/node-version-guard');

const { evaluateNetRequest } = require('../../src/core/net-policy');

const { readStateField, validateUiCondition, evaluateUiCondition } = require('../../src/core/ui-schema-validator');

const { isAllowedRendererUrl, createHostOriginResolver } = require('../../src/runtime/main/host-origin-resolver');

const { createNetFetchBroker } = require('../../src/runtime/main/net-fetch-broker');

const { buildMv3ExtensionManifest } = require('../../src/adapters/remote-web/extension-manifest');

const { main: hostCliMain } = require('../../bin/addon-host');

const {
  MIN_SDK_NODE_MAJOR,
  checkSdkNodeVersion,
  runSdkCli,
  scanUnsafeSinksAst,
} = require('../../packages/sdk/bin/ag-addon');

const sdkEntry = require('../../packages/sdk/src/index');

const { buildHostLibrarySource } = require('../../scripts/build-remote');

const { buildDeterministicTarGz } = require('../../scripts/pack-runtime-release');

const REPO_ROOT = path.resolve(__dirname, '..', '..');

function runInIsolatedNodeChild(code, opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-child-'));
  const file = path.join(dir, 'run.cjs');
  try {
    fs.writeFileSync(file, code, 'utf8');
    return spawnSync(process.execPath, [file], { encoding: 'utf8', timeout: 10000, ...opts });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function walkJsFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) walkJsFiles(full, out);
    else if (ent.isFile() && ent.name.endsWith('.js')) out.push(full);
  }
  return out;
}

function parseBracedTypeExpr(text, startIdx) {
  let depth = 0;
  for (let i = startIdx; i < text.length; i += 1) {
    if (text[i] === '{') depth += 1;
    else if (text[i] === '}') {
      depth -= 1;
      if (depth === 0) return { type: text.slice(startIdx + 1, i).trim(), end: i + 1 };
    }
  }
  return null;
}

function parseTopLevelObjectTypeKeySpecs(typeStr) {
  let s = typeStr.trim();
  if (s.startsWith('Readonly<') && s.endsWith('>')) s = s.slice(9, -1).trim();
  s = s.replace(/\s*\|\s*(?:null|undefined)\b/g, '').trim();
  if (!s.startsWith('{') || !s.endsWith('}')) return null;
  let depth = 0;
  for (let i = 0; i < s.length; i += 1) {
    if (s[i] === '{') depth += 1;
    else if (s[i] === '}') {
      depth -= 1;
      if (depth === 0 && i < s.length - 1) return null;
    }
  }
  const inner = s.slice(1, -1);
  const parts = [];
  let d = 0;
  let cur = '';
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i];
    if (ch === '{' || ch === '(' || ch === '[' || ch === '<') d += 1;
    else if (ch === '}' || ch === ')' || ch === ']' || (ch === '>' && inner[i - 1] !== '=')) d -= 1;
    else if ((ch === ',' || ch === ';') && d === 0) {
      if (cur.trim()) parts.push(cur.trim());
      cur = '';
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) parts.push(cur.trim());
  const allKeys = [];
  const requiredKeys = [];
  for (const part of parts) {
    const m = /^([A-Za-z_$][A-Za-z0-9_$]*)\s*(\??)\s*:/.exec(part);
    if (m) {
      allKeys.push(m[1]);
      if (!m[2]) requiredKeys.push(m[1]);
    }
  }
  return allKeys.length > 0 ? { allKeys, requiredKeys } : null;
}

function parseTopLevelObjectTypeKeys(typeStr) {
  const spec = parseTopLevelObjectTypeKeySpecs(typeStr);
  return spec ? spec.allKeys : null;
}

function parseNestedArrayObjectTypeSpecs(typeStr) {
  const s = String(typeStr || '').trim();
  if (!s.startsWith('{') || !s.endsWith('}')) return [];
  const inner = s.slice(1, -1);
  const parts = [];
  let depth = 0;
  let cur = '';
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i];
    if (ch === '{' || ch === '<' || ch === '(' || ch === '[') depth += 1;
    else if (ch === '}' || ch === '>' || ch === ')' || ch === ']') depth -= 1;
    if ((ch === ',' || ch === ';') && depth === 0) {
      if (cur.trim()) parts.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) parts.push(cur.trim());
  const nestedSpecs = [];
  for (const part of parts) {
    const m = /^([A-Za-z_$][A-Za-z0-9_$]*)\s*\??\s*:\s*Array\s*<\s*(\{[\s\S]*\})\s*>$/.exec(part);
    if (!m) continue;
    const itemSpec = parseTopLevelObjectTypeKeySpecs(m[2]);
    if (itemSpec && itemSpec.allKeys.length > 0) {
      nestedSpecs.push({ propName: m[1], allKeys: itemSpec.allKeys, requiredKeys: itemSpec.requiredKeys });
    }
  }
  return nestedSpecs;
}

function parseJsDocTags(commentVal) {
  const cleaned = commentVal.replace(/^\s*\*\s?/gm, '');
  const params = [];
  let returnsType = null;
  const imports = [];
  const impRe = /import\(['"]([^'"]+)['"]\)\.([A-Za-z_$][A-Za-z0-9_$]*)/g;
  let m;
  while ((m = impRe.exec(cleaned)) !== null) {
    imports.push({ rel: m[1], name: m[2] });
  }
  const tagRe = /@(param|returns?)\s*\{/g;
  while ((m = tagRe.exec(cleaned)) !== null) {
    const tag = m[1];
    const braced = parseBracedTypeExpr(cleaned, m.index + m[0].length - 1);
    if (!braced) continue;
    const rest = cleaned.slice(braced.end).split('\n')[0].trim();
    if (tag === 'param') {
      const nm = /^\[?\s*([A-Za-z_$][A-Za-z0-9_$.]*)/.exec(rest);
      const name = nm ? nm[1] : '';
      if (!name.includes('.')) params.push({ type: braced.type, name });
    } else {
      returnsType = braced.type;
    }
  }
  return { params, returnsType, imports };
}

function collectFunctionReturnInfo(fnNode) {
  const objKeySets = [];
  const pushedObjKeysByVar = new Map();
  let returnsNull = false;
  let returnsPromiseNew = false;
  let returnsNonObj = false;
  function recordPushedObject(varName, objExpr) {
    if (!varName || !objExpr || objExpr.type !== 'ObjectExpression') return;
    if (objExpr.properties.some((p) => p.type === 'SpreadElement')) return;
    let list = pushedObjKeysByVar.get(varName);
    if (!list) {
      list = [];
      pushedObjKeysByVar.set(varName, list);
    }
    const ks = new Set();
    for (const p of objExpr.properties) {
      if (p.type === 'Property' && !p.computed && p.key.type === 'Identifier') ks.add(p.key.name);
      else if (p.type === 'Property' && !p.computed && p.key.type === 'Literal') ks.add(String(p.key.value));
    }
    list.push(ks);
  }
  function walk(n) {
    if (!n || typeof n !== 'object') return;
    if (
      n !== fnNode &&
      (n.type === 'FunctionDeclaration' || n.type === 'FunctionExpression' || n.type === 'ArrowFunctionExpression')
    ) {
      return;
    }
    if (n.type === 'CallExpression') {
      if (
        n.callee &&
        n.callee.type === 'MemberExpression' &&
        !n.callee.computed &&
        n.callee.object &&
        n.callee.object.type === 'Identifier' &&
        n.callee.property &&
        n.callee.property.name === 'push' &&
        n.arguments[0]
      ) {
        recordPushedObject(n.callee.object.name, n.arguments[0]);
      } else if (
        n.callee &&
        n.callee.type === 'Identifier' &&
        /^push/.test(n.callee.name) &&
        n.arguments.length >= 2 &&
        n.arguments[0] &&
        n.arguments[0].type === 'Identifier'
      ) {
        recordPushedObject(n.arguments[0].name, n.arguments[1]);
      }
    }
    if (n.type === 'ReturnStatement') {
      const arg = n.argument;
      if (!arg) return;
      if (arg.type === 'Literal' && arg.value === null) {
        returnsNull = true;
        return;
      }
      let expr = arg;
      if (
        expr.type === 'CallExpression' &&
        expr.callee.type === 'MemberExpression' &&
        expr.callee.object.name === 'Object' &&
        expr.callee.property.name === 'freeze' &&
        expr.arguments[0]
      ) {
        expr = expr.arguments[0];
      }
      if (expr.type === 'NewExpression' && expr.callee.type === 'Identifier' && expr.callee.name === 'Promise') {
        returnsPromiseNew = true;
      } else if (expr.type === 'ObjectExpression') {
        if (!expr.properties.some((p) => p.type === 'SpreadElement')) {
          const ks = new Set();
          for (const p of expr.properties) {
            if (p.type === 'Property' && !p.computed && p.key.type === 'Identifier') ks.add(p.key.name);
            else if (p.type === 'Property' && !p.computed && p.key.type === 'Literal') ks.add(String(p.key.value));
          }
          objKeySets.push(ks);
        }
      } else {
        returnsNonObj = true;
      }
      return;
    }
    for (const k of Object.keys(n)) {
      const v = n[k];
      if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v.type === 'string') walk(v);
    }
  }
  walk(fnNode.body);
  return { objKeySets, pushedObjKeysByVar, returnsNull, returnsPromiseNew, returnsNonObj };
}

function collectExportedTypeNames(targetPath) {
  const names = new Set();
  for (const cand of [targetPath, `${targetPath}.js`, `${targetPath}.d.ts`]) {
    if (!fs.existsSync(cand)) continue;
    const src = fs.readFileSync(cand, 'utf8');
    let m;
    const tdRe = /@typedef\s+\{[^}]*\}\s+([A-Za-z_$][A-Za-z0-9_$]*)/g;
    while ((m = tdRe.exec(src)) !== null) names.add(m[1]);
    const tsRe = /export\s+(?:interface|type|class|enum)\s+([A-Za-z_$][A-Za-z0-9_$]*)/g;
    while ((m = tsRe.exec(src)) !== null) names.add(m[1]);
  }
  return names;
}

module.exports = {
  assert,
  fs,
  os,
  path,
  http,
  crypto,
  spawnSync,
  acorn,
  MIN_NODE_MAJOR,
  MIN_NODE_RANGE,
  parseNodeMajor,
  checkNodeVersion,
  assertSupportedNodeVersion,
  evaluateNetRequest,
  readStateField,
  validateUiCondition,
  evaluateUiCondition,
  isAllowedRendererUrl,
  createHostOriginResolver,
  createNetFetchBroker,
  buildMv3ExtensionManifest,
  hostCliMain,
  MIN_SDK_NODE_MAJOR,
  checkSdkNodeVersion,
  runSdkCli,
  scanUnsafeSinksAst,
  sdkEntry,
  buildHostLibrarySource,
  buildDeterministicTarGz,
  REPO_ROOT,
  runInIsolatedNodeChild,
  walkJsFiles,
  parseBracedTypeExpr,
  parseTopLevelObjectTypeKeySpecs,
  parseTopLevelObjectTypeKeys,
  parseNestedArrayObjectTypeSpecs,
  parseJsDocTags,
  collectFunctionReturnInfo,
  collectExportedTypeNames,
};
