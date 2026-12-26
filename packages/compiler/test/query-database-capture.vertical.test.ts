// typecast-file-boundary: Neutral serialized graph and instrumented callback fixtures; no provider or SQL is started.
import { build as esbuildBuild } from 'esbuild';
import { generatedEsmGlobalDefinitions } from '../src/node-module-resolution.js';
import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ApplicationGraph, ApplicationModelNode, ApplicationQueryNode } from '@archimancy/core';
import { serializeApplicationCallback } from '../../archimancy/src/application-callback.js';
import { applicationDatabaseHandle, withApplicationDatabaseRuntimeResolver } from '../../archimancy/src/relational-runtime.js';
import { ApplicationQueryAuthorizationError } from '../../archimancy/src/query-gateway.js';
import { ApplicationQueryAuthorizationError as RuntimeAuthorizationError } from '../../archimancy/src/query-runtime.js';
import { emitGeneratedApplicationReactive, writeQueryCallbackModule } from '../src/application-reactive/index.js';
import { createApplicationMemberSlot, invokeApplicationMember, resolveApplicationLocalMemberBindings } from '@archimancy/runtime/member-slot';
import { localDevDetachedMemberCallback } from '../src/pipeline/local-dev-query-body.js';
import { observeLocalRuntimeModuleLocation, localRuntimeModuleLocationRefusal } from '../src/local-runtime-module-location.js';
import { queryImportedModuleSyntax } from '../src/application-reactive/query-imported-module-syntax.js';
import { createLocalDevModuleBodyTracker } from '../src/pipeline/local-dev-body-source-tracker.js';
import { prepareLocalDevBodyCapture } from '../src/pipeline/local-dev-body-capture.js';
import { instrumentApplicationCallbackRegistrations } from '../src/pipeline/entrypoint-discovery.js';
import { discoverApplicationGraphWithExports } from '../src/pipeline/index.js';

async function fixture(run: string, form: 'options' | 'function-native' = 'options', propertySelected = false) {
  const root = await mkdtemp(join(tmpdir(), 'neutral-query-database-capture-'));
  const file = join(root, 'view.ts');
  const source = `import { database } from './profile.js';
import { loadDashboard } from './loader.js';
${propertySelected ? 'const selection = { database };\n' : ''}
${form === 'options' ? `app.view('dashboard', { database, run: ${run} });`
    : `app.view({ ${propertySelected ? 'database: selection.database' : 'database'} }, ${run});`}`;
  await writeFile(file, source);
  // DATA only. Executing the authoring barrel would fail, so it cannot become
  // an accidental runtime dependency hidden by a harmless stub.
  await writeFile(join(root, 'profile.ts'), `throw new Error('AUTHORING_MODULE_EXECUTED');
export const database = application.include(agenticProfilesWith()).database;`);
  await writeFile(join(root, 'loader.ts'), 'export function loadDashboard(input, context, selected) { return selected.select(); }');
  const binding = applicationDatabaseHandle({ kind: 'applicationDatabase', name: 'neutral', provider: { kind: 'postgres' }, schema: {} });
  let callback: (...args: never[]) => unknown = () => undefined;
  const instrumented = instrumentApplicationCallbackRegistrations(source, file);
  const executable = instrumented.replace(/^import[^;]+;/gm, '');
  Function('app', 'database', 'loadDashboard', executable)(
    { view(_contract: unknown, options: { run: typeof callback } | typeof callback) { callback = typeof options === 'function' ? options : options.run; } }, binding,
    (_input: unknown, _context: unknown, selected: { select(): unknown }) => selected.select(),
  );
  return { root, file, source, binding, callback, close: () => rm(root, { recursive: true, force: true }) };
}

describe('declared query database lexical capture', () => {
  it.each(['options', 'function-native'] as const)('lowers an include-projected imported database with %s and preserves managed resolution', async form => {
    const f = await fixture('async function dashboard(input, context) { return loadDashboard(input, context, database); }', form);
    try {
      const serialized = serializeApplicationCallback({ registrar: 'view', argumentIndex: 1, property: 'run', label: 'neutral view', callback: f.callback,
        queryDatabase: { binding: f.binding, name: f.binding.name } });
      expect(serialized.dependencies?.queryDatabaseCapture).toEqual({ identifier: '__archimancyQueryDatabase', name: 'neutral', bindings: ['database'] });
      expect(serialized.source).not.toContain('__archimancyQueryDatabase');
      expect(serialized.dependencies?.source).not.toContain('profile');
      expect(serialized.dependencies?.source).toContain('loader');
      const query = { id: 'query.neutral.v1', kind: 'query', database: { name: 'neutral', connectionEnvName: 'NEUTRAL_DATABASE_URL' } } as ApplicationQueryNode;
      const graph: ApplicationGraph = { apiVersion: 'archimancy.appGraph/v1alpha1', kind: 'ApplicationGraph', metadata: { name: 'neutral-query', namespace: 'neutral' }, nodes: [query], edges: [], providerRequirements: [], providerBindings: [], compatibility: { stablePublicApis: [], documentedInternalContracts: [], experimentalSurfaces: [], postV3Surfaces: [], labels: [] } };
      await writeQueryCallbackModule(f.root, 'neutral', serialized.source, serialized.dependencies, query, graph);
      const emitted = await readFile(join(f.root, 'neutral.generated.ts'), 'utf8');
      expect(emitted).not.toContain('profile');
      expect(emitted).toContain('applicationDatabaseHandle as __archimancyQueryDatabaseFactory');
      // Evaluate only this fixed neutral generated callback and pure helper,
      // injecting the genuine maintained managed-execution resolver.
      const callback = Function('__archimancyQueryDatabaseFactory', 'loadDashboard', emitted.replace(/^import[^;]+;/gm, '').replace('export const callback', 'const callback') + '\nreturn callback;')(
        applicationDatabaseHandle, (_input: unknown, _context: unknown, selected: { select(): unknown }) => selected.select(),
      ) as () => Promise<unknown>;
      await expect(callback()).rejects.toThrow('only callable inside a managed');
      const sentinel = { selected: true };
      await expect(withApplicationDatabaseRuntimeResolver(binding => {
        expect(binding.name).toBe('neutral');
        return { select: () => sentinel } as never;
      }, () => callback())).resolves.toBe(sentinel);
      for (const dependencies of [
        { ...serialized.dependencies!, queryDatabaseCapture: { identifier: '__archimancyQueryDatabase', name: 'foreign', bindings: ['database'] } },
        { ...serialized.dependencies!, queryDatabaseCapture: { identifier: 'database', name: 'neutral', bindings: ['database'] } },
        { ...serialized.dependencies!, source: 'const __archimancyQueryDatabaseFactory = () => 1;' },
      ]) await expect(writeQueryCallbackModule(f.root, 'rejected', serialized.source, dependencies, query, graph)).rejects.toThrow('APPLICATION_QUERY_DATABASE_CAPTURE_INVALID');
    } finally { await f.close(); }
  });

  it('keeps module dependencies when the body destructures its input with a default', async () => {
    const f = await fixture(`async function dashboard(input, context) { const { limit, mode = 'all' } = input; return loadDashboard({ limit, mode }, context, database); }`);
    try {
      const serialized = serializeApplicationCallback({ registrar: 'view', argumentIndex: 1, property: 'run', label: 'neutral view', callback: f.callback,
        allowDeferredResolution: true, queryDatabase: { binding: f.binding, name: f.binding.name } });
      expect(serialized.unresolved).toBeUndefined();
      expect(serialized.dependencies?.queryDatabaseCapture?.bindings).toEqual(['database']);
      expect(serialized.dependencies?.source).toContain('loader');
      const query = { id: 'query.neutral.v1', kind: 'query', database: { name: 'neutral', connectionEnvName: 'NEUTRAL_DATABASE_URL' } } as ApplicationQueryNode;
      const graph: ApplicationGraph = { apiVersion: 'archimancy.appGraph/v1alpha1', kind: 'ApplicationGraph', metadata: { name: 'neutral-query', namespace: 'neutral' }, nodes: [query], edges: [], providerRequirements: [], providerBindings: [], compatibility: { stablePublicApis: [], documentedInternalContracts: [], experimentalSurfaces: [], postV3Surfaces: [], labels: [] } };
      await writeQueryCallbackModule(f.root, 'defaulted', serialized.source, serialized.dependencies, query, graph);
      expect(await readFile(join(f.root, 'defaulted.generated.ts'), 'utf8')).toContain('import { loadDashboard }');
    } finally { await f.close(); }
  });

  it('reports an unresolved capture instead of emitting a database-only closure', async () => {
    // `app` exists where the fixture evaluates, but no authored module declares it.
    const f = await fixture('async function dashboard(input, context) { return loadDashboard(input, app, database); }');
    try {
      const serialized = serializeApplicationCallback({ registrar: 'view', argumentIndex: 1, property: 'run', label: 'neutral view', callback: f.callback,
        allowDeferredResolution: true, queryDatabase: { binding: f.binding, name: f.binding.name } });
      expect(serialized.unresolved).toEqual(['app']);
      expect(serialized.dependencies).toBeUndefined();
    } finally { await f.close(); }
  });

  it('exports the database and imported helper names from a member, and an edit calling both installs in place', async () => {
    const f = await fixture('async function dashboard(input, context) { return loadDashboard(input, context, database); }');
    try {
      const serialized = serializeApplicationCallback({ registrar: 'view', argumentIndex: 1, property: 'run', label: 'neutral view', callback: f.callback,
        queryDatabase: { binding: f.binding, name: f.binding.name } });
      const query = { id: 'query.neutral.v1', kind: 'query', database: { name: 'neutral', connectionEnvName: 'NEUTRAL_DATABASE_URL' } } as ApplicationQueryNode;
      const graph: ApplicationGraph = { apiVersion: 'archimancy.appGraph/v1alpha1', kind: 'ApplicationGraph', metadata: { name: 'neutral-query', namespace: 'neutral' }, nodes: [query], edges: [], providerRequirements: [], providerBindings: [], compatibility: { stablePublicApis: [], documentedInternalContracts: [], experimentalSurfaces: [], postV3Surfaces: [], labels: [] } };
      await writeQueryCallbackModule(f.root, 'member', serialized.source, serialized.dependencies, query, graph, { nodeId: 'neutral-gateway', role: 'other', member: true });
      const emitted = await readFile(join(f.root, 'member.generated.ts'), 'utf8');
      expect(emitted).toContain('import { loadDashboard }');

      // Evaluate the member's own exports with the imported helper injected.
      const selected = { select: () => ['row'] };
      const member = Function('__archimancyQueryDatabaseFactory', 'loadDashboard', emitted.replace(/^import[^;]+;/gm, '')
        .replace(/export const /gu, 'const ') + '\nreturn { callback, memberBindings };')(
        () => selected, (_input: unknown, _context: unknown, database: { select(): unknown[] }) => database.select(),
      ) as { callback: () => Promise<unknown>; memberBindings: { names: readonly string[]; values: readonly unknown[] } };
      expect(member.memberBindings.names).toEqual(['database', 'loadDashboard']);
      // The edit detaches into a factory over the same names; the worker
      // resolves them from the member and the provider installs the handler.
      const edited = localDevDetachedMemberCallback('async function dashboard(input, context) { const rows = await loadDashboard(input, context, database); return { rows, edited: true }; }', ['database']);
      if (!edited) throw new Error('NEUTRAL_EDIT_REQUIRED');
      const resolution = resolveApplicationLocalMemberBindings({ bindingNames: member.memberBindings.names, bindings: member.memberBindings.values }, edited.bindingNames);
      if (!('values' in resolution)) throw new Error(`missing binding ${resolution.missing}`);
      // static-import-exception: evaluates the detached callback generated by this test.
      const factory = (await import(`data:text/javascript;base64,${Buffer.from(edited.module).toString('base64')}`)).default;
      type Handler = (input: unknown, context: unknown) => Promise<unknown>;
      const slot = createApplicationMemberSlot<Handler>({ compatibilityId: 'neutral', initial: { artifactId: 'original', generation: 1, handler: member.callback } });
      expect(await invokeApplicationMember(slot, handler => handler({}, {}))).toEqual(['row']);
      let current: { artifactId: string; generation: number; handler: Handler } = { artifactId: 'original', generation: 1, handler: member.callback };
      const installed = { ...slot, snapshot: () => current, acquire: () => ({ snapshot: current, release() {} }) };
      current = { artifactId: edited.digest, generation: 2, handler: Reflect.apply(factory, undefined, [...resolution.values]) };
      await expect(invokeApplicationMember(installed, handler => handler({}, {}))).resolves.toEqual({ rows: ['row'], edited: true });
    } finally { await f.close(); }
  });

  it('requires the exact selected object, keeps shadowed values local and separates callback cache entries', async () => {
    const f = await fixture('async (input, context) => loadDashboard(input, context, database)');
    try {
      const options = { registrar: 'view', argumentIndex: 1, property: 'run', label: 'neutral identity', callback: f.callback };
      const foreign = applicationDatabaseHandle({ kind: 'applicationDatabase', name: 'neutral', provider: { kind: 'postgres' }, schema: {} });
      const wrong = serializeApplicationCallback({ ...options, queryDatabase: { binding: foreign, name: 'neutral' } });
      expect(wrong.dependencies?.queryDatabaseCapture).toBeUndefined();
      expect(wrong.dependencies?.source).toContain('profile');
      const right = serializeApplicationCallback({ ...options, queryDatabase: { binding: f.binding, name: 'neutral' } });
      expect(right.dependencies?.queryDatabaseCapture).toBeDefined();
      expect(serializeApplicationCallback({ ...options, queryDatabase: { binding: foreign, name: 'neutral' } })).toBe(wrong);
    } finally { await f.close(); }
    const shadowed = await fixture('async (database, context) => loadDashboard({}, context, database)');
    try {
      const value = serializeApplicationCallback({ registrar: 'view', argumentIndex: 1, property: 'run', label: 'neutral shadow', callback: shadowed.callback,
        queryDatabase: { binding: shadowed.binding, name: 'neutral' } });
      expect(value.dependencies?.queryDatabaseCapture).toBeUndefined();
    } finally { await shadowed.close(); }
  });

  it('projects an imported handle when the declaration selects the database through an object property', async () => {
    const f = await fixture('async (input, context) => loadDashboard(input, context, database)', 'function-native', true);
    try {
      const options = { registrar: 'view', argumentIndex: 1, property: 'run', label: 'neutral selected database', callback: f.callback };
      const foreign = applicationDatabaseHandle({ kind: 'applicationDatabase', name: 'neutral', provider: { kind: 'postgres' }, schema: {} });
      const unselected = serializeApplicationCallback({ ...options, queryDatabase: { binding: foreign, name: foreign.name } });
      expect(unselected.dependencies?.queryDatabaseCapture).toBeUndefined();
      expect(unselected.dependencies?.source).toContain('profile.js');
      const selected = serializeApplicationCallback({ ...options, queryDatabase: { binding: f.binding, name: f.binding.name } });
      expect(selected.dependencies?.queryDatabaseCapture?.bindings).toEqual(['database']);
      expect(selected.dependencies?.source).toContain('loader.js');
      expect(selected.dependencies?.source).not.toContain('profile.js');
    } finally { await f.close(); }
  });

  it('does not require an unrelated imported candidate to be initialized at registration', () => {
    const source = `import { database } from './profile.js';
import { late } from './late.js';
app.view({ database }, async () => late(database));`;
    const instrumented = instrumentApplicationCallbackRegistrations(source, '/neutral/late-binding.ts');
    const executable = instrumented.replace(/^import[^;]+;/gm, '');
    const selected = applicationDatabaseHandle({ kind: 'applicationDatabase', name: 'neutral', provider: { kind: 'postgres' }, schema: {} });
    Function('app', 'database', `${executable}\nconst late = () => {};`)(
      { view(_options: unknown, callback: (...args: never[]) => unknown) {
        const metadata = Object.getOwnPropertyDescriptor(callback, Symbol.for('archimancy.applicationCallbackSource'))?.value;
        expect(metadata?.queryDatabases?.database).toBe(selected);
        expect(Object.hasOwn(metadata.queryDatabases, 'late')).toBe(true);
        expect(metadata.queryDatabases.late).toBeUndefined();
      } }, selected,
    );
  });

  it.each(['module', 'installer'] as const)('projects a named view’s selected import and same-file helper from a %s registration', async registration => {
    const root = await mkdtemp(join(tmpdir(), 'neutral-named-query-database-'));
    try {
      const file = join(root, 'views.ts');
      const view = 'Model.view({ database: db }, named);';
      const source = `import { database as db } from './profile.js';
import { decorate } from './support.js';
async function read(input, context) { return decorate(await context.database(db).select(input)); }
async function named(input, context) { return { result: await read(input, context), revision: 1 }; }
${registration === 'installer' ? `export function install() { ${view} }\ninstall();` : view}`;
      await writeFile(file, source);
      await writeFile(join(root, 'profile.ts'), `throw new Error('AUTHORING_MODULE_EXECUTED');
export const providers = application.include(neutralProfiles());
export const { database, another } = providers;`);
      await writeFile(join(root, 'support.ts'), 'export function decorate(value) { return value; }');
      const executable = instrumentApplicationCallbackRegistrations(source, file).replace(/^import[^;]+;/gm, '').replace(/^export /gm, '');
      const selected = applicationDatabaseHandle({ kind: 'applicationDatabase', name: 'neutral', provider: { kind: 'postgres' }, schema: {} });
      const unselected = applicationDatabaseHandle({ kind: 'applicationDatabase', name: 'neutral', provider: { kind: 'postgres' }, schema: {} });
      // The actual registration is where the compiler issues import metadata.
      // Evaluate only the neutral view module, with no provider file loaded.
      let callback: (...args: never[]) => unknown = () => undefined;
      Function('Model', 'db', 'decorate', executable)(
        { view(_options: unknown, run: typeof callback) { callback = run; } }, selected, (value: unknown) => value,
      );
      const options = { registrar: 'view', argumentIndex: 1, property: 'run', label: 'neutral named view', callback };
      const wrong = serializeApplicationCallback({ ...options, queryDatabase: { binding: unselected, name: 'neutral' } });
      expect(wrong.dependencies?.queryDatabaseModuleCapture).toBeUndefined();
      const captured = serializeApplicationCallback({ ...options, queryDatabase: { binding: selected, name: 'neutral' } });
      expect(captured.dependencies?.queryDatabaseModuleCapture).toEqual({ name: 'neutral', local: 'db', imported: 'database', specifier: './profile.js' });
      expect(captured.dependencies?.source).toContain('import { database as db }');
      const query = { id: 'query.neutral.v1', kind: 'query', database: { name: 'neutral', connectionEnvName: 'NEUTRAL_DATABASE_URL' } } as ApplicationQueryNode;
      const graph: ApplicationGraph = { apiVersion: 'archimancy.appGraph/v1alpha1', kind: 'ApplicationGraph', metadata: { name: 'neutral-query', namespace: 'neutral' }, nodes: [query], edges: [], providerRequirements: [], providerBindings: [], compatibility: { stablePublicApis: [], documentedInternalContracts: [], experimentalSurfaces: [], postV3Surfaces: [], labels: [] } };
      await writeQueryCallbackModule(root, 'named', captured.source, captured.dependencies, query, graph);
      const emitted = await readFile(join(root, 'named.generated.ts'), 'utf8');
      expect(emitted).not.toContain('profile.js');
      expect(emitted).toContain('support.js');
      expect(emitted).toContain('const db = applicationDatabaseHandle(');
      const runtime = Function('applicationDatabaseHandle', 'decorate',
        emitted.replace(/^import[^;]+;/gm, '').replace('export const callback', 'const callback') + '\nreturn callback;')(
        applicationDatabaseHandle, (value: unknown) => value,
      );
      await expect(runtime('sentinel', { database(binding: { name: string }) {
        expect(binding.name).toBe('neutral');
        return { select: (input: string) => input };
      } })).resolves.toEqual({ result: 'sentinel', revision: 1 });

      // This named view can be re-emitted when another callback on its gateway
      // changes. Editing the named declaration itself still takes the existing
      // full-checkpoint path.
      if (!captured.location) throw new Error('NEUTRAL_LOCATION_REQUIRED');
      expect(createLocalDevModuleBodyTracker({ sourceName: file, source, callbacks: [captured.location] }))
        .toMatchObject({ kind: 'checkpoint-required', reason: 'callback-location' });
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it.each([
    'function install(db) { Model.view({ database: db }, named); }',
    'function install() { const db = alternate; Model.view({ database: db }, named); }',
    'function install() { if (condition) { var db = alternate; } Model.view({ database: db }, named); }',
    'function install() { for (const named of callbacks) { Model.view({ database: db }, named); } }',
  ])('does not borrow module provenance from shadowed installer declarations: %s', installer => {
    const source = `import { database as db } from './profile.js';
async function named(input, context) { return read(input, context, db); }
${installer}`;
    expect(instrumentApplicationCallbackRegistrations(source, '/neutral/installer.ts')).not.toContain('queryDatabaseImport');
  });

  it('emits the selected model view from the complete installer fixture without replaying its provider module', async () => {
    // Under the workspace so the fixture's package imports (arktype) resolve.
    const parent = new URL('../../../.archimancy-tmp/', import.meta.url).pathname; await mkdir(parent, { recursive: true });
    const root = await mkdtemp(join(parent, 'neutral-installer-query-emission-'));
    try {
      const fixtureRoot = new URL('./fixtures/query-database-installer', import.meta.url).pathname;
      await cp(fixtureRoot, root, { recursive: true });
      await mkdir(join(root, 'migrations'));
      await writeFile(join(root, 'migrations', '0000_neutral.sql'), '-- Neutral source-emission fixture.\n');
      const entrypoint = join(root, 'application.ts');
      const discovered = await discoverApplicationGraphWithExports(entrypoint, 'composition', { profile: 'starter' });
      if (!discovered.ok) throw new Error(discovered.error.message);
      const { graph } = discovered.value;
      const queries = graph.nodes.filter(node => node.kind === 'query' && node.id === 'query.Item.listItems');
      expect(queries).toHaveLength(1);
      const query = queries[0];
      if (query?.kind !== 'query' || !query.database) throw new Error('Missing selected neutral view and database');
      expect(query.handlerInvocation).toBe('input-context');
      const graphGateway = graph.nodes.find(node => node.kind === 'gateway' && node.name === 'web');
      expect(graphGateway).toMatchObject({ kind: 'gateway', queries: expect.arrayContaining([expect.objectContaining({ nodeId: query.id })]) });
      expect(query.handlerDependencies?.queryDatabaseModuleCapture).toEqual({
        name: query.database.name, local: 'database', imported: 'database', specifier: './providers',
      });
      const importedQuery = graph.nodes.find(node => node.kind === 'query' && node.id === 'query.Item.listExternalItems');
      expect(importedQuery).toMatchObject({ handlerInvocation: 'input-context', handlerDependencies: {
        queryDatabaseModuleCapture: { name: query.database.name, local: 'selectedDatabase', imported: 'database', specifier: './providers' },
      } });
      const snapshotQuery = graph.nodes.find(node => node.kind === 'query' && node.id === 'query.Item.listSnapshotItems');
      expect(snapshotQuery).toMatchObject({ handlerInvocation: 'input-context', handlerDependencies: {
        queryDatabaseModuleCapture: { name: query.database.name, local: 'selectedDatabase', imported: 'database', specifier: './providers' },
      } });
      const artifacts = await emitGeneratedApplicationReactive({ graph, entrypoint, outDir: join(root, 'emitted'), executionTarget: 'local' });
      const gateway = artifacts.find(artifact => artifact.kind === 'queryGateway');
      if (!gateway) throw new Error('Missing neutral query gateway');
      const directory = dirname(gateway.sourcePath), modules = await readdir(directory);
      const gatewaySource = await readFile(join(directory, 'gateway.generated.ts'), 'utf8');
      expect(gatewaySource).toContain(`postRoutes: ${JSON.stringify([{ path: '/v1/items/read', query: query.publicId ?? `${query.name}.${query.version}` }])}`);
      const callbacks = await Promise.all(modules.filter(name => /^run-.*\.generated\.ts$/u.test(name))
        .map(name => readFile(join(directory, name), 'utf8')));
      const emitted = callbacks.find(source => source.includes('context.database(database)'));
      expect(emitted).toContain('const database = applicationDatabaseHandle(');
      expect(emitted).not.toContain('/providers');
      expect(emitted).toContain('/schema');
      const importedCallback = callbacks.find(source => source.includes('function listExternalItems'));
      expect(importedCallback).toContain('const selectedDatabase = applicationDatabaseHandle(');
      expect(importedCallback).not.toContain('/providers');
      const snapshotCallback = callbacks.find(source => source.includes('function listSnapshotItems'));
      expect(snapshotCallback).toContain('const selectedDatabase = applicationDatabaseHandle(');
      expect(snapshotCallback).toMatch(/context\.snapshot\(selectedDatabase, async \(\) => \{\s+const client = context\.database\(selectedDatabase\)/u);
      expect(snapshotCallback).not.toContain('/providers');
      expect(callbacks.some(source => source.includes('function loadDashboard'))).toBe(true);
      expect(callbacks.some(source => source.includes('function loadStatus'))).toBe(true);
      expect(await readFile(gateway.metafilePath, 'utf8')).not.toContain('/providers.ts');
    } finally { await rm(root, { recursive: true, force: true }); }
  }, 60_000);

  it('links the selected notification status leaf in a named query without the installer or sibling changes', async () => {
    const fixture = new URL('./fixtures/query-notification-status/', import.meta.url);
    const root = await mkdtemp(join(tmpdir(), 'neutral-query-notification-status-'));
    try {
      await cp(fixture, root, { recursive: true });
      const entrypoint = join(root, 'application.ts');
      const discovered = await discoverApplicationGraphWithExports(entrypoint, 'composition', { profile: 'starter' });
      if (!discovered.ok) throw new Error(discovered.error.message);
      const { graph } = discovered.value;
      const dashboard = graph.nodes.find(node => node.id === 'query.Workspace.loadDashboard');
      const sibling = graph.nodes.find(node => node.id === 'query.Workspace.readSibling');
      const request = graph.nodes.find(node => node.kind === 'model' && node.name === 'NotificationRequest');
      if (dashboard?.kind !== 'query' || sibling?.kind !== 'query' || !request) {
        throw new Error('Expected neutral dashboard, sibling and notification model.');
      }
      expect(dashboard.notificationStatusBindings).toEqual([
        { identifier: 'Notifications.status', model: { nodeId: request.id } },
      ]);
      expect(dashboard.reads.map(read => read.model.nodeId)).toEqual(
        ['Workspace', 'Membership', 'Invitation'].map(name => graph.nodes.find(node => node.kind === 'model' && node.name === name)?.id),
      );
      expect(sibling.notificationStatusBindings).toBeUndefined();

      const artifacts = await emitGeneratedApplicationReactive({ graph, entrypoint, outDir: join(root, 'emitted'), executionTarget: 'local' });
      const gateway = artifacts.find(artifact => artifact.kind === 'queryGateway');
      if (!gateway) throw new Error('Missing neutral query gateway.');
      const directory = dirname(gateway.sourcePath);
      const callbacks = await Promise.all((await readdir(directory)).filter(name => /^run-.*\.generated\.ts$/u.test(name))
        .map(name => readFile(join(directory, name), 'utf8')));
      const callback = callbacks.find(source => source.includes('function loadDashboard'));
      expect(callback).toContain('export function createCallback');
      expect(callback).toContain('__archimancyNotificationStatus_Notifications(id)');
      expect(callback).toContain('Promise.all(ids.map');
      expect(callback).not.toContain('/modules');
      expect(callbacks.find(source => source.includes('function readSibling'))).toContain('export const callback');

      const mixedUses = 'async (input) => ({ status: await Notifications.status(input.id), exports: Object.keys(Notifications) })';
      const runModule = 'run-' + createHash('sha256').update(dashboard.id).digest('hex').slice(0, 12);
      await writeQueryCallbackModule(root, runModule, mixedUses,
        dashboard.handlerDependencies, dashboard, graph, { nodeId: graph.nodes.find(node => node.kind === 'gateway')!.id, role: 'run' });
      const mixed = await readFile(join(root, `${runModule}.generated.ts`), 'utf8');
      expect(mixed).toContain('/modules');
      expect(mixed).toContain('Object.keys(Notifications)');
      expect(mixed).toContain('__archimancyNotificationStatus_Notifications(input.id)');

      const gatewaySource = await readFile(join(directory, 'gateway.generated.ts'), 'utf8');
      expect(gatewaySource).toContain('notificationStatusSnapshots.get(query.id)');
      expect(gatewaySource).toContain('return run(transaction.database, status)');
      expect(gatewaySource).toContain('@archimancy/notifications/status-runtime');
      const metafile = await readFile(gateway.metafilePath, 'utf8');
      expect(metafile).not.toContain('/modules.ts');
      expect(metafile).not.toContain('/typekro/');
      expect(metafile).not.toContain('/pino/');
    } finally { await rm(root, { recursive: true, force: true }); }
  }, 60_000);

  it.each(['queries', 'search', 'managed-identity-search'])('bundles the scoped status query and command publisher together on a Local gateway (%s)', async (mode) => {
    const searchEnabled = mode !== 'queries';
    const managedIdentity = mode === 'managed-identity-search';
    const root = await mkdtemp(join(tmpdir(), 'neutral-query-command-event-log-'));
    try {
      await cp(new URL('./fixtures/query-notification-status/', import.meta.url), root, { recursive: true });
      if (managedIdentity) {
        await writeFile(join(root, 'providers.ts'), `import { ApplicationHost, config, Database, EventLog, WorkflowEngine } from '@archimancy/archimancy';
import { AgenticStarter, agenticProfilesWith } from '@archimancy/start-agentic';
import { application } from './app';
const postgres = Database.postgres.local();
const identity = AgenticStarter.identity({
  identitySchema: '{"type":"object"}',
  issuer: config.env('NEUTRAL_IDENTITY_ISSUER'),
  connection: { publicUrl: config.env('NEUTRAL_IDENTITY_PUBLIC'), adminUrl: config.env('NEUTRAL_IDENTITY_ADMIN') },
}, { application: 'neutral-query-capture', namespace: 'neutral-query-capture-system' });
export const providers = application.include(agenticProfilesWith({
  migrations: { path: './migrations' },
  localProviders: {
    database: postgres, identity, events: EventLog.jetStream(),
    workflows: WorkflowEngine.hatchet({ provision: false, hostPort: 'workflow.example.test:7070', apiUrl: 'https://workflow.example.test' }),
    host: ApplicationHost.managed({ name: 'neutral-query-host', namespace: 'neutral-query-capture-system' }),
  },
}));
export const { database, objects } = providers;
`);
      }
      const entrypoint = join(root, 'application.ts');
      const authored = await readFile(entrypoint, 'utf8');
      const searchSource = searchEnabled ? `
import { search } from '@archimancy/archimancy';
const ById = Workspaces.Workspace.index('neutral-by-id', search.text(Workspaces.Workspace.id).as('id'));
const ByOwner = Workspaces.Workspace.index('neutral-by-owner', search.text(Workspaces.Workspace.owner).as('owner'));
application.role('workspace-owner').can(ById.search, ByOwner.search);
` : '';
      await writeFile(entrypoint, authored
        .replace("import { Dashboard, Sibling } from './model';", `import { Dashboard, Sibling, Workspaces } from './model';
application.role('workspace-owner').can(Workspaces.Workspace.create);${searchSource}`)
        .replace('queries: [Dashboard, Sibling],', `queries: [Dashboard, Sibling${searchEnabled ? ', ById.search, ByOwner.search' : ''}],
  commands: [Workspaces.Workspace.create],
  authorizeCommand: ({ principal }) => principal.id === 'neutral-command-operator',`));
      const discovered = await discoverApplicationGraphWithExports(entrypoint, 'composition', managedIdentity ? {
        profile: 'local',
        configuration: {
          NEUTRAL_IDENTITY_ISSUER: 'https://issuer.example.test',
          NEUTRAL_IDENTITY_PUBLIC: 'https://public.example.test',
          NEUTRAL_IDENTITY_ADMIN: 'https://admin.example.test',
        },
      } : { profile: 'starter' });
      if (!discovered.ok) throw new Error(discovered.error.message);
      const { graph } = discovered.value;
      expect(graph.nodes.find(node => node.kind === 'gateway')).toMatchObject({
        kind: 'gateway', commands: [expect.anything()], queries: Array.from({ length: searchEnabled ? 4 : 2 }, () => expect.anything()),
      });
      const artifacts = await emitGeneratedApplicationReactive({ graph, entrypoint, outDir: join(root, 'emitted'), executionTarget: 'local' });
      const gateway = artifacts.find(artifact => artifact.kind === 'queryGateway');
      if (!gateway) throw new Error('Missing neutral query and command gateway.');
      const entrySource = await readFile(join(dirname(gateway.sourcePath), 'gateway.generated.ts'), 'utf8');
      expect(entrySource).toContain('eventLogPublisher: applicationEventLogPublisher');
      expect(entrySource).toContain('readApplicationQueryNotificationStatus');
      if (searchEnabled) {
        expect(entrySource.match(/await createPostgresApplicationSearchRuntimeFromSql\(/gu)).toHaveLength(2);
        expect(entrySource).not.toContain('import postgres from');
      }
      const metafile = await readFile(gateway.metafilePath, 'utf8');
      expect(metafile).toContain('archimancy-closed-query-event-log');
      if (managedIdentity) {
        expect(entrySource).toMatch(/import \{ createConstructor as provider_construct_/u);
        expect(metafile).toMatch(/provider-[a-f0-9]{16}-authenticate\.generated\.ts/u);
        expect(metafile).toMatch(/archimancy-closed-query-postgres-identity:[^"]+\/identity-runtime\.(?:js|ts)/u);
        expect(metafile).toMatch(/archimancy-closed-query-postgres-identity:[^"]+\/workspace-access\.(?:js|ts)/u);
      }
      expect(metafile).not.toContain('/modules.ts');
      const emitted = await readFile(gateway.sourcePath, 'utf8');
      const location = observeLocalRuntimeModuleLocation(emitted);
      const diagnostic = localRuntimeModuleLocationRefusal(location);
      if (diagnostic) {
        const { line, column } = diagnostic;
        const metadata: import('esbuild').Metafile = JSON.parse(metafile);
        const emittedInputs = new Map(Object.values(metadata.outputs).flatMap(output => Object.entries(output.inputs))
          .filter(([, row]) => row.bytesInOutput > 0).map(([path, row]) => [path, row.bytesInOutput]));
        const driverInputs = [...emittedInputs].filter(([path]) =>
          /[/](?:postgres[/](?:cjs[/])?src[/]index[.]js|postgres-js[/]driver[.]js|runtime-postgres[/]src[/]sql[.]ts|postgres-runtime-loader[.]ts|identity-runtime[.]ts|admission-http[.]ts|task-operation-runtime[.]ts|model-command-postgres-runtime[.]ts)$/u.test(path));
        throw new Error(JSON.stringify({ diagnostic, driverInputs,
          excerpt: emitted.split('\n')[line - 1]?.slice(Math.max(0, column - 64), column + 80),
        }));
      }
      expect(location).toEqual({ independent: true });
    } finally { await rm(root, { recursive: true, force: true }); }
  }, 60_000);

  it('requires the imported implementation’s actual database object even when both bindings have the same name', async () => {
    const root = await mkdtemp(join(tmpdir(), 'neutral-imported-query-database-'));
    try {
      const implementation = join(root, 'queries.ts');
      const registration = join(root, 'register.ts');
      const source = `import { database as selectedDatabase } from './providers';
export async function loadItems(input, context) { return context.database(selectedDatabase).find(input); }`;
      await writeFile(implementation, source);
      await writeFile(join(root, 'providers.ts'), 'export const database = selectDatabase();');
      const registrar = `import { loadItems } from './queries';
app.view({ database }, loadItems);`;
      await writeFile(registration, registrar);
      const makeBinding = () => applicationDatabaseHandle({ kind: 'applicationDatabase', name: 'neutral', provider: { kind: 'postgres' }, schema: {} });
      const database = makeBinding();
      const otherDatabase = makeBinding();
      const callback = Function('selectedDatabase', instrumentApplicationCallbackRegistrations(source, implementation)
        .replace(/^import[^;]+;/gm, '').replace(/^export /gm, '') + '\nreturn loadItems;')(database) as (...args: never[]) => unknown;
      Function('app', 'database', 'loadItems', instrumentApplicationCallbackRegistrations(registrar, registration).replace(/^import[^;]+;/gm, ''))(
        { view(_contract: unknown, implementation: typeof callback) { expect(implementation).toBe(callback); } }, otherDatabase, callback,
      );
      const options = { registrar: 'view', argumentIndex: 1, property: 'run', label: 'neutral imported view', callback };
      const mismatched = serializeApplicationCallback({ ...options, queryDatabase: { binding: otherDatabase, name: database.name } });
      expect(mismatched.dependencies?.queryDatabaseModuleCapture).toBeUndefined();
      expect(mismatched.dependencies?.source).toContain('./providers');
      const matched = serializeApplicationCallback({ ...options, queryDatabase: { binding: database, name: database.name } });
      expect(matched.dependencies?.queryDatabaseModuleCapture).toEqual({
        name: database.name, local: 'selectedDatabase', imported: 'database', specifier: './providers',
      });
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('exports the original authorization error from the focused query runtime', () => {
    expect(RuntimeAuthorizationError).toBe(ApplicationQueryAuthorizationError);
  });

  it('preserves the original direct callback provenance and the exact selected capture through a response-changing warm body preparation', async () => {
    const f = await fixture('async function dashboard(input, context) { return { value: await loadDashboard(input, context, database), revision: 1 }; }', 'function-native');
    try {
      const captured = serializeApplicationCallback({ registrar: 'view', argumentIndex: 1, property: 'run', label: 'neutral warm', callback: f.callback,
        queryDatabase: { binding: f.binding, name: 'neutral' } });
      if (!captured.location) throw new Error('NEUTRAL_LOCATION_REQUIRED');
      const tracker = createLocalDevModuleBodyTracker({ sourceName: f.file, source: f.source, callbacks: [captured.location] });
      if (tracker.kind !== 'captured') throw new Error('NEUTRAL_TRACKER_REQUIRED');
      const nextSource = f.source.replace('revision: 1', 'revision: 2');
      await writeFile(f.file, nextSource);
      const candidate = tracker.inspect(nextSource);
      if (candidate.kind !== 'body-candidate') throw new Error('NEUTRAL_BODY_REQUIRED');
      const prepared = prepareLocalDevBodyCapture(candidate, captured);
      expect(prepared.kind).toBe('capture-candidate');
      if (prepared.kind !== 'capture-candidate') throw new Error('NEUTRAL_PREPARATION_REQUIRED');
      expect(prepared.source).toContain('revision: 2');
      expect(prepared.source).not.toContain('__archimancyQueryDatabase');
      expect(prepared.dependencies?.queryDatabaseCapture).toEqual(captured.dependencies?.queryDatabaseCapture);
      expect(prepared.dependencies?.source).not.toContain('profile');
      expect(prepared.remainingChecks).toContain('source-currentness');
      expect(prepared).not.toHaveProperty('eligible');
    } finally { await f.close(); }
  });

  it('reuses identical imported syntax but rereads edited bytes and re-resolves the model table', async () => {
    const root = await mkdtemp(join(tmpdir(), 'neutral-query-import-syntax-'));
    try {
      const domain = join(root, 'domain.ts');
      const table = join(root, 'table.ts');
      const moved = join(root, 'table.tsx');
      const source = `import { raw as table } from './table';
export const database = application.database.postgres('neutral');
export const Model = application.model(table, { name: 'Neutral' });`;
      await writeFile(domain, source);
      await writeFile(table, 'export const raw = {};');
      const query = { id: 'query.neutral.v1', kind: 'query', database: { name: 'neutral', connectionEnvName: 'NEUTRAL_DATABASE_URL' } } as ApplicationQueryNode;
      const model = { id: 'model.neutral', kind: 'model', name: 'Neutral', runtime: { storageShape: 'native-relational', tableName: 'raw' } } as ApplicationModelNode;
      const graph: ApplicationGraph = { apiVersion: 'archimancy.appGraph/v1alpha1', kind: 'ApplicationGraph', metadata: { name: 'neutral-query' },
        nodes: [query, model], edges: [], providerRequirements: [], providerBindings: [], compatibility: { stablePublicApis: [],
          documentedInternalContracts: [], experimentalSurfaces: [], postV3Surfaces: [], labels: [] } };
      const dependencies = { source: `import { database, Model } from './domain.js';`, resolveDir: root };
      const emit = async (name: string) => {
        await writeQueryCallbackModule(root, name, '() => [database, Model]', dependencies, query, graph);
        return readFile(join(root, `${name}.generated.ts`), 'utf8');
      };
      const firstFacts = queryImportedModuleSyntax(domain);
      expect(queryImportedModuleSyntax(domain)).toBe(firstFacts);
      const first = await emit('first');
      expect(first).toContain('const database = applicationDatabaseHandle(');
      expect(first).toContain(`from ${JSON.stringify(table)}`);
      expect(first).not.toContain('domain.js');
      await rename(table, moved);
      const relocated = await emit('relocated');
      expect(queryImportedModuleSyntax(domain)).toBe(firstFacts);
      expect(relocated).toContain(`from ${JSON.stringify(moved)}`);
      expect(relocated).not.toContain(`from ${JSON.stringify(table)}`);
      await writeFile(domain, source.replace("'neutral'", "'foreign'"));
      expect(queryImportedModuleSyntax(domain)).not.toBe(firstFacts);
      const edited = await emit('edited');
      expect(edited).not.toContain('const database = applicationDatabaseHandle(');
      expect(edited).toContain(`import { database } from '${join(root, 'domain.js')}';`);
      expect(edited).toContain(`from ${JSON.stringify(moved)}`);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('projects a model returned by a declared module to its original table export for a query', async () => {
    const root = await mkdtemp(join(tmpdir(), 'neutral-included-model-table-'));
    try {
      const fixtureRoot = new URL('./fixtures/query-database-installer', import.meta.url).pathname;
      await cp(fixtureRoot, root, { recursive: true });
      const query = { id: 'query.neutral.v1', kind: 'query', database: { name: 'neutral', connectionEnvName: 'NEUTRAL_DATABASE_URL' } } as ApplicationQueryNode;
      const model = { id: 'model.item', kind: 'model', name: 'Item', runtime: { storageShape: 'native-relational', tableName: 'neutral_items', authorityName: 'neutral' } } as ApplicationModelNode;
      const graph: ApplicationGraph = { apiVersion: 'archimancy.appGraph/v1alpha1', kind: 'ApplicationGraph', metadata: { name: 'neutral-query', namespace: 'neutral' },
        nodes: [query, model], edges: [], providerRequirements: [], providerBindings: [], compatibility: { stablePublicApis: [],
          documentedInternalContracts: [], experimentalSurfaces: [], postV3Surfaces: [], labels: [] } };
      const source = 'async (input, context) => context.database(database).select().from(table)';
      const dependencies = {
        source: "import { PromotedItem as table } from './records';",
        resolveDir: root,
        queryDatabaseCapture: { identifier: '__archimancyQueryDatabase', name: 'neutral', bindings: ['database'] },
      };
      const emit = async (name: string, selectedGraph = graph) => {
        await writeQueryCallbackModule(root, name, source, dependencies, query, selectedGraph);
        return readFile(join(root, `${name}.generated.ts`), 'utf8');
      };
      const emitted = await emit('included');
      expect(emitted).toContain(`import { Item as __archimancy_table_table } from ${JSON.stringify(join(root, 'schema.ts'))}`);
      expect(emitted).toContain('applicationDatabaseHandle');
      expect(emitted).toContain('.from(table)');
      expect(emitted).not.toContain('/records');
      const runtime = model.runtime;
      if (!runtime) throw new Error('Missing neutral model runtime');
      const foreignModel = { ...model, runtime: { ...runtime, authorityName: 'other' } };
      expect(await emit('foreign', { ...graph, nodes: [query, foreignModel] })).toContain('/records');
      const otherSchema = { ...model, runtime: { ...runtime, nativeRelational: {
        identity: { property: 'id', column: 'id' }, columns: [], schema: 'other',
      } } };
      expect(await emit('foreign-schema', { ...graph, nodes: [query, otherSchema] })).toContain('/records');
      const registration = join(root, 'records.ts');
      const original = await readFile(registration, 'utf8');
      const returned = original.replace('return { Item, Retention,', 'return { Item: Retention, Retention,');
      expect(returned).not.toBe(original);
      await writeFile(registration, returned);
      expect(await emit('different-table')).toContain('/records');
      const shadowed = original.replace('}, () => {', '}, function Item() {');
      expect(shadowed).not.toBe(original);
      await writeFile(registration, shadowed);
      expect(await emit('shadowed-table')).toContain('/records');
      const unrelated = original.replace('application.include(records)', 'otherReceiver.include(records)');
      expect(unrelated).not.toBe(original);
      await writeFile(registration, unrelated);
      expect(await emit('unproven-receiver')).toContain('/records');
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('does not attach caller lexical database metadata to a reused named callback', () => {
    const output = instrumentApplicationCallbackRegistrations('function run() { return database.select(); } app.view("read", { database, run });', '/neutral/named.ts');
    expect(output).not.toContain('queryDatabases');
  });

  it('lowers same-file application.include(module(...)) bindings without leaving unbound module() calls for esbuild define', async () => {
    const root = await mkdtemp(join(tmpdir(), 'neutral-same-file-include-module-'));
    try {
      await writeFile(join(root, 'schema.ts'), `export const recordsTable = { tableName: 'neutral_records' };\nexport const notesTable = { tableName: 'neutral_notes' };\n`);
      const query = { id: 'query.neutral.included.v1', kind: 'query', database: { name: 'neutral', connectionEnvName: 'NEUTRAL_DATABASE_URL' } } as ApplicationQueryNode;
      const modelA = {
        id: 'model.recordA', kind: 'model', name: 'RecordModelA',
        runtime: { storageShape: 'native-relational', tableName: 'neutral_records', authorityName: 'neutral', database: 'neutral' },
      } as ApplicationModelNode;
      const modelB = {
        id: 'model.recordB', kind: 'model', name: 'RecordModelB',
        runtime: { storageShape: 'native-relational', tableName: 'neutral_notes', authorityName: 'neutral', database: 'neutral' },
      } as ApplicationModelNode;
      const graph: ApplicationGraph = {
        apiVersion: 'archimancy.appGraph/v1alpha1', kind: 'ApplicationGraph',
        metadata: { name: 'neutral-included-query', namespace: 'neutral' },
        nodes: [query, modelA, modelB], edges: [], providerRequirements: [], providerBindings: [],
        compatibility: { stablePublicApis: [], documentedInternalContracts: [], experimentalSurfaces: [], postV3Surfaces: [], labels: [] },
      };

      // Case 1: callback reads RecordModelA destructured from inline application.include(module(...)).
      const usedSource = `import { app, module } from '@archimancy/archimancy';
import { pgTable, text } from 'drizzle-orm/pg-core';
const application = app('example-included');
const recordsTable = pgTable('neutral_records', { id: text('id').primaryKey() });
const notesTable = pgTable('neutral_notes', { id: text('id').primaryKey() });
const { RecordModelA, RecordModelB } = application.include(
  module('example-included-module', { schema: { RecordModelA: recordsTable, RecordModelB: notesTable } }, () => ({ RecordModelA: recordsTable, RecordModelB: notesTable })),
);`;
      await writeQueryCallbackModule(
        root,
        'included-used',
        'async (_input, context) => context.database(database).select().from(RecordModelA)',
        {
          source: usedSource,
          resolveDir: root,
          queryDatabaseCapture: { identifier: '__archimancyQueryDatabase', name: 'neutral', bindings: ['database'] },
        },
        query,
        graph,
      );
      const emittedUsed = await readFile(join(root, 'included-used.generated.ts'), 'utf8');
      expect(emittedUsed).toContain('const RecordModelA = createApplicationQueryModelHandle(recordsTable,');
      expect(emittedUsed).not.toContain('RecordModelB');
      expect(emittedUsed).not.toContain('application.include');
      expect(emittedUsed).not.toMatch(/\bmodule\s*\(/u);

      // Bundle with the real generatedEsmGlobalDefinitions() (define: { module: 'undefined', exports: 'undefined' })
      // and confirm zero (void 0)( calls and clean runtime execution.
      const bundled = await esbuildBuild({
        entryPoints: [join(root, 'included-used.generated.ts')],
        bundle: true,
        format: 'esm',
        platform: 'node',
        define: generatedEsmGlobalDefinitions(),
        write: false,
        plugins: [{
          name: 'neutral-runtime-stubs',
          setup(builder) {
            builder.onResolve({ filter: /^@archimancy\/archimancy\/query-runtime$/ }, () => ({ path: 'query-runtime', namespace: 'stub' }));
            builder.onResolve({ filter: /^drizzle-orm\/pg-core$/ }, () => ({ path: 'pg-core', namespace: 'stub' }));
            builder.onLoad({ filter: /^query-runtime$/, namespace: 'stub' }, () => ({
              loader: 'js',
              contents: `export const applicationDatabaseHandle = (value) => value;
export const createApplicationQueryModelHandle = (table, facet) => ({ table, $model: facet });`,
            }));
            builder.onLoad({ filter: /^pg-core$/, namespace: 'stub' }, () => ({
              loader: 'js',
              contents: `export const pgTable = (name, cols) => ({ name, cols });
export const text = (name) => ({ name, primaryKey() { return { name, primaryKey: true }; } });`,
            }));
          },
        }],
      });
      const bundleText = bundled.outputFiles[0]?.text ?? '';
      expect(bundleText).not.toContain('(void 0)(');
      const bundleFile = join(root, 'included-used.bundle.mjs');
      await writeFile(bundleFile, bundleText);
      // static-import-exception: loads the freshly emitted temp ESM bundle to verify runtime execution.
      const loaded = await import(bundleFile) as { callback: (input: unknown, context: { database: (db: unknown) => { select: () => { from: (m: unknown) => unknown } } }) => Promise<unknown> };
      const resolved = await loaded.callback({}, { database: () => ({ select: () => ({ from: (m) => m }) }) });
      expect(resolved).toMatchObject({ table: { name: 'neutral_records' }, $model: { name: 'RecordModelA' } });

      // Case 2: unused destructured application.include(module(...)) is removed cleanly.
      await writeQueryCallbackModule(
        root,
        'included-unused',
        'async () => ({ ok: true })',
        { source: usedSource, resolveDir: root },
        query,
        graph,
      );
      const emittedUnused = await readFile(join(root, 'included-unused.generated.ts'), 'utf8');
      expect(emittedUnused).not.toContain('application.include');
      expect(emittedUnused).not.toMatch(/\bmodule\s*\(/u);

      // Case 3: unlowerable retained module() call fails closed at compile time instead of collapsing to (void 0)(...).
      const unlowerableSource = `import { app, module } from '@archimancy/archimancy';
const application = app('example-included');
const included = application.include(
  module('example-included-module', {}, () => ({ dynamicHelper: () => 1 })),
);`;
      await expect(writeQueryCallbackModule(
        root,
        'included-unlowerable',
        'async () => included.dynamicHelper()',
        { source: unlowerableSource, resolveDir: root },
        query,
        graph,
      )).rejects.toThrow(/unbound authoring call to module\(\)/u);

      // Case 4: 2-step aliased destructuring lowers cleanly and removes the intermediate inclusion binding.
      const twoStepSource = `import { app, module } from '@archimancy/archimancy';
import { pgTable, text } from 'drizzle-orm/pg-core';
const application = app('example-included');
const recordsTable = pgTable('neutral_records', { id: text('id').primaryKey() });
const notesTable = pgTable('neutral_notes', { id: text('id').primaryKey() });
const included = application.include(
  module('example-included-module', { schema: { RecordModelA: recordsTable, RecordModelB: notesTable } }, () => ({ RecordModelA: recordsTable, RecordModelB: notesTable })),
);
const { RecordModelB: RecordModelB2 } = included;`;
      await writeQueryCallbackModule(
        root,
        'included-two-step',
        'async (_input, context) => context.database(database).select().from(RecordModelB2)',
        {
          source: twoStepSource,
          resolveDir: root,
          queryDatabaseCapture: { identifier: '__archimancyQueryDatabase', name: 'neutral', bindings: ['database'] },
        },
        query,
        graph,
      );
      const emittedTwoStep = await readFile(join(root, 'included-two-step.generated.ts'), 'utf8');
      expect(emittedTwoStep).toContain('const RecordModelB2 = createApplicationQueryModelHandle(notesTable,');
      expect(emittedTwoStep).not.toContain('RecordModelA');
      expect(emittedTwoStep).not.toContain('application.include');
      expect(emittedTwoStep).not.toMatch(/\bmodule\s*\(/u);

      // Case 5: shadowed parameter/local/propertyName `module` identifiers do not falsely trigger the free-`module` guard.
      const shadowedModuleSource = `import { app, module } from '@archimancy/archimancy';
const application = app('example-included');
const readId = (module: { readonly id: string }) => module.id;
const readProp = (input: { readonly module: string }) => { const { module: mod } = input; return mod; };`;
      await expect(writeQueryCallbackModule(
        root,
        'included-shadowed',
        'async (input) => ({ id: readId(input), name: readProp(input) })',
        { source: shadowedModuleSource, resolveDir: root },
        query,
        graph,
      )).resolves.toBeUndefined();

      // Case 6: queryImportedModuleSyntax recognizes inline application.include(module(...)).
      const inlineModuleFile = join(root, 'inline-module.ts');
      await writeFile(inlineModuleFile, `import { module } from '@archimancy/archimancy';
import { application } from './app';
import { recordsTable } from './schema';
export const { RecordModelA } = application.include(
  module('example-inline', { schema: { RecordModelA: recordsTable } }, () => ({ RecordModelA: recordsTable })),
);`);
      expect(queryImportedModuleSyntax(inlineModuleFile).includedModels).toEqual([
        { exported: 'RecordModelA', receiver: 'application', tableBinding: 'recordsTable' },
      ]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
