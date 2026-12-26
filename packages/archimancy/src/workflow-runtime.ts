// typecast-file-boundary: provider-neutral workflow runs preserve output/error generics across runtime registration and validated reference hydration.

export type { ApplicationExecutionContractErrorCode, ApplicationExecutionContractErrorDescriptor, ApplicationExecutionContractLimit } from './application-execution-contract-error.js';
export { ApplicationExecutionContractError, applicationExecutionContractErrorDescriptor, applicationExecutionContractErrorFromMessage,
  applicationExecutionContractErrorMessage, applicationWorkflowStepValidationRefusal, createApplicationExecutionContractError,
  isApplicationExecutionContractError, isApplicationExecutionContractErrorCode } from './application-execution-contract-error.js';

import { createHash } from 'node:crypto';
import type {
  ApplicationCausalPrincipalContext,
  ApplicationPrincipal,
  ApplicationTelemetryEnvelopeV1,
  JsonValue,
} from '@archimancy/core';
import { applicationCausalPrincipalContext, canonicalJsonV1String } from '@archimancy/core';
import { nodeKeyedDigestHex } from '@archimancy/runtime/node-integrity';
import type { ApplicationWorkflowEngineProvider } from './application-providers.js';
import { applicationWorkflowTelemetryMetadata } from './workflow-runtime-registry.js';

// The registry holds the portable part (runtime resolution and telemetry carriers), so the generated
// workflow gateway binding stays free of this module's Node crypto, for WASM operator bundles too.
export { applicationWorkflowTelemetryMetadata, withApplicationWorkflowTelemetry } from './workflow-runtime-registry.js';

/**
 * Framework-only causal metadata attached to provider-neutral workflow
 * invocations. A symbol keeps it out of the application-facing metadata
 * vocabulary while adapters can serialize it into their durable history.
 */
export const applicationWorkflowCausalPrincipalMetadata = Symbol.for(
  '@archimancy/workflow-causal-principal',
);

/** @internal Authenticates compiler-admitted scope across provider delivery. */
export const applicationWorkflowDeliveryProofMetadata = Symbol.for(
  '@archimancy/workflow-delivery-proof',
);


/** Framework-only provider admission identity used to adopt a durable root run. */
export const applicationWorkflowProviderAdmissionMetadata = Symbol.for(
  '@archimancy/workflow-provider-admission',
);

declare const applicationWorkflowDestinationScopeAdmissionBrand: unique symbol;

/**
 * Opaque authority minted by one admitted managed execution after its
 * application-owned destination relationship has been revalidated. It is
 * meaningful only to the dispatcher that minted it and is never transported.
 */
export interface ApplicationWorkflowDestinationScopeAdmission {
  readonly [applicationWorkflowDestinationScopeAdmissionBrand]: true;
}

export interface ApplicationWorkflowInvocationMetadata {
  readonly idempotencyKey?: string;
  readonly tenant?: string;
  readonly correlationId?: string;
  readonly causationId?: string;
  readonly traceparent?: string;
  readonly priority?: 'low' | 'medium' | 'high';
  /**
   * Opaque destination authority minted by
   * ApplicationStreamProcessContext.admitDestinationScope(...). A caller
   * cannot construct or transport this value.
   */
  readonly destinationScope?: ApplicationWorkflowDestinationScopeAdmission;
  /** Trusted provider-admitted values propagated as durable invocation metadata. */
  readonly trustedContext?: {
    readonly values: Readonly<Record<string, import('@archimancy/core').JsonValue>>;
    readonly digest: string;
    readonly changeScopes?: Readonly<Record<string, string>>;
  };
  /** @internal Integrity proof emitted by the admitted workflow dispatcher. */
  readonly [applicationWorkflowDeliveryProofMetadata]?: string;
  /** @internal Framework-owned causal attribution; application input cannot set it. */
  readonly [applicationWorkflowCausalPrincipalMetadata]?:
    ApplicationCausalPrincipalContext;
  /** @internal Framework-owned producer context for durable asynchronous linkage. */
  readonly [applicationWorkflowTelemetryMetadata]?:
    ApplicationTelemetryEnvelopeV1;
  /** @internal Provider-private durable admission identity; application input cannot set it. */
  readonly [applicationWorkflowProviderAdmissionMetadata]?: string;
}

/** @internal Shared signer for every managed workflow-dispatch boundary. */
export function authenticateApplicationWorkflowInvocation<TInput extends object>(options: {
  readonly application: string;
  readonly contract: string;
  readonly input: TInput;
  readonly metadata?: ApplicationWorkflowInvocationMetadata;
  readonly secret: string;
}): ApplicationWorkflowInvocationMetadata {
  const metadata = options.metadata;
  const causalPrincipal = metadata?.[applicationWorkflowCausalPrincipalMetadata];
  const transported = {
    ...(metadata?.idempotencyKey
      ? { 'archimancy.idempotency-key': metadata.idempotencyKey }
      : {}),
    ...(metadata?.trustedContext
      ? {
          'archimancy.trusted-context': canonicalJsonV1String(
            // typecast: trustedContext contains JSON values; canonical JSON prevents key-order drift across Postgres jsonb rehydration.
            metadata.trustedContext as unknown as JsonValue,
          ),
        }
      : {}),
    ...(causalPrincipal
      ? {
          'archimancy.causal-principal': canonicalJsonV1String(
            // typecast: causalPrincipal contains JSON values; canonical JSON prevents key-order drift across Postgres jsonb rehydration.
            causalPrincipal as unknown as JsonValue,
          ),
        }
      : {}),
  };
  const proof = nodeKeyedDigestHex({
    key: options.secret,
    purpose: 'archimancy.workflow-delivery-context/v1',
    value: canonicalJsonV1String({
      application: options.application,
      contract: options.contract,
      inputDigest: createHash('sha256')
        // typecast: the workflow contract has already constrained input; canonical JSON is the signed transport representation.
        .update(canonicalJsonV1String(options.input as unknown as JsonValue))
        .digest('hex'),
      idempotencyKey: transported['archimancy.idempotency-key'] ?? null,
      trustedContext: transported['archimancy.trusted-context'] ?? null,
      causalPrincipal: transported['archimancy.causal-principal'] ?? null,
    }),
  });
  return Object.freeze({
    ...(metadata ?? {}),
    [applicationWorkflowDeliveryProofMetadata]: proof,
  });
}

/** @internal Attaches admitted causal attribution without exposing a public option. */
export function withApplicationWorkflowCausalPrincipal(
  metadata: ApplicationWorkflowInvocationMetadata | undefined,
  principal: ApplicationPrincipal,
): ApplicationWorkflowInvocationMetadata {
  return Object.freeze({
    ...(metadata ?? {}),
    [applicationWorkflowCausalPrincipalMetadata]:
      applicationCausalPrincipalContext(principal),
  });
}


export interface ApplicationDurableErrorDescriptor<TName extends string = string, TPayload extends object = object> {
  readonly name: TName;
  readonly payload: TPayload;
}

export type ApplicationDurableErrorUnion<TErrors extends Readonly<Record<string, object>>> = {
  readonly [TName in keyof TErrors & string]: ApplicationDurableErrorDescriptor<TName, TErrors[TName]>;
}[keyof TErrors & string];

export class ApplicationDurableError<TName extends string = string, TPayload extends object = object> extends Error {
  readonly durable: ApplicationDurableErrorDescriptor<TName, TPayload>;

  constructor(name: TName, payload: TPayload, message = `Durable application error ${name}`) {
    super(message);
    this.name = 'ApplicationDurableError';
    this.durable = { name, payload };
  }
}

export function isApplicationDurableError(value: unknown): value is ApplicationDurableError {
  return value instanceof ApplicationDurableError;
}

export interface ApplicationWorkflowResultOptions {
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  readonly pollIntervalMs?: number;
}

export type ApplicationWorkflowObservationFailure = 'aborted' | 'timeout' | 'providerUnavailable' | 'cancelled' | 'failed';

export class ApplicationWorkflowObservationError extends Error {
  constructor(
    readonly failure: ApplicationWorkflowObservationFailure,
    readonly runId: string,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'ApplicationWorkflowObservationError';
  }
}

export type ApplicationWorkflowPhase =
  | 'Admitted'
  | 'Running'
  | 'Succeeded'
  | 'Failed'
  | 'Cancelled'
  | 'TimedOut';

export interface ApplicationWorkflowExecutionReference {
  readonly provider: 'workflow';
  readonly workflow: string;
  readonly run: string;
}

export interface ApplicationWorkflowExecutionFailure {
  readonly code: string;
  readonly message: string;
  readonly retryable: boolean;
  readonly durable?: ApplicationDurableErrorDescriptor;
}

export interface ApplicationWorkflowExecutionObservation<
  TResult extends object,
  TProgress = unknown,
> {
  readonly reference: ApplicationWorkflowExecutionReference;
  readonly workflowRevision: string;
  readonly phase: ApplicationWorkflowPhase;
  readonly progress?: TProgress;
  readonly result?: TResult;
  readonly error?: ApplicationWorkflowExecutionFailure;
  readonly admittedAt: string;
  readonly startedAt?: string;
  readonly finishedAt?: string;
}

export interface ApplicationWorkflowProviderObservation<
  TResult extends object,
  TProgress = unknown,
> {
  readonly phase: ApplicationWorkflowPhase;
  readonly progress?: TProgress;
  readonly result?: TResult;
  readonly error?: ApplicationWorkflowExecutionFailure;
  readonly admittedAt: string;
  readonly startedAt?: string;
  readonly finishedAt?: string;
  /** Workflow revision persisted when this run was admitted, when reported by the provider. */
  readonly workflowRevision?: string;
  /** Next run id created via continue-as-new, when reported by the provider. */
  readonly continuedToRunId?: string;
}

export interface ApplicationWorkflowProviderRun<
  TOutput extends object,
  TErrors extends Readonly<Record<string, object>> = Readonly<Record<never, never>>,
> {
  readonly id: string;
  readonly __errors?: TErrors;
  /** @internal Enables resource tracking to adopt an admitted run after restart. */
  readonly __idempotencyKey?: string;
  result(options?: ApplicationWorkflowResultOptions): Promise<TOutput>;
  observe?(
    options?: ApplicationWorkflowResultOptions,
  ): Promise<ApplicationWorkflowProviderObservation<TOutput>>;
  cancel(options?: Omit<ApplicationWorkflowResultOptions, 'pollIntervalMs'>): Promise<void>;
  /** Internal tracking bridge for superseding a previously persisted run. */
  __cancelReference?(
    runId: string,
    options?: Omit<ApplicationWorkflowResultOptions, 'pollIntervalMs'>,
  ): Promise<void>;
}

export interface ApplicationWorkflowRun<
  TOutput extends object,
  TErrors extends Readonly<Record<string, object>> = Readonly<Record<never, never>>,
> extends ApplicationWorkflowProviderRun<TOutput, TErrors> {
  readonly reference: ApplicationWorkflowExecutionReference;
  readonly workflowRevision: string;
  observe(
    options?: ApplicationWorkflowResultOptions,
  ): Promise<ApplicationWorkflowExecutionObservation<TOutput>>;
  /** @internal Used by job.track(..., { onGenerationChange: "cancel" }). */
  readonly __cancelReference?: (
    runId: string,
    options?: Omit<ApplicationWorkflowResultOptions, 'pollIntervalMs'>,
  ) => Promise<void>;
}

export type ApplicationWorkflowScheduleOverlapPolicy = 'allow' | 'skip' | 'cancel-previous';

export interface ApplicationWorkflowScheduleSpec<TInput extends object> {
  /** Stable application-owned identity; provider IDs remain implementation details. */
  readonly id: string;
  readonly expression: string;
  readonly revision: string;
  /**
   * Optional monotonic fencing revision (non-negative safe integer). When supplied,
   * out-of-order reconciles with a strictly lower `fencingRevision` than the schedule's
   * current fencing revision are ignored server-side (`state: 'stale'`) rather than
   * clobbering or removing a newer schedule revision.
   */
  readonly fencingRevision?: number;
  readonly enabled: boolean;
  readonly input: TInput;
  /**
   * Overlap policy enforced by the workflow scheduler when the prior scheduled run
   * is still active (`'Admitted'` or `'Running'`):
   * - `'skip'` (default for durable workflow schedules): skip spawning a new run while the prior run is still open.
   * - `'cancel-previous'`: best-effort cancel the superseded active run before spawning the new run.
   * - `'allow'`: permit concurrent scheduled runs.
   */
  readonly overlap?: ApplicationWorkflowScheduleOverlapPolicy;
  /**
   * Optional maximum age in milliseconds (positive safe integer) from a scheduled
   * occurrence's `scheduledFor` timestamp before the occurrence expires. Expired
   * occurrences are retired cleanly at dispatch and on durable workflow wake/replay
   * rather than executing stale runs.
   */
  readonly maxRunAgeMs?: number;
}

export interface ApplicationWorkflowScheduleResult {
  readonly id: string;
  readonly revision: string;
  readonly fencingRevision?: number;
  readonly state: 'created' | 'unchanged' | 'removed' | 'stale';
  readonly providerId?: string;
}

export interface ApplicationWorkflowScheduleSummary {
  readonly contract: string;
  readonly id: string;
  readonly revision?: string;
  readonly fencingRevision?: number;
  readonly enabled: boolean;
}

export interface ApplicationWorkflowRuntime {
  run<TInput extends object, TOutput extends object>(contract: string, input: TInput, metadata?: ApplicationWorkflowInvocationMetadata, result?: ApplicationWorkflowResultOptions): Promise<TOutput>;
  start<TInput extends object, TOutput extends object, TErrors extends Readonly<Record<string, object>> = Readonly<Record<never, never>>>(contract: string, input: TInput, metadata?: ApplicationWorkflowInvocationMetadata): Promise<ApplicationWorkflowProviderRun<TOutput, TErrors>>;
  /** Reattach to one already-admitted provider run without redispatch. */
  attach<TOutput extends object, TErrors extends Readonly<Record<string, object>> = Readonly<Record<never, never>>>(contract: string, runId: string, admittedAt: string): Promise<ApplicationWorkflowProviderRun<TOutput, TErrors>>;
  schedule<TInput extends object>(contract: string, input: TInput, at: Date, metadata?: ApplicationWorkflowInvocationMetadata): Promise<{ readonly id: string }>;
  /** Converges one application-owned recurring schedule without exposing provider APIs to domain code. */
  reconcileSchedule<TInput extends object>(contract: string, schedule: ApplicationWorkflowScheduleSpec<TInput>, metadata?: ApplicationWorkflowInvocationMetadata): Promise<ApplicationWorkflowScheduleResult>;
  /** Optionally lists provider-side recurring schedules for `contracts` (used by orphan pruning during rehydration). */
  listSchedules?(contracts: readonly string[]): Promise<readonly ApplicationWorkflowScheduleSummary[]>;
  signal<TPayload extends object>(contract: string, runId: string, signal: string, payload: TPayload, metadata?: ApplicationWorkflowInvocationMetadata): Promise<void>;
}

export type { ApplicationWorkflowRuntimeFactory } from './workflow-runtime-registry.js';
export { applicationWorkflowRuntime, installApplicationWorkflowRuntimeResolver, setApplicationWorkflowRuntimeFactory } from './workflow-runtime-registry.js';


/** @internal Wait for Local actor-host liveness, never aggregate dependency readiness or actor effects. */
export async function waitForApplicationWorkflowActorHost(
  endpoint: string, execution: { readonly deadline: string; readonly signal: AbortSignal },
): Promise<void> {
  let target: URL;
  try {
    target = new URL('/__archimancy/v1/healthz', endpoint);
    if (target.protocol !== 'http:' || !['127.0.0.1', '[::1]', 'localhost'].includes(target.hostname)
      || target.username || target.password) throw new Error('invalid endpoint');
  } catch { throw new Error('WORKFLOW_ACTOR_HOST_ENDPOINT_INVALID'); }
  const deadline = Date.parse(execution.deadline);
  if (!Number.isFinite(deadline)) throw new Error('WORKFLOW_ACTOR_HOST_DEADLINE_INVALID');
  const current = () => {
    execution.signal.throwIfAborted();
    if (Date.now() >= deadline) throw new Error('WORKFLOW_ACTOR_HOST_DEADLINE_EXCEEDED');
  };
  while (true) {
    current();
    const timeout = AbortSignal.timeout(Math.max(1, Math.min(500, deadline - Date.now())));
    let response: Response | undefined;
    try {
      response = await fetch(target, { redirect: 'error', signal: AbortSignal.any([execution.signal, timeout]) });
      await response.body?.cancel();
    } catch (cause) {
      response = undefined;
      current();
      const nested = cause instanceof Error ? Object.getOwnPropertyDescriptor(cause, 'cause')?.value : undefined;
      const unavailable = (timeout.aborted && cause === timeout.reason) || [cause, nested].some(error => {
        if (!(error instanceof Error)) return false;
        const code = Object.getOwnPropertyDescriptor(error, 'code')?.value;
        return typeof code === 'string' && ['ECONNREFUSED', 'ECONNRESET', 'EPIPE', 'ETIMEDOUT',
          'EHOSTUNREACH', 'ENETUNREACH', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET',
          'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT'].includes(code);
      });
      if (!unavailable) throw cause;
    }
    current();
    if (response?.ok) return;
    await new Promise<void>((resolve, reject) => {
      const finish = () => { clearTimeout(timer); execution.signal.removeEventListener('abort', abort); resolve(); };
      const abort = () => { clearTimeout(timer); execution.signal.removeEventListener('abort', abort); reject(execution.signal.reason); };
      const timer = setTimeout(finish, Math.max(1, Math.min(50, deadline - Date.now())));
      execution.signal.addEventListener('abort', abort, { once: true });
      if (execution.signal.aborted) abort();
    });
  }
}


/** @internal Effectful actor dispatch occurs once, only after listener liveness and the admitted task fence. */
export async function fetchApplicationWorkflowActorHost(
  endpoint: string, request: RequestInit, execution: { readonly deadline: string; readonly signal: AbortSignal },
): Promise<Response> {
  await waitForApplicationWorkflowActorHost(endpoint, execution);
  execution.signal.throwIfAborted();
  const remaining = Date.parse(execution.deadline) - Date.now();
  if (!Number.isFinite(remaining) || remaining <= 0) throw new Error('WORKFLOW_ACTOR_HOST_DEADLINE_EXCEEDED');
  return fetch(endpoint, { ...request,
    signal: AbortSignal.any([execution.signal, AbortSignal.timeout(Math.max(1, Math.min(2_147_483_647, remaining)))]) });
}

export { authorizeApplicationQueryWorkflowObservation } from './workflow-query-observation-authority.js';
export type { ApplicationQueryWorkflowReadGrant } from './workflow-query-observation-authority.js';
export { installApplicationRuntimeSecretWriterResolver } from './application-runtime-secret-writer.js';
export type {
  ApplicationWorkflowScheduleRecord,
  ApplicationWorkflowScheduleRehydrationOptions,
  ApplicationWorkflowScheduleRehydrationSummary,
  ApplicationWorkflowScheduleSql,
  ApplicationWorkflowScheduleStore,
  ApplicationWorkflowScheduleStoredMetadata,
  PostgresWorkflowScheduleStoreOptions,
} from './workflow-schedule-store.js';
export {
  createMemoryWorkflowScheduleStore,
  createPostgresWorkflowScheduleStore,
  deserializeWorkflowScheduleMetadata,
  rehydrateDurableWorkflowSchedules,
  serializeWorkflowScheduleMetadata,
  withDurableWorkflowScheduleRegistry,
} from './workflow-schedule-store.js';

export { ApplicationCapabilityUnavailableError, isApplicationCapabilityUnavailableError } from './application-capability-unavailable.js';
