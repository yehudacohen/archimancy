// typecast-file-boundary: durable workflow schedule serialization normalizes JSONB database rows into typed workflow invocation metadata and inputs.

import type {
  ApplicationCausalPrincipalContext,
  ApplicationTelemetryEnvelopeV1,
  JsonValue,
} from '@archimancy/core';
import { applicationPostgresWorkflowScheduleTable } from '@archimancy/deployment-contract';
import { postgresFrameworkTablesPresent } from '@archimancy/runtime/postgres-schema';
import {
  type ApplicationWorkflowInvocationMetadata,
  type ApplicationWorkflowRuntime,
  type ApplicationWorkflowScheduleOverlapPolicy,
  type ApplicationWorkflowScheduleResult,
  type ApplicationWorkflowScheduleSpec,
  type ApplicationWorkflowScheduleSummary,
  applicationWorkflowCausalPrincipalMetadata,
  applicationWorkflowDeliveryProofMetadata,
  applicationWorkflowProviderAdmissionMetadata,
  applicationWorkflowTelemetryMetadata,
} from './workflow-runtime.js';

export interface ApplicationWorkflowScheduleSql {
  unsafe(query: string, parameters?: readonly unknown[]): Promise<readonly Record<string, unknown>[]>;
}

export interface ApplicationWorkflowScheduleStoredMetadata {
  readonly idempotencyKey?: string;
  readonly tenant?: string;
  readonly correlationId?: string;
  readonly causationId?: string;
  readonly traceparent?: string;
  readonly priority?: 'low' | 'medium' | 'high';
  readonly trustedContext?: ApplicationWorkflowInvocationMetadata['trustedContext'];
  readonly causalPrincipal?: ApplicationCausalPrincipalContext;
  readonly telemetry?: ApplicationTelemetryEnvelopeV1;
  readonly deliveryProof?: string;
  readonly providerAdmission?: string;
  readonly schedulePolicy?: {
    readonly overlap?: ApplicationWorkflowScheduleOverlapPolicy;
    readonly maxRunAgeMs?: number;
  };
}

export interface ApplicationWorkflowScheduleRecord {
  readonly applicationId: string;
  readonly contract: string;
  readonly scheduleId: string;
  readonly expression: string;
  readonly revision: string;
  readonly fencingRevision?: number;
  readonly enabled: boolean;
  readonly input: object;
  readonly overlap?: ApplicationWorkflowScheduleOverlapPolicy;
  readonly maxRunAgeMs?: number;
  readonly metadata: ApplicationWorkflowScheduleStoredMetadata;
}

export interface ApplicationWorkflowScheduleStore {
  record(entry: ApplicationWorkflowScheduleRecord): Promise<void>;
  listActiveForContracts(contracts: readonly string[]): Promise<readonly ApplicationWorkflowScheduleRecord[]>;
  listForContracts?(contracts: readonly string[]): Promise<readonly ApplicationWorkflowScheduleRecord[]>;
  /** Optional readiness probe distinguishing an empty migrated store from a missing/uninitialized table. */
  isAvailable?(): Promise<boolean>;
}

export interface ApplicationWorkflowScheduleRehydrationSummary {
  readonly total: number;
  readonly rehydrated: number;
  readonly unchanged: number;
  readonly stale: number;
  readonly disabled?: number;
  readonly pruned?: number;
  readonly pruneSkippedReason?: 'store-unavailable';
}

export function serializeWorkflowScheduleMetadata(
  metadata: ApplicationWorkflowInvocationMetadata | undefined,
): ApplicationWorkflowScheduleStoredMetadata {
  if (!metadata) return {};
  const causalPrincipal = metadata[applicationWorkflowCausalPrincipalMetadata];
  const telemetry = metadata[applicationWorkflowTelemetryMetadata];
  const deliveryProof = metadata[applicationWorkflowDeliveryProofMetadata];
  const providerAdmission = metadata[applicationWorkflowProviderAdmissionMetadata];
  return {
    ...(typeof metadata.idempotencyKey === 'string' && metadata.idempotencyKey.length > 0
      ? { idempotencyKey: metadata.idempotencyKey }
      : {}),
    ...(typeof metadata.tenant === 'string' && metadata.tenant.length > 0 ? { tenant: metadata.tenant } : {}),
    ...(typeof metadata.correlationId === 'string' && metadata.correlationId.length > 0
      ? { correlationId: metadata.correlationId }
      : {}),
    ...(typeof metadata.causationId === 'string' && metadata.causationId.length > 0
      ? { causationId: metadata.causationId }
      : {}),
    ...(typeof metadata.traceparent === 'string' && metadata.traceparent.length > 0
      ? { traceparent: metadata.traceparent }
      : {}),
    ...(metadata.priority === 'low' || metadata.priority === 'medium' || metadata.priority === 'high'
      ? { priority: metadata.priority }
      : {}),
    ...(metadata.trustedContext ? { trustedContext: metadata.trustedContext } : {}),
    ...(causalPrincipal ? { causalPrincipal } : {}),
    ...(telemetry ? { telemetry } : {}),
    ...(typeof deliveryProof === 'string' && deliveryProof.length > 0 ? { deliveryProof } : {}),
    ...(typeof providerAdmission === 'string' && providerAdmission.length > 0 ? { providerAdmission } : {}),
  };
}

export function deserializeWorkflowScheduleMetadata(
  stored: unknown,
): ApplicationWorkflowInvocationMetadata | undefined {
  if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return undefined;
  const record = stored as Record<string, unknown>;
  const priority = record.priority === 'low' || record.priority === 'medium' || record.priority === 'high'
    ? record.priority
    : undefined;
  const trustedContext = decodeTrustedContext(record.trustedContext);
  const causalPrincipal = decodeCausalPrincipal(record.causalPrincipal);
  const telemetry = record.telemetry && typeof record.telemetry === 'object' && !Array.isArray(record.telemetry)
    ? record.telemetry as ApplicationTelemetryEnvelopeV1
    : undefined;
  const deliveryProof = typeof record.deliveryProof === 'string' && record.deliveryProof.length > 0
    ? record.deliveryProof
    : undefined;
  const providerAdmission = typeof record.providerAdmission === 'string' && record.providerAdmission.length > 0
    ? record.providerAdmission
    : undefined;
  const result: ApplicationWorkflowInvocationMetadata = {
    ...(typeof record.idempotencyKey === 'string' && record.idempotencyKey.length > 0
      ? { idempotencyKey: record.idempotencyKey }
      : {}),
    ...(typeof record.tenant === 'string' && record.tenant.length > 0 ? { tenant: record.tenant } : {}),
    ...(typeof record.correlationId === 'string' && record.correlationId.length > 0
      ? { correlationId: record.correlationId }
      : {}),
    ...(typeof record.causationId === 'string' && record.causationId.length > 0
      ? { causationId: record.causationId }
      : {}),
    ...(typeof record.traceparent === 'string' && record.traceparent.length > 0
      ? { traceparent: record.traceparent }
      : {}),
    ...(priority ? { priority } : {}),
    ...(trustedContext ? { trustedContext } : {}),
    ...(causalPrincipal ? { [applicationWorkflowCausalPrincipalMetadata]: causalPrincipal } : {}),
    ...(telemetry ? { [applicationWorkflowTelemetryMetadata]: telemetry } : {}),
    ...(deliveryProof ? { [applicationWorkflowDeliveryProofMetadata]: deliveryProof } : {}),
    ...(providerAdmission ? { [applicationWorkflowProviderAdmissionMetadata]: providerAdmission } : {}),
  };
  return Object.keys(result).length > 0 || Object.getOwnPropertySymbols(result).length > 0
    ? Object.freeze(result)
    : undefined;
}

function decodeTrustedContext(
  value: unknown,
): ApplicationWorkflowInvocationMetadata['trustedContext'] | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  if (!record.values || typeof record.values !== 'object' || Array.isArray(record.values)) return undefined;
  if (typeof record.digest !== 'string' || record.digest.length === 0) return undefined;
  const changeScopes = record.changeScopes && typeof record.changeScopes === 'object' && !Array.isArray(record.changeScopes)
    ? record.changeScopes as Readonly<Record<string, string>>
    : undefined;
  return {
    values: record.values as Readonly<Record<string, JsonValue>>,
    digest: record.digest,
    ...(changeScopes ? { changeScopes } : {}),
  };
}

function decodeCausalPrincipal(
  value: unknown,
): ApplicationCausalPrincipalContext | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const rawIdentity = record.identity;
  if (!rawIdentity || typeof rawIdentity !== 'object' || Array.isArray(rawIdentity)) {
    return record as unknown as ApplicationCausalPrincipalContext;
  }
  const identityRecord = rawIdentity as Record<string, unknown>;
  return {
    id: record.id,
    identity: {
      id: identityRecord.id,
      kind: identityRecord.kind,
      issuer: identityRecord.issuer,
      subject: identityRecord.subject,
    },
    grantIds: record.grantIds,
  } as unknown as ApplicationCausalPrincipalContext;
}

export function createMemoryWorkflowScheduleStore(applicationId: string): ApplicationWorkflowScheduleStore {
  const entries = new Map<string, ApplicationWorkflowScheduleRecord>();
  const keyOf = (contract: string, scheduleId: string) => `${contract}\u0000${scheduleId}`;

  return {
    async record(entry) {
      if (entry.applicationId !== applicationId) return;
      const key = keyOf(entry.contract, entry.scheduleId);
      const current = entries.get(key);
      if (
        current?.fencingRevision !== undefined
        && entry.fencingRevision !== undefined
        && entry.fencingRevision < current.fencingRevision
      ) {
        return;
      }
      const fencingRevision = entry.fencingRevision !== undefined
        ? (current?.fencingRevision !== undefined
          ? Math.max(current.fencingRevision, entry.fencingRevision)
          : entry.fencingRevision)
        : current?.fencingRevision;
      entries.set(key, Object.freeze({
        ...entry,
        ...(fencingRevision !== undefined ? { fencingRevision } : {}),
      }));
    },

    async listActiveForContracts(contracts) {
      if (contracts.length === 0) return [];
      const allowed = new Set(contracts);
      return [...entries.values()]
        .filter((entry) => entry.enabled && allowed.has(entry.contract))
        .sort((left, right) => left.contract.localeCompare(right.contract) || left.scheduleId.localeCompare(right.scheduleId));
    },

    async listForContracts(contracts) {
      if (contracts.length === 0) return [];
      const allowed = new Set(contracts);
      return [...entries.values()]
        .filter((entry) => allowed.has(entry.contract))
        .sort((left, right) => left.contract.localeCompare(right.contract) || left.scheduleId.localeCompare(right.scheduleId));
    },

    async isAvailable() {
      return true;
    },
  };
}

export interface PostgresWorkflowScheduleStoreOptions {
  readonly sql: ApplicationWorkflowScheduleSql;
  readonly applicationId: string;
  readonly onSchemaMissing?: (tableName: string) => void;
}

/**
 * PostgreSQL-backed durable registry for dynamic `Workflow.reconcile(...)` schedules
 * over the framework-migrated `archimancy_workflow_schedules` table. Never issues DDL;
 * if the table has not yet been migrated during a rolling upgrade, persistence and
 * startup rehydration degrade safely without crashing the workload.
 */
export function createPostgresWorkflowScheduleStore(
  options: PostgresWorkflowScheduleStoreOptions,
): ApplicationWorkflowScheduleStore {
  let tableVerified = false;
  let warnedMissing = false;

  async function ensureTablePresent(): Promise<boolean> {
    if (tableVerified) return true;
    const present = await postgresFrameworkTablesPresent(options.sql, [applicationPostgresWorkflowScheduleTable]);
    if (present) {
      tableVerified = true;
      return true;
    }
    if (!warnedMissing) {
      warnedMissing = true;
      options.onSchemaMissing?.(applicationPostgresWorkflowScheduleTable);
    }
    return false;
  }

  return {
    async record(entry) {
      if (!(await ensureTablePresent())) return;
      await options.sql.unsafe(
        `INSERT INTO ${applicationPostgresWorkflowScheduleTable} (
          application_id, contract, schedule_id, expression, revision,
          fencing_revision, enabled, input, metadata, updated_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::text::jsonb, $9::text::jsonb, now())
        ON CONFLICT (application_id, contract, schedule_id) DO UPDATE SET
          expression = EXCLUDED.expression,
          revision = EXCLUDED.revision,
          fencing_revision = COALESCE(
            GREATEST(${applicationPostgresWorkflowScheduleTable}.fencing_revision, EXCLUDED.fencing_revision),
            EXCLUDED.fencing_revision,
            ${applicationPostgresWorkflowScheduleTable}.fencing_revision
          ),
          enabled = EXCLUDED.enabled,
          input = EXCLUDED.input,
          metadata = EXCLUDED.metadata,
          updated_at = now()
        WHERE ${applicationPostgresWorkflowScheduleTable}.fencing_revision IS NULL
           OR EXCLUDED.fencing_revision IS NULL
           OR EXCLUDED.fencing_revision >= ${applicationPostgresWorkflowScheduleTable}.fencing_revision`,
        [
          options.applicationId,
          entry.contract,
          entry.scheduleId,
          entry.expression.trim(),
          entry.revision,
          entry.fencingRevision ?? null,
          entry.enabled,
          JSON.stringify(entry.input),
          JSON.stringify(entry.metadata),
        ],
      );
    },

    async listActiveForContracts(contracts) {
      if (contracts.length === 0) return [];
      if (!(await ensureTablePresent())) return [];
      const uniqueContracts = [...new Set(contracts)];
      const rows = await options.sql.unsafe(
        `SELECT contract, schedule_id, expression, revision, fencing_revision, enabled, input, metadata
         FROM ${applicationPostgresWorkflowScheduleTable}
         WHERE application_id = $1
           AND enabled = true
           AND contract = ANY($2::text[])
         ORDER BY contract ASC, schedule_id ASC`,
        [options.applicationId, uniqueContracts],
      );
      return rows.map((row) => decodeScheduleRow(options.applicationId, row));
    },

    async listForContracts(contracts) {
      if (contracts.length === 0) return [];
      if (!(await ensureTablePresent())) return [];
      const uniqueContracts = [...new Set(contracts)];
      const rows = await options.sql.unsafe(
        `SELECT contract, schedule_id, expression, revision, fencing_revision, enabled, input, metadata
         FROM ${applicationPostgresWorkflowScheduleTable}
         WHERE application_id = $1
           AND contract = ANY($2::text[])
         ORDER BY contract ASC, schedule_id ASC`,
        [options.applicationId, uniqueContracts],
      );
      return rows.map((row) => decodeScheduleRow(options.applicationId, row));
    },

    async isAvailable() {
      return ensureTablePresent();
    },
  };
}

function decodeScheduleRow(
  applicationId: string,
  row: Record<string, unknown>,
): ApplicationWorkflowScheduleRecord {
  const rawInput = decodeJsonValue(row.input);
  const rawMetadata = decodeJsonValue(row.metadata);
  const fencingRaw = row.fencing_revision;
  const fencingRevision = fencingRaw === null || fencingRaw === undefined
    ? undefined
    : Number(fencingRaw);
  const storedMetadata = rawMetadata && typeof rawMetadata === 'object' && !Array.isArray(rawMetadata)
    ? rawMetadata as ApplicationWorkflowScheduleStoredMetadata
    : {};
  const rawPolicy = storedMetadata.schedulePolicy;
  const overlap = rawPolicy?.overlap === 'allow' || rawPolicy?.overlap === 'skip' || rawPolicy?.overlap === 'cancel-previous'
    ? rawPolicy.overlap
    : undefined;
  const maxRunAgeMs = typeof rawPolicy?.maxRunAgeMs === 'number' && Number.isSafeInteger(rawPolicy.maxRunAgeMs) && rawPolicy.maxRunAgeMs >= 1
    ? rawPolicy.maxRunAgeMs
    : undefined;
  return Object.freeze({
    applicationId,
    contract: String(row.contract),
    scheduleId: String(row.schedule_id),
    expression: String(row.expression),
    revision: String(row.revision),
    ...(fencingRevision !== undefined && Number.isSafeInteger(fencingRevision) && fencingRevision >= 0
      ? { fencingRevision }
      : {}),
    enabled: Boolean(row.enabled),
    input: rawInput && typeof rawInput === 'object' && !Array.isArray(rawInput) ? rawInput : {},
    ...(overlap !== undefined ? { overlap } : {}),
    ...(maxRunAgeMs !== undefined ? { maxRunAgeMs } : {}),
    metadata: storedMetadata,
  });
}

function decodeJsonValue(value: unknown): unknown {
  let current = value;
  for (let depth = 0; depth < 3 && typeof current === 'string'; depth += 1) {
    try {
      current = JSON.parse(current);
    } catch {
      return undefined;
    }
  }
  return current;
}

/**
 * Wraps an `ApplicationWorkflowRuntime` so every non-stale `reconcileSchedule(...)`
 * persists canonical desired schedule state in a provider-neutral store.
 */
export function withDurableWorkflowScheduleRegistry<TRuntime extends ApplicationWorkflowRuntime>(
  runtime: TRuntime,
  options: {
    readonly applicationId: string;
    readonly store: ApplicationWorkflowScheduleStore;
  },
): TRuntime {
  const reconcileSchedule: ApplicationWorkflowRuntime['reconcileSchedule'] = async <TInput extends object>(
    contract: string,
    schedule: ApplicationWorkflowScheduleSpec<TInput>,
    metadata?: ApplicationWorkflowInvocationMetadata,
  ): Promise<ApplicationWorkflowScheduleResult> => {
    const result = await runtime.reconcileSchedule(contract, schedule, metadata);
    if (result.state !== 'stale') {
      const fencingRevision = result.fencingRevision ?? schedule.fencingRevision;
      const serializedMetadata = serializeWorkflowScheduleMetadata(metadata);
      const schedulePolicy = schedule.overlap !== undefined || schedule.maxRunAgeMs !== undefined
        ? {
            ...(schedule.overlap !== undefined ? { overlap: schedule.overlap } : {}),
            ...(schedule.maxRunAgeMs !== undefined ? { maxRunAgeMs: schedule.maxRunAgeMs } : {}),
          }
        : undefined;
      await options.store.record({
        applicationId: options.applicationId,
        contract,
        scheduleId: schedule.id,
        expression: schedule.expression,
        revision: schedule.revision,
        ...(fencingRevision !== undefined ? { fencingRevision } : {}),
        enabled: schedule.enabled,
        input: schedule.input,
        ...(schedule.overlap !== undefined ? { overlap: schedule.overlap } : {}),
        ...(schedule.maxRunAgeMs !== undefined ? { maxRunAgeMs: schedule.maxRunAgeMs } : {}),
        metadata: schedulePolicy ? { ...serializedMetadata, schedulePolicy } : serializedMetadata,
      });
    }
    return result;
  };
  return Object.assign(Object.create(Object.getPrototypeOf(runtime)), runtime, {
    reconcileSchedule,
    ...(runtime.listSchedules ? { listSchedules: runtime.listSchedules.bind(runtime) } : {}),
  }) as TRuntime;
}

export interface ApplicationWorkflowScheduleRehydrationOptions {
  readonly runtime: Pick<ApplicationWorkflowRuntime, 'reconcileSchedule' | 'listSchedules'>;
  readonly store: ApplicationWorkflowScheduleStore;
  readonly contracts: readonly string[];
  readonly concurrency?: number;
  /** When true, replays persisted `enabled: false` rows so disabled schedules converge in the provider. */
  readonly syncDisabled?: boolean;
  /**
   * When true (and `listSchedules` or `runtime.listSchedules` is available), disables any
   * enabled provider schedule for `contracts` absent from active persisted store rows.
   *
   * Assumes a single application owns the target provider namespace and contract set.
   * Skipped automatically when `store.isAvailable()` reports the backing table is absent.
   */
  readonly pruneOrphans?: boolean;
  readonly listSchedules?: (contracts: readonly string[]) => Promise<readonly ApplicationWorkflowScheduleSummary[]>;
}

/**
 * Replays active persisted dynamic workflow schedules for `contracts` into the active
 * workflow engine (e.g. after switching workflow engines or resetting engine state).
 *
 * Optionally replays persisted disabled rows (`syncDisabled: true`) and disables any
 * enabled provider schedule for `contracts` absent from active persisted rows
 * (`pruneOrphans: true`, when `listSchedules` or `runtime.listSchedules` is available).
 */
export async function rehydrateDurableWorkflowSchedules(
  options: ApplicationWorkflowScheduleRehydrationOptions,
): Promise<ApplicationWorkflowScheduleRehydrationSummary> {
  const requestedConcurrency = options.concurrency ?? 8;
  if (!Number.isSafeInteger(requestedConcurrency) || requestedConcurrency < 1) {
    throw new Error(`Durable workflow schedule rehydration concurrency must be a positive integer; got ${String(options.concurrency)}.`);
  }
  const syncDisabled = options.syncDisabled === true;
  const pruneOrphans = options.pruneOrphans === true;
  const active = await options.store.listActiveForContracts(options.contracts);
  if (active.length === 0 && !syncDisabled && !pruneOrphans) {
    return { total: 0, rehydrated: 0, unchanged: 0, stale: 0 };
  }

  let rehydrated = 0;
  let unchanged = 0;
  let stale = 0;
  let disabled = 0;
  let pruned = 0;
  let pruneSkippedReason: 'store-unavailable' | undefined;

  async function runBounded<T>(items: readonly T[], fn: (item: T) => Promise<void>): Promise<void> {
    if (items.length === 0) return;
    const concurrency = Math.min(requestedConcurrency, items.length);
    let cursor = 0;
    let hasError = false;
    let firstError: unknown;
    async function worker(): Promise<void> {
      while (!hasError && cursor < items.length) {
        const item = items[cursor];
        cursor += 1;
        if (item === undefined) break;
        try {
          await fn(item);
        } catch (error) {
          if (!hasError) {
            hasError = true;
            firstError = error;
          }
          return;
        }
      }
    }
    await Promise.all(Array.from({ length: concurrency }, () => worker()));
    if (hasError) throw firstError;
  }

  await runBounded(active, async (entry) => {
    const result = await options.runtime.reconcileSchedule(
      entry.contract,
      {
        id: entry.scheduleId,
        expression: entry.expression,
        revision: entry.revision,
        ...(entry.fencingRevision !== undefined ? { fencingRevision: entry.fencingRevision } : {}),
        enabled: true,
        input: entry.input,
        ...(entry.overlap !== undefined ? { overlap: entry.overlap } : {}),
        ...(entry.maxRunAgeMs !== undefined ? { maxRunAgeMs: entry.maxRunAgeMs } : {}),
      },
      deserializeWorkflowScheduleMetadata(entry.metadata),
    );
    if (result.state === 'created') rehydrated += 1;
    else if (result.state === 'unchanged') unchanged += 1;
    else if (result.state === 'stale') stale += 1;
  });

  const scheduleKey = (contract: string, id: string): string => `${contract}\u0000${id}`;
  const activeKeys = new Set(active.map((entry) => scheduleKey(entry.contract, entry.scheduleId)));
  const disabledKeys = new Set<string>();

  if (syncDisabled && options.store.listForContracts) {
    const allRows = await options.store.listForContracts(options.contracts);
    const disabledRows = allRows.filter((entry) => !entry.enabled && !activeKeys.has(scheduleKey(entry.contract, entry.scheduleId)));
    for (const entry of disabledRows) {
      disabledKeys.add(scheduleKey(entry.contract, entry.scheduleId));
    }
    await runBounded(disabledRows, async (entry) => {
      const result = await options.runtime.reconcileSchedule(
        entry.contract,
        {
          id: entry.scheduleId,
          expression: entry.expression,
          revision: entry.revision,
          ...(entry.fencingRevision !== undefined ? { fencingRevision: entry.fencingRevision } : {}),
          enabled: false,
          input: entry.input,
          ...(entry.overlap !== undefined ? { overlap: entry.overlap } : {}),
          ...(entry.maxRunAgeMs !== undefined ? { maxRunAgeMs: entry.maxRunAgeMs } : {}),
        },
        deserializeWorkflowScheduleMetadata(entry.metadata),
      );
      if (result.state === 'removed') disabled += 1;
      else if (result.state === 'stale') stale += 1;
    });
  }

  if (pruneOrphans && options.contracts.length > 0) {
    const storeAvailable = options.store.isAvailable ? await options.store.isAvailable() : true;
    if (!storeAvailable) {
      pruneSkippedReason = 'store-unavailable';
    } else {
      const listSchedules = options.listSchedules
        ?? (options.runtime.listSchedules ? options.runtime.listSchedules.bind(options.runtime) : undefined);
      if (listSchedules) {
        const allowedContracts = new Set(options.contracts);
        const existing = await listSchedules(options.contracts);
        // Re-check store availability and active rows after listing provider schedules so
        // schedules created concurrently during rehydration are never misclassified as orphans.
        const stillAvailable = options.store.isAvailable ? await options.store.isAvailable() : true;
        if (!stillAvailable) {
          pruneSkippedReason = 'store-unavailable';
        } else {
          const freshActive = await options.store.listActiveForContracts(options.contracts);
          const currentActiveKeys = new Set([
            ...activeKeys,
            ...freshActive.map((entry) => scheduleKey(entry.contract, entry.scheduleId)),
          ]);
          const seenOrphans = new Set<string>();
          const orphans = existing.filter((entry) => {
            if (!entry.enabled || !allowedContracts.has(entry.contract)) return false;
            const key = scheduleKey(entry.contract, entry.id);
            if (currentActiveKeys.has(key) || disabledKeys.has(key) || seenOrphans.has(key)) return false;
            seenOrphans.add(key);
            return true;
          });
          await runBounded(orphans, async (entry) => {
            const latestActive = await options.store.listActiveForContracts([entry.contract]);
            if (latestActive.some((row) => row.contract === entry.contract && row.scheduleId === entry.id)) {
              return;
            }
            const result = await options.runtime.reconcileSchedule(
              entry.contract,
              {
                id: entry.id,
                expression: '0 0 * * *',
                revision: entry.revision ? `${entry.revision}:orphan-pruned` : 'orphan-pruned',
                ...(entry.fencingRevision !== undefined ? { fencingRevision: entry.fencingRevision } : {}),
                enabled: false,
                input: {},
              },
            );
            if (result.state === 'removed') pruned += 1;
            else if (result.state === 'stale') stale += 1;
          });
        }
      }
    }
  }

  return {
    total: active.length,
    rehydrated,
    unchanged,
    stale,
    ...(syncDisabled ? { disabled } : {}),
    ...(pruneOrphans ? { pruned } : {}),
    ...(pruneSkippedReason ? { pruneSkippedReason } : {}),
  };
}
