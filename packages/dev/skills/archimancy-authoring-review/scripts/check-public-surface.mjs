#!/usr/bin/env node
// Read-only, bounded source-accounting check. No type checker, build, network or runtime effects.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const skillRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
// The audited semantic source boundary. Other transitive/upstream type detail is explicitly excluded.
// Keep this independent of map.nestedSources so dropping a whole mapped file is detected.
const nestedSourceFiles = [
  "packages/ai/src/contracts.ts",
  "packages/archimancy/src/application-actors.ts",
  "packages/archimancy/src/application-ai.ts",
  "packages/archimancy/src/application-assembly-profiles.ts",
  "packages/archimancy/src/application-authority.ts",
  "packages/archimancy/src/application-builder.ts",
  "packages/archimancy/src/application-capability-implementation.ts",
  "packages/archimancy/src/application-configuration.ts",
  "packages/archimancy/src/application-domain-decisions.ts",
  "packages/archimancy/src/application-event-catalog.ts",
  "packages/archimancy/src/application-finite-jobs.ts",
  "packages/archimancy/src/application-gateway.ts",
  "packages/archimancy/src/application-http.ts",
  "packages/archimancy/src/application-managed-models.ts",
  "packages/archimancy/src/application-model-update-contract.ts",
  "packages/archimancy/src/application-models.ts",
  "packages/archimancy/src/application-object-storage-runtime-handle.ts",
  "packages/archimancy/src/application-object-storage.ts",
  "packages/archimancy/src/application-profiles.ts",
  "packages/archimancy/src/application-provider-accounting.ts",
  "packages/archimancy/src/application-provider-construction.ts",
  "packages/archimancy/src/application-providers.ts",
  "packages/archimancy/src/application-queries.ts",
  "packages/archimancy/src/application-query-batching.ts",
  "packages/archimancy/src/application-query-selection.ts",
  "packages/archimancy/src/application-reactive.ts",
  "packages/archimancy/src/application-sagas.ts",
  "packages/archimancy/src/application-schedule.ts",
  "packages/archimancy/src/application-search.ts",
  "packages/archimancy/src/application-signals.ts",
  "packages/archimancy/src/application-workflow-types.ts",
  "packages/archimancy/src/native-models.ts",
  "packages/archimancy/src/workflow-runtime.ts",
  "packages/client/src/actors.ts",
  "packages/client/src/agents.ts",
  "packages/client/src/command-store.ts",
  "packages/client/src/operations.ts",
  "packages/client/src/signals.ts",
  "packages/client/src/store.ts",
  "packages/code-agent/src/code-agent-definition.ts",
  "packages/ml/src/decision.ts",
  "packages/ml/src/index.ts",
  "packages/react/src/index.ts",
  "packages/research/src/research-agent.ts",
  "packages/sdk/src/interfaces.ts",
  "packages/sdk/src/runtime.ts",
  "packages/testing/src/journey.ts",
  "packages/typetainer/src/index.ts"
];
export const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const readJson = path => JSON.parse(readFileSync(path, 'utf8'));
const modifiers = node => ts.canHaveModifiers(node) ? ts.getModifiers(node) ?? [] : [];
const exported = node => modifiers(node).some(m => m.kind === ts.SyntaxKind.ExportKeyword);

function source(repo, path) {
  return ts.createSourceFile(path, readFileSync(resolve(repo, path), 'utf8'), ts.ScriptTarget.Latest, true);
}

/** Public syntax, not implementations: nested type members and object-helper names. */
export function declarationShapes(repo, file) {
  return declarationShapesFromText(file, readFileSync(resolve(repo, file), 'utf8'));
}

export function declarationShapesFromText(file, text) {
  const ast = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const result = [];
  const shape = node => {
    if (ts.isFunctionLike(node)) {
      return {
        kind: ts.SyntaxKind[node.kind],
        modifiers: modifiers(node).map(m => ts.SyntaxKind[m.kind]),
        optional: Boolean(node.questionToken),
        typeParameters: node.typeParameters?.map(p => p.getText(ast)) ?? [],
        parameters: node.parameters.map(p => p.getText(ast)),
        result: node.type?.getText(ast) ?? 'inferred',
      };
    }
    if (ts.isPropertyAssignment(node)) return { name: node.name.getText(ast), value: shape(node.initializer) };
    if (ts.isShorthandPropertyAssignment(node)) return { name: node.name.text };
    if (ts.isObjectLiteralExpression(node)) return node.properties.map(p => ({ name: p.name?.getText(ast), shape: shape(p) }));
    if (ts.isCallExpression(node) && node.arguments[0] && ts.isObjectLiteralExpression(node.arguments[0])) return shape(node.arguments[0]);
    return { kind: ts.SyntaxKind[node.kind], name: node.name?.getText(ast), type: node.type?.getText(ast), optional: Boolean(node.questionToken), modifiers: modifiers(node).map(m => ts.SyntaxKind[m.kind]) };
  };
  for (const node of ast.statements) {
    if (!exported(node)) continue;
    if (ts.isInterfaceDeclaration(node)) {
      result.push({ name: node.name.text, kind: 'interface', shape: {
        typeParameters: node.typeParameters?.map(p => p.getText(ast)) ?? [],
        heritage: node.heritageClauses?.map(h => h.getText(ast)) ?? [],
        members: node.members.map(m => ({ name: m.name?.getText(ast) ?? '(call/index)', text: m.getText(ast) })),
      } });
    } else if (ts.isTypeAliasDeclaration(node)) {
      result.push({ name: node.name.text, kind: 'type', shape: { typeParameters: node.typeParameters?.map(p => p.getText(ast)) ?? [], definition: node.type.getText(ast) } });
    } else if (ts.isFunctionDeclaration(node) && node.name) {
      result.push({ name: node.name.text, kind: 'function', shape: shape(node) });
    } else if (ts.isClassDeclaration(node) && node.name) {
      result.push({ name: node.name.text, kind: 'class', shape: {
        typeParameters: node.typeParameters?.map(p => p.getText(ast)) ?? [],
        heritage: node.heritageClauses?.map(h => h.getText(ast)) ?? [],
        members: node.members.filter(m => !modifiers(m).some(x => x.kind === ts.SyntaxKind.PrivateKeyword) && !ts.isPrivateIdentifier(m.name ?? node.name))
          .map(m => ({ name: m.name?.getText(ast) ?? 'constructor', shape: shape(m) })),
      } });
    } else if (ts.isVariableStatement(node)) {
      for (const d of node.declarationList.declarations) result.push({ name: d.name.getText(ast), kind: 'value', shape: d.type?.getText(ast) ?? (d.initializer ? shape(d.initializer) : null) });
    }
  }
  return result;
}

/** Explicit root exports and star edges, including aliases and type-only declarations. */
export function rootExportShape(repo) {
  const ast = source(repo, 'packages/archimancy/src/index.ts');
  return ast.statements.filter(ts.isExportDeclaration).map(n => ({
    source: n.moduleSpecifier?.text,
    typeOnly: n.isTypeOnly,
    names: n.exportClause && ts.isNamedExports(n.exportClause)
      ? n.exportClause.elements.map(e => ({ name: e.name.text, from: e.propertyName?.text, typeOnly: n.isTypeOnly || e.isTypeOnly }))
      : null,
  }));
}

export function actualEntrypoints(repo, directory) {
  const manifest = readJson(resolve(repo, directory, 'package.json'));
  const entries = [];
  for (const [name, value] of Object.entries(manifest.exports ?? {})) {
    const target = typeof value === 'string' ? value : value.types;
    if (!target?.startsWith('./dist/') || !target.endsWith('.d.ts')) throw new Error(`Unsupported declaration export: ${manifest.name}:${name}`);
    const pattern = `${directory}/src/${target.slice(7, -5)}.ts`;
    if (pattern.includes('*')) {
      const dir = dirname(pattern);
      const [prefix, suffix] = pattern.slice(dir.length + 1).split('*');
      for (const file of readdirSync(resolve(repo, dir)).sort()) {
        if (file.startsWith(prefix) && file.endsWith(suffix)) {
          const wildcard = file.slice(prefix.length, file.length - suffix.length);
          entries.push({ name: name.replace('*', wildcard), source: `${dir}/${file}` });
        }
      }
    } else {
      if (!existsSync(resolve(repo, pattern))) throw new Error(`Missing export source: ${pattern}`);
      entries.push({ name, source: pattern });
    }
  }
  return entries.sort((a, b) => a.name.localeCompare(b.name));
}

export function checkCoverage(repo, map = readJson(resolve(skillRoot, 'references/public-surface-map.json'))) {
  const errors = [];
  const inventory = readJson(resolve(repo, 'docs/v0.9-public-contract.json'));
  const guide = readFileSync(resolve(skillRoot, 'references/construct-guide.md'), 'utf8');
  const anchors = new Set([...guide.matchAll(/^#{1,6} (.+)$/gm)].map(m => m[1].toLowerCase().replace(/[^\p{L}\p{N}\s-]/gu, '').replace(/\s/gu, '-')));
  const topics = new Map(map.topics.map(t => [t.id, t]));
  function topic(id, context) {
    const t = topics.get(id);
    if (!t || !['covered', 'excluded'].includes(t.disposition) || !t.reason?.trim() || !anchors.has(t.anchor)) errors.push(`Invalid topic ${id}: ${context}`);
    return t;
  }
  for (const t of map.topics) topic(t.id, t.id);
  const mapped = new Map(map.packages.map(p => [p.name, p]));
  if (mapped.size !== map.packages.length) errors.push('Duplicate package mapping');
  const rootRoutes = new Map(map.rootSymbols.flatMap(g => g.names.map(name => [name, g.topic])));
  if (rootRoutes.size !== map.rootSymbols.reduce((n, g) => n + g.names.length, 0)) errors.push('Duplicate umbrella symbol disposition');
  const rootInventory = inventory.packages.find(p => p.name === '@archimancy/archimancy').entrypoints.find(e => e.name === '.').symbols;
  if (JSON.stringify([...rootRoutes.keys()].sort()) !== JSON.stringify([...rootInventory].sort())) errors.push('Unmapped/stale umbrella symbols');
  for (const [name, id] of rootRoutes) topic(id, `umbrella:${name}`);
  const publishable = source(repo, 'scripts/publishable-packages.mjs');
  const stringArray = name => {
    const declaration = publishable.statements.filter(ts.isVariableStatement).flatMap(n => n.declarationList.declarations).find(d => d.name.getText(publishable) === name);
    const array = declaration?.initializer?.arguments?.[0];
    return array && ts.isArrayLiteralExpression(array) ? array.elements.map(e => e.text) : undefined;
  };
  const catalogNames = stringArray('publishablePackageNames');
  const privateNames = stringArray('privateWorkspacePackageNames');
  if (!catalogNames || !privateNames) errors.push('Cannot inspect publishable package catalog');
  else {
    // The public inventory never lists private workspace packages, so the catalog is compared without them.
    const directories = catalogNames.filter(n => !privateNames.includes(n)).map(n => `packages/${n}`).sort();
    if (JSON.stringify(directories) !== JSON.stringify(inventory.packages.map(p => p.directory).sort())) errors.push('Publishable package catalog/inventory drift');
  }
  const counts = { packages: 0, entrypoints: 0, symbols: 0, commands: 0, rootExplicitValues: 0, nestedDeclarations: 0, coveredSymbols: 0, excludedSymbols: 0 };
  for (const p of inventory.packages) {
    const m = mapped.get(p.name);
    if (!m) { errors.push(`Unmapped package ${p.name}`); continue; }
    mapped.delete(p.name);
    counts.packages++;
    const manifest = readJson(resolve(repo, p.directory, 'package.json'));
    if (digest({ exports: manifest.exports ?? {}, bin: manifest.bin ?? null }) !== m.exportMapDigest) errors.push(`Conditional export/bin map drift ${p.name}`);
    const supplements = (map.manifestSupplements ?? []).filter(e => e.package === p.name);
    for (const e of supplements) {
      if (p.entrypoints.some(i => i.name === e.name)) errors.push(`Supplement is now in authoritative inventory; reconcile ${p.name}:${e.name}`);
      if (digest(declarationShapes(repo, e.source)) !== e.declarationDigest) errors.push(`Supplement declaration drift ${p.name}:${e.name}`);
      if (digest(readFileSync(resolve(repo, e.source), 'utf8')) !== e.sourceDigest) errors.push(`Supplement barrel drift ${p.name}:${e.name}`);
      for (const c of e.conditions ?? []) {
        const shapes = declarationShapes(repo, c.source).filter(d => !c.symbols || c.symbols.includes(d.name));
        if (c.symbols?.some(s => !shapes.some(d => d.name === s)) || digest(shapes) !== c.digest) errors.push(`Conditional implementation signature drift ${c.source}`);
      }
    }
    const entrypoints = [...p.entrypoints, ...supplements];
    if (JSON.stringify(actualEntrypoints(repo, p.directory)) !== JSON.stringify(entrypoints.map(e => ({ name: e.name, source: e.source })).sort((a, b) => a.name.localeCompare(b.name)))) errors.push(`Manifest/inventory entrypoint drift ${p.name}`);
    const entries = new Map(m.entrypoints.map(e => [e.name, e]));
    if (entries.size !== m.entrypoints.length) errors.push(`Duplicate entrypoint mapping ${p.name}`);
    for (const e of entrypoints) {
      const item = entries.get(e.name);
      if (!item) { errors.push(`Unmapped entrypoint ${p.name}:${e.name}`); continue; }
      entries.delete(e.name);
      topic(item.topic, `${p.name}:${e.name}`);
      for (const [symbol, id] of Object.entries(item.symbolTopics ?? {})) {
        if (!e.symbols.includes(symbol)) errors.push(`Stale symbol override ${p.name}:${e.name}:${symbol}`);
        topic(id, `${p.name}:${e.name}:${symbol}`);
      }
      if (item.count !== e.symbols.length || item.digest !== digest(e.symbols)) errors.push(`Symbol inventory drift ${p.name}:${e.name}`);
      if (item.source !== e.source) errors.push(`Source drift ${p.name}:${e.name}`);
      counts.entrypoints++;
      counts.symbols += e.symbols.length;
      for (const symbol of e.symbols) {
        const id = p.name === '@archimancy/archimancy' && e.name === '.' ? rootRoutes.get(symbol) : item.symbolTopics?.[symbol] ?? item.topic;
        if (topic(id, `${p.name}:${e.name}:${symbol}`)?.disposition === 'covered') counts.coveredSymbols++;
        else counts.excludedSymbols++;
      }
    }
    for (const name of entries.keys()) errors.push(`Stale entrypoint ${p.name}:${name}`);
    const commands = Object.keys(typeof manifest.bin === 'object' ? manifest.bin : {});
    if (typeof manifest.bin === 'string') commands.push(p.name);
    if (JSON.stringify([...commands].sort()) !== JSON.stringify([...p.commands].sort())) errors.push(`Command inventory drift ${p.name}`);
    if (JSON.stringify(m.commands.map(c => c.name).sort()) !== JSON.stringify([...p.commands].sort())) errors.push(`Unmapped/stale commands ${p.name}`);
    for (const c of m.commands) { topic(c.topic, `${p.name}:bin:${c.name}`); counts.commands++; }
  }
  for (const name of mapped.keys()) errors.push(`Stale package mapping ${name}`);
  for (const e of map.manifestSupplements ?? []) if (!inventory.packages.some(p => p.name === e.package)) errors.push(`Unknown supplement package ${e.package}`);
  const shapes = rootExportShape(repo);
  if (digest(shapes) !== map.rootExportDigest) errors.push('Umbrella export syntax drift');
  const valueNames = [...new Set(shapes.flatMap(e => e.names?.filter(n => !n.typeOnly).map(n => n.name) ?? []))].sort();
  const roots = new Map(map.rootValues.flatMap(g => g.names.map(n => [n, g.topic])));
  if (roots.size !== map.rootValues.reduce((n, g) => n + g.names.length, 0)) errors.push('Duplicate root value disposition');
  for (const name of valueNames) {
    if (!roots.has(name)) errors.push(`Unmapped explicit umbrella value ${name}`);
    else { topic(roots.get(name), name); roots.delete(name); counts.rootExplicitValues++; }
  }
  for (const name of roots.keys()) errors.push(`Stale explicit umbrella value ${name}`);
  const stars = shapes.filter(s => !s.names).map(s => `${s.typeOnly ? 'type:' : 'value:'}${s.source}`);
  if (JSON.stringify(stars.sort()) !== JSON.stringify(map.rootStars.map(s => s.source).sort())) errors.push('Unmapped/stale root star export');
  for (const s of map.rootStars) topic(s.topic, s.source);
  if (JSON.stringify(map.nestedSources.map(f => f.file).sort()) !== JSON.stringify(nestedSourceFiles)) errors.push('Unmapped/stale nested source files');
  for (const f of map.nestedSources) {
    const declarations = declarationShapes(repo, f.file);
    const groups = new Map(f.declarations.map(d => [`${d.kind}:${d.name}`, d]));
    if (groups.size !== f.declarations.length) errors.push(`Duplicate nested declaration ${f.file}`);
    for (const d of declarations) {
      const key = `${d.kind}:${d.name}`;
      const m = groups.get(key);
      // Overloads share a name: all signatures are frozen in the grouped digest.
      if (!m) { errors.push(`Unmapped nested declaration ${f.file}:${key}`); continue; }
      topic(m.topic, `${f.file}:${key}`);
    }
    for (const [key, m] of groups) {
      const found = declarations.filter(d => `${d.kind}:${d.name}` === key);
      if (!found.length) errors.push(`Stale nested declaration ${f.file}:${key}`);
      else if (digest(found.map(d => d.shape)) !== m.digest) errors.push(`Nested signature/member drift ${f.file}:${key}`);
      counts.nestedDeclarations++;
    }
  }
  return { scope: map.scope, counts, errors };
}

/** Resolve one exact symbol without printing the full machine inventory. */
export function lookupSurface(repo, packageName, entrypoint, symbol, map = readJson(resolve(skillRoot, 'references/public-surface-map.json'))) {
  const inventory = readJson(resolve(repo, 'docs/v0.9-public-contract.json'));
  const p = inventory.packages.find(p => p.name === packageName);
  const e = p?.entrypoints.find(e => e.name === entrypoint)
    ?? map.manifestSupplements?.find(e => e.package === packageName && e.name === entrypoint);
  if (!e || !e.symbols.includes(symbol)) throw new Error(`Unknown public symbol ${packageName}:${entrypoint}:${symbol}`);
  const topicId = packageName === '@archimancy/archimancy' && entrypoint === '.'
    ? map.rootSymbols.find(g => g.names.includes(symbol))?.topic
    : (() => {
      const item = map.packages.find(p => p.name === packageName)?.entrypoints.find(e => e.name === entrypoint);
      return item?.symbolTopics?.[symbol] ?? item?.topic;
    })();
  const topic = map.topics.find(t => t.id === topicId);
  if (!topic) throw new Error('Unmapped public symbol');
  return { package: packageName, entrypoint, symbol, ...topic, guide: `construct-guide.md#${topic.anchor}` };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const i = process.argv.indexOf('--repo');
  const repo = i < 0 ? resolve(skillRoot, '../../../..') : resolve(process.argv[i + 1]);
  const lookup = process.argv.indexOf('--lookup');
  const report = lookup < 0 ? checkCoverage(repo)
    : lookupSurface(repo, process.argv[lookup + 1], process.argv[lookup + 2], process.argv[lookup + 3]);
  console.log(JSON.stringify(report, null, 2));
  if (report.errors?.length) process.exitCode = 1;
}
