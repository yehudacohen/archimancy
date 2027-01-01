// typecast-file-boundary: Schedule contracts erase user schemas for transport and validate every admission before dispatch.

import { requireApplicationInvocationAdmission } from '@archimancy/client';
import type {
  ApplicationAdmissionInvocationContextV1,
  ApplicationScheduleNode,
  JsonObject,
} from '@archimancy/core';
import {
  canonicalJsonCompatibleV1Policy,
  canonicalJsonV1String,
} from '@archimancy/core';
import { sha256Hex } from '@archimancy/deployment-contract/value-digest';
import type { SchemaInput } from '@archimancy/sdk';
import {
  expandApplicationCallbackDependencies,
  serializeApplicationCallback,
} from './application-callback.js';
import {
  applicationProviderGraphNodeId,
  kubernetesNameSegment,
} from './application-identifiers.js';
import type {
  ApplicationQualifiedProviderToken,
  ApplicationSchedulerProvider,
  ApplicationSchedulerProviderToken,
} from './application-providers.js';
import {
  type ApplicationScheduleExecutableHandle,
  applicationScheduleExecutableHandle,
  applicationScheduleHandlerSymbol,
  executeApplicationScheduleAdmission,
} from './application-schedule-execution-runtime.js';
import {
  admitApplicationScheduleOccurrenceAuthority,
  type ApplicationScheduleAuthorityContract,
  type ApplicationScheduleAuthorityPause,
  type ApplicationScheduleAuthorityPolicy,
  type ApplicationScheduleOccurrenceAuthority,
  type ApplicationScheduleRecordedAuthority,
  type ApplicationScheduleRefusal,
  applicationScheduleRecordedAuthority,
  assertApplicationScheduleManagementAuthority,
  normalizeApplicationScheduleAuthority,
} from './application-schedule-authority-runtime.js';
import {
  applicationScheduleImmediateInvocationAdmission,
  applicationScheduleInvocationAdmission,
  applicationScheduleOccurrenceId,
} from './application-schedule-provider-runtime.js';
import {
	applicationScheduleDesiredStateDigest,
	applicationScheduleDesiredStateRecord,
} from './application-schedule-state-runtime.js';
import {
  type ApplicationCallableHandleReachTable,
  applicationCapturedCallableHandle,
} from './application-callback-handles.js';
import { applicationCallbackFeedBindings } from './application-feed-identity.js';
import { applicationCompiledRuntime } from './application-compiled-runtime.js';
import { runApplicationTelemetryBoundary } from './application-telemetry-runtime.js';
import {
  declaredSchema,
  validateMessage,
} from './application-workflow-serialization.js';
import type {
  ApplicationJobBinding,
} from './application-finite-jobs.js';
import type {
  ApplicationTaskBinding,
  ApplicationWorkflowBinding,
} from './application-workflow-types.js';

export {
	applicationScheduleDesiredStateDigest,
	applicationScheduleDesiredStateRecord,
	applicationScheduleProjectedDesiredState,
} from './application-schedule-state-runtime.js';
export {
  applicationScheduleImmediateInvocationAdmission,
  applicationScheduleInvocationAdmission,
  applicationScheduleOccurrenceId,
  executeApplicationScheduleAdmission,
};
export type { ApplicationScheduleExecutableHandle };
export type {
  ApplicationScheduleAuthorityPause,
  ApplicationScheduleAuthorityPolicy,
  ApplicationScheduleAuthorityRevalidation,
  ApplicationScheduleAuthorityRevalidationContext,
  ApplicationScheduleAuthorityRevalidator,
  ApplicationScheduleOccurrenceAuthority,
  ApplicationScheduleRecordedAuthority,
  ApplicationScheduleRefusal,
} from './application-schedule-authority-runtime.js';

export type ApplicationScheduleOverlapPolicy = 'allow' | 'skip' | 'cancel-previous';
export type ApplicationScheduleMisfirePolicy = 'skip' | 'latest' | 'all-bounded';

export interface ApplicationScheduleContext {
  readonly definitionId: string;
  readonly instanceId: string;
  readonly occurrenceId: string;
  readonly scheduledAt: string;
  readonly admittedAt: string;
  readonly startedAt: string;
  readonly attempt: number;
  readonly trigger: 'schedule' | 'immediate';
	readonly admission: ApplicationAdmissionInvocationContextV1;
  /**
   * Present when this occurrence runs as the principal recorded by the
   * instance (after revalidation); `admission` is then that principal's.
   */
  readonly authority?: ApplicationScheduleOccurrenceAuthority;
  readonly signal: AbortSignal;
}

export interface ApplicationScheduleRetryPolicy {
  readonly maxAttempts?: number;
  readonly maximumAge?: string;
}

export interface ApplicationScheduleRequirements {
  readonly configuration?: 'fixed' | 'dynamic';
  readonly cardinality?: 'bounded' | 'high';
  readonly precision?: 'minute' | 'second';
}

interface ApplicationScheduleAuthoringMetadata {
  readonly __generatedCalls?: readonly unknown[];
  readonly __generatedBindings?: Readonly<Record<string, unknown>>;
  readonly __generatedAwaitedCalls?: Readonly<Record<string, unknown>>;
}

interface ApplicationSchedulePolicy extends ApplicationScheduleAuthoringMetadata {
  readonly timezone?: string;
  readonly overlap?: ApplicationScheduleOverlapPolicy;
  readonly misfires?: ApplicationScheduleMisfirePolicy;
  /** Maximum delay tolerated before `skip` treats a due occurrence as missed. */
  readonly maximumLateness?: string;
  /**
   * Optional maximum age from a scheduled occurrence's `scheduledAt` timestamp
   * (for example `'15m'` or `'2h'`) before the occurrence expires and is retired
   * cleanly without executing.
   */
  readonly maxRunAge?: string;
  /** Maximum number of newest eligible occurrences admitted by `all-bounded`. */
  readonly maximumCatchUp?: number;
  readonly retry?: ApplicationScheduleRetryPolicy;
  readonly requirements?: ApplicationScheduleRequirements;
}

export type ApplicationFixedScheduleOptions = ApplicationSchedulePolicy & {
  readonly id: string;
  /** Fixed schedules have no creating principal and always run as the scheduler service. */
  readonly authority?: { readonly runAs: 'service' };
  readonly cron?: string;
  readonly every?: string;
  readonly at?: string | Date;
  readonly input?: never;
  readonly overlapBy?: never;
};

export type ApplicationDynamicScheduleOptions<TInput extends object> =
  ApplicationSchedulePolicy & {
    readonly id: string;
    readonly input: SchemaInput<TInput>;
    readonly overlapBy?: (input: TInput) => string;
    /**
     * `{ runAs: 'principal', revalidate }` runs each occurrence as the
     * principal that configured the instance, inside its trusted context,
     * after `revalidate` confirms its current authority. Default: service.
     */
    readonly authority?: ApplicationScheduleAuthorityPolicy;
    readonly cron?: never;
    readonly every?: never;
    readonly at?: never;
  };

export interface ApplicationScheduleInstance<TInput extends object> {
  readonly id: string;
  readonly revision: string;
  /**
   * Optional monotonic fencing revision (non-negative safe integer). When supplied,
   * out-of-order reconciles with a strictly lower `fencingRevision` than the schedule's
   * current fencing revision are ignored server-side (`state: 'stale'`) rather than
   * clobbering or throwing against a newer revision.
   */
  readonly fencingRevision?: number;
  readonly input: TInput;
  readonly cron?: string;
  readonly every?: string;
  readonly at?: string | Date;
  readonly timezone?: string;
  readonly enabled?: boolean;
  readonly deleteAfterCompletion?: boolean;
}

export interface ApplicationScheduleConvergenceResult {
  readonly definitionId: string;
  readonly instanceId: string;
  readonly revision: string;
  readonly fencingRevision?: number;
  readonly state: 'created' | 'updated' | 'unchanged' | 'removed' | 'stale';
  readonly management?: ApplicationScheduleManagementReceipt;
}

/** Immutable audit evidence for one desired-state configuration operation. */
export interface ApplicationScheduleManagementReceipt {
  readonly apiVersion: 'archimancy.scheduleManagement/v1alpha1';
  readonly id: string;
  readonly action: 'configure' | 'remove';
  readonly definitionId: string;
  readonly instanceId: string;
  readonly revision: string;
  readonly principalId: string;
  readonly authorityRevision: string;
  readonly trustedContextDigest: string;
  readonly correlationId: string;
  readonly causationId?: string;
  readonly authorizationReceiptId?: string;
  readonly admittedAt: string;
  /** Recorded causal principal and trusted context, for a definition that runs as a principal. */
  readonly authority?: ApplicationScheduleRecordedAuthority;
}

export interface ApplicationScheduleOccurrenceReceipt<TResult = unknown> {
  readonly occurrenceId: string;
  readonly definitionId: string;
  readonly instanceId: string;
  readonly scheduledAt: string;
  readonly state: 'succeeded' | 'failed' | 'skipped';
  readonly attempts: number;
  readonly result?: TResult;
  readonly error?: { readonly name: string; readonly message: string };
  /** Why a `skipped` occurrence of a principal schedule did not run. */
  readonly refusal?: ApplicationScheduleRefusal;
}

export interface ApplicationScheduleAdmission {
  readonly schemaVersion: 'archimancy.scheduleAdmission/v1alpha1';
  readonly applicationId: string;
  readonly environmentId: string;
  readonly definitionId: string;
  readonly instanceId: string;
  readonly scheduledAt: string;
  readonly admittedAt: string;
  readonly attempt: number;
  readonly input?: object;
  readonly schedulerExecutionId?: string;
  /** Provider lifecycle hint for one-time dynamic schedules. */
  readonly deleteAfterCompletion?: boolean;
  /** Exact provider resource identity used for bounded one-time cleanup. */
  readonly providerResourceName?: string;
}

export interface ApplicationScheduleRuntimeSnapshot {
  readonly schemaVersion: 'archimancy.scheduleRuntime/v1alpha1';
  readonly applicationId: string;
  readonly environmentId: string;
  readonly revision: number;
  readonly instances: readonly ApplicationSchedulePersistedInstance[];
  readonly occurrences: readonly ApplicationSchedulePersistedOccurrence[];
}

export interface ApplicationSchedulePersistedInstance {
  readonly key: string;
  readonly definitionId: string;
  readonly instance: ApplicationScheduleInstance<object>;
  readonly digest: string;
  readonly anchorAt: string;
  readonly lastEvaluatedAt: string;
  readonly management?: ApplicationScheduleManagementReceipt;
  readonly paused?: ApplicationScheduleAuthorityPause;
}

export type ApplicationSchedulePersistedOccurrence =
  | ApplicationScheduleOccurrenceReceipt
  | {
      readonly occurrenceId: string;
      readonly definitionId: string;
      readonly instanceId: string;
      readonly scheduledAt: string;
      readonly state: 'admitted';
      readonly attempts: number;
    };

export interface ApplicationScheduleDefinitionContract<TInput extends object> {
  readonly id: string;
  readonly configuration: 'fixed' | 'dynamic';
  readonly input?: SchemaInput<TInput>;
  readonly cron?: string;
  readonly every?: string;
  readonly at?: string;
  readonly timezone: string;
  readonly overlap: ApplicationScheduleOverlapPolicy;
  readonly overlapBy?: (input: TInput) => string;
  readonly misfires: ApplicationScheduleMisfirePolicy;
  readonly maximumLatenessSeconds: number;
  readonly maxRunAgeSeconds?: number;
  readonly maximumCatchUp?: number;
  readonly retry: { readonly maxAttempts: number; readonly maximumAgeSeconds: number };
  readonly requirements: Required<ApplicationScheduleRequirements>;
  /** Absent: the scheduler service principal. */
  readonly authority?: ApplicationScheduleAuthorityContract;
}

export interface ApplicationScheduleRuntime {
  invoke<TInput extends object, TResult>(options: {
    readonly definition: ApplicationScheduleDefinitionContract<TInput>;
    readonly input: TInput;
    readonly handler: ApplicationScheduleHandler<TInput, TResult>;
    readonly callerAdmission: ApplicationAdmissionInvocationContextV1;
  }): Promise<TResult>;
  reconcile<TInput extends object, TResult>(options: {
    readonly definition: ApplicationScheduleDefinitionContract<TInput>;
    readonly instance: ApplicationScheduleInstance<TInput>;
    readonly handler: ApplicationScheduleHandler<TInput, TResult>;
    readonly management?: ApplicationScheduleManagementReceipt;
  }): Promise<ApplicationScheduleConvergenceResult>;
  remove(
    definitionId: string,
    instanceId: string,
    management?: ApplicationScheduleManagementReceipt,
    options?: { readonly fencingRevision?: number },
  ): Promise<ApplicationScheduleConvergenceResult>;
}

/**
 * Canonical desired-state authority used by provider adapters. Provider-native
 * CronJobs, EventBridge schedules, and workflow timers are projections of this
 * record and may be safely rebuilt from it.
 */
export interface ApplicationScheduleStateAuthority {
  reconcile<TInput extends object>(options: {
    readonly definition: ApplicationScheduleDefinitionContract<TInput>;
    readonly instance: ApplicationScheduleInstance<TInput>;
    readonly management?: ApplicationScheduleManagementReceipt;
    /** Provider-enforced ceiling for active projected instances in this application/environment. */
    readonly maximumActiveInstances?: number;
  }): Promise<ApplicationScheduleConvergenceResult>;
  remove(
    definitionId: string,
    instanceId: string,
    management?: ApplicationScheduleManagementReceipt,
    options?: { readonly fencingRevision?: number },
  ): Promise<ApplicationScheduleConvergenceResult>;
  /** Pending provider projections retained across process failure and restart. */
  pending(): Promise<readonly ApplicationScheduleStateRecord[]>;
  /**
   * Complete restart reconciliation set: every active desired record plus only
   * tombstones whose provider removal has not yet been acknowledged.
   *
   * Active projections are deliberately replayed even after a prior successful
   * acknowledgement so provider drift or deletion is repaired after restart.
   */
  recoveryCandidates(): Promise<readonly ApplicationScheduleStateRecord[]>;
  /** Acknowledges only the exact canonical revision that was projected. */
  markProjected(
    definitionId: string,
    instanceId: string,
    revision: string,
    state: 'active' | 'removed',
  ): Promise<boolean>;
  close?(): Promise<void>;
}

export interface ApplicationScheduleStateRecord {
  readonly schemaVersion: 'archimancy.scheduleState/v1alpha1';
  readonly definitionId: string;
  readonly instanceId: string;
  readonly revision: string;
  readonly fencingRevision?: number;
  readonly digest: string;
  readonly state: 'active' | 'removed';
  readonly projection: 'pending' | 'applied';
  readonly desired?: JsonObject;
  readonly management?: ApplicationScheduleManagementReceipt;
  readonly updatedAt: string;
}

export interface ApplicationScheduleProjectedDesiredState {
  readonly definition: ApplicationScheduleDefinitionContract<object>;
  readonly instance: ApplicationScheduleInstance<object>;
  readonly overlapKey: string;
  readonly management?: ApplicationScheduleManagementReceipt;
}

export interface DeterministicApplicationScheduleStateAuthority extends ApplicationScheduleStateAuthority {
  records(): readonly ApplicationScheduleStateRecord[];
}

/** Durable-by-callback reference authority used by local runtimes and tests. */
export function createDeterministicApplicationScheduleStateAuthority(options: {
  readonly now?: () => Date;
  readonly records?: readonly ApplicationScheduleStateRecord[];
  readonly persist?: (records: readonly ApplicationScheduleStateRecord[]) => void | Promise<void>;
} = {}): DeterministicApplicationScheduleStateAuthority {
  const now = options.now ?? (() => new Date());
  const records = new Map(
    (options.records ?? []).map((record) => [scheduleStateKey(record.definitionId, record.instanceId), record]),
  );
  const snapshot = (): readonly ApplicationScheduleStateRecord[] => [...records.values()]
    .sort((left, right) => `${left.definitionId}:${left.instanceId}`.localeCompare(`${right.definitionId}:${right.instanceId}`));
  const persist = async (): Promise<void> => options.persist?.(snapshot());

  return {
    records: snapshot,
    async reconcile(request) {
      const key = scheduleStateKey(request.definition.id, request.instance.id);
      const fencingRevision = optionalScheduleFencingRevision(request.instance.fencingRevision);
      const desired = applicationScheduleDesiredStateRecord(request.definition, request.instance);
      const digest = stableDigest(desired);
      const prior = records.get(key);
      assertApplicationScheduleManagementAuthority({
        definitionId: request.definition.id,
        instanceId: request.instance.id,
        authority: request.definition.authority,
        management: request.management,
        prior: prior?.state === 'active' ? prior.management : undefined,
      });
      if (fencingRevision !== undefined && prior?.fencingRevision !== undefined && fencingRevision < prior.fencingRevision) {
        return convergenceResult(
          request.definition.id,
          request.instance.id,
          prior.revision,
          'stale',
          prior.management ?? request.management,
          prior.fencingRevision,
        );
      }
      if (prior?.state === 'active' && prior.revision === request.instance.revision
        && (fencingRevision === undefined || prior.fencingRevision === undefined || fencingRevision === prior.fencingRevision)) {
        if (prior.digest !== digest) {
          throw new Error(`Schedule ${key} revision ${request.instance.revision} conflicts with different desired state.`);
        }
        if (request.management || (fencingRevision !== undefined && prior.fencingRevision === undefined)) {
          records.set(key, Object.freeze({
            ...prior,
            ...(fencingRevision !== undefined ? { fencingRevision } : {}),
            ...(request.management ? { management: request.management } : {}),
            projection: 'pending',
            updatedAt: now().toISOString(),
          }));
          await persist();
        }
        return convergenceResult(
          request.definition.id,
          request.instance.id,
          request.instance.revision,
          'unchanged',
          request.management,
          fencingRevision ?? prior.fencingRevision,
        );
      }
      const advancedFencing = fencingRevision !== undefined && prior?.fencingRevision !== undefined && fencingRevision > prior.fencingRevision;
      if (request.definition.configuration !== 'fixed' && !advancedFencing && prior?.state === 'active' && compareRevision(request.instance.revision, prior.revision) < 0) {
        throw new Error(`Schedule ${key} revision ${request.instance.revision} is stale; current revision is ${prior.revision}.`);
      }
      if (request.maximumActiveInstances !== undefined) {
        const maximum = positiveInteger(
          request.maximumActiveInstances,
          'schedule maximumActiveInstances',
        );
        const active = snapshot().filter((record) => record.state === 'active').length;
        if (prior?.state !== 'active' && active >= maximum) {
          throw new Error(
            `Schedule instance ceiling ${maximum} is exhausted for this application environment.`,
          );
        }
      }
      records.set(key, Object.freeze({
        schemaVersion: 'archimancy.scheduleState/v1alpha1',
        definitionId: request.definition.id,
        instanceId: request.instance.id,
        revision: request.instance.revision,
        ...(fencingRevision !== undefined ? { fencingRevision } : {}),
        digest,
        state: 'active',
        projection: 'pending',
        desired,
        ...(request.management ? { management: request.management } : {}),
        updatedAt: now().toISOString(),
      }));
      await persist();
      return convergenceResult(
        request.definition.id,
        request.instance.id,
        request.instance.revision,
        prior?.state === 'active' ? 'updated' : 'created',
        request.management,
        fencingRevision,
      );
    },
    async remove(definitionId, instanceId, management, removeOptions) {
      const key = scheduleStateKey(definitionId, instanceId);
      const fencingRevision = optionalScheduleFencingRevision(removeOptions?.fencingRevision);
      const prior = records.get(key);
      if (fencingRevision !== undefined && prior?.fencingRevision !== undefined && fencingRevision < prior.fencingRevision) {
        return convergenceResult(
          definitionId,
          instanceId,
          prior.revision,
          'stale',
          prior.management ?? management,
          prior.fencingRevision,
        );
      }
      const revision = prior?.revision ?? management?.revision ?? 'removed';
      const nextFencingRevision = fencingRevision ?? prior?.fencingRevision;
      records.set(key, Object.freeze({
        schemaVersion: 'archimancy.scheduleState/v1alpha1',
        definitionId,
        instanceId,
        revision,
        ...(nextFencingRevision !== undefined ? { fencingRevision: nextFencingRevision } : {}),
        digest: prior?.digest ?? '',
        state: 'removed',
        projection: 'pending',
        ...(management ? { management } : {}),
        updatedAt: now().toISOString(),
      }));
      await persist();
      return convergenceResult(
        definitionId,
        instanceId,
        revision,
        prior?.state === 'active' ? 'removed' : 'unchanged',
        management,
        nextFencingRevision,
      );
    },
    async pending() {
      return snapshot().filter((record) => record.projection === 'pending');
    },
    async recoveryCandidates() {
      return snapshot().filter((record) =>
        record.state === 'active' || record.projection === 'pending');
    },
    async markProjected(definitionId, instanceId, revision, state) {
      const key = scheduleStateKey(definitionId, instanceId);
      const prior = records.get(key);
      if (!prior || prior.revision !== revision || prior.state !== state) {
        if (prior) {
          records.set(key, Object.freeze({ ...prior, projection: 'pending', updatedAt: now().toISOString() }));
          await persist();
        }
        return false;
      }
      records.set(key, Object.freeze({ ...prior, projection: 'applied', updatedAt: now().toISOString() }));
      await persist();
      return true;
    },
  };
}

function scheduleStateKey(definitionId: string, instanceId: string): string {
  return canonicalJsonV1String(
    [definitionId, instanceId],
    canonicalJsonCompatibleV1Policy,
  );
}

function convergenceResult(
  definitionId: string,
  instanceId: string,
  revision: string,
  state: ApplicationScheduleConvergenceResult['state'],
  management?: ApplicationScheduleManagementReceipt,
  fencingRevision?: number,
): ApplicationScheduleConvergenceResult {
  return {
    definitionId,
    instanceId,
    revision,
    ...(fencingRevision !== undefined ? { fencingRevision } : {}),
    state,
    ...(management ? { management } : {}),
  };
}

export interface ApplicationScheduleAdmissionRunner {
  run<TResult>(
    admission: ApplicationAdmissionInvocationContextV1,
    invoke: () => Promise<TResult>,
  ): Promise<TResult>;
}

export type ApplicationScheduleHandler<TInput extends object, TResult> = (
  input: TInput,
  context: ApplicationScheduleContext,
) => TResult | Promise<TResult>;

export interface ApplicationScheduleHandle<TInput extends object, TResult> {
  (input: TInput): Promise<TResult>;
  readonly kind: 'applicationSchedule';
  readonly definition: ApplicationScheduleDefinitionContract<TInput>;
  readonly graphNode: ApplicationScheduleNode;
  schedule(instance: ApplicationScheduleInstance<TInput>): Promise<ApplicationScheduleConvergenceResult>;
  unschedule(instanceId: string, options?: { readonly fencingRevision?: number }): Promise<ApplicationScheduleConvergenceResult>;
}

export type ApplicationFixedScheduleHandle<TResult> = Omit<
  ApplicationScheduleHandle<Record<string, never>, TResult>,
  'schedule'
> & {
  (): Promise<TResult>;
  schedule(instance?: never): never;
};

export type ApplicationSchedulerToken =
  | ApplicationSchedulerProviderToken
  | ApplicationQualifiedProviderToken<ApplicationSchedulerProvider>;

export interface ApplicationScheduleRegistrar {
  <TResult>(
    options: ApplicationFixedScheduleOptions,
    handler: (context: ApplicationScheduleContext) => TResult | Promise<TResult>,
  ): ApplicationFixedScheduleHandle<TResult>;
  <TInput extends object, TResult>(
    options: ApplicationDynamicScheduleOptions<TInput>,
    handler: ApplicationScheduleHandler<TInput, TResult>,
  ): ApplicationScheduleHandle<TInput, TResult>;
}

export type ApplicationScheduleRuntimeResolver = (
  schedulerNodeId: string,
) => ApplicationScheduleRuntime | undefined;

const scheduleRuntimeResolvers: ApplicationScheduleRuntimeResolver[] = [];

export function installApplicationScheduleRuntimeResolver(
  resolver: ApplicationScheduleRuntimeResolver,
): () => void {
  scheduleRuntimeResolvers.push(resolver);
  return () => {
    const index = scheduleRuntimeResolvers.lastIndexOf(resolver);
    if (index >= 0) scheduleRuntimeResolvers.splice(index, 1);
  };
}

function applicationScheduleRuntime(schedulerNodeId: string): ApplicationScheduleRuntime {
  for (let index = scheduleRuntimeResolvers.length - 1; index >= 0; index -= 1) {
    const runtime = scheduleRuntimeResolvers[index]?.(schedulerNodeId);
    if (runtime) return runtime;
  }
  const injected = Reflect.get(
    globalThis,
    Symbol.for('archimancy.scheduleRuntimeResolver'),
  );
  if (typeof injected === 'function') {
    const runtime = injected(schedulerNodeId);
    if (runtime) return runtime as ApplicationScheduleRuntime;
  }
  throw new Error(
    `No Scheduler runtime is installed for ${schedulerNodeId}. Compile the application for a qualified target or install a matching scheduler resolver.`,
  );
}

export function schedule<TResult>(
  options: ApplicationFixedScheduleOptions,
  handler: (context: ApplicationScheduleContext) => TResult | Promise<TResult>,
): ApplicationFixedScheduleHandle<TResult>;
export function schedule<TInput extends object, TResult>(
  options: ApplicationDynamicScheduleOptions<TInput>,
  handler: ApplicationScheduleHandler<TInput, TResult>,
): ApplicationScheduleHandle<TInput, TResult>;
export function schedule<TInput extends object, TResult>(
  options: ApplicationFixedScheduleOptions | ApplicationDynamicScheduleOptions<TInput>,
  handler:
    | ((context: ApplicationScheduleContext) => TResult | Promise<TResult>)
    | ApplicationScheduleHandler<TInput, TResult>,
): ApplicationFixedScheduleHandle<TResult> | ApplicationScheduleHandle<TInput, TResult> {
  // The default (unqualified) Scheduler; `Scheduler.named(...).schedule` passes its qualification. Not importing
  // the Scheduler token keeps the provider catalog (and TypeKro) out of runtimes that rebuild schedule handles.
  return createApplicationSchedule(
    undefined,
    options,
    handler,
  );
}

export function createApplicationSchedule<TInput extends object, TResult>(
  /** The Scheduler token the schedule names; undefined for the default Scheduler. */
  scheduler: ApplicationSchedulerToken | undefined,
  options: ApplicationFixedScheduleOptions | ApplicationDynamicScheduleOptions<TInput>,
  handler:
    | ((context: ApplicationScheduleContext) => TResult | Promise<TResult>)
    | ApplicationScheduleHandler<TInput, TResult>,
): ApplicationFixedScheduleHandle<TResult> | ApplicationScheduleHandle<TInput, TResult> {
  const normalized = normalizeScheduleDefinition(options);
  const fixed = normalized.configuration === 'fixed';
  const runtimeHandler: ApplicationScheduleHandler<TInput, TResult> = fixed
    ? async (_input, context) => (handler as (context: ApplicationScheduleContext) => TResult | Promise<TResult>)(context)
    : handler as ApplicationScheduleHandler<TInput, TResult>;
  const inferredDependencies = expandApplicationCallbackDependencies({
    calls: [handler, ...(options.__generatedCalls ?? [])],
    bindings: options.__generatedBindings,
  });
  const capturedProviderBindings = inferredDependencies.providerBindings;
  const providerBindings = capturedProviderBindings.filter(
    (binding) =>
      binding.operation !== undefined
      || !capturedProviderBindings.some(
        (candidate) =>
          candidate.operation !== undefined
          && candidate.provider.nodeId === binding.provider.nodeId,
      ),
  );
  // Every registered handle the handler captures is bound into the schedule worker by its kind (see
  // `applicationScheduleHandleReach`), so the handle's declaration is never replayed into the worker. A compiled
  // runtime evaluates the generated callback, whose bindings the compiler already resolved.
  const handles = applicationScheduleHandleBindings(normalized.id, inferredDependencies, !applicationCompiledRuntime);
  const { feedBindings, workflowBindings, queryBindings } = handles;
  const boundIdentifiers = [...feedBindings, ...workflowBindings, ...queryBindings].map(({ identifier }) => identifier);
  const serialized = serializeApplicationCallback({
    registrar: 'schedule',
    argumentIndex: 1,
    property: 'handler',
    label: `Schedule ${normalized.id}`,
    callback: handler as (...args: never[]) => unknown,
    allowDeferredResolution: true,
    feedCaptures: 'bound',
    ...(boundIdentifiers.length > 0
      ? { injectedIdentifiers: [...new Set(boundIdentifiers.flatMap((identifier) => [identifier, identifier.split('.')[0] ?? identifier]))] }
      : {}),
  });
	const durableTarget = directApplicationScheduleDurableTarget(
		serialized.source,
		inferredDependencies,
		normalized.configuration,
	);
  // A handler that only starts one durable block lowers to that block's start; any other handler runs in the worker,
  // which reaches only the handle kinds it binds.
  const [refusal] = handles.refusals;
  if (refusal && !durableTarget) throw new Error(refusal);
  const qualification = (scheduler === undefined ? undefined : Reflect.get(scheduler, 'qualification')) as
    | { readonly name: string; readonly compatibilityRevision: string }
    | undefined;
  const schedulerNodeId = applicationProviderGraphNodeId(
    'Scheduler',
    qualification,
  );
  const overlapBy = options.overlapBy
    ? serializeApplicationCallback({
        registrar: 'schedule',
        argumentIndex: 0,
        property: 'overlapBy',
        label: `Schedule ${normalized.id} overlap key`,
        callback: options.overlapBy as (...args: never[]) => unknown,
        allowDeferredResolution: true,
      })
    : undefined;
  const revalidate = normalized.authority?.revalidate
    ? serializeApplicationCallback({
        registrar: 'schedule',
        argumentIndex: 0,
        property: 'authority.revalidate',
        label: `Schedule ${normalized.id} authority revalidation`,
        callback: normalized.authority.revalidate as (...args: never[]) => unknown,
        allowDeferredResolution: true,
      })
    : undefined;
  if (normalized.authority && !revalidate) {
    throw new Error(`Schedule ${normalized.id} runs as a principal and requires authority.revalidate.`);
  }
  const graphNode: ApplicationScheduleNode = Object.freeze({
    id: `schedule.${normalized.id}`,
    kind: 'schedule',
    name: normalized.id,
    stability: 'stable',
    definition: {
      id: normalized.id,
      configuration: normalized.configuration,
      ...(normalized.input
        ? { input: declaredSchema(() => normalized.input!, `${normalized.id}.input`) }
        : {}),
      ...(normalized.cron ? { cron: normalized.cron } : {}),
      ...(normalized.every ? { every: normalized.every } : {}),
      ...(normalized.at ? { at: normalized.at } : {}),
      timezone: normalized.timezone,
      overlap: normalized.overlap,
      ...(overlapBy ? { overlapBy } : {}),
      misfires: normalized.misfires,
      maximumLatenessSeconds: normalized.maximumLatenessSeconds,
      ...(normalized.maxRunAgeSeconds !== undefined ? { maxRunAgeSeconds: normalized.maxRunAgeSeconds } : {}),
      ...(normalized.maximumCatchUp ? { maximumCatchUp: normalized.maximumCatchUp } : {}),
      retry: normalized.retry,
      requirements: normalized.requirements,
      ...(revalidate ? { authority: { runAs: 'principal' as const, revalidate } } : {}),
    },
    scheduler: { interface: 'Scheduler' as const, nodeId: schedulerNodeId },
    state: { interface: 'TransactionalDatabase' as const, nodeId: 'provider.TransactionalDatabase' },
    ...(providerBindings.length > 0 ? { providerBindings } : {}),
    ...(feedBindings.length > 0 && !durableTarget ? { feedBindings } : {}),
    ...(workflowBindings.length > 0 && !durableTarget ? { workflowBindings } : {}),
    ...(queryBindings.length > 0 && !durableTarget ? { queryBindings } : {}),
		...(durableTarget ? { target: durableTarget } : { handler: serialized }),
    functionNative: true,
  });
  const callable = async (input: TInput): Promise<TResult> => {
    const validated = normalized.input
      ? validateMessage(normalized.input, input, `${normalized.id}.input`)
      : {} as TInput;
    return applicationScheduleRuntime(schedulerNodeId).invoke({
      definition: normalized,
      input: validated,
      handler: runtimeHandler,
      callerAdmission: requireApplicationInvocationAdmission(),
    });
  };
  return Object.assign(callable, {
    kind: 'applicationSchedule' as const,
    definition: normalized,
    graphNode,
    schedule: async (instance: ApplicationScheduleInstance<TInput>) => {
      if (fixed) {
        throw new Error(`Fixed schedule ${normalized.id} cannot create dynamic instances.`);
      }
      const normalizedInstance = normalizeScheduleInstance(normalized, instance);
      const management = applicationScheduleManagementReceipt({
        action: 'configure',
        definitionId: normalized.id,
        instanceId: normalizedInstance.id,
        revision: normalizedInstance.revision,
        admission: requireApplicationInvocationAdmission(),
        recordAuthority: normalized.authority !== undefined,
      });
      const converged = await applicationScheduleRuntime(schedulerNodeId).reconcile({
        definition: normalized,
        instance: normalizedInstance,
        handler: runtimeHandler,
        management,
      });
      return { ...converged, management: converged.management ?? management };
    },
    unschedule: async (instanceId: string, unscheduleOptions?: { readonly fencingRevision?: number }) => {
      const normalizedInstanceId = nonEmptyId(instanceId, 'schedule instance id');
      const fencingRevision = optionalScheduleFencingRevision(unscheduleOptions?.fencingRevision);
      const management = applicationScheduleManagementReceipt({
        action: 'remove',
        definitionId: normalized.id,
        instanceId: normalizedInstanceId,
        revision: 'removed',
        admission: requireApplicationInvocationAdmission(),
      });
      const converged = await applicationScheduleRuntime(schedulerNodeId).remove(
        normalized.id,
        normalizedInstanceId,
        management,
        fencingRevision !== undefined ? { fencingRevision } : undefined,
      );
      return { ...converged, management: converged.management ?? management };
    },
    [applicationScheduleHandlerSymbol]: runtimeHandler,
  }) as ApplicationScheduleHandle<TInput, TResult>;
}

type ApplicationScheduleDurableBinding =
  | ApplicationTaskBinding<object, object>
  | ApplicationWorkflowBinding<object, object>
  | ApplicationJobBinding<object, object>;

const scheduleBound = { reach: 'bound' } as const;
const scheduleRefused = (reason: string) => ({ reach: 'refused', reason }) as const;

/**
 * How a schedule handler reaches each registered handle kind. Bound kinds are injected into the schedule worker:
 * workflows and tasks start through the private workflow gateway, views run against the application database under
 * the occurrence's admission, and feeds deliver through the feed's worker. A refused kind names how to reach it.
 */
export const applicationScheduleHandleReach: ApplicationCallableHandleReachTable = Object.freeze({
  applicationWorkflow: scheduleBound,
  applicationTask: scheduleBound,
  applicationQuery: scheduleBound,
  applicationFeed: scheduleBound,
  applicationJob: scheduleRefused('A schedule handler does not start Jobs. Schedule the Job itself with Job.schedule(id, input, { cron }), or start it from a workflow the schedule runs.'),
  applicationActor: scheduleRefused('An actor admits a managed call only under an execution principal (a task, processor or agent run) with its workload-authority envelope, and a schedule occurrence runs under a service principal. Call the actor from a task the schedule runs.'),
  applicationSchedule: scheduleRefused('A schedule handler does not manage schedule instances. Manage them from a route, processor or workflow.'),
  applicationSignalDefinition: scheduleRefused('A schedule handler does not decide signals. Decide the signal from the route or workflow that owns it.'),
  applicationAgent: scheduleRefused('A schedule handler does not run agents. Run the agent from a workflow the schedule runs, which retries it durably.'),
  applicationSaga: scheduleRefused('A schedule handler does not run sagas. Run the saga from a workflow the schedule runs.'),
  applicationStream: scheduleRefused('A schedule handler does not emit to streams. Emit from the model mutation or workflow that owns the event.'),
  applicationModelCommand: scheduleRefused('A schedule handler does not issue model commands. Write through a feed or a workflow the schedule runs.'),
});

/**
 * The registered handles a schedule handler captures, directly or through module helpers, by the identifiers that
 * reach them, and a named refusal for each captured kind a schedule does not bind. The compiler checks each bound
 * contract against the registered node.
 */
function applicationScheduleHandleBindings(
  scheduleId: string,
  dependencies: ReturnType<typeof expandApplicationCallbackDependencies>,
  inspect: boolean,
): {
  readonly feedBindings: NonNullable<ApplicationScheduleNode['feedBindings']>;
  readonly workflowBindings: NonNullable<ApplicationScheduleNode['workflowBindings']>;
  readonly queryBindings: NonNullable<ApplicationScheduleNode['queryBindings']>;
  readonly refusals: readonly string[];
} {
  // A captured feed handle is bound like a route's: the schedule worker injects a client of the feed's worker.
  const feedBindings = Object.entries(applicationCallbackFeedBindings(dependencies.bindings))
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([identifier, binding]) => ({ identifier, feed: { nodeId: `feed.${binding.id}` } }));
  if (!inspect) return { feedBindings, workflowBindings: [], queryBindings: [], refusals: [] };
  const identifiersOf = (value: unknown) => [...new Set(Object.entries(dependencies.bindings)
    .filter(([identifier, candidate]) => candidate === value && !/^generatedCall\d+$/u.test(identifier))
    .map(([identifier]) => identifier))];
  const workflowBindings: NonNullable<ApplicationScheduleNode['workflowBindings']>[number][] = [];
  const queryBindings: NonNullable<ApplicationScheduleNode['queryBindings']>[number][] = [];
  const refusals: string[] = [];
  const values = new Set<unknown>([...Object.values(dependencies.bindings), ...dependencies.calls]);
  for (const value of values) {
    const captured = applicationCapturedCallableHandle(value);
    if (!captured) continue;
    const reach = applicationScheduleHandleReach[captured.kind];
    if (reach.reach === 'refused') {
      refusals.push(`Schedule ${scheduleId} reaches ${captured.kind} ${captured.id}, which a schedule handler does not bind: ${reach.reason}`);
      continue;
    }
    if (captured.kind === 'applicationQuery') {
      const identifiers = identifiersOf(value);
      if (identifiers.length === 0) {
        refusals.push(`Schedule ${scheduleId} reaches view ${captured.id} without a capturable identifier; capture the view by name.`);
      }
      queryBindings.push(...identifiers.map((identifier) => ({ identifier, query: { nodeId: `query.${captured.id}` } })));
      continue;
    }
    if (captured.kind !== 'applicationWorkflow' && captured.kind !== 'applicationTask') continue;
    // typecast: the kind discriminant above identifies a registered workflow or task handle.
    const handle = value as ApplicationTaskBinding<object, object> | ApplicationWorkflowBinding<object, object>;
    const kind = captured.kind === 'applicationTask' ? 'task' as const : 'workflow' as const;
    const { definition } = handle;
    // `Handle.run` is the handle itself, so `Handle.run(...)` captures it at `Handle.run`; bind the whole handle at
    // its root, which also serves `Handle.start(...)` and the handle's other members.
    const identifiers = [...new Set(identifiersOf(value)
      .map((identifier) => identifier.endsWith('.run') ? identifier.slice(0, -'.run'.length) : identifier))];
    if (identifiers.length === 0) {
      refusals.push(`Schedule ${scheduleId} reaches ${kind} ${definition.id} without a capturable identifier; capture the handle by name.`);
      continue;
    }
    const contract = {
      name: definition.name,
      version: definition.version,
      input: declaredSchema(() => definition.input, `${definition.id}.input`),
      output: declaredSchema(() => definition.output, `${definition.id}.output`),
    };
    workflowBindings.push(...identifiers.map((identifier) => ({
      identifier,
      kind,
      target: { nodeId: `${kind}.${kubernetesNameSegment(definition.id)}` },
      contract,
    })));
  }
  const byIdentifier = <T extends { readonly identifier: string }>(entries: readonly T[]) =>
    [...new Map(entries.map((entry) => [entry.identifier, entry])).values()]
      .sort((left, right) => left.identifier.localeCompare(right.identifier));
  return { feedBindings, workflowBindings: byIdentifier(workflowBindings), queryBindings: byIdentifier(queryBindings), refusals };
}

/**
 * A transparent `schedule(..., input => Durable(input))` wrapper has no
 * independent execution semantics. Lower it to the canonical durable-start
 * graph edge so generated schedule workers invoke the private workflow
 * gateway instead of replaying the authoring-time workflow declaration.
 */
function directApplicationScheduleDurableTarget(
  source: string,
  dependencies: ReturnType<typeof expandApplicationCallbackDependencies>,
  configuration: 'fixed' | 'dynamic',
): ApplicationScheduleNode['target'] | undefined {
  if (configuration !== 'dynamic') return undefined;
  const durableBindings = dependencies.calls.filter(
    (candidate): candidate is ApplicationScheduleDurableBinding =>
      typeof candidate === 'function'
      && (
        Reflect.get(candidate, 'kind') === 'applicationTask'
        || Reflect.get(candidate, 'kind') === 'applicationWorkflow'
        || Reflect.get(candidate, 'kind') === 'applicationJob'
      ),
  );
  for (const binding of durableBindings) {
    const aliases = Object.entries(dependencies.bindings)
      .filter(
        ([identifier, candidate]) =>
          candidate === binding && !/^generatedCall\d+$/u.test(identifier),
      )
      .map(([identifier]) => identifier)
      .sort();
    for (const alias of aliases) {
      if (!isDirectApplicationScheduleDurableInvocation(source, alias)) continue;
      const kind: 'task' | 'workflow' | 'job' =
        binding.kind === 'applicationTask'
          ? 'task'
          : binding.kind === 'applicationWorkflow'
            ? 'workflow'
            : 'job';
      const definition = binding.kind === 'applicationJob'
        ? {
            id: binding.definition.id,
            name: binding.definition.id.includes('.')
              ? binding.definition.id.slice(0, binding.definition.id.lastIndexOf('.'))
              : binding.definition.id,
            version: binding.definition.id.includes('.')
              ? binding.definition.id.slice(binding.definition.id.lastIndexOf('.') + 1)
              : 'v1',
            input: binding.definition.contract.input,
          }
        : binding.definition;
      return Object.freeze({
        kind: 'durableStart' as const,
        durable: {
          kind,
          nodeId: `${kind}.${kubernetesNameSegment(definition.id)}`,
        },
        contract: {
          name: definition.name,
          version: definition.version,
          input: declaredSchema(
            () => definition.input,
            `${definition.id}.input`,
          ),
        },
        input: { kind: 'scheduleInput' as const },
      });
    }
  }
  return undefined;
}

function isDirectApplicationScheduleDurableInvocation(
  source: string,
  alias: string,
): boolean {
  const identifier = '[A-Za-z_$][A-Za-z0-9_$]*';
  const escapedAlias = alias.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  const arrow = new RegExp(
    `^(?:async\\s+)?(?:(${identifier})|\\(\\s*(${identifier})\\s*\\))\\s*=>\\s*(?:await\\s+)?${escapedAlias}\\(\\s*(${identifier})\\s*\\)\\s*;?$`,
    'u',
  );
  const direct = arrow.exec(source.trim());
  if (direct && (direct[1] ?? direct[2]) === direct[3]) return true;
  const block = new RegExp(
    `^(?:async\\s+)?(?:(${identifier})|\\(\\s*(${identifier})\\s*\\))\\s*=>\\s*\\{\\s*return\\s+(?:await\\s+)?${escapedAlias}\\(\\s*(${identifier})\\s*\\)\\s*;?\\s*\\}\\s*;?$`,
    'u',
  );
  const returned = block.exec(source.trim());
  return Boolean(returned && (returned[1] ?? returned[2]) === returned[3]);
}

/** Generated-runtime seam that rehydrates one captured handle without replaying application setup. */
export function hydrateApplicationScheduleHandle<TInput extends object, TResult>(options: {
  readonly definition: ApplicationScheduleDefinitionContract<TInput>;
  readonly graphNode: ApplicationScheduleNode;
  readonly schedulerNodeId: string;
  readonly runtime: ApplicationScheduleRuntime;
}): ApplicationScheduleHandle<TInput, TResult> {
  if (options.graphNode.kind !== 'schedule'
    || options.graphNode.definition.id !== options.definition.id
    || options.graphNode.scheduler.nodeId !== options.schedulerNodeId) {
    throw new Error(`Schedule ${options.definition.id} runtime contract does not match its canonical graph identity.`);
  }
  const unavailableHandler: ApplicationScheduleHandler<TInput, TResult> = async () => {
    throw new Error(`Schedule ${options.definition.id} handler executes only in its generated schedule-control boundary.`);
  };
  const callable = async (input: TInput): Promise<TResult> => {
    const validated = options.definition.input
      ? validateMessage(options.definition.input, input, `${options.definition.id}.input`)
      : {} as TInput;
    return options.runtime.invoke({
      definition: options.definition,
      input: validated,
      handler: unavailableHandler,
      callerAdmission: requireApplicationInvocationAdmission(),
    });
  };
  return Object.assign(callable, {
    kind: 'applicationSchedule' as const,
    definition: options.definition,
    graphNode: options.graphNode,
    schedule: async (instance: ApplicationScheduleInstance<TInput>) => {
      if (options.definition.configuration === 'fixed') {
        throw new Error(`Fixed schedule ${options.definition.id} cannot create dynamic instances.`);
      }
      const normalizedInstance = normalizeScheduleInstance(options.definition, instance);
      const management = applicationScheduleManagementReceipt({
        action: 'configure',
        definitionId: options.definition.id,
        instanceId: normalizedInstance.id,
        revision: normalizedInstance.revision,
        admission: requireApplicationInvocationAdmission(),
        recordAuthority: options.definition.authority !== undefined,
      });
      const converged = await options.runtime.reconcile({
        definition: options.definition,
        instance: normalizedInstance,
        handler: unavailableHandler,
        management,
      });
      return { ...converged, management: converged.management ?? management };
    },
    unschedule: async (instanceId: string, unscheduleOptions?: { readonly fencingRevision?: number }) => {
      const normalizedInstanceId = nonEmptyId(instanceId, 'schedule instance id');
      const fencingRevision = optionalScheduleFencingRevision(unscheduleOptions?.fencingRevision);
      const management = applicationScheduleManagementReceipt({
        action: 'remove',
        definitionId: options.definition.id,
        instanceId: normalizedInstanceId,
        revision: 'removed',
        admission: requireApplicationInvocationAdmission(),
      });
      const converged = await options.runtime.remove(
        options.definition.id,
        normalizedInstanceId,
        management,
        fencingRevision !== undefined ? { fencingRevision } : undefined,
      );
      return { ...converged, management: converged.management ?? management };
    },
    [applicationScheduleHandlerSymbol]: unavailableHandler,
  }) as ApplicationScheduleHandle<TInput, TResult>;
}

function normalizeScheduleDefinition<TInput extends object>(
  options: ApplicationFixedScheduleOptions | ApplicationDynamicScheduleOptions<TInput>,
): ApplicationScheduleDefinitionContract<TInput> {
  const id = nonEmptyId(options.id, 'schedule definition id');
  const configuration = options.input ? 'dynamic' : 'fixed';
  const cadence = normalizeCadence(options);
  if (configuration === 'fixed' && cadence.count !== 1) {
    throw new Error(`Fixed schedule ${id} requires exactly one of cron, every, or at.`);
  }
  if (configuration === 'dynamic' && cadence.count !== 0) {
    throw new Error(`Dynamic schedule ${id} receives cron, every, or at from each instance.`);
  }
  const misfires = options.misfires ?? 'latest';
  const maximumCatchUp = options.maximumCatchUp;
  if (misfires === 'all-bounded' && (!Number.isSafeInteger(maximumCatchUp) || (maximumCatchUp ?? 0) < 1)) {
    throw new Error(`Schedule ${id} with all-bounded misfires requires a positive maximumCatchUp.`);
  }
  if (misfires !== 'all-bounded' && maximumCatchUp !== undefined) {
    throw new Error(`Schedule ${id} may declare maximumCatchUp only with all-bounded misfires.`);
  }
  const maximumLatenessSeconds = parseDurationSeconds(
    options.maximumLateness ?? '5m',
    `${id} maximumLateness`,
  );
  const maxRunAgeSeconds = options.maxRunAge !== undefined
    ? parseDurationSeconds(options.maxRunAge, `${id} maxRunAge`)
    : undefined;
  const overlap = options.overlap ?? 'skip';
  if (overlap !== 'allow' && overlap !== 'skip' && overlap !== 'cancel-previous') {
    throw new Error(`Schedule ${id} overlap must be 'allow', 'skip', or 'cancel-previous'.`);
  }
  const timezone = options.timezone?.trim() || 'UTC';
  assertTimeZone(timezone);
  const retry = {
    maxAttempts: positiveInteger(options.retry?.maxAttempts ?? 4, `${id} retry.maxAttempts`),
    maximumAgeSeconds: parseDurationSeconds(options.retry?.maximumAge ?? '6h', `${id} retry.maximumAge`),
  };
  const authority = normalizeApplicationScheduleAuthority(id, configuration, options.authority);
  return Object.freeze({
    id,
    configuration,
    ...(options.input ? { input: options.input } : {}),
    ...(cadence.cron ? { cron: cadence.cron } : {}),
    ...(cadence.every ? { every: cadence.every } : {}),
    ...(cadence.at ? { at: cadence.at } : {}),
    timezone,
    overlap,
    ...(options.overlapBy ? { overlapBy: options.overlapBy } : {}),
    misfires,
    maximumLatenessSeconds,
    ...(maxRunAgeSeconds !== undefined ? { maxRunAgeSeconds } : {}),
    ...(maximumCatchUp ? { maximumCatchUp } : {}),
    retry,
    requirements: {
      configuration: options.requirements?.configuration ?? configuration,
      cardinality: options.requirements?.cardinality ?? (configuration === 'dynamic' ? 'high' : 'bounded'),
      precision: options.requirements?.precision ?? 'minute',
    },
    ...(authority ? { authority } : {}),
  });
}

function normalizeScheduleInstance<TInput extends object>(
  definition: ApplicationScheduleDefinitionContract<TInput>,
  instance: ApplicationScheduleInstance<TInput>,
): ApplicationScheduleInstance<TInput> {
  const id = nonEmptyId(instance.id, 'schedule instance id');
  const revision = nonEmptyString(instance.revision, `schedule ${id} revision`);
  const fencingRevision = optionalScheduleFencingRevision(instance.fencingRevision);
  const cadence = normalizeCadence(instance);
  if (cadence.count !== 1) {
    throw new Error(`Schedule instance ${definition.id}/${id} requires exactly one of cron, every, or at.`);
  }
  const timezone = instance.timezone?.trim() || definition.timezone;
  assertTimeZone(timezone);
  return Object.freeze({
    id,
    revision,
    ...(fencingRevision !== undefined ? { fencingRevision } : {}),
    input: definition.input
      ? validateMessage(definition.input, instance.input, `${definition.id}.input`)
      : instance.input,
    ...(cadence.cron ? { cron: cadence.cron } : {}),
    ...(cadence.every ? { every: cadence.every } : {}),
    ...(cadence.at ? { at: cadence.at } : {}),
    timezone,
    enabled: instance.enabled ?? true,
    ...(instance.deleteAfterCompletion ? { deleteAfterCompletion: true } : {}),
  });
}

function optionalScheduleFencingRevision(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new Error('archimancy-schedule-fencing-revision-invalid: fencingRevision must be a non-negative safe integer.');
  }
  return value;
}

function normalizeCadence(value: {
  readonly cron?: string;
  readonly every?: string;
  readonly at?: string | Date;
}): { readonly count: number; readonly cron?: string; readonly every?: string; readonly at?: string } {
  const cron = value.cron?.trim();
  const every = value.every?.trim();
  const at = value.at instanceof Date ? value.at.toISOString() : value.at?.trim();
  if (cron) validateCronExpression(cron);
  if (every) parseDurationSeconds(every, 'schedule every');
  if (at && (!isRfc3339Timestamp(at) || !Number.isFinite(Date.parse(at)))) {
    throw new Error(`Schedule at must be an RFC 3339 timestamp with an explicit offset; received ${JSON.stringify(at)}.`);
  }
  return {
    count: [cron, every, at].filter(Boolean).length,
    ...(cron ? { cron } : {}),
    ...(every ? { every } : {}),
    ...(at ? { at: new Date(at).toISOString() } : {}),
  };
}

function nonEmptyId(value: string, label: string): string {
  const normalized = value.trim();
  if (!/^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/u.test(normalized)) {
    throw new Error(`${label} must be a stable lower-case identifier; received ${JSON.stringify(value)}.`);
  }
  return normalized;
}

function nonEmptyString(value: string, label: string): string {
  const normalized = value.trim();
  if (!normalized) throw new Error(`${label} must not be empty.`);
  return normalized;
}

function positiveInteger(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value < 1) throw new Error(`${label} must be a positive integer.`);
  return value;
}

export function parseApplicationScheduleDuration(value: string): number {
  return parseDurationSeconds(value, 'schedule duration');
}

function parseDurationSeconds(value: string, label: string): number {
  const match = /^(\d+)(s|m|h|d)$/u.exec(value.trim());
  if (!match) throw new Error(`${label} must use a positive duration such as 30s, 5m, 2h, or 1d.`);
  const amount = Number(match[1]);
  const multiplier = match[2] === 's' ? 1 : match[2] === 'm' ? 60 : match[2] === 'h' ? 3_600 : 86_400;
  return positiveInteger(amount * multiplier, label);
}

function validateCronExpression(value: string): void {
  const fields = value.split(/\s+/u);
  if (fields.length !== 5) throw new Error(`Schedule cron must contain five fields; received ${JSON.stringify(value)}.`);
  if (fields.some((field) => !/^[0-9*/,-]+$/u.test(field))) {
    throw new Error(`Schedule cron contains unsupported syntax: ${JSON.stringify(value)}.`);
  }
  const bounds = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 6]] as const;
  fields.forEach((field, index) => {
    const fieldBounds = bounds[index];
    if (!fieldBounds) throw invalidCron(value);
    validateCronField(field, fieldBounds[0], fieldBounds[1], value);
  });
}

function validateCronField(field: string, minimum: number, maximum: number, expression: string): void {
  for (const part of field.split(',')) {
    const segments = part.split('/');
    if (segments.length > 2) throw invalidCron(expression);
    const [range = '', stepValue] = segments;
    if (stepValue !== undefined) {
      const step = Number(stepValue);
      if (!Number.isSafeInteger(step) || step < 1) throw invalidCron(expression);
    }
    if (range === '*') continue;
    // Number('') is zero; a missing list/range endpoint is never a cron value.
    if (!/^\d+(?:-\d+)?$/u.test(range)) throw invalidCron(expression);
    const values = range.split('-');
    if (values.length > 2) throw invalidCron(expression);
    const start = Number(values[0]);
    const end = Number(values[1] ?? values[0]);
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)
      || start < minimum || end > maximum || start > end) {
      throw invalidCron(expression);
    }
  }
}

function invalidCron(expression: string): Error {
  return new Error(`Schedule cron contains an out-of-range or malformed field: ${JSON.stringify(expression)}.`);
}

function isRfc3339Timestamp(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/u.test(value);
}

function assertTimeZone(value: string): void {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value }).format(new Date(0));
  } catch {
    throw new Error(`Schedule timezone ${JSON.stringify(value)} is not a valid IANA timezone.`);
  }
}

interface MemoryScheduleInstance {
  readonly key: string;
  readonly definition: ApplicationScheduleDefinitionContract<object>;
  readonly instance: ApplicationScheduleInstance<object>;
  readonly handler: ApplicationScheduleHandler<object, unknown>;
  readonly digest: string;
  readonly anchorAt: string;
  readonly lastEvaluatedAt: string;
  readonly management?: ApplicationScheduleManagementReceipt;
  readonly paused?: ApplicationScheduleAuthorityPause;
}

function applicationScheduleManagementReceipt(options: {
  readonly action: 'configure' | 'remove';
  readonly definitionId: string;
  readonly instanceId: string;
  readonly revision: string;
  readonly admission: ApplicationAdmissionInvocationContextV1;
  readonly recordAuthority?: boolean;
}): ApplicationScheduleManagementReceipt {
  const evidence = {
    action: options.action,
    definitionId: options.definitionId,
    instanceId: options.instanceId,
    revision: options.revision,
    principalId: options.admission.principal.id,
    authorityRevision: options.admission.authorityRevision,
    trustedContextDigest: options.admission.trustedContext.digest,
    correlationId: options.admission.correlationId,
    ...(options.admission.causationId
      ? { causationId: options.admission.causationId }
      : {}),
    ...(options.admission.authorizationReceipt
      ? { authorizationReceiptId: options.admission.authorizationReceipt.id }
      : {}),
    ...(options.recordAuthority
      ? { authority: applicationScheduleRecordedAuthority(options.definitionId, options.admission) }
      : {}),
  };
  return Object.freeze({
    apiVersion: 'archimancy.scheduleManagement/v1alpha1',
    id: `schedule-management:${stableDigest(evidence)}`,
    ...evidence,
    admittedAt: options.admission.principal.admittedAt,
  });
}

export interface DeterministicApplicationScheduleRuntime extends ApplicationScheduleRuntime {
  registerFixed<TResult>(
    definition: ApplicationScheduleDefinitionContract<Record<string, never>>,
    handler: ApplicationScheduleHandler<Record<string, never>, TResult>,
  ): Promise<ApplicationScheduleConvergenceResult>;
  tick(now: Date): Promise<readonly ApplicationScheduleOccurrenceReceipt[]>;
  occurrences(): readonly ApplicationScheduleOccurrenceReceipt[];
  instances(): readonly ApplicationScheduleInstance<object>[];
  snapshot(): ApplicationScheduleRuntimeSnapshot;
}

/** Framework bootstrap seam. Application code should export the fixed schedule handle. */
export function registerFixedApplicationSchedule<TResult>(
  runtime: DeterministicApplicationScheduleRuntime,
  handle: ApplicationFixedScheduleHandle<TResult>,
): Promise<ApplicationScheduleConvergenceResult> {
  const handler = Reflect.get(handle, applicationScheduleHandlerSymbol);
  if (typeof handler !== 'function') throw new Error(`Schedule ${handle.definition.id} has no framework runtime handler.`);
  return runtime.registerFixed(handle.definition, handler as ApplicationScheduleHandler<Record<string, never>, TResult>);
}

/**
 * Executes one admitted occurrence under a durable occurrence authority: it
 * deduplicates by occurrence, fences overlap, keeps the receipt, and runs the
 * handler (for example `executePostgresApplicationScheduleAdmission`). It
 * returns the stored receipt for an occurrence that already completed, and
 * throws when another lease holds the occurrence.
 */
export type ApplicationScheduleOccurrenceExecutor = <TInput extends object, TResult>(execution: {
  readonly handle: ApplicationScheduleExecutableHandle<TInput, TResult>;
  readonly admission: ApplicationScheduleAdmission;
  readonly admissionRunner?: ApplicationScheduleAdmissionRunner;
}) => Promise<ApplicationScheduleOccurrenceReceipt<TResult>>;

export function createDeterministicApplicationScheduleRuntime(options: {
  readonly applicationId: string;
  readonly environmentId: string;
  readonly now?: () => Date;
  readonly snapshot?: ApplicationScheduleRuntimeSnapshot;
  readonly persist?: (snapshot: ApplicationScheduleRuntimeSnapshot) => void | Promise<void>;
  readonly admissionRunner?: ApplicationScheduleAdmissionRunner;
  /**
   * Durable desired state. Reconcile and remove commit here first, then the
   * in-process timer is projected and the record marked projected, as a
   * provider scheduler projects to its own timer.
   */
  readonly stateAuthority?: ApplicationScheduleStateAuthority;
  /** Durable occurrence execution. Without it occurrences run in memory. */
  readonly occurrenceExecutor?: ApplicationScheduleOccurrenceExecutor;
}): DeterministicApplicationScheduleRuntime {
  const now = options.now ?? (() => new Date());
  if (options.snapshot && (options.snapshot.applicationId !== options.applicationId || options.snapshot.environmentId !== options.environmentId)) {
    throw new Error('Schedule runtime snapshot belongs to a different application or environment.');
  }
  let revision = options.snapshot?.revision ?? 0;
  const restoredInstances = new Map((options.snapshot?.instances ?? []).map((entry) => [entry.key, entry]));
  const instances = new Map<string, MemoryScheduleInstance>();
  const removedFencingRevisions = new Map<string, { readonly revision: string; readonly fencingRevision: number; readonly management?: ApplicationScheduleManagementReceipt }>();
  const occurrences = new Map<string, ApplicationSchedulePersistedOccurrence>(
    (options.snapshot?.occurrences ?? []).map((entry) => [entry.occurrenceId, entry]),
  );
  const inFlight = new Map<string, AbortController>();

  const snapshot = (): ApplicationScheduleRuntimeSnapshot => ({
    schemaVersion: 'archimancy.scheduleRuntime/v1alpha1',
    applicationId: options.applicationId,
    environmentId: options.environmentId,
    revision,
    instances: [...instances.values()].map(({ key, definition, instance, digest, anchorAt, lastEvaluatedAt, management, paused }) => ({
      key,
      definitionId: definition.id,
      instance,
      digest,
      anchorAt,
      lastEvaluatedAt,
      ...(management ? { management } : {}),
      ...(paused ? { paused } : {}),
    })).sort((left, right) => left.key.localeCompare(right.key)),
    occurrences: [...occurrences.values()].sort((left, right) => left.occurrenceId.localeCompare(right.occurrenceId)),
  });
  const persist = async (): Promise<void> => {
    revision += 1;
    await options.persist?.(snapshot());
  };

  const invoke = async <TInput extends object, TResult>(request: {
    readonly definition: ApplicationScheduleDefinitionContract<TInput>;
    readonly input: TInput;
    readonly handler: ApplicationScheduleHandler<TInput, TResult>;
    readonly callerAdmission: ApplicationAdmissionInvocationContextV1;
  }): Promise<TResult> => {
    const admitted = now();
    const occurrenceId = applicationScheduleOccurrenceId({
      applicationId: options.applicationId,
      environmentId: options.environmentId,
      definitionId: request.definition.id,
      instanceId: 'immediate',
      scheduledAt: admitted.toISOString(),
    });
    const signal = new AbortController().signal;
		const invocationAdmission = applicationScheduleImmediateInvocationAdmission({
			caller: request.callerAdmission,
			definitionId: request.definition.id,
			instanceId: 'immediate',
			occurrenceId,
			admittedAt: admitted.toISOString(),
			maximumAgeSeconds: request.definition.retry.maximumAgeSeconds,
		});
    const invokeHandler = () => runApplicationTelemetryBoundary({ kind: 'schedule', identity: request.definition.id, attempt: 1, attributes: { 'archimancy.schedule.trigger': 'immediate' } }, async () => request.handler(request.input, {
      definitionId: request.definition.id,
      instanceId: 'immediate',
      occurrenceId,
      scheduledAt: admitted.toISOString(),
      admittedAt: admitted.toISOString(),
      startedAt: admitted.toISOString(),
      attempt: 1,
      trigger: 'immediate',
		admission: invocationAdmission,
      signal,
    }));
    return options.admissionRunner
      ? options.admissionRunner.run(invocationAdmission, invokeHandler)
      : invokeHandler();
  };

  const reconcileProjection: DeterministicApplicationScheduleRuntime['reconcile'] = async (request) => {
      const key = `${request.definition.id}:${request.instance.id}`;
      const fencingRevision = optionalScheduleFencingRevision(request.instance.fencingRevision);
      const digest = applicationScheduleDesiredStateDigest(
        request.definition,
        request.instance,
      );
      const existing = instances.get(key);
      const restored = restoredInstances.get(key);
      assertApplicationScheduleManagementAuthority({
        definitionId: request.definition.id,
        instanceId: request.instance.id,
        authority: request.definition.authority,
        management: request.management,
        prior: (existing ?? restored)?.management,
      });
      const previous = existing ?? (restored && restored.definitionId === request.definition.id
        ? {
            ...restored,
            definition: request.definition as unknown as ApplicationScheduleDefinitionContract<object>,
            handler: request.handler as ApplicationScheduleHandler<object, unknown>,
          }
        : undefined);
      const removedTombstone = !previous ? removedFencingRevisions.get(key) : undefined;
      const priorFencingRevision = previous?.instance.fencingRevision ?? removedTombstone?.fencingRevision;
      if (fencingRevision !== undefined && priorFencingRevision !== undefined && fencingRevision < priorFencingRevision) {
        const staleManagement = previous?.management ?? removedTombstone?.management ?? request.management;
        return {
          definitionId: request.definition.id,
          instanceId: request.instance.id,
          revision: previous?.instance.revision ?? removedTombstone?.revision ?? request.instance.revision,
          fencingRevision: priorFencingRevision,
          state: 'stale',
          ...(staleManagement ? { management: staleManagement } : {}),
        };
      }
      if (previous?.instance.revision === request.instance.revision
        && (fencingRevision === undefined || previous.instance.fencingRevision === undefined || fencingRevision === previous.instance.fencingRevision)) {
        if (previous.digest !== digest) {
          throw new Error(`Schedule ${key} revision ${request.instance.revision} conflicts with different desired state.`);
        }
        // Fresh management carries fresh authority, so it also clears a pause.
        const { paused: _paused, ...unpaused } = previous;
        const armedInstance = fencingRevision !== undefined && previous.instance.fencingRevision === undefined
          ? { ...previous.instance, fencingRevision }
          : previous.instance;
        const retained = request.management
          ? { ...unpaused, instance: armedInstance, management: request.management }
          : armedInstance !== previous.instance
            ? { ...previous, instance: armedInstance }
            : previous;
        if (!existing || retained !== previous) {
          instances.set(key, retained);
          if (request.management || armedInstance !== previous.instance) await persist();
        }
        restoredInstances.delete(key);
        return {
          definitionId: request.definition.id,
          instanceId: request.instance.id,
          revision: request.instance.revision,
          ...((fencingRevision ?? previous.instance.fencingRevision) !== undefined
            ? { fencingRevision: fencingRevision ?? previous.instance.fencingRevision }
            : {}),
          state: 'unchanged',
          ...(request.management ? { management: request.management } : {}),
        };
      }
      const advancedFencing = fencingRevision !== undefined && priorFencingRevision !== undefined && fencingRevision > priorFencingRevision;
      if (request.definition.configuration !== 'fixed' && !advancedFencing && previous && compareRevision(request.instance.revision, previous.instance.revision) < 0) {
        throw new Error(`Schedule ${key} revision ${request.instance.revision} is stale; current revision is ${previous.instance.revision}.`);
      }
      const reconciledAt = now().toISOString();
      removedFencingRevisions.delete(key);
      instances.set(key, {
        key,
        definition: request.definition as unknown as ApplicationScheduleDefinitionContract<object>,
        instance: request.instance as ApplicationScheduleInstance<object>,
        handler: request.handler as ApplicationScheduleHandler<object, unknown>,
        digest,
        anchorAt: previous?.anchorAt ?? reconciledAt,
        lastEvaluatedAt: previous?.lastEvaluatedAt ?? reconciledAt,
        ...(request.management ? { management: request.management } : {}),
      });
      restoredInstances.delete(key);
      await persist();
      return {
        definitionId: request.definition.id,
        instanceId: request.instance.id,
        revision: request.instance.revision,
        ...(fencingRevision !== undefined ? { fencingRevision } : {}),
        state: previous ? 'updated' : 'created',
        ...(request.management ? { management: request.management } : {}),
      };
  };
  const removeProjection: DeterministicApplicationScheduleRuntime['remove'] = async (definitionId, instanceId, management, removeOptions) => {
      const key = `${definitionId}:${instanceId}`;
      const fencingRevision = optionalScheduleFencingRevision(removeOptions?.fencingRevision);
      const existing = instances.get(key);
      const restored = restoredInstances.get(key);
      const removedTombstone = !existing && !restored ? removedFencingRevisions.get(key) : undefined;
      const priorFencingRevision = existing?.instance.fencingRevision
        ?? restored?.instance.fencingRevision
        ?? removedTombstone?.fencingRevision;
      if (fencingRevision !== undefined && priorFencingRevision !== undefined && fencingRevision < priorFencingRevision) {
        const staleManagement = existing?.management ?? restored?.management ?? removedTombstone?.management ?? management;
        return {
          definitionId,
          instanceId,
          revision: existing?.instance.revision ?? restored?.instance.revision ?? removedTombstone?.revision ?? 'absent',
          fencingRevision: priorFencingRevision,
          state: 'stale',
          ...(staleManagement ? { management: staleManagement } : {}),
        };
      }
      const nextFencingRevision = fencingRevision ?? priorFencingRevision;
      const revision = existing?.instance.revision ?? restored?.instance.revision ?? removedTombstone?.revision ?? 'absent';
      instances.delete(key);
      restoredInstances.delete(key);
      if (nextFencingRevision !== undefined) {
        removedFencingRevisions.set(key, {
          revision,
          fencingRevision: nextFencingRevision,
          ...(management ? { management } : {}),
        });
      }
      if (existing || restored) await persist();
      return {
        definitionId,
        instanceId,
        revision,
        ...(nextFencingRevision !== undefined ? { fencingRevision: nextFencingRevision } : {}),
        state: existing || restored ? 'removed' : 'unchanged',
        ...(management ? { management } : {}),
      };
  };

  return {
    invoke,
    async reconcile(request) {
      const authority = options.stateAuthority;
      if (!authority) return reconcileProjection(request);
      const recorded = await authority.reconcile({
        definition: request.definition,
        instance: request.instance,
        ...(request.management ? { management: request.management } : {}),
      });
      if (recorded.state === 'stale') return recorded;
      await reconcileProjection(request);
      await authority.markProjected(request.definition.id, request.instance.id, recorded.revision, 'active');
      return recorded;
    },
    async remove(definitionId, instanceId, management, removeOptions) {
      const authority = options.stateAuthority;
      if (!authority) return removeProjection(definitionId, instanceId, management, removeOptions);
      const recorded = await authority.remove(definitionId, instanceId, management, removeOptions);
      if (recorded.state === 'stale') return recorded;
      await removeProjection(definitionId, instanceId, management, removeOptions);
      if (recorded.state === 'removed') await authority.markProjected(definitionId, instanceId, recorded.revision, 'removed');
      return recorded;
    },
    async registerFixed(definition, handler) {
      if (definition.configuration !== 'fixed') throw new Error(`Schedule ${definition.id} is not fixed.`);
      const baseInstance: ApplicationScheduleInstance<Record<string, never>> = {
        id: 'fixed',
        revision: 'fixed',
        input: {},
        ...(definition.cron ? { cron: definition.cron } : {}),
        ...(definition.every ? { every: definition.every } : {}),
        ...(definition.at ? { at: definition.at, deleteAfterCompletion: true } : {}),
        timezone: definition.timezone,
        enabled: true,
      };
      return this.reconcile({
        definition,
        instance: {
          ...baseInstance,
          revision: applicationScheduleDesiredStateDigest(definition, baseInstance),
        },
        handler,
      });
    },
    async tick(at) {
      const emitted: ApplicationScheduleOccurrenceReceipt[] = [];
      let delegatedFailure: unknown;
      for (const [key, current] of [...instances.entries()].sort(([left], [right]) => left.localeCompare(right))) {
        if (current.instance.enabled === false || current.paused) {
          instances.set(key, { ...current, lastEvaluatedAt: at.toISOString() });
          continue;
        }
        // A persisted admitted occurrence has crossed the admission boundary and
        // is no longer a misfire candidate. It must resume after restart even if
        // its original scheduling window has elapsed.
        const admitted = [...occurrences.values()]
          .filter((entry) => entry.state === 'admitted'
            && entry.definitionId === current.definition.id
            && entry.instanceId === current.instance.id)
          .map(({ scheduledAt }) => new Date(scheduledAt));
        const due = dueApplicationScheduleTimes(current, at)
          .filter((scheduledAt) => !occurrences.has(applicationScheduleOccurrenceId({
            applicationId: options.applicationId,
            environmentId: options.environmentId,
            definitionId: current.definition.id,
            instanceId: current.instance.id,
            scheduledAt: scheduledAt.toISOString(),
          })));
        const retryEligible = due.filter((scheduledAt) =>
          at.getTime() - scheduledAt.getTime() <= current.definition.retry.maximumAgeSeconds * 1_000);
        const newlySelected = current.definition.misfires === 'skip'
          ? retryEligible.slice(-1).filter((scheduledAt) =>
              at.getTime() - scheduledAt.getTime() <= current.definition.maximumLatenessSeconds * 1_000)
          : current.definition.misfires === 'latest'
            ? retryEligible.slice(-1)
            // Bound recovery to the newest eligible occurrences. Selecting the
            // oldest values and then advancing lastEvaluatedAt to `at` would
            // permanently discard the more recent portion of the backlog.
            : retryEligible.slice(-(current.definition.maximumCatchUp ?? 1));
        const selected = uniqueScheduleTimes([...admitted, ...newlySelected]);
        for (const scheduledAt of selected) {
          const occurrenceId = applicationScheduleOccurrenceId({
            applicationId: options.applicationId,
            environmentId: options.environmentId,
            definitionId: current.definition.id,
            instanceId: current.instance.id,
            scheduledAt: scheduledAt.toISOString(),
          });
          const prior = occurrences.get(occurrenceId);
          if (prior && prior.state !== 'admitted') {
            emitted.push(prior);
            continue;
          }
          const overlapKey = current.definition.overlapBy
            ? current.definition.overlapBy(current.instance.input)
            : current.instance.id;
          const leaseKey = `${current.definition.id}:${overlapKey}`;
          if (current.definition.maxRunAgeSeconds !== undefined
            && at.getTime() - scheduledAt.getTime() > current.definition.maxRunAgeSeconds * 1_000) {
            const receipt: ApplicationScheduleOccurrenceReceipt = {
              occurrenceId,
              definitionId: current.definition.id,
              instanceId: current.instance.id,
              scheduledAt: scheduledAt.toISOString(),
              state: 'skipped',
              attempts: 0,
            };
            occurrences.set(occurrenceId, receipt);
            emitted.push(receipt);
            continue;
          }
          const existingController = inFlight.get(leaseKey);
          if (current.definition.overlap === 'skip' && existingController) {
            const receipt: ApplicationScheduleOccurrenceReceipt = {
              occurrenceId,
              definitionId: current.definition.id,
              instanceId: current.instance.id,
              scheduledAt: scheduledAt.toISOString(),
              state: 'skipped',
              attempts: 0,
            };
            occurrences.set(occurrenceId, receipt);
            emitted.push(receipt);
            continue;
          }
          if (current.definition.overlap === 'cancel-previous' && existingController) {
            existingController.abort(new Error(`Schedule ${current.definition.id}/${current.instance.id} superseded by newer occurrence.`));
          }
          const occurrenceController = new AbortController();
          inFlight.set(leaseKey, occurrenceController);
          occurrences.set(occurrenceId, {
            occurrenceId,
            definitionId: current.definition.id,
            instanceId: current.instance.id,
            scheduledAt: scheduledAt.toISOString(),
            state: 'admitted',
            attempts: prior?.attempts ?? 0,
          });
          await persist();
          let receipt: ApplicationScheduleOccurrenceReceipt;
          if (options.occurrenceExecutor) {
            try {
              receipt = await executeDelegatedOccurrence({
                current: instances.get(key) ?? current,
                scheduledAt,
                now,
                applicationId: options.applicationId,
                environmentId: options.environmentId,
                executor: options.occurrenceExecutor,
                ...(options.admissionRunner ? { admissionRunner: options.admissionRunner } : {}),
              });
            } catch (error) {
              // Another lease holds it, or the authority is unavailable: the
              // occurrence stays admitted and the next tick resumes it.
              if (inFlight.get(leaseKey) === occurrenceController) inFlight.delete(leaseKey);
              delegatedFailure ??= error;
              continue;
            }
          } else {
            receipt = await executeMemoryOccurrence({
              // A pause recorded by an earlier occurrence of this tick applies at once.
              current: instances.get(key) ?? current,
              occurrenceId,
              scheduledAt,
              now,
              applicationId: options.applicationId,
              environmentId: options.environmentId,
              signal: occurrenceController.signal,
              ...(options.admissionRunner ? { admissionRunner: options.admissionRunner } : {}),
              pause: async (paused) => {
                const latest = instances.get(key);
                if (latest) instances.set(key, { ...latest, paused });
                await persist();
              },
            });
          }
          if (inFlight.get(leaseKey) === occurrenceController) inFlight.delete(leaseKey);
          occurrences.set(occurrenceId, receipt);
          await persist();
          emitted.push(receipt);
          if (current.instance.deleteAfterCompletion && current.instance.at) instances.delete(key);
        }
        const latest = instances.get(key);
        if (latest) {
          instances.set(key, { ...latest, lastEvaluatedAt: at.toISOString() });
          await persist();
        }
      }
      if (delegatedFailure !== undefined) throw delegatedFailure;
      return emitted;
    },
    occurrences: () => [...occurrences.values()].filter((entry): entry is ApplicationScheduleOccurrenceReceipt => entry.state !== 'admitted').sort((left, right) => left.occurrenceId.localeCompare(right.occurrenceId)),
    instances: () => [
      ...[...instances.values()].map((entry) => entry.instance),
      ...[...restoredInstances.values()].map((entry) => entry.instance),
    ],
    snapshot,
  };
}

/**
 * Runs one occurrence through the durable occurrence executor, retrying a
 * failed attempt with the next attempt number until the definition's retry
 * budget or maximum age is spent. The executor decides when a failure is
 * terminal and stores it; a completed occurrence comes back as its receipt.
 */
async function executeDelegatedOccurrence(options: {
  readonly current: MemoryScheduleInstance;
  readonly scheduledAt: Date;
  readonly now: () => Date;
  readonly applicationId: string;
  readonly environmentId: string;
  readonly executor: ApplicationScheduleOccurrenceExecutor;
  readonly admissionRunner?: ApplicationScheduleAdmissionRunner;
}): Promise<ApplicationScheduleOccurrenceReceipt> {
  const { current, scheduledAt, now } = options;
  const handle = applicationScheduleExecutableHandle(current.definition, current.handler);
  for (let attempt = 1; ; attempt += 1) {
    const receipt = await options.executor({
      handle,
      admission: {
        schemaVersion: 'archimancy.scheduleAdmission/v1alpha1',
        applicationId: options.applicationId,
        environmentId: options.environmentId,
        definitionId: current.definition.id,
        instanceId: current.instance.id,
        input: current.instance.input,
        scheduledAt: scheduledAt.toISOString(),
        admittedAt: now().toISOString(),
        attempt,
        ...(current.instance.deleteAfterCompletion ? { deleteAfterCompletion: true } : {}),
      },
      ...(options.admissionRunner ? { admissionRunner: options.admissionRunner } : {}),
    });
    const expired = (now().getTime() - scheduledAt.getTime()) / 1_000 >= current.definition.retry.maximumAgeSeconds;
    if (receipt.state !== 'failed' || attempt >= current.definition.retry.maxAttempts || expired) return receipt;
  }
}

async function executeMemoryOccurrence(options: {
  readonly current: MemoryScheduleInstance;
  readonly occurrenceId: string;
  readonly scheduledAt: Date;
  readonly now: () => Date;
  readonly applicationId: string;
  readonly environmentId: string;
  readonly signal?: AbortSignal;
  readonly admissionRunner?: ApplicationScheduleAdmissionRunner;
  readonly pause: (paused: ApplicationScheduleAuthorityPause) => Promise<void>;
}): Promise<ApplicationScheduleOccurrenceReceipt> {
  const { current, occurrenceId, scheduledAt, now } = options;
  let attempts = 0;
  let failure: unknown;
  while (attempts < current.definition.retry.maxAttempts) {
    attempts += 1;
    try {
      const startedAt = now().toISOString();
      const signal = options.signal ?? new AbortController().signal;
			const serviceAdmission = applicationScheduleInvocationAdmission({
				applicationId: options.applicationId,
				environmentId: options.environmentId,
				definitionId: current.definition.id,
				instanceId: current.instance.id,
				occurrenceId,
				admittedAt: startedAt,
				maximumAgeSeconds: current.definition.retry.maximumAgeSeconds,
				trigger: 'schedule',
			});
      const decision = current.definition.authority
        ? await admitApplicationScheduleOccurrenceAuthority({
            applicationId: options.applicationId,
            environmentId: options.environmentId,
            definitionId: current.definition.id,
            instanceId: current.instance.id,
            occurrenceId,
            admittedAt: startedAt,
            maximumAgeSeconds: current.definition.retry.maximumAgeSeconds,
            authority: current.definition.authority,
            source: {
              ...(current.management ? { management: current.management } : {}),
              ...(current.paused ? { paused: current.paused } : {}),
              pause: options.pause,
            },
            serviceAdmission,
            ...(options.admissionRunner ? { runner: options.admissionRunner } : {}),
            signal,
            now,
          })
        : undefined;
      if (decision?.state === 'refused') {
        return {
          occurrenceId,
          definitionId: current.definition.id,
          instanceId: current.instance.id,
          scheduledAt: scheduledAt.toISOString(),
          state: 'skipped',
          attempts,
          refusal: decision.refusal,
        };
      }
      const invocationAdmission = decision?.admission ?? serviceAdmission;
      const invokeHandler = () => runApplicationTelemetryBoundary({ kind: 'schedule', identity: current.definition.id, attempt: attempts, attributes: { 'archimancy.schedule.trigger': 'schedule' } }, async () => current.handler(current.instance.input, {
        definitionId: current.definition.id,
        instanceId: current.instance.id,
        occurrenceId,
        scheduledAt: scheduledAt.toISOString(),
        admittedAt: startedAt,
        startedAt,
        attempt: attempts,
        trigger: 'schedule',
			admission: invocationAdmission,
        ...(decision ? { authority: decision.authority } : {}),
        signal,
      }));
      const result = await (options.admissionRunner
        ? options.admissionRunner.run(invocationAdmission, invokeHandler)
        : invokeHandler());
      return {
        occurrenceId,
        definitionId: current.definition.id,
        instanceId: current.instance.id,
        scheduledAt: scheduledAt.toISOString(),
        state: 'succeeded',
        attempts,
        result,
      };
    } catch (error) {
      failure = error;
      if ((now().getTime() - scheduledAt.getTime()) / 1_000 >= current.definition.retry.maximumAgeSeconds) break;
    }
  }
  return {
    occurrenceId,
    definitionId: current.definition.id,
    instanceId: current.instance.id,
    scheduledAt: scheduledAt.toISOString(),
    state: 'failed',
    attempts,
    error: {
      name: failure instanceof Error ? failure.name : 'Error',
      message: failure instanceof Error ? failure.message : String(failure),
    },
  };
}

function dueApplicationScheduleTimes(current: MemoryScheduleInstance, now: Date): readonly Date[] {
  const from = new Date(current.lastEvaluatedAt);
  if (current.instance.at) {
    const at = new Date(current.instance.at);
    return at > from && at <= now ? [at] : [];
  }
  if (current.instance.every) {
    const intervalMs = parseDurationSeconds(current.instance.every, 'schedule every') * 1_000;
    const values: Date[] = [];
    const anchor = new Date(current.anchorAt).getTime();
    const firstIndex = Math.max(1, Math.floor((from.getTime() - anchor) / intervalMs) + 1);
    for (let candidate = anchor + firstIndex * intervalMs; candidate <= now.getTime() && values.length < 10_000; candidate += intervalMs) {
      values.push(new Date(candidate));
    }
    return values;
  }
  if (!current.instance.cron) return [];
  const values: Date[] = [];
  const candidate = new Date(Math.floor(from.getTime() / 60_000) * 60_000 + 60_000);
  while (candidate <= now && values.length < 10_000) {
    if (cronMatches(current.instance.cron, candidate, current.instance.timezone ?? current.definition.timezone)) {
      values.push(new Date(candidate));
    }
    candidate.setTime(candidate.getTime() + 60_000);
  }
  return values;
}

function uniqueScheduleTimes(values: readonly Date[]): readonly Date[] {
  return [...new Map(values.map((value) => [value.toISOString(), value])).values()]
    .sort((left, right) => left.getTime() - right.getTime());
}

function cronMatches(expression: string, instant: Date, timezone: string): boolean {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    minute: '2-digit',
    hour: '2-digit',
    day: '2-digit',
    month: '2-digit',
    weekday: 'short',
    hourCycle: 'h23',
  }).formatToParts(instant);
  const value = (kind: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === kind)?.value ?? '';
  const weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(value('weekday'));
  const fields = expression.split(/\s+/u);
  const dayOfMonth = fields[2] ?? '*';
  const dayOfWeek = fields[4] ?? '*';
  const monthDayMatches = matchesCronField(dayOfMonth, Number(value('day')), 1, 31);
  const weekDayMatches = matchesCronField(dayOfWeek, weekday, 0, 6);
  // Standard five-field cron unions restricted day fields. An unstepped
  // wildcard (including */1 or a list containing one) instead leaves the
  // other day field in control; */N for N > 1 is a restricted field.
  const dayMatches = hasUnrestrictedCronDay(dayOfMonth) || hasUnrestrictedCronDay(dayOfWeek)
    ? monthDayMatches && weekDayMatches
    : monthDayMatches || weekDayMatches;
  return matchesCronField(fields[0] ?? '*', Number(value('minute')), 0, 59)
    && matchesCronField(fields[1] ?? '*', Number(value('hour')), 0, 23)
    && matchesCronField(fields[3] ?? '*', Number(value('month')), 1, 12)
    && dayMatches;
}

function hasUnrestrictedCronDay(field: string): boolean {
  return field.split(',').some((part) => {
    const [range, step = '1'] = part.split('/');
    return range === '*' && Number(step) === 1;
  });
}

function matchesCronField(field: string, value: number, minimum: number, maximum: number): boolean {
  return field.split(',').some((part) => {
    const [range, stepValue] = part.split('/');
    const step = stepValue ? Number(stepValue) : 1;
    if (!Number.isSafeInteger(step) || step < 1) return false;
    const [startValue, endValue] = range === '*'
      ? [minimum, maximum]
      : range?.includes('-')
        ? range.split('-').map(Number)
        : [Number(range), stepValue === undefined ? Number(range) : maximum];
    if (!Number.isSafeInteger(startValue) || !Number.isSafeInteger(endValue)) return false;
    return value >= (startValue ?? minimum)
      && value <= (endValue ?? maximum)
      && (value - (startValue ?? minimum)) % step === 0;
  });
}

function compareRevision(left: string, right: string): number {
  if (/^\d+$/u.test(left) && /^\d+$/u.test(right)) return BigInt(left) < BigInt(right) ? -1 : BigInt(left) > BigInt(right) ? 1 : 0;
  return left.localeCompare(right);
}

function stableDigest(value: unknown): string {
  return sha256Hex(
    canonicalJsonV1String(value, canonicalJsonCompatibleV1Policy),
  );
}
