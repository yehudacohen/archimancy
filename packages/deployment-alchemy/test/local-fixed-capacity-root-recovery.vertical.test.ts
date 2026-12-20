import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import * as ConfigProvider from 'effect/ConfigProvider';
import * as Effect from 'effect/Effect';
import type * as Layer from 'effect/Layer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { applicationLocalFixedCapacityProviders, applicationLocalFixedCapacityResources } from '../src/local-fixed-capacity-resources.js';
import { applicationLocalFixedCapacityIdentityStore } from '../src/local-fixed-capacity-identity-store.js';
import type { FixedBackingAllocation, FixedBackingIdentity, fixedBackingCustody } from '../src/local-fixed-capacity-custody.js';
import { acquireApplicationAlchemyOperationalLease } from '../src/operational-lease.js';
import { applicationAlchemyOperationalIdentity } from '../src/operational-identity.js';
import { applicationAlchemyOperationalState, applicationAlchemyOperationalStateService } from '../src/operational-state.js';
import { withConfiguredApplicationAlchemyStack, type ApplicationAlchemyStackRuntime } from '../src/application-stack-runtime.js';

const native = vi.hoisted(() => ({ factory: vi.fn() }));
vi.mock('../src/local-fixed-capacity-custody.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/local-fixed-capacity-custody.js')>();
  return { ...actual, fixedBackingCustody: native.factory };
});
vi.mock('alchemy/AlchemyContext', async importOriginal => {
  const actual = await importOriginal<typeof import('alchemy/AlchemyContext')>();
  // static-import-exception: Context facade only; the actual root, providers and SQLite state are preserved.
  const layer = await import('effect/Layer');
  return { ...actual, AlchemyContextLive: layer.succeed(actual.AlchemyContext, { dotAlchemy: 'neutral-capacity-root', dev: false, adopt: false }) };
});
beforeEach(() => native.factory.mockReset());
afterEach(() => native.factory.mockReset());

const operation = applicationAlchemyOperationalIdentity({ application: 'neutral-capacity-recovery', name: 'same-root' });
type Lease = Awaited<ReturnType<typeof acquireApplicationAlchemyOperationalLease>>;
type Custody = ReturnType<typeof fixedBackingCustody>;
type FixedProviders = Layer.Success<ReturnType<typeof applicationLocalFixedCapacityProviders>['providers']>;
const privateKey = Buffer.alloc(32, 9);

function backend(root: string) {
  const allocation: FixedBackingAllocation = { bindingId: 'neutral-events', imagePath: join(root, 'owned', 'data.sparseimage'),
    mountPath: join(root, 'owned', 'mount'), capacityBytes: 1_073_741_824, deletion: 'retain' };
  const image: FixedBackingIdentity = { ...allocation, directoryIdentity: '11:12', fileIdentity: '11:13', imageUUID: '12345678-1234-1234-1234-123456789ABC' };
  const physical = { exists: false, attached: false, image };
  const freshImage = vi.fn(async () => {
    if (physical.exists) throw new Error('NEUTRAL_FRESH_IMAGE_ALREADY_PRESENT');
    physical.exists = true; return { identity: image };
  });
  const retainedImage = vi.fn(async (desired: FixedBackingAllocation, expected: FixedBackingIdentity) => {
    if (!physical.exists) throw new Error('NEUTRAL_RETAINED_IMAGE_MISSING');
    if (JSON.stringify(desired) !== JSON.stringify(allocation) || JSON.stringify(expected) !== JSON.stringify(physical.image)) {
      throw new Error('NEUTRAL_RETAINED_IDENTITY_CHANGED');
    }
    return { identity: expected };
  });
  const mount = vi.fn(async (selected: Awaited<ReturnType<Custody['retainedImage']>>) => {
    if (physical.attached) throw new Error('NEUTRAL_ALREADY_ATTACHED');
    physical.attached = true;
    return { identity: { image: selected.identity, rootDisk: '/dev/neutral-root', volumeDisk: '/dev/neutral-volume',
      mountedIdentity: '11:14', placeholderIdentity: '11:15', filesystemCapacityBytes: allocation.capacityBytes } };
  });
  const detach = vi.fn(async () => { if (!physical.attached) throw new Error('NEUTRAL_NOT_ATTACHED'); physical.attached = false; });
  const destroyDetached = vi.fn(async () => { if (physical.attached) throw new Error('NEUTRAL_DELETE_ATTACHED'); physical.exists = false; });
  const custody: Custody = { allocation, freshImage, retainedImage, mount, detach, destroyDetached,
    assertFreshAbsent: async () => { if (physical.exists) throw new Error('NEUTRAL_PRESENT_NOT_FRESH'); },
    assertMounted: async mounted => { if (!physical.attached) throw new Error('LOCAL_FIXED_BACKING_WRITABLE_ATTACHMENT_MISSING'); return mounted.identity; },
    observeDetached: async mounted => { if (physical.attached) throw new Error('NEUTRAL_STILL_ATTACHED'); return mounted.identity.image; },
    remountDetached: vi.fn(async mounted => {
      if (physical.attached) throw new Error('LOCAL_FIXED_BACKING_ATTACHED_IMAGE_NOT_ADOPTABLE');
      physical.attached = true; return { identity: { ...mounted.identity, rootDisk: '/dev/neutral-root-2' } };
    }) };
  native.factory.mockImplementation((_scope, selected, key) => { expect(selected).toEqual(allocation); expect(key).toEqual(privateKey); return custody; });
  return { allocation, image, physical, freshImage, retainedImage, mount, detach, destroyDetached, remountDetached: custody.remountDetached };
}

async function lifetime<T>(lease: Lease, allocation: FixedBackingAllocation,
  use: (stack: ApplicationAlchemyStackRuntime<FixedProviders>, configured: ReturnType<typeof applicationLocalFixedCapacityProviders>) => Promise<T>) {
  const configured = applicationLocalFixedCapacityProviders({ allocations: [{ allocation, privateCustodyKey: privateKey }], lease,
    commandScope: { assertCurrent: () => lease.assertCurrent(), signal: new AbortController().signal } });
  return withConfiguredApplicationAlchemyStack({ name: operation.key, stage: 'capacity', providers: configured.providers,
    runtime: { state: applicationAlchemyOperationalState(lease), configuration: ConfigProvider.fromUnknown({}), dev: false },
    assertCurrent: () => lease.assertCurrent() }, stack => use(stack, configured));
}

it('the container effect guard re-attaches a backing the host detached, and teardown retires the replacement', async () => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-capacity-reattach-'));
  const b = backend(root); const lease = await acquireApplicationAlchemyOperationalLease(root, operation, { owner: 'reattach-api' });
  try {
    await lifetime(lease, b.allocation, async (stack, configured) => {
      await stack.apply(applicationLocalFixedCapacityResources({ image: 'events.backing-image', mount: 'events.backing-mount' }, b.allocation));
      b.physical.attached = false; // detached by the host while the application runs
      await expect(configured.assertMounted(b.allocation.bindingId)).resolves.toMatchObject({ rootDisk: '/dev/neutral-root-2' });
      expect(b.remountDetached).toHaveBeenCalledTimes(1); expect(b.physical.attached).toBe(true);
      await stack.destroy();
      expect(b.detach).toHaveBeenCalledTimes(1); expect(b.physical.attached).toBe(false); expect(b.destroyDetached).not.toHaveBeenCalled();
    });
  } finally { await lease.release(); await rm(root, { recursive: true, force: true }); }
});

it('reapplies retained Image and Mount through two real configured roots and a new lease epoch without regenerating backing', async () => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-capacity-root-'));
  const b = backend(root); const first = await acquireApplicationAlchemyOperationalLease(root, operation, { owner: 'first-api' });
  const desired = () => applicationLocalFixedCapacityResources({ image: 'events.backing-image', mount: 'events.backing-mount' }, b.allocation);
  let firstReference: Awaited<ReturnType<ReturnType<typeof applicationLocalFixedCapacityIdentityStore>['reference']>> | undefined;
  try {
    await lifetime(first, b.allocation, async stack => {
      const output = await stack.apply(desired()); expect(output.image.imageIdentity).toEqual(b.image);
      expect(output.mount.imageUUID).toBe(b.image.imageUUID); expect(output.mount.filesystemCapacityBytes).toBe(b.allocation.capacityBytes);
      firstReference = await applicationLocalFixedCapacityIdentityStore(first).reference(b.allocation);
      const state = applicationAlchemyOperationalStateService(first), keys = await Effect.runPromise(state.list({ stack: operation.key, stage: 'capacity' }));
      expect(keys).toHaveLength(2);
      expect(b.physical.attached).toBe(true); expect(b.freshImage).toHaveBeenCalledTimes(1); expect(b.mount).toHaveBeenCalledTimes(1);
      await stack.destroy();
      expect(b.detach).toHaveBeenCalledTimes(1); expect(b.physical.attached).toBe(false); expect(b.physical.exists).toBe(true);
      expect(b.destroyDetached).not.toHaveBeenCalled();
      for (const fqn of keys) expect(await Effect.runPromise(state.get({ stack: operation.key, stage: 'capacity', fqn }))).toBeUndefined();
    });
    expect(b.detach).toHaveBeenCalledTimes(1); await first.release();
    const second = await acquireApplicationAlchemyOperationalLease(root, operation, { owner: 'second-api' });
    try {
      expect(second.epoch).toBeGreaterThan(first.epoch);
      await lifetime(second, b.allocation, async stack => {
        const output = await stack.apply(desired()); expect(output.image.imageIdentity).toEqual(b.image);
        expect(output.mount.imageUUID).toBe(b.image.imageUUID); expect(output.mount.filesystemCapacityBytes).toBe(b.allocation.capacityBytes);
        expect(b.freshImage).toHaveBeenCalledTimes(1); expect(b.mount).toHaveBeenCalledTimes(2); expect(b.physical.attached).toBe(true);
        expect(await applicationLocalFixedCapacityIdentityStore(second).reference(b.allocation)).toEqual(firstReference);
        await stack.destroy(); expect(b.detach).toHaveBeenCalledTimes(2); expect(b.physical.attached).toBe(false);
        expect(b.physical.exists).toBe(true); expect(b.destroyDetached).not.toHaveBeenCalled();
      });
    } finally { await second.release(); }
  } finally { await first.release(); await rm(root, { recursive: true, force: true }); }
}, 20000);

it('revalidates unchanged fixed-capacity backing as noop on a live stack and fails closed if custody is lost', async () => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-capacity-noop-'));
  const b = backend(root);
  const lease = await acquireApplicationAlchemyOperationalLease(root, operation, { owner: 'noop-api' });
  const desired = () => applicationLocalFixedCapacityResources({ image: 'events.backing-image', mount: 'events.backing-mount' }, b.allocation);
  try {
    await expect(lifetime(lease, b.allocation, async stack => {
      await stack.apply(desired());
      expect(b.freshImage).toHaveBeenCalledTimes(1);
      expect(b.mount).toHaveBeenCalledTimes(1);
      expect(b.retainedImage).toHaveBeenCalledTimes(1);

      // Re-applying with identical props must revalidate custody in diff and stay noop
      // so unchanged mounts and downstream resources are not forced to update.
      let plannedActions: Record<string, string> = {};
      await stack.apply(desired(), {
        force: false,
        async beforeEffects(plan) {
          plannedActions = Object.fromEntries(
            Object.entries(plan.resources).map(([id, node]) => [id, node.action]),
          );
        },
      });
      expect(plannedActions).toEqual({ 'events.backing-image': 'noop', 'events.backing-mount': 'noop' });
      expect(b.retainedImage.mock.calls.length).toBeGreaterThanOrEqual(2);
      expect(b.mount).toHaveBeenCalledTimes(1);
      expect(b.detach).not.toHaveBeenCalled();

      // If the backing image disappears while live, diff must still fail closed.
      b.physical.exists = false;
      await expect(stack.apply(desired())).rejects.toThrow('NEUTRAL_RETAINED_IMAGE_MISSING');
      b.physical.exists = true;
      await stack.destroy();
    })).rejects.toThrow('NEUTRAL_RETAINED_IMAGE_MISSING');
    expect(b.detach).toHaveBeenCalledTimes(1);
  } finally { await lease.release(); await rm(root, { recursive: true, force: true }); }
}, 20000);
