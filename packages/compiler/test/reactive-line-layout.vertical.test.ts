import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { SourceMap } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { gunzipSync, gzipSync } from 'node:zlib';
import type { ApplicationGraph } from '@archimancy/core';
import ts from 'typescript';
import { expect, it } from 'vitest';
import { compileApplicationOperationCatalog } from '../src/application-operations/index.js';
import { emitGeneratedApplicationReactive } from '../src/application-reactive/index.js';
import { discoverApplicationGraph } from '../src/pipeline/index.js';

// Inspect the real bundle, then execute only its exact pure catalog initializer.
// No replacement decoder, runtime listener, SQL connection or provider effect.
function emittedCatalog(source: string, encoded: string, digest: string) {
  const parsed = ts.createSourceFile('runtime.mjs', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const encodedNodes: ts.StringLiteral[] = [];
  const globals: Record<string, unknown> = { Buffer };
  for (const statement of parsed.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
    const module = statement.moduleSpecifier.text;
    const bindings = statement.importClause?.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings)) continue;
    for (const binding of bindings.elements) {
      const imported = binding.propertyName?.text ?? binding.name.text;
      if (module === 'node:crypto' && imported === 'createHash') globals[binding.name.text] = createHash;
      if (module === 'node:zlib' && imported === 'gunzipSync') globals[binding.name.text] = gunzipSync;
    }
  }
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteral(node) && node.text === encoded) encodedNodes.push(node);
    ts.forEachChild(node, visit);
  };
  visit(parsed);
  expect(encodedNodes).toHaveLength(1);
  const containsDigest = (root: ts.Node): boolean => {
    let found = false;
    const scan = (node: ts.Node): void => {
      if (ts.isStringLiteral(node) && node.text === digest) found = true;
      if (!found) ts.forEachChild(node, scan);
    };
    scan(root);
    return found;
  };
  let current: ts.Node | undefined = encodedNodes[0]?.parent;
  while (current && !(ts.isCallExpression(current) && containsDigest(current))) current = current.parent;
  if (!current) throw new Error('Missing actual emitted digest-pinned catalog initializer');
  const expression = current.getText(parsed);
  const values: ts.StringLiteral[] = [];
  const collectValues = (node: ts.Node): void => {
    if (ts.isStringLiteral(node)) values.push(node);
    ts.forEachChild(node, collectValues);
  };
  collectValues(current);
  expect(values.some(value => value.text === 'GENERATED_JSON_DIGEST_MISMATCH')).toBe(true);
  const digests = values.filter(value => value.text === digest);
  expect(digests).toHaveLength(1);
  const digestToken = digests[0];
  if (!digestToken) throw new Error('Missing actual digest token');
  const start = current.getStart(parsed);
  const invalidDigest = expression.slice(0, digestToken.getStart(parsed) - start)
    + JSON.stringify('0'.repeat(64)) + expression.slice(digestToken.getEnd() - start);
  return { expression, invalidDigest, evaluate: (text = expression): unknown => runInNewContext(`(${text})`, globals) };
}

async function assertRealReactiveSourcePositions(options: {
  readonly source: string;
  readonly map: string;
  readonly sourceMapPath: string;
  readonly encoded: string;
  readonly capturedAuthorizationSource: string;
}) {
  const payload = JSON.parse(options.map);
  const mapping = new SourceMap(payload);
  const bundle = ts.createSourceFile('runtime.mjs', options.source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const directory = dirname(options.sourceMapPath);
  // Canonicalize only file identity (/var vs /private/var), never emitted bytes.
  const originalPath = (source: string) => realpathSync(source.startsWith('file:')
    ? fileURLToPath(source) : resolve(directory, source));
  const at = (offset: number) => {
    const point = bundle.getLineAndCharacterOfPosition(offset);
    const entry = mapping.findEntry(point.line, point.character);
    if (!('originalSource' in entry)) throw new Error('Missing external source-map entry at tested token');
    return entry;
  };
  const literals: ts.StringLiteral[] = [];
  const subjectTokens: ts.Identifier[] = [];
  const collect = (node: ts.Node): void => {
    if (ts.isStringLiteral(node) && node.text === options.encoded) literals.push(node);
    if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.name) && node.name.text === 'subject') subjectTokens.push(node.name);
    ts.forEachChild(node, collect);
  };
  collect(bundle);
  expect(literals).toHaveLength(1);
  const literal = literals[0];
  if (!literal) throw new Error('Missing emitted catalog literal');
  const generatedPath = realpathSync(join(directory, 'gateway.generated.ts'));
  const generated = ts.createSourceFile(generatedPath, await readFile(generatedPath, 'utf8'), ts.ScriptTarget.Latest, true);
  const originals: ts.StringLiteral[] = [];
  const originalCollect = (node: ts.Node): void => {
    if (ts.isStringLiteral(node) && node.text === options.encoded) originals.push(node);
    ts.forEachChild(node, originalCollect);
  };
  originalCollect(generated);
  expect(originals).toHaveLength(1);
  const originalLiteral = originals[0];
  if (!originalLiteral) throw new Error('Missing generated catalog literal');
  const originalStart = generated.getLineAndCharacterOfPosition(originalLiteral.getStart(generated));
  const assertLiteralAttribution = (offset: number) => {
    const entry = at(offset);
    expect(originalPath(entry.originalSource)).toBe(generatedPath);
    expect(entry.originalLine).toBe(originalStart.line);
    expect(entry.originalColumn).toBe(originalStart.character);
  };
  assertLiteralAttribution(literal.getStart(bundle));
  const text = literal.getText(bundle);
  const continuationOffsets = [...text.matchAll(/\\\n/gu)].map(match => literal.getStart(bundle) + match.index + 2);
  expect(continuationOffsets.length).toBeGreaterThan(2);
  for (const offset of [continuationOffsets[0], continuationOffsets[Math.floor(continuationOffsets.length / 2)], continuationOffsets.at(-1)]) {
    if (offset === undefined) throw new Error('Missing wrapped catalog continuation sample');
    assertLiteralAttribution(offset);
  }

  // A token after the many inserted physical lines must map to its exact
  // original token. This catches line-accounting drift after literal wrapping.
  const followingProperty = (literalNode: ts.Node) => {
    let current: ts.Node | undefined;
    // Minification renames the inflator, so find the enclosing call by its
    // maxOutputLength property rather than relying on the identifier name.
    current = literalNode.parent;
    while (current) {
      const names: ts.Identifier[] = [];
      const scan = (node: ts.Node): void => {
        if (ts.isPropertyAssignment(node) && ts.isIdentifier(node.name) && node.name.text === 'maxOutputLength') names.push(node.name);
        ts.forEachChild(node, scan);
      };
      if (ts.isCallExpression(current)) scan(current);
      if (names.length === 1) return names[0];
      current = current.parent;
    }
    throw new Error('Missing catalog inflator length property');
  };
  const emittedLengthProperty = followingProperty(literal);
  const originalLengthProperty = followingProperty(originalLiteral);
  if (!emittedLengthProperty || !originalLengthProperty) throw new Error('Missing length-property token');
  const expectedProperty = generated.getLineAndCharacterOfPosition(originalLengthProperty.getStart(generated));
  const mappedProperty = at(emittedLengthProperty.getStart(bundle));
  expect(originalPath(mappedProperty.originalSource)).toBe(generatedPath);
  expect(mappedProperty.originalLine).toBe(expectedProperty.line);
  expect(mappedProperty.originalColumn).toBe(expectedProperty.character);

  // Captured callbacks currently map to their generated callback module.
  // The helper does not invent an authored-fixture line mapping.
  const callbackFiles = (await readdir(directory)).filter(name => /^authorize-[a-f0-9]{12}\.generated\.ts$/u.test(name));
  const callbackMatches: Array<{ path: string; file: ts.SourceFile; subject: ts.Identifier }> = [];
  for (const name of callbackFiles) {
    const path = realpathSync(join(directory, name));
    const source = await readFile(path, 'utf8');
    if (!source.includes(options.capturedAuthorizationSource)) continue;
    const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
    const subjects: ts.Identifier[] = [];
    const visit = (node: ts.Node): void => {
      if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.name) && node.name.text === 'subject') subjects.push(node.name);
      ts.forEachChild(node, visit);
    };
    visit(file);
    expect(subjects).toHaveLength(1);
    const subject = subjects[0];
    if (subject) callbackMatches.push({ path, file, subject });
  }
  expect(callbackMatches).toHaveLength(1);
  const callback = callbackMatches[0];
  if (!callback) throw new Error('Missing exact captured authorization source');
  const expectedSubject = callback.file.getLineAndCharacterOfPosition(callback.subject.getStart(callback.file));
  const mappedSubjects = subjectTokens.flatMap(token => {
    const point = bundle.getLineAndCharacterOfPosition(token.getStart(bundle));
    const entry = mapping.findEntry(point.line, point.character);
    return 'originalSource' in entry && originalPath(entry.originalSource) === callback.path ? [entry] : [];
  });
  expect(mappedSubjects).toHaveLength(1);
  expect(mappedSubjects[0]).toMatchObject({ originalLine: expectedSubject.line, originalColumn: expectedSubject.character });
}

it('wraps the actual reactive bundle catalog literal without changing complete hydration or integrity', async () => {
  const entrypoint = new URL('./fixtures/v06-native-query-app.ts', import.meta.url).pathname;
  const discovered = await discoverApplicationGraph(entrypoint, 'nativeQueryApplication');
  if (!discovered.ok) throw new Error(discovered.error.message);
  // Labelled neutral schema fixture: deterministic high-entropy strings ensure
  // the compressed catalog itself has a long literal, without consumer data.
  const values = Array.from({ length: 2_000 }, (_, index) => createHash('sha256').update(`neutral-value-${index}`).digest('hex'));
  const graph: ApplicationGraph = {
    ...discovered.value,
    nodes: discovered.value.nodes.map(node => node.kind === 'query'
      ? { ...node, input: { ...node.input, jsonSchema: { type: 'object', required: ['organizationId'],
        properties: { organizationId: { type: 'string' }, optionalFixtureValue: { type: 'string', enum: values } }, additionalProperties: false } } }
      : node),
  };
  const catalog = compileApplicationOperationCatalog(graph);
  expect(catalog.operations.some(operation => operation.kind === 'query')).toBe(true);
  const raw = Buffer.from(JSON.stringify(catalog));
  const digest = createHash('sha256').update(raw).digest('hex');
  const encoded = gzipSync(raw, { level: 9 }).toString('base64');
  expect(encoded.length).toBeGreaterThan(50_000);
  const directory = await mkdtemp(join(tmpdir(), 'archimancy-reactive-line-layout-'));
  try {
    const emit = async () => {
      const artifacts = await emitGeneratedApplicationReactive({ graph, operationCatalog: catalog, outDir: directory, entrypoint });
      const artifact = artifacts.find(candidate => candidate.kind === 'queryGateway');
      if (!artifact) throw new Error('Missing real reactive query-gateway artifact');
      const [source, map, manifest] = await Promise.all([
        readFile(artifact.sourcePath, 'utf8'), readFile(artifact.sourceMapPath, 'utf8'), readFile(artifact.manifestPath, 'utf8'),
      ]);
      expect(artifact.digest).toBe(`sha256:${createHash('sha256').update(source).digest('hex')}`);
      expect(artifact.sizeBytes).toBe(Buffer.byteLength(source));
      return { source, map, manifest, sourceMapPath: artifact.sourceMapPath };
    };
    const first = await emit();
    const pinned = emittedCatalog(first.source, encoded, digest);
    expect(JSON.stringify(pinned.evaluate())).toBe(raw.toString('utf8'));
    expect(() => pinned.evaluate(pinned.invalidDigest)).toThrow('GENERATED_JSON_DIGEST_MISMATCH');
    const limited = pinned.expression.replace(/maxOutputLength:\s*\d+/u, 'maxOutputLength:32');
    expect(limited).not.toBe(pinned.expression);
    expect(() => pinned.evaluate(limited)).toThrow();

    console.info(JSON.stringify({ fixture: 'neutral-reactive-line-layout', jsBytes: Buffer.byteLength(first.source),
      mapBytes: Buffer.byteLength(first.map), maxPhysicalLine: Math.max(...first.source.split('\n').map(line => line.length)),
      catalogLiteralMaxPhysicalLine: Math.max(...pinned.expression.split('\n').map(line => line.length)) }));

    // Causal gate: removing ONLY bundleReactive's lineLimit leaves hydration
    // intact but fails these assertions on this >50KB compressed literal.
    // This is a fixture-specific approximate bound, not a universal 160 cap.
    expect(pinned.expression).toContain('\\\n');
    expect(Math.max(...pinned.expression.split('\n').map(line => line.length))).toBeLessThan(1_024);
    const sourceMap = JSON.parse(first.map);
    expect(sourceMap.version).toBe(3);
    expect(sourceMap.sourcesContent).toBeUndefined();
    expect(sourceMap.sources.some((name: string) => name.endsWith('gateway.generated.ts'))).toBe(true);
    const query = graph.nodes.find(node => node.kind === 'query');
    if (query?.kind !== 'query') throw new Error('Missing captured query authorization');
    const sourcePositions = { source: first.source, map: first.map, sourceMapPath: first.sourceMapPath,
      encoded, capturedAuthorizationSource: query.authorizationSource };
    await assertRealReactiveSourcePositions(sourcePositions);
    await expect(assertRealReactiveSourcePositions({ ...sourcePositions,
      map: JSON.stringify({ ...sourceMap, mappings: '' }) })).rejects.toThrow('Missing external source-map entry');

    // Same fixture, paths and head; no path-normalization hides a difference.
    expect(await emit()).toEqual(first);
  } finally { await rm(directory, { recursive: true, force: true }); }
}, 120_000);
