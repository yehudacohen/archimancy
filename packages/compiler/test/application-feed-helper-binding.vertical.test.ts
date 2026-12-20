import { expect, it } from 'vitest';
import { discoverApplicationGraphWithExports } from '../src/pipeline/index.js';

const entrypoint = new URL('./fixtures/feed-helper/app.ts', import.meta.url).pathname;

it('binds a feed that a route reaches through a module helper, a helper call argument, a helper parameter or the parameter of an imported helper', async () => {
  const discovered = await discoverApplicationGraphWithExports(entrypoint, 'composition', { profile: 'local' });
  if (!discovered.ok) throw new Error(discovered.error.message);
  const feed = discovered.value.graph.nodes.find(node => node.kind === 'feed');
  expect(feed?.id).toBe('feed.neutral.helper-entries.v1');
  const server = discovered.value.graph.nodes.find(node => node.kind === 'server');
  const routes = server?.kind === 'server' ? server.routes : [];
  expect(routes.map(route => route.id).sort()).toEqual(['argument', 'forwarded', 'helper', 'imported', 'named', 'parameter', 'plain']);
  for (const route of routes) {
    expect(route.functionNative?.feedBindings, route.id).toEqual([{ identifier: 'Entries', feed: { nodeId: feed?.id } }]);
  }
}, 120_000);
