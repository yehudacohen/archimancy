// typecast-file-boundary: the discovered graph's nodes are narrowed by their kind discriminants.
// Model.delete and Model.deleteMany in the contexts that bind model handles (fixtures/model-delete-contexts): a feed
// page, directly and through a record passed to a helper; an HTTP route and a stream processor through the record;
// an agent tool directly. Each binds the model's own delete command (its beforeCommit and deleted event), through the
// real compiler and the generated artifacts.
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { ApplicationAIAgentNode, ApplicationFeedNode, ApplicationStreamProcessorNode } from '@archimancy/core';
import { describe, expect, it } from 'vitest';
import { emitGeneratedApplicationAgents } from '../src/application-agents/index.js';
import { compileApplicationOperationCatalog, compileApplicationWorkloadAuthority } from '../src/application-operations/index.js';
import { emitGeneratedApplicationReactive } from '../src/application-reactive/index.js';
import { discoverApplicationGraphWithExports } from '../src/pipeline/index.js';
import { withCompiledFeedWorkerOverPostgres, withCompiledHttpServerOverPostgres } from './compiled-feed-worker-postgres.js';

const entrypoint = new URL('./fixtures/model-delete-contexts/app.ts', import.meta.url).pathname;
const setupSql = `CREATE TABLE delete_items (id text PRIMARY KEY, state text NOT NULL);
CREATE TABLE delete_requests (id text PRIMARY KEY, ids text NOT NULL);
INSERT INTO delete_items (id, state) VALUES ('a', 'open'), ('b', 'open'), ('c', 'open'), ('d', 'open'), ('e', 'open'), ('f', 'open'),
  ('g', 'open'), ('h', 'open'), ('l', 'locked');`;
const operator = { 'x-neutral-operator': 'operator' };

async function discovered() {
  const result = await discoverApplicationGraphWithExports(entrypoint, 'composition', { profile: 'local' });
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

describe('Model.delete and Model.deleteMany in feed pages, agent tools and records passed to helpers', () => {
  it('bind the delete command in the generated feed worker, agent tool and stream processor', async () => {
    const { graph } = await discovered();
    const feed = graph.nodes.find((node): node is ApplicationFeedNode => node.kind === 'feed');
    expect(feed?.functionNativeTransaction?.modelBindings.filter(binding => binding.access === 'write').map(binding => binding.identifier).sort())
      .toEqual(['Item.delete', 'Item.deleteMany', 'models.Item']);
    const agent = graph.nodes.find((node): node is ApplicationAIAgentNode => node.kind === 'aiAgent');
    expect(agent?.tools.flatMap(tool => tool.local?.functionNativeTransaction.modelBindings ?? [])
      .map(binding => `${binding.identifier}:${binding.access}`)).toEqual(['Item.deleteMany:write']);
    const outDir = await mkdtemp(join(tmpdir(), 'archimancy-model-delete-contexts-'));
    try {
      const operationCatalog = compileApplicationOperationCatalog(graph);
      const [agentArtifact] = await emitGeneratedApplicationAgents({ graph, operationCatalog,
        workloadAuthority: compileApplicationWorkloadAuthority(graph, operationCatalog), outDir: join(outDir, 'agents'), entrypoint });
      const agentSource = await readFile(join(dirname(agentArtifact?.sourcePath ?? ''), 'agent.generated.ts'), 'utf8');
      expect(agentSource).toContain('"Item": { "deleteMany": localToolModelHandle("DeleteItem")["deleteMany"] }');
      expect(agentSource).toMatch(/deleteOperations: Object\.freeze\(\{ "DeleteItem": Object\.freeze\(\{ operation: agentNativeDeleteOperations\[0\]/u);
      expect(agentSource).toContain('"models.DeleteItem.delete"');
      const reactive = await emitGeneratedApplicationReactive({ graph, outDir: join(outDir, 'reactive'), entrypoint, executionTarget: 'local' });
      const processor = graph.nodes.find((node): node is ApplicationStreamProcessorNode => node.kind === 'streamProcessor'
        && (node.functionNativeTransaction?.modelBindings ?? []).some(binding => binding.identifier === 'models.Item'));
      const processorArtifact = reactive.find(artifact => artifact.kind === 'streamProcessorWorker'
        && (artifact.nodeId === processor?.id || (artifact.executionNodeIds ?? []).includes(processor?.id ?? '')));
      expect(processor?.functionNativeTransaction?.modelBindings.map(binding => `${binding.identifier}:${binding.access}`)).toEqual(['models.Item:write']);
      const processorDirectory = dirname(processorArtifact?.sourcePath ?? '');
      const processorSourcePath = processorArtifact?.processGroupMembers
        ? join(processorDirectory, 'members', processor?.name ?? '', 'stream-processor.generated.ts')
        : join(processorDirectory, 'stream-processor.generated.ts');
      const processorSource = await readFile(processorSourcePath, 'utf8');
      expect(processorSource).toMatch(/deleteOperations: Object\.freeze\(\{ "DeleteItem": Object\.freeze\(\{ operation: streamNativeDeleteOperations\[0\]/u);
      expect(processorSource).toContain('"deleteMany": functionNativeModelHandle("DeleteItem")["deleteMany"]');
    } finally {
      await rm(outDir, { recursive: true, force: true });
    }
  }, 300_000);
});

// This opt-in test owns its whole ephemeral database; it never selects an ambient URL.
describe.runIf(process.env.ARCHIMANCY_LOCAL_POSTGRES_TEST === '1')('Model.delete and Model.deleteMany, compiled, on PostgreSQL', () => {
  const deletedEvents = async (sql: { unsafe(query: string): Promise<readonly Record<string, unknown>[]> }) =>
    (await sql.unsafe(`SELECT COALESCE(outbox.payload, stream.payload)->>'identity' AS identity FROM archimancy_event_outbox outbox LEFT JOIN archimancy_public_stream_events stream ON stream.id = outbox.id WHERE outbox.contract_name = 'models.DeleteItem.deleted' ORDER BY 1`)).map(row => row.identity);
  const remaining = async (sql: { unsafe(query: string): Promise<readonly Record<string, unknown>[]> }) =>
    (await sql.unsafe('SELECT id FROM delete_items ORDER BY id')).map(row => row.id);

  it('a feed page deletes directly and through a record, in its page transaction, with the delete command per row', async () => {
    await withCompiledFeedWorkerOverPostgres({ entrypoint, setupSql }, async ({ client, sql, output }) => {
      expect(await client.poll(), output()).toMatchObject({ handled: 3 });
      expect(await remaining(sql)).toEqual(['g', 'h', 'l']);
      expect(await deletedEvents(sql)).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
    });
  }, 300_000);

  it('an HTTP route deletes through a record; the delete policy refuses a locked row', async () => {
    await withCompiledHttpServerOverPostgres({ entrypoint, server: 'api', databaseEnvironment: ['ARCHIMANCY_DATABASE_DELETES_URL'], setupSql },
      async ({ request, sql, output }) => {
        const remove = (ids: readonly string[], key: string) => request('POST', '/remove', { ids }, { ...operator, 'idempotency-key': key });
        expect(await remove(['g', 'h'], 'k1'), output()).toEqual({ status: 200, body: { deleted: 2 } });
        expect((await remove(['l'], 'k2')).status, output()).not.toBe(200);
        expect(await remaining(sql)).toEqual(['a', 'b', 'c', 'd', 'e', 'f', 'l']);
        expect(await deletedEvents(sql)).toEqual(['g', 'h']);
        // A retried request replays its deletes and deletes nothing more.
        expect(await remove(['g', 'h'], 'k1'), output()).toEqual({ status: 200, body: { deleted: 2 } });
        expect(await deletedEvents(sql)).toEqual(['g', 'h']);
      });
  }, 300_000);
});
