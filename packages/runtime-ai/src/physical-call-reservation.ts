// typecast-file-boundary: PostgreSQL JSONB projections and adapter call facts are validated and narrowed at this durable boundary.
import { createHash, randomUUID } from 'node:crypto';
import type {
  ApplicationTanStackPhysicalCallAdmission,
  ApplicationTanStackPhysicalCallAdmissionDecision,
  ApplicationTanStackPhysicalCallFacts,
  ApplicationTanStackPhysicalCallObservation,
  ApplicationTanStackPhysicalCallOutput,
  ApplicationTanStackPhysicalCallPhase,
  ApplicationTanStackPhysicalCallSink,
  ApplicationTanStackPhysicalCallUsage,
} from '@archimancy/ai-tanstack';
import type { JsonObject } from '@archimancy/core';
import {
  postgresFrameworkTablesPresent,
  withPostgresSharedSchema,
} from '@archimancy/runtime/postgres-schema';

export type ApplicationAIPhysicalCallState =
  | 'reserved'
  | 'dispatched'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'uncertain';

export type ApplicationAIPhysicalCallTerminalState =
  | 'completed'
  | 'failed'
  | 'cancelled';

export interface ApplicationAIPhysicalCallRequest {
  readonly providerCallId: string;
  readonly operationId: string;
  readonly invocationId: string;
  readonly runId: string;
  readonly phase: ApplicationTanStackPhysicalCallPhase;
  readonly conversationCheckpointHash: string;
  readonly logicalModel: string;
  readonly provider: string;
  readonly providerRequestHash: string;
  /** Optional explicit semantic digest; derived deterministically when omitted. */
  readonly canonicalRequestHash?: string;
  readonly capability?: string;
  readonly principalScope?: string;
  readonly budgetScope?: string;
  /** Optional estimated cost ceiling for pre-call budget reservation. */
  readonly reservedMicrounits?: number;
  readonly currency?: string;
  readonly metadata?: JsonObject;
}

export interface ApplicationAIPhysicalCallRecord {
  readonly providerCallId: string;
  readonly operationId: string;
  readonly invocationId: string;
  readonly runId: string;
  /** Authoritative monotonic 1-based ordinal allocated by the durable store per run. */
  readonly ordinal: number;
  readonly phase: ApplicationTanStackPhysicalCallPhase;
  readonly conversationCheckpointHash: string;
  readonly logicalModel: string;
  readonly provider: string;
  readonly providerRequestHash: string;
  readonly canonicalRequestHash: string;
  readonly capability: string;
  readonly state: ApplicationAIPhysicalCallState;
  readonly leaseOwner: string;
  readonly leaseToken: string;
  readonly leaseExpiresAt: string;
  readonly heartbeatAt?: string;
  readonly principalScope?: string;
  readonly budgetScope?: string;
  readonly reservationId?: string;
  readonly reservationRef?: string;
  readonly budgetLeaseToken?: string;
  readonly reservedMicrounits?: number;
  readonly settledMicrounits?: number;
  readonly currency?: string;
  readonly providerCallRef?: string;
  readonly providerRequestRef?: string;
  readonly usageEvidenceRef?: string;
  readonly providerCostRecordRef?: string;
  readonly reconciliationRef?: string;
  readonly retainedOutput?: ApplicationTanStackPhysicalCallOutput;
  readonly usage?: ApplicationTanStackPhysicalCallUsage;
  readonly terminalReason?: string;
  readonly metadata?: JsonObject;
  readonly reservedAt: string;
  readonly dispatchedAt?: string;
  readonly uncertainAt?: string;
  readonly completedAt?: string;
  readonly updatedAt: string;
}

export type ApplicationAIPhysicalCallOpenDecision =
  | {
      readonly action: 'dispatch';
      readonly record: ApplicationAIPhysicalCallRecord & {
        readonly state: 'reserved';
      };
    }
  | {
      readonly action: 'return-retained' | 'join' | 'escalate';
      readonly record: ApplicationAIPhysicalCallRecord;
    };

export type ApplicationAIPhysicalCallConflictCode =
  | 'PHYSICAL_CALL_REQUEST_CONFLICT'
  | 'PHYSICAL_CALL_STATE_CONFLICT'
  | 'PHYSICAL_CALL_NOT_TERMINAL';

export class ApplicationAIPhysicalCallConflictError extends Error {
  readonly code: ApplicationAIPhysicalCallConflictCode;
  readonly providerCallId?: string;

  constructor(options: {
    readonly code: ApplicationAIPhysicalCallConflictCode;
    readonly message: string;
    readonly providerCallId?: string;
  }) {
    super(options.message);
    this.name = 'ApplicationAIPhysicalCallConflictError';
    this.code = options.code;
    if (options.providerCallId !== undefined) this.providerCallId = options.providerCallId;
  }
}

export type ApplicationAIPhysicalCallLeaseErrorCode =
  | 'LEASE_TOKEN_MISMATCH'
  | 'LEASE_EXPIRED'
  | 'CALL_NOT_ACTIVE'
  | 'CALL_NOT_FOUND';

export class ApplicationAIPhysicalCallLeaseError extends Error {
  readonly code: ApplicationAIPhysicalCallLeaseErrorCode;
  readonly providerCallId: string;

  constructor(options: {
    readonly code: ApplicationAIPhysicalCallLeaseErrorCode;
    readonly message: string;
    readonly providerCallId: string;
  }) {
    super(options.message);
    this.name = 'ApplicationAIPhysicalCallLeaseError';
    this.code = options.code;
    this.providerCallId = options.providerCallId;
  }
}

/**
 * Provider-neutral budget reservation and settlement adapter plugged into the
 * durable AI physical-call manager. `@archimancy/usage`'s
 * `createBudgetSettlementForAIPhysicalCalls(...)` implements this contract
 * directly without creating a cross-package dependency cycle.
 */
export interface ApplicationAIPhysicalCallBudgetSettlement {
  reserve(input: {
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
  }): Promise<{
    readonly reservationId: string;
    readonly reservationRef: string;
    readonly leaseToken: string;
    readonly reservedMicrounits: number;
    readonly currency: string;
    readonly providerCallRef?: string;
  }>;
  heartbeat?(input: {
    readonly reservationId: string;
    readonly leaseToken: string;
    readonly extendMs: number;
    readonly at: string;
  }): Promise<void>;
  bindDispatched?(input: {
    readonly reservationId: string;
    readonly leaseToken: string;
    readonly providerCallRef?: string;
    readonly providerCallId: string;
    readonly at: string;
  }): Promise<void>;
  settle(input: {
    readonly reservationId: string;
    readonly providerCallId: string;
    readonly providerCallRef?: string;
    readonly providerRequestRef?: string;
    readonly outcome: ApplicationAIPhysicalCallTerminalState;
    readonly settledMicrounits: number;
    readonly currency: string;
    readonly usageEvidenceRef?: string;
    readonly sourceEvidenceRef?: string;
    readonly pricingRevision?: string;
    readonly allocationMethod?: string;
    readonly reconciliationRef?: string;
    readonly reason?: string;
    readonly at: string;
  }): Promise<{
    readonly settledMicrounits: number;
    readonly providerCostRecordRef?: string;
  }>;
  release(input: {
    readonly reservationId: string;
    readonly providerCallId: string;
    readonly providerCallRef?: string;
    readonly reconciliationRef?: string;
    readonly currency: string;
    readonly reason?: string;
    readonly at: string;
  }): Promise<void>;
  markUncertain(input: {
    readonly reservationId: string;
    readonly providerCallId: string;
    readonly providerCallRef?: string;
    readonly providerRequestRef?: string;
    readonly reason: string;
    readonly at: string;
  }): Promise<{
    readonly reconciliationRef?: string;
  }>;
}

export interface ApplicationAIPhysicalCallPricingEstimate {
  readonly reservedMicrounits: number;
  readonly currency: string;
  readonly pricingRevision?: string;
  readonly allocationMethod?: string;
}

export interface ApplicationAIPhysicalCallPricingSettlement {
  readonly settledMicrounits: number;
  readonly currency: string;
  readonly pricingRevision?: string;
  readonly allocationMethod?: string;
}

export interface ApplicationAIPhysicalCallStoreReserveInput {
  readonly request: ApplicationAIPhysicalCallRequest & {
    readonly canonicalRequestHash: string;
    readonly capability: string;
  };
  readonly leaseOwner: string;
  readonly leaseToken: string;
  readonly leaseExpiresAt: string;
  readonly now: string;
  readonly budgetBinding?: {
    readonly reservationId: string;
    readonly reservationRef: string;
    readonly budgetLeaseToken: string;
    readonly reservedMicrounits: number;
    readonly currency: string;
    readonly providerCallRef?: string;
  };
}

export interface ApplicationAIPhysicalCallStoreReclaimResult {
  readonly cancelledBeforeDispatch: readonly ApplicationAIPhysicalCallRecord[];
  readonly markedUncertainAfterDispatch: readonly ApplicationAIPhysicalCallRecord[];
}

export interface ApplicationAIPhysicalCallStore {
  readonly prepare?: () => Promise<void>;
  getCall(providerCallId: string): Promise<ApplicationAIPhysicalCallRecord | undefined>;
  listRunCalls(input: {
    readonly operationId: string;
    readonly invocationId: string;
    readonly runId: string;
  }): Promise<readonly ApplicationAIPhysicalCallRecord[]>;
  /**
   * Atomically creates a `'reserved'` physical call with the next monotonic
   * 1-based ordinal for `(operationId, invocationId, runId)`, or returns the
   * existing record if `providerCallId` already exists (automatically
   * transitioning an expired `'dispatched'` call to `'uncertain'`, or
   * reclaiming an expired `'reserved'` call).
   */
  reserveOrLoad(input: ApplicationAIPhysicalCallStoreReserveInput): Promise<{
    readonly kind: 'created' | 'reclaimed-reserved' | 'existing';
    readonly record: ApplicationAIPhysicalCallRecord;
    readonly supersededReservation?: {
      readonly reservationId: string;
      readonly currency: string;
      readonly providerCallRef?: string;
    };
  }>;
  heartbeat(input: {
    readonly providerCallId: string;
    readonly leaseToken: string;
    readonly leaseExpiresAt: string;
    readonly now: string;
  }): Promise<ApplicationAIPhysicalCallRecord>;
  markDispatched(input: {
    readonly providerCallId: string;
    readonly leaseToken: string;
    readonly providerRequestRef?: string;
    readonly providerCallRef?: string;
    readonly now: string;
  }): Promise<ApplicationAIPhysicalCallRecord>;
  complete(input: {
    readonly providerCallId: string;
    readonly leaseToken?: string;
    readonly allowFromUncertain?: boolean;
    readonly output: ApplicationTanStackPhysicalCallOutput;
    readonly usage?: ApplicationTanStackPhysicalCallUsage;
    readonly settledMicrounits?: number;
    readonly currency?: string;
    readonly providerRequestRef?: string;
    readonly usageEvidenceRef?: string;
    readonly providerCostRecordRef?: string;
    readonly now: string;
  }): Promise<ApplicationAIPhysicalCallRecord>;
  terminate(input: {
    readonly providerCallId: string;
    readonly leaseToken?: string;
    readonly allowFromUncertain?: boolean;
    readonly state: 'failed' | 'cancelled' | 'uncertain';
    readonly reason: string;
    readonly usage?: ApplicationTanStackPhysicalCallUsage;
    readonly settledMicrounits?: number;
    readonly currency?: string;
    readonly providerRequestRef?: string;
    readonly usageEvidenceRef?: string;
    readonly providerCostRecordRef?: string;
    readonly reconciliationRef?: string;
    readonly now: string;
  }): Promise<ApplicationAIPhysicalCallRecord>;
  reclaimExpired(input: {
    readonly beforeAt: string;
    readonly limit: number;
  }): Promise<ApplicationAIPhysicalCallStoreReclaimResult>;
}

export interface ApplicationAIPhysicalCallSqlTransaction {
  unsafe(
    query: string,
    parameters?: readonly unknown[],
  ): Promise<readonly Record<string, unknown>[]>;
}

export interface ApplicationAIPhysicalCallSql {
  unsafe(
    query: string,
    parameters?: readonly unknown[],
  ): Promise<readonly Record<string, unknown>[]>;
  begin<TResult>(
    callback: (tx: ApplicationAIPhysicalCallSqlTransaction) => Promise<TResult>,
  ): Promise<TResult>;
}

export interface PostgresApplicationAIPhysicalCallStoreOptions {
  readonly sql: ApplicationAIPhysicalCallSql;
  readonly schema?: string;
}

export interface DurableAIPhysicalCallManagerOptions {
  readonly store: ApplicationAIPhysicalCallStore;
  readonly leaseOwner: string;
  readonly leaseDurationMs?: number;
  readonly heartbeatIntervalMs?: number;
  readonly budget?: ApplicationAIPhysicalCallBudgetSettlement;
  readonly estimateBudget?: (
    request: ApplicationAIPhysicalCallRequest,
  ) => ApplicationAIPhysicalCallPricingEstimate | Promise<ApplicationAIPhysicalCallPricingEstimate>;
  readonly settleBudget?: (input: {
    readonly record: ApplicationAIPhysicalCallRecord;
    readonly outcome: ApplicationAIPhysicalCallTerminalState;
    readonly usage?: ApplicationTanStackPhysicalCallUsage;
  }) => ApplicationAIPhysicalCallPricingSettlement | Promise<ApplicationAIPhysicalCallPricingSettlement>;
  readonly defaultCurrency?: string;
  readonly clock?: () => Date;
}

export interface DurableAIPhysicalCallHeartbeatHandle {
  stop(): void;
}

export interface DurableAIPhysicalCallManager {
  open(
    request: ApplicationAIPhysicalCallRequest,
  ): Promise<ApplicationAIPhysicalCallOpenDecision>;
  heartbeat(
    providerCallId: string,
    leaseToken: string,
    extendMs?: number,
  ): Promise<ApplicationAIPhysicalCallRecord>;
  startHeartbeatLoop(
    record: Pick<ApplicationAIPhysicalCallRecord, 'providerCallId' | 'leaseToken'>,
    options?: {
      readonly intervalMs?: number;
      readonly extendMs?: number;
      readonly onLeaseLost?: (error: unknown) => void;
    },
  ): DurableAIPhysicalCallHeartbeatHandle;
  markDispatched(
    providerCallId: string,
    leaseToken: string,
    options?: {
      readonly providerRequestRef?: string;
      readonly providerCallRef?: string;
    },
  ): Promise<ApplicationAIPhysicalCallRecord>;
  complete(input: {
    readonly providerCallId: string;
    readonly leaseToken?: string;
    readonly output: ApplicationTanStackPhysicalCallOutput;
    readonly usage?: ApplicationTanStackPhysicalCallUsage;
    readonly providerRequestRef?: string;
    readonly settledMicrounits?: number;
    readonly currency?: string;
    readonly usageEvidenceRef?: string;
    readonly providerCostRecordRef?: string;
  }): Promise<ApplicationAIPhysicalCallRecord>;
  terminate(input: {
    readonly providerCallId: string;
    readonly leaseToken?: string;
    readonly outcome: 'failed' | 'cancelled' | 'uncertain';
    readonly dispatch: 'not-issued' | 'issued';
    readonly reason: string;
    readonly usage?: ApplicationTanStackPhysicalCallUsage;
    readonly providerRequestRef?: string;
    readonly settledMicrounits?: number;
    readonly currency?: string;
  }): Promise<ApplicationAIPhysicalCallRecord>;
  reconcileUncertain(input: {
    readonly providerCallId: string;
    readonly outcome: ApplicationAIPhysicalCallTerminalState;
    readonly output?: ApplicationTanStackPhysicalCallOutput;
    readonly usage?: ApplicationTanStackPhysicalCallUsage;
    readonly reason?: string;
    readonly settledMicrounits?: number;
    readonly currency?: string;
    readonly providerRequestRef?: string;
    readonly usageEvidenceRef?: string;
  }): Promise<ApplicationAIPhysicalCallRecord>;
  reclaimOrphans(options?: {
    readonly beforeAt?: string;
    readonly limit?: number;
  }): Promise<ApplicationAIPhysicalCallStoreReclaimResult>;
  wait(
    providerCallId: string,
    options?: {
      readonly signal?: AbortSignal;
      readonly timeoutMs?: number;
      readonly pollMs?: number;
    },
  ): Promise<ApplicationAIPhysicalCallRecord>;
  assertTerminal(input: {
    readonly operationId: string;
    readonly invocationId: string;
    readonly runId: string;
  }): Promise<void>;
  getCall(providerCallId: string): Promise<ApplicationAIPhysicalCallRecord | undefined>;
  listRunCalls(input: {
    readonly operationId: string;
    readonly invocationId: string;
    readonly runId: string;
  }): Promise<readonly ApplicationAIPhysicalCallRecord[]>;
  /**
   * Produces a ready-to-wire `{ admission, sink }` pair for
   * `createApplicationTanStackPhysicalCallMiddleware(...)`, handling durable
   * reservation, lease heartbeating, join/replay, dispatch fencing, crash-safe
   * uncertainty, and idempotent budget settlement across every model call.
   */
  asTanStackControls(options?: {
    readonly principalScope?: string;
    readonly budgetScope?: string;
    readonly capability?: string;
    readonly reservedMicrounits?: number;
    readonly currency?: string;
    readonly waitTimeoutMs?: number;
    readonly metadata?: JsonObject;
  }): {
    readonly admission: ApplicationTanStackPhysicalCallAdmission;
    readonly sink: ApplicationTanStackPhysicalCallSink;
  };
}

export function applicationAIPhysicalCallRequestHashV1(
  request: Pick<
    ApplicationAIPhysicalCallRequest,
    | 'operationId'
    | 'invocationId'
    | 'runId'
    | 'phase'
    | 'conversationCheckpointHash'
    | 'logicalModel'
    | 'provider'
    | 'providerRequestHash'
  >,
): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        'archimancy.ai-physical-call/v1',
        request.operationId,
        request.invocationId,
        request.runId,
        request.phase,
        request.conversationCheckpointHash,
        request.logicalModel,
        request.provider,
        request.providerRequestHash,
      ]),
    )
    .digest('hex');
}

export function applicationPostgresAIPhysicalCallsSchemaStatements(schema?: string): readonly string[] {
  const table = qualifiedTable(schema, 'archimancy_ai_physical_calls');
  const idxPrefix = schema ? `${schema}_` : '';
  return [
    `CREATE TABLE IF NOT EXISTS ${table} (
  provider_call_id text PRIMARY KEY,
  operation_id text NOT NULL,
  invocation_id text NOT NULL,
  run_id text NOT NULL,
  ordinal integer NOT NULL CHECK (ordinal >= 1),
  phase text NOT NULL,
  conversation_checkpoint_hash text NOT NULL,
  logical_model text NOT NULL,
  provider text NOT NULL,
  provider_request_hash text NOT NULL,
  canonical_request_hash text NOT NULL,
  capability text NOT NULL,
  state text NOT NULL CHECK (state IN ('reserved', 'dispatched', 'completed', 'failed', 'cancelled', 'uncertain')),
  lease_owner text NOT NULL,
  lease_token text NOT NULL,
  lease_expires_at timestamptz NOT NULL,
  heartbeat_at timestamptz,
  principal_scope text,
  budget_scope text,
  reservation_id text,
  reservation_ref text,
  budget_lease_token text,
  reserved_microunits bigint,
  settled_microunits bigint,
  currency text,
  provider_call_ref text,
  provider_request_ref text,
  usage_evidence_ref text,
  provider_cost_record_ref text,
  reconciliation_ref text,
  retained_output jsonb,
  usage jsonb,
  terminal_reason text,
  metadata jsonb,
  reserved_at timestamptz NOT NULL,
  dispatched_at timestamptz,
  uncertain_at timestamptz,
  completed_at timestamptz,
  updated_at timestamptz NOT NULL,
  UNIQUE (operation_id, invocation_id, run_id, ordinal)
)`,
    `CREATE INDEX IF NOT EXISTS ${idxPrefix}archimancy_ai_physical_calls_run_idx
  ON ${table} (operation_id, invocation_id, run_id, ordinal)`,
    `CREATE INDEX IF NOT EXISTS ${idxPrefix}archimancy_ai_physical_calls_lease_idx
  ON ${table} (state, lease_expires_at)`,
  ];
}

export function applicationPostgresAIPhysicalCallsSchemaSql(schema?: string): string {
  return `${applicationPostgresAIPhysicalCallsSchemaStatements(schema).join(';\n')};`;
}

/**
 * Deterministic in-memory durable physical-call store with exact parity to the
 * PostgreSQL store (monotonic ordinals, lease fencing, and crash reclamation).
 */
export function createInMemoryApplicationAIPhysicalCallStore(): ApplicationAIPhysicalCallStore {
  const byCallId = new Map<string, ApplicationAIPhysicalCallRecord>();
  const ordinalByRun = new Map<string, number>();

  const runKey = (operationId: string, invocationId: string, runId: string) =>
    `${operationId}\u0000${invocationId}\u0000${runId}`;

  return {
    async getCall(providerCallId) {
      const record = byCallId.get(requireNonEmpty(providerCallId, 'providerCallId'));
      return record ? cloneCallRecord(record) : undefined;
    },

    async listRunCalls(input) {
      return [...byCallId.values()]
        .filter(
          (record) =>
            record.operationId === input.operationId
            && record.invocationId === input.invocationId
            && record.runId === input.runId,
        )
        .sort((left, right) => left.ordinal - right.ordinal)
        .map(cloneCallRecord);
    },

    async reserveOrLoad(input) {
      const nowMs = Date.parse(input.now);
      const existing = byCallId.get(input.request.providerCallId);
      if (existing) {
        if (existing.canonicalRequestHash !== input.request.canonicalRequestHash) {
          throw new ApplicationAIPhysicalCallConflictError({
            code: 'PHYSICAL_CALL_REQUEST_CONFLICT',
            message: `Physical call ${existing.providerCallId} already exists with a different canonical request hash.`,
            providerCallId: existing.providerCallId,
          });
        }
        const expired = Date.parse(existing.leaseExpiresAt) <= nowMs;
        if (existing.state === 'dispatched' && expired) {
          const uncertain: ApplicationAIPhysicalCallRecord = {
            ...existing,
            state: 'uncertain',
            terminalReason: existing.terminalReason ?? 'lease-expired-after-dispatch',
            uncertainAt: input.now,
            updatedAt: input.now,
          };
          byCallId.set(uncertain.providerCallId, uncertain);
          return { kind: 'existing', record: cloneCallRecord(uncertain) };
        }
        if (existing.state === 'reserved' && expired) {
          const supersededReservation = existing.reservationId
            ? {
                reservationId: existing.reservationId,
                currency: existing.currency ?? 'USD',
                ...(existing.providerCallRef !== undefined
                  ? { providerCallRef: existing.providerCallRef }
                  : {}),
              }
            : undefined;
          const reclaimed: ApplicationAIPhysicalCallRecord = {
            ...existing,
            state: 'reserved',
            leaseOwner: input.leaseOwner,
            leaseToken: input.leaseToken,
            leaseExpiresAt: input.leaseExpiresAt,
            ...(input.budgetBinding
              ? {
                  reservationId: input.budgetBinding.reservationId,
                  reservationRef: input.budgetBinding.reservationRef,
                  budgetLeaseToken: input.budgetBinding.budgetLeaseToken,
                  reservedMicrounits: input.budgetBinding.reservedMicrounits,
                  currency: input.budgetBinding.currency,
                  ...(input.budgetBinding.providerCallRef !== undefined
                    ? { providerCallRef: input.budgetBinding.providerCallRef }
                    : {}),
                }
              : {}),
            updatedAt: input.now,
          };
          byCallId.set(reclaimed.providerCallId, reclaimed);
          return {
            kind: 'reclaimed-reserved',
            record: cloneCallRecord(reclaimed),
            ...(supersededReservation !== undefined ? { supersededReservation } : {}),
          };
        }
        return { kind: 'existing', record: cloneCallRecord(existing) };
      }

      const key = runKey(
        input.request.operationId,
        input.request.invocationId,
        input.request.runId,
      );
      const ordinal = (ordinalByRun.get(key) ?? 0) + 1;
      ordinalByRun.set(key, ordinal);
      const created: ApplicationAIPhysicalCallRecord = {
        providerCallId: input.request.providerCallId,
        operationId: input.request.operationId,
        invocationId: input.request.invocationId,
        runId: input.request.runId,
        ordinal,
        phase: input.request.phase,
        conversationCheckpointHash: input.request.conversationCheckpointHash,
        logicalModel: input.request.logicalModel,
        provider: input.request.provider,
        providerRequestHash: input.request.providerRequestHash,
        canonicalRequestHash: input.request.canonicalRequestHash,
        capability: input.request.capability,
        state: 'reserved',
        leaseOwner: input.leaseOwner,
        leaseToken: input.leaseToken,
        leaseExpiresAt: input.leaseExpiresAt,
        ...(input.request.principalScope !== undefined
          ? { principalScope: input.request.principalScope }
          : {}),
        ...(input.request.budgetScope !== undefined
          ? { budgetScope: input.request.budgetScope }
          : {}),
        ...(input.budgetBinding
          ? {
              reservationId: input.budgetBinding.reservationId,
              reservationRef: input.budgetBinding.reservationRef,
              budgetLeaseToken: input.budgetBinding.budgetLeaseToken,
              reservedMicrounits: input.budgetBinding.reservedMicrounits,
              currency: input.budgetBinding.currency,
              ...(input.budgetBinding.providerCallRef !== undefined
                ? { providerCallRef: input.budgetBinding.providerCallRef }
                : {}),
            }
          : {
              ...(input.request.reservedMicrounits !== undefined
                ? { reservedMicrounits: input.request.reservedMicrounits }
                : {}),
              ...(input.request.currency !== undefined
                ? { currency: input.request.currency }
                : {}),
            }),
        ...(input.request.metadata !== undefined
          ? { metadata: structuredClone(input.request.metadata) }
          : {}),
        reservedAt: input.now,
        updatedAt: input.now,
      };
      byCallId.set(created.providerCallId, created);
      return { kind: 'created', record: cloneCallRecord(created) };
    },

    async heartbeat(input) {
      const existing = byCallId.get(input.providerCallId);
      if (!existing) {
        throw new ApplicationAIPhysicalCallLeaseError({
          code: 'CALL_NOT_FOUND',
          message: `Physical call ${input.providerCallId} was not found.`,
          providerCallId: input.providerCallId,
        });
      }
      if (existing.state !== 'reserved' && existing.state !== 'dispatched') {
        throw new ApplicationAIPhysicalCallLeaseError({
          code: 'CALL_NOT_ACTIVE',
          message: `Physical call ${input.providerCallId} is ${existing.state}, not active.`,
          providerCallId: input.providerCallId,
        });
      }
      if (existing.leaseToken !== input.leaseToken) {
        throw new ApplicationAIPhysicalCallLeaseError({
          code: 'LEASE_TOKEN_MISMATCH',
          message: `Physical call ${input.providerCallId} lease token does not match.`,
          providerCallId: input.providerCallId,
        });
      }
      if (Date.parse(existing.leaseExpiresAt) <= Date.parse(input.now)) {
        throw new ApplicationAIPhysicalCallLeaseError({
          code: 'LEASE_EXPIRED',
          message: `Physical call ${input.providerCallId} lease expired at ${existing.leaseExpiresAt}.`,
          providerCallId: input.providerCallId,
        });
      }
      const next: ApplicationAIPhysicalCallRecord = {
        ...existing,
        leaseExpiresAt: input.leaseExpiresAt,
        heartbeatAt: input.now,
        updatedAt: input.now,
      };
      byCallId.set(next.providerCallId, next);
      return cloneCallRecord(next);
    },

    async markDispatched(input) {
      const existing = byCallId.get(input.providerCallId);
      if (!existing) {
        throw new ApplicationAIPhysicalCallLeaseError({
          code: 'CALL_NOT_FOUND',
          message: `Physical call ${input.providerCallId} was not found.`,
          providerCallId: input.providerCallId,
        });
      }
      if (existing.state === 'dispatched' && existing.leaseToken === input.leaseToken) {
        return cloneCallRecord(existing);
      }
      if (existing.state !== 'reserved') {
        throw new ApplicationAIPhysicalCallLeaseError({
          code: 'CALL_NOT_ACTIVE',
          message: `Physical call ${input.providerCallId} cannot transition from ${existing.state} to dispatched.`,
          providerCallId: input.providerCallId,
        });
      }
      if (existing.leaseToken !== input.leaseToken) {
        throw new ApplicationAIPhysicalCallLeaseError({
          code: 'LEASE_TOKEN_MISMATCH',
          message: `Physical call ${input.providerCallId} lease token does not match.`,
          providerCallId: input.providerCallId,
        });
      }
      if (Date.parse(existing.leaseExpiresAt) <= Date.parse(input.now)) {
        throw new ApplicationAIPhysicalCallLeaseError({
          code: 'LEASE_EXPIRED',
          message: `Physical call ${input.providerCallId} lease expired before dispatch.`,
          providerCallId: input.providerCallId,
        });
      }
      const next: ApplicationAIPhysicalCallRecord = {
        ...existing,
        state: 'dispatched',
        dispatchedAt: input.now,
        updatedAt: input.now,
        ...(input.providerRequestRef !== undefined
          ? { providerRequestRef: input.providerRequestRef }
          : {}),
        ...(input.providerCallRef !== undefined
          ? { providerCallRef: input.providerCallRef }
          : {}),
      };
      byCallId.set(next.providerCallId, next);
      return cloneCallRecord(next);
    },

    async complete(input) {
      const existing = byCallId.get(input.providerCallId);
      if (!existing) {
        throw new ApplicationAIPhysicalCallLeaseError({
          code: 'CALL_NOT_FOUND',
          message: `Physical call ${input.providerCallId} was not found.`,
          providerCallId: input.providerCallId,
        });
      }
      if (existing.state === 'completed') {
        return cloneCallRecord(existing);
      }
      const allowed = existing.state === 'reserved'
        || existing.state === 'dispatched'
        || (input.allowFromUncertain === true && existing.state === 'uncertain');
      if (!allowed) {
        throw new ApplicationAIPhysicalCallConflictError({
          code: 'PHYSICAL_CALL_STATE_CONFLICT',
          message: `Physical call ${input.providerCallId} cannot complete from state ${existing.state}.`,
          providerCallId: input.providerCallId,
        });
      }
      if (
        input.leaseToken !== undefined
        && existing.state !== 'uncertain'
        && existing.leaseToken !== input.leaseToken
      ) {
        throw new ApplicationAIPhysicalCallLeaseError({
          code: 'LEASE_TOKEN_MISMATCH',
          message: `Physical call ${input.providerCallId} lease token does not match.`,
          providerCallId: input.providerCallId,
        });
      }
      const next: ApplicationAIPhysicalCallRecord = {
        ...existing,
        state: 'completed',
        retainedOutput: structuredClone(input.output),
        ...(input.usage !== undefined ? { usage: structuredClone(input.usage) } : {}),
        ...(input.settledMicrounits !== undefined
          ? { settledMicrounits: input.settledMicrounits }
          : {}),
        ...(input.currency !== undefined ? { currency: input.currency } : {}),
        ...(input.providerRequestRef !== undefined
          ? { providerRequestRef: input.providerRequestRef }
          : {}),
        ...(input.usageEvidenceRef !== undefined
          ? { usageEvidenceRef: input.usageEvidenceRef }
          : {}),
        ...(input.providerCostRecordRef !== undefined
          ? { providerCostRecordRef: input.providerCostRecordRef }
          : {}),
        completedAt: input.now,
        updatedAt: input.now,
      };
      byCallId.set(next.providerCallId, next);
      return cloneCallRecord(next);
    },

    async terminate(input) {
      const existing = byCallId.get(input.providerCallId);
      if (!existing) {
        throw new ApplicationAIPhysicalCallLeaseError({
          code: 'CALL_NOT_FOUND',
          message: `Physical call ${input.providerCallId} was not found.`,
          providerCallId: input.providerCallId,
        });
      }
      if (existing.state === input.state) {
        return cloneCallRecord(existing);
      }
      const allowed = existing.state === 'reserved'
        || existing.state === 'dispatched'
        || (input.allowFromUncertain === true && existing.state === 'uncertain' && input.state !== 'uncertain');
      if (!allowed) {
        throw new ApplicationAIPhysicalCallConflictError({
          code: 'PHYSICAL_CALL_STATE_CONFLICT',
          message: `Physical call ${input.providerCallId} cannot transition from ${existing.state} to ${input.state}.`,
          providerCallId: input.providerCallId,
        });
      }
      if (
        input.leaseToken !== undefined
        && existing.state !== 'uncertain'
        && existing.leaseToken !== input.leaseToken
      ) {
        throw new ApplicationAIPhysicalCallLeaseError({
          code: 'LEASE_TOKEN_MISMATCH',
          message: `Physical call ${input.providerCallId} lease token does not match.`,
          providerCallId: input.providerCallId,
        });
      }
      const next: ApplicationAIPhysicalCallRecord = {
        ...existing,
        state: input.state,
        terminalReason: input.reason,
        ...(input.usage !== undefined ? { usage: structuredClone(input.usage) } : {}),
        ...(input.settledMicrounits !== undefined
          ? { settledMicrounits: input.settledMicrounits }
          : {}),
        ...(input.currency !== undefined ? { currency: input.currency } : {}),
        ...(input.providerRequestRef !== undefined
          ? { providerRequestRef: input.providerRequestRef }
          : {}),
        ...(input.usageEvidenceRef !== undefined
          ? { usageEvidenceRef: input.usageEvidenceRef }
          : {}),
        ...(input.providerCostRecordRef !== undefined
          ? { providerCostRecordRef: input.providerCostRecordRef }
          : {}),
        ...(input.reconciliationRef !== undefined
          ? { reconciliationRef: input.reconciliationRef }
          : {}),
        ...(input.state === 'uncertain' ? { uncertainAt: input.now } : { completedAt: input.now }),
        updatedAt: input.now,
      };
      byCallId.set(next.providerCallId, next);
      return cloneCallRecord(next);
    },

    async reclaimExpired(input) {
      const cutoffMs = Date.parse(input.beforeAt);
      const cancelledBeforeDispatch: ApplicationAIPhysicalCallRecord[] = [];
      const markedUncertainAfterDispatch: ApplicationAIPhysicalCallRecord[] = [];
      let processed = 0;
      for (const record of byCallId.values()) {
        if (processed >= input.limit) break;
        if (record.state !== 'reserved' && record.state !== 'dispatched') continue;
        if (Date.parse(record.leaseExpiresAt) > cutoffMs) continue;
        processed += 1;
        if (record.state === 'reserved') {
          const next: ApplicationAIPhysicalCallRecord = {
            ...record,
            state: 'cancelled',
            terminalReason: record.terminalReason ?? 'lease-expired-before-dispatch',
            completedAt: input.beforeAt,
            updatedAt: input.beforeAt,
          };
          byCallId.set(next.providerCallId, next);
          cancelledBeforeDispatch.push(cloneCallRecord(next));
        } else {
          const next: ApplicationAIPhysicalCallRecord = {
            ...record,
            state: 'uncertain',
            terminalReason: record.terminalReason ?? 'lease-expired-after-dispatch',
            uncertainAt: input.beforeAt,
            updatedAt: input.beforeAt,
          };
          byCallId.set(next.providerCallId, next);
          markedUncertainAfterDispatch.push(cloneCallRecord(next));
        }
      }
      return { cancelledBeforeDispatch, markedUncertainAfterDispatch };
    },
  };
}

/**
 * PostgreSQL-backed durable physical-call reservation store over
 * `archimancy_ai_physical_calls`. Skips DDL automatically under least-privilege
 * roles once migrated (`postgresFrameworkTablesPresent`), and serializes
 * per-run ordinal allocation and lease state transitions with PostgreSQL
 * transaction advisory locks.
 */
export function createPostgresApplicationAIPhysicalCallStore(
  options: PostgresApplicationAIPhysicalCallStoreOptions,
): ApplicationAIPhysicalCallStore & { readonly prepare: () => Promise<void> } {
  const schema = options.schema ?? 'public';
  const table = qualifiedTable(schema, 'archimancy_ai_physical_calls');
  let prepared: Promise<void> | undefined;

  const prepare = () => {
    prepared ??= preparePhysicalCallStore(options.sql, table, schema).catch((error) => {
      prepared = undefined;
      throw error;
    });
    return prepared;
  };

  return {
    prepare,

    async getCall(providerCallId) {
      await prepare();
      const rows = await options.sql.unsafe(
        `SELECT * FROM ${table} WHERE provider_call_id = $1 LIMIT 1`,
        [requireNonEmpty(providerCallId, 'providerCallId')],
      );
      return rows[0] ? decodeCallRow(rows[0]) : undefined;
    },

    async listRunCalls(input) {
      await prepare();
      const rows = await options.sql.unsafe(
        `SELECT * FROM ${table}
         WHERE operation_id = $1 AND invocation_id = $2 AND run_id = $3
         ORDER BY ordinal ASC`,
        [input.operationId, input.invocationId, input.runId],
      );
      return rows.map(decodeCallRow);
    },

    async reserveOrLoad(input) {
      await prepare();
      const nowMs = Date.parse(input.now);
      return options.sql.begin(async (tx) => {
        await lockRun(tx, input.request.operationId, input.request.invocationId, input.request.runId);
        await lockCall(tx, input.request.providerCallId);
        const existingRows = await tx.unsafe(
          `SELECT * FROM ${table} WHERE provider_call_id = $1 LIMIT 1 FOR UPDATE`,
          [input.request.providerCallId],
        );
        if (existingRows[0]) {
          const existing = decodeCallRow(existingRows[0]);
          if (existing.canonicalRequestHash !== input.request.canonicalRequestHash) {
            throw new ApplicationAIPhysicalCallConflictError({
              code: 'PHYSICAL_CALL_REQUEST_CONFLICT',
              message: `Physical call ${existing.providerCallId} already exists with a different canonical request hash.`,
              providerCallId: existing.providerCallId,
            });
          }
          const expired = Date.parse(existing.leaseExpiresAt) <= nowMs;
          if (existing.state === 'dispatched' && expired) {
            const updated = await tx.unsafe(
              `UPDATE ${table}
               SET state = 'uncertain',
                   terminal_reason = COALESCE(terminal_reason, 'lease-expired-after-dispatch'),
                   uncertain_at = $2::timestamptz,
                   updated_at = $2::timestamptz
               WHERE provider_call_id = $1 AND state = 'dispatched'
               RETURNING *`,
              [existing.providerCallId, input.now],
            );
            return {
              kind: 'existing' as const,
              record: updated[0] ? decodeCallRow(updated[0]) : existing,
            };
          }
          if (existing.state === 'reserved' && expired) {
            const supersededReservation = existing.reservationId
              ? {
                  reservationId: existing.reservationId,
                  currency: existing.currency ?? 'USD',
                  ...(existing.providerCallRef !== undefined
                    ? { providerCallRef: existing.providerCallRef }
                    : {}),
                }
              : undefined;
            const updated = await tx.unsafe(
              `UPDATE ${table}
               SET lease_owner = $2,
                   lease_token = $3,
                   lease_expires_at = $4::timestamptz,
                   reservation_id = COALESCE($5, reservation_id),
                   reservation_ref = COALESCE($6, reservation_ref),
                   budget_lease_token = COALESCE($7, budget_lease_token),
                   reserved_microunits = COALESCE($8, reserved_microunits),
                   currency = COALESCE($9, currency),
                   provider_call_ref = COALESCE($10, provider_call_ref),
                   updated_at = $11::timestamptz
               WHERE provider_call_id = $1 AND state = 'reserved'
               RETURNING *`,
              [
                existing.providerCallId,
                input.leaseOwner,
                input.leaseToken,
                input.leaseExpiresAt,
                input.budgetBinding?.reservationId ?? null,
                input.budgetBinding?.reservationRef ?? null,
                input.budgetBinding?.budgetLeaseToken ?? null,
                input.budgetBinding?.reservedMicrounits ?? null,
                input.budgetBinding?.currency ?? null,
                input.budgetBinding?.providerCallRef ?? null,
                input.now,
              ],
            );
            return {
              kind: 'reclaimed-reserved' as const,
              record: updated[0] ? decodeCallRow(updated[0]) : existing,
              ...(supersededReservation !== undefined ? { supersededReservation } : {}),
            };
          }
          return { kind: 'existing' as const, record: existing };
        }

        const ordinalRows = await tx.unsafe(
          `SELECT COALESCE(MAX(ordinal), 0)::integer AS max_ordinal
           FROM ${table}
           WHERE operation_id = $1 AND invocation_id = $2 AND run_id = $3`,
          [input.request.operationId, input.request.invocationId, input.request.runId],
        );
        const ordinal = Number(ordinalRows[0]?.max_ordinal ?? 0) + 1;
        const inserted = await tx.unsafe(
          `INSERT INTO ${table} (
            provider_call_id, operation_id, invocation_id, run_id, ordinal,
            phase, conversation_checkpoint_hash, logical_model, provider,
            provider_request_hash, canonical_request_hash, capability,
            state, lease_owner, lease_token, lease_expires_at,
            principal_scope, budget_scope, reservation_id, reservation_ref,
            budget_lease_token, reserved_microunits, currency, provider_call_ref,
            metadata, reserved_at, updated_at
          ) VALUES (
            $1, $2, $3, $4, $5,
            $6, $7, $8, $9,
            $10, $11, $12,
            'reserved', $13, $14, $15::timestamptz,
            $16, $17, $18, $19,
            $20, $21, $22, $23,
            $24::jsonb, $25::timestamptz, $25::timestamptz
          ) RETURNING *`,
          [
            input.request.providerCallId,
            input.request.operationId,
            input.request.invocationId,
            input.request.runId,
            ordinal,
            input.request.phase,
            input.request.conversationCheckpointHash,
            input.request.logicalModel,
            input.request.provider,
            input.request.providerRequestHash,
            input.request.canonicalRequestHash,
            input.request.capability,
            input.leaseOwner,
            input.leaseToken,
            input.leaseExpiresAt,
            input.request.principalScope ?? null,
            input.request.budgetScope ?? null,
            input.budgetBinding?.reservationId ?? null,
            input.budgetBinding?.reservationRef ?? null,
            input.budgetBinding?.budgetLeaseToken ?? null,
            input.budgetBinding?.reservedMicrounits ?? input.request.reservedMicrounits ?? null,
            input.budgetBinding?.currency ?? input.request.currency ?? null,
            input.budgetBinding?.providerCallRef ?? null,
            input.request.metadata !== undefined ? JSON.stringify(input.request.metadata) : null,
            input.now,
          ],
        );
        const row = inserted[0];
        if (!row) {
          throw new Error(`Physical call ${input.request.providerCallId} was not returned after insert.`);
        }
        return { kind: 'created' as const, record: decodeCallRow(row) };
      });
    },

    async heartbeat(input) {
      await prepare();
      return options.sql.begin(async (tx) => {
        await lockCall(tx, input.providerCallId);
        const rows = await tx.unsafe(
          `SELECT * FROM ${table} WHERE provider_call_id = $1 LIMIT 1 FOR UPDATE`,
          [input.providerCallId],
        );
        if (!rows[0]) {
          throw new ApplicationAIPhysicalCallLeaseError({
            code: 'CALL_NOT_FOUND',
            message: `Physical call ${input.providerCallId} was not found.`,
            providerCallId: input.providerCallId,
          });
        }
        const existing = decodeCallRow(rows[0]);
        if (existing.state !== 'reserved' && existing.state !== 'dispatched') {
          throw new ApplicationAIPhysicalCallLeaseError({
            code: 'CALL_NOT_ACTIVE',
            message: `Physical call ${input.providerCallId} is ${existing.state}, not active.`,
            providerCallId: input.providerCallId,
          });
        }
        if (existing.leaseToken !== input.leaseToken) {
          throw new ApplicationAIPhysicalCallLeaseError({
            code: 'LEASE_TOKEN_MISMATCH',
            message: `Physical call ${input.providerCallId} lease token does not match.`,
            providerCallId: input.providerCallId,
          });
        }
        if (Date.parse(existing.leaseExpiresAt) <= Date.parse(input.now)) {
          throw new ApplicationAIPhysicalCallLeaseError({
            code: 'LEASE_EXPIRED',
            message: `Physical call ${input.providerCallId} lease expired at ${existing.leaseExpiresAt}.`,
            providerCallId: input.providerCallId,
          });
        }
        const updated = await tx.unsafe(
          `UPDATE ${table}
           SET lease_expires_at = $2::timestamptz,
               heartbeat_at = $3::timestamptz,
               updated_at = $3::timestamptz
           WHERE provider_call_id = $1 AND lease_token = $4
           RETURNING *`,
          [input.providerCallId, input.leaseExpiresAt, input.now, input.leaseToken],
        );
        if (!updated[0]) {
          throw new ApplicationAIPhysicalCallLeaseError({
            code: 'LEASE_TOKEN_MISMATCH',
            message: `Physical call ${input.providerCallId} lease changed concurrently.`,
            providerCallId: input.providerCallId,
          });
        }
        return decodeCallRow(updated[0]);
      });
    },

    async markDispatched(input) {
      await prepare();
      return options.sql.begin(async (tx) => {
        await lockCall(tx, input.providerCallId);
        const rows = await tx.unsafe(
          `SELECT * FROM ${table} WHERE provider_call_id = $1 LIMIT 1 FOR UPDATE`,
          [input.providerCallId],
        );
        if (!rows[0]) {
          throw new ApplicationAIPhysicalCallLeaseError({
            code: 'CALL_NOT_FOUND',
            message: `Physical call ${input.providerCallId} was not found.`,
            providerCallId: input.providerCallId,
          });
        }
        const existing = decodeCallRow(rows[0]);
        if (existing.state === 'dispatched' && existing.leaseToken === input.leaseToken) {
          return existing;
        }
        if (existing.state !== 'reserved') {
          throw new ApplicationAIPhysicalCallLeaseError({
            code: 'CALL_NOT_ACTIVE',
            message: `Physical call ${input.providerCallId} cannot transition from ${existing.state} to dispatched.`,
            providerCallId: input.providerCallId,
          });
        }
        if (existing.leaseToken !== input.leaseToken) {
          throw new ApplicationAIPhysicalCallLeaseError({
            code: 'LEASE_TOKEN_MISMATCH',
            message: `Physical call ${input.providerCallId} lease token does not match.`,
            providerCallId: input.providerCallId,
          });
        }
        if (Date.parse(existing.leaseExpiresAt) <= Date.parse(input.now)) {
          throw new ApplicationAIPhysicalCallLeaseError({
            code: 'LEASE_EXPIRED',
            message: `Physical call ${input.providerCallId} lease expired before dispatch.`,
            providerCallId: input.providerCallId,
          });
        }
        const updated = await tx.unsafe(
          `UPDATE ${table}
           SET state = 'dispatched',
               dispatched_at = $2::timestamptz,
               provider_request_ref = COALESCE($3, provider_request_ref),
               provider_call_ref = COALESCE($4, provider_call_ref),
               updated_at = $2::timestamptz
           WHERE provider_call_id = $1 AND state = 'reserved' AND lease_token = $5
           RETURNING *`,
          [
            input.providerCallId,
            input.now,
            input.providerRequestRef ?? null,
            input.providerCallRef ?? null,
            input.leaseToken,
          ],
        );
        if (!updated[0]) {
          throw new ApplicationAIPhysicalCallLeaseError({
            code: 'LEASE_TOKEN_MISMATCH',
            message: `Physical call ${input.providerCallId} changed concurrently.`,
            providerCallId: input.providerCallId,
          });
        }
        return decodeCallRow(updated[0]);
      });
    },

    async complete(input) {
      await prepare();
      return options.sql.begin(async (tx) => {
        await lockCall(tx, input.providerCallId);
        const rows = await tx.unsafe(
          `SELECT * FROM ${table} WHERE provider_call_id = $1 LIMIT 1 FOR UPDATE`,
          [input.providerCallId],
        );
        if (!rows[0]) {
          throw new ApplicationAIPhysicalCallLeaseError({
            code: 'CALL_NOT_FOUND',
            message: `Physical call ${input.providerCallId} was not found.`,
            providerCallId: input.providerCallId,
          });
        }
        const existing = decodeCallRow(rows[0]);
        if (existing.state === 'completed') return existing;
        const allowed = existing.state === 'reserved'
          || existing.state === 'dispatched'
          || (input.allowFromUncertain === true && existing.state === 'uncertain');
        if (!allowed) {
          throw new ApplicationAIPhysicalCallConflictError({
            code: 'PHYSICAL_CALL_STATE_CONFLICT',
            message: `Physical call ${input.providerCallId} cannot complete from state ${existing.state}.`,
            providerCallId: input.providerCallId,
          });
        }
        if (
          input.leaseToken !== undefined
          && existing.state !== 'uncertain'
          && existing.leaseToken !== input.leaseToken
        ) {
          throw new ApplicationAIPhysicalCallLeaseError({
            code: 'LEASE_TOKEN_MISMATCH',
            message: `Physical call ${input.providerCallId} lease token does not match.`,
            providerCallId: input.providerCallId,
          });
        }
        const updated = await tx.unsafe(
          `UPDATE ${table}
           SET state = 'completed',
               retained_output = $2::jsonb,
               usage = COALESCE($3::jsonb, usage),
               settled_microunits = COALESCE($4, settled_microunits),
               currency = COALESCE($5, currency),
               provider_request_ref = COALESCE($6, provider_request_ref),
               usage_evidence_ref = COALESCE($7, usage_evidence_ref),
               provider_cost_record_ref = COALESCE($8, provider_cost_record_ref),
               completed_at = $9::timestamptz,
               updated_at = $9::timestamptz
           WHERE provider_call_id = $1
           RETURNING *`,
          [
            input.providerCallId,
            JSON.stringify(input.output),
            input.usage !== undefined ? JSON.stringify(input.usage) : null,
            input.settledMicrounits ?? null,
            input.currency ?? null,
            input.providerRequestRef ?? null,
            input.usageEvidenceRef ?? null,
            input.providerCostRecordRef ?? null,
            input.now,
          ],
        );
        if (!updated[0]) {
          throw new Error(`Physical call ${input.providerCallId} failed to persist completion.`);
        }
        return decodeCallRow(updated[0]);
      });
    },

    async terminate(input) {
      await prepare();
      return options.sql.begin(async (tx) => {
        await lockCall(tx, input.providerCallId);
        const rows = await tx.unsafe(
          `SELECT * FROM ${table} WHERE provider_call_id = $1 LIMIT 1 FOR UPDATE`,
          [input.providerCallId],
        );
        if (!rows[0]) {
          throw new ApplicationAIPhysicalCallLeaseError({
            code: 'CALL_NOT_FOUND',
            message: `Physical call ${input.providerCallId} was not found.`,
            providerCallId: input.providerCallId,
          });
        }
        const existing = decodeCallRow(rows[0]);
        if (existing.state === input.state) return existing;
        const allowed = existing.state === 'reserved'
          || existing.state === 'dispatched'
          || (input.allowFromUncertain === true && existing.state === 'uncertain' && input.state !== 'uncertain');
        if (!allowed) {
          throw new ApplicationAIPhysicalCallConflictError({
            code: 'PHYSICAL_CALL_STATE_CONFLICT',
            message: `Physical call ${input.providerCallId} cannot transition from ${existing.state} to ${input.state}.`,
            providerCallId: input.providerCallId,
          });
        }
        if (
          input.leaseToken !== undefined
          && existing.state !== 'uncertain'
          && existing.leaseToken !== input.leaseToken
        ) {
          throw new ApplicationAIPhysicalCallLeaseError({
            code: 'LEASE_TOKEN_MISMATCH',
            message: `Physical call ${input.providerCallId} lease token does not match.`,
            providerCallId: input.providerCallId,
          });
        }
        const updated = await tx.unsafe(
          `UPDATE ${table}
           SET state = $2,
               terminal_reason = $3,
               usage = COALESCE($4::jsonb, usage),
               settled_microunits = COALESCE($5, settled_microunits),
               currency = COALESCE($6, currency),
               provider_request_ref = COALESCE($7, provider_request_ref),
               usage_evidence_ref = COALESCE($8, usage_evidence_ref),
               provider_cost_record_ref = COALESCE($9, provider_cost_record_ref),
               reconciliation_ref = COALESCE($10, reconciliation_ref),
               uncertain_at = CASE WHEN $2 = 'uncertain' THEN $11::timestamptz ELSE uncertain_at END,
               completed_at = CASE WHEN $2 <> 'uncertain' THEN $11::timestamptz ELSE completed_at END,
               updated_at = $11::timestamptz
           WHERE provider_call_id = $1
           RETURNING *`,
          [
            input.providerCallId,
            input.state,
            input.reason,
            input.usage !== undefined ? JSON.stringify(input.usage) : null,
            input.settledMicrounits ?? null,
            input.currency ?? null,
            input.providerRequestRef ?? null,
            input.usageEvidenceRef ?? null,
            input.providerCostRecordRef ?? null,
            input.reconciliationRef ?? null,
            input.now,
          ],
        );
        if (!updated[0]) {
          throw new Error(`Physical call ${input.providerCallId} failed to persist termination.`);
        }
        return decodeCallRow(updated[0]);
      });
    },

    async reclaimExpired(input) {
      await prepare();
      return options.sql.begin(async (tx) => {
        const candidates = await tx.unsafe(
          `SELECT * FROM ${table}
           WHERE state IN ('reserved', 'dispatched')
             AND lease_expires_at <= $1::timestamptz
           ORDER BY lease_expires_at ASC, provider_call_id ASC
           LIMIT $2
           FOR UPDATE SKIP LOCKED`,
          [input.beforeAt, input.limit],
        );
        const cancelledBeforeDispatch: ApplicationAIPhysicalCallRecord[] = [];
        const markedUncertainAfterDispatch: ApplicationAIPhysicalCallRecord[] = [];
        for (const row of candidates) {
          const record = decodeCallRow(row);
          if (record.state === 'reserved') {
            const updated = await tx.unsafe(
              `UPDATE ${table}
               SET state = 'cancelled',
                   terminal_reason = COALESCE(terminal_reason, 'lease-expired-before-dispatch'),
                   completed_at = $2::timestamptz,
                   updated_at = $2::timestamptz
               WHERE provider_call_id = $1 AND state = 'reserved'
               RETURNING *`,
              [record.providerCallId, input.beforeAt],
            );
            if (updated[0]) cancelledBeforeDispatch.push(decodeCallRow(updated[0]));
          } else {
            const updated = await tx.unsafe(
              `UPDATE ${table}
               SET state = 'uncertain',
                   terminal_reason = COALESCE(terminal_reason, 'lease-expired-after-dispatch'),
                   uncertain_at = $2::timestamptz,
                   updated_at = $2::timestamptz
               WHERE provider_call_id = $1 AND state = 'dispatched'
               RETURNING *`,
              [record.providerCallId, input.beforeAt],
            );
            if (updated[0]) markedUncertainAfterDispatch.push(decodeCallRow(updated[0]));
          }
        }
        return { cancelledBeforeDispatch, markedUncertainAfterDispatch };
      });
    },
  };
}

/**
 * Coordinates durable AI physical-call reservation, lease renewal, dispatch
 * fencing, crash-safe uncertainty reclamation, and idempotent budget
 * settlement.
 */
export function createDurableAIPhysicalCallManager(
  options: DurableAIPhysicalCallManagerOptions,
): DurableAIPhysicalCallManager {
  const leaseOwner = requireNonEmpty(options.leaseOwner, 'leaseOwner');
  const leaseDurationMs = options.leaseDurationMs ?? 30_000;
  const heartbeatIntervalMs = options.heartbeatIntervalMs ?? Math.max(1_000, Math.floor(leaseDurationMs / 3));
  const defaultCurrency = options.defaultCurrency ?? 'USD';
  const clock = options.clock ?? (() => new Date());
  if (!Number.isSafeInteger(leaseDurationMs) || leaseDurationMs < 100) {
    throw new RangeError('AI physical-call leaseDurationMs must be an integer >= 100.');
  }
  const waiters = new Map<string, Set<(record: ApplicationAIPhysicalCallRecord) => void>>();

  function notifyWaiters(record: ApplicationAIPhysicalCallRecord): void {
    const callbacks = waiters.get(record.providerCallId);
    if (!callbacks || callbacks.size === 0) return;
    waiters.delete(record.providerCallId);
    for (const notify of callbacks) notify(record);
  }

  function nowIso(): string {
    return clock().toISOString();
  }

  async function resolveEstimate(
    request: ApplicationAIPhysicalCallRequest,
  ): Promise<ApplicationAIPhysicalCallPricingEstimate> {
    if (options.estimateBudget) {
      return options.estimateBudget(request);
    }
    return {
      reservedMicrounits: request.reservedMicrounits ?? 0,
      currency: request.currency ?? defaultCurrency,
    };
  }

  async function resolveSettlement(input: {
    readonly record: ApplicationAIPhysicalCallRecord;
    readonly outcome: ApplicationAIPhysicalCallTerminalState;
    readonly usage?: ApplicationTanStackPhysicalCallUsage;
    readonly explicitMicrounits?: number;
    readonly explicitCurrency?: string;
  }): Promise<ApplicationAIPhysicalCallPricingSettlement> {
    if (input.explicitMicrounits !== undefined) {
      return {
        settledMicrounits: input.explicitMicrounits,
        currency: input.explicitCurrency ?? input.record.currency ?? defaultCurrency,
      };
    }
    if (options.settleBudget) {
      return options.settleBudget({
        record: input.record,
        outcome: input.outcome,
        ...(input.usage !== undefined ? { usage: input.usage } : {}),
      });
    }
    return {
      settledMicrounits: input.usage?.costMicrounits ?? 0,
      currency: input.explicitCurrency ?? input.usage?.currency ?? input.record.currency ?? defaultCurrency,
    };
  }

  const manager: DurableAIPhysicalCallManager = {
    async open(request) {
      const now = nowIso();
      const canonicalRequestHash = request.canonicalRequestHash
        ?? applicationAIPhysicalCallRequestHashV1(request);
      const capability = request.capability ?? `ai:${request.phase}`;

      // Fast-path read before reserving budget so replays / live joins / uncertain calls never touch the budget pool.
      const preExisting = await options.store.getCall(request.providerCallId);
      if (preExisting) {
        if (preExisting.canonicalRequestHash !== canonicalRequestHash) {
          throw new ApplicationAIPhysicalCallConflictError({
            code: 'PHYSICAL_CALL_REQUEST_CONFLICT',
            message: `Physical call ${preExisting.providerCallId} already exists with a different canonical request hash.`,
            providerCallId: preExisting.providerCallId,
          });
        }
        const expired = Date.parse(preExisting.leaseExpiresAt) <= Date.parse(now);
        if (preExisting.state === 'completed') {
          return { action: 'return-retained', record: preExisting };
        }
        if (preExisting.state === 'uncertain') {
          return { action: 'escalate', record: preExisting };
        }
        if ((preExisting.state === 'reserved' || preExisting.state === 'dispatched') && !expired) {
          return { action: 'join', record: preExisting };
        }
        if (preExisting.state === 'failed' || preExisting.state === 'cancelled') {
          return { action: 'escalate', record: preExisting };
        }
        if (preExisting.state === 'dispatched' && expired) {
          const transitioned = await options.store.reserveOrLoad({
            request: {
              ...request,
              canonicalRequestHash,
              capability,
            },
            leaseOwner,
            leaseToken: randomUUID(),
            leaseExpiresAt: new Date(Date.parse(now) + leaseDurationMs).toISOString(),
            now,
          });
          const record = transitioned.record;
          if (record.state === 'uncertain' && record.reservationId && options.budget) {
            await options.budget.markUncertain({
              reservationId: record.reservationId,
              providerCallId: record.providerCallId,
              ...(record.providerCallRef !== undefined
                ? { providerCallRef: record.providerCallRef }
                : {}),
              ...(record.providerRequestRef !== undefined
                ? { providerRequestRef: record.providerRequestRef }
                : {}),
              reason: record.terminalReason ?? 'lease-expired-after-dispatch',
              at: now,
            }).catch(() => {});
          }
          return { action: 'escalate', record };
        }
        if (preExisting.state === 'reserved' && expired && preExisting.reservationId && options.budget) {
          await options.budget.release({
            reservationId: preExisting.reservationId,
            providerCallId: preExisting.providerCallId,
            ...(preExisting.providerCallRef !== undefined
              ? { providerCallRef: preExisting.providerCallRef }
              : {}),
            currency: preExisting.currency ?? defaultCurrency,
            reason: 'superseded-by-lease-reclaim',
            at: now,
          }).catch(() => {});
        }
      }

      let budgetBinding: ApplicationAIPhysicalCallStoreReserveInput['budgetBinding'];
      if (options.budget) {
        const estimate = await resolveEstimate(request);
        const reservationId = preExisting?.state === 'reserved'
          ? `res:${request.providerCallId}:reclaim:${randomUUID()}`
          : `res:${request.providerCallId}`;
        const reserved = await options.budget.reserve({
          reservationId,
          providerCallId: request.providerCallId,
          canonicalRequestHash,
          ...(request.principalScope !== undefined ? { principalScope: request.principalScope } : {}),
          ...(request.budgetScope !== undefined ? { budgetScope: request.budgetScope } : {}),
          operationRef: `operation:${request.operationId}`,
          provider: request.provider,
          capability,
          reservedMicrounits: estimate.reservedMicrounits,
          currency: estimate.currency,
          leaseOwner,
          leaseDurationMs,
          at: now,
        });
        budgetBinding = {
          reservationId: reserved.reservationId,
          reservationRef: reserved.reservationRef,
          budgetLeaseToken: reserved.leaseToken,
          reservedMicrounits: reserved.reservedMicrounits,
          currency: reserved.currency,
          ...(reserved.providerCallRef !== undefined
            ? { providerCallRef: reserved.providerCallRef }
            : {}),
        };
      }

      const leaseToken = randomUUID();
      const leaseExpiresAt = new Date(Date.parse(now) + leaseDurationMs).toISOString();
      let stored: Awaited<ReturnType<ApplicationAIPhysicalCallStore['reserveOrLoad']>>;
      try {
        stored = await options.store.reserveOrLoad({
          request: {
            ...request,
            canonicalRequestHash,
            capability,
          },
          leaseOwner,
          leaseToken,
          leaseExpiresAt,
          now,
          ...(budgetBinding !== undefined ? { budgetBinding } : {}),
        });
      } catch (error) {
        if (budgetBinding && options.budget) {
          await options.budget.release({
            reservationId: budgetBinding.reservationId,
            providerCallId: request.providerCallId,
            ...(budgetBinding.providerCallRef !== undefined
              ? { providerCallRef: budgetBinding.providerCallRef }
              : {}),
            currency: budgetBinding.currency,
            reason: 'physical-call-store-reserve-failed',
            at: nowIso(),
          }).catch(() => {});
        }
        throw error;
      }

      if (stored.kind === 'created' || stored.kind === 'reclaimed-reserved') {
        if (stored.supersededReservation && options.budget) {
          await options.budget.release({
            reservationId: stored.supersededReservation.reservationId,
            providerCallId: request.providerCallId,
            ...(stored.supersededReservation.providerCallRef !== undefined
              ? { providerCallRef: stored.supersededReservation.providerCallRef }
              : {}),
            currency: stored.supersededReservation.currency,
            reason: 'superseded-by-lease-reclaim',
            at: now,
          }).catch(() => {});
        }
        return {
          action: 'dispatch',
          record: stored.record as ApplicationAIPhysicalCallRecord & { readonly state: 'reserved' },
        };
      }

      // Existing record won a concurrent race; release our unused speculative reservation if distinct.
      if (
        budgetBinding
        && options.budget
        && stored.record.reservationId !== budgetBinding.reservationId
      ) {
        await options.budget.release({
          reservationId: budgetBinding.reservationId,
          providerCallId: request.providerCallId,
          ...(budgetBinding.providerCallRef !== undefined
            ? { providerCallRef: budgetBinding.providerCallRef }
            : {}),
          currency: budgetBinding.currency,
          reason: 'lost-open-race',
          at: nowIso(),
        }).catch(() => {});
      }

      const existing = stored.record;
      if (existing.state === 'uncertain' && existing.reservationId && options.budget) {
        await options.budget.markUncertain({
          reservationId: existing.reservationId,
          providerCallId: existing.providerCallId,
          ...(existing.providerCallRef !== undefined
            ? { providerCallRef: existing.providerCallRef }
            : {}),
          ...(existing.providerRequestRef !== undefined
            ? { providerRequestRef: existing.providerRequestRef }
            : {}),
          reason: existing.terminalReason ?? 'lease-expired-after-dispatch',
          at: now,
        }).catch(() => {});
        return { action: 'escalate', record: existing };
      }
      if (existing.state === 'completed') {
        return { action: 'return-retained', record: existing };
      }
      if (existing.state === 'reserved' || existing.state === 'dispatched') {
        return { action: 'join', record: existing };
      }
      return { action: 'escalate', record: existing };
    },

    async heartbeat(providerCallId, leaseToken, extendMs = leaseDurationMs) {
      const now = nowIso();
      const leaseExpiresAt = new Date(Date.parse(now) + extendMs).toISOString();
      const record = await options.store.heartbeat({
        providerCallId,
        leaseToken,
        leaseExpiresAt,
        now,
      });
      if (
        options.budget?.heartbeat
        && record.reservationId
        && record.budgetLeaseToken
      ) {
        await options.budget.heartbeat({
          reservationId: record.reservationId,
          leaseToken: record.budgetLeaseToken,
          extendMs,
          at: now,
        });
      }
      return record;
    },

    startHeartbeatLoop(record, loopOptions = {}) {
      const intervalMs = loopOptions.intervalMs ?? heartbeatIntervalMs;
      const extendMs = loopOptions.extendMs ?? leaseDurationMs;
      let stopped = false;
      const timer = setInterval(() => {
        if (stopped) return;
        void manager.heartbeat(record.providerCallId, record.leaseToken, extendMs).catch((error) => {
          stopped = true;
          clearInterval(timer);
          loopOptions.onLeaseLost?.(error);
        });
      }, intervalMs);
      timer.unref?.();
      return {
        stop() {
          if (stopped) return;
          stopped = true;
          clearInterval(timer);
        },
      };
    },

    async markDispatched(providerCallId, leaseToken, dispatchOptions = {}) {
      const now = nowIso();
      const record = await options.store.markDispatched({
        providerCallId,
        leaseToken,
        ...(dispatchOptions.providerRequestRef !== undefined
          ? { providerRequestRef: dispatchOptions.providerRequestRef }
          : {}),
        ...(dispatchOptions.providerCallRef !== undefined
          ? { providerCallRef: dispatchOptions.providerCallRef }
          : {}),
        now,
      });
      if (
        options.budget?.bindDispatched
        && record.reservationId
        && record.budgetLeaseToken
      ) {
        await options.budget.bindDispatched({
          reservationId: record.reservationId,
          leaseToken: record.budgetLeaseToken,
          providerCallId: record.providerCallId,
          ...(record.providerCallRef !== undefined
            ? { providerCallRef: record.providerCallRef }
            : {}),
          at: now,
        });
      }
      return record;
    },

    async complete(input) {
      const now = nowIso();
      const existing = await options.store.getCall(input.providerCallId);
      if (!existing) {
        throw new ApplicationAIPhysicalCallLeaseError({
          code: 'CALL_NOT_FOUND',
          message: `Physical call ${input.providerCallId} was not found.`,
          providerCallId: input.providerCallId,
        });
      }
      if (existing.state === 'completed') return existing;
      const settlement = await resolveSettlement({
        record: existing,
        outcome: 'completed',
        ...(input.usage !== undefined ? { usage: input.usage } : {}),
        ...(input.settledMicrounits !== undefined
          ? { explicitMicrounits: input.settledMicrounits }
          : {}),
        ...(input.currency !== undefined ? { explicitCurrency: input.currency } : {}),
      });
      let settledMicrounits = settlement.settledMicrounits;
      let providerCostRecordRef = input.providerCostRecordRef;
      if (options.budget && existing.reservationId) {
        const settled = await options.budget.settle({
          reservationId: existing.reservationId,
          providerCallId: existing.providerCallId,
          ...(existing.providerCallRef !== undefined
            ? { providerCallRef: existing.providerCallRef }
            : {}),
          ...(input.providerRequestRef !== undefined
            ? { providerRequestRef: input.providerRequestRef }
            : {}),
          outcome: 'completed',
          settledMicrounits: settlement.settledMicrounits,
          currency: settlement.currency,
          ...(input.usageEvidenceRef !== undefined
            ? { usageEvidenceRef: input.usageEvidenceRef }
            : {}),
          ...(settlement.pricingRevision !== undefined
            ? { pricingRevision: settlement.pricingRevision }
            : {}),
          ...(settlement.allocationMethod !== undefined
            ? { allocationMethod: settlement.allocationMethod }
            : {}),
          at: now,
        });
        settledMicrounits = settled.settledMicrounits;
        providerCostRecordRef ??= settled.providerCostRecordRef;
      }
      const completed = await options.store.complete({
        providerCallId: input.providerCallId,
        ...(input.leaseToken !== undefined ? { leaseToken: input.leaseToken } : {}),
        output: input.output,
        ...(input.usage !== undefined ? { usage: input.usage } : {}),
        settledMicrounits,
        currency: settlement.currency,
        ...(input.providerRequestRef !== undefined
          ? { providerRequestRef: input.providerRequestRef }
          : {}),
        ...(input.usageEvidenceRef !== undefined
          ? { usageEvidenceRef: input.usageEvidenceRef }
          : {}),
        ...(providerCostRecordRef !== undefined ? { providerCostRecordRef } : {}),
        now,
      });
      notifyWaiters(completed);
      return completed;
    },

    async terminate(input) {
      const now = nowIso();
      const existing = await options.store.getCall(input.providerCallId);
      if (!existing) {
        throw new ApplicationAIPhysicalCallLeaseError({
          code: 'CALL_NOT_FOUND',
          message: `Physical call ${input.providerCallId} was not found.`,
          providerCallId: input.providerCallId,
        });
      }
      if (existing.state === input.outcome) return existing;

      if (input.outcome === 'uncertain') {
        let reconciliationRef: string | undefined;
        if (options.budget && existing.reservationId) {
          const marked = await options.budget.markUncertain({
            reservationId: existing.reservationId,
            providerCallId: existing.providerCallId,
            ...(existing.providerCallRef !== undefined
              ? { providerCallRef: existing.providerCallRef }
              : {}),
            ...(input.providerRequestRef !== undefined
              ? { providerRequestRef: input.providerRequestRef }
              : {}),
            reason: input.reason,
            at: now,
          });
          reconciliationRef = marked.reconciliationRef;
        }
        const uncertain = await options.store.terminate({
          providerCallId: input.providerCallId,
          ...(input.leaseToken !== undefined ? { leaseToken: input.leaseToken } : {}),
          state: 'uncertain',
          reason: input.reason,
          ...(input.usage !== undefined ? { usage: input.usage } : {}),
          ...(input.providerRequestRef !== undefined
            ? { providerRequestRef: input.providerRequestRef }
            : {}),
          ...(reconciliationRef !== undefined ? { reconciliationRef } : {}),
          now,
        });
        notifyWaiters(uncertain);
        return uncertain;
      }

      let settledMicrounits: number | undefined;
      let providerCostRecordRef: string | undefined;
      const currency = input.currency ?? existing.currency ?? defaultCurrency;
      if (options.budget && existing.reservationId) {
        if (input.dispatch === 'not-issued' && input.usage === undefined && input.settledMicrounits === undefined) {
          await options.budget.release({
            reservationId: existing.reservationId,
            providerCallId: existing.providerCallId,
            ...(existing.providerCallRef !== undefined
              ? { providerCallRef: existing.providerCallRef }
              : {}),
            currency,
            reason: input.reason,
            at: now,
          });
          settledMicrounits = 0;
        } else {
          const settlement = await resolveSettlement({
            record: existing,
            outcome: input.outcome,
            ...(input.usage !== undefined ? { usage: input.usage } : {}),
            ...(input.settledMicrounits !== undefined
              ? { explicitMicrounits: input.settledMicrounits }
              : {}),
            explicitCurrency: currency,
          });
          const settled = await options.budget.settle({
            reservationId: existing.reservationId,
            providerCallId: existing.providerCallId,
            ...(existing.providerCallRef !== undefined
              ? { providerCallRef: existing.providerCallRef }
              : {}),
            ...(input.providerRequestRef !== undefined
              ? { providerRequestRef: input.providerRequestRef }
              : {}),
            outcome: input.outcome,
            settledMicrounits: settlement.settledMicrounits,
            currency: settlement.currency,
            reason: input.reason,
            at: now,
          });
          settledMicrounits = settled.settledMicrounits;
          providerCostRecordRef = settled.providerCostRecordRef;
        }
      }

      const terminal = await options.store.terminate({
        providerCallId: input.providerCallId,
        ...(input.leaseToken !== undefined ? { leaseToken: input.leaseToken } : {}),
        state: input.outcome,
        reason: input.reason,
        ...(input.usage !== undefined ? { usage: input.usage } : {}),
        ...(settledMicrounits !== undefined ? { settledMicrounits } : {}),
        currency,
        ...(input.providerRequestRef !== undefined
          ? { providerRequestRef: input.providerRequestRef }
          : {}),
        ...(providerCostRecordRef !== undefined ? { providerCostRecordRef } : {}),
        now,
      });
      notifyWaiters(terminal);
      return terminal;
    },

    async reconcileUncertain(input) {
      const now = nowIso();
      const existing = await options.store.getCall(input.providerCallId);
      if (!existing) {
        throw new ApplicationAIPhysicalCallLeaseError({
          code: 'CALL_NOT_FOUND',
          message: `Physical call ${input.providerCallId} was not found.`,
          providerCallId: input.providerCallId,
        });
      }
      if (existing.state === input.outcome) return existing;
      if (existing.state !== 'uncertain') {
        throw new ApplicationAIPhysicalCallConflictError({
          code: 'PHYSICAL_CALL_STATE_CONFLICT',
          message: `Physical call ${input.providerCallId} is ${existing.state}, not uncertain.`,
          providerCallId: input.providerCallId,
        });
      }
      const settlement = await resolveSettlement({
        record: existing,
        outcome: input.outcome,
        ...(input.usage !== undefined ? { usage: input.usage } : {}),
        ...(input.settledMicrounits !== undefined
          ? { explicitMicrounits: input.settledMicrounits }
          : {}),
        ...(input.currency !== undefined ? { explicitCurrency: input.currency } : {}),
      });
      let settledMicrounits = settlement.settledMicrounits;
      let providerCostRecordRef: string | undefined;
      if (options.budget && existing.reservationId) {
        if (input.outcome === 'cancelled' && settlement.settledMicrounits === 0) {
          await options.budget.release({
            reservationId: existing.reservationId,
            providerCallId: existing.providerCallId,
            ...(existing.providerCallRef !== undefined
              ? { providerCallRef: existing.providerCallRef }
              : {}),
            ...(existing.reconciliationRef !== undefined
              ? { reconciliationRef: existing.reconciliationRef }
              : {}),
            currency: settlement.currency,
            ...(input.reason !== undefined ? { reason: input.reason } : {}),
            at: now,
          });
        } else {
          const settled = await options.budget.settle({
            reservationId: existing.reservationId,
            providerCallId: existing.providerCallId,
            ...(existing.providerCallRef !== undefined
              ? { providerCallRef: existing.providerCallRef }
              : {}),
            ...(input.providerRequestRef !== undefined
              ? { providerRequestRef: input.providerRequestRef }
              : {}),
            outcome: input.outcome,
            settledMicrounits: settlement.settledMicrounits,
            currency: settlement.currency,
            ...(input.usageEvidenceRef !== undefined
              ? { usageEvidenceRef: input.usageEvidenceRef }
              : {}),
            ...(existing.reconciliationRef !== undefined
              ? { reconciliationRef: existing.reconciliationRef }
              : {}),
            ...(input.reason !== undefined ? { reason: input.reason } : {}),
            at: now,
          });
          settledMicrounits = settled.settledMicrounits;
          providerCostRecordRef = settled.providerCostRecordRef;
        }
      }

      if (input.outcome === 'completed') {
        if (!input.output) {
          throw new Error('Reconciling an uncertain physical call as completed requires retained output.');
        }
        const reconciled = await options.store.complete({
          providerCallId: input.providerCallId,
          allowFromUncertain: true,
          output: input.output,
          ...(input.usage !== undefined ? { usage: input.usage } : {}),
          settledMicrounits,
          currency: settlement.currency,
          ...(input.providerRequestRef !== undefined
            ? { providerRequestRef: input.providerRequestRef }
            : {}),
          ...(input.usageEvidenceRef !== undefined
            ? { usageEvidenceRef: input.usageEvidenceRef }
            : {}),
          ...(providerCostRecordRef !== undefined ? { providerCostRecordRef } : {}),
          now,
        });
        notifyWaiters(reconciled);
        return reconciled;
      }

      const reconciled = await options.store.terminate({
        providerCallId: input.providerCallId,
        allowFromUncertain: true,
        state: input.outcome,
        reason: input.reason ?? `reconciled-${input.outcome}`,
        ...(input.usage !== undefined ? { usage: input.usage } : {}),
        settledMicrounits,
        currency: settlement.currency,
        ...(input.providerRequestRef !== undefined
          ? { providerRequestRef: input.providerRequestRef }
          : {}),
        ...(input.usageEvidenceRef !== undefined
          ? { usageEvidenceRef: input.usageEvidenceRef }
          : {}),
        ...(providerCostRecordRef !== undefined ? { providerCostRecordRef } : {}),
        now,
      });
      notifyWaiters(reconciled);
      return reconciled;
    },

    async reclaimOrphans(reclaimOptions = {}) {
      const beforeAt = reclaimOptions.beforeAt ?? nowIso();
      const limit = reclaimOptions.limit ?? 200;
      const result = await options.store.reclaimExpired({ beforeAt, limit });
      if (options.budget) {
        for (const cancelled of result.cancelledBeforeDispatch) {
          if (!cancelled.reservationId) continue;
          await options.budget.release({
            reservationId: cancelled.reservationId,
            providerCallId: cancelled.providerCallId,
            ...(cancelled.providerCallRef !== undefined
              ? { providerCallRef: cancelled.providerCallRef }
              : {}),
            currency: cancelled.currency ?? defaultCurrency,
            reason: cancelled.terminalReason ?? 'lease-expired-before-dispatch',
            at: beforeAt,
          }).catch(() => {});
          notifyWaiters(cancelled);
        }
        for (const uncertain of result.markedUncertainAfterDispatch) {
          if (!uncertain.reservationId) continue;
          await options.budget.markUncertain({
            reservationId: uncertain.reservationId,
            providerCallId: uncertain.providerCallId,
            ...(uncertain.providerCallRef !== undefined
              ? { providerCallRef: uncertain.providerCallRef }
              : {}),
            ...(uncertain.providerRequestRef !== undefined
              ? { providerRequestRef: uncertain.providerRequestRef }
              : {}),
            reason: uncertain.terminalReason ?? 'lease-expired-after-dispatch',
            at: beforeAt,
          }).catch(() => {});
          notifyWaiters(uncertain);
        }
      } else {
        for (const cancelled of result.cancelledBeforeDispatch) notifyWaiters(cancelled);
        for (const uncertain of result.markedUncertainAfterDispatch) notifyWaiters(uncertain);
      }
      return result;
    },

    async wait(providerCallId, waitOptions = {}) {
      const timeoutMs = waitOptions.timeoutMs ?? 60_000;
      const pollMs = waitOptions.pollMs ?? 250;
      const deadline = Date.now() + timeoutMs;
      while (true) {
        const current = await options.store.getCall(providerCallId);
        if (!current) {
          throw new ApplicationAIPhysicalCallLeaseError({
            code: 'CALL_NOT_FOUND',
            message: `Physical call ${providerCallId} was not found.`,
            providerCallId,
          });
        }
        if (isNonActiveState(current.state)) return current;
        if (waitOptions.signal?.aborted) {
          throw new Error(`Aborted while waiting for physical call ${providerCallId}.`);
        }
        const remaining = deadline - Date.now();
        if (remaining <= 0) {
          throw new Error(`Timed out waiting for physical call ${providerCallId} to settle.`);
        }
        const nextDelay = Math.min(pollMs, remaining);
        const woke = await new Promise<ApplicationAIPhysicalCallRecord | undefined>((resolve, reject) => {
          const set = waiters.get(providerCallId) ?? new Set();
          const onNotify = (record: ApplicationAIPhysicalCallRecord) => {
            cleanup();
            resolve(record);
          };
          const onAbort = () => {
            cleanup();
            reject(new Error(`Aborted while waiting for physical call ${providerCallId}.`));
          };
          const timer = setTimeout(() => {
            cleanup();
            resolve(undefined);
          }, nextDelay);
          timer.unref?.();
          const cleanup = () => {
            clearTimeout(timer);
            set.delete(onNotify);
            if (set.size === 0) waiters.delete(providerCallId);
            waitOptions.signal?.removeEventListener('abort', onAbort);
          };
          set.add(onNotify);
          waiters.set(providerCallId, set);
          waitOptions.signal?.addEventListener('abort', onAbort, { once: true });
        });
        if (woke && isNonActiveState(woke.state)) return woke;
      }
    },

    async assertTerminal(input) {
      const calls = await options.store.listRunCalls(input);
      const nonTerminal = calls.filter(
        (call) => call.state === 'reserved' || call.state === 'dispatched' || call.state === 'uncertain',
      );
      if (nonTerminal.length > 0) {
        const summary = nonTerminal
          .map((call) => `${call.providerCallId}(${call.state})`)
          .join(', ');
        throw new ApplicationAIPhysicalCallConflictError({
          code: 'PHYSICAL_CALL_NOT_TERMINAL',
          message: `Run ${input.runId} has non-terminal physical calls: ${summary}.`,
        });
      }
    },

    getCall: (providerCallId) => options.store.getCall(providerCallId),
    listRunCalls: (input) => options.store.listRunCalls(input),

    asTanStackControls(controlOptions = {}) {
      const activeLeases = new Map<
        string,
        {
          readonly leaseToken: string;
          readonly stopHeartbeat: () => void;
          dispatched: boolean;
        }
      >();

      const stopLease = (providerCallId: string) => {
        const entry = activeLeases.get(providerCallId);
        if (!entry) return undefined;
        activeLeases.delete(providerCallId);
        entry.stopHeartbeat();
        return entry;
      };

      const admission: ApplicationTanStackPhysicalCallAdmission = {
        async admit(
          facts: ApplicationTanStackPhysicalCallFacts,
          signal?: AbortSignal,
        ): Promise<ApplicationTanStackPhysicalCallAdmissionDecision> {
          const decision = await manager.open({
            providerCallId: facts.providerCallId,
            operationId: facts.operationId,
            invocationId: facts.invocationId,
            runId: facts.runId,
            phase: facts.phase,
            conversationCheckpointHash: facts.conversationCheckpointHash,
            logicalModel: facts.logicalModel,
            provider: facts.provider,
            providerRequestHash: facts.providerRequestHash,
            ...(controlOptions.capability !== undefined
              ? { capability: controlOptions.capability }
              : {}),
            ...(controlOptions.principalScope !== undefined
              ? { principalScope: controlOptions.principalScope }
              : {}),
            ...(controlOptions.budgetScope !== undefined
              ? { budgetScope: controlOptions.budgetScope }
              : {}),
            ...(controlOptions.reservedMicrounits !== undefined
              ? { reservedMicrounits: controlOptions.reservedMicrounits }
              : {}),
            ...(controlOptions.currency !== undefined
              ? { currency: controlOptions.currency }
              : {}),
            ...(controlOptions.metadata !== undefined
              ? { metadata: controlOptions.metadata }
              : {}),
          });

          if (decision.action === 'return-retained') {
            if (!decision.record.retainedOutput) {
              return {
                action: 'reject',
                reason: `Completed physical call ${facts.providerCallId} has no retained output.`,
              };
            }
            return { action: 'replay', output: decision.record.retainedOutput };
          }
          if (decision.action === 'join') {
            const settled = await manager.wait(facts.providerCallId, {
              ...(signal !== undefined ? { signal } : {}),
              ...(controlOptions.waitTimeoutMs !== undefined
                ? { timeoutMs: controlOptions.waitTimeoutMs }
                : {}),
            });
            if (settled.state === 'completed' && settled.retainedOutput) {
              return { action: 'replay', output: settled.retainedOutput };
            }
            return {
              action: 'reject',
              reason: `Joined physical call ${facts.providerCallId} ended in state ${settled.state}.`,
            };
          }
          if (decision.action === 'escalate') {
            return {
              action: 'reject',
              reason: `Physical call ${facts.providerCallId} requires reconciliation (state: ${decision.record.state}).`,
            };
          }

          const loop = manager.startHeartbeatLoop(decision.record);
          activeLeases.set(facts.providerCallId, {
            leaseToken: decision.record.leaseToken,
            stopHeartbeat: () => loop.stop(),
            dispatched: false,
          });
          return { action: 'dispatch' };
        },
        assertTerminal: (input) => manager.assertTerminal(input),
      };

      const sink: ApplicationTanStackPhysicalCallSink = {
        async record(observation: ApplicationTanStackPhysicalCallObservation): Promise<void> {
          const providerCallId = observation.facts.providerCallId;
          if (observation.state === 'issued') {
            const lease = activeLeases.get(providerCallId);
            if (!lease) return;
            lease.dispatched = true;
            await manager.markDispatched(providerCallId, lease.leaseToken);
            return;
          }
          const lease = stopLease(providerCallId);
          if (observation.state === 'completed') {
            await manager.complete({
              providerCallId,
              ...(lease !== undefined ? { leaseToken: lease.leaseToken } : {}),
              output: observation.output,
              ...(observation.usage !== undefined ? { usage: observation.usage } : {}),
            });
            return;
          }
          await manager.terminate({
            providerCallId,
            ...(lease !== undefined ? { leaseToken: lease.leaseToken } : {}),
            outcome: observation.state,
            dispatch: lease?.dispatched ? 'issued' : 'not-issued',
            reason: observation.reason,
            ...(observation.usage !== undefined ? { usage: observation.usage } : {}),
          });
        },
      };

      return { admission, sink };
    },
  };

  return manager;
}

async function preparePhysicalCallStore(
  sql: ApplicationAIPhysicalCallSql,
  table: string,
  schema: string,
): Promise<void> {
  if (await postgresFrameworkTablesPresent(sql as never, [table])) {
    return;
  }
  await withPostgresSharedSchema<ApplicationAIPhysicalCallSqlTransaction>(
    sql as never,
    { schema },
    async (tx) => {
      for (const statement of applicationPostgresAIPhysicalCallsSchemaStatements(schema)) {
        await tx.unsafe(statement);
      }
    },
  );
}

async function lockRun(
  tx: ApplicationAIPhysicalCallSqlTransaction,
  operationId: string,
  invocationId: string,
  runId: string,
): Promise<void> {
  await tx.unsafe('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
    JSON.stringify(['ai-physical-run', operationId, invocationId, runId]),
  ]);
}

async function lockCall(
  tx: ApplicationAIPhysicalCallSqlTransaction,
  providerCallId: string,
): Promise<void> {
  await tx.unsafe('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
    `ai-physical-call:${providerCallId}`,
  ]);
}

function decodeCallRow(
  row: Readonly<Record<string, unknown>>,
): ApplicationAIPhysicalCallRecord {
  const retainedOutput = decodeJsonColumn(row.retained_output) as ApplicationTanStackPhysicalCallOutput | undefined;
  const usage = decodeJsonColumn(row.usage) as ApplicationTanStackPhysicalCallUsage | undefined;
  const metadata = decodeJsonColumn(row.metadata) as JsonObject | undefined;
  return {
    providerCallId: String(row.provider_call_id),
    operationId: String(row.operation_id),
    invocationId: String(row.invocation_id),
    runId: String(row.run_id),
    ordinal: Number(row.ordinal),
    phase: String(row.phase) as ApplicationTanStackPhysicalCallPhase,
    conversationCheckpointHash: String(row.conversation_checkpoint_hash),
    logicalModel: String(row.logical_model),
    provider: String(row.provider),
    providerRequestHash: String(row.provider_request_hash),
    canonicalRequestHash: String(row.canonical_request_hash),
    capability: String(row.capability),
    state: String(row.state) as ApplicationAIPhysicalCallState,
    leaseOwner: String(row.lease_owner),
    leaseToken: String(row.lease_token),
    leaseExpiresAt: isoTimestamp(row.lease_expires_at),
    ...(row.heartbeat_at !== null && row.heartbeat_at !== undefined
      ? { heartbeatAt: isoTimestamp(row.heartbeat_at) }
      : {}),
    ...(typeof row.principal_scope === 'string' ? { principalScope: row.principal_scope } : {}),
    ...(typeof row.budget_scope === 'string' ? { budgetScope: row.budget_scope } : {}),
    ...(typeof row.reservation_id === 'string' ? { reservationId: row.reservation_id } : {}),
    ...(typeof row.reservation_ref === 'string' ? { reservationRef: row.reservation_ref } : {}),
    ...(typeof row.budget_lease_token === 'string' ? { budgetLeaseToken: row.budget_lease_token } : {}),
    ...(row.reserved_microunits !== null && row.reserved_microunits !== undefined
      ? { reservedMicrounits: Number(row.reserved_microunits) }
      : {}),
    ...(row.settled_microunits !== null && row.settled_microunits !== undefined
      ? { settledMicrounits: Number(row.settled_microunits) }
      : {}),
    ...(typeof row.currency === 'string' ? { currency: row.currency } : {}),
    ...(typeof row.provider_call_ref === 'string' ? { providerCallRef: row.provider_call_ref } : {}),
    ...(typeof row.provider_request_ref === 'string' ? { providerRequestRef: row.provider_request_ref } : {}),
    ...(typeof row.usage_evidence_ref === 'string' ? { usageEvidenceRef: row.usage_evidence_ref } : {}),
    ...(typeof row.provider_cost_record_ref === 'string' ? { providerCostRecordRef: row.provider_cost_record_ref } : {}),
    ...(typeof row.reconciliation_ref === 'string' ? { reconciliationRef: row.reconciliation_ref } : {}),
    ...(retainedOutput !== undefined ? { retainedOutput } : {}),
    ...(usage !== undefined ? { usage } : {}),
    ...(typeof row.terminal_reason === 'string' ? { terminalReason: row.terminal_reason } : {}),
    ...(metadata !== undefined ? { metadata } : {}),
    reservedAt: isoTimestamp(row.reserved_at),
    ...(row.dispatched_at !== null && row.dispatched_at !== undefined
      ? { dispatchedAt: isoTimestamp(row.dispatched_at) }
      : {}),
    ...(row.uncertain_at !== null && row.uncertain_at !== undefined
      ? { uncertainAt: isoTimestamp(row.uncertain_at) }
      : {}),
    ...(row.completed_at !== null && row.completed_at !== undefined
      ? { completedAt: isoTimestamp(row.completed_at) }
      : {}),
    updatedAt: isoTimestamp(row.updated_at),
  };
}

function decodeJsonColumn(value: unknown): unknown {
  if (value === null || value === undefined) return undefined;
  if (typeof value === 'string') return JSON.parse(value);
  return value;
}

function isoTimestamp(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string') return new Date(value).toISOString();
  throw new Error('Physical call timestamp column is missing or invalid.');
}

function qualifiedTable(schema: string | undefined, table: string): string {
  if (!schema || schema === 'public') return `"public"."${table}"`;
  if (!/^[a-z_][a-z0-9_]*$/iu.test(schema)) {
    throw new Error(`Invalid PostgreSQL schema identifier ${JSON.stringify(schema)}.`);
  }
  return `"${schema}"."${table}"`;
}

function isNonActiveState(state: ApplicationAIPhysicalCallState): boolean {
  return state === 'completed' || state === 'failed' || state === 'cancelled' || state === 'uncertain';
}

function cloneCallRecord(
  record: ApplicationAIPhysicalCallRecord,
): ApplicationAIPhysicalCallRecord {
  return structuredClone(record);
}

function requireNonEmpty(value: string, label: string): string {
  if (typeof value !== 'string' || value.trim().length === 0 || value.includes('\0')) {
    throw new Error(`AI physical call ${label} must be a non-empty string.`);
  }
  return value.trim();
}
