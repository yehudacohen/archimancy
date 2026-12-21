// typecast-file-boundary: the imported temporary module is the compiler-emitted handler module, bundled from its exact source.
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ApplicationModelNode, ApplicationServerNode, ApplicationTaskHandlerNode } from '@archimancy/core';
import { PGlite } from '@electric-sql/pglite';
import { build } from 'esbuild';
import { expect, it } from 'vitest';
import { testApplicationPrincipal } from '../../../test-support/application-principal.js';
import { applicationCommandPrincipalValues } from '../../archimancy/src/command-principal.js';
import { applicationAdmittedContextDigest, applicationRelationalChangeScopes } from '../../archimancy/src/relational-runtime.js';
import { applicationPostgresModelReadClients, functionNativePostgresModelTransactionRuntime } from '../../archimancy/src/model-command-postgres-runtime.js';
import { createApplicationNativeModelHandle, withApplicationNativeModelReadClients, withApplicationNativeModelTransactionRuntime } from '../../archimancy/src/native-model-execution.js';
import type { ApplicationPostgresTransactionSql } from '../../archimancy/src/postgres-runtime-contract.js';
import { frameworkMigrationSql } from '../src/application-migrations/script.js';
import { lowerFunctionNativeTransactionBindings } from '../src/application-nested-operation-source.js';
import { applicationWorkflowCompilationEntries } from '../src/application-workflows/index.js';
import { generatedHandlerModule, nestedCallbackBindingsSource } from '../src/application-workflows/source.js';
import { archimancyWorkspaceSourcePlugin } from '../src/bundling/index.js';
import { generatedRuntimeNodePaths } from '../src/node-module-resolution.js';
import { discoverApplicationGraphWithExports } from '../src/pipeline/index.js';

const fixture = (name: string) => new URL(`./fixtures/workflow-nested-captures/${name}`, import.meta.url).pathname;

it('binds the models a workflow step hands a helper inside an object literal, and the step commits through them', async () => {
  const discovered = await discoverApplicationGraphWithExports(fixture('app.ts'), 'composition', { profile: 'local' });
  if (!discovered.ok) throw new Error(discovered.error.message);
  const { graph } = discovered.value;
  const step = graph.nodes.find((node): node is ApplicationTaskHandlerNode => node.kind === 'taskHandler');
  const model = (name: string) => graph.nodes.find((node): node is ApplicationModelNode => node.kind === 'model' && node.name === name);
  const [entry, tally, audit] = [model('Entry'), model('Tally'), model('Audit')];
  if (!step || !entry || !tally || !audit) throw new Error('Expected the step and its three models.');
  // Each model is bound where the step holds it: in a record property, behind a spread and in an array element of a
  // local record. The helper may call any method, so each is bound for writing.
  expect(step.functionNativeTransaction).toMatchObject({ mode: 'write', models: [{ nodeId: audit.id }, { nodeId: entry.id }, { nodeId: tally.id }] });
  expect(step.functionNativeTransaction?.modelBindings).toEqual([
    { identifier: 'Audit', model: { nodeId: audit.id }, access: 'write', writeMode: 'mutate' },
    { identifier: 'entryModels.Entry', model: { nodeId: entry.id }, access: 'write', writeMode: 'create' },
    { identifier: 'tallyPort.tally', model: { nodeId: tally.id }, access: 'write', writeMode: 'create' },
  ]);
  // The generated handler takes each from its bindings; none is imported from the application's source.
  const handlerSource = generatedHandlerModule(step);
  expect(handlerSource).not.toMatch(/import \{[^}]*\b(?:Audit|Entry|Tally)\b[^}]*\} from/u);
  for (const name of ['Audit', 'entryModels', 'tallyPort']) expect(handlerSource).toContain(`const ${name} = __archimancyBindings[${JSON.stringify(name)}];`);

  const transaction = applicationWorkflowCompilationEntries({ graph, executionTarget: 'local' })
    .flatMap(({ contract }) => contract.functionNativeTransactions ?? [])
    .find(candidate => candidate.taskHandlerId === step.id);
  if (!transaction) throw new Error('Expected the step transaction contract.');
  const root = await mkdtemp(join(tmpdir(), 'archimancy-workflow-nested-captures-'));
  const engine = new PGlite();
  try {
    await writeFile(join(root, 'handler.generated.ts'), handlerSource);
    await build({ entryPoints: [join(root, 'handler.generated.ts')], outfile: join(root, 'handler.mjs'), bundle: true, platform: 'node', format: 'esm',
      target: 'node22', nodePaths: [...generatedRuntimeNodePaths()], plugins: [archimancyWorkspaceSourcePlugin()] });
    // static-import-exception: execute the exact compiler-emitted handler module.
    const { createHandler } = await import(pathToFileURL(join(root, 'handler.mjs')).href) as {
      readonly createHandler: (bindings: object) => (input: { id: string; value: number }) => Promise<{ value: number }>;
    };
    // The worker's own binding lowering: each bound path is a model handle method run in the task transaction.
    const bindingSource = nestedCallbackBindingsSource(lowerFunctionNativeTransactionBindings({
      owner: `Function-native workflow task ${transaction.taskHandlerId}`,
      modelBindings: transaction.modelBindings,
      modelExpression: (bound, method) => `functionNativeModelHandle(${JSON.stringify(bound.name)})[${JSON.stringify(method)}]`,
      eventExpression: () => { throw new Error('The step emits no event.'); },
    }).map(({ identifier, expression }) => ({ path: identifier, value: expression })));
    const bindings = Function('functionNativeModelHandle', `return ${bindingSource};`)(createApplicationNativeModelHandle) as object;
    const runtimeModels = transaction.models.map(bound => bound.runtime);
    for (const { tableName } of runtimeModels) expect(tableName).toMatch(/^nested_capture_/u);
    await engine.exec(`CREATE TABLE nested_capture_entries (id text PRIMARY KEY, value integer NOT NULL);
      CREATE TABLE nested_capture_tallies (id text PRIMARY KEY, count integer NOT NULL);
      CREATE TABLE nested_capture_audits (id text PRIMARY KEY, note text NOT NULL);`);
    await engine.exec(frameworkMigrationSql(graph.nodes.filter(node => node.kind === 'model')));
    // The admitted context a task runs under: its service principal's values, digest and change scopes.
    const admitted = { values: applicationCommandPrincipalValues(testApplicationPrincipal('neutral-task')), digestSecret: 'nested-captures-context' };
    const context = { values: admitted.values, digest: applicationAdmittedContextDigest(admitted), changeScopes: applicationRelationalChangeScopes(admitted) };
    const result = await engine.transaction(async sql => {
      const owning: ApplicationPostgresTransactionSql = {
        async unsafe(query, parameters = []) { return (await sql.query<Record<string, unknown>>(query, [...parameters])).rows; },
        json: value => JSON.stringify(value),
      };
      const runtime = functionNativePostgresModelTransactionRuntime(() => ({
        bindingId: step.id, model: transaction.primaryModel.runtime, models: runtimeModels, outbox: [],
        ...(transaction.lifecycleEvents ? { lifecycleEvents: transaction.lifecycleEvents } : {}),
        writeModels: transaction.writeModels, databaseUrl: 'postgres://owning-transaction', transaction: owning,
        delivery: { id: `${step.id}:delivery-1`, idempotencyKey: `${step.id}:delivery-1`, input: { id: 'a', value: 7 }, context },
      }));
      const readers = await applicationPostgresModelReadClients(owning, runtimeModels, context);
      return withApplicationNativeModelTransactionRuntime(runtime, () =>
        withApplicationNativeModelReadClients(readers, () => createHandler(bindings)({ id: 'a', value: 7 })));
    });
    expect(result).toEqual({ value: 7 });
    expect((await engine.query('SELECT id, value FROM nested_capture_entries')).rows).toEqual([{ id: 'a', value: 7 }]);
    expect((await engine.query('SELECT id, count FROM nested_capture_tallies')).rows).toEqual([{ id: 'a', count: 1 }]);
    expect((await engine.query('SELECT id, note FROM nested_capture_audits')).rows).toEqual([{ id: 'a', note: 'settled 7' }]);
  } finally {
    await engine.close();
    await rm(root, { recursive: true, force: true });
  }
}, 240_000);

it('refuses at compile time a step that hands a helper a value holding a model it cannot bind, naming the expression', async () => {
  const discovered = await discoverApplicationGraphWithExports(fixture('refused-instance.ts'), 'composition', { profile: 'local' });
  expect(discovered.ok).toBe(false);
  if (discovered.ok) return;
  expect(discovered.error.message).toContain('APPLICATION_TRANSACTION_MODEL_BINDING_UNRESOLVED');
  expect(discovered.error.message).toContain('Application task neutral.nested-captures.instance.v1.step reaches a model through entryPort');
  expect(discovered.error.message).toContain('it is an instance of EntryPort holding models');
}, 240_000);

it('compiles a step that hands on an imported module facade, keeping its authored value', async () => {
  // STOPGAP coverage (see capturedModelRecordDependencies): a facade's models are not rebound until the generated
  // handler merges model handles into an imported value.
  const discovered = await discoverApplicationGraphWithExports(fixture('facade.ts'), 'composition', { profile: 'local' });
  if (!discovered.ok) throw new Error(discovered.error.message);
  const step = discovered.value.graph.nodes.find((node): node is ApplicationTaskHandlerNode => node.kind === 'taskHandler');
  expect(step?.functionNativeTransaction?.modelBindings ?? []).toEqual([]);
}, 240_000);

it('keeps a route\'s argument captures when the application replays its routes', async () => {
  // A route hands an imported helper a bare model, which the helper may write, an imported module facade inside an
  // object literal, and a model's columns. All are argument captures; the application's route replay must keep them
  // so, not re-read them as captures the handler calls directly. A column refers back to its model, but holds no model
  // of its own: it is the model's schema and is kept as authored.
  const discovered = await discoverApplicationGraphWithExports(fixture('route.ts'), 'composition', { profile: 'local' });
  if (!discovered.ok) throw new Error(discovered.error.message);
  const server = discovered.value.graph.nodes.find((node): node is ApplicationServerNode => node.kind === 'server');
  const route = server?.routes.find(candidate => candidate.id === 'archive');
  expect(route?.functionNative?.transaction?.modelBindings).toEqual([
    { identifier: 'Audit', model: { nodeId: 'model.audit' }, access: 'write', writeMode: 'mutate' },
  ]);
}, 240_000);
