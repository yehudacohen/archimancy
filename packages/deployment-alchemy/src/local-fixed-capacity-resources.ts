import { dirname } from 'node:path';
import { digestApplicationDeploymentValue } from '@archimancy/deployment-contract';
import * as Diff from 'alchemy/Diff';
import * as LocalProvider from 'alchemy/Local/LocalProvider';
import * as Provider from 'alchemy/Provider';
import { destroy, retain } from 'alchemy/RemovalPolicy';
import { Resource } from 'alchemy/Resource';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import { registerApplicationFailureDiagnostic } from './application-failure-diagnostics.js';
import type { FixedBackingCommandScope } from './local-fixed-capacity-command.js';
import { type FixedBackingAllocation, type FixedBackingIdentity, fixedBackingCustody } from './local-fixed-capacity-custody.js';
import { applicationLocalFixedCapacityIdentityStore, type FixedCapacityIdentityLease } from './local-fixed-capacity-identity-store.js';

export interface Image extends Resource<'Archimancy.Local.FixedCapacityImage', FixedBackingAllocation, { readonly imageIdentity: FixedBackingIdentity }> {}
export const ApplicationLocalFixedCapacityImage = Resource<Image>('Archimancy.Local.FixedCapacityImage', { defaultRemovalPolicy: 'retain' });
interface MountProps extends FixedBackingAllocation { readonly imageIdentity: FixedBackingIdentity; }
export interface Mount extends Resource<'Archimancy.Local.FixedCapacityMount', MountProps,
  { readonly mountPath: string; readonly imagePath: string; readonly imageUUID: string; readonly filesystemCapacityBytes: number }> {}
export const ApplicationLocalFixedCapacityMount = Resource<Mount>('Archimancy.Local.FixedCapacityMount');

type Custody = ReturnType<typeof fixedBackingCustody>;
type ImageCapability = Awaited<ReturnType<Custody['retainedImage']>>;
type MountCapability = Awaited<ReturnType<Custody['mount']>>;
interface Entry {
  readonly custody: Custody; admittedImage?: ImageCapability; mounted?: MountCapability;
  /** The capability the mount resource acquired; `mounted` may be its re-attached replacement. */
  acquired?: MountCapability;
}

/** Register each resource type ONCE, with a closed, API-issued allocation registry. */
export function applicationLocalFixedCapacityProviders(options: {
  readonly allocations: readonly { readonly allocation: FixedBackingAllocation; readonly privateCustodyKey: Uint8Array }[];
  readonly commandScope: FixedBackingCommandScope;
  readonly lease: FixedCapacityIdentityLease;
  readonly assertExecutionCurrent?: () => Promise<void>;
  readonly retainedBackings?: readonly { readonly reference: { readonly key: string; readonly revision: number; readonly digest: string };
    readonly identity: FixedBackingIdentity }[];
}) {
  const identities = applicationLocalFixedCapacityIdentityStore(options.lease);
  const assertExecutionCurrent = options.assertExecutionCurrent ?? (async () => {});
  const entries = new Map<string, Entry>();
  const paths = new Set<string>();
  const directories: string[] = [];
  for (const source of options.allocations) {
    const custody = fixedBackingCustody(options.commandScope, source.allocation, source.privateCustodyKey);
    const selected = custody.allocation;
    const directory = dirname(selected.imagePath);
    if (entries.has(selected.bindingId) || paths.has(selected.imagePath) || paths.has(selected.mountPath)
      || directories.some(owned => directory === owned || directory.startsWith(owned + '/') || owned.startsWith(directory + '/'))) {
      throw new Error('LOCAL_FIXED_BACKING_REGISTRY_DUPLICATE');
    }
    paths.add(selected.imagePath); paths.add(selected.mountPath); directories.push(directory);
    entries.set(selected.bindingId, { custody });
  }
  const entry = (bindingId: string) => {
    const value = entries.get(bindingId);
    if (!value) throw new Error('LOCAL_FIXED_BACKING_BINDING_AUTHORITY_INVALID');
    return value;
  };
  const retained = options.retainedBackings && new Map(options.retainedBackings.map(value => [value.identity.bindingId, value]));
  const retainedIdentity = async (selected: Entry) => {
    const allocation = selected.custody.allocation;
    const identity = await identities.read(allocation);
    if (!retained) return identity;
    const stopped = retained.get(allocation.bindingId);
    if (!stopped || !identity || digestApplicationDeploymentValue(identity) !== digestApplicationDeploymentValue(stopped.identity)
      || digestApplicationDeploymentValue(await identities.reference(allocation)) !== digestApplicationDeploymentValue(stopped.reference)) {
      throw new Error('LOCAL_FIXED_BACKING_RETAINED_IDENTITY_CHANGED');
    }
    return identity;
  };
  const declaration = (news: FixedBackingAllocation): FixedBackingAllocation => ({ bindingId: news.bindingId,
    imagePath: news.imagePath, mountPath: news.mountPath, capacityBytes: news.capacityBytes, deletion: news.deletion });
  const image = Provider.succeed(ApplicationLocalFixedCapacityImage, {
    version: 1,
    list: () => Effect.succeed([]),
    diff: ({ olds, news, output }) => Effect.uninterruptible(Effect.tryPromise({
      try: async (): Promise<Diff.Diff | undefined> => {
        if (!Diff.isResolved(news) || !olds || !output) return { action: 'update' };
        const desired = declaration(news);
        if (digestApplicationDeploymentValue(declaration(olds)) !== digestApplicationDeploymentValue(desired)) {
          return { action: 'update' };
        }
        await assertExecutionCurrent();
        const selected = entry(desired.bindingId);
        const expected = retained ? await retainedIdentity(selected) : selected.admittedImage?.identity ?? await identities.read(desired);
        if (!expected || digestApplicationDeploymentValue(expected) !== digestApplicationDeploymentValue(output.imageIdentity)) {
          return { action: 'update' };
        }
        const observed = await selected.custody.retainedImage(desired, expected);
        if (digestApplicationDeploymentValue(observed.identity) !== digestApplicationDeploymentValue(output.imageIdentity)) {
          return { action: 'update' };
        }
        selected.admittedImage = observed;
        await assertExecutionCurrent();
        return undefined;
      },
      catch: cause => cause instanceof Error ? cause : new Error(String(cause)),
    })),
    read: ({ output }) => Effect.uninterruptible(Effect.tryPromise(async () => {
      // Provider read without output cannot pick a binding from ambient state.
      // Reconcile below performs exact per-binding fresh absence validation.
      if (!output) return undefined;
      const selected = entry(output.imageIdentity.bindingId);
      if (retained && digestApplicationDeploymentValue(await retainedIdentity(selected)) !== digestApplicationDeploymentValue(output.imageIdentity)) {
        throw new Error('LOCAL_FIXED_BACKING_RETAINED_IDENTITY_CHANGED');
      }
      selected.admittedImage = await selected.custody.retainedImage(selected.custody.allocation, output.imageIdentity);
      if (!retained) await identities.persist(selected.custody.allocation, selected.admittedImage.identity);
      return { imageIdentity: selected.admittedImage.identity };
    })),
    reconcile: ({ news }) => Effect.uninterruptible(Effect.tryPromise(async () => {
      await assertExecutionCurrent();
      const selected = entry(news.bindingId);
      const desired = declaration(news);
      // Alchemy retain removes its resource row on teardown. Only the same
      // operation's durable identity may bridge that absence; never infer an
      // expected identity from a directory or a caller-supplied file.
      const expected = retained ? await retainedIdentity(selected) : selected.admittedImage?.identity ?? await identities.read(desired);
      const observed = expected
        ? await selected.custody.retainedImage(desired, expected)
        : await selected.custody.freshImage(desired);
      if (!retained) await identities.persist(desired, observed.identity);
      selected.admittedImage = observed;
      await assertExecutionCurrent();
      return { imageIdentity: observed.identity };
    })),
    delete: ({ output }) => Effect.uninterruptible(Effect.tryPromise(async () => {
      const selected = entry(output.imageIdentity.bindingId);
      if (selected.custody.allocation.deletion === 'delete') await selected.custody.destroyDetached(output.imageIdentity);
      // retain has no delete grant and deliberately preserves its backing.
    })),
  });
  const mount = LocalProvider.make(ApplicationLocalFixedCapacityMount, import.meta.url, Effect.succeed({
    start: ({ news }: LocalProvider.StartContext<Mount, LocalProvider.DefaultLocalConfig<Mount>>) => Effect.gen(function* () {
      yield* Effect.promise(assertExecutionCurrent);
      const selected = entry(news.bindingId);
      const image = yield* Effect.promise(() => selected.custody.retainedImage(declaration(news), news.imageIdentity));
      const mounted = yield* Effect.acquireRelease(
        Effect.uninterruptible(Effect.promise(() => selected.custody.mount(image))),
        capability => Effect.uninterruptible(Effect.promise(async () => {
          await selected.custody.detach(capability);
          if (selected.acquired === capability) { delete selected.mounted; delete selected.acquired; }
        })),
      );
      selected.mounted = mounted; selected.acquired = mounted;
      yield* Effect.promise(assertExecutionCurrent);
      return { mountPath: news.mountPath, imagePath: news.imagePath,
        imageUUID: mounted.identity.image.imageUUID,
        filesystemCapacityBytes: mounted.identity.filesystemCapacityBytes };
    }),
  }));
  return Object.freeze({
    providers: Layer.merge(image, mount),
    async verifyRetainedBackings() {
      if (!retained || retained.size !== entries.size) throw new Error('LOCAL_FIXED_BACKING_RETAINED_SET_CHANGED');
      for (const selected of entries.values()) {
        const expected = await retainedIdentity(selected);
        if (!expected) throw new Error('LOCAL_FIXED_BACKING_RETAINED_IDENTITY_CHANGED');
        await selected.custody.retainedImage(selected.custody.allocation, expected);
      }
    },
    /** Capture original mounted custody, then observe its exact detached placeholder after root teardown. */
    async stoppedObservation() {
      const captured = [...entries.values()].filter(value => value.custody.allocation.deletion === 'retain').map(value => {
        if (!value.mounted) throw mountNotReady(value.custody.allocation.bindingId, 'stopped-observation');
        return { selected: value, mounted: value.mounted };
      });
      const references: Awaited<ReturnType<typeof identities.reference>>[] = [];
      for (const value of captured) {
        await value.selected.custody.assertMounted(value.mounted);
        references.push(await identities.reference(value.selected.custody.allocation));
      }
      return async () => {
        const result = [];
        for (const [index, value] of captured.entries()) {
          const reference = await identities.reference(value.selected.custody.allocation), expected = references[index];
          if (!expected || reference.key !== expected.key || reference.revision !== expected.revision || reference.digest !== expected.digest) {
            throw new Error('LOCAL_FIXED_BACKING_RETAINED_IDENTITY_CHANGED');
          }
          result.push(Object.freeze({ reference, identity: await value.selected.custody.observeDetached(value.mounted) }));
        }
        return Object.freeze(result);
      };
    },
    /** Root's existing effect guard calls this before every bound container mutation; readiness reads pass an
     * observation deadline so a stalled disk tool is an unavailable observation, not a lost mount. */
    async assertMounted(bindingId: string, observation?: { readonly deadlineMs: number }) {
      const selected = entry(bindingId);
      if (!selected.mounted) throw mountNotReady(bindingId, 'container-effect-guard');
      try { return await selected.custody.assertMounted(selected.mounted, observation); }
      catch (cause) {
        // The host detached this run's own image while it was mounted (another Local stack's disk activity). Re-attach
        // exactly through custody, which proves the image is attached nowhere and its custody is unchanged, before the
        // guarded container effect; any other failure, or a failed re-attach, still fails the effect.
        if (!(cause instanceof Error) || cause.message !== 'LOCAL_FIXED_BACKING_WRITABLE_ATTACHMENT_MISSING') throw cause;
        selected.mounted = await selected.custody.remountDetached(selected.mounted);
        return selected.custody.assertMounted(selected.mounted, observation);
      }
    },
  });
}

/** Invoke inside the same program before the selected provider container/data volume. */
export function applicationLocalFixedCapacityResources(nodeIds: { readonly image: string; readonly mount: string },
  allocation: FixedBackingAllocation) {
  return Effect.gen(function* () {
    const resource = ApplicationLocalFixedCapacityImage(nodeIds.image, allocation);
    const image = yield* (allocation.deletion === 'retain' ? resource.pipe(retain()) : resource.pipe(destroy()));
    const mount = yield* ApplicationLocalFixedCapacityMount(nodeIds.mount, { ...allocation,
      imageIdentity: image.imageIdentity,
    }).pipe(destroy());
    return { image, mount };
  });
}

function mountNotReady(bindingId: string, phase: 'stopped-observation' | 'container-effect-guard'): Error {
  const resourceId = bindingId.replace(/[^A-Za-z0-9_.:@/-]/gu, '_').slice(0, 256);
  const failure = new Error(`LOCAL_FIXED_BACKING_MOUNT_NOT_READY phase=${phase} member=${resourceId}`);
  registerApplicationFailureDiagnostic(failure, { class: 'Error', code: 'LOCAL_FIXED_BACKING_MOUNT_NOT_READY', resourceId,
    phase: phase === 'stopped-observation' ? 'retirement' : 'startup',
    fixedBacking: { phase, attempts: 0, observations: 0, elapsedMs: 0, commandExitClass: 'none' } });
  return failure;
}
