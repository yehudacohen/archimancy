// typecast-file-boundary: fixed PostgreSQL projections are decoded into the public budget-reservation contract before use.
import { randomUUID } from 'node:crypto';
import type {
  ApplicationPostgresSql,
  ApplicationPostgresTransactionSql,
} from '@archimancy/archimancy/postgres-runtime-contract';
import {
  type ApplicationBudgetReclaimResult,
  type ApplicationBudgetReservationAuthority,
  type ApplicationBudgetReservationRecord,
  type ApplicationBudgetReservationRef,
  type ApplicationBudgetReservationState,
  type ApplicationBudgetSnapshot,
  ApplicationBudgetReservationLeaseError,
  ApplicationBudgetReservationRefusedError,
  applicationBudgetReservationRef,
  applicationBudgetSettlementHashV1,
  validateReservationRequest,
} from './budget-reservation.js';
import type {
  ApplicationProviderCallRef,
  ApplicationProviderCostRecordRef,
} from './provider-accounting.js';

export interface PostgresApplicationBudgetReservationAuthorityOptions {
  /** Compiler/runtime-owned SQL capability; URLs and credentials are rejected by type. */
  readonly sql: ApplicationPostgresSql;
  /** Optional trusted schema containing the @archimancy/usage migration. */
  readonly schema?: string;
}

type SqlReader = Pick<ApplicationPostgresSql, 'unsafe'>;

/**
 * PostgreSQL-backed durable budget & concurrency reservation authority over
 * `archimancy_budget_reservations`.
 *
 * The application's generated `@archimancy/usage` migration must already exist.
 * Every reservation and settlement acquires a PostgreSQL transaction advisory
 * lock per `(principalScope, budgetScope)` so budget caps, concurrency limits,
 * lease expiry sweeps, and idempotent settlements are strictly serializable.
 */
export function createPostgresApplicationBudgetReservationAuthority(
  options: PostgresApplicationBudgetReservationAuthorityOptions,
): ApplicationBudgetReservationAuthority {
  const table = qualifiedTable(options.schema, 'archimancy_budget_reservations');

  return {
    async reserve(request) {
      const normalized = validateReservationRequest(request);
      return options.sql.begin(async (tx) => {
        await lockBudgetScope(tx, normalized.principalScope, normalized.budgetScope);
        await sweepExpiredInTx(
          tx,
          normalized.principalScope,
          normalized.budgetScope,
          normalized.reservedAt,
          10_000,
        );

        const existingRows = await tx.unsafe(
          `SELECT * FROM ${table} WHERE id = $1 LIMIT 1 FOR UPDATE`,
          [normalized.reservationId],
        );
        if (existingRows[0]) {
          const existing = decodeReservation(existingRows[0]);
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
          const snapshot = await querySnapshot(
            tx,
            normalized.principalScope,
            normalized.budgetScope,
            normalized.currency,
          );
          return { kind: 'replayed' as const, record: existing, snapshot };
        }

        const snapshot = await querySnapshot(
          tx,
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

        const ref = applicationBudgetReservationRef(normalized.reservationId);
        const leaseToken = randomUUID();
        const leaseExpiresAt = new Date(
          Date.parse(normalized.reservedAt) + normalized.leaseDurationMs,
        ).toISOString();

        const inserted = await tx.unsafe(
          `INSERT INTO ${table} (
            id, ref, canonical_request_hash, principal_scope, budget_scope,
            operation_ref, provider, capability, currency, reserved_microunits,
            state, lease_owner, lease_token, lease_expires_at, reserved_at
          ) VALUES (
            $1, $2, $3, $4, $5,
            $6, $7, $8, $9, $10,
            'active', $11, $12, $13::timestamptz, $14::timestamptz
          ) RETURNING *`,
          [
            normalized.reservationId,
            ref,
            normalized.canonicalRequestHash,
            normalized.principalScope,
            normalized.budgetScope,
            normalized.operationRef,
            normalized.provider,
            normalized.capability,
            normalized.currency,
            normalized.reservedMicrounits,
            normalized.leaseOwner,
            leaseToken,
            leaseExpiresAt,
            normalized.reservedAt,
          ],
        );
        const row = inserted[0];
        if (!row) {
          throw new Error(`Budget reservation ${normalized.reservationId} was not returned after insert.`);
        }
        const record = decodeReservation(row);
        const nextSnapshot = await querySnapshot(
          tx,
          normalized.principalScope,
          normalized.budgetScope,
          normalized.currency,
        );
        return { kind: 'reserved' as const, record, snapshot: nextSnapshot };
      });
    },

    async heartbeat(input) {
      const reservationId = requireNonEmpty(input.reservationId, 'reservationId');
      const leaseToken = requireNonEmpty(input.leaseToken, 'leaseToken');
      const extendMs = requirePositiveInteger(input.extendMs, 'extendMs');
      const atMs = requireIsoTimestampMs(input.at, 'at');
      return options.sql.begin(async (tx) => {
        await lockReservation(tx, reservationId);
        const rows = await tx.unsafe(
          `SELECT * FROM ${table} WHERE id = $1 LIMIT 1 FOR UPDATE`,
          [reservationId],
        );
        if (!rows[0]) {
          throw new ApplicationBudgetReservationLeaseError({
            code: 'RESERVATION_NOT_FOUND',
            message: `Budget reservation ${reservationId} was not found.`,
            reservationId,
          });
        }
        const existing = decodeReservation(rows[0]);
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
        const nextExpiresAt = new Date(atMs + extendMs).toISOString();
        const updated = await tx.unsafe(
          `UPDATE ${table}
           SET lease_expires_at = $2::timestamptz,
               heartbeat_at = $3::timestamptz
           WHERE id = $1 AND state = 'active' AND lease_token = $4
           RETURNING *`,
          [reservationId, nextExpiresAt, input.at, leaseToken],
        );
        if (!updated[0]) {
          throw new ApplicationBudgetReservationLeaseError({
            code: 'LEASE_TOKEN_MISMATCH',
            message: `Budget reservation ${reservationId} lease changed concurrently.`,
            reservationId,
          });
        }
        return decodeReservation(updated[0]);
      });
    },

    async bindProviderCall(input) {
      const reservationId = requireNonEmpty(input.reservationId, 'reservationId');
      const leaseToken = requireNonEmpty(input.leaseToken, 'leaseToken');
      const providerCallRef = requireNonEmpty(input.providerCallRef, 'providerCallRef') as ApplicationProviderCallRef;
      const atMs = requireIsoTimestampMs(input.at, 'at');
      return options.sql.begin(async (tx) => {
        await lockReservation(tx, reservationId);
        const rows = await tx.unsafe(
          `SELECT * FROM ${table} WHERE id = $1 LIMIT 1 FOR UPDATE`,
          [reservationId],
        );
        if (!rows[0]) {
          throw new ApplicationBudgetReservationLeaseError({
            code: 'RESERVATION_NOT_FOUND',
            message: `Budget reservation ${reservationId} was not found.`,
            reservationId,
          });
        }
        const existing = decodeReservation(rows[0]);
        if (existing.providerCallRef === providerCallRef) {
          return existing;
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
        const updated = await tx.unsafe(
          `UPDATE ${table}
           SET provider_call_ref = $2
           WHERE id = $1 AND state = 'active' AND lease_token = $3
           RETURNING *`,
          [reservationId, providerCallRef, leaseToken],
        );
        if (!updated[0]) {
          throw new ApplicationBudgetReservationLeaseError({
            code: 'LEASE_TOKEN_MISMATCH',
            message: `Budget reservation ${reservationId} lease changed concurrently.`,
            reservationId,
          });
        }
        return decodeReservation(updated[0]);
      });
    },

    async settle(input) {
      const reservationId = requireNonEmpty(input.reservationId, 'reservationId');
      const settledMicrounits = requireNonNegativeInteger(input.settledMicrounits, 'settledMicrounits');
      requireIsoTimestampMs(input.at, 'at');
      const settlementId = input.settlementId
        ? requireNonEmpty(input.settlementId, 'settlementId')
        : `settle:${reservationId}`;
      const settlementRequestHash = applicationBudgetSettlementHashV1({
        reservationId,
        settledMicrounits,
        ...(input.providerCallRef !== undefined ? { providerCallRef: input.providerCallRef } : {}),
        ...(input.providerCostRecordRef !== undefined ? { providerCostRecordRef: input.providerCostRecordRef } : {}),
      });
      return options.sql.begin(async (tx) => {
        await lockReservation(tx, reservationId);
        const rows = await tx.unsafe(
          `SELECT * FROM ${table} WHERE id = $1 LIMIT 1 FOR UPDATE`,
          [reservationId],
        );
        if (!rows[0]) {
          throw new ApplicationBudgetReservationLeaseError({
            code: 'RESERVATION_NOT_FOUND',
            message: `Budget reservation ${reservationId} was not found.`,
            reservationId,
          });
        }
        const existing = decodeReservation(rows[0]);
        await lockBudgetScope(tx, existing.principalScope, existing.budgetScope);
        if (existing.state === 'settled') {
          if (existing.settlementRequestHash === settlementRequestHash) {
            return existing;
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
        const updated = await tx.unsafe(
          `UPDATE ${table}
           SET state = 'settled',
               settled_microunits = $2,
               settlement_id = $3,
               settlement_request_hash = $4,
               provider_call_ref = COALESCE($5, provider_call_ref),
               provider_cost_record_ref = COALESCE($6, provider_cost_record_ref),
               reason = COALESCE($7, reason),
               settled_at = $8::timestamptz
           WHERE id = $1 AND state IN ('active', 'uncertain')
           RETURNING *`,
          [
            reservationId,
            settledMicrounits,
            settlementId,
            settlementRequestHash,
            input.providerCallRef ?? null,
            input.providerCostRecordRef ?? null,
            input.reason ?? null,
            input.at,
          ],
        );
        if (!updated[0]) {
          throw new ApplicationBudgetReservationRefusedError({
            code: 'RESERVATION_CONFLICT',
            message: `Budget reservation ${reservationId} changed state concurrently.`,
            reservationId,
            budgetScope: existing.budgetScope,
          });
        }
        return decodeReservation(updated[0]);
      });
    },

    async release(input) {
      const reservationId = requireNonEmpty(input.reservationId, 'reservationId');
      requireIsoTimestampMs(input.at, 'at');
      return options.sql.begin(async (tx) => {
        await lockReservation(tx, reservationId);
        const rows = await tx.unsafe(
          `SELECT * FROM ${table} WHERE id = $1 LIMIT 1 FOR UPDATE`,
          [reservationId],
        );
        if (!rows[0]) {
          throw new ApplicationBudgetReservationLeaseError({
            code: 'RESERVATION_NOT_FOUND',
            message: `Budget reservation ${reservationId} was not found.`,
            reservationId,
          });
        }
        const existing = decodeReservation(rows[0]);
        await lockBudgetScope(tx, existing.principalScope, existing.budgetScope);
        if (existing.state === 'released' || existing.state === 'expired') {
          return existing;
        }
        if (existing.state === 'settled') {
          throw new ApplicationBudgetReservationRefusedError({
            code: 'RESERVATION_CONFLICT',
            message: `Budget reservation ${reservationId} is already settled and cannot be released.`,
            reservationId,
            budgetScope: existing.budgetScope,
          });
        }
        const updated = await tx.unsafe(
          `UPDATE ${table}
           SET state = 'released',
               reason = COALESCE($2, reason),
               released_at = $3::timestamptz
           WHERE id = $1 AND state IN ('active', 'uncertain')
           RETURNING *`,
          [reservationId, input.reason ?? null, input.at],
        );
        if (!updated[0]) {
          throw new ApplicationBudgetReservationRefusedError({
            code: 'RESERVATION_CONFLICT',
            message: `Budget reservation ${reservationId} changed state concurrently.`,
            reservationId,
            budgetScope: existing.budgetScope,
          });
        }
        return decodeReservation(updated[0]);
      });
    },

    async markUncertain(input) {
      const reservationId = requireNonEmpty(input.reservationId, 'reservationId');
      const reason = requireNonEmpty(input.reason, 'reason');
      requireIsoTimestampMs(input.at, 'at');
      return options.sql.begin(async (tx) => {
        await lockReservation(tx, reservationId);
        const rows = await tx.unsafe(
          `SELECT * FROM ${table} WHERE id = $1 LIMIT 1 FOR UPDATE`,
          [reservationId],
        );
        if (!rows[0]) {
          throw new ApplicationBudgetReservationLeaseError({
            code: 'RESERVATION_NOT_FOUND',
            message: `Budget reservation ${reservationId} was not found.`,
            reservationId,
          });
        }
        const existing = decodeReservation(rows[0]);
        if (existing.state === 'uncertain') return existing;
        if (existing.state !== 'active') {
          throw new ApplicationBudgetReservationRefusedError({
            code: 'RESERVATION_CONFLICT',
            message: `Budget reservation ${reservationId} cannot become uncertain from state ${existing.state}.`,
            reservationId,
            budgetScope: existing.budgetScope,
          });
        }
        const updated = await tx.unsafe(
          `UPDATE ${table}
           SET state = 'uncertain',
               provider_call_ref = COALESCE($2, provider_call_ref),
               reason = $3
           WHERE id = $1 AND state = 'active'
           RETURNING *`,
          [reservationId, input.providerCallRef ?? null, reason],
        );
        if (!updated[0]) {
          throw new ApplicationBudgetReservationRefusedError({
            code: 'RESERVATION_CONFLICT',
            message: `Budget reservation ${reservationId} changed state concurrently.`,
            reservationId,
            budgetScope: existing.budgetScope,
          });
        }
        return decodeReservation(updated[0]);
      });
    },

    async reclaimExpired(input) {
      requireIsoTimestampMs(input.beforeAt, 'beforeAt');
      const limit = input.limit !== undefined
        ? requirePositiveInteger(input.limit, 'limit')
        : 200;
      return options.sql.begin(async (tx) => {
        if (input.principalScope !== undefined && input.budgetScope !== undefined) {
          await lockBudgetScope(tx, input.principalScope, input.budgetScope);
        }
        return sweepExpiredInTx(
          tx,
          input.principalScope,
          input.budgetScope,
          input.beforeAt,
          limit,
        );
      });
    },

    async getReservation(reservationId) {
      const id = requireNonEmpty(reservationId, 'reservationId');
      const rows = await options.sql.unsafe(
        `SELECT * FROM ${table} WHERE id = $1 LIMIT 1`,
        [id],
      );
      return rows[0] ? decodeReservation(rows[0]) : undefined;
    },

    async getBudgetSnapshot(query) {
      const principalScope = requireNonEmpty(query.principalScope, 'principalScope');
      const budgetScope = requireNonEmpty(query.budgetScope, 'budgetScope');
      const currency = requireNonEmpty(query.currency, 'currency');
      const at = query.at;
      if (at !== undefined) {
        requireIsoTimestampMs(at, 'at');
        return options.sql.begin(async (tx) => {
          await lockBudgetScope(tx, principalScope, budgetScope);
          await sweepExpiredInTx(tx, principalScope, budgetScope, at, 10_000);
          return querySnapshot(tx, principalScope, budgetScope, currency);
        });
      }
      return querySnapshot(options.sql, principalScope, budgetScope, currency);
    },
  };

  async function sweepExpiredInTx(
    tx: ApplicationPostgresTransactionSql,
    principalScope: string | undefined,
    budgetScope: string | undefined,
    beforeAt: string,
    limit: number,
  ): Promise<ApplicationBudgetReclaimResult> {
    const clauses = [
      `state = 'active'`,
      `lease_expires_at <= $1::timestamptz`,
    ];
    const params: unknown[] = [beforeAt];
    if (principalScope !== undefined) {
      params.push(principalScope);
      clauses.push(`principal_scope = $${params.length}`);
    }
    if (budgetScope !== undefined) {
      params.push(budgetScope);
      clauses.push(`budget_scope = $${params.length}`);
    }
    params.push(limit);
    const candidates = await tx.unsafe(
      `SELECT * FROM ${table}
       WHERE ${clauses.join(' AND ')}
       ORDER BY lease_expires_at ASC, id ASC
       LIMIT $${params.length}
       FOR UPDATE SKIP LOCKED`,
      params,
    );
    const expired: ApplicationBudgetReservationRecord[] = [];
    const uncertain: ApplicationBudgetReservationRecord[] = [];
    for (const row of candidates) {
      const record = decodeReservation(row);
      if (record.providerCallRef !== undefined) {
        const updated = await tx.unsafe(
          `UPDATE ${table}
           SET state = 'uncertain',
               reason = COALESCE(reason, 'lease-expired-after-dispatch')
           WHERE id = $1 AND state = 'active'
           RETURNING *`,
          [record.reservationId],
        );
        if (updated[0]) uncertain.push(decodeReservation(updated[0]));
      } else {
        const updated = await tx.unsafe(
          `UPDATE ${table}
           SET state = 'expired',
               reason = COALESCE(reason, 'lease-expired-before-dispatch'),
               released_at = $2::timestamptz
           WHERE id = $1 AND state = 'active'
           RETURNING *`,
          [record.reservationId, beforeAt],
        );
        if (updated[0]) expired.push(decodeReservation(updated[0]));
      }
    }
    return { expired, uncertain };
  }

  async function querySnapshot(
    sql: SqlReader,
    principalScope: string,
    budgetScope: string,
    currency: string,
  ): Promise<ApplicationBudgetSnapshot> {
    const rows = await sql.unsafe(
      `SELECT
         COUNT(*) FILTER (WHERE state = 'active')::bigint AS active_count,
         COUNT(*) FILTER (WHERE state = 'uncertain')::bigint AS uncertain_count,
         COALESCE(SUM(reserved_microunits) FILTER (WHERE state = 'active'), 0)::bigint AS active_reserved,
         COALESCE(SUM(reserved_microunits) FILTER (WHERE state = 'uncertain'), 0)::bigint AS uncertain_reserved,
         COALESCE(SUM(settled_microunits) FILTER (WHERE state = 'settled'), 0)::bigint AS settled_total
       FROM ${table}
       WHERE principal_scope = $1 AND budget_scope = $2 AND currency = $3`,
      [principalScope, budgetScope, currency],
    );
    const row = rows[0] ?? {};
    const activeCount = Number(row.active_count ?? 0);
    const uncertainCount = Number(row.uncertain_count ?? 0);
    const activeReservedMicrounits = Number(row.active_reserved ?? 0);
    const uncertainReservedMicrounits = Number(row.uncertain_reserved ?? 0);
    const settledMicrounits = Number(row.settled_total ?? 0);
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
}

async function lockBudgetScope(
  sql: ApplicationPostgresTransactionSql,
  principalScope: string,
  budgetScope: string,
): Promise<void> {
  await sql.unsafe('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
    JSON.stringify(['budget-scope', principalScope, budgetScope]),
  ]);
}

async function lockReservation(
  sql: ApplicationPostgresTransactionSql,
  reservationId: string,
): Promise<void> {
  await sql.unsafe('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
    `budget-reservation:${reservationId}`,
  ]);
}

function decodeReservation(
  row: Readonly<Record<string, unknown>>,
): ApplicationBudgetReservationRecord {
  const state = String(row.state) as ApplicationBudgetReservationState;
  const settledMicrounits = row.settled_microunits !== null && row.settled_microunits !== undefined
    ? Number(row.settled_microunits)
    : undefined;
  return {
    reservationId: String(row.id),
    ref: String(row.ref) as ApplicationBudgetReservationRef,
    canonicalRequestHash: String(row.canonical_request_hash),
    principalScope: String(row.principal_scope),
    budgetScope: String(row.budget_scope),
    operationRef: String(row.operation_ref),
    provider: String(row.provider),
    capability: String(row.capability),
    currency: String(row.currency),
    reservedMicrounits: Number(row.reserved_microunits),
    ...(settledMicrounits !== undefined ? { settledMicrounits } : {}),
    state,
    leaseOwner: String(row.lease_owner),
    leaseToken: String(row.lease_token),
    leaseExpiresAt: isoTimestamp(row.lease_expires_at),
    ...(typeof row.provider_call_ref === 'string'
      ? { providerCallRef: row.provider_call_ref as ApplicationProviderCallRef }
      : {}),
    ...(typeof row.provider_cost_record_ref === 'string'
      ? { providerCostRecordRef: row.provider_cost_record_ref as ApplicationProviderCostRecordRef }
      : {}),
    ...(typeof row.settlement_id === 'string' ? { settlementId: row.settlement_id } : {}),
    ...(typeof row.settlement_request_hash === 'string'
      ? { settlementRequestHash: row.settlement_request_hash }
      : {}),
    ...(typeof row.reason === 'string' ? { reason: row.reason } : {}),
    reservedAt: isoTimestamp(row.reserved_at),
    ...(row.heartbeat_at !== null && row.heartbeat_at !== undefined
      ? { heartbeatAt: isoTimestamp(row.heartbeat_at) }
      : {}),
    ...(row.settled_at !== null && row.settled_at !== undefined
      ? { settledAt: isoTimestamp(row.settled_at) }
      : {}),
    ...(row.released_at !== null && row.released_at !== undefined
      ? { releasedAt: isoTimestamp(row.released_at) }
      : {}),
  };
}

function isoTimestamp(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string') return new Date(value).toISOString();
  throw new Error('Budget reservation timestamp column is missing or invalid.');
}

function qualifiedTable(schema: string | undefined, table: string): string {
  if (!schema) return table;
  if (!/^[a-z_][a-z0-9_]*$/iu.test(schema)) {
    throw new Error(`Invalid PostgreSQL schema identifier ${JSON.stringify(schema)}.`);
  }
  return `"${schema}"."${table}"`;
}

function requireNonEmpty(value: string, label: string): string {
  if (typeof value !== 'string' || value.trim().length === 0 || value.includes('\0')) {
    throw new Error(`Budget reservation ${label} must be a non-empty string.`);
  }
  return value.trim();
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
