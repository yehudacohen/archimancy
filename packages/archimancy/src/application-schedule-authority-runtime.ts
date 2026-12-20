// typecast-file-boundary: Recorded schedule authority crosses durable JSON (state rows, Local snapshots) and is validated here before it can admit a principal.
/**
 * Per-principal schedule authority: the RFP "revalidate current authority"
 * policy. A dynamic instance records its causal principal and admitted trusted
 * context under its management receipt; each occurrence revalidates that
 * authority and runs as that principal, or refuses and pauses the instance.
 */

import type {
  ApplicationAdmissionInvocationContextV1,
  ApplicationIdentityReference,
  ApplicationRequestAdmission,
  JsonObject,
} from '@archimancy/core';
import {
  applicationAdmissionInvocationView,
  createApplicationAdmissionContextV1,
  validateApplicationAdmissionContextV1WithoutReceipt,
  withApplicationAdmissionExecutionV1,
} from '@archimancy/core';

export const applicationScheduleAuthorityVersion = 'archimancy.scheduleAuthority/v1alpha1';
export const applicationScheduleRevalidatedAuthenticationMethod = 'archimancy-schedule-revalidated';

/** Identity kinds a per-principal schedule may run as. */
const schedulablePrincipalKinds: ReadonlySet<string> = new Set(['human', 'external']);

/** Authority recorded once, from the creating admission, under the management receipt. */
export interface ApplicationScheduleRecordedAuthority {
  readonly apiVersion: typeof applicationScheduleAuthorityVersion;
  readonly runAs: 'principal';
  /** The causal principal the occurrences run as. */
  readonly principal: {
    readonly id: string;
    readonly identity: ApplicationIdentityReference;
  };
  /** Admitted trusted-context values and their admitted digest, replayed verbatim. */
  readonly trustedContext: JsonObject;
  readonly trustedContextDigest: string;
  readonly authorityRevision: string;
  readonly catalogRevision: string;
  /** The immediate principal that called `.schedule()` (a request or a managed execution). */
  readonly recordedBy: { readonly principalId: string; readonly kind: string };
  readonly recordedAt: string;
}

export type ApplicationScheduleAuthorityRevalidation =
  | {
      readonly state: 'current';
      /** The principal's current application roles. */
      readonly roles: readonly string[];
    }
  | { readonly state: 'revoked'; readonly reason: string };

export interface ApplicationScheduleAuthorityRevalidationContext {
  readonly definitionId: string;
  readonly instanceId: string;
  readonly occurrenceId: string;
  readonly signal: AbortSignal;
}

/**
 * Confirms that the recorded trusted context is still true for the recorded
 * principal now (the principal exists and still holds that role in that
 * scope) and returns its current roles, or answers revoked. Throwing fails
 * the attempt (retried); it never pauses.
 */
export type ApplicationScheduleAuthorityRevalidator = (
  recorded: ApplicationScheduleRecordedAuthority,
  context: ApplicationScheduleAuthorityRevalidationContext,
) => ApplicationScheduleAuthorityRevalidation | Promise<ApplicationScheduleAuthorityRevalidation>;

/** Authoring policy. `service` (the default) keeps the bounded scheduler principal. */
export type ApplicationScheduleAuthorityPolicy =
  | { readonly runAs: 'service' }
  | { readonly runAs: 'principal'; readonly revalidate: ApplicationScheduleAuthorityRevalidator };

/** Normalized contract; a caller-side hydrated handle carries no revalidator. */
export interface ApplicationScheduleAuthorityContract {
  readonly runAs: 'principal';
  readonly revalidate?: ApplicationScheduleAuthorityRevalidator;
}

export type ApplicationScheduleRefusalCode =
  | 'SCHEDULE_INSTANCE_PAUSED'
  | 'SCHEDULE_AUTHORITY_MISSING'
  | 'SCHEDULE_AUTHORITY_REVOKED'
  | 'SCHEDULE_AUTHORITY_UNAVAILABLE';

export interface ApplicationScheduleRefusal {
  readonly code: ApplicationScheduleRefusalCode;
  readonly message: string;
}

/** Sticky diagnostic; only a new `.schedule()` reconcile (fresh authority) clears it. */
export interface ApplicationScheduleAuthorityPause {
  readonly code: 'SCHEDULE_AUTHORITY_MISSING' | 'SCHEDULE_AUTHORITY_REVOKED';
  readonly reason: string;
  readonly occurrenceId: string;
  readonly pausedAt: string;
}

/** What the handler sees about the authority it runs under. */
export interface ApplicationScheduleOccurrenceAuthority {
  readonly runAs: 'principal';
  readonly principalId: string;
  readonly trustedContext: JsonObject;
  readonly managementReceiptId: string;
}

/**
 * Canonical per-instance authority supplied by the occurrence authority
 * (PostgreSQL row or Local snapshot), never by the provider delivery.
 */
export interface ApplicationScheduleOccurrenceAuthoritySource {
  readonly management?: {
    readonly id: string;
    readonly definitionId: string;
    readonly instanceId: string;
    readonly authority?: ApplicationScheduleRecordedAuthority;
  };
  readonly paused?: ApplicationScheduleAuthorityPause;
  pause(pause: ApplicationScheduleAuthorityPause): Promise<void>;
}

export interface ApplicationScheduleAuthorityRunner {
  run<TResult>(
    admission: ApplicationAdmissionInvocationContextV1,
    invoke: () => Promise<TResult>,
  ): Promise<TResult>;
}

/** Normalizes the authoring policy; fixed schedules cannot run as a principal. */
export function normalizeApplicationScheduleAuthority(
  definitionId: string,
  configuration: 'fixed' | 'dynamic',
  policy: ApplicationScheduleAuthorityPolicy | ApplicationScheduleAuthorityContract | undefined,
): ApplicationScheduleAuthorityContract | undefined {
  if (policy === undefined || policy.runAs === 'service') return undefined;
  if (policy.runAs !== 'principal') {
    throw new Error(`Schedule ${definitionId} authority.runAs must be 'service' or 'principal'.`);
  }
  if (configuration !== 'dynamic') {
    throw new Error(`Fixed schedule ${definitionId} has no creating principal; only a dynamic schedule may run as a principal.`);
  }
  if (policy.revalidate !== undefined && typeof policy.revalidate !== 'function') {
    throw new Error(`Schedule ${definitionId} authority.revalidate must be a function.`);
  }
  return Object.freeze({
    runAs: 'principal' as const,
    ...(policy.revalidate ? { revalidate: policy.revalidate } : {}),
  });
}

/**
 * Records the causal principal and trusted context of the admission that
 * configures an instance. Schedule input never reaches this function.
 */
export function applicationScheduleRecordedAuthority(
  definitionId: string,
  admission: ApplicationAdmissionInvocationContextV1,
): ApplicationScheduleRecordedAuthority {
  const caller = admission.principal;
  const principal = caller.kind === 'execution'
    ? (caller.causalPrincipalId && caller.causalPrincipal
      ? { id: caller.causalPrincipalId, identity: caller.causalPrincipal }
      : undefined)
    : { id: caller.id, identity: caller.identity };
  if (!principal || !schedulablePrincipalKinds.has(principal.identity.kind)
    || (caller.kind !== 'execution' && !schedulablePrincipalKinds.has(caller.kind))) {
    throw Object.assign(
      new Error(`Schedule ${definitionId} runs as its creating principal; configure it from a request admitted for a person (or a managed execution caused by one), not a ${caller.kind} principal.`),
      { code: 'SCHEDULE_PRINCIPAL_AUTHORITY_REQUIRED', status: 403 },
    );
  }
  return Object.freeze({
    apiVersion: applicationScheduleAuthorityVersion,
    runAs: 'principal' as const,
    principal: Object.freeze({
      id: principal.id,
      identity: Object.freeze({ ...principal.identity }),
    }),
    trustedContext: Object.freeze({ ...admission.trustedContext.values }),
    trustedContextDigest: admission.trustedContext.digest,
    authorityRevision: admission.authorityRevision,
    catalogRevision: caller.catalogRevision,
    recordedBy: Object.freeze({ principalId: caller.id, kind: caller.kind }),
    recordedAt: caller.admittedAt,
  });
}

/** Structural validation of authority read back from durable state or the management protocol. */
export function validateApplicationScheduleRecordedAuthority(
  value: unknown,
): ApplicationScheduleRecordedAuthority {
  const invalid = (field: string) => Object.assign(
    new Error(`Schedule recorded authority is invalid (${field}).`),
    { code: 'SCHEDULE_AUTHORITY_INVALID', status: 400 },
  );
  if (!isRecord(value) || value.apiVersion !== applicationScheduleAuthorityVersion || value.runAs !== 'principal') {
    throw invalid('apiVersion');
  }
  const principal = value.principal;
  if (!isRecord(principal) || !nonEmpty(principal.id) || !isRecord(principal.identity)) throw invalid('principal');
  const identity = principal.identity;
  for (const field of ['id', 'kind', 'issuer', 'subject'] as const) {
    if (!nonEmpty(identity[field])) throw invalid(`principal.identity.${field}`);
  }
  if (!schedulablePrincipalKinds.has(String(identity.kind))) throw invalid('principal.identity.kind');
  if (!isRecord(value.trustedContext)) throw invalid('trustedContext');
  for (const field of ['trustedContextDigest', 'authorityRevision', 'catalogRevision', 'recordedAt'] as const) {
    if (!nonEmpty(value[field])) throw invalid(field);
  }
  if (!Number.isFinite(Date.parse(String(value.recordedAt)))) throw invalid('recordedAt');
  const recordedBy = value.recordedBy;
  if (!isRecord(recordedBy) || !nonEmpty(recordedBy.principalId) || !nonEmpty(recordedBy.kind)) throw invalid('recordedBy');
  return value as unknown as ApplicationScheduleRecordedAuthority;
}

/**
 * Configure-time rule enforced by every schedule-control authority: a
 * principal definition needs recorded authority, and an existing instance is
 * never silently moved to a different principal.
 */
export function assertApplicationScheduleManagementAuthority(options: {
  readonly definitionId: string;
  readonly instanceId: string;
  readonly authority: ApplicationScheduleAuthorityContract | undefined;
  readonly management: { readonly authority?: unknown } | undefined;
  readonly prior?: { readonly authority?: unknown } | undefined;
}): void {
  const recorded = options.management?.authority;
  if (!options.authority) {
    if (recorded !== undefined) {
      throw Object.assign(
        new Error(`Schedule ${options.definitionId} runs as the scheduler service; its management receipt must not carry principal authority.`),
        { code: 'SCHEDULE_AUTHORITY_INVALID', status: 400 },
      );
    }
    return;
  }
  if (recorded === undefined) {
    throw Object.assign(
      new Error(`Schedule ${options.definitionId}/${options.instanceId} runs as a principal and requires recorded authority in its management receipt.`),
      { code: 'SCHEDULE_AUTHORITY_MISSING', status: 400 },
    );
  }
  const next = validateApplicationScheduleRecordedAuthority(recorded);
  const prior = options.prior?.authority;
  if (prior !== undefined && isRecord(prior) && isRecord(prior.principal)
    && prior.principal.id !== next.principal.id) {
    throw Object.assign(
      new Error(`Schedule ${options.definitionId}/${options.instanceId} belongs to another principal; remove it before configuring it for a different one.`),
      { code: 'SCHEDULE_PRINCIPAL_CONFLICT', status: 409 },
    );
  }
}

/** Canonical occurrence admission for a revalidated recorded principal. */
export function applicationScheduledPrincipalInvocationAdmission(options: {
  readonly applicationId: string;
  readonly environmentId: string;
  readonly definitionId: string;
  readonly instanceId: string;
  readonly occurrenceId: string;
  readonly admittedAt: string;
  readonly maximumAgeSeconds: number;
  readonly recorded: ApplicationScheduleRecordedAuthority;
  readonly roles: readonly string[];
}): ApplicationAdmissionInvocationContextV1 {
  const admittedAt = new Date(options.admittedAt);
  if (!Number.isFinite(admittedAt.getTime())) throw new Error('Schedule admission time is invalid.');
  if (!Number.isSafeInteger(options.maximumAgeSeconds) || options.maximumAgeSeconds < 1) {
    throw new Error('Schedule admission maximum age must be a positive safe integer.');
  }
  if (!Array.isArray(options.roles) || options.roles.some((role) => typeof role !== 'string' || !role.trim())) {
    throw new Error(`Schedule ${options.definitionId} revalidation returned invalid roles.`);
  }
  const recorded = options.recorded;
  const operationId = `archimancy://schedules/${encodeURIComponent(options.definitionId)}/instances/${encodeURIComponent(options.instanceId)}/operations/invoke`;
  const deadline = new Date(admittedAt.getTime() + options.maximumAgeSeconds * 1_000).toISOString();
  const kind = recorded.principal.identity.kind;
  if (!schedulablePrincipalKinds.has(kind)) throw new Error(`Schedule ${options.definitionId} recorded an unschedulable ${kind} principal.`);
  const admission = {
    principal: Object.freeze({
      id: recorded.principal.id,
      identity: recorded.principal.identity,
      kind,
      authenticationMethod: applicationScheduleRevalidatedAuthenticationMethod,
      // The application audience an interactive request of this principal carries,
      // so downstream operation authority evaluates the same grants.
      audience: Object.freeze([options.applicationId]),
      roles: Object.freeze([...new Set(options.roles)]),
      trustedContextDigest: recorded.trustedContextDigest,
      catalogRevision: recorded.catalogRevision,
      authorityRevision: recorded.authorityRevision,
      admittedAt: admittedAt.toISOString(),
      expiresAt: deadline,
    }),
    trustedContext: recorded.trustedContext,
  } as ApplicationRequestAdmission;
  const context = withApplicationAdmissionExecutionV1(
    createApplicationAdmissionContextV1({
      admission,
      operation: { id: operationId, transport: 'schedule' },
      correlationId: options.occurrenceId,
    }),
    {
      deadline,
      delivery: {
        id: options.occurrenceId,
        source: `archimancy://schedulers/${encodeURIComponent(options.applicationId)}/${encodeURIComponent(options.environmentId)}`,
      },
    },
  );
  return applicationAdmissionInvocationView(validateApplicationAdmissionContextV1WithoutReceipt(context, {
    now: admittedAt.getTime(),
  }));
}

export type ApplicationScheduleOccurrenceAuthorityDecision =
  | {
      readonly state: 'run';
      readonly admission: ApplicationAdmissionInvocationContextV1;
      readonly authority: ApplicationScheduleOccurrenceAuthority;
    }
  | { readonly state: 'refused'; readonly refusal: ApplicationScheduleRefusal };

/**
 * Decides one occurrence of a principal schedule: paused and missing authority
 * refuse; revalidation (under the bounded service admission) either admits
 * the recorded principal or revokes and pauses. Never falls back to service.
 */
export async function admitApplicationScheduleOccurrenceAuthority(options: {
  readonly applicationId: string;
  readonly environmentId: string;
  readonly definitionId: string;
  readonly instanceId: string;
  readonly occurrenceId: string;
  readonly admittedAt: string;
  readonly maximumAgeSeconds: number;
  readonly authority: ApplicationScheduleAuthorityContract;
  readonly source: ApplicationScheduleOccurrenceAuthoritySource | undefined;
  readonly serviceAdmission: ApplicationAdmissionInvocationContextV1;
  readonly runner?: ApplicationScheduleAuthorityRunner;
  readonly signal: AbortSignal;
  readonly now: () => Date;
}): Promise<ApplicationScheduleOccurrenceAuthorityDecision> {
  const refused = (code: ApplicationScheduleRefusalCode, message: string): ApplicationScheduleOccurrenceAuthorityDecision => ({
    state: 'refused',
    refusal: Object.freeze({ code, message }),
  });
  const revalidate = options.authority.revalidate;
  if (!options.source || !revalidate) {
    return refused('SCHEDULE_AUTHORITY_UNAVAILABLE', `Schedule ${options.definitionId}/${options.instanceId} runs as a principal, but this scheduler has no canonical authority for it.`);
  }
  if (options.source.paused) {
    return refused('SCHEDULE_INSTANCE_PAUSED', `Schedule ${options.definitionId}/${options.instanceId} is paused (${options.source.paused.code}): ${options.source.paused.reason}`);
  }
  const pause = async (code: ApplicationScheduleAuthorityPause['code'], reason: string) => {
    await options.source?.pause(Object.freeze({
      code,
      reason,
      occurrenceId: options.occurrenceId,
      pausedAt: options.now().toISOString(),
    }));
    return refused(code, `Schedule ${options.definitionId}/${options.instanceId} is paused: ${reason}`);
  };
  const management = options.source.management;
  if (!management?.authority
    || management.definitionId !== options.definitionId
    || management.instanceId !== options.instanceId) {
    return pause('SCHEDULE_AUTHORITY_MISSING', 'the instance has no recorded principal authority.');
  }
  let recorded: ApplicationScheduleRecordedAuthority;
  try {
    recorded = validateApplicationScheduleRecordedAuthority(management.authority);
  } catch {
    return pause('SCHEDULE_AUTHORITY_MISSING', 'the recorded principal authority is malformed.');
  }
  const check = () => Promise.resolve(revalidate(recorded, {
    definitionId: options.definitionId,
    instanceId: options.instanceId,
    occurrenceId: options.occurrenceId,
    signal: options.signal,
  }));
  const revalidation = await (options.runner
    ? options.runner.run(options.serviceAdmission, check)
    : check());
  if (!isRecord(revalidation) || (revalidation.state !== 'current' && revalidation.state !== 'revoked')) {
    throw new Error(`Schedule ${options.definitionId} revalidator returned an invalid result.`);
  }
  if (revalidation.state === 'revoked') {
    const reason = typeof revalidation.reason === 'string' && revalidation.reason.trim()
      ? revalidation.reason.trim().slice(0, 500)
      : 'the principal no longer holds the recorded authority.';
    return pause('SCHEDULE_AUTHORITY_REVOKED', reason);
  }
  const admission = applicationScheduledPrincipalInvocationAdmission({
    applicationId: options.applicationId,
    environmentId: options.environmentId,
    definitionId: options.definitionId,
    instanceId: options.instanceId,
    occurrenceId: options.occurrenceId,
    admittedAt: options.admittedAt,
    maximumAgeSeconds: options.maximumAgeSeconds,
    recorded,
    roles: revalidation.roles,
  });
  return {
    state: 'run',
    admission,
    authority: Object.freeze({
      runAs: 'principal' as const,
      principalId: recorded.principal.id,
      trustedContext: recorded.trustedContext,
      managementReceiptId: management.id,
    }),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonEmpty(value: unknown): boolean {
  return typeof value === 'string' && value.trim().length > 0;
}
// typecast-file-boundary: Recorded schedule authority crosses durable JSON (state rows, Local snapshots) and is validated here before it can admit a principal.
