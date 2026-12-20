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

const FORBIDDEN_TOP_LEVEL_DECLS = new Set(['module', 'exports', 'require', '__filename', '__dirname']);
const DANGEROUS_BINDING_NAMES = new Set(['__proto__', 'constructor', 'prototype']);
const WIN_RESERVED_RE = /^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|CLOCK\$|COM[1-9]|LPT[1-9])$/i;
const ALLOWED_ESM_EXTS = new Set(['.mjs', '.js', '.json']);
const MAX_ESM_FILES = 256;
const MAX_ESM_DIRS = 256;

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
      if (s.type === 'VariableDeclaration') {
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

    if (node.type === 'PropertyDefinition') {
      if (node.key) walk(node.key);
      if (node.value) {
        thisOwnerDepth += 1;
        walk(node.value);
        thisOwnerDepth -= 1;
      }
      return;
    }

    if (isFn) fnOrStaticDepth += 1;
    if (isNonArrowThisOwner) thisOwnerDepth += 1;

    let pushedScope = false;
    if (isScopeNode) {
      const localSet = new Set();
      if (isFn) {
        if (node.id?.type === 'Identifier' && node.type !== 'FunctionDeclaration') localSet.add(node.id.name);
        for (const p of node.params || []) {
          for (const n of collectPatternNames(p)) localSet.add(n);
        }
      } else if (node.type === 'CatchClause' && node.param) {
        for (const n of collectPatternNames(node.param)) localSet.add(n);
      } else if (node.type === 'BlockStatement' || node.type === 'StaticBlock') {
        collectBlockLocalDecls(node.body, localSet);
      } else if (
        (node.type === 'ForStatement' && node.init?.type === 'VariableDeclaration') ||
        ((node.type === 'ForInStatement' || node.type === 'ForOfStatement') && node.left?.type === 'VariableDeclaration')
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
        bodyChunks.push(cleaned.slice(decl.start, decl.end));
        bottomExportLines.push(`exports.default = ${name};`);
        continue;
      }
      const exprText = cleaned.slice(decl.start, decl.end).replace(/;\s*$/, '');
      bodyChunks.push(`exports.default = (${exprText});`);
      continue;
    }
    bodyChunks.push(cleaned.slice(stmt.start, stmt.end));
  }

  const outSections = [];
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

function collectEsmInputFiles(esmRootDir) {
  const realRoot = fs.realpathSync(esmRootDir);
  const inputFiles = new Map();
  const outputRelCollisionCheck = new Map();
  let dirCount = 0;

  function walk(dirPath) {
    const entries = fs.readdirSync(dirPath, { withFileTypes: true });
    entries.sort((a, b) => (a.name < b.name ? -1 : Number(a.name > b.name)));
    const sibLower = new Set();
    for (let i = 0; i < entries.length; i += 1) {
      const ent = entries[i];
      if (!ent.name || ent.name.includes('\0') || /[. ]$/.test(ent.name) || isReservedSegment(ent.name)) {
        throw createEsmError(`unsafe-entry-name:${ent.name}`);
      }
      const low = ent.name.toLowerCase();
      if (sibLower.has(low)) throw createEsmError(`case-collision:${ent.name}`);
      sibLower.add(low);

      const full = path.join(dirPath, ent.name);
      const st = fs.lstatSync(full, { bigint: true });
      if (st.isSymbolicLink()) throw createEsmError(`symlink-forbidden:${ent.name}`);
      const relPosix = toPosix(path.relative(realRoot, full));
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

/**
 * Transpiles a strict immutable acyclic ESM directory tree into a CJS output directory.
 *
 * @param {string} esmRootDir
 * @param {string} outCjsDir
 * @param {{ acorn: { parse: Function } }} options
 * @returns {{ files: Map<string, Buffer> }}
 */
function transpileEsmTreeToCjsDir(esmRootDir, outCjsDir, { acorn: acornInst }) {
  const inputFiles = collectEsmInputFiles(esmRootDir);
  if (inputFiles.size === 0) {
    throw createEsmError('empty-esm-source-dir');
  }
  const depsByFile = new Map();
  const outFiles = new Map();

  for (const [relPosix, meta] of inputFiles.entries()) {
    const rawBuf = fs.readFileSync(meta.full);
    if (meta.ext === '.json') {
      JSON.parse(rawBuf.toString('utf8'));
      outFiles.set(meta.outRel, rawBuf);
      continue;
    }
    const { cjsSource, deps } = transpileSingleEsmModule(rawBuf.toString('utf8'), relPosix, inputFiles, acornInst);
    depsByFile.set(relPosix, deps);
    outFiles.set(meta.outRel, Buffer.from(cjsSource, 'utf8'));
  }

  assertAcyclicDependencyGraph(depsByFile);

  fs.mkdirSync(outCjsDir, { recursive: true });
  for (const [outRel, buf] of outFiles.entries()) {
    const dest = path.join(outCjsDir, ...outRel.split('/'));
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, buf);
  }
  return { files: outFiles };
}

module.exports = {
  transpileSingleEsmModule,
  transpileEsmTreeToCjsDir,
};
