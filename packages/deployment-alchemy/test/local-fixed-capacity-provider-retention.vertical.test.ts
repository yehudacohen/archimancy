import { mkdtemp, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { AlchemyContext } from 'alchemy/AlchemyContext';
import { ArtifactStore, createArtifactStore } from 'alchemy/Artifacts';
import type { ProviderService } from 'alchemy/Provider';
import { Stack } from 'alchemy/Stack';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ApplicationLocalFixedCapacityImage, applicationLocalFixedCapacityProviders, type Image } from '../src/local-fixed-capacity-resources.js';
import { applicationLocalFixedCapacityIdentityStore } from '../src/local-fixed-capacity-identity-store.js';
import type { FixedBackingAllocation, FixedBackingIdentity, fixedBackingCustody } from '../src/local-fixed-capacity-custody.js';
import { acquireApplicationAlchemyOperationalLease } from '../src/operational-lease.js';
import { applicationAlchemyOperationalIdentity } from '../src/operational-identity.js';
import { applicationAlchemyOperationalStateService } from '../src/operational-state.js';

// Only native disk custody is mocked. The production provider layer, SQLite
// identity store, lease takeover and Alchemy resource-state tombstone are real.
const native = vi.hoisted(() => ({ factory: vi.fn() }));
vi.mock('../src/local-fixed-capacity-custody.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/local-fixed-capacity-custody.js')>();
  return { ...actual, fixedBackingCustody: native.factory };
});
beforeEach(() => native.factory.mockReset());
afterEach(() => native.factory.mockReset());

const operation = applicationAlchemyOperationalIdentity({ application: 'neutral-provider-retention', name: 'same-operation' });
const fqn = 'neutral::events.backing-image';
type Lease = Awaited<ReturnType<typeof acquireApplicationAlchemyOperationalLease>>;

function declared(root: string, deletion: 'retain' | 'delete' = 'retain') {
  const allocation: FixedBackingAllocation = { bindingId: 'neutral-events', imagePath: join(root, 'owned', 'data.sparseimage'),
    mountPath: join(root, 'owned', 'mount'), capacityBytes: 1_073_741_824, deletion };
  const image: FixedBackingIdentity = { ...allocation, directoryIdentity: '11:12', fileIdentity: '11:13',
    imageUUID: '12345678-1234-1234-1234-123456789ABC' };
  return { allocation, image };
}
function physical(allocation: FixedBackingAllocation, image: FixedBackingIdentity) {
  let exists = true;
  const freshImage = vi.fn(async () => ({ identity: image }));
  const retainedImage = vi.fn(async (_props: FixedBackingAllocation, expected: FixedBackingIdentity) => {
    if (!exists) throw new Error('inert-retained-image-missing');
    expect(expected).toEqual(image);
    return { identity: Object.freeze({ ...expected }) };
  });
  const destroyDetached = vi.fn(async () => { exists = false; });
  const mount = vi.fn(async () => { throw new Error('Image wiring must not mount a disk'); });
  const detach = vi.fn(async () => { throw new Error('Image wiring must not detach a disk'); });
  const custody: ReturnType<typeof fixedBackingCustody> = {
    allocation: Object.freeze({ ...allocation }), freshImage, retainedImage, destroyDetached, mount, detach,
    assertFreshAbsent: async () => { if (exists) throw new Error('inert-present-image-not-fresh'); },
    assertMounted: async () => { throw new Error('Image wiring has no mount capability'); },
    observeDetached: async () => { throw new Error('Image wiring has no detached mount capability'); },
    remountDetached: async () => { throw new Error('Image wiring has no mount capability'); },
  };
  return { custody, freshImage, retainedImage, destroyDetached, mount };
}

function providerProgram<T>(lease: Lease, allocation: FixedBackingAllocation,
  use: (provider: ProviderService<Image>) => Effect.Effect<T, unknown>, assertExecutionCurrent?: () => Promise<void>) {
  const configured = applicationLocalFixedCapacityProviders({
    allocations: [{ allocation, privateCustodyKey: Buffer.alloc(32, 7) }], lease, ...(assertExecutionCurrent ? { assertExecutionCurrent } : {}),
    commandScope: { assertCurrent: () => lease.assertCurrent(), signal: new AbortController().signal },
  });
  return Effect.gen(function* () {
    const provider = yield* ApplicationLocalFixedCapacityImage.Provider;
    return yield* use(provider);
  }).pipe(
    Effect.provide(configured.providers),
    Effect.provideService(Stack, { name: operation.key, stage: 'resources', resources: {}, bindings: {}, actions: {} }),
    Effect.provideService(ArtifactStore, createArtifactStore()),
    Effect.provideService(AlchemyContext, { dotAlchemy: join(allocation.mountPath, 'inert-alchemy'), dev: false, adopt: false }),
    Effect.scoped,
  );
}
function reconcile(provider: ProviderService<Image>, allocation: FixedBackingAllocation) {
  return provider.reconcile({ id: 'events.backing-image', fqn, instanceId: 'original-instance',
    news: allocation, olds: undefined, output: undefined,
    // typecast: production Image callbacks do not consume a CLI progress session.
    session: {} as Parameters<typeof provider.reconcile>[0]['session'], bindings: [] });
}
async function tombstoneAlchemyImage(lease: Lease, allocation: FixedBackingAllocation, image: FixedBackingIdentity) {
  const state = applicationAlchemyOperationalStateService(lease);
  await Effect.runPromise(state.set({ stack: operation.key, stage: 'resources', fqn,
    value: { kind: 'resource', resourceType: ApplicationLocalFixedCapacityImage.Type, namespace: undefined,
      fqn, logicalId: 'events.backing-image', instanceId: 'original-instance', providerVersion: 1,
      status: 'created', downstream: [], bindings: [], props: allocation,
      attr: { imageIdentity: image }, removalPolicy: 'retain' } }));
  await Effect.runPromise(state.delete({ stack: operation.key, stage: 'resources', fqn }));
  expect(await Effect.runPromise(state.get({ stack: operation.key, stage: 'resources', fqn }))).toBeUndefined();
}

it('real Image.reconcile uses durable expected custody after a genuine Alchemy tombstone and a new lease epoch', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-provider-retained-'));
  const { allocation, image } = declared(root);
  const first = await acquireApplicationAlchemyOperationalLease(root, operation, { owner: 'first-api' });
  try {
    const initial = physical(allocation, image); native.factory.mockReturnValueOnce(initial.custody);
    const output = await Effect.runPromise(providerProgram(first, allocation, service => reconcile(service, allocation)));
    expect(output.imageIdentity).toEqual(image); expect(initial.freshImage).toHaveBeenCalledTimes(1);
    await tombstoneAlchemyImage(first, allocation, image);
    await first.release();
    const second = await acquireApplicationAlchemyOperationalLease(root, operation, { owner: 'second-api' });
    try {
      const retained = physical(allocation, image);
      retained.freshImage.mockImplementation(async () => { throw new Error('Retained provider must not take fresh path'); });
      native.factory.mockReturnValueOnce(retained.custody);
      const restored = await Effect.runPromise(providerProgram(second, allocation, service => reconcile(service, allocation)));
      expect(restored.imageIdentity).toEqual(image);
      expect(retained.retainedImage).toHaveBeenCalledExactlyOnceWith(allocation, image);
      expect(retained.freshImage).not.toHaveBeenCalled(); expect(retained.mount).not.toHaveBeenCalled();
      expect(await applicationLocalFixedCapacityIdentityStore(second).read(allocation)).toEqual(image);
    } finally { await second.release(); }
  } finally { await first.release(); await rm(root, { recursive: true, force: true }); }
});

it('real Image.reconcile cannot fall back to fresh or mount when its genuine lease is stale', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-provider-stale-'));
  const { allocation, image } = declared(root); let now = 1000;
  const first = await acquireApplicationAlchemyOperationalLease(root, operation, { owner: 'first', ttlMs: 100, now: () => now });
  await applicationLocalFixedCapacityIdentityStore(first).persist(allocation, image);
  await tombstoneAlchemyImage(first, allocation, image);
  now = 1100;
  const second = await acquireApplicationAlchemyOperationalLease(root, operation, { owner: 'second', ttlMs: 100, now: () => now });
  try {
    const nativeCalls = physical(allocation, image); native.factory.mockReturnValueOnce(nativeCalls.custody);
    const outcome = await Effect.runPromiseExit(providerProgram(first, allocation, service => reconcile(service, allocation)));
    expect(Exit.isFailure(outcome)).toBe(true);
    expect(nativeCalls.retainedImage).not.toHaveBeenCalled(); expect(nativeCalls.freshImage).not.toHaveBeenCalled();
    expect(nativeCalls.mount).not.toHaveBeenCalled();
    expect(await applicationLocalFixedCapacityIdentityStore(second).read(allocation)).toEqual(image);
  } finally {
    await expect(first.release()).rejects.toThrow('ownership was lost');
    await second.release(); await rm(root, { recursive: true, force: true });
  }
});

it('real Image.delete leaves an anti-fresh receipt and a later output-less reconcile never regenerates S3 data', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-provider-deleted-'));
  const { allocation, image } = declared(root, 'delete');
  const lease = await acquireApplicationAlchemyOperationalLease(root, operation, { owner: 'owner' });
  try {
    const backend = physical(allocation, image); native.factory.mockReturnValueOnce(backend.custody);
    await Effect.runPromise(providerProgram(lease, allocation, service => Effect.gen(function* () {
      const output = yield* reconcile(service, allocation);
      yield* service.delete({ id: 'events.backing-image', fqn, instanceId: 'original-instance', olds: allocation, output,
        // typecast: Image.delete does not consume the CLI progress session.
        session: {} as Parameters<typeof service.delete>[0]['session'], bindings: [] });
    })));
    expect(backend.destroyDetached).toHaveBeenCalledExactlyOnceWith(image);
    await tombstoneAlchemyImage(lease, allocation, image);
    expect(await applicationLocalFixedCapacityIdentityStore(lease).read(allocation)).toEqual(image);
    backend.freshImage.mockClear(); backend.retainedImage.mockClear();
    native.factory.mockReturnValueOnce(backend.custody);
    const outcome = await Effect.runPromiseExit(providerProgram(lease, allocation, service => reconcile(service, allocation)));
    expect(Exit.isFailure(outcome)).toBe(true);
    expect(backend.retainedImage).toHaveBeenCalledExactlyOnceWith(allocation, image);
    expect(backend.freshImage).not.toHaveBeenCalled(); expect(backend.mount).not.toHaveBeenCalled();
  } finally { await lease.release(); await rm(root, { recursive: true, force: true }); }
});

it('real Image.reconcile never interprets a private identity tombstone as fresh absence', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-provider-identity-tombstone-'));
  const { allocation, image } = declared(root);
  const lease = await acquireApplicationAlchemyOperationalLease(root, operation, { owner: 'owner' });
  try {
    await applicationLocalFixedCapacityIdentityStore(lease).persist(allocation, image);
    const key = 'native-fixed-backing/identity-v1/' + createHash('sha256').update(allocation.bindingId).digest('hex');
    const original = await lease.readRecord(key);
    if (!original) throw new Error('Expected actual private custody receipt');
    await lease.commitRecord({ key, expectedRevision: original.revision, value: null });
    const backend = physical(allocation, image); native.factory.mockReturnValueOnce(backend.custody);
    const outcome = await Effect.runPromiseExit(providerProgram(lease, allocation, service => reconcile(service, allocation)));
    expect(Exit.isFailure(outcome)).toBe(true);
    expect(backend.retainedImage).not.toHaveBeenCalled(); expect(backend.freshImage).not.toHaveBeenCalled();
    expect(backend.mount).not.toHaveBeenCalled();
  } finally { await lease.release(); await rm(root, { recursive: true, force: true }); }
});


it('an expired execution attempt blocks image reconciliation while lease-qualified custody read and delete stay available', async () => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-backing-attempt-'));
  const { allocation, image } = declared(root, 'delete');
  const lease = await acquireApplicationAlchemyOperationalLease(root, operation, { owner: 'neutral-owner' });
  const expired = async () => { throw Error('NEUTRAL_ATTEMPT_EXPIRED'); };
  try {
    const backend = physical(allocation, image); native.factory.mockReturnValue(backend.custody);
    const refused = await Effect.runPromiseExit(providerProgram(lease, allocation, provider => reconcile(provider, allocation), expired));
    expect(Exit.isFailure(refused)).toBe(true);
    expect(backend.freshImage).not.toHaveBeenCalled(); expect(backend.retainedImage).not.toHaveBeenCalled();
    await Effect.runPromise(providerProgram(lease, allocation, service => Effect.gen(function* () {
      const output = { imageIdentity: image };
      if (!service.read) throw Error('NEUTRAL_IMAGE_READ_MISSING');
      const read = yield* service.read({ id: 'events.backing-image', fqn, instanceId: 'original-instance', olds: allocation, output });
      expect(read?.imageIdentity).toEqual(image);
      yield* service.delete({ id: 'events.backing-image', fqn, instanceId: 'original-instance', olds: allocation, output,
        // typecast: Image.delete does not consume the CLI progress session.
        session: {} as Parameters<typeof service.delete>[0]['session'], bindings: [] });
    }), expired));
    expect(backend.destroyDetached).toHaveBeenCalledExactlyOnceWith(image);
  } finally { await lease.release(); await rm(root, { recursive: true, force: true }); }
});
