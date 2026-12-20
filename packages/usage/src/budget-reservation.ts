// typecast-file-boundary: budget-reservation validates discriminated inputs and opaque wire references before rebuilding narrowed public contract shapes.
import { createHash, randomUUID } from 'node:crypto';
import type {
  ApplicationProviderAccountingRef,
  ApplicationProviderCallAccounting,
  ApplicationProviderCallRecord,
  ApplicationProviderCallRef,
  ApplicationProviderCostRecordRef,
  ApplicationProviderReconciliationRef,
  ApplicationUsageEvidenceRef,
} from './provider-accounting.js';
import {
  applicationProviderCallFinalizationHashV1,
  applicationProviderCallPlanHashV1,
  applicationProviderCallReconciliationHashV1,
  applicationProviderCallUncertaintyHashV1,
  applicationProviderCostHashV1,
} from './provider-accounting.js';

export type ApplicationBudgetReservationRef =
  ApplicationProviderAccountingRef<'budget-reservation'>;

export type ApplicationBudgetReservationState =
  | 'active'
  | 'settled'
  | 'released'
  | 'uncertain'
  | 'expired';

export interface ApplicationBudgetPolicy {
  /** Maximum committed microunits (active + uncertain + settled) allowed within `budgetScope`. */
  readonly maxBudgetMicrounits: number;
  /** Optional maximum simultaneous `'active'` reservations allowed within `budgetScope`. */
  readonly maxConcurrent?: number;
  /** Currency code enforced across reservations within `budgetScope` (e.g. `'USD'`). */
  readonly currency: string;
}

export interface ApplicationBudgetReservationRequest {
  /** Stable idempotency identity for this reservation. */
  readonly reservationId: string;
  /** Optional versioned canonical hash; derived deterministically when omitted. */
  readonly canonicalRequestHash?: string;
  readonly principalScope: string;
  /** Accounting boundary enforced by `policy` (e.g. workspace, run, or operation scope). */
  readonly budgetScope: string;
  readonly operationRef: string;
  readonly provider: string;
  readonly capability: string;
  /** Maximum pre-call cost reserved against the budget policy (integer >= 0). */
  readonly reservedMicrounits: number;
  readonly currency: string;
  readonly leaseOwner: string;
  readonly leaseDurationMs: number;
  readonly policy: ApplicationBudgetPolicy;
  readonly reservedAt: string;
}

export interface ApplicationBudgetReservationRecord {
  readonly reservationId: string;
  readonly ref: ApplicationBudgetReservationRef;
  readonly canonicalRequestHash: string;
  readonly principalScope: string;
  readonly budgetScope: string;
  readonly operationRef: string;
  readonly provider: string;
  readonly capability: string;
  readonly currency: string;
  readonly reservedMicrounits: number;
  readonly settledMicrounits?: number;
  readonly state: ApplicationBudgetReservationState;
  readonly leaseOwner: string;
  readonly leaseToken: string;
  readonly leaseExpiresAt: string;
  readonly providerCallRef?: ApplicationProviderCallRef;
  readonly providerCostRecordRef?: ApplicationProviderCostRecordRef;
  readonly settlementId?: string;
  readonly settlementRequestHash?: string;
  readonly reason?: string;
  readonly reservedAt: string;
  readonly heartbeatAt?: string;
  readonly settledAt?: string;
  readonly releasedAt?: string;
}

export interface ApplicationBudgetSnapshot {
  readonly principalScope: string;
  readonly budgetScope: string;
  readonly currency: string;
  readonly activeCount: number;
  readonly uncertainCount: number;
  readonly activeReservedMicrounits: number;
  readonly uncertainReservedMicrounits: number;
  readonly settledMicrounits: number;
  /** Total budget currently encumbered or spent (`active + uncertain + settled`). */
  readonly committedMicrounits: number;
}

export interface ApplicationBudgetReservationOutcome {
  readonly kind: 'reserved' | 'replayed';
  readonly record: ApplicationBudgetReservationRecord;
  readonly snapshot: ApplicationBudgetSnapshot;
}

export interface ApplicationBudgetHeartbeatInput {
  readonly reservationId: string;
  readonly leaseToken: string;
  readonly extendMs: number;
  readonly at: string;
}

export interface ApplicationBudgetBindProviderCallInput {
  readonly reservationId: string;
  readonly leaseToken: string;
  readonly providerCallRef: ApplicationProviderCallRef;
  readonly at: string;
}

export interface ApplicationBudgetSettlementInput {
  readonly reservationId: string;
  readonly settlementId?: string;
  readonly settledMicrounits: number;
  readonly providerCallRef?: ApplicationProviderCallRef;
  readonly providerCostRecordRef?: ApplicationProviderCostRecordRef;
  readonly reason?: string;
  readonly at: string;
}

export interface ApplicationBudgetReleaseInput {
  readonly reservationId: string;
  readonly reason?: string;
  readonly at: string;
}

export interface ApplicationBudgetUncertaintyInput {
  readonly reservationId: string;
  readonly providerCallRef?: ApplicationProviderCallRef;
  readonly reason: string;
  readonly at: string;
}

export interface ApplicationBudgetReclaimInput {
  readonly principalScope?: string;
  readonly budgetScope?: string;
  readonly beforeAt: string;
  readonly limit?: number;
}

export interface ApplicationBudgetReclaimResult {
  /** Reservations expired before dispatch (both budget and concurrency released). */
  readonly expired: readonly ApplicationBudgetReservationRecord[];
  /** Reservations expired after dispatch was committed (concurrency freed, budget held for reconciliation). */
  readonly uncertain: readonly ApplicationBudgetReservationRecord[];
}

export interface ApplicationBudgetSnapshotQuery {
  readonly principalScope: string;
  readonly budgetScope: string;
  readonly currency: string;
  readonly at?: string;
}

export type ApplicationBudgetReservationRefusalCode =
  | 'BUDGET_EXCEEDED'
  | 'CONCURRENCY_EXCEEDED'
  | 'RESERVATION_CONFLICT'
  | 'CURRENCY_MISMATCH';

export class ApplicationBudgetReservationRefusedError extends Error {
  readonly code: ApplicationBudgetReservationRefusalCode;
  readonly reservationId: string;
  readonly budgetScope: string;
  readonly snapshot?: ApplicationBudgetSnapshot;

  constructor(options: {
    readonly code: ApplicationBudgetReservationRefusalCode;
    readonly message: string;
    readonly reservationId: string;
    readonly budgetScope: string;
    readonly snapshot?: ApplicationBudgetSnapshot;
  }) {
    super(options.message);
    this.name = 'ApplicationBudgetReservationRefusedError';
    this.code = options.code;
    this.reservationId = options.reservationId;
    this.budgetScope = options.budgetScope;
    if (options.snapshot !== undefined) this.snapshot = options.snapshot;
  }
}

export type ApplicationBudgetReservationLeaseErrorCode =
  | 'LEASE_TOKEN_MISMATCH'
  | 'LEASE_EXPIRED'
  | 'RESERVATION_NOT_ACTIVE'
  | 'RESERVATION_NOT_FOUND';

export class ApplicationBudgetReservationLeaseError extends Error {
  readonly code: ApplicationBudgetReservationLeaseErrorCode;
  readonly reservationId: string;

  constructor(options: {
    readonly code: ApplicationBudgetReservationLeaseErrorCode;
    readonly message: string;
    readonly reservationId: string;
  }) {
    super(options.message);
    this.name = 'ApplicationBudgetReservationLeaseError';
    this.code = options.code;
    this.reservationId = options.reservationId;
  }
}

export interface ApplicationBudgetReservationAuthority {
  reserve(
    request: ApplicationBudgetReservationRequest,
  ): Promise<ApplicationBudgetReservationOutcome>;
  heartbeat(
    input: ApplicationBudgetHeartbeatInput,
  ): Promise<ApplicationBudgetReservationRecord>;
  bindProviderCall(
    input: ApplicationBudgetBindProviderCallInput,
  ): Promise<ApplicationBudgetReservationRecord>;
  settle(
    input: ApplicationBudgetSettlementInput,
  ): Promise<ApplicationBudgetReservationRecord>;
  release(
    input: ApplicationBudgetReleaseInput,
  ): Promise<ApplicationBudgetReservationRecord>;
  markUncertain(
    input: ApplicationBudgetUncertaintyInput,
  ): Promise<ApplicationBudgetReservationRecord>;
  reclaimExpired(
    input: ApplicationBudgetReclaimInput,
  ): Promise<ApplicationBudgetReclaimResult>;
  getReservation(
    reservationId: string,
  ): Promise<ApplicationBudgetReservationRecord | undefined>;
  getBudgetSnapshot(
    query: ApplicationBudgetSnapshotQuery,
  ): Promise<ApplicationBudgetSnapshot>;
}

const reservationRefPrefix = 'budget-reservation:';
const sha256Pattern = /^[0-9a-f]{64}$/u;

export function applicationBudgetReservationRef(
  reservationId: string,
): ApplicationBudgetReservationRef {
  return `${reservationRefPrefix}${requireNonEmpty(reservationId, 'reservationId')}` as ApplicationBudgetReservationRef;
}

export function applicationBudgetReservationId(
  ref: ApplicationBudgetReservationRef,
): string {
  if (typeof ref !== 'string' || !ref.startsWith(reservationRefPrefix)) {
    throw new Error('Budget reservation reference is malformed.');
  }
  return requireNonEmpty(ref.slice(reservationRefPrefix.length), 'reservationId');
}

export function applicationBudgetReservationHashV1(
  input: Pick<
    ApplicationBudgetReservationRequest,
    | 'principalScope'
    | 'budgetScope'
    | 'operationRef'
    | 'provider'
    | 'capability'
    | 'reservedMicrounits'
    | 'currency'
  >,
): string {
  return budgetDigest('budget-reservation-v1', [
    input.principalScope,
    input.budgetScope,
    input.operationRef,
    input.provider,
    input.capability,
    input.reservedMicrounits,
    input.currency,
  ]);
}

export function applicationBudgetSettlementHashV1(input: {
  readonly reservationId: string;
  readonly settledMicrounits: number;
  readonly providerCallRef?: ApplicationProviderCallRef;
  readonly providerCostRecordRef?: ApplicationProviderCostRecordRef;
}): string {
  return budgetDigest('budget-settlement-v1', [
    input.reservationId,
    input.settledMicrounits,
    input.providerCallRef ?? null,
    input.providerCostRecordRef ?? null,
  ]);
}

/**
 * Deterministic in-memory durable budget & concurrency reservation authority.
 * Enforces the exact same lease, expiry, budget ceiling, concurrency, and
 * idempotent settlement semantics as the PostgreSQL authority.
 */
export function createInMemoryApplicationBudgetReservationAuthority(): ApplicationBudgetReservationAuthority {
  const byId = new Map<string, ApplicationBudgetReservationRecord>();

  function computeSnapshot(
    principalScope: string,
    budgetScope: string,
    currency: string,
  ): ApplicationBudgetSnapshot {
    let activeCount = 0;
    let uncertainCount = 0;
    let activeReservedMicrounits = 0;
    let uncertainReservedMicrounits = 0;
    let settledMicrounits = 0;
    for (const record of byId.values()) {
      if (
        record.principalScope !== principalScope
        || record.budgetScope !== budgetScope
        || record.currency !== currency
      ) {
        continue;
      }
      if (record.state === 'active') {
        activeCount += 1;
        activeReservedMicrounits += record.reservedMicrounits;
      } else if (record.state === 'uncertain') {
        uncertainCount += 1;
        uncertainReservedMicrounits += record.reservedMicrounits;
      } else if (record.state === 'settled') {
        settledMicrounits += record.settledMicrounits ?? 0;
      }
    }
    return {
      principalScope,
      budgetScope,
      currency,
      activeCount,
      uncertainCount,
      activeReservedMicrounits,
      uncertainReservedMicrounits,
      settledMicrounits,
      committedMicrounits:
        activeReservedMicrounits + uncertainReservedMicrounits + settledMicrounits,
    };
  }

  function sweepScopeExpired(
    principalScope: string | undefined,
    budgetScope: string | undefined,
    beforeAt: string,
    limit: number,
  ): ApplicationBudgetReclaimResult {
    const cutoffMs = requireIsoTimestampMs(beforeAt, 'beforeAt');
    const expired: ApplicationBudgetReservationRecord[] = [];
    const uncertain: ApplicationBudgetReservationRecord[] = [];
    let processed = 0;
    for (const record of byId.values()) {
      if (processed >= limit) break;
      if (record.state !== 'active') continue;
      if (principalScope !== undefined && record.principalScope !== principalScope) continue;
      if (budgetScope !== undefined && record.budgetScope !== budgetScope) continue;
      if (Date.parse(record.leaseExpiresAt) > cutoffMs) continue;
      processed += 1;
      if (record.providerCallRef !== undefined) {
        const next: ApplicationBudgetReservationRecord = {
          ...record,
          state: 'uncertain',
          reason: record.reason ?? 'lease-expired-after-dispatch',
        };
        byId.set(record.reservationId, next);
        uncertain.push(cloneReservation(next));
      } else {
        const next: ApplicationBudgetReservationRecord = {
          ...record,
          state: 'expired',
          reason: record.reason ?? 'lease-expired-before-dispatch',
          releasedAt: beforeAt,
        };
        byId.set(record.reservationId, next);
        expired.push(cloneReservation(next));
      }
    }
    return { expired, uncertain };
  }

  return {
    async reserve(request) {
      const normalized = validateReservationRequest(request);
      sweepScopeExpired(
        normalized.principalScope,
        normalized.budgetScope,
        normalized.reservedAt,
        Number.MAX_SAFE_INTEGER,
      );
      const existing = byId.get(normalized.reservationId);
      if (existing) {
        if (
          existing.canonicalRequestHash !== normalized.canonicalRequestHash
          || existing.principalScope !== normalized.principalScope
          || existing.budgetScope !== normalized.budgetScope
        ) {
          throw new ApplicationBudgetReservationRefusedError({
            code: 'RESERVATION_CONFLICT',
            message: `Budget reservation ${normalized.reservationId} already exists with a conflicting payload.`,
            reservationId: normalized.reservationId,
            budgetScope: normalized.budgetScope,
          });
        }
        return {
          kind: 'replayed',
          record: cloneReservation(existing),
          snapshot: computeSnapshot(
            normalized.principalScope,
            normalized.budgetScope,
            normalized.currency,
          ),
        };
      }

      const snapshot = computeSnapshot(
        normalized.principalScope,
        normalized.budgetScope,
        normalized.currency,
      );
      if (
        normalized.policy.maxConcurrent !== undefined
        && snapshot.activeCount + 1 > normalized.policy.maxConcurrent
      ) {
        throw new ApplicationBudgetReservationRefusedError({
          code: 'CONCURRENCY_EXCEEDED',
          message: `Budget scope ${normalized.budgetScope} reached concurrency limit ${normalized.policy.maxConcurrent}.`,
          reservationId: normalized.reservationId,
          budgetScope: normalized.budgetScope,
          snapshot,
        });
      }
      if (
        snapshot.committedMicrounits + normalized.reservedMicrounits
        > normalized.policy.maxBudgetMicrounits
      ) {
        throw new ApplicationBudgetReservationRefusedError({
          code: 'BUDGET_EXCEEDED',
          message: `Budget scope ${normalized.budgetScope} cannot reserve ${normalized.reservedMicrounits} microunits (${snapshot.committedMicrounits}/${normalized.policy.maxBudgetMicrounits} committed).`,
          reservationId: normalized.reservationId,
          budgetScope: normalized.budgetScope,
          snapshot,
        });
      }

      const expiresAt = new Date(
        Date.parse(normalized.reservedAt) + normalized.leaseDurationMs,
      ).toISOString();
      const record: ApplicationBudgetReservationRecord = {
        reservationId: normalized.reservationId,
        ref: applicationBudgetReservationRef(normalized.reservationId),
        canonicalRequestHash: normalized.canonicalRequestHash,
        principalScope: normalized.principalScope,
        budgetScope: normalized.budgetScope,
        operationRef: normalized.operationRef,
        provider: normalized.provider,
        capability: normalized.capability,
        currency: normalized.currency,
        reservedMicrounits: normalized.reservedMicrounits,
        state: 'active',
        leaseOwner: normalized.leaseOwner,
        leaseToken: randomUUID(),
        leaseExpiresAt: expiresAt,
        reservedAt: normalized.reservedAt,
      };
      byId.set(record.reservationId, record);
      return {
        kind: 'reserved',
        record: cloneReservation(record),
        snapshot: computeSnapshot(
          normalized.principalScope,
          normalized.budgetScope,
          normalized.currency,
        ),
      };
    },

    async heartbeat(input) {
      const reservationId = requireNonEmpty(input.reservationId, 'reservationId');
      const leaseToken = requireNonEmpty(input.leaseToken, 'leaseToken');
      const extendMs = requirePositiveInteger(input.extendMs, 'extendMs');
      const atMs = requireIsoTimestampMs(input.at, 'at');
      const existing = byId.get(reservationId);
      if (!existing) {
        throw new ApplicationBudgetReservationLeaseError({
          code: 'RESERVATION_NOT_FOUND',
          message: `Budget reservation ${reservationId} was not found.`,
          reservationId,
        });
      }
      if (existing.state !== 'active') {
        throw new ApplicationBudgetReservationLeaseError({
          code: 'RESERVATION_NOT_ACTIVE',
          message: `Budget reservation ${reservationId} is ${existing.state}, not active.`,
          reservationId,
        });
      }
      if (existing.leaseToken !== leaseToken) {
        throw new ApplicationBudgetReservationLeaseError({
          code: 'LEASE_TOKEN_MISMATCH',
          message: `Budget reservation ${reservationId} lease token does not match.`,
          reservationId,
        });
      }
      if (Date.parse(existing.leaseExpiresAt) <= atMs) {
        throw new ApplicationBudgetReservationLeaseError({
          code: 'LEASE_EXPIRED',
          message: `Budget reservation ${reservationId} lease expired at ${existing.leaseExpiresAt}.`,
          reservationId,
        });
      }
      const next: ApplicationBudgetReservationRecord = {
        ...existing,
        leaseExpiresAt: new Date(atMs + extendMs).toISOString(),
        heartbeatAt: input.at,
      };
      byId.set(reservationId, next);
      return cloneReservation(next);
    },

    async bindProviderCall(input) {
      const reservationId = requireNonEmpty(input.reservationId, 'reservationId');
      const leaseToken = requireNonEmpty(input.leaseToken, 'leaseToken');
      const providerCallRef = requireNonEmpty(input.providerCallRef, 'providerCallRef') as ApplicationProviderCallRef;
      const atMs = requireIsoTimestampMs(input.at, 'at');
      const existing = byId.get(reservationId);
      if (!existing) {
        throw new ApplicationBudgetReservationLeaseError({
          code: 'RESERVATION_NOT_FOUND',
          message: `Budget reservation ${reservationId} was not found.`,
          reservationId,
        });
      }
      if (existing.providerCallRef === providerCallRef) {
        return cloneReservation(existing);
      }
      if (existing.state !== 'active') {
        throw new ApplicationBudgetReservationLeaseError({
          code: 'RESERVATION_NOT_ACTIVE',
          message: `Budget reservation ${reservationId} is ${existing.state}, cannot bind provider call.`,
          reservationId,
        });
      }
      if (existing.leaseToken !== leaseToken) {
        throw new ApplicationBudgetReservationLeaseError({
          code: 'LEASE_TOKEN_MISMATCH',
          message: `Budget reservation ${reservationId} lease token does not match.`,
          reservationId,
        });
      }
      if (Date.parse(existing.leaseExpiresAt) <= atMs) {
        throw new ApplicationBudgetReservationLeaseError({
          code: 'LEASE_EXPIRED',
          message: `Budget reservation ${reservationId} lease expired at ${existing.leaseExpiresAt}.`,
          reservationId,
        });
      }
      if (existing.providerCallRef !== undefined && existing.providerCallRef !== providerCallRef) {
        throw new ApplicationBudgetReservationRefusedError({
          code: 'RESERVATION_CONFLICT',
          message: `Budget reservation ${reservationId} is already bound to provider call ${existing.providerCallRef}.`,
          reservationId,
          budgetScope: existing.budgetScope,
        });
      }
      const next: ApplicationBudgetReservationRecord = {
        ...existing,
        providerCallRef,
      };
      byId.set(reservationId, next);
      return cloneReservation(next);
    },

    async settle(input) {
      const reservationId = requireNonEmpty(input.reservationId, 'reservationId');
      const settledMicrounits = requireNonNegativeInteger(input.settledMicrounits, 'settledMicrounits');
      requireIsoTimestampMs(input.at, 'at');
      const existing = byId.get(reservationId);
      if (!existing) {
        throw new ApplicationBudgetReservationLeaseError({
          code: 'RESERVATION_NOT_FOUND',
          message: `Budget reservation ${reservationId} was not found.`,
          reservationId,
        });
      }
      const settlementId = input.settlementId
        ? requireNonEmpty(input.settlementId, 'settlementId')
        : `settle:${reservationId}`;
      const settlementRequestHash = applicationBudgetSettlementHashV1({
        reservationId,
        settledMicrounits,
        ...(input.providerCallRef !== undefined ? { providerCallRef: input.providerCallRef } : {}),
        ...(input.providerCostRecordRef !== undefined ? { providerCostRecordRef: input.providerCostRecordRef } : {}),
      });
      if (existing.state === 'settled') {
        if (existing.settlementRequestHash === settlementRequestHash) {
          return cloneReservation(existing);
        }
        throw new ApplicationBudgetReservationRefusedError({
          code: 'RESERVATION_CONFLICT',
          message: `Budget reservation ${reservationId} was already settled with a different payload.`,
          reservationId,
          budgetScope: existing.budgetScope,
        });
      }
      if (existing.state !== 'active' && existing.state !== 'uncertain') {
        throw new ApplicationBudgetReservationRefusedError({
          code: 'RESERVATION_CONFLICT',
          message: `Budget reservation ${reservationId} cannot settle from state ${existing.state}.`,
          reservationId,
          budgetScope: existing.budgetScope,
        });
      }
      const next: ApplicationBudgetReservationRecord = {
        ...existing,
        state: 'settled',
        settledMicrounits,
        settlementId,
        settlementRequestHash,
        settledAt: input.at,
        ...(input.providerCallRef !== undefined ? { providerCallRef: input.providerCallRef } : {}),
        ...(input.providerCostRecordRef !== undefined ? { providerCostRecordRef: input.providerCostRecordRef } : {}),
        ...(input.reason !== undefined ? { reason: input.reason } : {}),
      };
      byId.set(reservationId, next);
      return cloneReservation(next);
    },

    async release(input) {
      const reservationId = requireNonEmpty(input.reservationId, 'reservationId');
      requireIsoTimestampMs(input.at, 'at');
      const existing = byId.get(reservationId);
      if (!existing) {
        throw new ApplicationBudgetReservationLeaseError({
          code: 'RESERVATION_NOT_FOUND',
          message: `Budget reservation ${reservationId} was not found.`,
          reservationId,
        });
      }
      if (existing.state === 'released' || existing.state === 'expired') {
        return cloneReservation(existing);
      }
      if (existing.state === 'settled') {
        throw new ApplicationBudgetReservationRefusedError({
          code: 'RESERVATION_CONFLICT',
          message: `Budget reservation ${reservationId} is already settled and cannot be released.`,
          reservationId,
          budgetScope: existing.budgetScope,
        });
      }
      const next: ApplicationBudgetReservationRecord = {
        ...existing,
        state: 'released',
        releasedAt: input.at,
        ...(input.reason !== undefined ? { reason: input.reason } : {}),
      };
      byId.set(reservationId, next);
      return cloneReservation(next);
    },

    async markUncertain(input) {
      const reservationId = requireNonEmpty(input.reservationId, 'reservationId');
      const reason = requireNonEmpty(input.reason, 'reason');
      requireIsoTimestampMs(input.at, 'at');
      const existing = byId.get(reservationId);
      if (!existing) {
        throw new ApplicationBudgetReservationLeaseError({
          code: 'RESERVATION_NOT_FOUND',
          message: `Budget reservation ${reservationId} was not found.`,
          reservationId,
        });
      }
      if (existing.state === 'uncertain') {
        return cloneReservation(existing);
      }
      if (existing.state !== 'active') {
        throw new ApplicationBudgetReservationRefusedError({
          code: 'RESERVATION_CONFLICT',
          message: `Budget reservation ${reservationId} cannot become uncertain from state ${existing.state}.`,
          reservationId,
          budgetScope: existing.budgetScope,
        });
      }
      const next: ApplicationBudgetReservationRecord = {
        ...existing,
        state: 'uncertain',
        reason,
        ...(input.providerCallRef !== undefined ? { providerCallRef: input.providerCallRef } : {}),
      };
      byId.set(reservationId, next);
      return cloneReservation(next);
    },

    async reclaimExpired(input) {
      const limit = input.limit !== undefined
        ? requirePositiveInteger(input.limit, 'limit')
        : 200;
      return sweepScopeExpired(
        input.principalScope,
        input.budgetScope,
        input.beforeAt,
        limit,
      );
    },

    async getReservation(reservationId) {
      const record = byId.get(requireNonEmpty(reservationId, 'reservationId'));
      return record ? cloneReservation(record) : undefined;
    },

    async getBudgetSnapshot(query) {
      if (query.at !== undefined) {
        sweepScopeExpired(
          query.principalScope,
          query.budgetScope,
          query.at,
          Number.MAX_SAFE_INTEGER,
        );
      }
      return computeSnapshot(
        requireNonEmpty(query.principalScope, 'principalScope'),
        requireNonEmpty(query.budgetScope, 'budgetScope'),
        requireNonEmpty(query.currency, 'currency'),
      );
    },
  };
}

export interface BudgetCoordinatedAIPhysicalCallSettlementOptions {
  readonly reservations: ApplicationBudgetReservationAuthority;
  readonly accounting?: ApplicationProviderCallAccounting;
  readonly defaultPolicy: ApplicationBudgetPolicy;
  readonly policyFor?: (input: {
    readonly principalScope: string;
    readonly budgetScope: string;
    readonly provider: string;
    readonly capability: string;
  }) => ApplicationBudgetPolicy;
  readonly defaultPrincipalScope?: string;
  readonly defaultBudgetScope?: string;
}

/**
 * Bridges `@archimancy/usage`'s durable budget reservation authority (and optional
 * `ApplicationProviderCallAccounting`) directly into `@archimancy/runtime-ai`'s
 * durable AI physical-call manager without coupling package dependency graphs.
 */
export function createBudgetSettlementForAIPhysicalCalls(
  options: BudgetCoordinatedAIPhysicalCallSettlementOptions,
) {
  return {
    async reserve(input: {
      readonly reservationId: string;
      readonly providerCallId: string;
      readonly canonicalRequestHash: string;
      readonly principalScope?: string;
      readonly budgetScope?: string;
      readonly operationRef: string;
      readonly provider: string;
      readonly capability: string;
      readonly reservedMicrounits: number;
      readonly currency?: string;
      readonly leaseOwner: string;
      readonly leaseDurationMs: number;
      readonly at: string;
    }) {
      const principalScope = input.principalScope ?? options.defaultPrincipalScope ?? 'default';
      const budgetScope = input.budgetScope ?? options.defaultBudgetScope ?? principalScope;
      const policy = options.policyFor
        ? options.policyFor({
            principalScope,
            budgetScope,
            provider: input.provider,
            capability: input.capability,
          })
        : options.defaultPolicy;
      const currency = input.currency ?? policy.currency;
      const outcome = await options.reservations.reserve({
        reservationId: input.reservationId,
        principalScope,
        budgetScope,
        operationRef: input.operationRef,
        provider: input.provider,
        capability: input.capability,
        reservedMicrounits: input.reservedMicrounits,
        currency,
        leaseOwner: input.leaseOwner,
        leaseDurationMs: input.leaseDurationMs,
        policy,
        reservedAt: input.at,
      });

      let providerCallRecord: ApplicationProviderCallRecord | undefined;
      if (options.accounting) {
        const planHash = applicationProviderCallPlanHashV1({
          operationRef: input.operationRef,
          provider: input.provider,
          capability: input.capability,
          reservationRef: outcome.record.ref,
        });
        providerCallRecord = await options.accounting.begin({
          providerCallId: input.providerCallId,
          canonicalRequestHash: planHash,
          principalScope,
          operationRef: input.operationRef,
          provider: input.provider,
          capability: input.capability,
          reservationRef: outcome.record.ref,
          startedAt: input.at,
        });
      }

      return {
        reservationId: outcome.record.reservationId,
        reservationRef: outcome.record.ref as string,
        leaseToken: outcome.record.leaseToken,
        reservedMicrounits: outcome.record.reservedMicrounits,
        currency: outcome.record.currency,
        ...(providerCallRecord ? { providerCallRef: providerCallRecord.ref as string } : {}),
      };
    },

    async heartbeat(input: {
      readonly reservationId: string;
      readonly leaseToken: string;
      readonly extendMs: number;
      readonly at: string;
    }) {
      await options.reservations.heartbeat(input);
    },

    async bindDispatched(input: {
      readonly reservationId: string;
      readonly leaseToken: string;
      readonly providerCallRef?: string;
      readonly providerCallId: string;
      readonly at: string;
    }) {
      const ref = (input.providerCallRef ?? `provider-call:${input.providerCallId}`) as ApplicationProviderCallRef;
      await options.reservations.bindProviderCall({
        reservationId: input.reservationId,
        leaseToken: input.leaseToken,
        providerCallRef: ref,
        at: input.at,
      });
    },

    async settle(input: {
      readonly reservationId: string;
      readonly providerCallId: string;
      readonly providerCallRef?: string;
      readonly providerRequestRef?: string;
      readonly outcome: 'completed' | 'failed' | 'cancelled';
      readonly settledMicrounits: number;
      readonly currency: string;
      readonly usageEvidenceRef?: string;
      readonly sourceEvidenceRef?: string;
      readonly pricingRevision?: string;
      readonly allocationMethod?: string;
      readonly reconciliationRef?: string;
      readonly reason?: string;
      readonly at: string;
    }) {
      let providerCostRecordRef: ApplicationProviderCostRecordRef | undefined;
      const callRef = input.providerCallRef as ApplicationProviderCallRef | undefined;
      if (options.accounting && callRef) {
        const usageRef = (input.usageEvidenceRef ?? `usage-evidence:${input.providerCallId}`) as ApplicationUsageEvidenceRef;
        const costRecordId = `cost:${input.providerCallId}:${input.outcome}`;
        const sourceEvidenceRef = input.sourceEvidenceRef ?? `physical-call:${input.providerCallId}`;
        const costPayload = input.settledMicrounits > 0
          ? {
              kind: 'actual' as const,
              costRecordId,
              currency: input.currency,
              amountMicrounits: input.settledMicrounits,
              usageEvidenceRef: usageRef,
              sourceEvidenceRef,
              ...(input.pricingRevision !== undefined ? { pricingRevision: input.pricingRevision } : {}),
              ...(input.allocationMethod !== undefined ? { allocationMethod: input.allocationMethod } : {}),
            }
          : {
              kind: 'zero' as const,
              costRecordId,
              amountMicrounits: 0 as const,
              currency: input.currency,
              usageEvidenceRef: usageRef,
              sourceEvidenceRef,
              ...(input.pricingRevision !== undefined ? { pricingRevision: input.pricingRevision } : {}),
              ...(input.allocationMethod !== undefined ? { allocationMethod: input.allocationMethod } : {}),
            };
        const cost = {
          ...costPayload,
          canonicalRequestHash: applicationProviderCostHashV1(callRef, costPayload),
        };
        const finalizationId = `finalize:${input.providerCallId}:${input.outcome}`;
        if (input.reconciliationRef) {
          const reconciliationRef = input.reconciliationRef as ApplicationProviderReconciliationRef;
          const reconciled = await options.accounting.reconcile({
            reconciliationRef,
            finalizationId,
            canonicalRequestHash: applicationProviderCallReconciliationHashV1({
              reconciliationRef,
              state: input.outcome,
              ...(input.providerRequestRef !== undefined ? { providerRequestRef: input.providerRequestRef } : {}),
              usageEvidenceRef: usageRef,
              cost,
            }),
            state: input.outcome,
            ...(input.providerRequestRef !== undefined ? { providerRequestRef: input.providerRequestRef } : {}),
            usageEvidenceRef: usageRef,
            cost,
            completedAt: input.at,
          });
          providerCostRecordRef = reconciled.providerCostRecordRef;
        } else {
          const finalized = await options.accounting.finalize({
            finalizationId,
            canonicalRequestHash: applicationProviderCallFinalizationHashV1({
              providerCallRef: callRef,
              state: input.outcome,
              ...(input.providerRequestRef !== undefined ? { providerRequestRef: input.providerRequestRef } : {}),
              usageEvidenceRef: usageRef,
              cost,
            }),
            providerCallRef: callRef,
            state: input.outcome,
            ...(input.providerRequestRef !== undefined ? { providerRequestRef: input.providerRequestRef } : {}),
            usageEvidenceRef: usageRef,
            cost,
            completedAt: input.at,
          });
          providerCostRecordRef = finalized.providerCostRecordRef;
        }
      }

      const settled = await options.reservations.settle({
        reservationId: input.reservationId,
        settledMicrounits: input.settledMicrounits,
        ...(callRef !== undefined ? { providerCallRef: callRef } : {}),
        ...(providerCostRecordRef !== undefined ? { providerCostRecordRef } : {}),
        ...(input.reason !== undefined ? { reason: input.reason } : {}),
        at: input.at,
      });
      return {
        settledMicrounits: settled.settledMicrounits ?? input.settledMicrounits,
        ...(providerCostRecordRef !== undefined ? { providerCostRecordRef: providerCostRecordRef as string } : {}),
      };
    },

    async release(input: {
      readonly reservationId: string;
      readonly providerCallId: string;
      readonly providerCallRef?: string;
      readonly reconciliationRef?: string;
      readonly currency: string;
      readonly reason?: string;
      readonly at: string;
    }) {
      const callRef = input.providerCallRef as ApplicationProviderCallRef | undefined;
      if (options.accounting && callRef) {
        const usageRef = `usage-evidence:${input.providerCallId}:released` as ApplicationUsageEvidenceRef;
        const costRecordId = `cost:${input.providerCallId}:released`;
        const costPayload = {
          kind: 'zero' as const,
          costRecordId,
          amountMicrounits: 0 as const,
          currency: input.currency,
          usageEvidenceRef: usageRef,
          sourceEvidenceRef: `physical-call:${input.providerCallId}:released`,
        };
        const cost = {
          ...costPayload,
          canonicalRequestHash: applicationProviderCostHashV1(callRef, costPayload),
        };
        const finalizationId = `finalize:${input.providerCallId}:cancelled`;
        if (input.reconciliationRef) {
          const reconciliationRef = input.reconciliationRef as ApplicationProviderReconciliationRef;
          await options.accounting.reconcile({
            reconciliationRef,
            finalizationId,
            canonicalRequestHash: applicationProviderCallReconciliationHashV1({
              reconciliationRef,
              state: 'cancelled',
              usageEvidenceRef: usageRef,
              cost,
            }),
            state: 'cancelled',
            usageEvidenceRef: usageRef,
            cost,
            completedAt: input.at,
          });
        } else {
          await options.accounting.finalize({
            finalizationId,
            canonicalRequestHash: applicationProviderCallFinalizationHashV1({
              providerCallRef: callRef,
              state: 'cancelled',
              usageEvidenceRef: usageRef,
              cost,
            }),
            providerCallRef: callRef,
            state: 'cancelled',
            usageEvidenceRef: usageRef,
            cost,
            completedAt: input.at,
          });
        }
      }
      await options.reservations.release({
        reservationId: input.reservationId,
        ...(input.reason !== undefined ? { reason: input.reason } : {}),
        at: input.at,
      });
    },

    async markUncertain(input: {
      readonly reservationId: string;
      readonly providerCallId: string;
      readonly providerCallRef?: string;
      readonly providerRequestRef?: string;
      readonly reason: string;
      readonly at: string;
    }) {
      let reconciliationRef: string | undefined;
      const callRef = input.providerCallRef as ApplicationProviderCallRef | undefined;
      if (options.accounting && callRef) {
        const uncertaintyId = `uncertain:${input.providerCallId}`;
        const uncertain = await options.accounting.markUncertain({
          uncertaintyId,
          canonicalRequestHash: applicationProviderCallUncertaintyHashV1({
            providerCallRef: callRef,
            ...(input.providerRequestRef !== undefined ? { providerRequestRef: input.providerRequestRef } : {}),
          }),
          providerCallRef: callRef,
          ...(input.providerRequestRef !== undefined ? { providerRequestRef: input.providerRequestRef } : {}),
          uncertainAt: input.at,
        });
        reconciliationRef = uncertain.reconciliationRef;
      }
      await options.reservations.markUncertain({
        reservationId: input.reservationId,
        ...(callRef !== undefined ? { providerCallRef: callRef } : {}),
        reason: input.reason,
        at: input.at,
      });
      return {
        ...(reconciliationRef !== undefined ? { reconciliationRef } : {}),
      };
    },
  };
}

export function validateReservationRequest(request: ApplicationBudgetReservationRequest): {
  readonly reservationId: string;
  readonly canonicalRequestHash: string;
  readonly principalScope: string;
  readonly budgetScope: string;
  readonly operationRef: string;
  readonly provider: string;
  readonly capability: string;
  readonly reservedMicrounits: number;
  readonly currency: string;
  readonly leaseOwner: string;
  readonly leaseDurationMs: number;
  readonly policy: ApplicationBudgetPolicy;
  readonly reservedAt: string;
} {
  const reservationId = requireNonEmpty(request.reservationId, 'reservationId');
  const principalScope = requireNonEmpty(request.principalScope, 'principalScope');
  const budgetScope = requireNonEmpty(request.budgetScope, 'budgetScope');
  const operationRef = requireNonEmpty(request.operationRef, 'operationRef');
  const provider = requireNonEmpty(request.provider, 'provider');
  const capability = requireNonEmpty(request.capability, 'capability');
  const currency = requireNonEmpty(request.currency, 'currency');
  const policyCurrency = requireNonEmpty(request.policy.currency, 'policy.currency');
  if (currency !== policyCurrency) {
    throw new ApplicationBudgetReservationRefusedError({
      code: 'CURRENCY_MISMATCH',
      message: `Budget reservation currency ${currency} does not match policy currency ${policyCurrency}.`,
      reservationId,
      budgetScope,
    });
  }
  const reservedMicrounits = requireNonNegativeInteger(request.reservedMicrounits, 'reservedMicrounits');
  const maxBudgetMicrounits = requireNonNegativeInteger(request.policy.maxBudgetMicrounits, 'policy.maxBudgetMicrounits');
  const maxConcurrent = request.policy.maxConcurrent !== undefined
    ? requirePositiveInteger(request.policy.maxConcurrent, 'policy.maxConcurrent')
    : undefined;
  const leaseOwner = requireNonEmpty(request.leaseOwner, 'leaseOwner');
  const leaseDurationMs = requirePositiveInteger(request.leaseDurationMs, 'leaseDurationMs');
  requireIsoTimestampMs(request.reservedAt, 'reservedAt');
  const canonicalRequestHash = request.canonicalRequestHash
    ? requireSha256(request.canonicalRequestHash, 'canonicalRequestHash')
    : applicationBudgetReservationHashV1({
        principalScope,
        budgetScope,
        operationRef,
        provider,
        capability,
        reservedMicrounits,
        currency,
      });
  return {
    reservationId,
    canonicalRequestHash,
    principalScope,
    budgetScope,
    operationRef,
    provider,
    capability,
    reservedMicrounits,
    currency,
    leaseOwner,
    leaseDurationMs,
    policy: {
      maxBudgetMicrounits,
      ...(maxConcurrent !== undefined ? { maxConcurrent } : {}),
      currency: policyCurrency,
    },
    reservedAt: request.reservedAt,
  };
}

function budgetDigest(domain: string, values: readonly unknown[]): string {
  return createHash('sha256')
    .update(JSON.stringify([domain, ...values]))
    .digest('hex');
}

function cloneReservation(
  record: ApplicationBudgetReservationRecord,
): ApplicationBudgetReservationRecord {
  return { ...record };
}

function requireNonEmpty(value: string, label: string): string {
  if (typeof value !== 'string' || value.trim().length === 0 || value.includes('\0')) {
    throw new Error(`Budget reservation ${label} must be a non-empty string.`);
  }
  return value.trim();
}

function requireSha256(value: string, label: string): string {
  if (typeof value !== 'string' || !sha256Pattern.test(value)) {
    throw new Error(`Budget reservation ${label} must be a 64-character lowercase hex SHA-256 digest.`);
  }
  return value;
}

function requireNonNegativeInteger(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`Budget reservation ${label} must be a non-negative safe integer.`);
  }
  return value;
}

function requirePositiveInteger(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new RangeError(`Budget reservation ${label} must be a positive safe integer.`);
  }
  return value;
}

function requireIsoTimestampMs(value: string, label: string): number {
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) {
    throw new Error(`Budget reservation ${label} must be a valid ISO-8601 timestamp.`);
  }
  return parsed;
}
