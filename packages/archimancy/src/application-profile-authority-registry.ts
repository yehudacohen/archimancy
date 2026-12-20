// typecast-file-boundary: Profile authority narrows portable graph contracts only after module-private owner authentication.
import {
  type ApplicationGraph,
  type ApplicationImplementationPlan,
  type ApplicationProfileProviderSelectionContract,
  applicationGraphMetadataProperty,
  canonicalJsonV1String,
} from '@archimancy/core';
import { isApplicationGraph } from './application-graph-state.js';
import { deferredDeclaredSchemaIdentity } from './application-schema-runtime.js';

interface ApplicationProfileAuthorityState {
  generation: number;
  readonly providers: Map<string, ApplicationProfileProviderSelectionContract>;
  readonly plans: Map<string, {
    readonly plan: ApplicationImplementationPlan;
    readonly canonical: string;
    readonly read: () => ApplicationImplementationPlan;
  }>;
}

interface ApplicationProfileAuthorityGrant {
  readonly state: ApplicationProfileAuthorityState;
  readonly generation: number;
  readonly graph?: ApplicationGraph;
  readonly graphCanonical?: string;
}

// These identities intentionally have no serialized or reflective carrier.
// Owner states disappear when the authoring owner and its granted projections
// are unreachable; the state never retains either weak key.
const authorityStatesByOwner = new WeakMap<object, ApplicationProfileAuthorityState>();
const authorityGrantsBySubject = new WeakMap<object, ApplicationProfileAuthorityGrant>();

function authorityStateForOwner(owner: object): ApplicationProfileAuthorityState {
  const existing = authorityStatesByOwner.get(owner);
  if (existing) return existing;
  const state: ApplicationProfileAuthorityState = {
    generation: 0,
    providers: new Map(),
    plans: new Map(),
  };
  authorityStatesByOwner.set(owner, state);
  return state;
}

function immutableAuthority<T>(value: T): T {
  const clone = structuredClone(value);
  const freeze = (value: unknown): unknown => {
    if (value && typeof value === 'object' && !Object.isFrozen(value)) {
      Object.freeze(value);
      for (const child of Object.values(value)) freeze(child);
    }
    return value;
  };
  return freeze(clone) as T;
}

/** Internal authoring seam. A capture advances and replaces the owner generation. */
export function captureApplicationProfileProviderAuthority(
  owner: object,
  providerNodeId: string,
  profile: ApplicationProfileProviderSelectionContract,
): void {
  const state = authorityStateForOwner(owner);
  state.providers.set(providerNodeId, immutableAuthority(profile));
  state.generation += 1;
}

/** Internal assembly seam; the reader closes over a catalog definition, never its owner. */
export function captureApplicationImplementationPlanAuthority(
  owner: object,
  read: () => ApplicationImplementationPlan,
): ApplicationImplementationPlan {
  const state = authorityStateForOwner(owner);
  refreshImplementationPlans(state);
  const value = read();
  const canonical = canonicalJsonV1String(value);
  let entry = state.plans.get(value.profile.id);
  if (!entry || entry.canonical !== canonical) {
    if (entry) state.generation += 1;
    entry = { plan: immutableAuthority(value), canonical, read };
    state.plans.set(value.profile.id, entry);
  } else if (authorityGrantsBySubject.get(entry.plan)?.generation !== state.generation) {
    // Never renew an earlier capability in place after an owner change.
    entry = { ...entry, plan: immutableAuthority(value) };
    state.plans.set(value.profile.id, entry);
  }
  if (!authorityGrantsBySubject.has(entry.plan)) grantState(state, entry.plan);
  return entry.plan;
}

/** Internal builder invalidation; earlier graph, composition and plan grants stay stale. */
export function invalidateApplicationProfileAuthorityOwner(owner: object): void {
  authorityStateForOwner(owner).generation += 1;
}

function refreshImplementationPlans(state: ApplicationProfileAuthorityState): void {
  for (const [profile, entry] of state.plans) {
    let value: ApplicationImplementationPlan;
    let canonical: string;
    try {
      value = entry.read();
      canonical = canonicalJsonV1String(value);
    } catch (error) {
      state.generation += 1;
      throw error;
    }
    if (canonical === entry.canonical) continue;
    state.generation += 1;
    state.plans.set(profile, { ...entry, plan: immutableAuthority(value), canonical });
  }
}

/** Internal authoring seam for builder state derived from another builder state. */
export function adoptApplicationProfileAuthorityOwner(
  owner: object,
  derivedOwner: object,
): void {
  const state = authorityStateForOwner(owner);
  const existing = authorityStatesByOwner.get(derivedOwner);
  if (existing && existing !== state) {
    throw new Error('Application profile authority cannot transfer across application owners.');
  }
  authorityStatesByOwner.set(derivedOwner, state);
}

/** Internal authoring seam that grants the current owner generation to a projection. */
export function grantApplicationProfileAuthority(
  owner: object,
  subject: object,
): void {
  const state = authorityStatesByOwner.get(owner);
  if (!state) return;
  grantState(state, subject);
}

/**
 * Maintained projection seam. The source object identity is the capability;
 * graph fields, names, symbols, prototypes, and duck-typed resolvers are not.
 */
export function inheritApplicationProfileAuthority(
  source: object,
  target: object,
): boolean {
  const sourceGrant = currentGrant(source);
  if (!sourceGrant) return false;
  grantState(sourceGrant.state, target, sourceGrant);
  return true;
}

/** Internal optional projection seam for applications without profiled providers. */
export function inheritApplicationProfileAuthorityIfPresent(
  source: object,
  target: object,
): boolean {
  const sourceGrant = currentGrant(source);
  if (!sourceGrant) return false;
  grantState(sourceGrant.state, target, sourceGrant);
  return true;
}

/**
 * The canonical bytes a grant compares to detect a changed graph. A deferred
 * declared contract schema is immutable and fixed by its identity, so it is
 * represented by that identity: snapshotting a graph never emits (builds) its
 * contract schemas, and replacing one still changes the snapshot.
 */
function graphAuthoritySnapshot(graph: ApplicationGraph): string {
  return canonicalJsonV1String(withDeferredSchemaIdentities(graph, new Set()));
}

function withDeferredSchemaIdentities(value: unknown, ancestors: Set<object>): unknown {
  if (typeof value !== 'object' || value === null) return value;
  const identity = deferredDeclaredSchemaIdentity(value);
  if (identity !== undefined) return { deferredDeclaredSchema: identity };
  // Anything else canonical JSON judges as before, including a cycle.
  if (ancestors.has(value)) return value;
  const prototype = Object.getPrototypeOf(value);
  if (!Array.isArray(value) && prototype !== Object.prototype && prototype !== null) return value;
  ancestors.add(value);
  const copy = Array.isArray(value)
    ? value.map((member) => withDeferredSchemaIdentities(member, ancestors))
    : Object.fromEntries(Object.entries(value).map(([key, member]) => [key, withDeferredSchemaIdentities(member, ancestors)]));
  ancestors.delete(value);
  return copy;
}

function grantState(state: ApplicationProfileAuthorityState, subject: object, source?: ApplicationProfileAuthorityGrant): void {
  const existing = authorityGrantsBySubject.get(subject);
  if (existing && existing.state !== state) {
    throw new Error('Application profile authority cannot transfer across application owners.');
  }
  const graph = isApplicationGraph(subject) ? subject : source?.graph;
  authorityGrantsBySubject.set(subject, { state, generation: state.generation,
    ...(graph ? { graph, graphCanonical: graphAuthoritySnapshot(graph) } : {}),
  });
}

function currentGrant(subject: object): ApplicationProfileAuthorityGrant | undefined {
  const grant = authorityGrantsBySubject.get(subject);
  try {
    if (grant) refreshImplementationPlans(grant.state);
    if (!grant || grant.generation !== grant.state.generation) return undefined;
    if (grant?.graph && grant.state.plans.size > 0) {
      const graph = isApplicationGraph(subject) ? subject : Reflect.get(subject, applicationGraphMetadataProperty);
      if (graph !== grant.graph || graphAuthoritySnapshot(graph) !== grant.graphCanonical) {
        // Graph and composition siblings share this generation. Revoking only
        // the detected subject would let restored bytes revive a sibling.
        grant.state.generation += 1;
        return undefined;
      }
    }
  } catch {
    if (grant && grant.generation === grant.state.generation) grant.state.generation += 1;
    return undefined;
  }
  return grant?.generation === grant?.state.generation ? grant : undefined;
}

function authorityForSubject(
  subject: object,
  providerNodeId: string,
): ApplicationProfileProviderSelectionContract | undefined {
  const grant = currentGrant(subject);
  return grant?.state.providers.get(providerNodeId);
}

function authorityForOwner(
  owner: object,
  providerNodeId: string,
): ApplicationProfileProviderSelectionContract | undefined {
  return authorityStatesByOwner.get(owner)?.providers.get(providerNodeId);
}

function authorityDiagnostics(
  selection: unknown,
  authority: ApplicationProfileProviderSelectionContract | undefined,
): readonly string[] {
  if (!selection || typeof selection !== 'object' || Array.isArray(selection)) {
    return ['Application profile provider selection is missing.'];
  }
  if (!authority) {
    return ['Application profile provider has no application-owned canonical authority.'];
  }
  try {
    if (canonicalJsonV1String(selection) !== canonicalJsonV1String(authority)) {
      return ['Application profile provider selection does not match its application-owned canonical authority.'];
    }
  } catch {
    return ['Application profile provider canonical authority is not a supported closed contract.'];
  }
  return [];
}

/** Safe compiler-facing validation. Only a current module-private subject grant is accepted. */
export function validateApplicationProfileProviderAuthority(
  selection: unknown,
  subject: object,
  providerNodeId: string,
): readonly string[] {
  return authorityDiagnostics(selection, authorityForSubject(subject, providerNodeId));
}

/** Internal runtime-registration validation against the exact application owner. */
export function validateApplicationProfileProviderOwnerAuthority(
  selection: unknown,
  owner: object,
  providerNodeId: string,
): readonly string[] {
  return authorityDiagnostics(selection, authorityForOwner(owner, providerNodeId));
}

/** Validation only: a live owner-issued plan and unchanged graph must share one current generation. */
export function validateApplicationImplementationProviderAuthority(
  plan: ApplicationImplementationPlan,
  subject: object,
  providerNodeId: string,
  bindingId: string,
): readonly string[] {
  try {
    const grant = currentGrant(subject);
    const planGrant = currentGrant(plan);
    const graph = isApplicationGraph(subject) ? subject : Reflect.get(subject, applicationGraphMetadataProperty);
    const captured = grant?.state.plans.get(plan.profile.id);
    if (!grant || !planGrant || grant.state !== planGrant.state || !isApplicationGraph(graph)
      || graph !== grant.graph || graphAuthoritySnapshot(graph) !== grant.graphCanonical
      || captured?.plan !== plan || canonicalJsonV1String(plan) !== captured.canonical
      || plan.application !== graph.metadata.name) {
      return ['Application implementation provider has no current application-owned plan and graph authority.'];
    }
    const binding = plan.bindings.find(candidate => candidate.id === bindingId);
    const provider = graph.nodes.find(node => node.id === providerNodeId);
    if (!binding || provider?.kind !== 'provider'
      || provider.interface !== binding.capability.interface.replace(/@v[0-9][A-Za-z0-9.-]*$/u, '')) {
      return ['Application implementation binding does not match its graph-owned provider.'];
    }
    const qualifier = providerQualifier(provider.config);
    if (qualifier !== binding.capability.qualifier
      || graph.nodes.filter(node => node.kind === 'provider' && node.interface === provider.interface
        && providerQualifier(node.config) === qualifier).length !== 1
      || !plan.implementations.some(implementation => implementation.id === binding.implementation)) {
      return ['Application implementation binding has no unique graph-owned provider correspondence.'];
    }
    return [];
  } catch {
    return ['Application implementation provider authority is not a supported current closed contract.'];
  }
}

function providerQualifier(config: unknown): string | undefined {
  if (!config || typeof config !== 'object' || Array.isArray(config)) return undefined;
  const profile = Reflect.get(config, 'profile');
  const qualification = Reflect.get(config, 'qualification')
    ?? (profile && typeof profile === 'object' && !Array.isArray(profile) ? Reflect.get(profile, 'qualification') : undefined);
  if (!qualification || typeof qualification !== 'object' || Array.isArray(qualification)) return undefined;
  const name = Reflect.get(qualification, 'name');
  return typeof name === 'string' && name.trim() ? name : undefined;
}
