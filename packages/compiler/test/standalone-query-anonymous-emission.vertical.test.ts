import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { app, applicationGraphFor, IdentityProvider } from '@archimancy/archimancy';
import { ApplicationAuthorityService, InMemoryApplicationAuthorityRepository } from '@archimancy/operations';
import { type } from 'arktype';
import { pgTable, text } from 'drizzle-orm/pg-core';
import ts from 'typescript';
import { expect, it } from 'vitest';
import { applicationOperationInputDigest } from '../../archimancy/src/application-operation-runtime.js';
import { compileApplicationOperationCatalog } from '../src/application-operations/index.js';
import { emitGeneratedApplicationReactive } from '../src/application-reactive/index.js';

function initializer(source: ts.SourceFile, name: string): ts.Expression {
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (ts.isIdentifier(declaration.name) && declaration.name.text === name && declaration.initializer) return declaration.initializer;
    }
  }
  throw new Error(`Expected emitted variable ${name}.`);
}

function callback(source: string) {
  const module = ts.createSourceFile('callback.ts', source, ts.ScriptTarget.Latest, true);
  return new Function(`return (${initializer(module, 'callback').getText(module)});`)();
}

async function emittedQueryAuthorizer(module: ts.SourceFile, directory: string, queryId: string) {
  const queries = initializer(module, 'queries');
  if (!ts.isArrayLiteralExpression(queries)) throw new Error('Expected emitted query array.');
  for (const query of queries.elements) {
    if (!ts.isObjectLiteralExpression(query)) throw new Error('Expected emitted query object.');
    const property = (name: string) => query.properties.find(value => ts.isPropertyAssignment(value)
      && (ts.isIdentifier(value.name) || ts.isStringLiteral(value.name)) && value.name.text === name);
    const id = property('id');
    if (!id || !ts.isPropertyAssignment(id) || !ts.isStringLiteral(id.initializer) || id.initializer.text !== queryId) continue;
    const authorize = property('authorize');
    if (!authorize || !ts.isPropertyAssignment(authorize) || !ts.isArrowFunction(authorize.initializer)
      || !ts.isCallExpression(authorize.initializer.body) || !ts.isIdentifier(authorize.initializer.body.expression)) {
      throw new Error('Expected emitted query authorizer callback invocation.');
    }
    const alias = authorize.initializer.body.expression.text;
    const imports = module.statements.filter(ts.isImportDeclaration).filter(declaration => {
      const bindings = declaration.importClause?.namedBindings;
      return bindings && ts.isNamedImports(bindings) && bindings.elements.some(element =>
        element.name.text === alias && element.propertyName?.text === 'callback');
    });
    const imported = imports[0];
    if (imports.length !== 1 || !imported || !ts.isStringLiteral(imported.moduleSpecifier)
      || !imported.moduleSpecifier.text.startsWith('./') || !imported.moduleSpecifier.text.endsWith('.js')) {
      throw new Error('Expected one exact emitted callback import.');
    }
    const value = callback(await readFile(join(directory, imported.moduleSpecifier.text.replace(/\.js$/, '.ts')), 'utf8'));
    return new Function(alias, `return (${authorize.initializer.getText(module)});`)(value);
  }
  throw new Error(`Expected emitted query ${queryId}.`);
}

it('emits explicit standalone anonymous admission without classifying permissive siblings or bypassing their authorizers', async () => {
  const application = app('standalone-anonymous-emission', { namespace: 'standalone-anonymous-emission' });
  application.provide(IdentityProvider, IdentityProvider.from(async () => { throw new Error('authentication-required'); }, {
    authenticateOptional: async request => request.headers.has('authorization') ? { state: 'rejected' } : { state: 'absent' },
  }));
  const records = pgTable('standalone_records', { id: text('id').primaryKey() });
  const database = application.database.postgres('records', { schema: { records } });
  const Record = application.model(records, { name: 'Record', database });
  const read = application.query('records.release.v1', {
    input: type({}), output: type({ ok: 'boolean' }), database, reads: [Record],
    authorize: () => false, run: async () => ({ ok: true }),
  }).public({ anonymous: true });
  const protectedRead = application.query('records.private.v1', {
    input: type({}), output: type({ ok: 'boolean' }), database, reads: [Record],
    authorize: () => true, run: async () => ({ ok: true }),
  });
  application.gateway('reads', { visibility: 'public', queries: [read, protectedRead], deployment: {
    namespace: 'standalone-anonymous-emission', cursorSecret: { name: 'read-cursor', key: 'secret' },
  } });
  const graph = applicationGraphFor(application.composition);
  if (!graph) throw new Error('Expected authored query graph.');
  const catalog = compileApplicationOperationCatalog(graph);
  const publicOperation = catalog.operations.find(operation => operation.transports.some(transport => transport.id === read.name));
  expect(publicOperation).toMatchObject({ kind: 'query', authority: { classification: 'public', anonymousAccess: true } });
  const protectedOperation = catalog.operations.find(operation => operation.transports.some(transport => transport.id === protectedRead.name));
  expect(protectedOperation).toMatchObject({ kind: 'query', authority: { classification: 'application-policy' } });
  expect(protectedOperation?.authority.anonymousAccess).toBeUndefined();
  const outDir = await mkdtemp(join(tmpdir(), 'neutral-standalone-anonymous-'));
  try {
    const artifacts = await emitGeneratedApplicationReactive({ graph, outDir, entrypoint: import.meta.filename });
    const artifact = artifacts.find(candidate => candidate.kind === 'queryGateway');
    if (!artifact) throw new Error('Expected generated query gateway.');
    const generated = await readFile(join(dirname(artifact.sourcePath), 'gateway.generated.ts'), 'utf8');
    const optional = await readFile(join(dirname(artifact.sourcePath), 'optional-authentication.generated.ts'), 'utf8');
    const authenticateOptional = callback(optional);
    const module = ts.createSourceFile('gateway.generated.ts', generated, ts.ScriptTarget.Latest, true);
    const names = ['admitRequest', 'admitExternalQuery', 'admitQuery'];
    const corridor = names.map(name => {
      const functions = module.statements.filter(ts.isFunctionDeclaration).filter(declaration => declaration.name?.text === name);
      if (functions.length !== 1 || !functions[0]) throw new Error(`Expected one emitted ${name} function.`);
      return functions[0].getText(module);
    }).join('\n');
    const admit = new Function('authenticateOptionalRequest', 'authenticateRequest', 'applicationOperationInputDigest',
      `${corridor}; return admitQuery;`)(authenticateOptional,
      async () => { throw new Error('authenticated-sibling-required'); }, applicationOperationInputDigest);
    const request = () => new Request(`http://gateway/__archimancy/v1/queries/${read.id}/snapshot`, { method: 'POST' });
    const admitted = await admit(request(), { id: read.id }, {});
    expect(admitted).toMatchObject({
      kind: 'anonymous-query', operationId: publicOperation?.id, inputDigest: applicationOperationInputDigest({}),
    });
    await expect(admit(new Request(request(), { headers: { authorization: 'Bearer invalid' } }), { id: read.id }, {})).resolves.toBeUndefined();
    await expect(admit(request(), { id: protectedRead.id }, {})).rejects.toThrow('authenticated-sibling-required');
    if (!publicOperation) throw new Error('Expected public query operation.');
    expect(admitted.operationId).toBe(publicOperation.id);
    const gateway = graph.nodes.find(node => node.kind === 'gateway' && node.name === 'reads');
    if (gateway?.kind !== 'gateway') throw new Error('Expected the actual query gateway.');
    const authority = new ApplicationAuthorityService(new InMemoryApplicationAuthorityRepository());
    const principal = await authority.admitAnonymousQuery({ catalog: { ...catalog, state: 'active' },
      operationId: admitted.operationId, audience: gateway.id, inputDigest: admitted.inputDigest,
      trustedContextDigest: 'neutral-empty-context' });
    expect(principal.queryOperationId).toBe(publicOperation.id);
    const deny = await emittedQueryAuthorizer(module, dirname(artifact.sourcePath), read.id);
    const allow = await emittedQueryAuthorizer(module, dirname(artifact.sourcePath), protectedRead.id);
    // Execute the exact query object's wrapper with the canonical principal from its own admission.
    await expect(deny(principal, {}, {})).resolves.toBe(false);
    await expect(allow(principal, {}, {})).resolves.toBe(true);
  } finally { await rm(outDir, { recursive: true, force: true }); }
}, 120_000);
