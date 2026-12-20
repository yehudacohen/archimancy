// typecast-file-boundary: Alchemy Output expressions and TypeKro resource snapshots are inspected dynamically across package boundaries.
import type { ApplicationDeploymentGraph } from "@archimancy/deployment-contract";
import type {
  AdaptedTypeKroDeployment,
  TypeKroDeclarationGroup,
} from "@archimancy/deployment-typekro";
import { type Diff, havePropsChanged } from 'alchemy/Diff';
import * as Output from "alchemy/Output";
import { effect as providerLayer, Provider, type ProviderService } from 'alchemy/Provider';
import type { ResourceClass, ResourceLike } from 'alchemy/Resource';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import { type AlchemyResourceDeclaration, KroResource, type KroResourceEffectHooks, type KroResourceR, kroProviderWithHooks } from 'typekro/alchemy';
import { orderApplicationRevisionNodes } from './application-revision.js';
import { type TypeKroLiveRead, typeKroInterruptedCreateRead } from './typekro-interrupted-create-read.js';

const orderingInput = 'archimancyOrderingPrerequisites';
const artifactOutputsInput = 'artifactOutputs';
type TypeKroDiffInput = Parameters<NonNullable<ProviderService<KroResourceR>['diff']>>[0];
export type StableDiffOutputRegistry = Map<string, Readonly<Record<string, unknown>>>;

/** Record each resource's stable output snapshot during `plan` so downstream
 * consumers whose `artifactOutputs` `Output.map(Output.all(resource, ...))`
 * cannot be unwrapped by Alchemy's `materializeStableRefs` can still prove a
 * no-op when every referenced output value is unchanged. */
export function trackStableDiffOutputs<R extends ResourceLike>(
  resource: ResourceClass<R>,
  layer: Layer.Layer<Provider<R>, never, never>,
  registry: StableDiffOutputRegistry,
): Layer.Layer<Provider<R>, never, never> {
  const tag = Provider<R>(resource.Type);
  // typecast: wrap any Alchemy provider's diff uniformly while preserving its exact Resource type.
  return providerLayer(resource, Effect.map(tag, provider => ({
    ...provider,
    diff: (input: Parameters<NonNullable<ProviderService<R>['diff']>>[0]) => Effect.map(
      provider.diff?.(input) ?? Effect.succeed(undefined),
      (observed) => {
        const output = input.output;
        if (!output || typeof output !== 'object' || Array.isArray(output)) {
          registry.delete(input.fqn);
          return observed;
        }
        const record = output as Readonly<Record<string, unknown>>;
        if (observed?.action === 'noop' || (!observed && !havePropsChanged(input.olds, input.news))) {
          registry.set(input.fqn, record);
        } else if (observed?.action === 'update' && Array.isArray(observed.stables) && observed.stables.length > 0) {
          const stableSnapshot: Record<string, unknown> = {};
          for (const key of observed.stables) {
            if (typeof key === 'string' && Object.hasOwn(record, key)) {
              stableSnapshot[key] = record[key];
            }
          }
          registry.set(input.fqn, stableSnapshot);
        } else {
          registry.delete(input.fqn);
        }
        return observed;
      },
    ),
  })) as never).pipe(Layer.provide(layer)) as Layer.Layer<Provider<R>, never, never>;
}

/** Keep an ordering Input in the real plan so effects wait for the prerequisite.
 * The planner treats unresolved Outputs as changed values. A retained desired
 * node can ignore this specific Input after TypeKro's live drift check. */
export function typeKroProviderForRevision(
  hooks: KroResourceEffectHooks,
  retained?: (id: string) => boolean,
  readLive?: TypeKroLiveRead,
  stableOutputs?: StableDiffOutputRegistry,
) {
  const underlying = kroProviderWithHooks(hooks);
  const tag = Provider<KroResourceR>(KroResource.Type);
  return providerLayer(KroResource, Effect.map(tag, provider => ({
    ...provider,
    // Without a read, Alchemy skips the delete of an interrupted create and reports it deleted.
    read: typeKroInterruptedCreateRead(readLive),
    diff: (input: TypeKroDiffInput) => Effect.map(provider.diff?.(input) ?? Effect.void,
      (observed) => {
        const decision = (!retained || retained(input.id))
          ? ignoreUnchangedTypeKroOrdering(input, observed, stableOutputs)
          : observed;
        if (stableOutputs) {
          const output = input.output;
          if (!output || typeof output !== 'object' || Array.isArray(output)) {
            stableOutputs.delete(input.fqn);
          } else if (decision?.action === 'noop' || (!decision && !havePropsChanged(input.olds, input.news))) {
            stableOutputs.set(input.fqn, output as unknown as Readonly<Record<string, unknown>>);
          } else if (decision?.action === 'update' && Array.isArray(decision.stables) && decision.stables.length > 0) {
            const record = output as unknown as Readonly<Record<string, unknown>>;
            const stableSnapshot: Record<string, unknown> = {};
            for (const key of decision.stables) {
              if (typeof key === 'string' && Object.hasOwn(record, key)) {
                stableSnapshot[key] = record[key];
              }
            }
            stableOutputs.set(input.fqn, stableSnapshot);
          } else {
            stableOutputs.delete(input.fqn);
          }
        }
        return decision;
      }),
  }))).pipe(Layer.provide(underlying));
}

function resolveStableOutputValue(
  value: unknown,
  registry: StableDiffOutputRegistry,
): { readonly resolved: true; readonly value: unknown } | { readonly resolved: false } {
  // typecast: inspect Alchemy's runtime Output expression graph across unknown props.
  if (Output.isResourceExpr(value as never)) {
    const resourceItem = value as { readonly src: { readonly FQN: string } };
    const entry = registry.get(resourceItem.src.FQN);
    if (!entry) return { resolved: false };
    return { resolved: true, value: entry };
  }
  if (Output.isPropExpr(value as never)) {
    const propItem = value as { readonly expr: unknown; readonly identifier: string | symbol };
    if (typeof propItem.identifier !== 'string') return { resolved: false };
    const upstream = resolveStableOutputValue(propItem.expr, registry);
    if (!upstream.resolved || !upstream.value || typeof upstream.value !== 'object' || Array.isArray(upstream.value)) {
      return { resolved: false };
    }
    const record = upstream.value as Readonly<Record<string, unknown>>;
    if (!Object.hasOwn(record, propItem.identifier)) return { resolved: false };
    return { resolved: true, value: record[propItem.identifier] };
  }
  if (Output.isLiteralExpr(value as never)) {
    const literal = value as { readonly value: unknown };
    return { resolved: true, value: literal.value };
  }
  if (Output.isAllExpr(value as never)) {
    const all = value as { readonly outs: readonly unknown[] };
    const resolvedItems: unknown[] = [];
    for (const item of all.outs) {
      const resolved = resolveStableOutputValue(item, registry);
      if (!resolved.resolved) return { resolved: false };
      resolvedItems.push(resolved.value);
    }
    return { resolved: true, value: resolvedItems };
  }
  if (Output.isApplyExpr(value as never)) {
    const apply = value as { readonly expr: unknown; readonly f: (resolved: unknown) => unknown };
    const upstream = resolveStableOutputValue(apply.expr, registry);
    if (!upstream.resolved) return { resolved: false };
    try {
      return { resolved: true, value: apply.f(upstream.value) };
    } catch {
      return { resolved: false };
    }
  }
  if (Output.isExpr(value)) return { resolved: false };
  if (!Output.hasOutputs(value)) return { resolved: true, value };
  if (Array.isArray(value)) {
    const resolvedItems: unknown[] = [];
    for (const item of value) {
      const resolved = resolveStableOutputValue(item, registry);
      if (!resolved.resolved) return { resolved: false };
      resolvedItems.push(resolved.value);
    }
    return { resolved: true, value: resolvedItems };
  }
  if (value && typeof value === 'object') {
    const resolvedEntries: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      const resolved = resolveStableOutputValue(entry, registry);
      if (!resolved.resolved) return { resolved: false };
      resolvedEntries[key] = resolved.value;
    }
    return { resolved: true, value: resolvedEntries };
  }
  return { resolved: false };
}

function resolveStableArtifactOutputs(
  value: unknown,
  registry: StableDiffOutputRegistry,
): { readonly resolved: true; readonly value: unknown } | { readonly resolved: false } {
  return resolveStableOutputValue(value, registry);
}

export function ignoreUnchangedTypeKroOrdering(
  input: Pick<TypeKroDiffInput, 'olds' | 'news' | 'oldBindings' | 'newBindings'>,
  observed: Diff | void,
  stableOutputs?: StableDiffOutputRegistry,
): Diff | void {
  if (observed || !input.olds || !input.news || typeof input.news !== 'object'
    || input.oldBindings.length || !Array.isArray(input.newBindings) || input.newBindings.length
    || !Object.hasOwn(input.olds, orderingInput) || !Object.hasOwn(input.news, orderingInput)) return observed;
  const previous = { ...input.olds };
  const candidate = { ...input.news };
  Reflect.deleteProperty(previous, orderingInput);
  Reflect.deleteProperty(candidate, orderingInput);
  if (
    stableOutputs
    && Object.hasOwn(candidate, artifactOutputsInput)
    && Output.hasOutputs(Reflect.get(candidate, artifactOutputsInput))
  ) {
    const resolved = resolveStableArtifactOutputs(Reflect.get(candidate, artifactOutputsInput), stableOutputs);
    if (resolved.resolved) {
      Reflect.set(candidate, artifactOutputsInput, resolved.value);
    }
  }
  if (!havePropsChanged<object>(previous, candidate)) return { action: 'noop' };
}

export function orderedTypeKroGroups(
  graph: ApplicationDeploymentGraph,
  adapted: AdaptedTypeKroDeployment,
): readonly TypeKroDeclarationGroup[] {
  const groups = [adapted.root, ...adapted.direct];
  return orderApplicationRevisionNodes(groups.map(group => ({
    id: group.deploymentNodeId,
    prerequisites: typeKroGroupPrerequisites(graph, group.deploymentNodeId),
    group,
  }))).map(({ group }) => group);
}

export function typeKroGroupPrerequisites(
  graph: ApplicationDeploymentGraph,
  nodeId: string,
): readonly string[] {
  return graph.edges
    .filter(
      (edge) =>
        edge.to === nodeId &&
        (edge.relationship === "requiresReady" ||
          edge.relationship === "installsApi" ||
          edge.relationship === "owns"),
    )
    .map((edge) => edge.from)
    .sort();
}

/**
 * Add deployment-graph ordering without changing TypeKro's canonical
 * `dependencies` field. Every declaration in the consumer group receives the
 * outer prerequisite, including external Alchemy providers such as generated
 * Secrets and declarations that already have native TypeKro dependencies.
 * Those dependency sources are additive. Keeping the prerequisite as an
 * Alchemy Input is also a deletion contract: the TypeKro consumer must reach
 * terminal deletion before Alchemy may remove the credential or substrate it
 * needs to finalize.
 */
export function withOrderingOnlyPrerequisites(
  declarations: readonly AlchemyResourceDeclaration[],
  prerequisites: readonly unknown[],
): readonly AlchemyResourceDeclaration[] {
  if (prerequisites.length === 0) return declarations;
  // typecast: erase heterogeneous resource handles at the generic Alchemy scheduling boundary.
  const prerequisitesReady = Output.all(
    ...prerequisites.map(
      // typecast: erase each opaque resource handle only at Alchemy's Output boundary.
      (handle) => Output.of(handle as never),
    ),
  );
  // Preserve Alchemy's upstream edges without including provider values in
  // the consumer's desired properties.
  const ordering = Output.map(prerequisitesReady, () => true);
  return declarations.map((declaration) => ({
    ...declaration,
    // typecast: add a scheduling-only Input absent from TypeKro's canonical props type.
    props: {
      ...declaration.props,
      [orderingInput]: ordering,
      // typecast: add a scheduling-only Input absent from TypeKro's canonical props type.
    } as never,
  }));
}
