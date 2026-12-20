// typecast-file-boundary: the discovered graph's nodes are narrowed by their kind discriminants before assertions.
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ApplicationFeedNode } from '@archimancy/core';
import { expect, it } from 'vitest';
import { emitGeneratedApplicationReactive } from '../src/application-reactive/index.js';
import { discoverApplicationGraphWithExports } from '../src/pipeline/index.js';

const fixture = (name: string) => new URL(`./fixtures/${name}`, import.meta.url).pathname;

async function emitted(entrypoint: string) {
  const discovered = await discoverApplicationGraphWithExports(entrypoint, 'composition', { profile: 'local' });
  if (!discovered.ok) throw new Error(discovered.error.message);
  const feeds = discovered.value.graph.nodes.filter((node): node is ApplicationFeedNode => node.kind === 'feed');
  return { graph: discovered.value.graph, feeds };
}

it('binds the imported provider operations and the factory parameter of source adapters written at a factory\'s feed(...) call', async () => {
  const entrypoint = fixture('feed-factory-inline-app.ts');
  const root = await mkdtemp(join(tmpdir(), 'archimancy-feed-factory-source-'));
  try {
    const { graph, feeds } = await emitted(entrypoint);
    expect(feeds.map(feed => feed.name).sort()).toEqual(['neutral.inline.north.v1', 'neutral.inline.south.v1']);
    for (const feed of feeds) {
      expect(feed.providerBindings?.map(binding => [binding.identifier, binding.operation?.member])).toEqual([
        ['readPartitionPage', 'pages.read'], ['readPartitionSnapshot', 'pages.snapshot'],
      ]);
    }
    const artifacts = await emitGeneratedApplicationReactive({ graph, outDir: root, entrypoint, executionTarget: 'local' });
    const workers = artifacts.filter(artifact => artifact.kind === 'feedWorker');
    expect(workers).toHaveLength(2);
    for (const worker of workers) {
      const partition = worker.name.includes('north') ? 'north' : 'south';
      const fetch = await readFile(join(root, worker.name, 'feed-fetch.generated.ts'), 'utf8');
      const page = await readFile(join(root, worker.name, 'feed-resync-page.generated.ts'), 'utf8');
      expect(fetch).toContain('const readPartitionPage = __archimancyBindings["readPartitionPage"];');
      expect(page).toContain('const readPartitionSnapshot = __archimancyBindings["readPartitionSnapshot"];');
      // Each feed's adapters carry their own factory argument as a JSON snapshot.
      for (const source of [fetch, page]) expect(source).toContain(`((partition) => (`);
      for (const source of [fetch, page]) expect(source).toContain(`JSON.parse(${JSON.stringify(JSON.stringify(partition))})`);
    }
  } finally { await rm(root, { recursive: true, force: true }); }
}, 240_000);

it('refuses to emit a feed worker whose source adapters capture identifiers it cannot bind', async () => {
  // The factory passes its adapters through an options helper, so they reach feed(...) as values the compiler
  // cannot see at the call. The worker would fail with a ReferenceError on its first poll; emission refuses instead.
  const entrypoint = fixture('feed-factory-source-app.ts');
  const root = await mkdtemp(join(tmpdir(), 'archimancy-feed-factory-source-'));
  try {
    const { graph } = await emitted(entrypoint);
    await expect(emitGeneratedApplicationReactive({ graph, outDir: root, entrypoint, executionTarget: 'local' }))
      .rejects.toThrow(/Feed neutral\.partition\.(north|south)\.v1 fetch callback captures .*"partition"/u);
  } finally { await rm(root, { recursive: true, force: true }); }
}, 240_000);
