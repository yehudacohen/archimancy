import { createServer } from 'node:http';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { app, applicationGraphFor, IdentityProvider } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { expect, it } from 'vitest';
import { emitGeneratedApplicationHttpServers } from '../src/application-http/index.js';
import { compileApplicationOperationCatalog } from '../src/application-operations/index.js';
import { emitGeneratedApplicationReactive } from '../src/application-reactive/index.js';
import { generatedApplicationFetchGatewayModules } from '../src/application-fetch-gateway/index.js';

it('emits a custom view POST under its original query catalog, private receiver and method-aware host', async () => {
  const application = app('neutral-native-query-post', { namespace: 'neutral-native-query-post' });
  application.provide(IdentityProvider, IdentityProvider.deterministic({ mode: 'starter', application: 'neutral-native-query-post',
    subject: 'reader', audience: ['neutral-native-query-post'], catalogRevision: 'catalog-v1', authorityRevision: 'authority-v1' }));
  const entries = pgTable('entries', { id: text('id').primaryKey() });
  const database = application.database.postgres('entries', { schema: { entries } });
  const Entry = application.model(entries, { name: 'Entry', database });
  const Read = Entry.view({ input: type({ id: 'string' }), output: type({ id: 'string' }), database,
    authorize: ({ principal }) => principal.id === 'reader', budgets: { timeoutMs: 500, maxRows: 2, maxResultBytes: 512 },
  }, function readEntry(input) { return { id: input.id }; });
  application.http('entries').postQuery('read', '/entries/read', Read);
  const graph = applicationGraphFor(application.composition);
  if (!graph) throw new Error('Missing original query graph');
  const query = graph.nodes.find(node => node.kind === 'query');
  if (query?.kind !== 'query') throw new Error('Missing original query');
  expect(query).not.toHaveProperty('selection'); expect(query.handlerInvocation).toBe('input-context');
  const catalog = compileApplicationOperationCatalog(graph, { requireClassified: true });
  const operation = catalog.operations.find(value => value.placement.nodeId === query.id);
  expect(operation).toMatchObject({ kind: 'query', transports: expect.arrayContaining([
    { id: 'entries:POST:read', transport: 'http', server: 'entries', route: { name: 'read', method: 'POST', path: '/entries/read' } },
  ]) });
  expect(catalog.operations.some(value => value.kind === 'http.route')).toBe(false);
  const outDir = await mkdtemp(join(tmpdir(), 'archimancy-neutral-query-post-'));
  try {
    const artifacts = await emitGeneratedApplicationReactive({ graph, outDir, entrypoint: import.meta.filename });
    const artifact = artifacts.find(value => value.kind === 'queryGateway');
    if (!artifact) throw new Error('Missing owning query receiver');
    const source = await readFile(join(dirname(artifact.sourcePath), 'gateway.generated.ts'), 'utf8');
    expect(source).toContain(`postRoutes: ${JSON.stringify([{ path: '/entries/read', query: query.publicId ?? `${query.name}.${query.version}` }])}`);
    expect(source).toContain('route.method === request.method');
    expect(source).toContain('route.path === new URL(request.url).pathname && route.query === query.id');
    expect(source).toContain('Internal query gateway requires signed workload admission.');
    expect(source).toMatch(/timeoutMs["']?\s*:\s*500/);
    // Exercise the real emitted Node body collector over loopback. Only the
    // isolated body adapter is extracted; SQL/identity startup is not executed.
    const helpersStart = source.indexOf('const postReadPaths ='), helpersEnd = source.indexOf('const handle = gateway', helpersStart);
    const parsed = ts.createSourceFile('gateway.generated.ts', source, ts.ScriptTarget.Latest, true);
    const admitQuery = parsed.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'admitQuery');
    if (!admitQuery) throw new Error('Missing actual emitted admission dispatcher');
    const admitted = Object.freeze({ principal: { id: 'neutral-reader' } });
    const dispatch = runInNewContext(admitQuery.getText(parsed) + '\nadmitQuery;', { URL, admitExternalQuery: async () => admitted });
    const queryId = query.publicId ?? `${query.name}.${query.version}`;
    expect(await dispatch(new Request('http://neutral.test/entries/read', { method: 'POST' }), { id: queryId }, { id: 'one' })).toBe(admitted);
    const rejectedAliases: readonly (readonly [string, string, string])[] = [['GET', '/entries/read', queryId], ['POST', '/entries/read', 'Entry.foreign'], ['POST', '/queries/' + queryId + '/snapshot', queryId]];
    for (const [method, path, id] of rejectedAliases) {
      await expect(dispatch(new Request('http://neutral.test' + path, { method }), { id }, {})).rejects.toThrow(/signed workload admission/);
    }
    const webRequest = parsed.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'webRequest');
    if (!webRequest || helpersStart < 0 || helpersEnd < 0) throw new Error('Missing emitted body adapter');
    const helpers = runInNewContext(source.slice(helpersStart, helpersEnd) + '\n' + webRequest.getText(parsed) + '\n({webRequest, QueryPostRequestTooLarge});', { Buffer, URL, Request });
    const server = createServer(async (incoming, outgoing) => {
      try { const request = await helpers.webRequest(incoming, new AbortController().signal); outgoing.writeHead(200); outgoing.end(String((await request.arrayBuffer()).byteLength)); }
      catch (cause) { outgoing.writeHead(cause instanceof helpers.QueryPostRequestTooLarge ? 413 : 500); outgoing.end(); }
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
      const address = server.address(); if (!address || typeof address === 'string') throw new Error('Missing neutral listener');
      const origin = `http://127.0.0.1:${address.port}`;
      expect((await fetch(origin + '/entries/read', { method: 'POST', body: '{}' })).status).toBe(200);
      expect((await fetch(origin + '/entries/read', { method: 'POST', body: 'x'.repeat(1_048_577) })).status).toBe(413);
      const chunked = new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(1_048_577)); controller.close(); } });
      expect((await fetch(origin + '/entries/read', { method: 'POST', body: chunked, ...{ duplex: 'half' } })).status).toBe(413);
      expect((await fetch(origin + '/entries/read', { method: 'POST', body: '{}' })).status).toBe(200);
    } finally { await new Promise<void>((resolve, reject) => server.close(cause => cause ? reject(cause) : resolve())); }
    const host = generatedApplicationFetchGatewayModules(graph);
    expect(host?.files['gateway.generated.ts']).toContain('read-post:/entries/read');
    expect(host?.files['http-routing.generated.ts']).toContain('read-post:');
  } finally { await rm(outDir, { recursive: true, force: true }); }
}, 60000);

it('keeps an ordinary POST named read keyed at the actual emitted mutation boundary', async () => {
  const application = app('neutral-ordinary-read-post', { namespace: 'neutral-ordinary-read-post' });
  application.provide(IdentityProvider, IdentityProvider.deterministic({ mode: 'starter', application: 'neutral-ordinary-read-post',
    subject: 'reader', audience: ['neutral-ordinary-read-post'], catalogRevision: 'catalog-v1', authorityRevision: 'authority-v1' }));
  const table = pgTable('ordinary_entries', { id: text('id').primaryKey() });
  const database = application.database.postgres('ordinary-entries', { schema: { table } });
  const Entry = application.model(table, { name: 'OrdinaryEntry', database });
  const Read = Entry.view({ input: type({ id: 'string' }), output: type({ id: 'string' }), database, authorize: () => true }, function read(input) { return { id: input.id }; });
  application.http('ordinary').post('read', '/read', { input: type({ id: 'string' }), output: type({ id: 'string' }), authorize: () => true,
    __generatedBindings: { Read } }, async ({ input }) => Read(input));
  const graph = applicationGraphFor(application.composition); if (!graph) throw new Error('Missing genuine ordinary POST graph');
  const catalog = compileApplicationOperationCatalog(graph, { requireClassified: true });
  expect(catalog.operations.some(value => value.kind === 'http.route')).toBe(true);
  const outDir = await mkdtemp(join(tmpdir(), 'archimancy-neutral-ordinary-post-'));
  try {
    const artifacts = await emitGeneratedApplicationHttpServers({ graph, operationCatalog: catalog, outDir, entrypoint: import.meta.filename });
    const artifact = artifacts[0]; if (!artifact) throw new Error('Missing ordinary POST artifact');
    const source = await readFile(join(dirname(artifact.sourcePath), 'http.generated.ts'), 'utf8');
    const parsed = ts.createSourceFile('http.generated.ts', source, ts.ScriptTarget.Latest, true);
    const key = parsed.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'requestIdempotencyKey');
    const failure = parsed.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === 'HttpFailure');
    if (!key || !failure) throw new Error('Missing actual emitted mutation identity guard');
    const readKey = runInNewContext(failure.getText(parsed) + '\n' + key.getText(parsed) + '\nrequestIdempotencyKey;');
    for (const headers of [{}, { 'idempotency-key': ' ' }, { 'idempotency-key': 'x'.repeat(257) }]) {
      expect(() => readKey(new Request('http://neutral.test/read', { method: 'POST', headers }))).toThrow('idempotency_key_required');
    }
    expect(readKey(new Request('http://neutral.test/read', { method: 'POST', headers: { 'idempotency-key': ' exact ' } }))).toBe('exact');
    expect(source).toContain(': requestIdempotencyKey(request, route.idempotency)');
  } finally { await rm(outDir, { recursive: true, force: true }); }
}, 60000);
