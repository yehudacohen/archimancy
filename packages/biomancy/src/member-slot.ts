/**
 * Worker side of in-place Local member replacement. The Local worker host
 * preload imports this entry, so it must stay free of Alchemy and Effect: it
 * depends only on Biomancy's worker core and Archimancy's seam types.
 */
import type {
  ApplicationLocalCallbackDelivery, ApplicationMemberDefinition, ApplicationMemberReplacementResult, ApplicationMemberSlot,
  ApplicationMemberSlotProvider,
} from '@archimancy/runtime/member-slot';
import { createMemberSlot, importModuleSource, MemberLoadRefused, receiveMember } from 'biomancy/member-slot';

/** The compiler's detached callback: an import-free module whose default export
 * is a factory over the member's named bindings, in the order the worker resolved them. */
interface DetachedCallback {
  readonly artifact: ApplicationLocalCallbackDelivery<unknown, object>['artifact'];
  readonly bindings: readonly unknown[];
}

async function loadDetachedCallback<Handler>({ artifact, bindings }: DetachedCallback): Promise<Handler> {
  const { default: create } = await importModuleSource(artifact.module);
  if (typeof create !== 'function') throw new MemberLoadRefused('callback factory is not a function');
  if (create.length > bindings.length) {
    throw new MemberLoadRefused(`callback expects ${create.length} bindings, worker supplied ${bindings.length}`);
  }
  const handler: unknown = create(...bindings);
  if (typeof handler !== 'function') throw new MemberLoadRefused('callback factory did not return a function');
  // typecast: the compiler verified this callback for the slot's handler signature; only its callability is checkable here.
  return handler as Handler;
}

/**
 * The Archimancy member slot provider backed by Biomancy. `create` returns one
 * Biomancy slot per member; `receiveLocalCallback` installs a callback the
 * owned Local channel delivered. It never throws: every decline is
 * `stale` or `restart-required` with a short `detail`, and the channel stays open.
 */
export function createLocalMemberSlotProvider<Closure extends object = object>(): ApplicationMemberSlotProvider<Closure> {
  return Object.freeze({
    create<Handler>(definition: ApplicationMemberDefinition<Handler>): ApplicationMemberSlot<Handler, Closure> {
      return createMemberSlot<Handler, Closure>(definition);
    },
    receiveLocalCallback<Handler>(delivery: ApplicationLocalCallbackDelivery<Handler, Closure>): Promise<ApplicationMemberReplacementResult> {
      const { slot, expected, compatibilityId, artifact, bindings, isCurrent } = delivery;
      const callback: DetachedCallback = Object.freeze({ artifact, bindings });
      return receiveMember(slot, {
        expected, isCurrent,
        // typecast: the slot treats the closure as opaque; this adapter alone creates and reads the detached callback.
        candidate: { artifactId: artifact.digest, compatibilityId, dependencyClosure: callback as unknown as Closure },
        load: () => loadDetachedCallback<Handler>(callback),
      });
    },
  });
}

/** The provider a Local profile selects (`localMemberSlotProvider`). */
export const localMemberSlotProvider: ApplicationMemberSlotProvider<object> = createLocalMemberSlotProvider();
