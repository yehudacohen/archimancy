import { access, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { app, applicationGraphFor, IdentityProvider } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import type { ApplicationGraph } from '@archimancy/core';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { expect, it, vi } from 'vitest';
import { emitGeneratedApplicationHttpServers } from '../src/application-http/index.js';
import { cleanupCompilerOutputRun, createCompilerOutputRun } from '../src/output-lifecycle.js';

// Count bundle calls: a later server's contract failure must stop the family
// before its one shared build starts.
const bundleGate = vi.hoisted(() => ({ builds: 0 }));
vi.mock('../src/bundling/compiler-esbuild-api.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../src/bundling/compiler-esbuild-api.js')>();
  return { ...original, build: async (...args: Parameters<typeof original.build>) => { bundleGate.builds++; return original.build(...args); } };
});

const entrypoint = new URL('./application-http-sync-settlement.vertical.test.ts', import.meta.url).pathname;

async function exists(path: string): Promise<boolean> {
  try { await access(path); return true; } catch { return false; }
}

function twoServers(): ApplicationGraph {
  const application = app('sync-settlement', { namespace: 'sync-settlement' });
  application.provide(IdentityProvider, IdentityProvider.deterministic({
    mode: 'starter', application: 'sync-settlement', subject: 'reader', audience: ['sync-settlement'],
    catalogRevision: 'catalog-v1', authorityRevision: 'authority-v1',
  }));
  const entries = pgTable('sync_settlement_entries', { id: text('id').primaryKey() });
  const database = application.database.postgres('main', { schema: { entries } });
  application.model(entries, { name: 'Entry', database });
  for (const name of ['administration', 'billing']) {
    application.http(name).post('health', `/${name}/health`, {
      input: type({}), output: type({ ok: 'boolean' }),
    }, async () => ({ ok: true })).public();
  }
  const graph = applicationGraphFor(application.composition);
  if (!graph) throw new Error('No application graph');
  return structuredClone(graph);
}

it('joins every started server writer and builds nothing when a later contract throws synchronously', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-http-sync-settlement-'));
  const run = await createCompilerOutputRun({ root, runId: 'mixed-failure', retention: 'ephemeral' });
  const outDir = join(run.path, 'typekro', 'http');
  const graph = twoServers();
  const billing = graph.nodes.find(node => node.kind === 'server' && node.id === 'server.billing');
  if (!billing || billing.kind !== 'server') throw new Error('Missing billing server');
  // Deliberately add a raw route to exercise runtime graph validation.
  // typecast: mutate only this cloned graph's readonly route list for the test.
  const routes = billing.routes as unknown as Array<(typeof billing.routes)[number]>;
  const firstRoute = routes[0];
  if (!firstRoute) throw new Error('Missing typed billing route');
  const rawRoute = { ...firstRoute, id: 'raw' };
  delete rawRoute.functionNative;
  routes.push(rawRoute);

  bundleGate.builds = 0;
  try {
    await expect(emitGeneratedApplicationHttpServers({ graph, outDir, entrypoint, executionTarget: 'local' }))
      .rejects.toThrow(/server\.billing mixes typed app\.http routes/);
    expect(bundleGate.builds).toBe(0);
    await cleanupCompilerOutputRun(run);
    expect(await exists(run.path)).toBe(false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 120_000);
