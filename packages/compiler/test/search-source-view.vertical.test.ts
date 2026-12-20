import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { emitGeneratedApplicationReactive } from '../src/application-reactive/index.js';
import { discoverApplicationGraphWithExports } from '../src/pipeline/index.js';

describe('search-index-backed Model.view source binding', () => {
  it('lowers Model.view({ source: SearchIndex }) with authored authorize/run callbacks and mandatory search admission', async () => {
    const entrypoint = new URL('./fixtures/search-source-view.ts', import.meta.url).pathname;
    const discovered = await discoverApplicationGraphWithExports(entrypoint, 'composition', { profile: 'local' });
    if (!discovered.ok) throw new Error(discovered.error.message);
    const { graph } = discovered.value;

    const directoryNode = graph.nodes.find(
      node => node.kind === 'query' && node.id === 'query.CatalogItem.directory',
    );
    const inheritedNode = graph.nodes.find(
      node => node.kind === 'query' && node.id === 'query.CatalogItem.inheritedDirectory',
    );
    if (directoryNode?.kind !== 'query') throw new Error('Missing query.CatalogItem.directory graph node');
    if (inheritedNode?.kind !== 'query') throw new Error('Missing query.CatalogItem.inheritedDirectory graph node');

    expect(directoryNode.search).toMatchObject({
      index: { nodeId: 'index.catalog-directory' },
      mode: 'source',
    });
    expect(inheritedNode.search).toMatchObject({
      index: { nodeId: 'index.catalog-directory' },
      mode: 'source',
    });
    // Omitting `database` inherits the search index root model's PostgreSQL authority.
    expect(inheritedNode.database?.name).toBe(directoryNode.database?.name);
    expect(graph.edges.some(edge =>
      edge.from.nodeId === directoryNode.id
      && edge.to.nodeId === 'index.catalog-directory'
      && edge.relationship === 'queries',
    )).toBe(true);

    const root = await mkdtemp(join(tmpdir(), 'archimancy-search-source-view-'));
    try {
      const artifacts = await emitGeneratedApplicationReactive({
        graph,
        outDir: root,
        entrypoint,
        executionTarget: 'local',
      });
      const gateway = artifacts.find(artifact => artifact.kind === 'queryGateway');
      const projection = artifacts.find(artifact => artifact.kind === 'searchProjectionWorker');
      if (!gateway) throw new Error('Missing generated query gateway');
      if (!projection) throw new Error('Missing generated search projection worker');

      const gatewaySource = await readFile(join(dirname(gateway.sourcePath), 'gateway.generated.ts'), 'utf8');
      // Search-backed Model.view emits both its authored authorize and run callback imports for each view.
      const authorizeImports = gatewaySource.match(/from '\.\/authorize-[a-f0-9]+\.generated\.js'/gu) ?? [];
      const runImports = gatewaySource.match(/from '\.\/run-[a-f0-9]+\.generated\.js'/gu) ?? [];
      expect(authorizeImports).toHaveLength(2);
      expect(runImports).toHaveLength(2);
      // Gateway wires sourceRuntime and wraps source.execute(...) in { search: (searchInput = {}) => ... }.
      expect(gatewaySource).toContain('sourceRuntime: search_query_source_');
      expect(gatewaySource).toContain('search: (searchInput = {}) => source.execute(searchInput, { principalId: principal.id');
      expect(gatewaySource).toContain('"CatalogItem.directory"');
      expect(gatewaySource).toContain('"CatalogItem.inheritedDirectory"');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 60_000);
});
