'use strict';

/**
 * Strict Immutable Acyclic (DAG) ESM-to-CJS Transpiler for `@extenra/sdk` (`--from-esm`).
 *
 * Uses ONLY Node built-ins and bundled Acorn (`packages/sdk/dist/acorn.cjs`).
 * Rejects cyclic graphs, mutable exports/imports, ES2022 string export names, dangerous
 * prototype export names, `export *`, dynamic `import()`, `import.meta`, top-level `await`,
 * and top-level `this` with `ERR_SDK_ESM_UNSUPPORTED_SYNTAX`.
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const FORBIDDEN_TOP_LEVEL_DECLS = new Set(['module', 'exports', 'require', '__filename', '__dirname']);
const DANGEROUS_BINDING_NAMES = new Set(['__proto__', 'constructor', 'prototype']);
const WIN_RESERVED_RE = /^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|CLOCK\$|COM[1-9]|LPT[1-9])$/i;
const ALLOWED_ESM_EXTS = new Set(['.mjs', '.js', '.json']);
const MAX_ESM_FILES = 256;
const MAX_ESM_DIRS = 256;
const MAX_ESM_FILE_BYTES = 512 * 1024;
const MAX_ESM_TOTAL_BYTES = 8 * 1024 * 1024;
const STRICT_UTF8_DECODER = new TextDecoder('utf-8', { fatal: true });
const BUNDLE_SYNTAX_INVALID_CODE = 'ERR_BUNDLE_SYNTAX_INVALID';

function decodeStrictUtf8(buf, relPosix) {
  try {
    return STRICT_UTF8_DECODER.decode(buf);
  } catch (causeErr) {
    const err = new Error(`${BUNDLE_SYNTAX_INVALID_CODE}:${relPosix}:invalid-utf8`, { cause: causeErr });
    err.code = BUNDLE_SYNTAX_INVALID_CODE;
    throw err;
  }
}

function createEsmError(detail, cause) {
  const err = cause === undefined
    ? new Error(`ERR_SDK_ESM_UNSUPPORTED_SYNTAX:${detail}`)
    : new Error(`ERR_SDK_ESM_UNSUPPORTED_SYNTAX:${detail}`, { cause });
  err.code = 'ERR_SDK_ESM_UNSUPPORTED_SYNTAX';
  return err;
}

function isReservedSegment(seg) {
  let end = seg.length;
  while (end > 0 && (seg[end - 1] === '.' || seg[end - 1] === ' ')) end -= 1;
  const dot = seg.slice(0, end).indexOf('.');
  let baseEnd = dot === -1 ? end : dot;
  while (baseEnd > 0 && (seg[baseEnd - 1] === '.' || seg[baseEnd - 1] === ' ')) baseEnd -= 1;
  return WIN_RESERVED_RE.test(seg.slice(0, baseEnd));
}

function toPosix(rel) {
  return rel.split(path.sep).join('/');
}

function mapEsmRelToCjsRel(relPosix) {
  if (relPosix.toLowerCase().endsWith('.mjs')) {
    return `${relPosix.slice(0, -4)}.js`;
  }
  return relPosix;
}

function resolveEsmImportTarget(fromRelPosix, spec, allInputFiles) {
  if (typeof spec !== 'string' || (!spec.startsWith('./') && !spec.startsWith('../'))) {
    throw createEsmError(`non-relative-specifier:${spec}`);
  }
  if (/[\x00-\x1f\\]/.test(spec)) {
    throw createEsmError(`unsafe-specifier:${spec}`);
  }
  const lowerSpec = spec.toLowerCase();
  if (!lowerSpec.endsWith('.mjs') && !lowerSpec.endsWith('.js') && !lowerSpec.endsWith('.json')) {
    throw createEsmError(`missing-explicit-extension:${spec}`);
  }
  const stack = [];
  const lastSlash = fromRelPosix.lastIndexOf('/');
  if (lastSlash > 0) {
    for (const seg of fromRelPosix.slice(0, lastSlash).split('/')) {
      if (seg) stack.push(seg);
    }
  }
  for (const seg of spec.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (stack.length === 0) throw createEsmError(`specifier-escapes-root:${spec}`);
      stack.pop();
      continue;
    }
    stack.push(seg);
  }
  const resolved = stack.join('/');
  if (!allInputFiles.has(resolved)) {
    throw createEsmError(`unresolved-import:${spec}`);
  }
  const cjsSpec = lowerSpec.endsWith('.mjs') ? `${spec.slice(0, -4)}.js` : spec;
  return { targetInputKey: resolved, cjsSpec, isJson: lowerSpec.endsWith('.json') };
}

function collectPatternNames(pattern, out = []) {
  if (!pattern || typeof pattern !== 'object') return out;
  if (pattern.type === 'Identifier') {
    out.push(pattern.name);
  } else if (pattern.type === 'AssignmentPattern') {
    collectPatternNames(pattern.left, out);
  } else if (pattern.type === 'RestElement') {
    collectPatternNames(pattern.argument, out);
  } else if (pattern.type === 'ArrayPattern') {
    for (const el of pattern.elements || []) collectPatternNames(el, out);
  } else if (pattern.type === 'ObjectPattern') {
    for (const prop of pattern.properties || []) {
      if (!prop) continue;
      collectPatternNames(prop.type === 'RestElement' ? prop.argument : prop.value, out);
    }
  }
  return out;
}

function collectAllIdentNames(ast) {
  const names = new Set();
  function walk(node) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const it of node) walk(it);
      return;
    }
    if (node.type === 'Identifier') names.add(node.name);
    for (const k of Object.keys(node)) {
      if (k !== 'start' && k !== 'end' && k !== 'loc' && k !== 'type') walk(node[k]);
    }
  }
  walk(ast);
  return names;
}

function makeFreshTempIdent(usedNames, counter) {
  let candidate;
  do {
    candidate = `__extenra_esm_imp_${counter.next}`;
    counter.next += 1;
  } while (usedNames.has(candidate));
  usedNames.add(candidate);
  return candidate;
}

function assertValidModuleBindingName(node, role) {
  if (!node || node.type !== 'Identifier') {
    throw createEsmError(`non-identifier-${role}-name`);
  }
  if (DANGEROUS_BINDING_NAMES.has(node.name)) {
    throw createEsmError(`dangerous-${role}-name:${node.name}`);
  }
  return node.name;
}

function analyzeTopLevelDeclsAndMutations(ast) {
  const topDecls = new Map();
  const topScope = new Set();

  function registerTopDecl(name, kind, isExported = false) {
    if (FORBIDDEN_TOP_LEVEL_DECLS.has(name)) {
      throw createEsmError(`forbidden-top-level-binding:${name}`);
    }
    if (DANGEROUS_BINDING_NAMES.has(name)) {
      const role = kind === 'import' ? 'import' : (isExported ? 'export' : 'local');
      throw createEsmError(`dangerous-${role}-name:${name}`);
    }
    topDecls.set(name, kind);
    topScope.add(name);
  }

  function collectHoistedVarDecls(root, targetSet) {
    if (!root || typeof root !== 'object') return;
    if (Array.isArray(root)) {
      for (const it of root) collectHoistedVarDecls(it, targetSet);
      return;
    }
    if (
      root.type === 'FunctionDeclaration' ||
      root.type === 'FunctionExpression' ||
      root.type === 'ArrowFunctionExpression' ||
      root.type === 'StaticBlock'
    ) {
      return;
    }
    if (root.type === 'VariableDeclaration' && root.kind === 'var') {
      for (const d of root.declarations || []) {
        for (const n of collectPatternNames(d.id)) targetSet.add(n);
      }
      return;
    }
    for (const k of Object.keys(root)) {
      if (k !== 'start' && k !== 'end' && k !== 'loc' && k !== 'type') {
        collectHoistedVarDecls(root[k], targetSet);
      }
    }
  }

  for (const stmt of ast.body || []) {
    if (stmt.type === 'ImportDeclaration') {
      for (const sp of stmt.specifiers || []) {
        if (sp.local?.type === 'Identifier') registerTopDecl(sp.local.name, 'import');
      }
    } else if (stmt.type === 'VariableDeclaration') {
      for (const d of stmt.declarations || []) {
        for (const n of collectPatternNames(d.id)) registerTopDecl(n, stmt.kind);
      }
    } else if (stmt.type === 'FunctionDeclaration' && stmt.id?.type === 'Identifier') {
      registerTopDecl(stmt.id.name, 'function');
    } else if (stmt.type === 'ClassDeclaration' && stmt.id?.type === 'Identifier') {
      registerTopDecl(stmt.id.name, 'class');
    } else if (stmt.type === 'ExportNamedDeclaration' && stmt.declaration) {
      const decl = stmt.declaration;
      if (decl.type === 'VariableDeclaration') {
        for (const d of decl.declarations || []) {
          for (const n of collectPatternNames(d.id)) registerTopDecl(n, decl.kind, true);
        }
      } else if ((decl.type === 'FunctionDeclaration' || decl.type === 'ClassDeclaration') && decl.id?.type === 'Identifier') {
        registerTopDecl(decl.id.name, decl.type === 'FunctionDeclaration' ? 'function' : 'class', true);
      }
    } else if (stmt.type === 'ExportDefaultDeclaration' && stmt.declaration) {
      const decl = stmt.declaration;
      if ((decl.type === 'FunctionDeclaration' || decl.type === 'ClassDeclaration') && decl.id?.type === 'Identifier') {
        registerTopDecl(decl.id.name, decl.type === 'FunctionDeclaration' ? 'function' : 'class', true);
      }
    } else {
      const hoistedTopVars = new Set();
      collectHoistedVarDecls(stmt, hoistedTopVars);
      for (const n of hoistedTopVars) {
        if (!topDecls.has(n)) registerTopDecl(n, 'var');
      }
    }
  }

  const mutatedTopNames = new Set();
  const scopeStack = [topScope];
  let fnOrStaticDepth = 0;
  let thisOwnerDepth = 0;

  function isShadowedLocally(name) {
    for (let i = scopeStack.length - 1; i >= 1; i -= 1) {
      if (scopeStack[i].has(name)) return true;
    }
    return false;
  }

  function recordMutationTarget(pat) {
    for (const name of collectPatternNames(pat)) {
      if (!isShadowedLocally(name) && topScope.has(name)) {
        mutatedTopNames.add(name);
      }
    }
  }

  function collectBlockLocalDecls(body, targetSet) {
    for (const s of body || []) {
      if (!s) continue;
      if (s.type === 'VariableDeclaration' && s.kind !== 'var') {
        for (const d of s.declarations || []) {
          for (const n of collectPatternNames(d.id)) targetSet.add(n);
        }
      } else if ((s.type === 'FunctionDeclaration' || s.type === 'ClassDeclaration') && s.id?.type === 'Identifier') {
        targetSet.add(s.id.name);
      }
    }
  }

  function collectSwitchCaseLexicalDecls(body, targetSet) {
    for (const s of body || []) {
      if (!s) continue;
      if (s.type === 'VariableDeclaration' && s.kind !== 'var') {
        for (const d of s.declarations || []) {
          for (const n of collectPatternNames(d.id)) targetSet.add(n);
        }
      } else if ((s.type === 'FunctionDeclaration' || s.type === 'ClassDeclaration') && s.id?.type === 'Identifier') {
        targetSet.add(s.id.name);
      }
    }
  }

  function walk(node) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const it of node) walk(it);
      return;
    }
    if (node.type === 'ExportAllDeclaration') throw createEsmError('export-all-forbidden');
    if (node.type === 'ImportExpression') throw createEsmError('dynamic-import-forbidden');
    if (node.type === 'MetaProperty' && node.meta?.name === 'import' && node.property?.name === 'meta') {
      throw createEsmError('import-meta-forbidden');
    }
    if (node.type === 'AwaitExpression' && fnOrStaticDepth === 0) {
      throw createEsmError('top-level-await-forbidden');
    }
    if (node.type === 'ThisExpression' && thisOwnerDepth === 0) {
      throw createEsmError('top-level-this-forbidden');
    }

    if (node.type === 'AssignmentExpression') recordMutationTarget(node.left);
    else if (node.type === 'UpdateExpression') recordMutationTarget(node.argument);
    else if ((node.type === 'ForInStatement' || node.type === 'ForOfStatement') && node.left?.type !== 'VariableDeclaration') {
      recordMutationTarget(node.left);
    }

    const isFn = node.type === 'FunctionDeclaration' || node.type === 'FunctionExpression' || node.type === 'ArrowFunctionExpression';
    const isNonArrowThisOwner =
      node.type === 'FunctionDeclaration' ||
      node.type === 'FunctionExpression' ||
      node.type === 'StaticBlock' ||
      node.type === 'PropertyDefinition';
    const isScopeNode =
      isFn ||
      node.type === 'BlockStatement' ||
      node.type === 'CatchClause' ||
      node.type === 'StaticBlock' ||
      node.type === 'ForStatement' ||
      node.type === 'ForInStatement' ||
      node.type === 'ForOfStatement';

    if (node.type === 'SwitchStatement') {
      if (node.discriminant) walk(node.discriminant);
      const localSet = new Set();
      for (const sc of node.cases || []) {
        collectSwitchCaseLexicalDecls(sc && sc.consequent, localSet);
      }
      scopeStack.push(localSet);
      for (const sc of node.cases || []) {
        walk(sc);
      }
      scopeStack.pop();
      return;
    }

    if (node.type === 'PropertyDefinition') {
      if (node.key) walk(node.key);
      if (node.value) {
        thisOwnerDepth += 1;
        walk(node.value);
        thisOwnerDepth -= 1;
      }
      return;
    }

    if (node.type === 'ClassExpression') {
      if (node.superClass) walk(node.superClass);
      const classScope = new Set();
      if (node.id?.type === 'Identifier') classScope.add(node.id.name);
      scopeStack.push(classScope);
      if (node.body) walk(node.body);
      scopeStack.pop();
      return;
    }

    if (isFn) {
      fnOrStaticDepth += 1;
      if (isNonArrowThisOwner) thisOwnerDepth += 1;
      const paramScope = new Set();
      if (node.id?.type === 'Identifier' && node.type !== 'FunctionDeclaration') paramScope.add(node.id.name);
      scopeStack.push(paramScope);
      for (const p of node.params || []) {
        walk(p);
        for (const n of collectPatternNames(p)) paramScope.add(n);
      }
      const bodyScope = new Set();
      collectHoistedVarDecls(node.body, bodyScope);
      scopeStack.push(bodyScope);
      if (node.body) walk(node.body);
      scopeStack.pop();
      scopeStack.pop();
      if (isNonArrowThisOwner) thisOwnerDepth -= 1;
      fnOrStaticDepth -= 1;
      return;
    }

    if (isNonArrowThisOwner) thisOwnerDepth += 1;

    let pushedScope = false;
    if (isScopeNode) {
      const localSet = new Set();
      if (node.type === 'CatchClause' && node.param) {
        for (const n of collectPatternNames(node.param)) localSet.add(n);
      } else if (node.type === 'StaticBlock') {
        collectBlockLocalDecls(node.body, localSet);
        collectHoistedVarDecls(node.body, localSet);
      } else if (node.type === 'BlockStatement') {
        collectBlockLocalDecls(node.body, localSet);
      } else if (
        (node.type === 'ForStatement' && node.init?.type === 'VariableDeclaration' && node.init.kind !== 'var') ||
        ((node.type === 'ForInStatement' || node.type === 'ForOfStatement') && node.left?.type === 'VariableDeclaration' && node.left.kind !== 'var')
      ) {
        const vd = node.type === 'ForStatement' ? node.init : node.left;
        for (const d of vd.declarations || []) {
          for (const n of collectPatternNames(d.id)) localSet.add(n);
        }
      }
      scopeStack.push(localSet);
      pushedScope = true;
    }

    for (const k of Object.keys(node)) {
      if (k !== 'start' && k !== 'end' && k !== 'loc' && k !== 'type') walk(node[k]);
    }

    if (pushedScope) scopeStack.pop();
    if (isNonArrowThisOwner) thisOwnerDepth -= 1;
    if (isFn) fnOrStaticDepth -= 1;
  }

  walk(ast);

  for (const name of mutatedTopNames) {
    if (topDecls.get(name) === 'import') {
      throw createEsmError(`mutated-import-binding:${name}`);
    }
  }
  return { topDecls, mutatedTopNames };
}

function emitImportStatement(stmt, fromRelPosix, allInputFiles, usedNames, counter, depsOut) {
  const { targetInputKey, cjsSpec, isJson } = resolveEsmImportTarget(fromRelPosix, stmt.source?.value, allInputFiles);
  depsOut.add(targetInputKey);
  const specLit = JSON.stringify(cjsSpec);
  const specs = Array.isArray(stmt.specifiers) ? stmt.specifiers : [];
  if (specs.length === 0) {
    return [`require(${specLit});`];
  }
  if (isJson) {
    if (specs.length !== 1 || specs[0].type !== 'ImportDefaultSpecifier') {
      throw createEsmError(`json-only-default-import:${cjsSpec}`);
    }
    const localName = assertValidModuleBindingName(specs[0].local, 'import');
    return [`const ${localName} = require(${specLit});`];
  }
  if (specs.length === 1 && specs[0].type === 'ImportNamespaceSpecifier') {
    const localName = assertValidModuleBindingName(specs[0].local, 'import');
    return [`const ${localName} = require(${specLit});`];
  }
  const tmpVar = makeFreshTempIdent(usedNames, counter);
  const lines = [`const ${tmpVar} = require(${specLit});`];
  for (const sp of specs) {
    const localName = assertValidModuleBindingName(sp.local, 'import');
    if (sp.type === 'ImportDefaultSpecifier') {
      lines.push(`const ${localName} = ${tmpVar}.default;`);
    } else if (sp.type === 'ImportNamespaceSpecifier') {
      lines.push(`const ${localName} = ${tmpVar};`);
    } else if (sp.type === 'ImportSpecifier') {
      const importedName = assertValidModuleBindingName(sp.imported, 'import');
      lines.push(`const ${localName} = ${tmpVar}.${importedName};`);
    }
  }
  return lines;
}

function emitReExportStatement(stmt, fromRelPosix, allInputFiles, usedNames, counter, depsOut) {
  const { targetInputKey, cjsSpec, isJson } = resolveEsmImportTarget(fromRelPosix, stmt.source?.value, allInputFiles);
  depsOut.add(targetInputKey);
  const specLit = JSON.stringify(cjsSpec);
  const specs = Array.isArray(stmt.specifiers) ? stmt.specifiers : [];
  if (specs.length === 0) {
    return [`require(${specLit});`];
  }
  if (isJson) {
    const lines = [];
    for (const sp of specs) {
      const impName = assertValidModuleBindingName(sp.local, 'import');
      const expName = assertValidModuleBindingName(sp.exported, 'export');
      if (impName !== 'default') {
        throw createEsmError(`json-named-reexport-forbidden:${cjsSpec}:${impName}`);
      }
      lines.push(`exports.${expName} = require(${specLit});`);
    }
    return lines;
  }
  const tmpVar = makeFreshTempIdent(usedNames, counter);
  const lines = [`const ${tmpVar} = require(${specLit});`];
  for (const sp of specs) {
    const impName = assertValidModuleBindingName(sp.local, 'import');
    const expName = assertValidModuleBindingName(sp.exported, 'export');
    lines.push(`exports.${expName} = ${tmpVar}.${impName};`);
  }
  return lines;
}

function terminateStatementChunk(chunk) {
  const trimmed = chunk.trimEnd();
  if (!trimmed || trimmed.endsWith(';')) return chunk;
  return `${chunk};`;
}

function transpileSingleEsmModule(sourceText, fromRelPosix, allInputFiles, acornInst) {
  const cleaned = sourceText.charCodeAt(0) === 0xfeff ? sourceText.slice(1) : sourceText;
  let ast;
  try {
    ast = acornInst.parse(cleaned, { ecmaVersion: 'latest', sourceType: 'module' });
  } catch (parseErr) {
    throw createEsmError(
      `parse-error:${fromRelPosix}:${parseErr && parseErr.message ? parseErr.message : String(parseErr)}`,
      parseErr
    );
  }

  const { topDecls, mutatedTopNames } = analyzeTopLevelDeclsAndMutations(ast);
  const usedNames = collectAllIdentNames(ast);
  const counter = { next: 0 };
  const deps = new Set();
  const hoistedLines = [];
  const bodyChunks = [];
  const bottomExportLines = [];

  for (const stmt of ast.body || []) {
    if (stmt.type === 'ImportDeclaration') {
      hoistedLines.push(...emitImportStatement(stmt, fromRelPosix, allInputFiles, usedNames, counter, deps));
      continue;
    }
    if (stmt.type === 'ExportNamedDeclaration') {
      if (stmt.source) {
        hoistedLines.push(...emitReExportStatement(stmt, fromRelPosix, allInputFiles, usedNames, counter, deps));
        continue;
      }
      if (stmt.declaration) {
        const decl = stmt.declaration;
        if (decl.type === 'VariableDeclaration') {
          if (decl.kind !== 'const') throw createEsmError(`mutable-export-var:${decl.kind}`);
          const names = [];
          for (const d of decl.declarations || []) {
            for (const n of collectPatternNames(d.id)) {
              if (DANGEROUS_BINDING_NAMES.has(n)) throw createEsmError(`dangerous-export-name:${n}`);
              names.push(n);
            }
          }
          const declText = cleaned.slice(decl.start, decl.end);
          bodyChunks.push(declText.trimEnd().endsWith(';') ? declText : `${declText};`);
          for (const n of names) bottomExportLines.push(`exports.${n} = ${n};`);
          continue;
        }
        if ((decl.type === 'FunctionDeclaration' || decl.type === 'ClassDeclaration') && decl.id?.type === 'Identifier') {
          const expName = assertValidModuleBindingName(decl.id, 'export');
          if (mutatedTopNames.has(expName)) throw createEsmError(`mutated-export-binding:${expName}`);
          const declText = cleaned.slice(decl.start, decl.end);
          bodyChunks.push(declText.trimEnd().endsWith(';') ? declText : `${declText};`);
          bottomExportLines.push(`exports.${expName} = ${expName};`);
          continue;
        }
        throw createEsmError(`unsupported-export-declaration:${decl.type}`);
      }
      for (const sp of stmt.specifiers || []) {
        const localName = assertValidModuleBindingName(sp.local, 'export');
        const expName = assertValidModuleBindingName(sp.exported, 'export');
        const kind = topDecls.get(localName);
        if (!kind || kind === 'let' || kind === 'var') {
          throw createEsmError(`mutable-or-undeclared-export:${localName}`);
        }
        if (mutatedTopNames.has(localName)) {
          throw createEsmError(`mutated-export-binding:${localName}`);
        }
        bottomExportLines.push(`exports.${expName} = ${localName};`);
      }
      continue;
    }
    if (stmt.type === 'ExportDefaultDeclaration') {
      const decl = stmt.declaration;
      if ((decl.type === 'FunctionDeclaration' || decl.type === 'ClassDeclaration') && decl.id?.type === 'Identifier') {
        const name = assertValidModuleBindingName(decl.id, 'export');
        if (mutatedTopNames.has(name)) throw createEsmError(`mutated-default-export:${name}`);
        bodyChunks.push(terminateStatementChunk(cleaned.slice(decl.start, decl.end)));
        bottomExportLines.push(`exports.default = ${name};`);
        continue;
      }
      const exprText = cleaned.slice(decl.start, decl.end).replace(/;\s*$/, '');
      bodyChunks.push(`exports.default = (${exprText});`);
      continue;
    }
    bodyChunks.push(terminateStatementChunk(cleaned.slice(stmt.start, stmt.end)));
  }

  const outSections = ["'use strict';"];
  if (hoistedLines.length > 0) outSections.push(hoistedLines.join('\n'));
  if (bodyChunks.length > 0) outSections.push(bodyChunks.join('\n'));
  if (bottomExportLines.length > 0) outSections.push(bottomExportLines.join('\n'));
  return {
    cjsSource: `${outSections.join('\n\n')}\n`,
    deps,
  };
}

function assertAcyclicDependencyGraph(depsByFile) {
  const color = new Map(); // 0 = unvisited, 1 = visiting, 2 = done
  function dfs(node) {
    color.set(node, 1);
    const deps = depsByFile.get(node) || [];
    for (const next of deps) {
      if (!depsByFile.has(next)) continue;
      const c = color.get(next) || 0;
      if (c === 1) throw createEsmError(`cyclic-dependency:${node}->${next}`);
      if (c === 0) dfs(next);
    }
    color.set(node, 2);
  }
  for (const key of depsByFile.keys()) {
    if ((color.get(key) || 0) === 0) dfs(key);
  }
}

function normalizeExcludeDirSet(rawExcludeDirs) {
  const out = new Set();
  if (!Array.isArray(rawExcludeDirs)) return out;
  for (let i = 0; i < rawExcludeDirs.length; i += 1) {
    const raw = rawExcludeDirs[i];
    if (typeof raw !== 'string') continue;
    const norm = raw
      .replace(/\\/g, '/')
      .split('/')
      .filter((seg) => seg && seg !== '.')
      .join('/')
      .toLowerCase();
    if (norm) out.add(norm);
  }
  return out;
}

function isExcludedEsmRelDir(relPosix, excludeLowerSet) {
  if (excludeLowerSet.size === 0) return false;
  const low = relPosix.toLowerCase();
  if (excludeLowerSet.has(low)) return true;
  for (const ex of excludeLowerSet) {
    if (low.startsWith(`${ex}/`)) return true;
  }
  return false;
}

const MAX_ESM_JSON_DEPTH = 64;

function validateSafeEsmJson(rawText, relPosix) {
  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch (parseErr) {
    throw createEsmError(`invalid-json:${relPosix}:${parseErr.message}`, parseErr);
  }
  const stack = [{ value: parsed, depth: 0 }];
  while (stack.length > 0) {
    const { value, depth } = stack.pop();
    if (!value || typeof value !== 'object') continue;
    if (depth > MAX_ESM_JSON_DEPTH) {
      throw createEsmError(`json-max-depth-exceeded:${relPosix}`);
    }
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i += 1) {
        if (value[i] && typeof value[i] === 'object') {
          stack.push({ value: value[i], depth: depth + 1 });
        }
      }
      continue;
    }
    const keys = Object.keys(value);
    for (let i = 0; i < keys.length; i += 1) {
      const k = keys[i];
      if (DANGEROUS_BINDING_NAMES.has(k)) {
        throw createEsmError(`unsafe-json-key:${relPosix}:${k}`);
      }
      if (value[k] && typeof value[k] === 'object') {
        stack.push({ value: value[k], depth: depth + 1 });
      }
    }
  }
}

const FORBIDDEN_ENTRY_CHAR_RE = /[\x00-\x1f\x7f\u200b-\u200f\u2028-\u202f\u2060-\u206f\ufeff]/;

function collectEsmInputFiles(esmRootDir, options = {}) {
  const excludeLowerSet = normalizeExcludeDirSet(options && options.excludeDirs);
  const realRoot = fs.realpathSync(esmRootDir);
  const inputFiles = new Map();
  const outputRelCollisionCheck = new Map();
  let dirCount = 0;
  let totalBytes = 0n;

  function walk(dirPath) {
    const entries = fs.readdirSync(dirPath, { withFileTypes: true });
    entries.sort((a, b) => (a.name < b.name ? -1 : Number(a.name > b.name)));
    const sibLower = new Set();
    for (let i = 0; i < entries.length; i += 1) {
      const ent = entries[i];
      if (
        !ent.name ||
        FORBIDDEN_ENTRY_CHAR_RE.test(ent.name) ||
        ent.name.normalize('NFC') !== ent.name ||
        /[. ]$/.test(ent.name) ||
        isReservedSegment(ent.name)
      ) {
        throw createEsmError(`unsafe-entry-name:${ent.name}`);
      }
      const low = ent.name.toLowerCase();
      if (sibLower.has(low)) throw createEsmError(`case-collision:${ent.name}`);
      sibLower.add(low);

      const full = path.join(dirPath, ent.name);
      const relPosix = toPosix(path.relative(realRoot, full));
      if (isExcludedEsmRelDir(relPosix, excludeLowerSet)) continue;
      const st = fs.lstatSync(full, { bigint: true });
      if (st.isSymbolicLink()) throw createEsmError(`symlink-forbidden:${ent.name}`);
      if (st.isDirectory()) {
        dirCount += 1;
        if (dirCount > MAX_ESM_DIRS) throw createEsmError('dir-limit-exceeded');
        walk(full);
        continue;
      }
      if (!st.isFile() || st.nlink > 1n) {
        throw createEsmError(`non-regular-or-hardlink:${relPosix}`);
      }
      const ext = path.extname(ent.name).toLowerCase();
      if (!ALLOWED_ESM_EXTS.has(ext)) continue;
      if (inputFiles.size >= MAX_ESM_FILES) throw createEsmError('file-limit-exceeded');
      if (st.size > BigInt(MAX_ESM_FILE_BYTES)) throw createEsmError(`file-too-large:${relPosix}`);
      totalBytes += st.size;
      if (totalBytes > BigInt(MAX_ESM_TOTAL_BYTES)) throw createEsmError('total-size-limit-exceeded');
      const outRel = mapEsmRelToCjsRel(relPosix);
      const outLow = outRel.toLowerCase();
      if (outputRelCollisionCheck.has(outLow)) {
        throw createEsmError(`sibling-extension-collision:${relPosix}:${outputRelCollisionCheck.get(outLow)}`);
      }
      outputRelCollisionCheck.set(outLow, relPosix);
      inputFiles.set(relPosix, { full, outRel, ext });
    }
  }

  walk(realRoot);
  return inputFiles;
}

function lstatOrNull(filePath) {
  try {
    return fs.lstatSync(filePath, { bigint: true });
  } catch (err) {
    if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) return null;
    throw err;
  }
}

function hasSameStatIdentity(preStat, openStat) {
  if (!preStat || !openStat) return false;
  if (
    typeof preStat.dev !== 'bigint' ||
    typeof openStat.dev !== 'bigint' ||
    typeof preStat.ino !== 'bigint' ||
    typeof openStat.ino !== 'bigint'
  ) {
    return false;
  }
  if (preStat.ino === 0n || openStat.ino === 0n) return false;
  return preStat.dev === openStat.dev && preStat.ino === openStat.ino;
}

function readEsmFdBounded(fd, preStat, relPosix) {
  const st = fs.fstatSync(fd, { bigint: true });
  if (st.isSymbolicLink() || !st.isFile() || st.nlink !== 1n || !hasSameStatIdentity(preStat, st)) {
    throw createEsmError(`non-regular-or-hardlink:${relPosix}`);
  }
  if (st.size > BigInt(MAX_ESM_FILE_BYTES)) {
    throw createEsmError(`file-too-large:${relPosix}`);
  }
  const chunks = [];
  let total = 0;
  const scratch = Buffer.allocUnsafe(16384);
  while (true) {
    const bytesRead = fs.readSync(fd, scratch, 0, scratch.length, null);
    if (bytesRead === 0) break;
    total += bytesRead;
    if (total > MAX_ESM_FILE_BYTES) {
      throw createEsmError(`file-too-large:${relPosix}`);
    }
    chunks.push(Buffer.from(scratch.subarray(0, bytesRead)));
  }
  return Buffer.concat(chunks, total);
}

function readEsmInputBoundedNoFollow(filePath, relPosix) {
  const preStat = lstatOrNull(filePath);
  if (!preStat || preStat.isSymbolicLink() || !preStat.isFile() || preStat.nlink !== 1n) {
    throw createEsmError(`non-regular-or-hardlink:${relPosix}`);
  }
  const openFlags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0);
  const fd = fs.openSync(filePath, openFlags);
  let primaryErr = null;
  let closeErr = null;
  let outBuf = null;
  try {
    outBuf = readEsmFdBounded(fd, preStat, relPosix);
  } catch (err) {
    primaryErr = err;
    throw err;
  } finally {
    try {
      fs.closeSync(fd);
    } catch (err) {
      closeErr = err;
    }
  }
  if (!primaryErr && closeErr) throw closeErr;
  return outBuf;
}

function ensureSafeOutputDirSegments(baseDir, relDirSegments) {
  const baseStat = lstatOrNull(baseDir);
  if (baseStat && (baseStat.isSymbolicLink() || !baseStat.isDirectory())) {
    throw createEsmError('unsafe-output-dir');
  }
  if (!baseStat) fs.mkdirSync(baseDir, { recursive: true });
  let cursor = baseDir;
  for (let i = 0; i < relDirSegments.length; i += 1) {
    cursor = path.join(cursor, relDirSegments[i]);
    const st = lstatOrNull(cursor);
    if (st && (st.isSymbolicLink() || !st.isDirectory())) {
      throw createEsmError(`unsafe-output-dir:${relDirSegments.slice(0, i + 1).join('/')}`);
    }
    if (!st) fs.mkdirSync(cursor);
  }
  return cursor;
}

function assertSafePreSwapDest(dest, outRel) {
  const preSwap = lstatOrNull(dest);
  if (preSwap && (preSwap.isSymbolicLink() || !preSwap.isFile() || preSwap.nlink > 1n)) {
    throw createEsmError(`unsafe-output-file:${outRel}`);
  }
}

function writeOutputFileNoFollowAtomic(outCjsDir, outRel, buf) {
  const parts = outRel.split('/');
  const parentDir = ensureSafeOutputDirSegments(outCjsDir, parts.slice(0, -1));
  const dest = path.join(parentDir, parts[parts.length - 1]);
  const existing = lstatOrNull(dest);
  if (existing && (existing.isSymbolicLink() || !existing.isFile() || existing.nlink > 1n)) {
    throw createEsmError(`unsafe-output-file:${outRel}`);
  }
  const tmpPath = path.join(parentDir, `${parts[parts.length - 1]}.tmp.${process.pid}.${crypto.randomBytes(6).toString('hex')}`);
  const fd = fs.openSync(tmpPath, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL, 0o600);
  let closed = false;
  let committed = false;
  let primaryErr = null;
  let cleanupErr = null;
  try {
    fs.writeFileSync(fd, buf);
    fs.closeSync(fd);
    closed = true;
    assertSafePreSwapDest(dest, outRel);
    fs.renameSync(tmpPath, dest);
    committed = true;
  } catch (err) {
    primaryErr = err;
    throw err;
  } finally {
    if (!closed) {
      try {
        fs.closeSync(fd);
      } catch (closeErr) {
        cleanupErr = closeErr;
      }
    }
    if (!committed) {
      try {
        if (lstatOrNull(tmpPath)) fs.unlinkSync(tmpPath);
      } catch (unlinkErr) {
        if (unlinkErr && unlinkErr.code !== 'ENOENT' && !cleanupErr) cleanupErr = unlinkErr;
      }
    }
  }
  if (!primaryErr && cleanupErr) throw cleanupErr;
}

/**
 * Transpiles a strict immutable acyclic ESM directory tree into a CJS output directory.
 *
 * @param {string} esmRootDir
 * @param {string} outCjsDir
 * @param {{ acorn: { parse: Function }, excludeDirs?: string[] }} options
 * @returns {{ files: Map<string, Buffer> }}
 */
function transpileEsmTreeToCjsDir(esmRootDir, outCjsDir, { acorn: acornInst, excludeDirs = [] }) {
  const inputFiles = collectEsmInputFiles(esmRootDir, { excludeDirs });
  if (inputFiles.size === 0) {
    throw createEsmError('empty-esm-source-dir');
  }
  const depsByFile = new Map();
  const outFiles = new Map();
  let totalReadBytes = 0;

  for (const [relPosix, meta] of inputFiles.entries()) {
    const rawBuf = readEsmInputBoundedNoFollow(meta.full, relPosix);
    totalReadBytes += rawBuf.length;
    if (totalReadBytes > MAX_ESM_TOTAL_BYTES) {
      throw createEsmError('total-size-limit-exceeded');
    }
    if (meta.ext === '.json') {
      const decodedJson = decodeStrictUtf8(rawBuf, relPosix);
      validateSafeEsmJson(decodedJson, relPosix);
      outFiles.set(meta.outRel, Buffer.from(decodedJson, 'utf8'));
      continue;
    }
    const { cjsSource, deps } = transpileSingleEsmModule(decodeStrictUtf8(rawBuf, relPosix), relPosix, inputFiles, acornInst);
    depsByFile.set(relPosix, deps);
    outFiles.set(meta.outRel, Buffer.from(cjsSource, 'utf8'));
  }

  assertAcyclicDependencyGraph(depsByFile);

  ensureSafeOutputDirSegments(outCjsDir, []);
  for (const [outRel, buf] of outFiles.entries()) {
    writeOutputFileNoFollowAtomic(outCjsDir, outRel, buf);
  }
  return { files: outFiles };
}

module.exports = {
  BUNDLE_SYNTAX_INVALID_CODE,
  transpileSingleEsmModule,
  transpileEsmTreeToCjsDir,
};
