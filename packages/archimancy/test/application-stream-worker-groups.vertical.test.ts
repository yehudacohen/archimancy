import { app, applicationGraphFor, stream } from '@archimancy/archimancy';
import { validateApplicationGraph } from '@archimancy/core';
import { type } from 'arktype';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';

const Fact = stream('records.changed.v1', { payload: type({ id: 'string' }) });
const image = 'node:22-alpine@sha256:' + '1'.repeat(64);

describe('stream worker group authoring', () => {
  it('retains placement without merging event and batch operation/checkpoint identities', () => {
    const application = app('stream-pool-authoring');
    const database = application.database.postgres('records', { schema: {} });
    const facts = application.stream(Fact, { database, retention: { maxAgeSeconds: 3600 }, partitionBy: value => value.id, authorize: () => false });
    facts.onEvent({ processor: { group: 'audit', image, concurrency: 2 } }, async function auditFact(value) { void value.id; });
    facts.onBatch({ batch: { maxItems: 2, maxBytes: '1KiB', maxWait: '1s' }, ordering: 'partition', processor: { group: 'audit', concurrency: 1 } }, async function summarizeFacts(batch) { void batch.id; });
    facts.onEvent(async function independentFact(value) { void value.id; });
    const graph = applicationGraphFor(application.composition);
    if (!graph) throw new Error('Expected the application graph.');
    const nodes = graph.nodes.filter(node => node.kind === 'streamProcessor');
    expect(nodes).toHaveLength(3);
    expect(new Set(nodes.map(node => node.id)).size).toBe(3);
    expect(nodes).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'audit-fact', processorGroup: 'audit', runtimeImage: image, idempotency: 'source-event-id', checkpoint: 'postgres', deployment: expect.objectContaining({ concurrency: 2 }) }),
      expect.objectContaining({ name: 'summarize-facts', processorGroup: 'audit', invocation: 'batch', idempotency: 'frozen-batch-id', checkpoint: 'postgres' }),
    ]));
    expect(nodes.find(node => node.name === 'independent-fact')?.processorGroup).toBeUndefined();
    expect(validateApplicationGraph(graph)).toEqual([]);
  });

  it('retains a distinct lifecycle source and independent stream source in the same requested pool', () => {
    const records = pgTable('worker_pool_records', { id: text('id').primaryKey() });
    const application = app('stream-pool-lifecycle');
    const database = application.database.postgres('records', { schema: { records } });
    const Record = application.model(records, { name: 'Record', database });
    Record.on.create({ processor: { group: 'audit' } }, async function observeCreation(created) { void created.identity; });
    const facts = application.stream(Fact, { database, retention: { maxAgeSeconds: 3600 }, partitionBy: value => value.id, authorize: () => false });
    facts.onEvent({ processor: { group: 'audit' } }, async function observeIndependentFact(value) { void value.id; });
    const graph = applicationGraphFor(application.composition);
    if (!graph) throw new Error('Expected lifecycle graph.');
    const nodes = graph.nodes.filter(node => node.kind === 'streamProcessor');
    expect(nodes).toHaveLength(2);
    expect(nodes.every(node => node.processorGroup === 'audit')).toBe(true);
    expect(new Set(nodes.map(node => node.source.nodeId)).size).toBe(2);
    expect(new Set(nodes.map(node => node.id)).size).toBe(2);
  });

  it('rejects invalid groups and command-only control directories at registration', () => {
    const application = app('stream-pool-invalid');
    const database = application.database.postgres('records', { schema: {} });
    const facts = application.stream(Fact, { database, retention: { maxAgeSeconds: 3600 }, partitionBy: value => value.id, authorize: () => false });
    expect(() => facts.onEvent({ processor: { group: 'Wrong' } }, async function invalidGroup(value) { void value.id; })).toThrow(/processor.group/);
    expect(() => facts.onEvent({ processor: { controlDirectory: '/tmp/command-control' } }, async function invalidControl(value) { void value.id; })).toThrow(/command-only/);
  });
});
