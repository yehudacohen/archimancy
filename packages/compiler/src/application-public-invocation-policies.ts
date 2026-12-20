import { compileApplicationPublicInvocationNativeChildren } from './application-public-invocation-native-children.js';
import { canonicalJsonV1String, type ApplicationGraph, type ApplicationOperationCatalog } from '@archimancy/core';
import { createApplicationPublicInvocationPolicySet, type PublicInvocationPolicySet,
  type PostgresApplicationAuthorityRepository } from '@archimancy/operations';
import { compileApplicationOperationCatalog } from './application-operations/index.js';
import { selectedApplicationPublicInvocationConfiguration } from './application-profile-authority.js';
import { applicationPublicInvocationRouteIntents, publicInvocationContentDigest } from './application-public-invocation-declarations.js';

/** Inspectable compilation DATA. Only the exact in-process result has private
 * producer provenance; serialization/copy/digest never restores that proof. */
export interface CompiledApplicationPublicInvocationPolicies {
  readonly apiVersion: 'archimancy.compiled-public-invocation-policies/v2';
  readonly selectedProfile: string;
  readonly configurationDigest: string;
  readonly policySet: PublicInvocationPolicySet;
  readonly projectionDigest: string;
}
const issued = new WeakMap<CompiledApplicationPublicInvocationPolicies, {
  readonly graph: ApplicationGraph;
  readonly configuration: NonNullable<ReturnType<typeof selectedApplicationPublicInvocationConfiguration>>;
  readonly catalog: string;
  readonly revision: string;
  readonly predecessor?: string;
}>();
const unavailable = (): never => { throw new Error('PUBLIC_INVOCATION_COMPILED_BINDING_REQUIRED'); };

export function compileApplicationPublicInvocationPolicies(
  graph: ApplicationGraph, catalog: ApplicationOperationCatalog,
): CompiledApplicationPublicInvocationPolicies | undefined {
  // Merely reading declarations does not resolve or project their origins.
  const intents = applicationPublicInvocationRouteIntents(graph);
  if (intents.length === 0) return undefined;
  // Check the genuine selected graph/configuration BEFORE projecting origin.
  const configuration = selectedApplicationPublicInvocationConfiguration(graph);
  if (!configuration || canonicalJsonV1String(intents) !== canonicalJsonV1String(configuration.routes.map(
    ({ declaration, declarationDigest }) => ({ declaration, declarationDigest })))) return unavailable();
  const canonicalCatalog = compileApplicationOperationCatalog(graph, { revision: catalog.revision,
    ...(catalog.predecessor ? { predecessor: catalog.predecessor } : {}) });
  if (canonicalJsonV1String(catalog) !== canonicalJsonV1String(canonicalCatalog)) return unavailable();
  const policySet = createApplicationPublicInvocationPolicySet(catalog, configuration.routes.map(route => {
    const nativeChildren = compileApplicationPublicInvocationNativeChildren(graph, catalog, route.declaration.operationId);
    return { declaration: route.declaration, origin: route.origin, ...(nativeChildren ? { nativeChildren } : {}),
      policyRevision: publicInvocationContentDigest({ selectedProfile: configuration.profile,
        profileDigest: configuration.profileDigest, configurationDigest: configuration.configurationDigest,
        catalogRevision: catalog.revision, catalogDigest: catalog.digest, declarationDigest: route.declarationDigest,
        ...(nativeChildren ? { nativeChildren } : {}) }) };
  }));
  const content = { apiVersion: 'archimancy.compiled-public-invocation-policies/v2' as const,
    selectedProfile: configuration.profile, configurationDigest: configuration.configurationDigest, policySet };
  const projection = Object.freeze({ ...content, projectionDigest: publicInvocationContentDigest(content) });
  if (selectedApplicationPublicInvocationConfiguration(graph) !== configuration) return unavailable();
  issued.set(projection, { graph, configuration, catalog: canonicalJsonV1String(catalog), revision: catalog.revision,
    ...(catalog.predecessor ? { predecessor: catalog.predecessor } : {}) });
  return projection;
}

/** Deployment-only bridge; no package-root export or runtime selector. Uses
 * the EXISTING repository/publisher outer transaction, locks, CAS, complete-map
 * checks and authority revision. It creates no SQL principal or public runtime.
 * In-process provenance is a point-in-time compilation binding, not rights. */
export async function publishCompiledApplicationPublicInvocationPolicies(
  graph: ApplicationGraph, projection: CompiledApplicationPublicInvocationPolicies,
  repository: PostgresApplicationAuthorityRepository, encodedPreviousDigests?: string,
): Promise<{ readonly changed: boolean; readonly catalogRevision: string; readonly authorityRevision: string; readonly policySetDigest: string }> {
  const proof = issued.get(projection);
  if (!proof || proof.graph !== graph || selectedApplicationPublicInvocationConfiguration(graph) !== proof.configuration) return unavailable();
  const catalog = compileApplicationOperationCatalog(graph, { revision: proof.revision,
    ...(proof.predecessor ? { predecessor: proof.predecessor } : {}) });
  if (canonicalJsonV1String(catalog) !== proof.catalog) return unavailable();
  const set = projection.policySet;
  return repository.publishPublicInvocationPolicies(Object.freeze({ application: set.application,
    catalogRevision: set.catalogRevision, catalogDigest: set.catalogDigest, policySetDigest: set.policySetDigest }),
  canonicalJsonV1String(set), encodedPreviousDigests);
}
