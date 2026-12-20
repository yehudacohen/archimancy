export interface ApplicationMemberVersion {
  readonly artifactId: string | null;
  readonly generation: number;
}

export interface ApplicationMemberSnapshot<Handler> extends ApplicationMemberVersion {
  readonly artifactId: string;
  readonly handler: Handler;
}

export interface ApplicationMemberLease<Handler> {
  readonly snapshot: Readonly<ApplicationMemberSnapshot<Handler>>;
  /** Release after all work using this request's handler settles. */
  release(): void;
}

export interface ApplicationMemberReplacement<Handler, Closure extends object> {
  readonly expected: ApplicationMemberVersion;
  readonly candidate: {
    readonly artifactId: string;
    readonly compatibilityId: string;
    /** Resolved and verified by the compiler and owning worker before delivery. */
    readonly dependencyClosure: Closure;
  };
  readonly load: (closure: Closure) => Handler | Promise<Handler>;
  /** Check both before loading and synchronously before switching the binding. */
  readonly isCurrent: () => boolean;
}

export type ApplicationMemberReplacementResult =
  | { readonly kind: 'replaced'; readonly current: ApplicationMemberVersion; readonly drained: Promise<void> }
  | { readonly kind: 'unchanged' | 'stale'; readonly current: ApplicationMemberVersion }
  | { readonly kind: 'restart-required'; readonly reason: 'process' | 'compatibility'; /** Plain text for logs, never source or values. */ readonly detail?: string };

/** One callable in one owned worker. The worker supplies its normal admitted
 * callback arguments and context at invocation. Replacement cannot supply them. */
export interface ApplicationMemberSlot<Handler, Closure extends object> {
  snapshot(): Readonly<ApplicationMemberSnapshot<Handler>>;
  acquire(): ApplicationMemberLease<Handler>;
  /** In-process providers reject on owner loss and report stale generations. */
  replace(request: ApplicationMemberReplacement<Handler, Closure>): Promise<ApplicationMemberReplacementResult>;
}

export interface ApplicationMemberDefinition<Handler> {
  readonly compatibilityId: string;
  readonly initial: ApplicationMemberSnapshot<Handler>;
}

export interface ApplicationMemberSlotProvider<Closure extends object> {
  create<Handler>(definition: ApplicationMemberDefinition<Handler>): ApplicationMemberSlot<Handler, Closure>;
  /** Optional Local worker operation. Only the owned channel supplies an artifact. */
  receiveLocalCallback?<Handler>(request: ApplicationLocalCallbackDelivery<Handler, Closure>): Promise<ApplicationMemberReplacementResult>;
}

export interface ApplicationVerifiedLocalCallback {
  readonly digest: string;
  readonly module: string;
}

/** Data passed to a Local member resource. The owning process resolves its
 * one-use reference to compiler-verified bytes inside the live scope. */
export interface ApplicationLocalMemberUpdate {
  readonly workerId: string;
  readonly memberId: string;
  readonly expected: ApplicationMemberVersion;
  readonly artifact: Readonly<{ artifactId: string; compatibilityId: string; reference: string }>;
}

export type ApplicationLocalMemberUpdateResult =
  | Readonly<{ kind: 'replaced' | 'unchanged' | 'stale'; current: ApplicationMemberVersion }>
  | Readonly<{ kind: 'restart-required'; reason: 'process' | 'compatibility'; detail?: string }>;

/** Live capability only. Resource properties and state carry update data above. */
export interface ApplicationLocalMemberUpdateHandle {
  readonly workerId: string;
  deliver(update: ApplicationLocalMemberUpdate, signal: AbortSignal): Promise<ApplicationLocalMemberUpdateResult>;
}

export interface ApplicationLocalCallbackDelivery<Handler, Closure extends object> {
  readonly slot: ApplicationMemberSlot<Handler, Closure>;
  readonly expected: ApplicationMemberVersion;
  readonly compatibilityId: string;
  readonly artifact: ApplicationVerifiedLocalCallback;
  /** Explicit lexical bindings from the original compiled worker. */
  readonly bindings: readonly unknown[];
  readonly isCurrent: () => boolean;
}

export { applicationLocalMemberUpdateRegistration, bindApplicationLocalMemberUpdateWorker, resolveApplicationLocalMemberBindings,
  decodeApplicationLocalMemberUpdateReply, decodeApplicationLocalMemberUpdateRequest,
  maximumApplicationLocalMemberUpdates, maximumApplicationLocalCallbackBytes } from './local-member-update.js';
export type { ApplicationLocalMemberUpdateRequest, ApplicationLocalMemberUpdateReply } from './local-member-update.js';

export const applicationMemberProcessReplacement = Object.freeze({ kind: 'restart-required' as const, reason: 'process' as const }); // typecast: closed runtime policy discriminants.

/** The generated worker passes the statically bundled export from its profile. */
export function createApplicationMemberSlot<Handler, Closure extends object = object>(
  definition: ApplicationMemberDefinition<Handler>, ...selection: [] | [provider: ApplicationMemberSlotProvider<Closure>]
): ApplicationMemberSlot<Handler, Closure> {
  if (selection.length === 0) return createApplicationProcessMemberSlot(definition);
  const [provider] = selection;
  if (!provider || typeof provider.create !== 'function') throw new Error('LOCAL_MEMBER_SLOT_PROVIDER_INVALID');
  const slot = provider.create(definition);
  if (!slot || typeof slot.snapshot !== 'function' || typeof slot.acquire !== 'function' || typeof slot.replace !== 'function') {
    throw new Error('LOCAL_MEMBER_SLOT_PROVIDER_INVALID');
  }
  return slot;
}

/** The process replacement policy as a selectable provider: every candidate
 * restarts the worker. A Local profile selects it (with no `memberUpdate`) to
 * opt out of in-place member updates. */
export const applicationProcessMemberSlotProvider: ApplicationMemberSlotProvider<object> = Object.freeze({
  create: <Handler>(definition: ApplicationMemberDefinition<Handler>) => createApplicationProcessMemberSlot<Handler, object>(definition),
});

/** Default worker policy. A candidate never loads into this process. */
function createApplicationProcessMemberSlot<Handler, Closure extends object = object>(
  { initial }: ApplicationMemberDefinition<Handler>,
): ApplicationMemberSlot<Handler, Closure> {
  const snapshot = Object.freeze({ ...initial });
  return Object.freeze({
    snapshot: () => snapshot,
    acquire: () => ({ snapshot, release() {} }),
    replace: async () => applicationMemberProcessReplacement,
  });
}

/** Hold the entry snapshot through the callback's final async settlement. */
export async function invokeApplicationMember<Handler, Result>(
  slot: Pick<ApplicationMemberSlot<Handler, object>, 'acquire'>,
  invoke: (handler: Handler) => Result | Promise<Result>,
): Promise<Result> {
  const lease = slot.acquire();
  try { return await invoke(lease.snapshot.handler); }
  finally { lease.release(); }
}
