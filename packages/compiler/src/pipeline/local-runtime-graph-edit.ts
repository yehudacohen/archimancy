import type { ApplicationGraph, ApplicationGraphNode, ApplicationHandlerDependencies, ApplicationSerializedCallbackContract } from '@archimancy/core';
import { digestLocalRuntimeValue } from './local-runtime-value-digest.js';

function splitDependencies(dependencies: ApplicationHandlerDependencies | undefined) {
  if (!dependencies) return { shape: undefined, body: undefined };
  // The preparation key hashes the entire declaration file. Discovery
  // re-proves it independently, including callbacks outside this worker.
  const { source, analysisSource, preparationKey: _preparation, ...shape } = dependencies;
  return { shape, body: [source, analysisSource ?? null] };
}

function splitCallback(callback: ApplicationSerializedCallbackContract | undefined) {
  if (!callback) return { shape: undefined, body: undefined };
  const { source, dependencies, location: _location, ...rest } = callback;
  const split = splitDependencies(dependencies);
  return { shape: { ...rest, ...(split.shape ? { dependencies: split.shape } : {}) }, body: [source, split.body ?? null] };
}

/** Describe the editable bytes of each typed callback while preserving its
 * bindings, validation, operation rules and authority in the structural shape. */
function splitNode(node: ApplicationGraphNode): { shape: unknown; body?: unknown } {
  if (node.kind === 'commandHandler') {
    const { handlerSource, handlerCallback, beforeCommit, initializeCallback, sourceLocation: _location, ...rest } = node;
    const callback = splitCallback(beforeCommit);
    const handlerCb = splitCallback(handlerCallback);
    const initCb = splitCallback(initializeCallback);
    return {
      shape: {
        ...rest,
        ...(callback.shape ? { beforeCommit: callback.shape } : {}),
        ...(handlerCb.shape ? { handlerCallback: handlerCb.shape } : {}),
        ...(initCb.shape ? { initializeCallback: initCb.shape } : {}),
      },
      body: [handlerSource, callback.body ?? null, handlerCb.body ?? null, initCb.body ?? null],
    };
  }
  if (node.kind === 'server') {
    const { routes, sourceLocation: _location, ...rest } = node;
    const bodies: unknown[] = [];
    // A route's source position is diagnostic, like the node's.
    const structuralRoutes = routes.map(({ functionNative, sourceLocation: _routeLocation, ...route }) => {
      if (!functionNative) return route;
      const { handler, ...shape } = functionNative;
      const callback = splitCallback(handler);
      bodies.push(callback.body ?? null);
      return { ...route, functionNative: { ...shape, handler: callback.shape } };
    });
    return { shape: { ...rest, routes: structuralRoutes }, body: bodies };
  }
  if (node.kind === 'job') {
    const { handlerSource, handlerDependencies, queryBatch, sourceLocation: _location, ...rest } = node;
    const handler = splitDependencies(handlerDependencies);
    if (!queryBatch) return { shape: { ...rest, handlerDependencies: handler.shape }, body: [handlerSource, handler.body ?? null] };
    const { handlerSource: batchSource, handlerDependencies: batchDependencies, handlerLocation: _batchLocation, ...batch } = queryBatch;
    const callback = splitDependencies(batchDependencies);
    return { shape: { ...rest, handlerDependencies: handler.shape, queryBatch: { ...batch, handlerDependencies: callback.shape } },
      body: [handlerSource, handler.body ?? null, batchSource, callback.body ?? null] };
  }
  if (node.kind === 'feed') {
    const { key, entity, version, fetch, handler, resyncPage, resyncComplete, resyncRetire, pageState, pageComplete, sourceLocation: _location, ...rest } = node;
    // entity and version join the parts only when declared, so a feed without them keeps the parts it had.
    const parts = Object.entries({ key, ...(entity && version ? { entity, version } : {}), fetch, handler, resyncPage, resyncComplete, resyncRetire, pageState, pageComplete })
      .map(([name, callback]) => ({ name, ...splitCallback(callback) }));
    return { shape: { ...rest, ...Object.fromEntries(parts.map(part => [part.name, part.shape])) },
      body: parts.map(part => part.body ?? null) };
  }
  if (node.kind === 'lakehousePublication') {
    const { transform, partition, sourceLocation: _location, ...rest } = node;
    const transformParts = splitCallback(transform), partitionParts = splitCallback(partition);
    return { shape: { ...rest, transform: transformParts.shape, partition: partitionParts.shape },
      body: [transformParts.body, partitionParts.body ?? null] };
  }
  if (node.kind === 'query' || node.kind === 'taskHandler' || node.kind === 'workflowHandler'
    || node.kind === 'streamProcessor' || node.kind === 'projection' || node.kind === 'aiAgent') {
    // Local source positions are diagnostic. A captured binding changing its
    // declaration, resolver root or authority remains part of the shape.
    const { handlerSource, handlerDependencies, sourceLocation: _location, ...rest } = node;
    const shape: Record<string, unknown> = { ...rest };
    delete shape.handlerLocation;
    const handler = splitDependencies(handlerDependencies);
    return { shape: { ...shape, handlerDependencies: handler.shape }, body: [handlerSource, handler.body ?? null] };
  }
  const { sourceLocation: _location, ...shape } = node;
  return { shape };
}

export function localRuntimeGraphEditIdentity(graph: ApplicationGraph) {
  const { nodes, metadata, foundation, ...rest } = graph;
  const { sourceLocation: _location, ...application } = metadata;
  const descriptors = nodes.map(node => ({ id: node.id, ...splitNode(node) }));
  const byNode = new Map(descriptors.filter(row => row.body !== undefined).map(row => [row.id, digestLocalRuntimeValue(row.body)]));
  const structural = { ...rest, metadata: application, nodes: descriptors.map(({ shape }) => shape),
    ...(foundation ? { foundation: { ...foundation, provenance: foundation.provenance.map(({ location: _position, ...row }) => row) } } : {}) };
  return { structure: digestLocalRuntimeValue(structural), byNode };
}
