// typecast-file-boundary: TypeKro planning Outputs and materialized resources are validated at this deployment adapter before typed reconstruction.
import { validateKubernetesRuntimeAccessParity } from '@archimancy/deployment-compiler/runtime-access-parity';
import {
  type ApplicationClusterInfrastructureDiscoveryReceipt,
  type ApplicationDeploymentGraph,
  type ApplicationDeploymentNode,
  applicationDeploymentNodeRequiresClusterInfrastructureClaim,
  digestApplicationDeploymentValue,
  isApplicationOperationCatalogStateNode,
  validateApplicationDeploymentGraph,
} from "@archimancy/deployment-contract";
import {
  assertApplicationKubernetesInfrastructureSafetyCapability,
  bindKubernetesInfrastructureDiscoveryMetadata,
} from '@archimancy/deployment-provider-kubernetes';
import {
  ARTIFACT_PLAN_VERSION,
  canonicalDigest,
  decodeDirectArtifactExecutionRecord,
  decodeKroArtifactBundle,
  encodeDirectArtifactExecutionRecord,
  type PlanValue,
  SEMANTIC_PLAN_VERSION,
} from "typekro/experimental/planning";
import { copyResourceMetadata } from "typekro/alchemy";
import {
  type AdaptApplicationDeploymentToTypeKroRequest,
  type AdaptedTypeKroDeployment,
  type ApplicationTypeKroDeclaration,
  normalizeTypeKroDiagnostic,
  type TypeKroCompositionBinding,
  type TypeKroDeclarationGroup,
  type TypeKroSemanticPlanEvidence,
} from "./types.js";

const supportedTypeKroVersion = "0.54.0";
const supportedSemanticPlanVersion = 1;
const supportedArtifactPlanVersion = 1;
const adapterCompatibility: AdaptedTypeKroDeployment["adapter"] = {
  typekro: "0.54.0",
  semanticPlanVersion: 1,
  artifactPlanVersion: 1,
};

export async function adaptApplicationDeploymentToTypeKro(
  request: AdaptApplicationDeploymentToTypeKroRequest,
): Promise<AdaptedTypeKroDeployment> {
  assertTypeKroCompatibility();
  assertValidGraph(request.graph);
  const rootNode = applicationRoot(request.graph);
  assertComposition(rootNode, request.root);
  const root = await declarationGroup(
    rootNode,
    request.graph.metadata.strategy,
    request.root,
  );

  const directNodes = request.graph.nodes
    .filter((node) => node.kind === "kubernetesDirect")
    .sort((left, right) => left.id.localeCompare(right.id));
  const suppliedDirect = request.direct ?? {};
  const direct: TypeKroDeclarationGroup[] = [];
  for (const node of directNodes) {
    const binding = suppliedDirect[node.id];
    if (!binding) {
      throw new Error(
        `Deployment node ${node.id} is direct-only but has no TypeKro composition binding.`,
      );
    }
    assertComposition(node, binding);
    direct.push(await declarationGroup(node, "direct", binding));
  }
  const unexpected = Object.keys(suppliedDirect).filter(
    (nodeId) => !directNodes.some((node) => node.id === nodeId),
  );
  if (unexpected.length > 0) {
    throw new Error(
      `TypeKro direct bindings have no deployment nodes: ${unexpected.sort().join(", ")}.`,
    );
  }

  const infrastructureNodes = directNodes.filter(applicationDeploymentNodeRequiresClusterInfrastructureClaim);
  const infrastructureSafety = request.infrastructureSafety;
  if (infrastructureNodes.length > 0) {
    assertApplicationKubernetesInfrastructureSafetyCapability(infrastructureSafety);
  }
  const infrastructureReceipts: ApplicationClusterInfrastructureDiscoveryReceipt[] = [];
  for (const node of infrastructureNodes) {
    const claim = node.clusterInfrastructure?.[0];
    const groupIndex = direct.findIndex((candidate) => candidate.deploymentNodeId === node.id);
    const group = direct[groupIndex];
    if (!claim || node.clusterInfrastructure?.length !== 1 || !group || !infrastructureSafety) {
      throw new Error(`Deployment node ${node.id} has no exact provider-owned infrastructure claim and declaration group.`);
    }
    const declarations = group.declarations.map((declaration) => {
      const resource = portableRecord(declaration.props.resource);
      if (!resource) throw new Error(`TypeKro declaration ${declaration.id} has no discoverable Kubernetes resource.`);
      const stamped = bindKubernetesInfrastructureDiscoveryMetadata(
        resource,
        { node, claim, compatibilityDigest: claim.compatibilityDigest },
        infrastructureSafety,
      );
      copyResourceMetadata(resource, stamped);
      const artifactExecutionRecord = declaration.props.artifactExecutionRecord;
      if (typeof artifactExecutionRecord !== 'string' || !artifactExecutionRecord) {
        throw new Error(`Infrastructure declaration ${declaration.id} lacks a canonical direct execution record.`);
      }
      return {
        ...declaration,
        props: {
          ...declaration.props,
          resource: stamped,
          artifactExecutionRecord: bindDirectExecutionMetadata(artifactExecutionRecord, resource, stamped),
        } as typeof declaration.props,
      };
    });
    direct[groupIndex] = {
      ...group,
      declarations,
      declarationDigest: digestApplicationDeploymentValue(
        adaptTypeKroDeploymentEvidenceCanonicalJsonV1(declarations.map(declarationEvidence)),
      ),
    };
    const resourceType = claim.resourceType;
    const receipt = await infrastructureSafety.discover({
      graphIdentity: request.graph.metadata.identity,
      node,
      claim,
      resourceType,
      identity: claim.identity,
      compatibilityDigest: claim.compatibilityDigest,
      resources: declarations.map((declaration) => portableRecord(portableRecord(declaration.props)?.resource) ?? {}),
    });
    if (receipt.verdict !== 'allowed') {
      throw new Error(blockedInfrastructureDiscoveryMessage(node.id, claim.identity, receipt));
    }
    infrastructureReceipts.push(receipt);
  }

  assertProviderRuntimeAccessParity(request.graph, rootNode, direct);

  assertArtifactCoverage(request.graph, [root, ...direct]);
  assertGlobalDeclarationIdentity([root, ...direct]);
  const declarations = materializationDeclarations(request.graph, [
    root,
    ...direct,
  ]);
  const materializationDigest = digestApplicationDeploymentValue(
    adaptTypeKroDeploymentEvidenceCanonicalJsonV1(
      declarations.map(declarationEvidence),
    ),
  );
  const evidence = {
    adapter: adapterCompatibility,
    graphDigest: digestApplicationDeploymentValue(request.graph),
    groups: [root, ...direct].map((group) => ({
      deploymentNodeId: group.deploymentNodeId,
      strategy: group.strategy,
      declarationDigest: group.declarationDigest,
      semanticPlan: group.semanticPlan,
    })),
    infrastructureReceipts,
    materializationDigest,
  };
  return {
    adapter: adapterCompatibility,
    root,
    direct,
    declarations,
    declarationCount: declarations.length,
    materializationDigest,
    evidenceDigest: digestApplicationDeploymentValue(evidence),
    infrastructureReceipts,
  };
}

function blockedInfrastructureDiscoveryMessage(
  nodeId: string,
  expectedIdentity: string,
  receipt: ApplicationClusterInfrastructureDiscoveryReceipt,
): string {
  const incumbents = receipt.resources.filter((resource) => resource.presence === 'present');
  const observations = incumbents.slice(0, 12).map((resource) => JSON.stringify({
    apiVersion: resource.apiVersion,
    kind: resource.kind,
    ...(resource.namespace ? { namespace: resource.namespace } : {}),
    name: resource.name,
    uid: resource.uid,
    resourceVersion: resource.resourceVersion,
    relationship: resource.relationship,
    ownership: resource.ownership ?? null,
    providerInfrastructureIdentity: resource.providerInfrastructureIdentity ?? null,
    compatibilityDigest: resource.compatibilityDigest ?? null,
    providerBindingDigest: resource.providerBindingDigest ?? null,
    stateIdentity: resource.stateIdentity ?? null,
  }));
  const omitted = incumbents.length - observations.length;
  return `Provider discovery blocked cluster infrastructure ${nodeId}: `
    + `expected identity ${JSON.stringify(expectedIdentity)}, compatibility ${receipt.desiredCompatibilityDigest}, `
    + `provider binding ${receipt.providerBindingDigest}; `
    + `${incumbents.length} incumbent resource(s) ${observations.join(', ')}`
    + (omitted > 0 ? `, ${omitted} more` : '')
    + '. Exact adoption or authorized retained-state migration is required before effects.';
}

function portableRecord(value: unknown): Readonly<Record<string, unknown>> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Readonly<Record<string, unknown>>
    : undefined;
}

function assertProviderRuntimeAccessParity(
  graph: ApplicationDeploymentGraph,
  rootNode: ApplicationDeploymentNode,
  direct: readonly TypeKroDeclarationGroup[],
): void {
  const rootResources = rootNode.kind === 'kubernetesComposition'
    ? rootNode.spec.materialized?.resources ?? []
    : [];
  const deploymentNodeIds = [...new Set(graph.runtimeAccess.workloads.flatMap(({ kubernetes }) =>
    kubernetes?.materialization.authority === 'provider-direct'
      ? [kubernetes.materialization.deploymentNodeId]
      : []))].sort();
  const findings = deploymentNodeIds.flatMap((deploymentNodeId) => {
    const group = direct.find((candidate) => candidate.deploymentNodeId === deploymentNodeId);
    const directResources = group?.declarations.map((declaration) =>
      declaration.props.resource) ?? [];
    return validateKubernetesRuntimeAccessParity(
      graph.runtimeAccess,
      [...rootResources, ...directResources],
      { materializationAuthority: 'provider-direct', deploymentNodeId },
    );
  });
  if (findings.length > 0) {
    throw new Error(
      `TypeKro provider runtime-access materialization does not match the canonical enforcement envelope:\n${findings
        .map((finding) => `- [${finding.code}] ${finding.message}`)
        .join('\n')}`,
    );
  }
}

function assertArtifactCoverage(
  graph: ApplicationDeploymentGraph,
  groups: readonly TypeKroDeclarationGroup[],
): void {
  const groupIds = new Set(groups.map((group) => group.deploymentNodeId));
  const artifacts = new Map(
    graph.nodes
      .filter(
        (node) =>
          node.kind === "artifact" ||
          node.kind === "kubernetesDirect" ||
          (node.kind === "externalProvider" &&
            node.provider.interface === "Secret" &&
            node.provider.implementation ===
              "alchemy-kubernetes-generated-secret" &&
            node.spec.resourceType === "kubernetesGeneratedSecret") ||
          isApplicationOperationCatalogStateNode(node),
      )
      .map((node) => [node.id, node]),
  );
  const expected = new Set(
    graph.edges
      .filter(
        (edge) =>
          edge.relationship === "requiresOutput" &&
          edge.output &&
          artifacts.has(edge.from) &&
          groupIds.has(edge.to),
      )
      .map((edge) => artifactUseKey(edge.to, edge.from, edge.output ?? "")),
  );
  const actual = new Set<string>();
  for (const group of groups) {
    for (const declaration of group.declarations) {
      const requirements = new Map(
        (declaration.artifactRequirements ?? []).map((requirement) => [
          requirement.id,
          requirement,
        ]),
      );
      for (const use of declaration.artifactOutputUses ?? []) {
        const artifact = artifacts.get(use.requirementId);
        if (!artifact) {
          throw new Error(
            `TypeKro declaration ${declaration.id} consumes undeclared deployment artifact ${use.requirementId}.${use.output}.`,
          );
        }
        if (!artifact.outputs.some((output) => output.name === use.output)) {
          throw new Error(
            `TypeKro declaration ${declaration.id} consumes undeclared output ${use.requirementId}.${use.output}.`,
          );
        }
        const requirement = requirements.get(use.requirementId);
        if (!requirement?.outputs.includes(use.output)) {
          throw new Error(
            `TypeKro declaration ${declaration.id} uses ${use.requirementId}.${use.output} without carrying its artifact requirement.`,
          );
        }
        actual.add(
          artifactUseKey(group.deploymentNodeId, use.requirementId, use.output),
        );
      }
    }
  }
  const missing = [...expected].filter((key) => !actual.has(key)).sort();
  const unexpected = [...actual].filter((key) => !expected.has(key)).sort();
  if (missing.length > 0 || unexpected.length > 0) {
    throw new Error(
      [
        missing.length > 0
          ? `Deployment artifact outputs missing from TypeKro composition: ${missing.join(", ")}.`
          : "",
        unexpected.length > 0
          ? `TypeKro artifact outputs missing from deployment graph: ${unexpected.join(", ")}.`
          : "",
      ]
        .filter(Boolean)
        .join("\n"),
    );
  }
}

function artifactUseKey(
  deploymentNodeId: string,
  requirementId: string,
  output: string,
): string {
  return `${deploymentNodeId}:${requirementId}.${output}`;
}

function assertTypeKroCompatibility(): void {
  if (
    SEMANTIC_PLAN_VERSION !== supportedSemanticPlanVersion ||
    ARTIFACT_PLAN_VERSION !== supportedArtifactPlanVersion
  ) {
    throw new Error(
      `Unsupported TypeKro planning contracts: semantic=${SEMANTIC_PLAN_VERSION}, artifact=${ARTIFACT_PLAN_VERSION}; Archimancy ${supportedTypeKroVersion} adapter requires semantic=1 and artifact=1.`,
    );
  }
}

function assertValidGraph(graph: ApplicationDeploymentGraph): void {
  const validation = validateApplicationDeploymentGraph(graph);
  if (!validation.valid) {
    throw new Error(
      `Cannot adapt an invalid ApplicationDeploymentGraph:\n${validation.diagnostics
        .map((diagnostic) => `- [${diagnostic.code}] ${diagnostic.message}`)
        .join("\n")}`,
    );
  }
}

function applicationRoot(
  graph: ApplicationDeploymentGraph,
): ApplicationDeploymentNode {
  const roots = graph.nodes.filter(
    (node) => node.kind === "kubernetesComposition",
  );
  if (roots.length !== 1) {
    throw new Error(
      `ApplicationDeploymentGraph must contain exactly one kubernetesComposition root; found ${roots.length}.`,
    );
  }
  const root = roots[0];
  if (!root) throw new Error("ApplicationDeploymentGraph has no root composition.");
  return root;
}

function assertComposition(
  node: ApplicationDeploymentNode,
  binding: TypeKroCompositionBinding,
): void {
  if (
    node.kind !== "kubernetesComposition" &&
    node.kind !== "kubernetesDirect"
  ) {
    throw new Error(`Deployment node ${node.id} is not a TypeKro composition.`);
  }
  if (node.spec.compositionId !== binding.compositionId) {
    throw new Error(
      `Deployment node ${node.id} expects composition ${node.spec.compositionId}, but binding provides ${binding.compositionId}.`,
    );
  }
}

async function declarationGroup(
  node: ApplicationDeploymentNode,
  strategy: "direct" | "kro",
  binding: TypeKroCompositionBinding,
): Promise<TypeKroDeclarationGroup> {
  const inspection = binding.inspect();
  let plan: ReturnType<TypeKroCompositionBinding["plan"]>;
  try {
    plan = binding.plan();
  } catch (error) {
    throw semanticPlanningFailure(node.id, error);
  }
  const diagnostics = [...inspection.diagnostics, ...plan.diagnostics].map(
    normalizeTypeKroDiagnostic,
  );
  const errors = diagnostics.filter(
    (diagnostic) => diagnostic.severity === "error",
  );
  if (errors.length > 0) {
    throw new Error(
      `TypeKro semantic plan for ${node.id} is invalid:\n${errors
        .map((diagnostic) => `- [${diagnostic.code}] ${diagnostic.message}`)
        .join("\n")}`,
    );
  }
  const declarations = applyDeploymentLifecycle(
    node,
    (await binding.declarations(strategy)).map(
      portableResourceGraphDefinitionDeclaration,
    ),
  );
  assertDeclarationTopology(node.id, strategy, declarations);
  const semanticPlan: TypeKroSemanticPlanEvidence = {
    version: plan.version,
    composition: plan.composition.name,
    inputDigest: plan.inputDigest,
    semanticContentDigest: plan.semanticContentDigest,
    planIdentityDigest: plan.planIdentityDigest,
    nodeCount: plan.nodes.length,
    edgeCount: plan.edges.length,
    diagnostics,
  };
  return {
    deploymentNodeId: node.id,
    strategy,
    declarations,
    spec: plan.spec,
    outputs: plan.outputs,
    declarationDigest: digestApplicationDeploymentValue(
      adaptTypeKroDeploymentEvidenceCanonicalJsonV1(
        declarations.map(declarationEvidence),
      ),
    ),
    semanticPlan,
  };
}

function semanticPlanningFailure(nodeId: string, error: unknown): Error {
  const diagnostics =
    error && typeof error === "object"
      ? Reflect.get(Reflect.get(error, "context") ?? {}, "diagnostics")
      : undefined;
  if (!Array.isArray(diagnostics)) {
    if (error instanceof Error) {
      return new Error(
        `TypeKro semantic planning failed for ${nodeId}: ${error.message}`,
        { cause: error },
      );
    }
    return new Error(
      `TypeKro semantic planning failed for ${nodeId}: ${String(error)}`,
      { cause: error },
    );
  }
  const rendered = diagnostics
    .filter(
      (diagnostic): diagnostic is {
        readonly code: string;
        readonly message: string;
        readonly path?: string;
        readonly severity?: string;
      } =>
        diagnostic !== null &&
        typeof diagnostic === "object" &&
        typeof Reflect.get(diagnostic, "code") === "string" &&
        typeof Reflect.get(diagnostic, "message") === "string",
    )
    .map(
      (diagnostic) =>
        `- [${diagnostic.code}] ${diagnostic.message}${
          diagnostic.path ? ` (${diagnostic.path})` : ""
        }`,
    );
  if (rendered.length === 0) {
    const message =
      error instanceof Error ? error.message : "TypeKro rejected the plan.";
    return new Error(
      `TypeKro semantic planning failed for ${nodeId}: ${message}`,
      { cause: error },
    );
  }
  return new Error(
    `TypeKro semantic planning failed for ${nodeId}:\n${rendered.join("\n")}`,
    { cause: error },
  );
}

/**
 * TypeKro's Alchemy contract is explicitly state-rehydratable, but a freshly
 * generated RGD declaration still carries an Enhanced proxy. TypeKro 0.33's
 * artifact-binding migration sends that proxy directly through
 * @kubernetes/client-node's typed ObjectMeta serializer; reads of absent array
 * fields such as ownerReferences then become reference proxies and crash the
 * serializer. Use the declaration's canonical JSON manifest at this portable
 * adapter boundary. TypeKro reconstructs the registered RGD readiness strategy
 * from its artifact bundle before the normal deployment.
 */
function portableResourceGraphDefinitionDeclaration(
  declaration: ApplicationTypeKroDeclaration,
): ApplicationTypeKroDeclaration {
  if (declaration.props.resource.kind !== "ResourceGraphDefinition") {
    return declaration;
  }
  const serialized = JSON.stringify(declaration.props.resource);
  // typecast: JSON is the declared Alchemy persistence boundary; the canonical
  // artifact bundle retains execution metadata while the resource field is the
  // ordinary Kubernetes manifest TypeKro already supports after state restore.
  // typecast: validation restores TypeKro's resource type after JSON materialization.
  const resource = JSON.parse(serialized) as typeof declaration.props.resource;
  return {
    ...declaration,
    props: {
      ...declaration.props,
      resource,
    },
  };
}

function applyDeploymentLifecycle(
  node: ApplicationDeploymentNode,
  declarations: readonly ApplicationTypeKroDeclaration[],
): readonly ApplicationTypeKroDeclaration[] {
  const retainGroup =
    node.lifecycle.ownership === "shared" ||
    node.lifecycle.deletion === "retain" ||
    node.lifecycle.deletion === "orphan" ||
    node.lifecycle.deletion === "none";
  return declarations.map((declaration) => {
    const retain =
      retainGroup || isTypeKroSharedSupportingDeclaration(declaration);
    if (!retain || declaration.props.retain === true) return declaration;
    return {
      ...declaration,
      props: {
        ...declaration.props,
        retain: true,
      },
    };
  });
}

/**
 * TypeKro singleton owners are deliberately outside a consumer instance's
 * lifecycle. A separate Alchemy stack cannot prove that it is the last
 * consumer, so it must drop only its state entry during destroy. Retain the
 * owner RGD/instance and any hoisted Namespace on which that owner depends.
 */
function isTypeKroSharedSupportingDeclaration(
  declaration: ApplicationTypeKroDeclaration,
): boolean {
  const encoded = declaration.props.kroArtifactBundle;
  const operationId = declaration.props.kroArtifactOperationId;
  if (!encoded || !operationId) return false;

  const bundle = decodeKroArtifactBundle(encoded);
  const operations = new Map(
    bundle.operations.map((operation) => [operation.id, operation]),
  );
  const operation = operations.get(operationId);
  if (!operation) {
    throw new Error(
      `TypeKro declaration ${declaration.id} references missing bundle operation ${operationId}.`,
    );
  }
  if (
    operation.role === "singleton-owner-rgd" ||
    operation.role === "singleton-owner-instance"
  ) {
    return true;
  }
  if (operation.role !== "hoisted-namespace") return false;

  const singletonDependencies = new Set<string>();
  const visit = (id: string): void => {
    if (singletonDependencies.has(id)) return;
    singletonDependencies.add(id);
    for (const dependency of operations.get(id)?.dependencies ?? []) {
      visit(dependency);
    }
  };
  for (const candidate of bundle.operations) {
    if (
      candidate.role === "singleton-owner-rgd" ||
      candidate.role === "singleton-owner-instance"
    ) {
      visit(candidate.id);
    }
  }
  return singletonDependencies.has(operationId);
}

function assertDeclarationTopology(
  nodeId: string,
  strategy: "direct" | "kro",
  declarations: readonly ApplicationTypeKroDeclaration[],
): void {
  if (declarations.length === 0) {
    throw new Error(`TypeKro composition ${nodeId} emitted no declarations.`);
  }
  const seen = new Set<string>();
  for (const declaration of declarations) {
    if (!declaration.id.trim()) {
      throw new Error(`TypeKro composition ${nodeId} emitted an empty declaration id.`);
    }
    if (seen.has(declaration.id)) {
      throw new Error(
        `TypeKro composition ${nodeId} emitted duplicate declaration ${declaration.id}.`,
      );
    }
    for (const dependency of declaration.dependsOn) {
      if (!seen.has(dependency)) {
        throw new Error(
          `TypeKro declaration ${declaration.id} depends on ${dependency}, which is missing or not topologically earlier.`,
        );
      }
    }
    for (const dependency of declaration.schedulingDependsOn ?? []) {
      if (!seen.has(dependency)) {
        throw new Error(
          `TypeKro declaration ${declaration.id} has scheduling dependency ${dependency}, which is missing or not topologically earlier.`,
        );
      }
    }
    if (
      strategy === "direct" &&
      declaration.props.deploymentStrategy !== "direct"
    ) {
      throw new Error(
        `TypeKro declaration ${declaration.id} uses ${declaration.props.deploymentStrategy}, expected ${strategy}.`,
      );
    }
    seen.add(declaration.id);
  }
}

function assertGlobalDeclarationIdentity(
  groups: readonly TypeKroDeclarationGroup[],
): void {
  const owners = new Map<string, string>();
  for (const group of groups) {
    for (const declaration of group.declarations) {
      const owner = owners.get(declaration.id);
      if (owner) {
        throw new Error(
          `TypeKro declaration id ${declaration.id} collides between deployment nodes ${owner} and ${group.deploymentNodeId}.`,
        );
      }
      owners.set(declaration.id, group.deploymentNodeId);
    }
  }
}

function materializationDeclarations(
  graph: ApplicationDeploymentGraph,
  groups: readonly TypeKroDeclarationGroup[],
): readonly ApplicationTypeKroDeclaration[] {
  const byNode = new Map(groups.map((group) => [group.deploymentNodeId, group]));
  const prerequisites = new Map<string, Set<string>>();
  for (const group of groups) prerequisites.set(group.deploymentNodeId, new Set());
  for (const edge of graph.edges) {
    if (
      edge.relationship !== "requiresReady" &&
      edge.relationship !== "installsApi" &&
      edge.relationship !== "owns"
    ) {
      continue;
    }
    if (byNode.has(edge.from) && byNode.has(edge.to)) {
      prerequisites.get(edge.to)?.add(edge.from);
    }
  }
  const ordered: TypeKroDeclarationGroup[] = [];
  const remaining = new Set(byNode.keys());
  while (remaining.size > 0) {
    const ready = [...remaining]
      .filter((nodeId) =>
        [...(prerequisites.get(nodeId) ?? [])].every(
          (dependency) => !remaining.has(dependency),
        ),
      )
      .sort();
    if (ready.length === 0) {
      throw new Error(
        `TypeKro deployment groups contain a dependency cycle: ${[...remaining].sort().join(", ")}.`,
      );
    }
    for (const nodeId of ready) {
      const group = byNode.get(nodeId);
      if (group) ordered.push(group);
      remaining.delete(nodeId);
    }
  }

  return ordered.flatMap((group) => group.declarations);
}

function bindDirectExecutionMetadata(
  encoded: string,
  originalResource: Readonly<Record<string, unknown>>,
  stampedResource: Readonly<Record<string, unknown>>,
): string {
  const record = decodeDirectArtifactExecutionRecord(encoded);
  const desired = record.artifact.desired;
  if (desired?.kind !== 'object') {
    throw new Error(`Infrastructure artifact ${record.artifact.id} has no object-shaped direct manifest.`);
  }
  const metadata = desired.entries.find(({ key }) => key === 'metadata')?.value;
  if (metadata?.kind !== 'object') {
    throw new Error(`Infrastructure artifact ${record.artifact.id} has no object-shaped metadata.`);
  }
  const originalMetadata = portableRecord(originalResource.metadata);
  const stampedMetadata = portableRecord(stampedResource.metadata);
  if (!stampedMetadata) throw new Error(`Infrastructure artifact ${record.artifact.id} has no stamped metadata.`);
  let nextMetadata: Extract<PlanValue, { kind: 'object' }> = metadata;
  for (const field of ['labels', 'annotations'] as const) {
    const before = portableRecord(originalMetadata?.[field]) ?? {};
    const after = portableRecord(stampedMetadata[field]) ?? {};
    const changes: Record<string, string> = {};
    for (const [key, value] of Object.entries(after)) {
      if (value === before[key]) continue;
      if (typeof value !== 'string') {
        throw new Error(`Infrastructure artifact ${record.artifact.id} has a non-string ${field} value.`);
      }
      changes[key] = value;
    }
    if (Object.keys(changes).length === 0) continue;
    const current = nextMetadata.entries.find(({ key }) => key === field)?.value;
    nextMetadata = upsertDirectPlanObject(nextMetadata, field, upsertDirectPlanStrings(current, changes, field));
  }
  const nextDesired = upsertDirectPlanObject(desired, 'metadata', nextMetadata);
  const { executionDigest: _prior, ...unsigned } = record;
  const next = { ...unsigned, artifact: { ...record.artifact, desired: nextDesired } };
  return encodeDirectArtifactExecutionRecord({ ...next, executionDigest: canonicalDigest(next) });
}

function upsertDirectPlanStrings(
  current: PlanValue | undefined,
  changes: Readonly<Record<string, string>>,
  field: string,
): PlanValue {
  if (current && current.kind !== 'object') {
    throw new Error(`Infrastructure artifact has non-object ${field} metadata in its direct record.`);
  }
  const entries = new Map((current?.entries ?? []).map(({ key, value }) => [key, value]));
  for (const [key, value] of Object.entries(changes)) entries.set(key, { kind: 'literal', value });
  return { kind: 'object', entries: [...entries].sort(([left], [right]) => left.localeCompare(right))
    .map(([key, value]) => ({ key, value })) };
}

function upsertDirectPlanObject(
  object: Extract<PlanValue, { kind: 'object' }>,
  key: string,
  value: PlanValue,
): Extract<PlanValue, { kind: 'object' }> {
  const entries = new Map(object.entries.map((entry) => [entry.key, entry.value]));
  entries.set(key, value);
  return { kind: 'object', entries: [...entries].sort(([left], [right]) => left.localeCompare(right))
    .map(([entryKey, entryValue]) => ({ key: entryKey, value: entryValue })) };
}

function declarationEvidence(
  declaration: ApplicationTypeKroDeclaration,
): Readonly<Record<string, unknown>> {
  return {
    id: declaration.id,
    dependsOn: declaration.dependsOn,
    schedulingDependsOn: declaration.schedulingDependsOn ?? [],
    orderingOnlyDependsOn: declaration.orderingOnlyDependsOn ?? [],
    deploymentStrategy: declaration.props.deploymentStrategy,
    namespace: declaration.props.namespace,
    resourceId: declaration.props.resourceId,
    artifactExecutionRecord: declaration.props.artifactExecutionRecord,
    kroArtifactBundle: declaration.props.kroArtifactBundle,
    kroArtifactOperationId: declaration.props.kroArtifactOperationId,
    retain: declaration.props.retain,
    namespaceEmptyGate: declaration.props.namespaceEmptyGate,
    namespaceOwnerRgd: declaration.props.namespaceOwnerRgd,
    artifactRequirements: declaration.artifactRequirements?.map((requirement) => ({
      id: requirement.id,
      kind: requirement.kind,
      outputs: requirement.outputs,
    })),
    artifactOutputUses: declaration.artifactOutputUses,
  };
}

/**
 * Canonical deployment values deliberately reject executable functions.
 * Alchemy Outputs are callable proxies, however, and TypeKro declarations can
 * legitimately carry them until deployment. Convert only Alchemy's public
 * expression protocol to inert evidence before it reaches Canonical JSON v1.
 */
export function adaptTypeKroDeploymentEvidenceCanonicalJsonV1(
  value: unknown,
): unknown {
  return adaptTypeKroEvidenceValue(value, new WeakMap<object, object>());
}

function adaptTypeKroEvidenceValue(
  value: unknown,
  seen: WeakMap<object, object>,
): unknown {
  if (value === null || (typeof value !== "object" && typeof value !== "function")) {
    return value;
  }
  const objectValue = value as object;
  if (Reflect.get(objectValue, Symbol.for("TypeKro.KubernetesRef")) === true) {
    const resourceId = Reflect.get(objectValue, "resourceId");
    const fieldPath = Reflect.get(objectValue, "fieldPath");
    if (
      typeof resourceId !== "string" || resourceId.length === 0 ||
      typeof fieldPath !== "string" || fieldPath.length === 0
    ) {
      throw new TypeError("TypeKro reference evidence has an invalid resource identity or field path.");
    }
    return {
      apiVersion: "typekro.reference/v1alpha1",
      resourceId,
      fieldPath,
    };
  }
  if (Reflect.has(objectValue, Symbol.for("alchemy/Expr"))) {
    const render = Reflect.get(
      objectValue,
      Symbol.for("nodejs.util.inspect.custom"),
    );
    if (typeof render !== "function") {
      throw new TypeError("Alchemy Output evidence does not expose a stable expression identity.");
    }
    const expression = Reflect.apply(render, objectValue, []);
    if (typeof expression !== "string" || expression.length === 0) {
      throw new TypeError("Alchemy Output evidence has an invalid expression identity.");
    }
    return {
      apiVersion: "alchemy.output/v1alpha1",
      expression,
    };
  }
  if (typeof value === "function") return value;
  const previous = seen.get(objectValue);
  if (previous) return previous;
  if (Array.isArray(value)) {
    const adapted: unknown[] = [];
    seen.set(objectValue, adapted);
    for (const entry of value) adapted.push(adaptTypeKroEvidenceValue(entry, seen));
    return adapted;
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return value;
  const adapted: Record<string, unknown> = {};
  seen.set(objectValue, adapted);
  for (const [key, entry] of Object.entries(value)) {
    adapted[key] = adaptTypeKroEvidenceValue(entry, seen);
  }
  return adapted;
}
// typecast-file-boundary: TypeKro planning Outputs and materialized resources are validated at this deployment adapter before typed reconstruction.
