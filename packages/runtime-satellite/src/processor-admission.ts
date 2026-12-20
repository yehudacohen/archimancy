import {
  type ApplicationIdentityReference,
  type ApplicationPrincipal,
  applicationAdmissionInvocationView,
  applicationCausalPrincipalContext,
  createApplicationAdmissionContextV1,
  createApplicationExecutionPrincipalV1,
  validateApplicationAdmissionContextV1WithoutReceipt,
  withApplicationAdmissionExecutionV1,
} from '@archimancy/core';
import type { ApplicationStreamDeliveryAdmitter } from '@archimancy/archimancy/stream-worker-runtime';

export interface SatelliteProcessorAdmissionOptions {
  /** The satellite's application id. */
  readonly application: string;
  readonly satellite: string;
  readonly release: string;
  /** The install id the hub issued; local processor identities are scoped to it. */
  readonly install: string;
  /** How long one delivery may run. Default 60 seconds. */
  readonly timeoutMs?: number;
  readonly now?: () => Date;
}

export const satelliteProcessorAuthenticationMethod = 'archimancy-satellite-local-delivery/v1';

/**
 * The execution principal of one local workload run that has no envelope of
 * its own, such as a pulled hub event's handler: the install's workload,
 * under the install's trusted context, holding no authority envelopes.
 */
export function satelliteWorkloadPrincipal(options: SatelliteProcessorAdmissionOptions & {
  readonly workload: string;
  readonly executionId: string;
  readonly attempt?: number;
  readonly trustedContextDigest: string;
}): ApplicationPrincipal {
  const now = options.now ?? (() => new Date());
  const admittedAt = now();
  const revision = `satellite:${options.satellite}@${options.release}`;
  return createApplicationExecutionPrincipalV1({
    application: options.application,
    executionKind: 'processor',
    executionId: options.executionId,
    attempt: options.attempt ?? 1,
    workloadIdentity: Object.freeze({
      id: `identity:${options.application}:satellite:${options.install}:workload:${options.workload}`,
      kind: 'workload',
      issuer: `archimancy://satellite/${encodeURIComponent(options.satellite)}/${encodeURIComponent(options.install)}`,
      subject: options.workload,
    }),
    envelopes: [],
    trustedContextDigest: options.trustedContextDigest,
    audience: [options.workload],
    catalogRevision: revision,
    authorityRevision: revision,
    deadline: new Date(admittedAt.getTime() + (options.timeoutMs ?? 60_000)).toISOString(),
    cancellationRevision: `active:${options.executionId}`,
    authenticationMethod: satelliteProcessorAuthenticationMethod,
    admittedAt: admittedAt.toISOString(),
  });
}

/**
 * The satellite's own admission for local processor deliveries, the same
 * shape the hub's generated processors build: an execution principal for the
 * processor's workload, caused by the envelope's principal, under the
 * envelope's trusted context. The workload is local to this install and holds
 * no authority envelopes: what a processor may ask of the hub is the install
 * grant its signed channel carries, never this principal.
 */
export function satelliteProcessorAdmission(options: SatelliteProcessorAdmissionOptions): (processor: string) => ApplicationStreamDeliveryAdmitter<object> {
  const now = options.now ?? (() => new Date());
  const timeoutMs = options.timeoutMs ?? 60_000;
  const revision = `satellite:${options.satellite}@${options.release}`;
  return (processor) => {
    const operationId = `archimancy://processors/${encodeURIComponent(processor)}/operations/deliver`;
    const workloadIdentity: ApplicationIdentityReference = Object.freeze({
      id: `identity:${options.application}:satellite:${options.install}:workload:${processor}`,
      kind: 'workload',
      issuer: `archimancy://satellite/${encodeURIComponent(options.satellite)}/${encodeURIComponent(options.install)}`,
      subject: processor,
    });
    return ({ envelope, attempt, signal }) => {
      if (signal.aborted) throw Object.assign(new Error('Processor delivery was cancelled.'), { code: 'ARCHIMANCY_PROCESSOR_DELIVERY_CANCELLED' });
      const trustedContextDigest = envelope.contextDigest ?? envelope.principal?.trustedContextDigest;
      if (!trustedContextDigest) throw Object.assign(new Error('Processor delivery requires trusted context.'), { code: 'ARCHIMANCY_PROCESSOR_TRUSTED_CONTEXT_REQUIRED' });
      const admittedAt = now();
      const executionId = `${processor}:${envelope.id}`;
      const deadline = new Date(admittedAt.getTime() + timeoutMs).toISOString();
      const cancellationRevision = `active:${executionId}`;
      const principal = createApplicationExecutionPrincipalV1({
        application: options.application,
        executionKind: 'processor',
        executionId,
        attempt,
        workloadIdentity,
        // typecast: a persisted envelope principal is the admitted principal its operation recorded.
        ...(envelope.principal ? { causalPrincipal: applicationCausalPrincipalContext(envelope.principal as ApplicationPrincipal) } : {}),
        envelopes: [],
        trustedContextDigest,
        audience: [processor],
        catalogRevision: revision,
        authorityRevision: revision,
        deadline,
        cancellationRevision,
        authenticationMethod: satelliteProcessorAuthenticationMethod,
        admittedAt: admittedAt.toISOString(),
      });
      const context = validateApplicationAdmissionContextV1WithoutReceipt(withApplicationAdmissionExecutionV1(
        createApplicationAdmissionContextV1({
          admission: { principal, trustedContext: envelope.trustedContext ?? {} },
          operation: { id: operationId, transport: 'broker' },
          correlationId: envelope.id,
        }),
        { causationId: envelope.id, deadline, cancellation: { revision: cancellationRevision }, delivery: { id: envelope.id, source: `stream:${processor}` } },
      ));
      return applicationAdmissionInvocationView(context);
    };
  };
}
