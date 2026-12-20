import { app, applicationGraphFor } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { expect, it } from 'vitest';
import { applicationGraphWithEntrypointPublicSurface } from '../src/application-facade/public-surface.js';

function neutralApplication(options: { readonly internal?: boolean } = {}) {
  const application = app('neutral-route-publication');
  const api = application.http('api');
  const exported = api.post('create', '/create', { input: type({ name: 'string' }), output: type({ ok: 'boolean' }) },
    async () => ({ ok: true }));
  const serverOnly = api.post('refresh', '/refresh', { input: type({ name: 'string' }), output: type({ ok: 'boolean' }),
    ...(options.internal ? { internal: true as const } : {}) }, async () => ({ ok: true }));
  const graph = applicationGraphFor(application.composition);
  if (!graph) throw new Error('NEUTRAL_GRAPH_REQUIRED');
  return { graph, exported: exported.operation.id, serverOnly: serverOnly.operation.id };
}

// A typed route is published by exporting its operation from the entrypoint,
// or declared server-only with `internal: true`; anything else is an error.
it('refuses a declared route that is neither exported nor internal, naming the operation', () => {
  const { graph, exported, serverOnly } = neutralApplication();
  expect(() => applicationGraphWithEntrypointPublicSurface(graph, { operationIds: [exported], modelNames: [] }))
    .toThrow(`APPLICATION_HTTP_ROUTE_NOT_EXPORTED: ${serverOnly} (POST /refresh)`);
  expect(() => applicationGraphWithEntrypointPublicSurface(graph, { operationIds: [exported], modelNames: [] }))
    .toThrow('or declare it server-only with `internal: true`');
});

it('accepts a server-only route marked internal and refuses exporting it', () => {
  const { graph, exported, serverOnly } = neutralApplication({ internal: true });
  const published = applicationGraphWithEntrypointPublicSurface(graph, { operationIds: [exported], modelNames: [] });
  const routes = published.nodes.flatMap(node => node.kind === 'server' ? node.routes : []);
  expect(routes.find(route => route.id === 'refresh')?.functionNative).toMatchObject({ internal: true });
  expect(routes.find(route => route.id === 'refresh')?.functionNative?.publication).toBeUndefined();
  expect(routes.find(route => route.id === 'create')?.functionNative?.publication).toEqual({ boundary: 'entrypoint-export' });
  expect(() => applicationGraphWithEntrypointPublicSurface(graph, { operationIds: [exported, serverOnly], modelNames: [] }))
    .toThrow(`APPLICATION_HTTP_ROUTE_INTERNAL_EXPORTED: ${serverOnly} (POST /refresh)`);
});

it('refuses an internal value other than true', () => {
  const application = app('neutral-route-publication-invalid');
  const api = application.http('api');
  expect(() => api.post('bad', '/bad', { input: type({ name: 'string' }), output: type({ ok: 'boolean' }),
    // @ts-expect-error internal is only ever true.
    internal: false }, async () => ({ ok: true }))).toThrow('.internal must be true');
});
