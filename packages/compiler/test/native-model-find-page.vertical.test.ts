// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { app } from '@archimancy/archimancy';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { expect, it } from 'vitest';
import type { ApplicationModelCommandParticipantClient, ApplicationModelQueryCursor } from '../../archimancy/src/application-models.js';
import { applicationNativeModelMethodDependencyFor, createApplicationNativeModelHandle, findPageApplicationNativeModelObjects, withApplicationNativeModelClients, withApplicationNativeModelReadClients } from '../../archimancy/src/native-model-execution.js';
import { emitGeneratedApplicationHttpServers } from '../src/application-http/index.js';
import { discoverApplicationGraphWithExports } from '../src/pipeline/index.js';

// typecast: This inert participant seam token checks exact forwarding only; real
// cursor origin/transaction/filter admission is exercised by PostgreSQL runtime tests.
const cursor = Object.freeze({}) as ApplicationModelQueryCursor;

function participant() {
  const calls: unknown[] = [];
  const row = { id: 'row-1', spec: { id: 'row-1', group: 'neutral' }, revision: '3' };
  const client: ApplicationModelCommandParticipantClient = {
    async get() { return row; },
    async query() { return { items: [row], nextCursor: 'unchanged-legacy-query' }; },
    async findPage(options) {
      expect(this).toBe(client);
      calls.push(options);
      return options.cursor === undefined ? { items: [row], nextCursor: cursor } : { items: [row] };
    },
    async create() { throw new Error('NEUTRAL_CREATE_NOT_USED'); },
    async patch() { throw new Error('NEUTRAL_PATCH_NOT_USED'); },
    async delete() { throw new Error('NEUTRAL_DELETE_NOT_USED'); },
  };
  return { client, calls, row };
}

it('public findPage hydrates snapshots, preserves the cursor and declares a read participant without replacing find', async () => {
  const application = app('neutral-participant-page');
  const entries = pgTable('neutral_participant_page', { id: text('id').primaryKey(), group: text('group').notNull() });
  const database = application.database.postgres('primary', { schema: { entries } });
  const Entry = application.model(entries, { name: 'PageEntry', database });
  expect(applicationNativeModelMethodDependencyFor(Entry.findPage)).toMatchObject({ model: Entry, modelName: 'PageEntry', method: 'findPage', access: 'read' });
  const { client, calls, row } = participant();
  await withApplicationNativeModelClients({ PageEntry: client }, async () => {
    const firstOptions = { where: { group: 'neutral' }, limit: 2 };
    const first = await Entry.findPage(firstOptions);
    expect(calls[0]).toBe(firstOptions);
    expect(first).toEqual({ items: [{ identity: row.id, value: row.spec, revision: '3' }], nextCursor: cursor });
    expect(first.nextCursor).toBe(cursor);
    const secondOptions = { where: { group: 'neutral' }, limit: 2, cursor: first.nextCursor };
    const second = await Entry.findPage(secondOptions);
    expect(calls[1]).toBe(secondOptions);
    expect(second).not.toHaveProperty('nextCursor');
    expect(await Entry.find({ limit: 1 })).toEqual(first.items);
    expect(calls).toHaveLength(2);
  });
  await expect(Entry.findPage({ limit: 2 })).rejects.toMatchObject({ code: 'COMMAND_PARTICIPANT_PAGE_TRANSACTION_REQUIRED', retryable: false });
  await expect(withApplicationNativeModelReadClients({ PageEntry: client }, () => Entry.findPage({ limit: 2 })))
    .rejects.toMatchObject({ code: 'COMMAND_PARTICIPANT_PAGE_TRANSACTION_REQUIRED' });
  const { findPage: _paging, ...readonlyClient } = client;
  await expect(withApplicationNativeModelReadClients({ PageEntry: readonlyClient }, () => Entry.findPage({ limit: 2 })))
    .rejects.toMatchObject({ code: 'COMMAND_PARTICIPANT_PAGE_TRANSACTION_REQUIRED' });
});

it('keeps a native findPage column and exposes paging on the collision-safe model API', () => {
  const application = app('neutral-participant-page-collision');
  const entries = pgTable('neutral_participant_page_collision', { id: text('id').primaryKey(), findPage: text('find_page') });
  const original = entries.findPage;
  const database = application.database.postgres('primary', { schema: { entries } });
  const Entry = application.model(entries, { name: 'PageCollision', database });
  expect(Entry.findPage).toBe(original);
  expect(Entry.$model.directMemberCollisions).toContain('findPage');
  expect(applicationNativeModelMethodDependencyFor(Entry.$model.api.findPage)).toMatchObject({ modelName: 'PageCollision', method: 'findPage', access: 'read' });
});

it('discovers the participant page dependency and executes the actual emitted HTTP model handle', async () => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-emitted-participant-page-'));
  try {
    const entrypoint = join(root, 'application.ts');
    await writeFile(entrypoint, `import { app, IdentityProvider } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { pgTable, text } from 'drizzle-orm/pg-core';
const application = app('neutral-emitted-participant-page');
application.provide(IdentityProvider, IdentityProvider.fromEvidence(async () => undefined));
const entries = pgTable('neutral_emitted_participant_page', { id: text('id').primaryKey(), group: text('group').notNull() });
const database = application.database.postgres('primary', { schema: { entries } });
const Entry = application.model(entries, { name: 'PageEntry', database });
application.http('pages').post('read', '/pages', { internal: true, input: type({ id: 'string' }), output: type({ count: 'number' }), authorize: () => true },
  async ({ input }) => Entry.edit(input.id, async () => { const page = await Entry.findPage({ where: { group: 'neutral' }, limit: 2 }); return { count: page.items.length }; })).public();
export const composition = application.composition;
`);
    const discovery = await discoverApplicationGraphWithExports(entrypoint, 'composition');
    if (!discovery.ok) throw new Error(discovery.error.message);
    const server = discovery.value.graph.nodes.find(node => node.kind === 'server');
    if (server?.kind !== 'server') throw new Error('Missing actual authored page server');
    // Nested callback access captures the model root; its paging method is
    // installed by the maintained handle. Graph IDs use normalized names.
    expect(server.routes[0]?.functionNative?.transaction?.modelBindings).toContainEqual(
      expect.objectContaining({ identifier: 'Entry', access: 'read', model: expect.objectContaining({ nodeId: 'model.page-entry' }) }));
    const artifacts = await emitGeneratedApplicationHttpServers({ graph: discovery.value.graph, entrypoint, outDir: join(root, 'http'), executionTarget: 'local' });
    const artifact = artifacts[0];
    if (!artifact) throw new Error('Missing actual generated page artifact');
    const source = await readFile(join(dirname(artifact.sourcePath), 'http.generated.ts'), 'utf8');
    expect(source).toContain('findPageApplicationNativeModelObjects');
    const file = ts.createSourceFile('http.generated.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const declarations = file.statements.filter((statement): statement is ts.FunctionDeclaration => ts.isFunctionDeclaration(statement)
      && statement.name !== undefined && statement.name.text === 'modelHandle');
    // The emitted handle delegates to the shared native model handle.
    expect(declarations).toHaveLength(1);
    // Execute the maintained emitted handle declarations only, with the real
    // native forwarding seam and an inert participant; the HTTP server/SQL stay idle.
    const handle = runInNewContext(declarations.map(node => node.getText(file)).join('\n') + "\nmodelHandle('PageEntry');", {
      createApplicationNativeModelHandle, findPageApplicationNativeModelObjects,
      findApplicationNativeModelObjects: async () => { throw new Error('LEGACY_QUERY_NOT_USED'); },
      getApplicationNativeModelObject: async () => { throw new Error('POINT_READ_NOT_USED'); },
      requireApplicationNativeModelObject: async () => { throw new Error('POINT_READ_NOT_USED'); },
      editApplicationNativeModelObject: async () => { throw new Error('EDIT_NOT_USED'); },
    });
    const { client, calls, row } = participant();
    await withApplicationNativeModelClients({ PageEntry: client }, async () => {
      const firstOptions = { limit: 2 };
      const first = await handle.findPage(firstOptions);
      expect(calls[0]).toBe(firstOptions);
      expect(first.items).toEqual([{ identity: row.id, value: row.spec, revision: '3' }]);
      expect(first.nextCursor).toBe(cursor);
      const secondOptions = { limit: 2, cursor: first.nextCursor };
      const second = await handle.findPage(secondOptions);
      expect(calls[1]).toBe(secondOptions);
      expect(second).not.toHaveProperty('nextCursor');
    });
  } finally { await rm(root, { recursive: true, force: true }); }
}, 120000);


it.each([
  { family: 'HTTP', path: 'application-http/index.ts', handle: 'modelHandle' },
  { family: 'workflow', path: 'application-workflows/source.ts', handle: 'functionNativeModelHandle' },
  { family: 'reactive', path: 'application-reactive/index.ts', handle: 'functionNativeModelHandle' },
  { family: 'agent', path: 'application-agents/index.ts', handle: 'localToolModelHandle' },
])('executes the maintained $family emitted template paging handle without bundling', async ({ path, handle }) => {
  const source = await readFile(new URL('../src/' + path, import.meta.url), 'utf8');
  const module = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const segments: string[] = [];
  const collect = (node: ts.Node): void => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) segments.push(node.text);
    if (ts.isTemplateExpression(node)) {
      segments.push(node.head.text, ...node.templateSpans.map(span => span.literal.text));
    }
    ts.forEachChild(node, collect);
  };
  collect(module);
  const importSegments = segments.filter(value => value.includes('findPageApplicationNativeModelObjects') && value.includes('@archimancy/archimancy/stream-worker-runtime'));
  const importsPaging = importSegments.some(segment => {
    const emitted = ts.createSourceFile('emitted-imports.mjs', segment, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    return emitted.statements.some(statement => ts.isImportDeclaration(statement)
      && ts.isStringLiteral(statement.moduleSpecifier) && statement.moduleSpecifier.text === '@archimancy/archimancy/stream-worker-runtime'
      && statement.importClause?.namedBindings !== undefined && ts.isNamedImports(statement.importClause.namedBindings)
      && statement.importClause.namedBindings.elements.some(element => element.name.text === 'findPageApplicationNativeModelObjects'));
  });
  expect(importsPaging).toBe(true);
  const body = segments.find(value => value.includes('function ' + handle + '('));
  if (!body) throw new Error('Missing maintained emitted participant handle segment: ' + path);
  const emitted = ts.createSourceFile('emitted-handle.mjs', body.slice(body.indexOf('function ' + handle + '(')), ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const declarations = emitted.statements.filter((statement): statement is ts.FunctionDeclaration => ts.isFunctionDeclaration(statement)
    && statement.name !== undefined && statement.name.text === handle);
  // Each family's emitted handle delegates to the shared native model handle.
  expect(declarations).toHaveLength(1);
  const { client, calls, row } = participant();
  const runtime = runInNewContext(declarations.map(node => node.getText(emitted)).join('\n') + '\n' + handle + "('PageEntry');", {
    createApplicationNativeModelHandle, findPageApplicationNativeModelObjects,
    findApplicationNativeModelObjects: async () => ({ items: [row] }),
    getApplicationNativeModelObject: async () => row,
    requireApplicationNativeModelObject: async () => row,
    editApplicationNativeModelObject: async () => { throw new Error('EDIT_NOT_USED'); },
  });
  await withApplicationNativeModelClients({ PageEntry: client }, async () => {
    const firstOptions = { where: { group: 'neutral' }, limit: 2 };
    const first = await runtime.findPage(firstOptions);
    expect(calls[0]).toBe(firstOptions);
    expect(first.items).toEqual([{ identity: row.id, value: row.spec, revision: '3' }]);
    expect(first.nextCursor).toBe(cursor);
    const secondOptions = { where: { group: 'neutral' }, limit: 2, cursor: first.nextCursor };
    const second = await runtime.findPage(secondOptions);
    expect(calls[1]).toBe(secondOptions);
    expect(second).not.toHaveProperty('nextCursor');
    expect(await runtime.find({ limit: 1 })).toEqual(first.items);
    expect(calls).toHaveLength(2);
  });
});
