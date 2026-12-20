// typecast-file-boundary: A minimal graph fixture carries only the node fields the route map reads.
import type { ApplicationGraph } from '@archimancy/core';
import { describe, expect, it } from 'vitest';
import { formatLocalRouteMap, localApplicationReadyLine, localApplicationRouteMap, localDevelopmentUnrunNotice } from '../src/local-route-map.js';

const native = (extra: object = {}) => ({ idempotency: { source: 'http-idempotency-key', contextScoped: true }, ...extra });
const graph = (withHost: boolean) => ({
  apiVersion: 'archimancy.appGraph/v1alpha1', kind: 'ApplicationGraph', metadata: { name: 'neutral' }, edges: [],
  nodes: [
    { id: 'server.api', kind: 'server', routes: [
      { id: 'submit', method: 'POST', path: '/items/:itemId/submit', functionNative: native({ authorize: {} }) },
      { id: 'hook', method: 'POST', path: '/hooks/source', functionNative: native({ webhookAuthentication: {} }) },
      { id: 'sweep', method: 'POST', path: '/internal/sweep', functionNative: native({ internal: true }) },
      { id: 'open', method: 'POST', path: '/open', functionNative: native({ publicInvocation: {} }) },
    ] },
    { id: 'query.Item.list', kind: 'query', authority: { anonymousAccess: true, classification: 'public', permissionIds: [] },
      httpReads: [{ server: 'api', name: 'list-items', path: '/items' }] },
    { id: 'query.Item.mine', kind: 'query', authority: { classification: 'application-policy', permissionIds: [] },
      httpReads: [{ server: 'api', name: 'my-items', path: '/items/mine', method: 'POST' }] },
    { id: 'query.Item.all', kind: 'query', authority: { anonymousAccess: true, classification: 'public', permissionIds: [] },
      input: { jsonSchema: { type: 'object' } }, httpReads: [{ server: 'api', name: 'all-items', path: '/items/all' }] },
    { id: 'query.Item.search', kind: 'query', authority: { anonymousAccess: true, classification: 'public', permissionIds: [] },
      input: { jsonSchema: { type: 'object', properties: { term: { type: 'string' } } } }, httpReads: [{ server: 'api', name: 'search-items', path: '/items/search' }] },
    { id: 'gateway.web', kind: 'gateway', visibility: 'public' },
    ...(withHost ? [{ id: 'provider.application-host', kind: 'provider', interface: 'ApplicationHost', implementation: 'managed-application-host' }] : []),
  ],
}) as unknown as ApplicationGraph;
const endpoints = [
  { nodeId: 'runtime:http:server.api', origin: 'http://127.0.0.1:8080' },
  { nodeId: 'runtime:reactive:gateway.web', origin: 'http://127.0.0.1:30000' },
  { nodeId: 'runtime:http:provider.application-host', origin: 'http://127.0.0.1:3000' },
];

describe('the Local route map at Ready', () => {
  it('names each route\'s origin, method, path, required parameters and admission, through the application host', () => {
    const map = localApplicationRouteMap({ graph: graph(true), profile: 'local', endpoints });
    expect(map.origin).toBe('http://127.0.0.1:3000');
    const route = (name: string) => map.routes.find(candidate => candidate.name === name);
    expect(route('submit')).toEqual({ name: 'submit', method: 'POST', path: '/items/:itemId/submit', origin: 'http://127.0.0.1:3000', host: '127.0.0.1', port: 3000,
      parameters: [{ in: 'path', name: 'itemId' }, { in: 'header', name: 'idempotency-key' }, { in: 'body', name: 'input', encoding: 'json' }],
      admission: 'authenticated-command', node: 'server.api' });
    expect(route('list-items')).toMatchObject({ method: 'GET', origin: 'http://127.0.0.1:3000', admission: 'anonymous-query',
      parameters: [{ in: 'query', name: 'input', encoding: 'json' }], node: 'query.Item.list' });
    expect(route('my-items')).toMatchObject({ method: 'POST', admission: 'authenticated-query', parameters: [{ in: 'body', name: 'input', encoding: 'json' }] });
    expect(route('hook')).toMatchObject({ admission: 'webhook', origin: 'http://127.0.0.1:3000' });
    expect(route('open')).toMatchObject({ admission: 'anonymous-command' });
    // An internal route is served only by its own workload.
    expect(route('sweep')).toMatchObject({ admission: 'internal', origin: 'http://127.0.0.1:8080', port: 8080 });
    expect(map.workloads).toEqual([
      { role: 'http', node: 'server.api', origin: 'http://127.0.0.1:8080' },
      { role: 'reactive', node: 'gateway.web', origin: 'http://127.0.0.1:30000' },
      { role: 'http', node: 'provider.application-host', origin: 'http://127.0.0.1:3000' },
    ]);
    expect(formatLocalRouteMap(map)).toContain('  GET    http://127.0.0.1:3000/items  anonymous-query  needs ?input=');
  });

  it('asks for no ?input= when the query input schema accepts the empty object', () => {
    const map = localApplicationRouteMap({ graph: graph(true), profile: 'local', endpoints });
    const route = (name: string) => map.routes.find(candidate => candidate.name === name);
    expect(route('all-items')?.parameters).toEqual([]);
    expect(route('search-items')?.parameters).toEqual([{ in: 'query', name: 'input', encoding: 'json', optional: true }]);
    const lines = formatLocalRouteMap(map);
    expect(lines).toContain('  GET    http://127.0.0.1:3000/items/all  anonymous-query');
    expect(lines).toContain('  GET    http://127.0.0.1:3000/items/search  anonymous-query  optional ?input=');
  });

  it('without an application host, a route goes to its serving workload and a query alias to the public gateway', () => {
    const map = localApplicationRouteMap({ graph: graph(false), profile: 'local', endpoints: endpoints.slice(0, 2) });
    expect(map.origin).toBeUndefined();
    expect(map.routes.find(route => route.name === 'submit')?.origin).toBe('http://127.0.0.1:8080');
    expect(map.routes.find(route => route.name === 'list-items')?.origin).toBe('http://127.0.0.1:30000');
  });

  it('names one application URL when Ready, not every workload listener', () => {
    expect(localApplicationReadyLine(localApplicationRouteMap({ graph: graph(true), profile: 'local', endpoints })))
      .toBe('Local application ready at http://127.0.0.1:3000');
    // Without a host, public routes split between the server and the gateway; the internal sweep route is not counted.
    expect(localApplicationReadyLine(localApplicationRouteMap({ graph: graph(false), profile: 'local', endpoints: endpoints.slice(0, 2) })))
      .toBe('Local application ready. Its routes are served at http://127.0.0.1:8080, http://127.0.0.1:30000');
  });
});

describe('declarations archimancy dev does not run', () => {
  it('names infra(...) resources and reconciled models in one line, and nothing when every declaration runs', () => {
    const declared = {
      apiVersion: 'archimancy.appGraph/v1alpha1', kind: 'ApplicationGraph', metadata: { name: 'neutral' }, edges: [],
      nodes: [
        { id: 'typeKroResource.cache-config', kind: 'typeKroResource', name: 'cache-config' },
        { id: 'model.Team', kind: 'model', name: 'Team', runtime: {}, managed: { runtime: { nodeId: 'provider.operator-runtime' } } },
        { id: 'model.Note', kind: 'model', name: 'Note', runtime: {} },
      ],
    } as unknown as ApplicationGraph;
    expect(localDevelopmentUnrunNotice(declared)).toBe(
      'Not run by archimancy dev (cluster runtimes only): infra(...) resources cache-config; reconcile and finalize handlers of managed models Team.',
    );
    expect(localDevelopmentUnrunNotice(graph(true))).toBeUndefined();
  });
});
