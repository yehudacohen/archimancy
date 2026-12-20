// typecast-file-boundary: the imported temporary module is the compiler-emitted native operation module.
// Model.deleteMany through the real compiler: the operation a stream processor calls is emitted and executed in
// an owning PostgreSQL transaction, as a workflow task or lifecycle processor runs it.
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { build } from 'esbuild';
import { expect, it } from 'vitest';
import { applicationModelDeleteManyKey } from '../../archimancy/src/command-runtime-contract.js';
import { executePostgresModelCommand, type FunctionNativePostgresNestedOperation } from '../../archimancy/src/model-command-postgres-runtime.js';
import type { ApplicationPostgresTransactionSql } from '../../archimancy/src/postgres-runtime-contract.js';
import { applicationAdmittedContextDigest, applicationRelationalChangeScopes } from '../../archimancy/src/relational-runtime.js';
import { frameworkMigrationSql } from '../src/application-migrations/script.js';
import { applicationNativeOperationContracts, generatedApplicationNativeOperationsSource, writeApplicationNativeOperationCallbacks } from '../src/application-native-operation-registration.js';
import { compileApplicationOperationCatalog } from '../src/application-operations/index.js';
import { archimancyWorkspaceSourcePlugin } from '../src/bundling/index.js';
import { generatedRuntimeNodePaths } from '../src/node-module-resolution.js';
import { discoverApplicationGraph } from '../src/pipeline/index.js';

const entrypoint = new URL('./fixtures/model-delete-many.ts', import.meta.url).pathname;

it('Model.deleteMany deletes a bounded batch as the delete command, with the delete policy and event per row', async () => {
  const discovered = await discoverApplicationGraph(entrypoint, 'composition');
  if (!discovered.ok) throw new Error(discovered.error.message);
  const graph = discovered.value;
  const processor = graph.nodes.find(node => node.kind === 'streamProcessor' && node.operationBindings?.length);
  if (processor?.kind !== 'streamProcessor') throw new Error('Expected the processor to bind Item.deleteMany as an operation.');
  const registrations = applicationNativeOperationContracts(graph, processor, compileApplicationOperationCatalog(graph));
  expect(registrations.map(registration => registration.command.name)).toEqual(['models.Item.delete.v1']);
  const root = await mkdtemp(join(tmpdir(), 'archimancy-delete-many-'));
  const engine = new PGlite(join(root, 'database'));
  try {
    await writeApplicationNativeOperationCallbacks(root, registrations);
    const module = join(root, 'operations.generated.ts');
    await writeFile(module, `import { runApplicationModelBeforeCommit } from '@archimancy/archimancy/processor-runtime';\n${generatedApplicationNativeOperationsSource(graph, processor, registrations)}\nexport { functionNativeOperations };\n`);
    const output = join(root, 'operations.mjs');
    await build({ entryPoints: [module], outfile: output, bundle: true, platform: 'node', format: 'esm', target: 'node22',
      nodePaths: [...generatedRuntimeNodePaths()], plugins: [archimancyWorkspaceSourcePlugin()] });
    // static-import-exception: execute the exact compiler-emitted temporary module.
    const { functionNativeOperations } = await import(pathToFileURL(output).href) as {
      readonly functionNativeOperations: readonly FunctionNativePostgresNestedOperation[] };
    const operation = functionNativeOperations[0];
    if (!operation) throw new Error('Expected the emitted delete operation.');
    await engine.exec(`CREATE TABLE neutral_delete_items (id text PRIMARY KEY, state text NOT NULL);
CREATE TABLE neutral_delete_requests (id text PRIMARY KEY, ids text NOT NULL);
INSERT INTO neutral_delete_items (id, state) VALUES ('a', 'open'), ('b', 'open'), ('c', 'open'), ('d', 'open'), ('l', 'locked');`);
    await engine.exec(frameworkMigrationSql(graph.nodes.filter(node => node.kind === 'model')));
    const admitted = { values: {}, digestSecret: 'neutral-delete-many-context' };
    const deleteMany = (identities: readonly string[], key: string) => engine.transaction(async sql => {
      const transaction: ApplicationPostgresTransactionSql = {
        async unsafe(query, parameters = []) { return (await sql.query<Record<string, unknown>>(query, [...parameters])).rows; },
        json: value => JSON.stringify(value),
      };
      const { revalidateAuthorization, ...command } = operation;
      return executePostgresModelCommand({ ...command, transaction, ...(revalidateAuthorization ? { revalidateAuthorization } : {}),
        message: { id: `delivery:${key}`, targetKey: applicationModelDeleteManyKey(identities), idempotencyKey: key,
          input: { identities }, recordedAt: '2026-11-20T12:00:00.000Z',
          context: { values: admitted.values, digest: applicationAdmittedContextDigest(admitted), changeScopes: applicationRelationalChangeScopes(admitted) } },
      });
    });
    const ids = async () => (await engine.query<{ id: string }>('SELECT id FROM neutral_delete_items ORDER BY id')).rows.map(row => row.id);
    const deletedEvents = async () => (await engine.query<{ payload: { identity: string } }>(
      `SELECT COALESCE(outbox.payload, stream.payload) AS payload FROM archimancy_event_outbox outbox LEFT JOIN archimancy_public_stream_events stream ON stream.id = outbox.id WHERE outbox.contract_name = 'models.Item.deleted' ORDER BY COALESCE(outbox.payload, stream.payload)->>'identity'`)).rows.map(row => row.payload.identity);

    // One call deletes the batch, one deleted event per row; the output lists the rows in call order.
    const first = await deleteMany(['b', 'a'], 'k1');
    expect(first.output).toEqual({ deleted: [{ identity: 'b', deleted: true }, { identity: 'a', deleted: true }] });
    expect(await ids()).toEqual(['c', 'd', 'l']);
    expect(await deletedEvents()).toEqual(['a', 'b']);
    // A retried call replays row by row and deletes nothing more.
    expect((await deleteMany(['b', 'a'], 'k1')).replayed).toBe(true);
    expect(await deletedEvents()).toEqual(['a', 'b']);
    // The delete policy runs for every row: one locked row refuses the whole batch.
    await expect(deleteMany(['c', 'l'], 'k2')).rejects.toThrow('neutral-delete-many-locked-row');
    // A missing row, a repeated row, an empty list or more than 100 rows refuse it too.
    await expect(deleteMany(['c', 'gone'], 'k3')).rejects.toThrow();
    await expect(deleteMany(['c', 'c'], 'k4')).rejects.toThrow('archimancy-model-delete-many-duplicate');
    await expect(deleteMany([], 'k5')).rejects.toThrow();
    await expect(deleteMany(Array.from({ length: 101 }, (_, index) => `x${index}`), 'k6')).rejects.toThrow();
    expect(await ids()).toEqual(['c', 'd', 'l']);
    expect(await deletedEvents()).toEqual(['a', 'b']);
    await deleteMany(['d', 'c'], 'k7');
    expect(await ids()).toEqual(['l']);
    expect(await deletedEvents()).toEqual(['a', 'b', 'c', 'd']);
  } finally {
    await engine.close();
    await rm(root, { recursive: true, force: true });
  }
}, 120_000);
