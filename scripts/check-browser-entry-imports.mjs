// Refuses a runtime import that would put server-only Archimancy code into a browser bundle.
// Walks the source import graph of each public browser entry. Type-only imports are erased and
// allowed; a runtime import may reach another browser entry, a browser-safe core subpath (the ones
// @archimancy/vite's dependency zone names) or a third-party package, and nothing else from
// @archimancy or node:. The bundle-level check is packages/vite/test/browser-entry-dependency-zone.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const browserEntries = new Map([
  ['@archimancy/client', 'packages/client/src/index.ts'],
  ['@archimancy/identity/client', 'packages/identity/src/client.ts'],
  ['@archimancy/react', 'packages/react/src/index.ts'],
  ['@archimancy/react/identity', 'packages/react/src/identity.ts'],
]);
const browserSafeCore = new Set(['@archimancy/core/canonical-json', '@archimancy/core/approval']);

const failures = [];
const seen = new Set();
const pending = [...browserEntries.values()].map((path) => join(root, path));
while (pending.length > 0) {
  const file = pending.pop();
  if (seen.has(file)) continue;
  seen.add(file);
  for (const { specifier, line } of runtimeImports(file)) {
    const at = `${relative(root, file)}:${line}`;
    if (specifier.startsWith('.')) {
      pending.push(resolveRelative(file, specifier, at));
    } else if (browserEntries.has(specifier)) {
      pending.push(join(root, browserEntries.get(specifier)));
    } else if (specifier.startsWith('@archimancy/') && !browserSafeCore.has(specifier)) {
      failures.push(`${at} imports ${specifier} at runtime; use import type, a browser-safe core subpath (${[...browserSafeCore].join(', ')}) or keep the code in the browser package.`);
    } else if (specifier.startsWith('node:')) {
      failures.push(`${at} imports ${specifier}, which has no browser implementation.`);
    }
  }
}

if (failures.length > 0) {
  console.error('Browser entry import check failed:');
  for (const failure of failures) console.error(`- ${failure}`);
  process.exit(1);
}

function runtimeImports(file) {
  const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  const imports = [];
  const add = (node, specifier) => imports.push({
    specifier,
    line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1,
  });
  const visit = (node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier) && !isTypeOnlyImport(node.importClause)) {
      add(node, node.moduleSpecifier.text);
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier) && !isTypeOnlyExport(node)) {
      add(node, node.moduleSpecifier.text);
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword && node.arguments[0] && ts.isStringLiteral(node.arguments[0])) {
      add(node, node.arguments[0].text);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return imports;
}

function isTypeOnlyImport(clause) {
  if (!clause) return false;
  if (clause.isTypeOnly) return true;
  if (clause.name) return false;
  const bindings = clause.namedBindings;
  return Boolean(bindings && ts.isNamedImports(bindings) && bindings.elements.length > 0 && bindings.elements.every((element) => element.isTypeOnly));
}

function isTypeOnlyExport(node) {
  if (node.isTypeOnly) return true;
  const clause = node.exportClause;
  return Boolean(clause && ts.isNamedExports(clause) && clause.elements.length > 0 && clause.elements.every((element) => element.isTypeOnly));
}

function resolveRelative(from, specifier, at) {
  const base = resolve(dirname(from), specifier);
  for (const candidate of [base.replace(/\.js$/u, '.ts'), base.replace(/\.js$/u, '.tsx'), `${base}.ts`, join(base, 'index.ts')]) {
    if (existsSync(candidate)) return candidate;
  }
  throw new Error(`${at}: cannot resolve ${specifier}`);
}
