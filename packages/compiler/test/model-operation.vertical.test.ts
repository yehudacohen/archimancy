// typecast-file-boundary: The imported temporary module was emitted by the owning compiler registration and bundled from its exact source.

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ApplicationCommandHandlerNode } from '@archimancy/core';
import { PGlite } from '@electric-sql/pglite';
import { build } from 'esbuild';
import { expect, it } from 'vitest';
import { applicationCommandPrincipalValues } from '../../archimancy/src/command-principal.js';
import { executePostgresModelCommand, type FunctionNativePostgresNestedOperation } from '../../archimancy/src/model-command-postgres-runtime.js';
import type { ApplicationPostgresTransactionSql } from '../../archimancy/src/postgres-runtime-contract.js';
import { applicationAdmittedContextDigest, applicationRelationalChangeScopes } from '../../archimancy/src/relational-runtime.js';
import { testApplicationPrincipal } from '../../../test-support/application-principal.js';
import { frameworkMigrationSql } from '../src/application-migrations/script.js';
import { applicationNativeOperationContracts, generatedApplicationNativeOperationsSource, writeApplicationNativeOperationCallbacks } from '../src/application-native-operation-registration.js';
import { compileApplicationOperationCatalog } from '../src/application-operations/index.js';
import { archimancyWorkspaceSourcePlugin } from '../src/bundling/index.js';
import { generatedRuntimeNodePaths } from '../src/node-module-resolution.js';
import { discoverApplicationGraph } from '../src/pipeline/index.js';

const entrypoint = new URL('./fixtures/model-operation.ts', import.meta.url).pathname;

it('runs a declared model operation from its emitted command: fence, stamps, rejections, one target write and idempotent replay', async () => {
  const discovered = await discoverApplicationGraph(entrypoint, 'composition');
  if (!discovered.ok) throw new Error(discovered.error.message);
  const graph = discovered.value;
  const handlers = graph.nodes.filter((node): node is ApplicationCommandHandlerNode => node.kind === 'commandHandler');
  const owned = (model: string, operation: string) => handlers.find(node => node.name === `${model}-models.${model}.${operation}.v1`);
  // The target and the record are written only by the operation.
  for (const [model, operation] of [['Counter', 'create'], ['Counter', 'update'], ['Counter', 'delete'], ['CounterChange', 'update'], ['CounterChange', 'delete']] as const) {
    expect(owned(model, operation)?.beforeCommit?.source).toContain('ARCHIMANCY_MODEL_OPERATION_OWNED');
  }
  const processor = graph.nodes.find(node => node.kind === 'streamProcessor' && node.operationBindings?.some(binding => binding.operation.model === 'CounterChange'));
  if (processor?.kind !== 'streamProcessor') throw new Error('Expected the lifecycle handler to bind the operation command.');
  // The handler reads Limit and writes Tally: each binding says which, so Tally is read for edit.
  const setHandler = owned('CounterChange', 'create');
  expect(setHandler?.transaction.modelBindings?.filter(binding => ['Limit', 'Tally'].includes(binding.identifier))
    .map(({ identifier, access }) => ({ identifier, access }))).toEqual([{ identifier: 'Limit', access: 'read' }, { identifier: 'Tally', access: 'write' }]);
  // It writes Reservation through context.models and Tally through its binding; it only reads Limit.
  expect(setHandler?.transaction.editModels?.map(({ nodeId }) => nodeId).sort()).toEqual(['model.reservation', 'model.tally']);
  const registrations = applicationNativeOperationContracts(graph, processor, compileApplicationOperationCatalog(graph))
    .filter(registration => registration.operation.model === 'CounterChange');
  expect(registrations).toHaveLength(1);
  expect(registrations[0]?.handler.handlerSource).toContain('archimancy.modelOperation/v1');
  // The command accepts exactly the identity and request.
  const inputSchema = registrations[0]?.command.contract.input.jsonSchema as { properties?: Record<string, unknown>; additionalProperties?: unknown };
  expect(Object.keys(inputSchema.properties ?? {}).sort()).toEqual(['id', 'request']);
  const root = await mkdtemp(join(tmpdir(), 'archimancy-model-operation-'));
  const engine = new PGlite(join(root, 'database'));
  try {
    await writeApplicationNativeOperationCallbacks(root, registrations);
    const module = join(root, 'operation.generated.ts');
    await writeFile(module, `import { runApplicationModelBeforeCommit } from '@archimancy/archimancy/processor-runtime';\n${generatedApplicationNativeOperationsSource(graph, processor, registrations)}\nexport { functionNativeOperations };\n`);
    await build({ entryPoints: [module], outfile: join(root, 'operation.mjs'), bundle: true, platform: 'node', format: 'esm', target: 'node22',
      nodePaths: [...generatedRuntimeNodePaths()], plugins: [archimancyWorkspaceSourcePlugin()] });
    // static-import-exception: execute the exact compiler-emitted operation registration.
    const { functionNativeOperations } = await import(pathToFileURL(join(root, 'operation.mjs')).href) as {
      readonly functionNativeOperations: readonly FunctionNativePostgresNestedOperation[];
    };
    const operation = functionNativeOperations[0];
    if (!operation) throw new Error('Expected the emitted operation.');
    await engine.exec(`CREATE TABLE model_operation_counters (id text PRIMARY KEY, generation integer NOT NULL, value integer NOT NULL);
      CREATE TABLE model_operation_limits (id text PRIMARY KEY, maximum integer NOT NULL);
      CREATE TABLE model_operation_sources (id text PRIMARY KEY, counter_id text NOT NULL, expected_generation integer NOT NULL, value integer NOT NULL);
      CREATE TABLE model_operation_tallies (id text PRIMARY KEY, count integer NOT NULL);
      INSERT INTO model_operation_tallies (id, count) VALUES ('total', 0);
      CREATE TABLE model_operation_reservations (id text PRIMARY KEY, units integer NOT NULL);
      CREATE TABLE model_operation_changes (id text PRIMARY KEY, request jsonb NOT NULL, request_digest text NOT NULL DEFAULT '',
        generation integer NOT NULL DEFAULT 0, outcome text NOT NULL DEFAULT 'rejected', rejection_code text NOT NULL DEFAULT '',
        operated_by_principal_id text NOT NULL DEFAULT '', operated_at text NOT NULL DEFAULT '', previous_value integer);
      INSERT INTO model_operation_limits (id, maximum) VALUES ('default', 10);`);
    await engine.exec(frameworkMigrationSql(graph.nodes.filter(node => node.kind === 'model')));
    const principal = testApplicationPrincipal('neutral-operator');
    const admitted = { values: applicationCommandPrincipalValues(principal), digestSecret: 'model-operation-unit-context' };
    const submit = (id: string, request: { counterId: string; expectedGeneration: number; value: number }) => engine.transaction(async sql => {
      const transaction: ApplicationPostgresTransactionSql = {
        async unsafe(query, parameters = []) { return (await sql.query<Record<string, unknown>>(query, [...parameters])).rows; },
        json: value => JSON.stringify(value),
      };
      const { revalidateAuthorization, ...command } = operation;
      return executePostgresModelCommand({ ...command, transaction,
        ...(revalidateAuthorization ? { revalidateAuthorization } : {}),
        message: { id: `delivery:${id}`, targetKey: id, idempotencyKey: id, input: { id, request }, recordedAt: '2026-11-23T12:00:00.000Z',
          context: { values: admitted.values, digest: applicationAdmittedContextDigest(admitted), changeScopes: applicationRelationalChangeScopes(admitted) } },
      });
    });
    const receipts = async () => (await engine.query('SELECT id, generation, outcome, rejection_code, operated_by_principal_id, previous_value, request_digest FROM model_operation_changes ORDER BY id')).rows;
    const counter = async () => (await engine.query('SELECT id, generation, value FROM model_operation_counters')).rows;

    await submit('a1', { counterId: 'c', expectedGeneration: 0, value: 3 });
    expect(await counter()).toEqual([{ id: 'c', generation: 1, value: 3 }]);
    // A stale request is retained as a rejection, with the observed fields, and writes nothing.
    await submit('a2', { counterId: 'c', expectedGeneration: 0, value: 4 });
    // A declared domain rejection keeps the generation it observed and discards the staged write.
    await submit('a3', { counterId: 'c', expectedGeneration: 1, value: 11 });
    await submit('a4', { counterId: 'c', expectedGeneration: 1, value: 3 });
    await submit('a5', { counterId: 'c', expectedGeneration: 1, value: 5 });
    expect(await counter()).toEqual([{ id: 'c', generation: 2, value: 5 }]);
    // Only the two successful operations edited the tally; rejections rolled their edit back.
    expect((await engine.query('SELECT count FROM model_operation_tallies')).rows).toEqual([{ count: 2 }]);
    // The first success created the reservation, the second patched it; rejections rolled theirs back.
    expect((await engine.query('SELECT id, units FROM model_operation_reservations')).rows).toEqual([{ id: 'c', units: 2 }]);
    const rows = await receipts() as { id: string; generation: number; outcome: string; rejection_code: string; operated_by_principal_id: string; previous_value: number | null; request_digest: string }[];
    expect(rows.map(({ request_digest: _digest, ...row }) => row)).toEqual([
      { id: 'a1', generation: 1, outcome: 'set', rejection_code: '', operated_by_principal_id: 'neutral-operator', previous_value: null },
      { id: 'a2', generation: 1, outcome: 'rejected', rejection_code: 'stale-generation', operated_by_principal_id: 'neutral-operator', previous_value: 3 },
      { id: 'a3', generation: 1, outcome: 'rejected', rejection_code: 'over-limit', operated_by_principal_id: 'neutral-operator', previous_value: 3 },
      { id: 'a4', generation: 1, outcome: 'rejected', rejection_code: 'unchanged', operated_by_principal_id: 'neutral-operator', previous_value: 3 },
      { id: 'a5', generation: 2, outcome: 'set', rejection_code: '', operated_by_principal_id: 'neutral-operator', previous_value: 3 },
    ]);
    expect(new Set(rows.map(row => row.request_digest)).size).toBe(5);
    expect(rows.every(row => /^sha256:[0-9a-f]{64}$/u.test(row.request_digest))).toBe(true);
    // The operation identity is the idempotency key: the same request replays its retained receipt,
    // and the same identity with a different request is refused.
    expect((await submit('a5', { counterId: 'c', expectedGeneration: 1, value: 5 })).replayed).toBe(true);
    await expect(submit('a5', { counterId: 'c', expectedGeneration: 1, value: 6 })).rejects.toThrow('different input');
    expect(await counter()).toEqual([{ id: 'c', generation: 2, value: 5 }]);
    expect(await receipts()).toHaveLength(5);
  } finally {
    await engine.close();
    await rm(root, { recursive: true, force: true });
  }
}, 120_000);
