// typecast-file-boundary: Persisted operation identities are validated through the shared effect protocol before disclosure.
import { randomUUID } from 'node:crypto';
import {
  digestApplicationDeploymentValue,
  type EffectInvocationIdentity,
  validateEffectInvocationIdentity,
} from '@archimancy/deployment-contract';
import type { ApplicationAlchemyOperationalLease } from './operational-lease.js';
import { assertCredentialSafeState } from './state-credential-guard.js';

/** @internal Immutable artifact identities, supplied after plan admission. */
export interface ApplicationAlchemyDeploymentTransitionRequest {
  readonly operation: 'apply';
  readonly applicationArtifactDigest: string;
  readonly implementationPlanDigest: string;
  readonly physicalPlanDigest: string;
  /** Complete required apply/readiness work, distinct from physical resources. */
  readonly executionRequirementsDigest: string;
}

/**
 * @internal Retain the initial canonical transition before any provider effect.
 * Reopening the same request recovers its ID; a different request cannot replace
 * it. This is admission persistence, not readiness, lifecycle transfer or a
 * completed transition state machine. Advancing to another plan requires the
 * owning coordinator's qualified commit/migration protocol, never record deletion.
 */
export async function admitApplicationAlchemyDeploymentTransition(input: {
  readonly lease: ApplicationAlchemyOperationalLease;
  readonly request: ApplicationAlchemyDeploymentTransitionRequest;
  readonly authorize: (request: {
    readonly deployment: ApplicationAlchemyOperationalLease['identity'];
    readonly request: Readonly<ApplicationAlchemyDeploymentTransitionRequest>;
  }) => Promise<void>;
}): Promise<{ readonly transitionId: string; readonly request: ApplicationAlchemyDeploymentTransitionRequest }> {
  const lease = input.lease;
  const authorize = input.authorize;
  const request = Object.freeze({
    operation: input.request.operation,
    applicationArtifactDigest: input.request.applicationArtifactDigest,
    implementationPlanDigest: input.request.implementationPlanDigest,
    physicalPlanDigest: input.request.physicalPlanDigest,
    executionRequirementsDigest: input.request.executionRequirementsDigest,
  });
  if (request.operation !== 'apply'
    || [request.applicationArtifactDigest, request.implementationPlanDigest, request.physicalPlanDigest, request.executionRequirementsDigest]
      .some(digest => !/^sha256:[a-f0-9]{64}$/u.test(digest))) {
    throw new Error('Deployment transition requires exact admitted artifact digests.');
  }
  const authorization = Object.freeze({ deployment: Object.freeze({ ...lease.identity }), request });
  const checkAuthority = async () => {
    try { await authorize(authorization); }
    catch { throw new Error('Deployment transition admission authorization was denied.'); }
    await lease.assertCurrent();
  };
  await checkAuthority();
  const key = 'deployment-transition/v1/initial';
  const current = await lease.readRecord(key);
  if (current) {
    const value = current.value as { version?: unknown; transitionId?: unknown; request?: unknown } | null;
    if (current.revision !== 1 || !value || typeof value !== 'object'
      || value.version !== 'archimancy.deploymentTransitionAdmission/v1'
      || typeof value.transitionId !== 'string' || !/^[a-f0-9-]{36}$/u.test(value.transitionId)
      || digestApplicationDeploymentValue(value.request) !== digestApplicationDeploymentValue(request)) {
      throw new Error('Deployment transition conflicts with retained admission; recover the original artifacts.');
    }
    await checkAuthority();
    return Object.freeze({ transitionId: value.transitionId, request });
  }
  // Fresh admission cannot silently adopt an existing operation, Alchemy state,
  // or migrated lifecycle owner. Those require their retained-state protocol.
  if ((await lease.listRecordKeys('')).length) {
    throw new Error('Existing operational state requires qualified transition migration.');
  }
  await checkAuthority();
  const transitionId = randomUUID();
  await lease.commitRecord({ key, expectedRevision: 0, requireEmptyDeployment: true, value: {
    version: 'archimancy.deploymentTransitionAdmission/v1', transitionId, request,
  } });
  await checkAuthority();
  return Object.freeze({ transitionId, request });
}

/** @internal Exact retained operation lookup/admission binding. */
interface DeploymentOperationRequest {
  readonly lease: ApplicationAlchemyOperationalLease;
  readonly transitionId: string;
  readonly implementationId: string;
  readonly operation: 'apply' | 'readiness' | 'destroy';
  readonly planDigest: string;
  readonly inputDigest: string;
  readonly effect: EffectInvocationIdentity['effect'];
  readonly causalPrincipalId?: string;
}

/**
 * @internal Bind one already admitted transition's provider operation to its
 * original effect identity. This is not a transition creator or an authorizer.
 * The coordinator must recover its retained transition ID before calling here;
 * inventing a new transition is never a recovery path for an unknown outcome.
 * Receipt observation/dispatch continues through the existing effect runner.
 */
export async function admitApplicationAlchemyDeploymentOperation(input: DeploymentOperationRequest): Promise<EffectInvocationIdentity> {
  const identity = await resolveDeploymentOperation(input, true);
  if (!identity) throw new Error('Deployment operation admission was not retained.');
  return identity;
}

/**
 * @internal Recover evidence identity without creating missing operation state.
 * The coordinator supplies the exact admitted transition/method/input binding
 * under current authority. Absence is incomplete work, never successful execution.
 */
export function readApplicationAlchemyDeploymentOperation(input: DeploymentOperationRequest): Promise<EffectInvocationIdentity | undefined> {
  return resolveDeploymentOperation(input, false);
}

async function resolveDeploymentOperation(input: DeploymentOperationRequest, create: boolean): Promise<EffectInvocationIdentity | undefined> {
  const lease = input.lease;
  const binding = Object.freeze({
    version: 'archimancy.deploymentOperation/v1',
    transitionId: input.transitionId,
    implementationId: input.implementationId,
    operation: input.operation,
    planDigest: input.planDigest,
    inputDigest: input.inputDigest,
    effect: Object.freeze({
      application: input.effect.application, capability: input.effect.capability,
      method: input.effect.method, revision: input.effect.revision,
    }),
    ...(input.causalPrincipalId === undefined ? {} : { causalPrincipalId: input.causalPrincipalId }),
  });
  if (!binding.transitionId.trim() || !binding.implementationId.trim()
    || !['apply', 'readiness', 'destroy'].includes(binding.operation)
    || !/^sha256:[a-f0-9]{64}$/u.test(binding.planDigest)
    || !/^sha256:[a-f0-9]{64}$/u.test(binding.inputDigest)
    || binding.effect.application !== lease.identity.application) {
    throw new Error('Deployment operation admission requires its original transition, implementation and exact plan.');
  }
  assertCredentialSafeState(binding);
  // The slot excludes mutable plan and provider revisions: changing either must
  // conflict with the existing admission, not silently create another operation.
  const key = `deployment-operations/v1/${digestApplicationDeploymentValue({
    transitionId: binding.transitionId, implementationId: binding.implementationId, operation: binding.operation,
  })}`;
  const candidate = Object.freeze({
    effect: binding.effect, scope: lease.identity.key,
    // Read-only validation uses no new operation identity and never returns this candidate.
    logicalId: create ? randomUUID() : 'read-only-validation',
    attemptId: create ? randomUUID() : 'read-only-validation', causalExecutionId: binding.transitionId,
    ...(binding.causalPrincipalId === undefined ? {} : { causalPrincipalId: binding.causalPrincipalId }),
  });
  validateEffectInvocationIdentity(candidate);
  await lease.assertCurrent();
  const current = await lease.readRecord(key);
  if (current) {
    const value = current.value as { binding?: unknown; identity?: EffectInvocationIdentity } | null;
    if (current.revision !== 1 || !value || typeof value !== 'object' || !value.identity
      || digestApplicationDeploymentValue(value.binding) !== digestApplicationDeploymentValue(binding)) {
      throw new Error('Deployment operation admission changed; recover the original plan and transition.');
    }
    const identity = value.identity;
    validateEffectInvocationIdentity(identity);
    if (Object.keys(identity).some(key => !['effect', 'scope', 'logicalId', 'attemptId', 'causalExecutionId', 'causalPrincipalId'].includes(key))
      || Object.keys(identity.effect).some(key => !['application', 'capability', 'method', 'revision'].includes(key))) {
      throw new Error('Persisted deployment operation identity has unsupported fields.');
    }
    assertCredentialSafeState(identity);
    if (identity.scope !== candidate.scope || identity.causalExecutionId !== candidate.causalExecutionId
      || identity.causalPrincipalId !== candidate.causalPrincipalId
      || digestApplicationDeploymentValue({ ...identity.effect }) !== digestApplicationDeploymentValue({ ...candidate.effect })) {
      throw new Error('Persisted deployment operation identity does not match its admission.');
    }
    await lease.assertCurrent();
    return Object.freeze({ ...identity, effect: Object.freeze({ ...identity.effect }) });
  }
  if (!create) {
    await lease.assertCurrent();
    return undefined;
  }
  // A concurrent caller may lose this CAS. It must reread the same slot, never
  // dispatch its uncommitted candidate or generate a replacement transition.
  await lease.commitRecord({ key, expectedRevision: 0, value: { binding, identity: candidate } });
  return candidate;
}
