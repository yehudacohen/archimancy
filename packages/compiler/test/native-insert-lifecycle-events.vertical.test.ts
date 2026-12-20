import { app, applicationGraphFor } from '@archimancy/archimancy';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import { nativeEditLifecycleEvents } from '../src/application-native-edit-lifecycle.js';

describe('nativeEditLifecycleEvents compiler contract for function-native insert/edit', () => {
  it('resolves created, updated, and deleted lifecycle events matching Model.on.create stream subscriptions', () => {
    const application = app('feed-created-lifecycle');
    const publications = pgTable('published_assets', {
      id: text('id').primaryKey(),
      title: text('title').notNull(),
    });
    const database = application.database.postgres('application', {
      schema: { publications },
    });
    const PublishedAsset = application.model(publications, {
      name: 'PublishedAsset',
      database,
    });
    PublishedAsset.on.create(async function onAssetCreated() {
      return undefined;
    });

    const graph = applicationGraphFor(application.composition);
    if (!graph) throw new Error('Expected compiled application graph.');
    const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
    const modelNode = graph.nodes.find(
      (node) => node.kind === 'model' && node.name === 'PublishedAsset',
    );
    if (modelNode?.kind !== 'model') {
      throw new Error('Expected PublishedAsset model node.');
    }

    // typecast: verifies the compiler-emitted lifecycle event map keys and identities.
    const lifecycle = nativeEditLifecycleEvents(nodes, modelNode, graph.edges) as Readonly<
      Record<string, { readonly id: string; readonly name: string; readonly version: string }>
    > | undefined;

    expect(lifecycle).toBeDefined();
    expect(lifecycle?.created).toMatchObject({
      id: 'models.PublishedAsset.created.v1',
      name: 'models.PublishedAsset.created',
      version: 'v1',
    });
    // Unconsumed lifecycle events are omitted from runtime emission while staying declared in the graph.
    expect(lifecycle?.updated).toBeUndefined();
    expect(lifecycle?.deleted).toBeUndefined();
    expect(graph.nodes.some((node) => node.kind === 'event' && node.contract.name === 'models.PublishedAsset.updated')).toBe(true);
    expect(graph.nodes.some((node) => node.kind === 'event' && node.contract.name === 'models.PublishedAsset.deleted')).toBe(true);

    // Confirm Model.on.create subscribes to the exact same models.PublishedAsset.created.v1 event contract.
    const createdEventNode = graph.nodes.find(
      (node) => node.kind === 'event' && node.contract.name === 'models.PublishedAsset.created',
    );
    const createProcessor = graph.nodes.find((node) => node.kind === 'streamProcessor');
    expect(createdEventNode?.kind).toBe('event');
    expect(createProcessor?.kind).toBe('streamProcessor');
    if (createdEventNode?.kind === 'event' && createProcessor?.kind === 'streamProcessor') {
      const sourceStream = graph.nodes.find(
        (node) => node.kind === 'stream' && node.id === createProcessor.source.nodeId,
      );
      expect(sourceStream?.kind).toBe('stream');
      if (sourceStream?.kind === 'stream') {
        expect(sourceStream.name).toBe('models.PublishedAsset.created');
        expect(sourceStream.version).toBe('v1');
      }
    }
  });
});
