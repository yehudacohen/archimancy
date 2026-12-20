import { expect, it, vi } from 'vitest';
import { app, applicationGraphFor } from '../src/index.js';
import type { ApplicationServerRoute } from '../src/application.js';
import { createRouteRecorder, serializeApplicationServerRoutes } from '../src/application-server-routing.js';

const location = vi.hoisted(() => ({ file: '/neutral/routes.ts', line: 1, column: 1 }));
vi.mock('../src/application-route-source.js', async importOriginal => {
  const original = await importOriginal<typeof import('../src/application-route-source.js')>();
  // Labelled extraction seam; real app/server graph and bundle serializers run.
  return { ...original, extractApplicationRouteHandlerSource: () => ({ source: 'async () => ({ ready: true })', location: { ...location } }) };
});

function graph(file: string) {
  location.file = file;
  const application = app('neutral-legacy-server');
  application.server('web', {}, server => { server.get('/ready', async () => ({ ready: true })); });
  const value = applicationGraphFor(application.composition);
  if (!value) throw new Error('Missing actual server graph');
  return value;
}

it('keeps a second node kind independent of direct/isolated scratch provenance', () => {
  const first = graph('/neutral/.archimancy-tmp/isolated-discovery-one/discovery-one/entrypoint.mjs?first');
  const second = graph('/neutral/.archimancy-tmp/discovery-two/entrypoint.mjs?second');
  expect(first).toEqual(second);
  expect(JSON.stringify(first)).not.toContain('.archimancy-tmp');
  expect(first.nodes.some(node => node.kind === 'server')).toBe(true);
});

it('filters emitted legacy route provenance while keeping original extraction metadata for analysis', () => {
  location.file = '/neutral/.archimancy-tmp/discovery-one/entrypoint.mjs';
  const routes: ApplicationServerRoute[] = [];
  createRouteRecorder('web', routes).get('/ready', async () => ({ ready: true }));
  expect(routes[0]?.handlerSourceLocation?.file).toBe(location.file);
  const [serialized] = serializeApplicationServerRoutes(routes, new Set(), new Set());
  expect(serialized?.handlerSourceLocation).toBeUndefined();
  expect(serialized?.handlerSource).toContain('ready');
  expect(routes[0]?.handlerSourceLocation?.file).toBe(location.file);
});

it('preserves authored provenance and explicit helper resolution before returning the durable route', () => {
  location.file = '/neutral/packages/module/routes.ts';
  const routes: ApplicationServerRoute[] = [];
  createRouteRecorder('web', routes).get('/ready', async () => ({ ready: true }));
  const [serialized] = serializeApplicationServerRoutes(routes.map(route => ({ ...route,
    handlerSource: '() => helper()', handlerDependencySource: 'const helper = () => ({ ready: true });',
    handlerDependencyResolveDir: '/neutral/packages/module' })), new Set(['helper']), new Set());
  expect(serialized?.handlerSourceLocation?.file).toBe(location.file);
  expect(serialized?.handlerDependencyResolveDir).toBe('/neutral/packages/module');
  expect(serialized?.handlerDependencySource).toContain('helper');
  expect(JSON.stringify(graph(location.file))).toContain(location.file);
});
