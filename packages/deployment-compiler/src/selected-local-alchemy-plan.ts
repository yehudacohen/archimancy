export { applicationLocalHatchetContributor, assertApplicationLocalHatchetContribution, applicationLocalHatchetAllocationFromContribution } from './local-hatchet-contribution.js';
import type { ApplicationGraph, ApplicationImplementationPlan, ApplicationPlan } from '@archimancy/core';
import { canonicalJsonV1String } from '@archimancy/core/canonical-json';
import { type ApplicationDeploymentEdge, type ApplicationDeploymentGraph, type ApplicationDeploymentNode, type ApplicationRuntimeAccessPlan, applicationDeploymentCanonicalJsonV1Policy } from '@archimancy/deployment-contract';
import { digestApplicationDeploymentValue, sha256Hex } from '@archimancy/deployment-contract/value-digest';
import { compileApplicationPlan } from './application-plan.js';
import { isIssuedApplicationImplementationExecutionRequirements,
  type ApplicationImplementationExecutionRequirements } from './implementation-contributions.js';
import { applicationProviderGuaranteesForGraph } from './provider-guarantees.js';
import { compileApplicationRuntimeAccessPlan } from './runtime-access-plan.js';
import { type ApplicationCompiledLocalRuntimeWorkloads, isIssuedLocalRuntimeWorkloadContributions } from './local-runtime-workload-contributions.js';

export type { NativeLocalWorkflowGatewayInput } from './local-workflow-gateway-plan.js';
export { compileLocalRuntimeWorkloadContributions, isIssuedLocalRuntimeWorkloadContributions, isIssuedLocalRuntimeWorkloadRebinding, applicationLocalRuntimePrivateCredentialProofs } from './local-runtime-workload-contributions.js';
export { type LocalDevelopmentMemberProcess, type LocalDevelopmentMemberUpdateResource, type LocalRuntimeMemberUpdate, localDevelopmentMemberProcess,
  localDevelopmentMemberUpdateResource, isRetainedLocalRuntimeProcess, localRuntimeMemberUpdates, localRuntimeRelocatedLaunchIds,
  rebindLocalRuntimeWorkloadArtifacts, registerLocalRuntimeMemberUpdates, retainUnchangedLocalRuntimeProcesses, selectLocalDevelopmentMemberProcesses } from './local-runtime-workload-contributions.js';
export type { ApplicationCompiledLocalRuntimeWorkloads } from './local-runtime-workload-contributions.js';
export { applicationLocalWorkloadDatabaseAccess, applicationLocalWorkloadDatabaseConnections } from './local-workload-database-access.js';

const deeplyFrozenPlainValues = new WeakSet<object>();
const plainObjectCheckers = new WeakMap<object, () => boolean>();
const alwaysUnchanged = () => true;

interface CapturedPlainObject {
  readonly input: object;
  readonly prototype: unknown;
  readonly keys: readonly string[];
  readonly values: readonly unknown[];
}

interface CapturedPlainArray {
  readonly input: readonly unknown[];
  readonly values: readonly unknown[];
}

interface CapturedPlainAccessor {
  readonly input: object;
  readonly key: string;
  readonly get: () => unknown;
  readonly value: string | number | boolean | null | object;
}

const plainAccessorField = Symbol('plain-accessor-field');

function readPlainField(input: object, key: string): { readonly value: unknown } | undefined {
  try { return { value: Reflect.get(input, key) }; } catch { return undefined; }
}

function isPlainPrimitive(value: unknown): value is string | number | boolean | null {
  return value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';
}

function createPlainDataChecker(
  objects: readonly CapturedPlainObject[],
  arrays: readonly CapturedPlainArray[],
  accessors: readonly CapturedPlainAccessor[],
): () => boolean {
  if (objects.length === 0 && arrays.length === 0 && accessors.length === 0) return alwaysUnchanged;
  return () => {
    for (let index = 0; index < objects.length; index++) {
      const entry = objects[index];
      if (!entry) continue;
      const { input, prototype, keys, values } = entry;
      if (Object.getPrototypeOf(input) !== prototype || Object.keys(input).length !== keys.length) return false;
      for (let cursor = 0; cursor < keys.length; cursor++) {
        const value = values[cursor];
        if (value === plainAccessorField) continue;
        const key = keys[cursor];
        if (key === undefined) return false;
        const field = Object.getOwnPropertyDescriptor(input, key);
        if (field?.enumerable !== true || !Object.hasOwn(field, 'value')
          || !Object.is(field.value, value) || !Object.is(Reflect.get(input, key), value)) return false;
      }
    }
    for (let index = 0; index < arrays.length; index++) {
      const entry = arrays[index];
      if (!entry) continue;
      const { input, values } = entry;
      if (Object.getPrototypeOf(input) !== Array.prototype || Object.keys(input).length !== values.length) return false;
      if (Object.getOwnPropertyDescriptor(input, 'length')?.value !== values.length) return false;
      for (let cursor = 0; cursor < values.length; cursor++) {
        const value = values[cursor];
        if (value === plainAccessorField) continue;
        const key = String(cursor);
        const field = Object.getOwnPropertyDescriptor(input, key);
        if (field?.enumerable !== true || !Object.hasOwn(field, 'value')
          || !Object.is(field.value, value) || !Object.is(Reflect.get(input, key), value)) return false;
      }
    }
    for (let index = 0; index < accessors.length; index++) {
      const entry = accessors[index];
      if (!entry) continue;
      const field = Object.getOwnPropertyDescriptor(entry.input, entry.key);
      if (field?.enumerable !== true || field.get !== entry.get) return false;
      const current = readPlainField(entry.input, entry.key);
      if (current === undefined || !Object.is(current.value, entry.value)) return false;
    }
    return true;
  };
}

function collectMutablePlainData(root: unknown): {
  readonly pure: boolean;
  readonly objects: CapturedPlainObject[];
  readonly arrays: CapturedPlainArray[];
  readonly accessors: CapturedPlainAccessor[];
} | undefined {
  const seen = new Set<object>();
  const inProgress: object[] = [];
  const objects: CapturedPlainObject[] = [];
  const arrays: CapturedPlainArray[] = [];
  const accessors: CapturedPlainAccessor[] = [];
  function visit(value: unknown): boolean | undefined {
    if (value === null || value === undefined || typeof value === 'string'
      || typeof value === 'number' || typeof value === 'boolean') return true;
    if (typeof value !== 'object') return undefined;
    if (deeplyFrozenPlainValues.has(value)) return true;
    if (inProgress.includes(value)) return undefined;
    if (seen.has(value)) return false;
    const prototype: unknown = Object.getPrototypeOf(value);
    const keys = Object.keys(value);
    const array = Array.isArray(value);
    if (array ? prototype !== Array.prototype || keys.length !== value.length
      || keys.some((key, index) => key !== String(index))
      : prototype !== null && prototype !== Object.prototype) return undefined;
    const frozen = Object.isFrozen(value);
    const capturedKeys: string[] | undefined = frozen || array ? undefined : [];
    const capturedValues: unknown[] | undefined = frozen ? undefined : [];
    let pure = frozen;
    seen.add(value);
    inProgress.push(value);
    for (const key of keys) {
      const field = Object.getOwnPropertyDescriptor(value, key);
      if (!field?.enumerable) {
        inProgress.pop();
        return undefined;
      }
      if (!Object.hasOwn(field, 'value')) {
        // Memoized enumerable getters (such as schema projections on the
        // ApplicationGraph) are comparable when the getter function, its
        // returned reference/primitive, and all mutable descendants stay identical.
        pure = false;
        if (typeof field.get !== 'function') {
          inProgress.pop();
          return undefined;
        }
        const current = readPlainField(value, key);
        if (!current) {
          inProgress.pop();
          return undefined;
        }
        if (isPlainPrimitive(current.value)) {
          accessors.push({ input: value, key, get: field.get, value: current.value });
        } else if (typeof current.value === 'object' && current.value !== null) {
          if (visit(current.value) === undefined) {
            inProgress.pop();
            return undefined;
          }
          accessors.push({ input: value, key, get: field.get, value: current.value });
        } else {
          inProgress.pop();
          return undefined;
        }
        capturedKeys?.push(key);
        capturedValues?.push(plainAccessorField);
        continue;
      }
      if (!Object.is(Reflect.get(value, key), field.value)) {
        inProgress.pop();
        return undefined;
      }
      const childPure = visit(field.value);
      if (childPure === undefined) {
        inProgress.pop();
        return undefined;
      }
      if (!childPure) pure = false;
      capturedKeys?.push(key);
      capturedValues?.push(field.value);
    }
    inProgress.pop();
    if (pure) deeplyFrozenPlainValues.add(value);
    if (capturedValues) {
      if (array) arrays.push({ input: value, values: capturedValues });
      else if (capturedKeys) objects.push({ input: value, prototype, keys: capturedKeys, values: capturedValues });
    }
    return pure;
  }
  const pure = visit(root);
  if (pure === undefined) return undefined;
  return { pure, objects, arrays, accessors };
}

function captureUnchangedPlainData(root: unknown): (() => boolean) | undefined {
  if (root !== null && typeof root === 'object') {
    if (deeplyFrozenPlainValues.has(root)) return alwaysUnchanged;
    const cached = plainObjectCheckers.get(root);
    if (cached?.()) return cached;
  }
  const collected = collectMutablePlainData(root);
  if (!collected) return undefined;
  if (collected.pure) return alwaysUnchanged;
  const checker = createPlainDataChecker(collected.objects, collected.arrays, collected.accessors);
  if (root !== null && typeof root === 'object') plainObjectCheckers.set(root, checker);
  return checker;
}

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function compareDeploymentNodes(left: ApplicationDeploymentNode, right: ApplicationDeploymentNode): number {
  return compareStrings(left.id, right.id) || compareStrings(left.kind, right.kind);
}

function compareDeploymentEdges(left: ApplicationDeploymentEdge, right: ApplicationDeploymentEdge): number {
  return compareStrings(left.from, right.from)
    || compareStrings(left.relationship, right.relationship)
    || compareStrings(left.to, right.to)
    || compareStrings(left.output ?? '', right.output ?? '');
}

function normalizeDeploymentNodeCanonicalJson(node: ApplicationDeploymentNode): string {
  return canonicalJsonV1String({
    ...node,
    capabilities: {
      ...node.capabilities,
      strategies: [...node.capabilities.strategies].sort(compareStrings),
    },
    outputs: [...node.outputs].sort((left, right) => compareStrings(left.name, right.name)),
  }, applicationDeploymentCanonicalJsonV1Policy);
}

function deploymentNodeStructureDigest(nodes: readonly ApplicationDeploymentNode[]): string {
  return digestApplicationDeploymentValue(nodes.map((node) => ({
    id: node.id,
    kind: node.kind,
    provider: node.provider,
    scope: node.scope,
    lifecycle: node.lifecycle,
    ...(node.clusterInfrastructure ? { clusterInfrastructure: node.clusterInfrastructure } : {}),
    outputs: node.outputs,
    // compileApplicationPlan reads only semanticNodeId, file, line and column
    // from node.source (and spec on kubernetesComposition nodes). Excluding
    // artifactPath preserves exact plan equivalence when local workload
    // artifacts rebind to a new publication directory.
    source: {
      ...(node.source.semanticNodeId !== undefined ? { semanticNodeId: node.source.semanticNodeId } : {}),
      ...(node.source.file !== undefined ? { file: node.source.file } : {}),
      ...(node.source.line !== undefined ? { line: node.source.line } : {}),
      ...(node.source.column !== undefined ? { column: node.source.column } : {}),
    },
    ...(node.kind === 'kubernetesComposition' ? { spec: node.spec } : {}),
  })));
}

interface SelectedLocalAlchemyBaselinePlan {
  readonly graph: ApplicationGraph;
  readonly graphDigest: string;
  readonly graphUnchanged: () => boolean;
  readonly implementationPlan: ApplicationImplementationPlan;
  readonly implementationPlanUnchanged: () => boolean;
  readonly profile: string;
  readonly workspaceRoot: string | undefined;
  readonly requirementsDigest: string;
  readonly runtimeAccess: ApplicationRuntimeAccessPlan;
  readonly runtimeAccessJson: string;
  readonly normalizedEdgesJson: string;
  readonly frozenNormalizedNodeJson: ReadonlyMap<ApplicationDeploymentNode, string>;
  readonly connectionDigest: string;
  readonly edgesDigest: string;
  readonly nodeStructureDigest: string;
  readonly plan: ApplicationPlan;
}

const baselinePlans = new WeakMap<ApplicationImplementationExecutionRequirements, SelectedLocalAlchemyBaselinePlan>();

/**
 * Pure, selected local Alchemy graph. Only compiler-issued contributions may
 * enter this plan; supervisor projections and caller-supplied resource JSON
 * cannot be promoted into lifecycle ownership. Admission/effects remain with
 * the API operation and its retained-state handoff.
 */
function deepFreezePlain(root: unknown): void {
  if (root === null || typeof root !== 'object') return;
  const seen = new Set<object>();
  const stack: object[] = [root];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current || seen.has(current)) continue;
    const prototype: unknown = Object.getPrototypeOf(current);
    const array = Array.isArray(current);
    if (array ? prototype !== Array.prototype : prototype !== Object.prototype && prototype !== null) continue;
    seen.add(current);
    for (const key of Object.keys(current)) {
      const descriptor = Object.getOwnPropertyDescriptor(current, key);
      if (descriptor?.enumerable && Object.hasOwn(descriptor, 'value')) {
        const child: unknown = descriptor.value;
        if (child !== null && typeof child === 'object') stack.push(child);
      }
    }
    if (!Object.isFrozen(current)) Object.freeze(current);
  }
}

export function compileSelectedLocalAlchemyApplicationPlan(input: {
  readonly graph: ApplicationGraph;
  readonly profile: string;
  readonly implementationPlan: ApplicationImplementationPlan;
  readonly requirements: ApplicationImplementationExecutionRequirements;
  readonly requirementsDigest: string;
  readonly workloads?: ApplicationCompiledLocalRuntimeWorkloads;
  /** Trusted compiler source package boundary for portable authored provenance. */
  readonly workspaceRoot?: string;
}): ApplicationPlan {
  const { graph, profile, implementationPlan, requirements, requirementsDigest } = input;
  if (!isIssuedApplicationImplementationExecutionRequirements(requirements, requirementsDigest)
    || graph.metadata.name !== requirements.application
    || implementationPlan.application !== graph.metadata.name || implementationPlan.profile.id !== profile
    || requirements.contributions.some(({ implementation }) => implementation.identity.canonical.application !== graph.metadata.name)) {
    throw new Error('SELECTED_LOCAL_ALCHEMY_ISSUANCE_INVALID');
  }
  const cached = baselinePlans.get(requirements);
  const reuseBaseline = cached !== undefined
    && cached.graph === graph
    && cached.implementationPlan === implementationPlan
    && cached.profile === profile
    && cached.workspaceRoot === input.workspaceRoot
    && cached.requirementsDigest === requirementsDigest
    && cached.implementationPlanUnchanged()
    && cached.graphUnchanged();
  if (!reuseBaseline && digestApplicationDeploymentValue(implementationPlan) !== requirements.implementationPlanDigest) {
    throw new Error('SELECTED_LOCAL_ALCHEMY_ISSUANCE_INVALID');
  }
  let graphDigest: string | undefined = reuseBaseline ? cached.graphDigest : undefined;
  if (input.workloads) {
    if (!isIssuedLocalRuntimeWorkloadContributions(input.workloads)
      || input.workloads.requirementsDigest !== requirementsDigest) {
      throw new Error('SELECTED_LOCAL_ALCHEMY_WORKLOADS_INVALID');
    }
    graphDigest ??= digestApplicationDeploymentValue(graph);
    if (input.workloads.graphDigest !== graphDigest) {
      throw new Error('SELECTED_LOCAL_ALCHEMY_WORKLOADS_INVALID');
    }
  }
  const contributions = [...requirements.contributions.map(({ contribution }) => contribution),
    ...(input.workloads ? [input.workloads.contribution] : [])];
  const nodes = contributions.flatMap(contribution => contribution.nodes);
  const edges = contributions.flatMap(contribution => contribution.edges);
  const claims = contributions.flatMap(contribution => contribution.physicalClaims ?? []);
  if (requirements.contributions.some(({ contribution }) => contribution.compositionFragments.length !== 0)
    || nodes.some(node => node.lifecycle.ownership !== 'external'
      && (!node.capabilities.alchemy || typeof node.spec.resourceType !== 'string'
        || !node.spec.resourceType.startsWith('alchemy/')))
    || nodes.filter(node => node.lifecycle.ownership !== 'external').some(node =>
      claims.filter(claim => claim.nodeId === node.id).length !== 1)) {
    throw new Error('SELECTED_LOCAL_ALCHEMY_RESOURCE_UNOWNED');
  }
  const connectionDigest = digestApplicationDeploymentValue({
    authority: 'alchemy', claims: [...claims].sort((a, b) => a.nodeId.localeCompare(b.nodeId)),
  });
  const edgesDigest = digestApplicationDeploymentValue(edges);
  const nodeStructureDigest = deploymentNodeStructureDigest(nodes);
  if (reuseBaseline
    && connectionDigest === cached.connectionDigest
    && edgesDigest === cached.edgesDigest
    && nodeStructureDigest === cached.nodeStructureDigest) {
    const metadataJson = canonicalJsonV1String({
      identity: { connection: { provider: 'alchemy/local', cluster: 'local', digest: connectionDigest },
        application: graph.metadata.name, controlPlaneNamespace: 'local', instance: graph.metadata.name, profile },
      mode: 'fresh', strategy: 'direct', sourceGraphDigest: cached.runtimeAccess.sourceGraphDigest,
      compilerVersion: '0.1.0',
    }, applicationDeploymentCanonicalJsonV1Policy);
    const nodeJsons = [...nodes]
      .sort(compareDeploymentNodes)
      .map((node) => cached.frozenNormalizedNodeJson.get(node) ?? normalizeDeploymentNodeCanonicalJson(node));
    const serialized = `{"apiVersion":"archimancy.deploymentGraph/v1alpha1","edges":${cached.normalizedEdgesJson},"kind":"ApplicationDeploymentGraph","metadata":${metadataJson},"nodes":[${nodeJsons.join(',')}],"runtimeAccess":${cached.runtimeAccessJson}}\n`;
    const deploymentDigest = `sha256:${sha256Hex(serialized)}`;
    return Object.freeze({
      ...cached.plan,
      physical: Object.freeze({
        ...cached.plan.physical,
        nativePlans: Object.freeze(cached.plan.physical.nativePlans.map((record) => Object.freeze({
          ...record,
          contentDigest: deploymentDigest,
        }))),
      }),
    });
  }
  const runtimeAccess = compileApplicationRuntimeAccessPlan({ graph, target: 'local', profile,
    ...(input.workspaceRoot ? { workspaceRoot: input.workspaceRoot } : {}) });
  const deployment: ApplicationDeploymentGraph = {
    apiVersion: 'archimancy.deploymentGraph/v1alpha1', kind: 'ApplicationDeploymentGraph',
    metadata: {
      identity: { connection: { provider: 'alchemy/local', cluster: 'local', digest: connectionDigest },
        application: graph.metadata.name, controlPlaneNamespace: 'local', instance: graph.metadata.name, profile },
      mode: 'fresh', strategy: 'direct', sourceGraphDigest: runtimeAccess.sourceGraphDigest,
      compilerVersion: '0.1.0',
    },
    runtimeAccess, nodes, edges,
  };
  const plan = compileApplicationPlan({ graph, deployment, target: 'local', lifecycleAuthority: 'alchemy',
    generatedAt: new Date(0).toISOString(), implementationPlan,
    ...(input.workspaceRoot ? { workspaceRoot: input.workspaceRoot } : {}),
    providerGuarantees: applicationProviderGuaranteesForGraph({ graph, target: 'local', profile }),
  });
  const graphUnchanged = captureUnchangedPlainData(graph);
  const implementationPlanUnchanged = captureUnchangedPlainData(implementationPlan);
  if (graphUnchanged && implementationPlanUnchanged) {
    deepFreezePlain(runtimeAccess);
    deepFreezePlain(plan);
    const frozenNormalizedNodeJson = new Map<ApplicationDeploymentNode, string>();
    for (const node of nodes) {
      if (captureUnchangedPlainData(node) === alwaysUnchanged) {
        frozenNormalizedNodeJson.set(node, normalizeDeploymentNodeCanonicalJson(node));
      }
    }
    const runtimeAccessJson = canonicalJsonV1String(runtimeAccess, applicationDeploymentCanonicalJsonV1Policy);
    const normalizedEdgesJson = canonicalJsonV1String(
      [...edges].sort(compareDeploymentEdges),
      applicationDeploymentCanonicalJsonV1Policy,
    );
    baselinePlans.set(requirements, {
      graph,
      graphDigest: graphDigest ?? digestApplicationDeploymentValue(graph),
      graphUnchanged,
      implementationPlan,
      implementationPlanUnchanged,
      profile,
      workspaceRoot: input.workspaceRoot,
      requirementsDigest,
      runtimeAccess,
      runtimeAccessJson,
      normalizedEdgesJson,
      frozenNormalizedNodeJson,
      connectionDigest,
      edgesDigest,
      nodeStructureDigest,
      plan,
    });
  }
  return plan;
}
