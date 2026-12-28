'use strict';

const assert = require('node:assert/strict');

const acorn = require('acorn');

const { analyzeModuleGraph, analyzeEstreeProgram } = require('../../packages/sdk/src/js-sink-analyzer');

const { verifyRemoteBundleAst } = require('../../scripts/build-remote');

function analyzeFiles(files, entryKey = 'index.js') {
  const map = new Map();
  for (const [key, src] of Object.entries(files)) {
    map.set(key, { buf: Buffer.from(src, 'utf8') });
  }
  return analyzeModuleGraph(map, entryKey, { acorn });
}

function analyzeSingle(source) {
  return analyzeFiles({ 'index.js': source }, 'index.js');
}

function analyzeProgram(source) {
  const ast = acorn.parse(source, { ecmaVersion: 'latest', sourceType: 'script' });
  return analyzeEstreeProgram(ast);
}

function makeCallableOverflowDecls(fnName = 'fn', bodyExpr = "g('1', 0);") {
  const defs = Array.from({ length: 13 }, (_, i) => `function f${i}(g) { ${i === 12 ? bodyExpr : 'void g;'} }`).join('\n');
  const branches = Array.from({ length: 13 }, (_, i) => `if (sel === ${i}) ${fnName} = f${i};`).join('\n');
  return `${defs}\nlet ${fnName} = f0;\n${branches}`;
}

module.exports = {
  assert,
  acorn,
  analyzeModuleGraph,
  analyzeEstreeProgram,
  verifyRemoteBundleAst,
  analyzeFiles,
  analyzeSingle,
  analyzeProgram,
  makeCallableOverflowDecls,
};
