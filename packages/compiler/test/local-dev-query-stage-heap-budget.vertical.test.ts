import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { app, applicationGraphFor, IdentityProvider, type } from '@archimancy/archimancy';
import type { ApplicationGraph } from '@archimancy/core';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { afterEach, expect, it } from 'vitest';
import { createLocalDevQueryStagePlan, inspectLocalDevQueryStagePlan } from '../src/pipeline/local-dev-query-stage.js';

const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

it('shares own-data graph snapshots across 64 retained local query stage plans within bounded heap', async () => {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'neutral-stage-plan-heap-'));
  roots.push(root);
  const queryCount = 64;
  const sample = app('neutral-scale-app', { namespace: 'neutral-ns' });
  sample.provide(IdentityProvider, IdentityProvider.deterministic({
    mode: 'starter',
    application: 'neutral-scale-app',
    subject: 'reader',
    audience: ['neutral-scale-app'],
    catalogRevision: 'catalog-v1',
    authorityRevision: 'authority-v1',
  }));
  const items = pgTable('neutral_scale_items', { id: text('id').primaryKey(), title: text('title').notNull() });
  const database = sample.database.postgres('main', { schema: { items } });
  const Item = sample.model(items, { name: 'Item', database });
  const fieldShape = Object.fromEntries(Array.from({ length: 24 }, (_, fieldIndex) => [`field_${fieldIndex}`, 'string']));
  const inputSchema = type(fieldShape);
  const outputSchema = type({ ok: 'boolean', ...fieldShape });
  const registeredQueries = Array.from({ length: queryCount }, (_, index) =>
    sample.query(`neutral.scale.q${index}.v1`, {
      input: inputSchema,
      output: outputSchema,
      database,
      reads: [Item],
      authorize: () => true,
      budgets: { maxRows: 10 },
      run: async (input) => ({ ok: true, ...input }),
    }));
  sample.gateway('neutral-public', {
    queries: registeredQueries,
    deployment: {
      namespace: 'neutral-ns',
      cursorSecret: { name: 'neutral-cursor', key: 'secret' },
      authenticate: async () => { throw new Error('Neutral denies authentication'); },
    },
  });
  const baseGraph = applicationGraphFor(sample.composition);
  if (!baseGraph) throw new Error('Expected neutral application graph.');
  // Deep-clone into mutable plain JSON objects matching deserialized compiler graphs.
  const graph: ApplicationGraph = JSON.parse(JSON.stringify(baseGraph));
  const queryIds = graph.nodes.filter(node => node.kind === 'query').map(node => node.id);
  expect(queryIds).toHaveLength(queryCount);

  const beforeHeap = process.memoryUsage().heapUsed;
  const startedMs = performance.now();
  const plans = new Map(queryIds.map(id => [id, createLocalDevQueryStagePlan(graph, id, root)]));
  const elapsedMs = performance.now() - startedMs;
  const afterHeap = process.memoryUsage().heapUsed;

  expect(plans.size).toBe(queryCount);
  // Retaining all 64 plans must share ONE compact graph comparison snapshot
  // rather than duplicating the mutable graph 64 times (~O(1) retained growth).
  expect(afterHeap - beforeHeap).toBeLessThan(64 * 1024 * 1024);
  expect(elapsedMs).toBeLessThan(15_000);

  for (const plan of plans.values()) {
    expect(inspectLocalDevQueryStagePlan(plan).members).toHaveLength(1);
  }

  // Mutating a single nested field on the graph must fail closed across every retained plan.
  const mutableMeta: { name: string } = graph.metadata;
  mutableMeta.name = 'tampered-scale-app';
  for (const plan of plans.values()) {
    expect(() => inspectLocalDevQueryStagePlan(plan)).toThrow('check=generation');
  }
});
