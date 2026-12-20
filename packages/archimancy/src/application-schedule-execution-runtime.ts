// typecast-file-boundary: Schedule execution records cross a validated provider/admission boundary here before function-native callback dispatch.
/** Focused execution kernel for an already admitted schedule occurrence. */

import type {
  ApplicationScheduleAdmission,
  ApplicationScheduleAdmissionRunner,
  ApplicationScheduleDefinitionContract,
  ApplicationScheduleHandle,
  ApplicationScheduleHandler,
  ApplicationScheduleOccurrenceReceipt,
} from './application-schedule.js';
import {
  admitApplicationScheduleOccurrenceAuthority,
  type ApplicationScheduleOccurrenceAuthoritySource,
} from './application-schedule-authority-runtime.js';
import { applicationScheduleInvocationAdmission, applicationScheduleOccurrenceId } from './application-schedule-provider-runtime.js';
import { validateMessage } from './application-schema-runtime.js';
import { runApplicationTelemetryBoundary } from './application-telemetry-runtime.js';

export const applicationScheduleHandlerSymbol = Symbol.for('archimancy.applicationSchedule.handler');

/**
 * What executing an occurrence needs from a schedule: its definition and its
 * framework runtime handler (under `applicationScheduleHandlerSymbol`). Every
 * schedule handle is one; a runtime that holds a definition and handler makes
 * one with `applicationScheduleExecutableHandle`.
 */
export type ApplicationScheduleExecutableHandle<TInput extends object, TResult> = Pick<ApplicationScheduleHandle<TInput, TResult>, 'definition'>;

/** Provider bootstrap seam: pairs a definition with its runtime handler for occurrence execution. */
export function applicationScheduleExecutableHandle<TInput extends object, TResult>(
  definition: ApplicationScheduleDefinitionContract<TInput>,
  handler: ApplicationScheduleHandler<TInput, TResult>,
): ApplicationScheduleExecutableHandle<TInput, TResult> {
  return Object.freeze({ definition, [applicationScheduleHandlerSymbol]: handler });
}

/** Generated provider bootstrap seam; application code receives only the callable handle. */
export function applicationScheduleRuntimeHandler<TInput extends object, TResult>(
  handle: ApplicationScheduleExecutableHandle<TInput, TResult>,
): ApplicationScheduleHandler<TInput, TResult> {
  const handler = Reflect.get(handle, applicationScheduleHandlerSymbol);
  if (typeof handler !== 'function') {
    throw new Error(`Schedule ${handle.definition.id} has no framework runtime handler.`);
  }
  return handler as ApplicationScheduleHandler<TInput, TResult>;
}

/**
 * Provider bootstrap seam for an already admitted occurrence. A schedule that
 * runs as a principal needs `authority`: the instance's canonical management
 * receipt and pause state from the occurrence authority (never the delivery).
 * Without it the occurrence is refused, never run as the service.
 */
export async function executeApplicationScheduleAdmission<TInput extends object, TResult>(
  handle: ApplicationScheduleExecutableHandle<TInput, TResult>,
  admission: ApplicationScheduleAdmission,
  signal: AbortSignal = new AbortController().signal,
  runner?: ApplicationScheduleAdmissionRunner,
  authority?: ApplicationScheduleOccurrenceAuthoritySource,
): Promise<ApplicationScheduleOccurrenceReceipt<TResult>> {
  if (admission.definitionId !== handle.definition.id) {
    throw new Error(`Schedule admission for ${admission.definitionId} cannot execute ${handle.definition.id}.`);
  }
  if (!Number.isSafeInteger(admission.attempt) || admission.attempt < 1) {
    throw new Error(`Schedule admission ${admission.definitionId}/${admission.instanceId} has an invalid attempt.`);
  }
  const scheduledAt = new Date(admission.scheduledAt);
  const admittedAt = new Date(admission.admittedAt);
  if (!Number.isFinite(scheduledAt.getTime()) || !Number.isFinite(admittedAt.getTime())) {
    throw new Error(`Schedule admission ${admission.definitionId}/${admission.instanceId} has an invalid timestamp.`);
  }
  const latenessMs = admittedAt.getTime() - scheduledAt.getTime();
  if (latenessMs < 0) {
    throw new Error(`Schedule admission ${admission.definitionId}/${admission.instanceId} precedes its scheduled time.`);
  }
  const input: TInput = handle.definition.input
    ? validateMessage(handle.definition.input, admission.input ?? {}, `${handle.definition.id}.input`)
    : {} as TInput;
  const handler = applicationScheduleRuntimeHandler(handle);
  const occurrenceId = applicationScheduleOccurrenceId({
    applicationId: admission.applicationId,
    environmentId: admission.environmentId,
    definitionId: admission.definitionId,
    instanceId: admission.instanceId,
    scheduledAt: scheduledAt.toISOString(),
    ...(admission.schedulerExecutionId ? { schedulerExecutionId: admission.schedulerExecutionId } : {}),
  });
  const maxRunAgeMs = handle.definition.maxRunAgeSeconds !== undefined
    ? handle.definition.maxRunAgeSeconds * 1_000
    : undefined;
  if (maxRunAgeMs !== undefined && latenessMs > maxRunAgeMs) {
    process.stderr.write(`${JSON.stringify({
      event: 'archimancy-schedule-occurrence-expired',
      state: 'expired',
      definitionId: admission.definitionId,
      instanceId: admission.instanceId,
      occurrenceId,
      scheduledAt: scheduledAt.toISOString(),
      admittedAt: admittedAt.toISOString(),
      maxRunAgeMs,
    })}\n`);
    return {
      occurrenceId,
      definitionId: admission.definitionId,
      instanceId: admission.instanceId,
      scheduledAt: scheduledAt.toISOString(),
      state: 'skipped',
      attempts: 0,
    };
  }
  if (latenessMs > handle.definition.retry.maximumAgeSeconds * 1_000
    || (handle.definition.misfires === 'skip'
      && latenessMs > handle.definition.maximumLatenessSeconds * 1_000)) {
    return {
      occurrenceId,
      definitionId: admission.definitionId,
      instanceId: admission.instanceId,
      scheduledAt: scheduledAt.toISOString(),
      state: 'skipped',
      attempts: admission.attempt,
    };
  }
  const startedAt = new Date().toISOString();
  const serviceAdmission = applicationScheduleInvocationAdmission({
    applicationId: admission.applicationId,
    environmentId: admission.environmentId,
    definitionId: admission.definitionId,
    instanceId: admission.instanceId,
    occurrenceId,
    admittedAt: admittedAt.toISOString(),
    maximumAgeSeconds: handle.definition.retry.maximumAgeSeconds,
    trigger: 'schedule',
  });
  try {
    const decision = handle.definition.authority
      ? await admitApplicationScheduleOccurrenceAuthority({
          applicationId: admission.applicationId,
          environmentId: admission.environmentId,
          definitionId: admission.definitionId,
          instanceId: admission.instanceId,
          occurrenceId,
          admittedAt: admittedAt.toISOString(),
          maximumAgeSeconds: handle.definition.retry.maximumAgeSeconds,
          authority: handle.definition.authority,
          source: authority,
          serviceAdmission,
          ...(runner ? { runner } : {}),
          signal,
          now: () => new Date(),
        })
      : undefined;
    if (decision?.state === 'refused') {
      return {
        occurrenceId,
        definitionId: admission.definitionId,
        instanceId: admission.instanceId,
        scheduledAt: scheduledAt.toISOString(),
        state: 'skipped',
        attempts: admission.attempt,
        refusal: decision.refusal,
      };
    }
    const invocationAdmission = decision?.admission ?? serviceAdmission;
    const invoke = () => runApplicationTelemetryBoundary({
      kind: 'schedule',
      identity: admission.definitionId,
      attempt: admission.attempt,
      attributes: {
        'archimancy.schedule.trigger': 'schedule',
        'archimancy.schedule.occurrence_id': occurrenceId,
      },
    }, async () => handler(input, {
      definitionId: admission.definitionId,
      instanceId: admission.instanceId,
      occurrenceId,
      scheduledAt: scheduledAt.toISOString(),
      admittedAt: admittedAt.toISOString(),
      startedAt,
      attempt: admission.attempt,
      trigger: 'schedule',
      admission: invocationAdmission,
      ...(decision ? { authority: decision.authority } : {}),
      signal,
    }));
    const result = await (runner
      ? runner.run(invocationAdmission, invoke)
      : invoke());
    return {
      occurrenceId,
      definitionId: admission.definitionId,
      instanceId: admission.instanceId,
      scheduledAt: scheduledAt.toISOString(),
      state: 'succeeded',
      attempts: admission.attempt,
      result,
    };
  } catch (error) {
    return {
      occurrenceId,
      definitionId: admission.definitionId,
      instanceId: admission.instanceId,
      scheduledAt: scheduledAt.toISOString(),
      state: 'failed',
      attempts: admission.attempt,
      error: {
        name: error instanceof Error ? error.name : 'Error',
        message: error instanceof Error ? error.message : String(error),
      },
    };
  }
}
// typecast-file-boundary: Schedule execution records cross a validated provider/admission boundary here before function-native callback dispatch.
