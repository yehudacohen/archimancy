// typecast-file-boundary: The imported temporary module was emitted by the owning compiler registration and bundled from its exact source.

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { applicationNotificationDeliveryState } from '@archimancy/notifications';
import { applicationEventOutboxEnvelopeSql, applicationEventOutboxSourceSql } from '@archimancy/operations';
import { PGlite } from '@electric-sql/pglite';
import { generateDrizzleJson, generateMigration } from 'drizzle-kit/api';
import { build } from 'esbuild';
import { expect, it } from 'vitest';
import { executePostgresModelCommand, type FunctionNativePostgresNestedOperation } from '../../archimancy/src/model-command-postgres-runtime.js';
import type { ApplicationPostgresTransactionSql } from '../../archimancy/src/postgres-runtime-contract.js';
import { applicationAdmittedContextDigest, applicationRelationalChangeScopes } from '../../archimancy/src/relational-runtime.js';
import { frameworkMigrationSql } from '../src/application-migrations/script.js';
import { applicationNativeOperationContracts, generatedApplicationNativeOperationsSource, writeApplicationNativeOperationCallbacks } from '../src/application-native-operation-registration.js';
import { compileApplicationOperationCatalog } from '../src/application-operations/index.js';
import { archimancyWorkspaceSourcePlugin } from '../src/bundling/index.js';
import { generatedRuntimeNodePaths } from '../src/node-module-resolution.js';
import { discoverApplicationGraph } from '../src/pipeline/index.js';
import { fixtureRelationalSchema } from './fixtures/retained-notification-participant.js';

const entrypoint = new URL('./fixtures/retained-native-operation.ts', import.meta.url).pathname;
let discovery: ReturnType<typeof discoverApplicationGraph> | undefined;
const discover = () => discovery ??= discoverApplicationGraph(entrypoint, 'composition');

it('preserves pending request identity/content on the actual emitted owning request transaction and refuses uncorroborated outcomes', async () => {
  const discovered = await discoverApplicationGraph(new URL('./fixtures/retained-notification-participant.ts', import.meta.url).pathname, 'composition');
  if (!discovered.ok) throw new Error(discovered.error.message);
  const graph = discovered.value;
  const processor = graph.nodes.find(node => node.kind === 'streamProcessor' && node.operationBindings?.some(binding => binding.operation.model === 'NotificationRequest' && binding.operation.operation === 'create'));
  if (processor?.kind !== 'streamProcessor') throw new Error('Expected actual maintained callable native registration.');
  const registrations = applicationNativeOperationContracts(graph, processor, compileApplicationOperationCatalog(graph));
  const root = await mkdtemp(join(tmpdir(), 'archimancy-retained-request-registration-'));
  const databasePath = join(root, 'database');
  let engine = new PGlite(databasePath);
  try {
    await writeApplicationNativeOperationCallbacks(root, registrations);
    const registrationSource = generatedApplicationNativeOperationsSource(graph, processor, registrations);
    const module = join(root, 'participant.generated.ts');
    await writeFile(module, `import { runApplicationModelBeforeCommit } from '@archimancy/archimancy/processor-runtime';\n${registrationSource}\nexport { functionNativeOperations };\n`);
    await build({ entryPoints: [module], outfile: join(root, 'participant.mjs'), bundle: true, platform: 'node', format: 'esm', target: 'node22',
      nodePaths: [...generatedRuntimeNodePaths()], plugins: [archimancyWorkspaceSourcePlugin()] });
    // static-import-exception: execute exact emitted owning request registration, not a copied request runtime.
    const { functionNativeOperations } = await import(pathToFileURL(join(root, 'participant.mjs')).href) as {
      readonly functionNativeOperations: readonly FunctionNativePostgresNestedOperation[];
    };
    const operation = functionNativeOperations.find(value => value.model.name === 'NotificationRequest' && value.operation === 'create');
    if (!operation) throw new Error('Expected the maintained actual request create operation.');
    const nativeSql = await generateMigration(generateDrizzleJson({}), generateDrizzleJson({ ...fixtureRelationalSchema(), applicationNotificationDeliveryState }));
    await engine.exec(nativeSql.join('\n'));
    await engine.exec(frameworkMigrationSql(graph.nodes.filter(node => node.kind === 'model')));
    const source = { id: 'retained-request-one', scope: 'workspace-one', key: 'retained-key-one', email: 'synthetic@example.invalid',
      subject: 'Original subject', text: 'Original private content' };
    await engine.query('INSERT INTO retained_request_sources (id, principal_scope, idempotency_key, recipient_email, subject, text, state, original, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::timestamptz)',
      [source.id, source.scope, source.key, source.email, source.subject, source.text, 'pending', JSON.stringify(source), '2026-09-28T12:00:00.123456Z']);
    const input = { id: source.id, idempotencyKey: source.key, recipientEmail: source.email, subject: source.subject, text: source.text,
      tags: {}, state: 'pending', attempts: 0 };
    // Normal command prerequisite only: this context is not a recovery permit.
    const execute = (identity: string, candidate = input, scope = source.scope, abortAfter = false) => engine.transaction(async connection => {
      const transaction: ApplicationPostgresTransactionSql = {
        async unsafe(query, parameters = []) { return (await connection.query<Record<string, unknown>>(query, [...parameters])).rows; },
        json: value => JSON.stringify(value),
      };
      const admitted = { values: { principalScope: scope }, digestSecret: 'normal-request-unit-context' };
      const { revalidateAuthorization, ...registered } = operation;
      const result = await executePostgresModelCommand({ ...registered, transaction,
        ...(revalidateAuthorization ? { revalidateAuthorization } : {}),
        message: { id: identity, targetKey: source.id, idempotencyKey: identity, input: candidate,
          context: { values: admitted.values, digest: applicationAdmittedContextDigest(admitted), changeScopes: applicationRelationalChangeScopes(admitted) } },
      });
      if (abortAfter) throw new Error('Interrupted owning request transaction.');
      return result;
    });
    for (const state of ['unknown', 'delivering', 'queued', 'delivered', 'failed']) {
      await engine.query('UPDATE retained_request_sources SET state = $1', [state]);
      await expect(execute(`denied:${state}`)).rejects.toThrow('Uncorroborated retained outcome');
      expect((await engine.query('SELECT id FROM archimancy_notification_requests')).rows).toEqual([]);
      expect((await engine.query('SELECT scope FROM archimancy_command_inbox')).rows).toEqual([]);
    }
    await engine.query("UPDATE retained_request_sources SET state = 'pending'");
    await engine.query('UPDATE retained_request_sources SET attempts = 1');
    await expect(execute('uncorroborated-provider-attempt')).rejects.toThrow('Uncorroborated retained provider outcome');
    await engine.query("UPDATE retained_request_sources SET attempts = 0, provider_message_id = 'uncorroborated-message'");
    await expect(execute('uncorroborated-provider-message')).rejects.toThrow('Uncorroborated retained provider outcome');
    await engine.query('UPDATE retained_request_sources SET provider_message_id = NULL');
    await expect(execute('changed-content', { ...input, text: 'Changed content' })).rejects.toThrow('identity/key/content mismatch');
    await expect(execute('invented-attempt', { ...input, attempts: 1 })).rejects.toThrow('fabricate a provider attempt');
    await expect(execute('interrupted', input, source.scope, true)).rejects.toThrow('Interrupted owning request transaction');
    expect((await engine.query('SELECT id FROM archimancy_notification_requests')).rows).toEqual([]);
    expect((await execute('current-request')).replayed).toBe(false);
    expect((await engine.query('SELECT id, principal_scope, idempotency_key, recipient_email, subject, text, state, attempts, provider_message_id FROM archimancy_notification_requests')).rows)
      .toEqual([{ id: source.id, principal_scope: source.scope, idempotency_key: source.key, recipient_email: source.email,
        subject: source.subject, text: source.text, state: 'pending', attempts: 0, provider_message_id: null }]);
    const outbox = (await engine.query('SELECT id, envelope FROM archimancy_event_outbox')).rows;
    expect(outbox.length).toBeGreaterThan(0);
    expect((await execute('current-request')).replayed).toBe(true);
    await engine.close(); engine = new PGlite(databasePath);
    expect((await execute('current-request')).replayed).toBe(true);
    expect((await engine.query('SELECT id, envelope FROM archimancy_event_outbox')).rows).toEqual(outbox);
  } finally { await engine.close(); await rm(root, { recursive: true, force: true }); }
}, 120_000);

it('executes an inert emitted authored registration and captured before-commit policy on the real owning transaction', async () => {
  const discovered = await discover();
  if (!discovered.ok) throw new Error(discovered.error.message);
  const graph = discovered.value;
  const processor = graph.nodes.find(node => node.kind === 'streamProcessor' && node.operationBindings?.length);
  if (processor?.kind !== 'streamProcessor') throw new Error('Expected inferred native operation binding from authored lifecycle callback.');
  const catalog = compileApplicationOperationCatalog(graph);
  const registrations = applicationNativeOperationContracts(graph, processor, catalog);
  expect(registrations).toHaveLength(1);
  expect(registrations[0]?.handler.beforeCommit?.dependencies?.source).toContain('normalizeLabel');
  expect(registrations[0]?.handler.beforeCommit?.dependencies?.source).toContain('normalizedPrefix');
  const root = await mkdtemp(join(tmpdir(), 'archimancy-inert-native-registration-'));
  const databasePath = join(root, 'database');
  let engine = new PGlite(databasePath);
  try {
    await writeApplicationNativeOperationCallbacks(root, registrations);
    const source = generatedApplicationNativeOperationsSource(graph, processor, registrations);
    expect(source).not.toMatch(/server\.listen|startJetStreamCommandProcessor|createApplicationOperationAuthorityRuntime|await loopTask/);
    const module = join(root, 'participant.generated.ts');
    await writeFile(module, `import { runApplicationModelBeforeCommit } from '@archimancy/archimancy/processor-runtime';\n${source}\nexport { functionNativeOperations };\n`);
    const output = join(root, 'participant.mjs');
    await build({ entryPoints: [module], outfile: output, bundle: true,
      platform: 'node', format: 'esm', target: 'node22',
      nodePaths: [...generatedRuntimeNodePaths()], plugins: [archimancyWorkspaceSourcePlugin()],
    });
    const emitted = await readFile(output, 'utf8');
    expect(emitted).not.toContain('startJetStreamCommandProcessor');
    // static-import-exception: execute the exact compiler-emitted temporary module, never an installed-package edit.
    const { functionNativeOperations } = await import(pathToFileURL(output).href) as {
      readonly functionNativeOperations: readonly FunctionNativePostgresNestedOperation[];
    };
    const operation = functionNativeOperations[0];
    if (!operation) throw new Error('Expected actual emitted native operation.');
    await engine.exec('CREATE TABLE retained_native_records (id text PRIMARY KEY, label text NOT NULL); CREATE TABLE retained_native_sources (id text PRIMARY KEY, label text NOT NULL);');
    await engine.exec(frameworkMigrationSql(graph.nodes.filter(node => node.kind === 'model')));
    // Normal command-unit-test context only. This does not authenticate a
    // selected provider, transfer its lease, or issue a recovery capability.
    const admitted = { values: {}, digestSecret: 'inert-registration-unit-context' };
    const execute = (id: string, label: string, abortAfter = false) => engine.transaction(async sql => {
      const transaction: ApplicationPostgresTransactionSql = {
        async unsafe(query, parameters = []) {
          return (await sql.query<Record<string, unknown>>(query, [...parameters])).rows;
        }, json: value => JSON.stringify(value),
      };
      const { revalidateAuthorization, ...command } = operation;
      const result = await executePostgresModelCommand({ ...command, transaction,
        ...(revalidateAuthorization ? { revalidateAuthorization } : {}),
        message: { id: `current:${id}`, targetKey: id, idempotencyKey: id,
          input: { id, label }, recordedAt: '2026-09-30T12:00:00.000Z',
          context: { values: admitted.values, digest: applicationAdmittedContextDigest(admitted),
            changeScopes: applicationRelationalChangeScopes(admitted) },
        },
      });
      if (abortAfter) throw new Error('Owning transaction aborted after command execution.');
      return result;
    });
    await execute('one', ' first ');
    expect((await engine.query('SELECT id, label FROM retained_native_records')).rows)
      .toEqual([{ id: 'one', label: 'qualified:first' }]);
    const outbox = await engine.query<{ envelope: { payload: object } }>(`SELECT ${applicationEventOutboxEnvelopeSql} AS envelope FROM ${applicationEventOutboxSourceSql} ORDER BY outbox.id`);
    expect(outbox.rows.some(row => JSON.stringify(row.envelope.payload) === JSON.stringify({ id: 'one', label: 'qualified:first' }))).toBe(true);
    expect((await execute('one', ' first ')).replayed).toBe(true);
    await expect(execute('two', 'reject')).rejects.toThrow('Retained registration policy refused the label.');
    expect((await engine.query('SELECT id FROM retained_native_records ORDER BY id')).rows).toEqual([{ id: 'one' }]);
    expect((await engine.query('SELECT scope FROM archimancy_command_inbox')).rows).toHaveLength(1);
    expect((await engine.query('SELECT envelope FROM archimancy_event_outbox')).rows).toHaveLength(outbox.rows.length);
    await expect(execute('three', ' third ', true)).rejects.toThrow('Owning transaction aborted after command execution.');
    expect((await engine.query('SELECT id FROM retained_native_records ORDER BY id')).rows).toEqual([{ id: 'one' }]);
    expect((await engine.query('SELECT scope FROM archimancy_command_inbox')).rows).toHaveLength(1);
    expect((await engine.query('SELECT envelope FROM archimancy_event_outbox')).rows).toHaveLength(outbox.rows.length);
    await engine.close();
    engine = new PGlite(databasePath);
    expect((await execute('one', ' first ')).replayed).toBe(true);
    await execute('three', ' third ');
    expect((await engine.query('SELECT id, label FROM retained_native_records ORDER BY id')).rows)
      .toEqual([{ id: 'one', label: 'qualified:first' }, { id: 'three', label: 'qualified:third' }]);
    expect((await engine.query('SELECT scope FROM archimancy_command_inbox')).rows).toHaveLength(2);
    expect(() => applicationNativeOperationContracts(graph, processor, { ...catalog, operations: [] }))
      .toThrow('absent from the canonical operation catalog');
    expect(() => applicationNativeOperationContracts(graph, { ...processor,
      database: { ...processor.database, connectionEnvName: 'FOREIGN_DATABASE_URL' },
    }, catalog)).toThrow('across database authorities');
  } finally {
    await engine.close();
    await rm(root, { recursive: true, force: true });
  }
}, 120_000);

it('rejects forged catalog placement and a different database authority hidden behind the same connection name', async () => {
  const discovered = await discover();
  if (!discovered.ok) throw new Error(discovered.error.message);
  const graph = discovered.value;
  const processor = graph.nodes.find(node => node.kind === 'streamProcessor' && node.operationBindings?.length);
  if (processor?.kind !== 'streamProcessor') throw new Error('Expected authored processor bindings.');
  const catalog = compileApplicationOperationCatalog(graph);
  expect(() => applicationNativeOperationContracts(graph, { ...processor,
    database: { ...processor.database, name: `${processor.database.name}-foreign` },
  }, catalog)).toThrow('across database authorities');
  const operationId = processor.operationBindings?.[0]?.operationId;
  expect(() => applicationNativeOperationContracts(graph, processor, { ...catalog,
    operations: catalog.operations.map(operation => operation.id === operationId
      ? { ...operation, placement: { ...operation.placement, nodeId: 'foreign-handler' } }
      : operation),
  })).toThrow('canonical operation binding');
}, 120_000);
