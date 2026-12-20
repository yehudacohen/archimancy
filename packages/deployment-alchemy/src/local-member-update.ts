import { createHash } from 'node:crypto';
import type { ApplicationLocalMemberUpdate, ApplicationLocalMemberUpdateHandle } from '@archimancy/runtime/member-slot';
import type { ApplicationLocalRuntimeWorkloadContract } from '@archimancy/deployment-contract';
import * as Effect from 'effect/Effect';
import type * as Layer from 'effect/Layer';
import type * as Scope from 'effect/Scope';
import { applicationProcessMemberHandle, prepareApplicationProcessMemberBinding, type ApplicationProcessRestartOwner } from './application-process-restart-owner.js';

/** @internal Dedicated Alchemy stage for pure in-place Local member updates.
 * Owns no processes or backing infrastructure; deleting its state rows is a no-op,
 * so the separate `resources` stage stays untouched while unchanged providers remain noop. */
export const localApplicationMemberUpdateStage = 'local-member-update';

/** The live handle lookup the Local stack gives a member update resource. */
export interface ApplicationLocalMemberUpdateHandles {
  get(workerId: string): ApplicationLocalMemberUpdateHandle | undefined;
}

/**
 * The stack side of an in-place Local development member update, selected by
 * the profile's `memberUpdate` reference. `provider` is merged into the Local
 * stack's providers. `declare` registers one update resource in the current
 * apply, in the given scope, and its output is the delivery result. Handles
 * and module bytes never enter resource properties or state.
 */
export interface ApplicationLocalMemberUpdateResourceProvider {
  provider(handles: ApplicationLocalMemberUpdateHandles): Layer.Layer<never, unknown, unknown>;
  declare(id: string, update: ApplicationLocalMemberUpdate, options: { readonly scope: Scope.Scope }): Effect.Effect<unknown, unknown, unknown>;
}

/** Imports the selected export. A malformed selection fails the Local start. */
export async function loadApplicationLocalMemberUpdateResource(reference: { readonly specifier: string; readonly export: string }) {
  // static-import-exception: the profile selects this package at runtime.
  const module: unknown = await import(reference.specifier);
  const value: unknown = module && typeof module === 'object' ? Object.getOwnPropertyDescriptor(module, reference.export)?.value : undefined;
  if (!value || typeof value !== 'object' || typeof Reflect.get(value, 'provider') !== 'function'
    || typeof Reflect.get(value, 'declare') !== 'function') throw new Error('LOCAL_DEV_MEMBER_UPDATE_RESOURCE_INVALID');
  // typecast: shape checked above; the provider's own types are structural.
  return value as ApplicationLocalMemberUpdateResourceProvider;
}

export function applicationLocalMemberUpdateHandles(owner: ApplicationProcessRestartOwner): ApplicationLocalMemberUpdateHandles {
  return Object.freeze({ get: (workerId: string) => applicationProcessMemberHandle(owner, workerId) });
}

function deliveredKind(output: unknown): unknown {
  return output && typeof output === 'object' ? Reflect.get(output, 'kind') : undefined;
}

/**
 * Tries the selected member updates of the running worker for `current.nodeId`. The
 * apply declares the launched workloads unchanged, so Alchemy's launch checks
 * keep the process, plus the selected member update resource in the same
 * scope. Returns the apply outputs when the worker installed the callback.
 * Returns `declined` with the worker's result kind and reason when it did not
 * install it (stale, restart required, or nothing to prepare), and the caller applies the candidate
 * workloads, which replaces the process. Ordinary delivery outcomes are
 * resource outputs; a failed apply is a stack failure and propagates, as does
 * a lost lease.
 */
export async function applyApplicationLocalMemberUpdate<Outputs>(input: {
  readonly resource: ApplicationLocalMemberUpdateResourceProvider;
  readonly owner: ApplicationProcessRestartOwner;
  readonly current: { readonly nodeId: string; readonly pid: number; readonly configurationDigest: string };
  readonly memberIds?: readonly string[];
  readonly candidate: ApplicationLocalRuntimeWorkloadContract;
  readonly declareLaunched: Effect.Effect<unknown, unknown, unknown>;
  /** The owning stack's apply; resolves the declared outputs. */
  readonly apply: (program: Effect.Effect<{ readonly outputs: unknown; readonly delivered: unknown }, unknown, unknown>)
    => Promise<{ readonly outputs: Outputs; readonly delivered: unknown }>;
  readonly assertCurrent: () => Promise<void>;
}): Promise<{ readonly outputs: Outputs } | { readonly declined: string }> {
  type Prepared = NonNullable<Awaited<ReturnType<typeof prepareApplicationProcessMemberBinding>>>;
  const prepared: Prepared[] = [];
  try {
    for (const memberId of input.memberIds ?? [undefined]) {
      let next: Prepared | undefined;
      try { next = await prepareApplicationProcessMemberBinding(input.owner, input.current, input.candidate, memberId); }
      catch { await input.assertCurrent(); return { declined: 'the worker could not stage the update' }; }
      if (!next) return { declined: 'no callback to deliver' };
      prepared.push(next);
    }
    if (!prepared.length) return { declined: 'no callback to deliver' };
    const result = await input.apply(Effect.gen(function* () {
      const outputs = yield* input.declareLaunched;
      const scope = yield* Effect.scope;
      const delivered = [];
      for (const { update } of prepared) {
        const suffix = prepared.length === 1 ? '' : '.' + createHash('sha256').update(update.memberId).digest('hex').slice(0, 16);
        delivered.push(yield* input.resource.declare(`${input.current.nodeId}.member-update${suffix}`, update, { scope }));
      }
      return { outputs, delivered };
    }));
    const delivered: readonly unknown[] = Array.isArray(result.delivered) ? result.delivered : [];
    const refusal = prepared.findIndex((_, index) => !['replaced', 'unchanged'].some(kind => kind === deliveredKind(delivered[index])));
    if (refusal === -1) return { outputs: result.outputs };
    const kind = deliveredKind(delivered[refusal]);
    const reason = prepared[refusal]?.declined(), label = typeof kind === 'string' ? kind : 'no result';
    // The worker's reason may already name the result kind; do not repeat it.
    if (reason) return { declined: reason.startsWith(label) ? reason : `${label} (${reason})` };
    return { declined: kind === undefined ? `${label} (the member update resource did not deliver)` : label };
  } finally { for (const entry of prepared) entry.release(); }
}

export { canDeferLocalProviderChecksForMemberUpdate } from './local-member-update-deferral.js';
