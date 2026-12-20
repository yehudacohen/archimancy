// typecast-file-boundary: the discovered graph's nodes are narrowed by their kind discriminants before assertions.
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ApplicationFeedNode } from '@archimancy/core';
import { expect, it } from 'vitest';
import { emitGeneratedApplicationReactive } from '../src/application-reactive/index.js';
import { discoverApplicationGraphWithExports } from '../src/pipeline/index.js';

const entrypoint = new URL('./fixtures/feed-versioned/application.ts', import.meta.url).pathname;

it('carries a feed entity and version from the graph node into its generated worker', async () => {
  const discovered = await discoverApplicationGraphWithExports(entrypoint, 'composition', { profile: 'local' });
  if (!discovered.ok) throw new Error(discovered.error.message);
  const { graph } = discovered.value;
  const feed = graph.nodes.find((node): node is ApplicationFeedNode => node.kind === 'feed');
  expect(feed?.entity?.source).toContain('changeEntity(change)');
  expect(feed?.version?.source).toContain('changeVersion(change)');
  const root = await mkdtemp(join(tmpdir(), 'archimancy-feed-versioned-'));
  try {
    const artifacts = await emitGeneratedApplicationReactive({ graph, outDir: root, entrypoint, executionTarget: 'local' });
    const worker = artifacts.find(artifact => artifact.kind === 'feedWorker');
    if (!worker) throw new Error('No feed worker was generated.');
    const generated = await readFile(join(root, worker.name, 'feed-worker.generated.ts'), 'utf8');
    expect(generated).toContain('entity: create_entity(),');
    expect(generated).toContain('version: create_version(),');
    expect(await readFile(join(root, worker.name, 'feed-entity.generated.ts'), 'utf8')).toContain('changeEntity');
  } finally { await rm(root, { recursive: true, force: true }); }
}, 240_000);
