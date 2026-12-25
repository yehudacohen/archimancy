// typecast-file-boundary: Negative validation tests deliberately erase overload types to assert fail-closed runtime rejection of write/sign object operations.
import {
  app,
  applicationGraphFor,
  ObjectStorage,
  type ApplicationReadOnlyObjectStores,
} from '@archimancy/archimancy';
import type { ApplicationGatewayNode, ApplicationQueryNode } from '@archimancy/core';
import { type } from 'arktype';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import { normalizeApplicationReadOnlyObjectStores } from '../src/application-queries.js';

const items = pgTable('items', {
  id: text('id').primaryKey(),
  label: text('label').notNull(),
});

function createFixtureApp(name: string) {
  const application = app(name);
  application.provide(
    ObjectStorage,
    ObjectStorage.s3({
      bucket: 'example-semantic-values',
      region: 'us-east-1',
      endpoint: 'https://objects.example.test',
      ownership: 'external',
      credentialsSecret: {
        apiVersion: 'v1',
        kind: 'Secret',
        name: 'example-objects',
        namespace: 'example-app',
      },
      accessKeyIdKey: 'ACCESS_KEY',
      secretAccessKeyKey: 'SECRET_KEY',
    }),
  );
  const database = application.database.postgres('example', { schema: { items } });
  const item = application.model(items, { name: 'Item', database });
  const semanticValues = application.objectStore('semantic-values', {
    mode: 'immutable',
    maxObjectBytes: 64 * 1024,
    contentTypes: ['application/json'],
  });
  return { application, database, item, semanticValues };
}

describe('read-only objects on queries, views, and gateways', () => {
  it('accepts get and head bindings on queries and records reads edges', () => {
    const { application, database, item, semanticValues } = createFixtureApp('readonly-query-objects');
    const objects: ApplicationReadOnlyObjectStores = {
      semanticValues: semanticValues.allow('get', 'head'),
    };
    application.query('provenance.batch.v1', {
      input: type({ keys: 'string[]' }),
      output: type({ found: 'number' }),
      database,
      reads: [item],
      objects,
      authorize: () => true,
      run: async ({ input, objects: stores }) => {
        expect(stores).toBeDefined();
        return { found: input.keys.length };
      },
    });
    const graph = applicationGraphFor(application);
    if (!graph) throw new Error('Expected compiled application graph.');
    const queryNode = graph.nodes.find(
      (node): node is ApplicationQueryNode =>
        node.kind === 'query' && node.id === 'query.provenance.batch.v1',
    );
    const storeNode = graph.nodes.find((node) => node.kind === 'objectStore');
    expect(storeNode).toBeDefined();
    const storeId = storeNode?.id ?? '';
    expect(queryNode?.objectStores).toEqual([
      {
        name: 'semanticValues',
        store: { nodeId: storeId },
        operations: ['get', 'head'],
      },
    ]);
    expect(graph.edges).toContainEqual({
      from: { nodeId: 'query.provenance.batch.v1' },
      to: { nodeId: storeId },
      relationship: 'reads',
    });
  });

  it('accepts read-only objects on gateways and records reads edges', () => {
    const { application, database, item, semanticValues } = createFixtureApp('readonly-gateway-objects');
    const query = application.query('provenance.read.v1', {
      input: type({ key: 'string' }),
      output: type({ ok: 'boolean' }),
      database,
      reads: [item],
      authorize: () => true,
      run: async () => ({ ok: true }),
    });
    application.gateway('queries', {
      queries: [query],
      objects: {
        semanticValues: semanticValues.allow('get'),
      },
    });
    const graph = applicationGraphFor(application);
    if (!graph) throw new Error('Expected compiled application graph.');
    const gatewayNode = graph.nodes.find(
      (node): node is ApplicationGatewayNode => node.kind === 'gateway',
    );
    const storeNode = graph.nodes.find((node) => node.kind === 'objectStore');
    expect(gatewayNode).toBeDefined();
    expect(storeNode).toBeDefined();
    const gatewayId = gatewayNode?.id ?? '';
    const storeId = storeNode?.id ?? '';
    expect(gatewayNode?.objectStores).toEqual([
      {
        name: 'semanticValues',
        store: { nodeId: storeId },
        operations: ['get'],
      },
    ]);
    expect(graph.edges).toContainEqual({
      from: { nodeId: gatewayId },
      to: { nodeId: storeId },
      relationship: 'reads',
    });
  });

  it('fails closed on write/sign operations and raw store bindings', () => {
    const { application, database, item, semanticValues } = createFixtureApp('readonly-objects-reject');
    const graph = applicationGraphFor(application);
    if (!graph) throw new Error('Expected compiled application graph.');
    const fakeState = { graphNodes: [...graph.nodes] } as never;

    for (const forbidden of [
      semanticValues.allow('put'),
      semanticValues.allow('delete'),
      semanticValues.allow('get', 'put'),
      {
        kind: 'applicationTaskObjectStore',
        store: { name: 'semantic-values' },
        operations: ['signUpload'],
      },
      {
        kind: 'applicationTaskObjectStore',
        store: { name: 'semantic-values' },
        operations: ['signDownload'],
      },
    ]) {
      expect(() =>
        normalizeApplicationReadOnlyObjectStores(
          fakeState,
          { semanticValues: forbidden },
          'test query',
        ),
      ).toThrow(/QUERY_OBJECT_STORE_WRITE_FORBIDDEN/u);
    }

    expect(() =>
      normalizeApplicationReadOnlyObjectStores(
        fakeState,
        { semanticValues },
        'test query',
      ),
    ).toThrow(/QUERY_OBJECT_STORE_BINDING_INVALID/u);

    expect(() =>
      application.query('bad.write.v1', {
        input: type({ key: 'string' }),
        output: type({ ok: 'boolean' }),
        database,
        reads: [item],
        objects: { semanticValues: semanticValues.allow('put') } as never,
        authorize: () => true,
        run: async () => ({ ok: true }),
      }),
    ).toThrow(/QUERY_OBJECT_STORE_WRITE_FORBIDDEN/u);
  });
});
