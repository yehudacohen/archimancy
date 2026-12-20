// typecast-file-boundary: persisted Alchemy rows and compiled stack resources
// are untyped records at this edge; providers are looked up by type name.
import { Unowned } from "alchemy/AdoptPolicy";
import { Artifacts, createArtifactStore, makeScopedArtifacts } from "alchemy/Artifacts";
import { InstanceId } from "alchemy/InstanceId";
import * as Output from "alchemy/Output";
import { findProviderByType } from "alchemy/Provider";
import type { CompiledStack } from "alchemy/Stack";
import type { ResourceState } from "alchemy/State/ResourceState";
import { State } from "alchemy/State/State";
import * as Effect from "effect/Effect";

/** What the repair did with one interrupted create. */
export interface ApplicationAlchemyInterruptedCreate {
  readonly fqn: string;
  readonly resourceType: string;
  /**
   * `adopted`: the resource exists, and its record now carries what the
   * provider read, so the create continues as an update of it.
   * `absent`: the provider found nothing, so the record was dropped and the
   * next plan creates the resource.
   * `never-started`: an input it needs was never created, so its create never
   * ran; the record was dropped.
   * `repaired`: its missing inputs were filled in; its provider has no read,
   * so Alchemy's own recovery decides.
   * `left`: an input comes from a record that could not be completed either,
   * so the record is unchanged and Alchemy's own recovery decides.
   */
  readonly action: "adopted" | "absent" | "never-started" | "repaired" | "left";
}

type Row = ResourceState & { props?: Record<string, unknown>; attr?: Record<string, unknown> };

/**
 * Alchemy commits a `creating` record before a resource's upstream outputs
 * exist, with those inputs stripped. If the apply fails before the create
 * returns, the next plan hands the stripped props to the provider's recovery
 * read, which then fails on the missing identity (for example
 * `Expected string at clusterName`) and stops every later plan of the stack.
 *
 * Run before planning, inside the compiled stack: every `creating` record
 * without attributes gets its missing inputs from the declaration, evaluated
 * against the attributes of the records it depends on, and is then read
 * through its own provider. A found resource is recorded so the create
 * continues against it; a record is dropped only when its provider reads
 * nothing, or when an input it needs was itself never created (its create
 * cannot have run). A record whose inputs come from records that could not
 * be completed either is left unchanged; a failed read or an undeclared
 * record is refused with the record named, before the plan.
 */
export function repairApplicationAlchemyInterruptedCreates(
  stack: CompiledStack,
): Effect.Effect<readonly ApplicationAlchemyInterruptedCreate[], unknown, State> {
  return Effect.gen(function* () {
    const state = yield* (yield* State);
    const key = { stack: stack.name, stage: stack.stage };
    const fqns = yield* state.list(key);
    const rows = new Map<string, Row>();
    for (const fqn of fqns) {
      const row = (yield* state.get({ ...key, fqn })) as Row | undefined;
      if (row && (row as { kind?: string }).kind !== "action") rows.set(fqn, row);
    }
    const outputs: Record<string, unknown> = {};
    for (const [fqn, row] of rows) if (row.attr !== undefined) outputs[fqn] = row.attr;
    const pending = new Map([...rows].filter(([, row]) => row.status === "creating" && row.attr === undefined));
    const neverCreated = new Set<string>();
    const results: ApplicationAlchemyInterruptedCreate[] = [];
    const declared = stack.resources as Readonly<Record<string, { readonly Props: unknown; readonly LogicalId: string; readonly Type: string }>>;
    // Upstreams first: a repaired upstream's attributes complete its dependents' inputs.
    let progressed = true;
    while (pending.size > 0 && progressed) {
      progressed = false;
      for (const [fqn, row] of pending) {
        const resource = declared[fqn];
        if (!resource) {
          return yield* Effect.fail(new Error(`ALCHEMY_INTERRUPTED_CREATE_UNDECLARED: ${fqn} (${row.resourceType}) was interrupted while creating and is no longer declared, so its identity cannot be completed. Check whether it exists in the cloud, then remove or restore its state record. Nothing was planned.`));
        }
        const upstreams = Object.keys(Output.upstreamAny(resource.Props));
        if (upstreams.some((upstream) => pending.has(upstream))) continue;
        pending.delete(fqn);
        progressed = true;
        const missing = upstreams.filter((upstream) => !(upstream in outputs));
        if (missing.length > 0) {
          if (missing.every((upstream) => neverCreated.has(upstream))) {
            // Apply calls a provider's create only after every upstream output exists,
            // and this upstream was just read as absent (or itself never started).
            yield* state.delete({ ...key, fqn });
            neverCreated.add(fqn);
            results.push({ fqn, resourceType: row.resourceType, action: "never-started" });
            continue;
          }
          results.push({ fqn, resourceType: row.resourceType, action: "left" });
          continue;
        }
        const desired = yield* Output.evaluate(resource.Props, outputs);
        const props = fillMissing(row.props, desired) as Record<string, unknown>;
        const provider = yield* findProviderByType(row.resourceType);
        if (!provider.read) {
          yield* state.set({ ...key, fqn, value: { ...row, props } as never });
          results.push({ fqn, resourceType: row.resourceType, action: "repaired" });
          continue;
        }
        const found = yield* (provider.read({ id: row.logicalId, fqn, instanceId: row.instanceId, olds: props as never, output: undefined }) as Effect.Effect<unknown, unknown, InstanceId | Artifacts>).pipe(
          Effect.provideService(InstanceId, row.instanceId),
          Effect.provideService(Artifacts, makeScopedArtifacts(createArtifactStore(), fqn)),
          Effect.mapError((cause) => new Error(`ALCHEMY_INTERRUPTED_CREATE_UNREADABLE: ${fqn} (${row.resourceType}) was interrupted while creating, and reading it failed: ${describe(cause)}. Nothing was planned.`)),
        );
        if (found === undefined) {
          yield* state.delete({ ...key, fqn });
          neverCreated.add(fqn);
          results.push({ fqn, resourceType: row.resourceType, action: "absent" });
        } else if (Unowned.is(found)) {
          // Not provably ours: leave it to Alchemy's adoption refusal, with complete props.
          yield* state.set({ ...key, fqn, value: { ...row, props } as never });
          results.push({ fqn, resourceType: row.resourceType, action: "repaired" });
        } else {
          yield* state.set({ ...key, fqn, value: { ...row, props, attr: found } as never });
          outputs[fqn] = found;
          results.push({ fqn, resourceType: row.resourceType, action: "adopted" });
        }
      }
    }
    if (pending.size > 0) {
      return yield* Effect.fail(new Error(`ALCHEMY_INTERRUPTED_CREATE_CYCLE: ${[...pending.keys()].join(", ")} were interrupted while creating and depend on each other. Nothing was planned.`));
    }
    return results;
  }) as Effect.Effect<readonly ApplicationAlchemyInterruptedCreate[], unknown, State>;
}

/** The persisted value, with every input Alchemy stripped (absent or null) taken from the declaration. */
export function fillMissing(persisted: unknown, desired: unknown): unknown {
  if (persisted === undefined || persisted === null) return desired ?? persisted;
  if (Array.isArray(persisted) && Array.isArray(desired)) {
    return Array.from({ length: Math.max(persisted.length, desired.length) }, (_, index) => fillMissing(persisted[index], desired[index]));
  }
  if (isRecord(persisted) && isRecord(desired)) {
    const filled: Record<string, unknown> = { ...persisted };
    for (const [name, value] of Object.entries(desired)) filled[name] = fillMissing(persisted[name], value);
    return filled;
  }
  return persisted;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
}

function describe(cause: unknown): string {
  if (cause instanceof Error) return cause.message;
  if (typeof cause === "object" && cause !== null && "message" in cause) return String((cause as { message: unknown }).message);
  return String(cause);
}
