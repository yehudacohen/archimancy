// typecast-file-boundary: the test seeds raw Alchemy state rows and neutral Kubernetes objects.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as Provider from 'alchemy/Provider';
import { type Resource as AlchemyResource, Resource } from 'alchemy/Resource';
import { Stack } from 'alchemy/Stack';
import { Stage } from 'alchemy/Stage';
import * as ConfigProvider from 'effect/ConfigProvider';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { guardProductDataDelete } from '../src/product-data-delete-guard.js';
import { runApplicationAlchemyEffect } from '../src/runtime.js';
import { applicationAlchemyState, applicationAlchemyStateService } from '../src/state.js';
import { typeKroInterruptedCreateRead } from '../src/typekro-interrupted-create-read.js';

vi.mock('alchemy/AlchemyContext', async (importOriginal) => {
  const actual = await importOriginal<typeof import('alchemy/AlchemyContext')>();
  // static-import-exception: Vitest hoists this factory before ordinary imports; load Layer here to avoid an uninitialized namespace.
  const layer = await import('effect/Layer');
  return { ...actual, AlchemyContextLive: layer.succeed(actual.AlchemyContext, { dotAlchemy: 'inert-data-delete', dev: false, adopt: false }) };
});
vi.mock('alchemy/Util/ConfigProvider', () => ({
  loadConfigProvider: () => { throw new Error('Ambient configuration must not be loaded'); },
}));

const cluster = (name = 'database') => ({
  method: 'delete' as const,
  resource: { apiVersion: 'example.test/v1', kind: 'Cluster', metadata: { name, namespace: 'tenant' } },
});

describe('product data delete guard', () => {
  test('an object the cluster proves absent is skipped, so Alchemy forgets it', async () => {
    const read = vi.fn(async () => undefined);
    await expect(guardProductDataDelete(cluster(), read)).resolves.toEqual({ skip: 'already-absent' });
    expect(read).toHaveBeenCalledWith({ apiVersion: 'example.test/v1', kind: 'Cluster', name: 'database', namespace: 'tenant' });
  });

  test('an existing object is still refused', async () => {
    await expect(guardProductDataDelete(cluster(), async () => ({ metadata: { uid: 'live' } })))
      .rejects.toThrow('PRODUCT_DATA_DELETE_REFUSED: product deploy cannot delete Cluster.');
  });

  test('a Database object is removable only when it is absent, applied and retaining: nothing it removes drops data', async () => {
    const database = (spec: object, status: object, generation = 3) => ({ metadata: { generation }, spec: { ensure: 'absent', databaseReclaimPolicy: 'retain', ...spec }, status: { applied: true, observedGeneration: generation, ...status } });
    const remove = (live: unknown) => guardProductDataDelete({ method: 'delete', resource: { apiVersion: 'example.test/v1', kind: 'Database', metadata: { name: 'tenant', namespace: 'platform' } } }, async () => live);
    await expect(remove(database({}, {}))).resolves.toBeUndefined();
    for (const unsafe of [
      database({ ensure: 'present' }, {}),
      database({}, { applied: false }),
      database({}, { applied: undefined }),
      database({ databaseReclaimPolicy: 'delete' }, {}),
      database({ databaseReclaimPolicy: undefined }, {}),
      database({}, { observedGeneration: 2 }),
      { metadata: { generation: 3 }, spec: { ensure: 'absent', databaseReclaimPolicy: 'retain' } },
      { metadata: { uid: 'live' } },
    ]) await expect(remove(unsafe)).rejects.toThrow('PRODUCT_DATA_DELETE_REFUSED: product deploy cannot delete Database.');
    // An already-deleted object is skipped, and no other kind gains the exception.
    await expect(remove(undefined)).resolves.toEqual({ skip: 'already-absent' });
    await expect(guardProductDataDelete({ ...cluster(), method: 'delete' }, async () => database({}, {}))).rejects.toThrow('cannot delete Cluster');
  });

  test('a failed read or no cluster connection is refused, never skipped', async () => {
    await expect(guardProductDataDelete(cluster(), async () => { throw new Error('timeout'); })).rejects.toThrow('timeout');
    await expect(guardProductDataDelete(cluster(), undefined)).rejects.toThrow('PRODUCT_DATA_DELETE_REFUSED');
  });

  test('an unclassified kind is refused without a read, and other kinds and methods pass through', async () => {
    const read = vi.fn(async () => undefined);
    await expect(guardProductDataDelete({ method: 'delete', resource: { metadata: { name: 'x' } } } as never, read))
      .rejects.toThrow('an unclassified resource');
    expect(read).not.toHaveBeenCalled();
    await expect(guardProductDataDelete({ method: 'delete', resource: { apiVersion: 'v1', kind: 'ConfigMap', metadata: { name: 'x' } } }, read))
      .resolves.toBeUndefined();
    await expect(guardProductDataDelete({ ...cluster(), method: 'patch' }, read)).resolves.toBeUndefined();
    expect(read).not.toHaveBeenCalled();
  });
});

type Thing = AlchemyResource<'Test.Thing', { readonly name: string }, { readonly name: string }>;
const Thing = Resource<Thing>('Test.Thing');
const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
const stackName = 'interrupted-kube-create';
const stage = 'test';

async function readOf(options: { readonly status: 'creating' | 'created' | 'none'; readonly instanceId?: string; readonly live: unknown }) {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-kube-read-'));
  roots.push(root);
  const state = applicationAlchemyState({ root });
  const service = applicationAlchemyStateService({ root });
  if (options.status !== 'none') {
    await Effect.runPromise(service.set({ stack: stackName, stage, fqn: 'consumer', value: {
      resourceType: 'Test.Thing', namespace: undefined, fqn: 'consumer', logicalId: 'consumer', instanceId: 'instance-1', providerVersion: 1,
      status: options.status, downstream: [], bindings: [], props: {}, removalPolicy: 'destroy',
      ...(options.status === 'created' ? { attr: { name: 'x' } } : {}),
    } as never }));
  }
  const readLive = vi.fn(async () => options.live);
  const read = typeKroInterruptedCreateRead(readLive);
  const olds = { namespace: 'tenant', resource: { apiVersion: 'example.test/v1', kind: 'Consumer', metadata: { name: 'commands' } } };
  const providers = Provider.succeed(Thing, { version: 1, list: () => Effect.succeed([]), reconcile: ({ news }) => Effect.succeed({ name: news.name }), delete: () => Effect.void });
  const run = (input: { readonly instanceId: string; readonly olds: unknown }, liveRead = read) => runApplicationAlchemyEffect(Effect.gen(function* () {
    const compiled = yield* Stack(stackName, { providers: Layer.mergeAll(providers), state } as never, Effect.gen(function* () {
      yield* Thing('consumer', { name: 'x' });
    }) as never);
    return yield* (liveRead({ fqn: 'consumer', ...input }) as Effect.Effect<unknown, unknown, never>).pipe(
      Effect.provide(Layer.succeedContext((compiled as unknown as { services: never }).services)));
  }).pipe(Effect.provideService(Stage, stage)) as never, { state, configuration: ConfigProvider.fromUnknown({}) });
  return { run, readLive, olds };
}

describe('Kubernetes resource recovery of an interrupted create', () => {
  test('a live object is recovered by its declared identity so Alchemy can delete it', async () => {
    const { run, readLive, olds } = await readOf({ status: 'creating', live: { metadata: { uid: 'u1' } } });
    expect(await run({ instanceId: 'instance-1', olds })).toEqual({
      resource: olds.resource, namespace: 'tenant', deployedResource: { metadata: { uid: 'u1' } },
    });
    expect(readLive).toHaveBeenCalledWith({ apiVersion: 'example.test/v1', kind: 'Consumer', name: 'commands', namespace: 'tenant' });
  });

  test('an object the cluster proves absent recovers nothing', async () => {
    const { run, olds } = await readOf({ status: 'creating', live: undefined });
    expect(await run({ instanceId: 'instance-1', olds })).toBeUndefined();
  });

  test('adoption of a resource with no record, or a different instance, never reads the cluster', async () => {
    const none = await readOf({ status: 'none', live: {} });
    expect(await none.run({ instanceId: 'fresh', olds: none.olds })).toBeUndefined();
    const other = await readOf({ status: 'creating', live: {} });
    expect(await other.run({ instanceId: 'instance-2', olds: other.olds })).toBeUndefined();
    const created = await readOf({ status: 'created', live: {} });
    expect(await created.run({ instanceId: 'instance-1', olds: created.olds })).toBeUndefined();
    for (const { readLive } of [none, other, created]) expect(readLive).not.toHaveBeenCalled();
  });

  test('no cluster connection or an unreadable cluster fails loudly instead of forgetting the object', async () => {
    const { run, olds } = await readOf({ status: 'creating', live: {} });
    await expect(run({ instanceId: 'instance-1', olds }, typeKroInterruptedCreateRead(undefined))).rejects.toThrow('KRO_INTERRUPTED_CREATE_UNREADABLE');
    const failing = typeKroInterruptedCreateRead(async () => { throw new Error('timeout'); });
    await expect(run({ instanceId: 'instance-1', olds }, failing)).rejects.toThrow('timeout');
    await expect(run({ instanceId: 'instance-1', olds: {} })).rejects.toThrow('KRO_INTERRUPTED_CREATE_IDENTITY_UNKNOWN');
  });
});
