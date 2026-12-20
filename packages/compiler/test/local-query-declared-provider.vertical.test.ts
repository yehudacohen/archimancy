import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { expect, it } from 'vitest';
import { createApplicationQueryModelHandle } from '../../archimancy/src/native-model-execution.js';
import { applicationDatabaseHandle, withApplicationDatabaseRuntimeResolver } from '../../archimancy/src/relational-runtime.js';
import { emitGeneratedApplicationReactive } from '../src/application-reactive/index.js';
import { discoverApplicationGraphWithExports } from '../src/pipeline/index.js';

it('drops the same-file provider declaration a query database binding names, so the query module loads without its authoring import', async () => {
  const entrypoint = new URL('./fixtures/local-query-declared-provider.ts', import.meta.url).pathname;
  const discovered = await discoverApplicationGraphWithExports(entrypoint, 'composition', { profile: 'local' });
  if (!discovered.ok) throw new Error(discovered.error.message);
  const root = await mkdtemp(join(tmpdir(), 'archimancy-query-declared-provider-'));
  try {
    const artifacts = await emitGeneratedApplicationReactive({ graph: discovered.value.graph, outDir: root, entrypoint, executionTarget: 'local' });
    const gateway = artifacts.find(artifact => artifact.kind === 'queryGateway');
    if (!gateway) throw new Error('Missing generated query gateway.');
    const directory = join(root, 'declared-provider-query-records');
    const run = (await readdir(directory)).find(name => /^run-.*\.generated\.ts$/u.test(name));
    if (!run) throw new Error('Missing generated query run module.');
    const emitted = await readFile(join(directory, run), 'utf8');
    // The lowered binding keeps the database, model and table; the provider,
    // its provide() value and the app are authoring-only and gone.
    expect(emitted).toContain("name: \"records\"");
    for (const authoring of ['Database.postgres.local', 'application.provide', 'TransactionalDatabase', 'const provider', 'const database']) {
      expect(emitted).not.toContain(authoring);
    }
    // Evaluate the exact module with only its runtime imports bound: any
    // leftover authoring declaration would throw a ReferenceError here.
    const body = emitted.replace(/^import[^;]+;/gmu, '').replace('export const callback', 'const callback');
    const callback: unknown = Function('__archimancyQueryDatabaseFactory', 'applicationDatabaseHandle', 'createApplicationQueryModelHandle', 'pgTable', 'text', `${body}\nreturn callback;`)(
      applicationDatabaseHandle, applicationDatabaseHandle, createApplicationQueryModelHandle, pgTable, text);
    if (typeof callback !== 'function') throw new Error('The query module did not define its callback.');
    const rows = [{ id: 'one' }];
    const result = await withApplicationDatabaseRuntimeResolver(binding => {
      expect(binding.name).toBe('records');
      // typecast: a neutral stand-in for the managed Drizzle executor; the query only calls select().from().
      return { select: () => ({ from: () => rows }) } as never;
    }, () => callback({ context: { database: (selected: unknown) => selected } }));
    expect(result).toBe(rows);
  } finally { await rm(root, { recursive: true, force: true }); }
}, 120_000);
