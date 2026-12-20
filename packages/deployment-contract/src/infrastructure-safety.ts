import { digestApplicationDeploymentValue } from './serialization.js';
import type {
  ApplicationClusterInfrastructureClaim,
  ApplicationDeploymentDiagnostic,
  ApplicationDeploymentGraph,
  ApplicationDeploymentNode,
} from './types.js';

const digestPattern = /^sha256:[a-f0-9]{64}$/;

export interface ApplicationClusterInfrastructureDiscoveryRequest {
  readonly graphIdentity: ApplicationDeploymentGraph['metadata']['identity'];
  readonly node: ApplicationDeploymentNode;
  readonly claim: ApplicationClusterInfrastructureClaim;
  readonly resourceType: string;
  readonly identity: string;
  readonly compatibilityDigest: string;
  /** Exact rendered provider resources; Secret values must already be redacted. */
  readonly resources: readonly Readonly<Record<string, unknown>>[];
}

/** A deterministic, redaction-safe claim owned by the concrete provider binding. */
export function deriveApplicationClusterInfrastructureClaim(
  node: ApplicationDeploymentNode,
): ApplicationClusterInfrastructureClaim {
  const configuration = node.spec && typeof node.spec === 'object' ? Reflect.get(node.spec, 'configuration') : undefined;
  const configuredName = configuration && typeof configuration === 'object' ? Reflect.get(configuration, 'name') : undefined;
  const configuredNamespace = configuration && typeof configuration === 'object' ? Reflect.get(configuration, 'namespace') : undefined;
  const resourceType = typeof Reflect.get(node.spec, 'resourceType') === 'string' ? String(Reflect.get(node.spec, 'resourceType')) : node.kind;
  const identity = typeof configuredName === 'string' && configuredName.trim()
    ? `${typeof configuredNamespace === 'string' && configuredNamespace.trim() ? `${configuredNamespace}/` : ''}${configuredName}`
    : node.id;
  const compatibilityDigest = digestApplicationDeploymentValue({
    connectionDigest: node.scope.connectionDigest,
    provider: node.provider,
    resourceType,
    infrastructure: node.infrastructure,
  });
  const claim: ApplicationClusterInfrastructureClaim = {
    apiVersion: 'archimancy.clusterInfrastructure/v1alpha1', id: node.id, resourceType, scope: 'cluster',
    provider: node.provider, identity, compatibilityDigest,
    ownership: node.lifecycle.ownership, adoption: 'none', verdict: 'allowed',
    effects: [`reconcile ${resourceType} ${identity}`],
    cleanupOwner: `${node.provider.interface}/${node.provider.implementation}`,
    rollbackBoundary: 'before-cluster-infrastructure-effect',
  };
  return claim;
}

/** Cluster-scoped generated resources require a provider-owned claim. */
export function applicationDeploymentNodeRequiresClusterInfrastructureClaim(node: ApplicationDeploymentNode): boolean {
  if (node.lifecycle.ownership === 'external') return false;
  return node.infrastructure?.scope === 'cluster';
}

/**
 * Checks the provider-owned admission envelope before any lifecycle adapter is
 * allowed to apply a cluster-scoped installation. This is deliberately
 * provider-neutral: CNI, ingress, storage, operators, registries and identity
 * controllers all use the same ownership and retained-state boundary.
 */
export function validateApplicationClusterInfrastructure(
  graph: ApplicationDeploymentGraph,
): readonly ApplicationDeploymentDiagnostic[] {
  const diagnostics: ApplicationDeploymentDiagnostic[] = [];
  for (const node of graph.nodes) {
    if ((node.kind === 'kubernetesDirect' || node.kind === 'kubernetesComposition') && !node.infrastructure) {
      diagnostics.push({ severity: 'error', code: 'DEPLOYMENT_INFRASTRUCTURE_UNSAFE', message: `Infrastructure ${node.id}: typed provider infrastructure semantics are missing.`, nodeId: node.id });
      continue;
    }
    if (applicationDeploymentNodeRequiresClusterInfrastructureClaim(node) && (!node.clusterInfrastructure || node.clusterInfrastructure.length === 0)) {
      diagnostics.push({ severity: 'error', code: 'DEPLOYMENT_INFRASTRUCTURE_UNSAFE', message: `Infrastructure ${node.id}: provider-owned cluster infrastructure claim is missing.`, nodeId: node.id });
      continue;
    }
    for (const claim of node.clusterInfrastructure ?? []) {
      validateClaim(claim, node, diagnostics);
    }
  }
  return diagnostics;
}

/** Returns whether a claim is safe to pass to a lifecycle adapter. */
export function applicationClusterInfrastructureIsAdmitted(
  claim: ApplicationClusterInfrastructureClaim,
): boolean {
  return claim.verdict === 'allowed' && claimSafetyErrors(claim).length === 0;
}

function validateClaim(
  claim: ApplicationClusterInfrastructureClaim,
  node: ApplicationDeploymentNode,
  diagnostics: ApplicationDeploymentDiagnostic[],
): void {
  if (claim.provider.interface !== node.provider.interface || claim.provider.implementation !== node.provider.implementation || claim.provider.version !== node.provider.version) {
    diagnostics.push({ severity: 'error', code: 'DEPLOYMENT_INFRASTRUCTURE_UNSAFE', message: `Infrastructure ${node.id}: claim provider must be the concrete node provider.`, nodeId: node.id });
  }
  const derived = deriveApplicationClusterInfrastructureClaim(node);
  if (claim.identity !== derived.identity || claim.compatibilityDigest !== derived.compatibilityDigest) {
    diagnostics.push({ severity: 'error', code: 'DEPLOYMENT_INFRASTRUCTURE_UNSAFE', message: `Infrastructure ${node.id}: identity and compatibility must be derived from canonical provider inputs.`, nodeId: node.id });
  }
  for (const message of claimSafetyErrors(claim)) {
    diagnostics.push({ severity: 'error', code: 'DEPLOYMENT_INFRASTRUCTURE_UNSAFE', message: `Infrastructure ${node.id}: ${message}`, nodeId: node.id });
  }
}

function claimSafetyErrors(claim: ApplicationClusterInfrastructureClaim): string[] {
  const errors = validateClaimShape(claim);
  const incumbent = claim.incumbent;
  if (!incumbent) {
    if (claim.adoption !== 'none') {
      errors.push('A clean cluster-scoped installation cannot declare adoption without an incumbent.');
    }
    if (claim.verdict !== 'allowed') {
      errors.push('A clean installation must be admitted when no incumbent was discovered.');
    }
    return errors;
  }
  const providerMatches = sameProvider(claim.provider, incumbent.provider);
  const identityMatches = claim.identity === incumbent.identity;
  const compatibilityMatches = claim.compatibilityDigest === incumbent.compatibilityDigest;
  if (claim.adoption === 'none') {
    errors.push('An incumbent requires an explicit exact adoption or retained-state migration record.');
  }
  if (claim.adoption === 'exact' && (!providerMatches || !identityMatches || !compatibilityMatches)) {
    errors.push('Exact adoption is allowed only for the same provider, identity, and compatibility digest.');
  }
  if (claim.adoption === 'retained-state-migration') {
    const migration = claim.migration;
    if (!migration || migration.sourceIdentity !== incumbent.identity || migration.targetIdentity !== claim.identity
      || migration.sourceCompatibilityDigest !== incumbent.compatibilityDigest
      || migration.targetCompatibilityDigest !== claim.compatibilityDigest
      || !migration.sourceStateIdentity || !migration.targetStateIdentity) {
      errors.push('Retained-state adoption requires an exact source/target migration record.');
    }
  }
  if (claim.ownership === 'external' && claim.adoption !== 'exact' && claim.adoption !== 'retained-state-migration') {
    errors.push('External infrastructure cannot be created or adopted without an explicit retained-state record.');
  }
  if ((!providerMatches || !identityMatches || !compatibilityMatches) && claim.verdict === 'allowed' && claim.adoption !== 'retained-state-migration') {
    errors.push('Conflicting incumbent infrastructure must fail closed before mutation.');
  }
  return errors;
}

function validateClaimShape(claim: ApplicationClusterInfrastructureClaim): string[] {
  const errors: string[] = [];
  for (const [name, value] of Object.entries({ id: claim.id, resourceType: claim.resourceType, identity: claim.identity, cleanupOwner: claim.cleanupOwner, rollbackBoundary: claim.rollbackBoundary })) {
    if (typeof value !== 'string' || value.trim() === '') errors.push(`${name} must be non-empty.`);
  }
  if (claim.apiVersion !== 'archimancy.clusterInfrastructure/v1alpha1' || claim.scope !== 'cluster') errors.push('apiVersion and scope must identify cluster infrastructure.');
  if (!digestPattern.test(claim.compatibilityDigest)) errors.push('compatibilityDigest must be a full sha256 digest.');
  if (claim.effects.some((effect) => typeof effect !== 'string' || effect.trim() === '')) errors.push('effects must contain only non-empty descriptions.');
  if (claim.verdict === 'allowed' && claim.effects.length === 0) errors.push('an allowed claim must enumerate its effects.');
  if (claim.verdict === 'blocked' && claim.ownership === 'application' && claim.cleanupOwner.trim() === '') errors.push('blocked claims still require a cleanup owner.');
  if (claim.migration && (!claim.migration.recordId || !claim.migration.approvedBy
    || !claim.migration.sourceStateIdentity || !claim.migration.targetStateIdentity
    || !digestPattern.test(claim.migration.sourceCompatibilityDigest)
    || !digestPattern.test(claim.migration.targetCompatibilityDigest))) errors.push('migration record must include approval, identity fields, and full compatibility digests.');
  if (claim.discovery) {
    if (claim.discovery.apiVersion !== 'archimancy.clusterInfrastructureDiscovery/v1alpha1'
      || claim.discovery.nodeId !== claim.id
      || claim.discovery.desiredCompatibilityDigest !== claim.compatibilityDigest
      || !digestPattern.test(claim.discovery.claimDigest)
      || !digestPattern.test(claim.discovery.providerBindingDigest)
      || !digestPattern.test(claim.discovery.authorityProof)
      || !claim.discovery.clusterIdentity || !claim.discovery.providerBindingIdentity
      || !claim.discovery.nonce || !Date.parse(claim.discovery.observedAt)
      || !Date.parse(claim.discovery.expiresAt)) {
      errors.push('provider discovery receipt identity, digest, time, and authority proof must be complete.');
    }
    if (claim.discovery.adoption !== claim.adoption || claim.discovery.verdict !== claim.verdict) {
      errors.push('claim adoption and verdict must match the provider discovery receipt.');
    }
  }
  return errors;
}

function sameProvider(left: ApplicationClusterInfrastructureClaim['provider'], right: ApplicationClusterInfrastructureClaim['provider']): boolean {
  return left.interface === right.interface && left.implementation === right.implementation && left.version === right.version;
}
