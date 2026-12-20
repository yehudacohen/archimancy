import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, applicationGraphFor, IdentityProvider } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { afterEach, describe, expect, it } from 'vitest';
import { emitGeneratedApplicationReactive } from '../src/application-reactive/index.js';

const compilerTestEntrypoint = fileURLToPath(import.meta.url);

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe('queryGateway workingSetMiB sizing', () => {
  it('forwards explicit gateway deployment.workingSetMiB into Deployment resources and NODE_OPTIONS heap ceiling', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'archimancy-gateway-workingset-'));
    directories.push(directory);
    await mkdir(join(directory, 'migrations'));
    await writeFile(join(directory, 'migrations', '0000_init.sql'), '-- fixture\n');
    const application = app('gateway-sizing', { namespace: 'gateway-sizing' });
    application.provide(IdentityProvider, IdentityProvider.deterministic({
      mode: 'starter', application: 'gateway-sizing', subject: 'member', audience: ['gateway-sizing'],
      catalogRevision: 'catalog-v1', authorityRevision: 'authority-v1',
    }));
    const items = pgTable('sizing_items', { id: text('id').primaryKey() });
    const database = application.database.postgres('application', {
      schema: { items }, migrations: { path: join(directory, 'migrations') },
    });
    const Item = application.model(items, { name: 'SizingItem', database });
    const listItems = Item.query({
      database,
      input: type({}),
      output: Item.schema.select.array(),
      authorize: () => true,
    }, function listSizingItems(_input, context) {
      return context.select(Item).orderBy((item) => item.id.asc());
    });
    application.gateway('sized', {
      queries: [listItems],
      deployment: {
        namespace: 'gateway-sizing',
        cursorSecret: { name: 'gateway-sizing-cursor', key: 'key' },
        workingSetMiB: 512,
      },
    });
    application.gateway('baseline', {
      queries: [listItems],
      deployment: {
        namespace: 'gateway-sizing',
        cursorSecret: { name: 'gateway-sizing-cursor', key: 'key' },
      },
    });

    const graph = applicationGraphFor(application);
    if (!graph) throw new Error('Expected application graph.');
    const artifacts = await emitGeneratedApplicationReactive({
      graph,
      outDir: join(directory, 'reactive'),
      entrypoint: compilerTestEntrypoint,
      executionTarget: 'kubernetes',
    });
    const sized = artifacts.find((artifact) => artifact.name === 'gateway-sizing-sized');
    const baseline = artifacts.find((artifact) => artifact.name === 'gateway-sizing-baseline');
    expect(sized).toBeDefined();
    expect(baseline).toBeDefined();
    const sizedJson = JSON.stringify(sized?.resources ?? []);
    const baselineJson = JSON.stringify(baseline?.resources ?? []);
    expect(sizedJson).toContain('"memory":"512Mi"');
    expect(sizedJson).toContain('"memory":"1024Mi"');
    expect(sizedJson).toContain('--max-old-space-size=768');
    expect(baselineJson).toContain('"memory":"256Mi"');
    expect(baselineJson).toContain('"memory":"512Mi"');
    expect(baselineJson).toContain('--max-old-space-size=384');
  }, 120_000);

  it('coalesces multiple application.http servers into one lightweight http-query-receiver Deployment without cloning server workingSetMiB', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'archimancy-http-receiver-workingset-'));
    directories.push(directory);
    await mkdir(join(directory, 'migrations'));
    await writeFile(join(directory, 'migrations', '0000_init.sql'), '-- fixture\n');
    const application = app('http-receiver-sizing', { namespace: 'http-receiver-sizing' });
    application.provide(IdentityProvider, IdentityProvider.deterministic({
      mode: 'starter', application: 'http-receiver-sizing', subject: 'member', audience: ['http-receiver-sizing'],
      catalogRevision: 'catalog-v1', authorityRevision: 'authority-v1',
    }));
    const items = pgTable('receiver_sizing_items', { id: text('id').primaryKey() });
    const database = application.database.postgres('application', {
      schema: { items }, migrations: { path: join(directory, 'migrations') },
    });
    const Item = application.model(items, { name: 'ReceiverSizingItem', database });
    const listSizedItems = Item.query({
      database,
      input: type({}),
      output: Item.schema.select.array(),
      authorize: () => true,
    }, function listReceiverSizedItems(_input, context) {
      return context.select(Item).orderBy((item) => item.id.asc());
    });
    const listBaselineItems = Item.query({
      database,
      input: type({}),
      output: Item.schema.select.array(),
      authorize: () => true,
    }, function listReceiverBaselineItems(_input, context) {
      return context.select(Item).orderBy((item) => item.id.asc());
    });

    application.http('api', { workingSetMiB: 512, replicas: 2 }).get('list', '/items', listSizedItems);
    application.http('baseline').get('list', '/baseline', listBaselineItems);

    const graph = applicationGraphFor(application);
    if (!graph) throw new Error('Expected application graph.');
    const inferredReceivers = graph.nodes.filter(
      (node) => node.kind === 'gateway' && node.inference === 'http-query-dependencies',
    );
    expect(inferredReceivers).toHaveLength(1);
    const receiverNode = inferredReceivers[0];
    expect(receiverNode).toMatchObject({
      id: 'gateway.http-query-receiver',
      kind: 'gateway',
      visibility: 'internal',
    });
    if (receiverNode?.kind === 'gateway') {
      expect(receiverNode.deployment?.workingSetMiB).toBeUndefined();
      expect(receiverNode.deployment?.replicas).toBe(1);
    }

    const artifacts = await emitGeneratedApplicationReactive({
      graph,
      outDir: join(directory, 'reactive'),
      entrypoint: compilerTestEntrypoint,
      executionTarget: 'kubernetes',
    });
    const receiverArtifacts = artifacts.filter((artifact) => artifact.kind === 'queryGateway');
    expect(receiverArtifacts).toHaveLength(1);
    const coalescedReceiver = receiverArtifacts[0];
    expect(coalescedReceiver?.nodeId).toBe('gateway.http-query-receiver');

    const receiverDeployment = coalescedReceiver?.resources.find((resource) => resource.kind === 'Deployment');
    const receiverJson = JSON.stringify(receiverDeployment ?? {});
    expect(receiverJson).toContain('"memory":"256Mi"');
    expect(receiverJson).toContain('"memory":"512Mi"');
    expect(receiverJson).toContain('--max-old-space-size=384');
    expect(receiverJson).not.toContain('"memory":"1024Mi"');
    expect(receiverJson).not.toContain('--max-old-space-size=768');
  }, 120_000);
});
