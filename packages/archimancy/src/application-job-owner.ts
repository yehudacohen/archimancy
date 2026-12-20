import {
  type ApplicationAdmissionInvocationContextV1,
  applicationCausalPrincipalContext,
  canonicalJsonCompatibleV1Policy,
  canonicalJsonV1String,
} from '@archimancy/core';

/** Stable causal ownership excludes attempt identity and transient grant ordering. */
export function applicationJobOwnerIdentity(admission: ApplicationAdmissionInvocationContextV1): string {
  const principal = applicationCausalPrincipalContext(admission.principal);
  return canonicalJsonV1String({ id: principal.id, identity: principal.identity }, canonicalJsonCompatibleV1Policy);
}
