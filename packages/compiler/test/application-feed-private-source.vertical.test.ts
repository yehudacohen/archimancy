// typecast-file-boundary: the discovered graph's nodes are narrowed by their kind discriminants before assertions.
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { compileFeedWorker, withCompiledFeedWorkerOverPostgres, workerEnvironment } from './compiled-feed-worker-postgres.js';
import { Entries } from './fixtures/feed-private-source-app.js';

const entrypoint = new URL('./fixtures/feed-private-source-app.ts', import.meta.url).pathname;

it('binds the provider-private operations a feed source adapter reaches, directly or through a module helper', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-feed-private-source-'));
  try {
    const { graph, feed, worker } = await compileFeedWorker(entrypoint, root);
    // Both source callbacks' operations are recorded on the feed, including the one reached through `nextPage`.
    expect(feed.providerBindings?.map(binding => [binding.identifier, binding.operation?.member, binding.privateRuntime])).toEqual([
      ['readSnapshotPage', 'pages.snapshot', true],
      ['readSourcePage', 'pages.read', true],
    ]);
    const provider = feed.providerBindings?.[0]?.provider.nodeId;
    expect(graph.edges).toContainEqual({ from: { nodeId: provider }, to: { nodeId: feed.id }, relationship: 'provides' });
    const directory = join(root, worker.name);
    const fetch = await readFile(join(directory, 'feed-fetch.generated.ts'), 'utf8');
    const page = await readFile(join(directory, 'feed-resync-page.generated.ts'), 'utf8');
    // The captured authoring placeholders are replaced by the worker's bindings, never imported.
    for (const source of [fetch, page]) expect(source).not.toContain('feed-private-source-app');
    expect(fetch).toContain('const readSourcePage = __archimancyBindings["readSourcePage"];');
    expect(fetch).toContain('async function nextPage');
    expect(page).toContain('const readSnapshotPage = __archimancyBindings["readSnapshotPage"];');
    const entry = await readFile(join(directory, 'feed-worker.generated.ts'), 'utf8');
    expect(entry).toContain('fetch: create_fetch(sourceBindings)');
    expect(entry).toContain('resyncPage: create_resync_page(sourceBindings)');
    expect(entry).toContain('import { createConstructor as ');
    expect(workerEnvironment(worker).map(entry => entry.name)).toContain('ARCHIMANCY_PROFILE_VARIANT');
  } finally { await rm(root, { recursive: true, force: true }); }
}, 240_000);

it('refuses a call to a provider-private operation that no workload bound', async () => {
  // Outside a managed workload the authored operation is its placeholder: it throws by name, never returns undefined.
  await expect(Entries.definition.fetch({ cursor: undefined, signal: new AbortController().signal }))
    .rejects.toMatchObject({ code: 'ARCHIMANCY_PRIVATE_PROVIDER_OPERATION_UNBOUND' });
});

// This opt-in test owns its whole ephemeral database; it never selects an ambient URL.
describe.runIf(process.env.ARCHIMANCY_LOCAL_POSTGRES_TEST === '1')('a compiled feed worker over PostgreSQL', () => {
  it('polls through the bound provider-private operation of the selected runtime', async () => {
    await withCompiledFeedWorkerOverPostgres({ entrypoint, environment: { NEUTRAL_SOURCE_PARTITION: '7' } }, async ({ client, output }) => {
      const result = await client.poll();
      expect(result, output()).toMatchObject({ handled: 1, pages: 1, cursor: '7:after-first' });
      expect((await client.poll()).handled).toBe(0);
    });
  }, 300_000);
});
