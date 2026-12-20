import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import type { ApplicationGraph, ApplicationHandlerDependencies, ApplicationQueryNode } from '@archimancy/core';
import { assertLocalDevReactiveQueryEmission, assertLocalDevReactiveWriterWritable, localDevReactiveBuildOwnerIdentity } from '../bundling/local-dev-reactive-build-owner.js';
import type { GeneratedApplicationReactiveArtifact } from '../application-reactive/index.js';
import { applicationQueryEmissionGateways } from '../application-query-gateways.js';
import { observeLocalDevBodyModuleCurrent } from './local-dev-body-module-currentness.js';
import { prepareLocalDevBodyCapture } from './local-dev-body-capture.js';
import { localDevBodyFreeNames } from './local-dev-body-scope.js';
import type { LocalDevBodySourceCandidate } from './local-dev-body-source-tracker.js';
import { captureLocalRuntimeValueDigestAndComparison } from './local-runtime-value-digest.js';

type Capture = Extract<ReturnType<typeof prepareLocalDevBodyCapture>, { kind: 'capture-candidate' }>;
interface Preparation { readonly graph: ApplicationGraph; readonly query: ApplicationQueryNode; readonly graphDigest: string; readonly capture: Capture; readonly artifactNodeIds: readonly string[]; readonly sourceCandidate: LocalDevBodySourceCandidate; }
export interface LocalDevQueryBodyCandidate {
  readonly kind: 'query-body-candidate'; readonly queryNodeId: string;
  readonly baselineSourceDigest: string; readonly nextSourceDigest: string;
  readonly remainingChecks: readonly string[];
  readonly artifactNodeIds: readonly string[];
}
const preparations = new WeakMap<LocalDevQueryBodyCandidate, Preparation>();
interface Completion { completed: boolean; }
interface BodyOverlay { readonly preparation: Preparation; readonly expected: readonly string[]; readonly emitted: Set<string>; }
interface BodyScope extends Preparation { writes: number; readonly overlays: ReadonlyMap<string, BodyOverlay>; open: boolean; completion: Completion; outputRevision?: object; }
const active = new AsyncLocalStorage<BodyScope>();
interface Emission { readonly owner: object; readonly graph: ApplicationGraph; readonly graphDigest: string;
  readonly digest: string; readonly body?: { readonly queryNodeId: string; readonly artifactNodeIds: readonly string[]; readonly completion: Completion }; readonly revision?: object; }
const emissions = new WeakMap<readonly GeneratedApplicationReactiveArtifact[], Emission>();
const latestOutputs = new WeakMap<object, object>();
const preparing = new WeakSet<ApplicationGraph>();

/** Detach only the edited body from the original preparation. The callback
 * module is import-free: its parameters name the database bindings and every
 * other free name (module-level helpers, globals). The worker resolves each
 * name to the value its original member module bound, or restarts. */
export function localDevQueryMemberCallback(candidate: LocalDevQueryBodyCandidate) {
  const prepared = preparations.get(candidate);
  if (!prepared) return;
  const { query, capture } = prepared;
  if (query.notificationStatusBindings?.length || query.workflowObservationBindings?.length
    || query.handlerDependencies?.queryDatabaseModuleCapture || capture.dependencies?.queryDatabaseModuleCapture) return;
  const bindings = capture.dependencies?.queryDatabaseCapture?.bindings ?? [];
  const initial = query.handlerDependencies?.queryDatabaseCapture?.bindings ?? [];
  if (JSON.stringify(bindings) !== JSON.stringify(initial)) return;
  return localDevDetachedMemberCallback(capture.source, bindings);
}

/** @internal Pure detachment: an import-free factory over named bindings. */
export function localDevDetachedMemberCallback(source: string, databaseBindings: readonly string[]) {
  const free = localDevBodyFreeNames(source);
  if (!free || databaseBindings.some(name => !/^[A-Za-z_$][\w$]*$/u.test(name))) return undefined;
  const bindingNames = Object.freeze([...databaseBindings, ...free.filter(name => !databaseBindings.includes(name))]);
  if (bindingNames.length > 64) return undefined;
  const module = `export default (${bindingNames.join(', ')}) => (${source});\n`;
  if (Buffer.byteLength(module) > 32 * 1024) return undefined;
  return Object.freeze({ module, digest: 'sha256:' + createHash('sha256').update(module).digest('hex'), bindingNames });
}

const graphComparisons = new WeakMap<ApplicationGraph, { readonly digest: string; readonly matches: () => boolean }>();
function graphDigest(graph: ApplicationGraph): string {
  const existing = graphComparisons.get(graph);
  if (existing?.matches()) return existing.digest;
  const fresh = captureLocalRuntimeValueDigestAndComparison(graph);
  graphComparisons.set(graph, fresh);
  return fresh.digest;
}
function fail(check: 'candidate' | 'nested' | 'generation' | 'callback' | 'capacity' | 'not-emitted' | 'target' | 'scope-closed' | 'busy' | 'writer' | 'module-currentness' | 'output' | 'output-owner' | 'output-generation' | 'output-changed' | 'output-membership' | 'output-incomplete' | 'output-stale' | 'production'): never {
  throw new Error(`LOCAL_DEV_QUERY_BODY_CHECKPOINT_REQUIRED check=${check}`);
}

/** @internal Source preparation only. Exact selected graph/node and inspected
 * body candidate; never a graph-origin, source-currentness or apply receipt.
 * Only the run callback is overlaid. Authorization/schema/bindings and the
 * baseline graph stay unchanged. No DEV/admission caller selects this seam. */
export function prepareLocalDevQueryBodyCandidate(graph: ApplicationGraph, queryNodeId: string, candidate: LocalDevBodySourceCandidate) {
  return prepareQueryBody(graph, queryNodeId, candidate);
}

/** @internal Synchronous metadata batch only. Hash the same graph before and
 * after the batch instead of once per callback. Every later scope still checks
 * the live graph and actual files; this is no persisted/currentness cache. */
export function prepareLocalDevQueryBodyCandidates(graph: ApplicationGraph,
  input: readonly Readonly<{ queryNodeId: string; candidate: LocalDevBodySourceCandidate }>[]) {
  if (!Array.isArray(input) || input.length > 1024) return fail('capacity');
  const before = graphDigest(graph);
  const results = input.map(row => prepareQueryBody(graph, row.queryNodeId, row.candidate, before));
  if (graphDigest(graph) !== before) return fail('generation');
  return Object.freeze(results);
}

function prepareQueryBody(graph: ApplicationGraph, queryNodeId: string, candidate: LocalDevBodySourceCandidate, batchDigest?: string) {
  const matches = graph.nodes.filter(node => node.id === queryNodeId);
  const query = matches[0];
  if (matches.length !== 1 || query?.kind !== 'query') return Object.freeze({ kind: 'checkpoint-required', reason: 'query-member' });
  if (new Set(graph.nodes.map(node => node.id)).size !== graph.nodes.length) return Object.freeze({ kind: 'checkpoint-required', reason: 'graph-membership' });
  // This first producer tier edits direct relational run callbacks only. Known
  // inline copies in stream/native mutation workers require their own producer
  // and lifecycle gate; do not silently leave their old body running.
  if (!query.database || query.kubernetes || query.projection || query.search || query.selection) return Object.freeze({ kind: 'checkpoint-required', reason: 'query-shape' });
  if (graph.nodes.some(node => (node.kind === 'streamProcessor' || node.kind === 'commandHandler')
    && node.queryBindings?.some(binding => binding.query.nodeId === query.id))) return Object.freeze({ kind: 'checkpoint-required', reason: 'inline-query-consumer' });
  if (graph.nodes.some(node => node.kind === 'gateway' && node.materialization !== 'generatedDeployment'
    && node.queries.some(binding => binding.nodeId === query.id))) return Object.freeze({ kind: 'checkpoint-required', reason: 'query-runtime-only' });
  const gateways = applicationQueryEmissionGateways(graph, query.id);
  if (!gateways.length || gateways.length > 64 || gateways.some(gateway => !gateway.deployment || !gateway.cursorSecret)) {
    return Object.freeze({ kind: 'checkpoint-required', reason: 'query-emission-boundary' });
  }
  const artifactNodeIds = Object.freeze(gateways.map(gateway => gateway.id).sort());
  const capture = prepareLocalDevBodyCapture(candidate, { source: query.handlerSource,
    ...(query.handlerDependencies ? { dependencies: query.handlerDependencies } : {}),
    ...(query.handlerLocation ? { location: query.handlerLocation } : {}),
    ...(query.handlerUnresolved ? { unresolved: query.handlerUnresolved } : {}) });
  if (capture.kind !== 'capture-candidate') return capture;
  const prepared: LocalDevQueryBodyCandidate = Object.freeze({ kind: 'query-body-candidate', queryNodeId,
    baselineSourceDigest: capture.baselineSourceDigest, nextSourceDigest: capture.nextSourceDigest,
    remainingChecks: capture.remainingChecks, artifactNodeIds });
  preparations.set(prepared, { graph, query, graphDigest: batchDigest ?? graphDigest(graph), capture, artifactNodeIds, sourceCandidate: candidate });
  return prepared;
}

export interface LocalDevQueryBuildTarget {
  readonly artifactNodeId: string;
  readonly callbacks: readonly Readonly<{ queryNodeId: string; digest: string }>[];
}

/** @internal Only prepared run callbacks enter the gateway's build inputs.
 * The digest covers the captured callback source. Resolution, the toolchain
 * and the complete build envelope still belong to the owning compiler. */
export function describeLocalDevQueryBuildTargets(selected: LocalDevQueryBodyCandidate,
  bodies: readonly LocalDevQueryBodyCandidate[]): readonly LocalDevQueryBuildTarget[] {
  const anchor = preparations.get(selected);
  if (!anchor || !bodies.includes(selected)) return fail('candidate');
  const callbacks = bodies.map(body => {
    const preparation = preparations.get(body);
    if (!preparation || preparation.graph !== anchor.graph || preparation.graphDigest !== anchor.graphDigest) return fail('candidate');
    const digest = 'sha256:' + createHash('sha256').update(preparation.capture.source).digest('hex');
    return { queryNodeId: preparation.query.id, digest, artifacts: preparation.artifactNodeIds };
  }).sort((a, b) => a.queryNodeId < b.queryNodeId ? -1 : a.queryNodeId > b.queryNodeId ? 1 : 0);
  return Object.freeze(anchor.artifactNodeIds.map(artifactNodeId => Object.freeze({
    artifactNodeId,
    callbacks: Object.freeze(callbacks.filter(row => row.artifacts.includes(artifactNodeId))
      .map(({ queryNodeId, digest }) => Object.freeze({ queryNodeId, digest }))),
  })));
}

/** @internal One explicit compiler preparation scope. A copied token cannot
 * install arbitrary source, and a mutated/different graph takes a checkpoint.
 * Calls write generated source only; this does not launch or replace a process.
 * The future isolated owner must complete every remaining proof before apply. */
export async function withPreparedLocalDevQueryBody<T>(candidate: LocalDevQueryBodyCandidate, use: () => Promise<T>): Promise<T> {
  return withPreparedLocalDevQueryBodies([candidate], candidate, use);
}

/** @internal One target artifact set, with all current captured bodies needed
 * by those artifacts. The selected nominal candidate fixes that set; an array
 * cannot nominate a different graph, arbitrary source, or extra gateway.
 * Syntax/descriptor proof only: root-wide transport, Ready-ledger adoption and
 * automatic developer refresh must be qualified separately before selection. */
export async function withPreparedLocalDevQueryBodies<T>(candidates: readonly LocalDevQueryBodyCandidate[],
  selected: LocalDevQueryBodyCandidate, use: () => Promise<T>): Promise<T> {
  if (!Array.isArray(candidates) || candidates.length < 1 || candidates.length > 1024
    || !candidates.includes(selected)) return fail('candidate');
  const prepared = preparations.get(selected); if (!prepared) return fail('candidate');
  if (active.getStore()) fail('nested');
  if (graphDigest(prepared.graph) !== prepared.graphDigest) fail('generation');
  if (preparing.has(prepared.graph)) fail('busy');
  const overlays = new Map<string, BodyOverlay>(), modules = new Map<string, LocalDevBodySourceCandidate>();
  let expectedWrites = 0;
  for (const candidate of candidates) {
    const overlay = preparations.get(candidate); if (!overlay) return fail('candidate');
    if (overlay.graph !== prepared.graph || overlay.graphDigest !== prepared.graphDigest) return fail('generation');
    if (overlays.has(overlay.query.id)) return fail('candidate');
    const body = overlay.sourceCandidate, prior = modules.get(body.sourceName);
    if (prior && (prior.baselineSourceDigest !== body.baselineSourceDigest || prior.nextSourceDigest !== body.nextSourceDigest)) return fail('module-currentness');
    modules.set(body.sourceName, body);
    const expected = overlay.artifactNodeIds.filter(id => prepared.artifactNodeIds.includes(id));
    expectedWrites += expected.length; if (expectedWrites > 64) return fail('capacity');
    overlays.set(overlay.query.id, { preparation: overlay, expected, emitted: new Set<string>() });
  }
  const scope = { ...prepared, overlays, writes: 0, open: true, completion: { completed: false } }; preparing.add(prepared.graph);
  try {
    const before = new Map<string, Awaited<ReturnType<typeof observeLocalDevBodyModuleCurrent>>>();
    for (const [name, body] of modules) before.set(name, await observeLocalDevBodyModuleCurrent(body));
    if (graphDigest(prepared.graph) !== prepared.graphDigest) fail('generation');
    let result: T;
    try { result = await active.run(scope, use); }
    finally { scope.open = false; }
    for (const [name, body] of modules) {
      const first = before.get(name), after = await observeLocalDevBodyModuleCurrent(body);
      if (!first || first.realPath !== after.realPath || first.device !== after.device || first.inode !== after.inode) fail('module-currentness');
    }
    if (graphDigest(prepared.graph) !== prepared.graphDigest) fail('generation');
    for (const overlay of overlays.values()) if (overlay.emitted.size !== overlay.expected.length) fail('not-emitted');
    scope.completion.completed = true;
    return result;
  } finally { scope.open = false; preparing.delete(prepared.graph); }
}

/** @internal Actual query run-module writer hook, after the owning emitter
 * distinguishes run from authorization/other roles. Unselected writes are exact
 * passthrough. The graph is not cloned, mutated or supplied to a new plugin. */
export function localDevQueryBodySource(graph: ApplicationGraph, query: ApplicationQueryNode,
  source: string, dependencies: ApplicationHandlerDependencies | undefined, artifactNodeId?: string): Readonly<{ source: string; dependencies?: ApplicationHandlerDependencies }> {
  const prepared = active.getStore();
  if (!prepared) return { source, ...(dependencies ? { dependencies } : {}) };
  if (!prepared.open) fail('scope-closed');
  if (prepared.graph !== graph) fail('generation');
  const overlay = prepared.overlays.get(query.id);
  if (!overlay || overlay.expected.length === 0) return { source, ...(dependencies ? { dependencies } : {}) };
  const capture = overlay.preparation;
  if (capture.query !== query || source !== capture.query.handlerSource || dependencies !== capture.query.handlerDependencies) fail('callback');
  if (!artifactNodeId || !overlay.expected.includes(artifactNodeId)) return fail('writer');
  if (prepared.writes >= 64) fail('capacity');
  prepared.writes++; overlay.emitted.add(artifactNodeId);
  return { source: capture.capture.source, ...(capture.capture.dependencies ? { dependencies: capture.capture.dependencies } : {}) };
}

/** @internal Refuse before emitter writes for any non-Local selection. */
export function assertLocalDevQueryBodyEmission(graph: ApplicationGraph, target: string): void {
  assertLocalDevReactiveWriterWritable();
  const prepared = active.getStore();
  if (!prepared) { assertLocalDevReactiveQueryEmission(graph, undefined); return; }
  if (!prepared.open) fail('scope-closed');
  if (target !== 'local') fail('target');
  if (prepared.graph !== graph || graphDigest(graph) !== prepared.graphDigest) fail('generation');
  assertLocalDevReactiveQueryEmission(graph, prepared.query.id);
  // Invalidate earlier staging descriptors before the first possible write,
  // including when this rebuild later fails. This is not rollback or custody.
  // One producer per preparation also prevents overlapping writers from sharing
  // a completion flag/revision through this async source scope.
  if (prepared.outputRevision) fail('production');
  const owner = localDevReactiveBuildOwnerIdentity(); if (!owner) { fail('output-owner'); return; }
  prepared.outputRevision = Object.freeze({}); latestOutputs.set(owner, prepared.outputRevision);
}

/** Private partial-emission selection, never a complete admission manifest.
 * The full selected graph still computes authority/catalog/contracts. All
 * unaffected prior artifacts need independent currentness and joined pins
 * before any future selective apply can consume this partial result. */
export function localDevQueryBodyArtifactSelection(graph: ApplicationGraph): readonly string[] | undefined {
  const prepared = active.getStore(); if (!prepared) return undefined;
  if (!prepared.open) fail('scope-closed');
  if (prepared.graph !== graph) fail('generation');
  return prepared.artifactNodeIds;
}

/** Unknown writer roles cannot silently omit a captured body from preparation. */
export function assertLocalDevQueryBodyWriter(graph: ApplicationGraph, query: ApplicationQueryNode, role: 'run' | 'authorization' | 'other' | undefined): void {
  const prepared = active.getStore(); if (!prepared) return;
  if (!prepared.open) fail('scope-closed');
  if (prepared.graph !== graph) fail('generation');
  if (prepared.overlays.get(query.id)?.expected.length && role === undefined) fail('writer');
}

/** @internal Actual Local emitter hook only. This records producer membership,
 * not stable bytes, a joined child, generation custody or an admission manifest.
 * Normal cold emission is unrecorded. A body output remains incomplete until
 * all source/post-producer checks in its enclosing preparation have passed.
 * The record keeps only small membership/completion data, not the body source
 * or preparation scope, when a caller retains an older output descriptor set. */
export function recordLocalDevReactiveArtifacts(graph: ApplicationGraph,
  artifacts: readonly GeneratedApplicationReactiveArtifact[]): void {
  const owner = localDevReactiveBuildOwnerIdentity(); if (!owner) return;
  const body = active.getStore();
  if (body && (!body.open || body.graph !== graph)) fail('scope-closed');
  emissions.set(artifacts, { owner, graph, graphDigest: graphDigest(graph),
    digest: artifactDescriptorDigest(artifacts), ...(body ? { body: { queryNodeId: body.query.id, artifactNodeIds: body.artifactNodeIds, completion: body.completion }, revision: body.outputRevision } : {}) });
}
const artifactDescriptorDigest = (artifacts: readonly GeneratedApplicationReactiveArtifact[]) =>
  createHash('sha256').update(JSON.stringify(artifacts)).digest('hex');

/** The child stages only the artifacts emitted for the issued body scope.
 * The parent pairs those outputs with its own complete, serving byte set. */
function assertStagedArtifacts(graph: ApplicationGraph, changed: readonly GeneratedApplicationReactiveArtifact[]): void {
  const next = emissions.get(changed);
  if (!next?.body) fail('output');
  if (!next.body.completion.completed) fail('output-incomplete');
  const owner = localDevReactiveBuildOwnerIdentity();
  if (!owner || next.owner !== owner) fail('output-owner');
  if (!next.revision || latestOutputs.get(owner) !== next.revision) fail('output-stale');
  assertLocalDevReactiveQueryEmission(graph, next.body.queryNodeId);
  if (next.graph !== graph || graphDigest(graph) !== next.graphDigest) fail('output-generation');
  if (next.digest !== artifactDescriptorDigest(changed)) fail('output-changed');
  const expected = new Set(next.body.artifactNodeIds);
  if (changed.length !== expected.size || new Set(changed.map(artifact => artifact.nodeId)).size !== expected.size
    || changed.some(artifact => !expected.has(artifact.nodeId) || artifact.kind !== 'queryGateway')) fail('output-membership');
}

export interface LocalDevQueryArtifactCompositionCandidate {
  readonly kind: 'query-artifact-composition-candidate'; readonly artifacts: readonly GeneratedApplicationReactiveArtifact[];
  readonly changedArtifactCount: number; readonly remainingChecks: readonly string[];
}
const compositions = new WeakMap<LocalDevQueryArtifactCompositionCandidate, {
  readonly graph: ApplicationGraph;
  readonly changed: readonly GeneratedApplicationReactiveArtifact[];
}>();

/** Private source-produced descriptor origin only; no execution or generation grant. */
export function composeLocalDevQueryArtifacts(graph: ApplicationGraph,
  changed: readonly GeneratedApplicationReactiveArtifact[]): LocalDevQueryArtifactCompositionCandidate {
  assertStagedArtifacts(graph, changed);
  const artifacts = Object.freeze([...changed]);
  const result: LocalDevQueryArtifactCompositionCandidate = Object.freeze({ kind: 'query-artifact-composition-candidate', artifacts,
    changedArtifactCount: artifacts.length,
    remainingChecks: Object.freeze(['complete-runtime-bundle', 'joined-generations', 'immutable-execution-files',
      'generation-pins', 'selected-envelope', 'source-currentness', 'module-resolution', 'native-lowering']) });
  compositions.set(result, { graph, changed }); return result;
}

/** @internal Recheck the exact current staging candidate in its still-open warm
 * preparation before/after parent-side byte publication. A copy cannot supply
 * source origin, and a stale revision/closed scope cannot publish through it.
 * The returned descriptors grant neither selected authority nor byte custody. */
export function inspectLocalDevQueryArtifactComposition(value: LocalDevQueryArtifactCompositionCandidate): readonly GeneratedApplicationReactiveArtifact[] {
  const record = compositions.get(value); if (!record) return fail('output');
  assertStagedArtifacts(record.graph, record.changed);
  return record.changed;
}
