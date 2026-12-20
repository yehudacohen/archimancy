// typecast-file-boundary: validated canonical JSON crosses into branded admission contracts, and the process-local empty token intentionally has no forgeable structure.
import type { ApplicationIdentityReference, JsonValue } from '@archimancy/core';
import { canonicalJsonV1String } from '@archimancy/core';
import type {
  ApplicationDestinationScopeRequest,
  ApplicationDestinationScopeVerification,
} from './application-reactive.js';
import { applicationAdmittedContextDigest } from './relational-runtime.js';
import type { ApplicationWorkflowDestinationScopeAdmission } from './workflow-runtime.js';

export interface ApplicationDestinationScopeExecution {
  readonly principal: {
    readonly id: string;
    readonly serviceIdentity?: ApplicationIdentityReference;
  };
  readonly event: ApplicationDestinationScopeVerification['cause'];
  readonly idempotencyKey: string;
  readonly signal: AbortSignal;
  /** Rechecks that the same framework-admitted execution is still current. */
  readonly assertCurrent: () => boolean | Promise<boolean>;
}

export interface ResolvedApplicationDestinationScope {
  readonly trustedContext: {
    readonly values: Readonly<Record<string, JsonValue>>;
    readonly digest: string;
  };
  readonly dispatchKey: string;
}

/**
 * Creates one process-local destination admission boundary. Its WeakMap is the
 * unforgeable bridge between application policy verification and dispatch;
 * only the runtime instance that admitted a scope can resolve it.
 */
export function createApplicationDestinationScopeAdmissionRuntime(options: {
  readonly contextSecret: string;
}): {
  admit(
    execution: ApplicationDestinationScopeExecution,
    request: ApplicationDestinationScopeRequest,
    verify: (
      evidence: ApplicationDestinationScopeVerification,
    ) => boolean | Promise<boolean>,
  ): Promise<ApplicationWorkflowDestinationScopeAdmission>;
  resolve(
    admission: ApplicationWorkflowDestinationScopeAdmission,
  ): ResolvedApplicationDestinationScope | undefined;
} {
  if (!options.contextSecret) {
    throw new Error('Destination scope admission requires a context secret.');
  }
  const admitted = new WeakMap<object, ResolvedApplicationDestinationScope>();
  return Object.freeze({
    async admit(execution, request, verify) {
      const serviceIdentity = execution.principal.serviceIdentity;
      if (serviceIdentity?.kind !== 'service') {
        throw destinationError(
          'ARCHIMANCY_DESTINATION_SERVICE_GRANT_REQUIRED',
          'Destination scope admission requires an admitted service identity.',
        );
      }
      if (!execution.event.id || typeof verify !== 'function') {
        throw destinationError(
          'ARCHIMANCY_DESTINATION_CAUSE_REQUIRED',
          'Destination scope admission requires one committed event and verifier.',
        );
      }
      const captured = freezeJson(request) as unknown as ApplicationDestinationScopeRequest;
      assertDestinationRequest(captured);
      const evidence = freezeJson({
        serviceIdentity,
        trustedContext: captured.trustedContext,
        relationship: captured.relationship,
        policy: captured.policy,
        cause: execution.event,
        replay: { idempotencyKey: execution.idempotencyKey },
      }) as unknown as ApplicationDestinationScopeVerification;
      if (await verify(evidence) !== true) {
        throw destinationError(
          'ARCHIMANCY_DESTINATION_RELATIONSHIP_DENIED',
          'Destination relationship is stale, revoked, mismatched, or denied.',
        );
      }
      if (execution.signal.aborted || await execution.assertCurrent() !== true) {
        throw destinationError(
          'ARCHIMANCY_DESTINATION_ADMISSION_EXPIRED',
          'Destination scope admission expired before dispatch.',
        );
      }
      const trustedContext = Object.freeze({
        values: captured.trustedContext,
        digest: applicationAdmittedContextDigest({
          values: captured.trustedContext,
          digestSecret: options.contextSecret,
        }),
      });
      const dispatchKey = applicationAdmittedContextDigest({
        values: {
          relationship: captured.relationship,
          policy: captured.policy,
          causeId: execution.event.id,
          replayId: execution.idempotencyKey,
        },
        digestSecret: options.contextSecret,
      });
      const token = Object.freeze({}) as ApplicationWorkflowDestinationScopeAdmission;
      admitted.set(token, Object.freeze({ trustedContext, dispatchKey }));
      return token;
    },
    resolve(admission) {
      return admitted.get(admission);
    },
  });
}

function assertDestinationRequest(request: ApplicationDestinationScopeRequest): void {
  if (!request || typeof request !== 'object'
    || !request.relationship?.id?.trim()
    || !request.relationship.revision?.trim()
    || !request.relationship.destination?.trim()
    || !request.policy?.id?.trim()
    || !request.policy.revision?.trim()
    || !request.trustedContext
    || typeof request.trustedContext !== 'object'
    || Array.isArray(request.trustedContext)
    || Object.keys(request.trustedContext).some((name) => name.startsWith('archimancy.com/'))) {
    throw destinationError(
      'ARCHIMANCY_DESTINATION_REQUEST_INVALID',
      'Destination scope admission request is incomplete or contains reserved context.',
    );
  }
}

function freezeJson(value: unknown): unknown {
  const captured: unknown = JSON.parse(canonicalJsonV1String(value as JsonValue));
  return freezeJsonValue(captured);
}

function freezeJsonValue(value: unknown): unknown {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) freezeJsonValue(child);
    Object.freeze(value);
  }
  return value;
}

function destinationError(code: string, message: string): Error {
  return Object.assign(new Error(message), { code });
}
