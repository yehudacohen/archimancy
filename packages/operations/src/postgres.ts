// typecast-file-boundary: PostgreSQL authority rows are structurally decoded before being restored to repository state and receipt contracts.

import { types } from 'node:util';
import { createOwnerAsyncLocalStorage } from './owner-async-local-storage.js';
import type {
  ApplicationApprovalRecord,
  ApplicationAuditEvent,
  ApplicationDelegationRecord,
  ApplicationGrantRecord,
  ApplicationGrantRequestRecord,
  ApplicationGrantReservation,
  ApplicationOperationCatalog,
  ApplicationOperationId,
  ApplicationOutcomeDefinition,
  ApplicationPermissionRecord,
  ApplicationRevocationTombstone,
  ApplicationRoleAssignmentRecord,
  ApplicationRoleRecord,
} from '@archimancy/core';
import { withPostgresSharedSchema } from '@archimancy/runtime/postgres-schema';
import type {
  ApplicationAuthorityRepository,
  ApplicationAuthoritySnapshot,
} from './authority.js';
import type {
  ApplicationActiveOperationCatalogHeader,
  ApplicationCatalogReferenceSnapshot,
  ApplicationOperationCatalogRepository,
} from './catalog.js';
import { registerCatalogCacheControl } from './catalog-cache-control.js';
import { bumpRevision, ensureRevisionRow } from './postgres-authority-revision.js';

export interface ApplicationAuthorityPostgresTransaction {
  unsafe(query: string, parameters?: readonly unknown[]): Promise<readonly Record<string, unknown>[]>;
  json?(value: unknown): unknown;
}

export interface ApplicationAuthorityPostgresSql extends ApplicationAuthorityPostgresTransaction {
  begin<T>(work: (transaction: ApplicationAuthorityPostgresTransaction) => Promise<T>): Promise<T>;
}

type AuthorityRecord =
  | ApplicationPermissionRecord
  | ApplicationRoleRecord
  | ApplicationRoleAssignmentRecord
  | ApplicationGrantRecord
  | ApplicationDelegationRecord
  | ApplicationGrantRequestRecord
  | ApplicationApprovalRecord
  | ApplicationOutcomeDefinition
  | ApplicationGrantReservation
  | ApplicationRevocationTombstone;

/** The record kinds an authority snapshot holds, in snapshot order. */
const authoritySnapshotKinds = ['permission', 'role', 'roleAssignment', 'grant', 'delegation', 'request', 'approval', 'outcome', 'reservation', 'tombstone'] as const;

export interface PostgresApplicationOperationCatalogRepositoryOptions {
  /**
   * Bounded in-process TTL for non-transactional catalog header/revision
   * lookups (defaults to 2000ms). Transactional reads always query PostgreSQL
   * directly, and `put()` immediately invalidates all repositories sharing the
   * same SQL handle. Set to `0` to disable TTL caching.
   */
  readonly headerCacheTtlMs?: number;
  readonly now?: () => number;
}

const DEFAULT_CATALOG_HEADER_CACHE_TTL_MS = 2_000;
const catalogRepositoriesBySql = new WeakMap<ApplicationAuthorityPostgresSql, Set<PostgresApplicationOperationCatalogRepository>>();

interface CachedHeaderEntry<T> {
  readonly value: T;
  readonly expiresAtMs: number;
}
/** The snapshot records of a repository's cache, by kind and id, and the latest change position among them. */
interface CachedAuthorityRecords {
  readonly revision: string;
  readonly position: bigint;
  readonly byKind: ReadonlyMap<string, ReadonlyMap<string, AuthorityRecord>>;
  readonly snapshot: ApplicationAuthoritySnapshot;
}

function guardedAuthorityRelationSql(relationName: string, ddl: string): string {
  const trimmed = ddl.trim().replace(/;+$/u, '');
  return `DO $archimancy_authority_ddl$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = current_schema() AND c.relname = '${relationName}'
  ) THEN
    ${trimmed};
  END IF;
END
$archimancy_authority_ddl$`;
}

export const applicationAuthorityPostgresSchemaStatements = [
  guardedAuthorityRelationSql('archimancy_authority_revisions', `CREATE TABLE IF NOT EXISTS archimancy_authority_revisions (
    application text PRIMARY KEY,
    revision bigint NOT NULL DEFAULT 0
  )`),
  guardedAuthorityRelationSql('archimancy_authority_records', `CREATE TABLE IF NOT EXISTS archimancy_authority_records (
    application text NOT NULL,
    kind text NOT NULL,
    id text NOT NULL,
    document jsonb NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now(),
    change_position bigint,
    PRIMARY KEY (application, kind, id)
  )`),
  guardedAuthorityRelationSql('archimancy_authority_audit', `CREATE TABLE IF NOT EXISTS archimancy_authority_audit (
    application text NOT NULL,
    id text NOT NULL,
    document jsonb NOT NULL,
    occurred_at timestamptz NOT NULL,
    PRIMARY KEY (application, id)
  )`),
  guardedAuthorityRelationSql('archimancy_authority_audit_occurred_at_idx', `CREATE INDEX IF NOT EXISTS archimancy_authority_audit_occurred_at_idx
   ON archimancy_authority_audit (application, occurred_at)`),
  guardedAuthorityRelationSql('archimancy_authority_audit_occurred_at_keyset_idx', `CREATE INDEX IF NOT EXISTS archimancy_authority_audit_occurred_at_keyset_idx
   ON archimancy_authority_audit (occurred_at, application, id)`),
  guardedAuthorityRelationSql('archimancy_operation_catalogs', `CREATE TABLE IF NOT EXISTS archimancy_operation_catalogs (
    application text NOT NULL,
    revision text NOT NULL,
    state text NOT NULL DEFAULT 'proposed',
    digest text NOT NULL DEFAULT '',
    document jsonb NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (application, revision)
  )`),
  `DO $archimancy_catalogs_header_cols$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_attribute
    WHERE attrelid = 'archimancy_operation_catalogs'::regclass
      AND attname = 'state'
      AND NOT attisdropped
  ) THEN
    ALTER TABLE archimancy_operation_catalogs ADD COLUMN state text;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_attribute
    WHERE attrelid = 'archimancy_operation_catalogs'::regclass
      AND attname = 'digest'
      AND NOT attisdropped
  ) THEN
    ALTER TABLE archimancy_operation_catalogs ADD COLUMN digest text;
  END IF;
END
$archimancy_catalogs_header_cols$`,
  `DO $archimancy_catalogs_header_backfill$
BEGIN
  IF EXISTS (
    SELECT 1 FROM archimancy_operation_catalogs
    WHERE state IS NULL OR digest IS NULL
    LIMIT 1
  ) THEN
    UPDATE archimancy_operation_catalogs
    SET state = COALESCE(state, document->>'state', 'proposed'),
        digest = COALESCE(digest, document->>'digest', '')
    WHERE state IS NULL OR digest IS NULL;
  END IF;
END
$archimancy_catalogs_header_backfill$`,
  guardedAuthorityRelationSql('archimancy_operation_catalogs_application_state_idx', `CREATE INDEX IF NOT EXISTS archimancy_operation_catalogs_application_state_idx
   ON archimancy_operation_catalogs (application, state, revision) INCLUDE (digest)`),
  guardedAuthorityRelationSql('archimancy_operation_catalog_references', `CREATE TABLE IF NOT EXISTS archimancy_operation_catalog_references (
    application text NOT NULL,
    revision text NOT NULL,
    kind text NOT NULL,
    reference_id text NOT NULL,
    operation_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
    PRIMARY KEY (application, revision, kind, reference_id)
  )`),
  // Every write of an authority snapshot record takes a new change position, so a
  // cached snapshot reloads only the records written after the ones it holds.
  // Snapshot writers are serialized by the per-application authority lock, so
  // positions of those records commit in order.
  // Guard ALTER/trigger/OWNED BY statements with catalog checks so steady-state
  // startup preparation takes no ACCESS EXCLUSIVE / SHARE ROW EXCLUSIVE table
  // locks, and order archimancy_authority_records before archimancy_operation_catalog_references
  // to match DML lock order during first-time upgrades.
  `DO $archimancy_authority_change_col$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_attribute
    WHERE attrelid = 'archimancy_authority_records'::regclass
      AND attname = 'change_position'
      AND NOT attisdropped
  ) THEN
    ALTER TABLE archimancy_authority_records ADD COLUMN change_position bigint;
  END IF;
END
$archimancy_authority_change_col$`,
  `DO $archimancy_authority_change_seq$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = current_schema() AND c.relname = 'archimancy_authority_records_change_position_seq'
  ) THEN
    CREATE SEQUENCE archimancy_authority_records_change_position_seq OWNED BY archimancy_authority_records.change_position;
  END IF;
END
$archimancy_authority_change_seq$`,
  `CREATE OR REPLACE FUNCTION archimancy_authority_records_change_position() RETURNS trigger LANGUAGE plpgsql AS $archimancy_authority_change$
BEGIN
  NEW.change_position := nextval('archimancy_authority_records_change_position_seq');
  RETURN NEW;
END
$archimancy_authority_change$`,
  `DO $archimancy_authority_change_trigger$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_trigger
    WHERE tgrelid = 'archimancy_authority_records'::regclass
      AND tgname = 'archimancy_authority_records_change_position'
      AND NOT tgisinternal
  ) THEN
    CREATE TRIGGER archimancy_authority_records_change_position
     BEFORE INSERT OR UPDATE ON archimancy_authority_records
     FOR EACH ROW WHEN (NEW.kind IN (${authoritySnapshotKinds.map(kind => `'${kind}'`).join(', ')}))
     EXECUTE FUNCTION archimancy_authority_records_change_position();
  END IF;
END
$archimancy_authority_change_trigger$`,
  guardedAuthorityRelationSql('archimancy_authority_records_change_position_idx', `CREATE INDEX IF NOT EXISTS archimancy_authority_records_change_position_idx
   ON archimancy_authority_records (application, change_position) WHERE change_position IS NOT NULL`),
  `DO $archimancy_catalog_refs_ops_col$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_attribute
    WHERE attrelid = 'archimancy_operation_catalog_references'::regclass
      AND attname = 'operation_ids'
      AND NOT attisdropped
  ) THEN
    ALTER TABLE archimancy_operation_catalog_references
     ADD COLUMN operation_ids jsonb NOT NULL DEFAULT '[]'::jsonb;
  END IF;
END
$archimancy_catalog_refs_ops_col$`,
] as const;

export async function prepareApplicationAuthorityPostgres(sql: ApplicationAuthorityPostgresSql): Promise<void> {
  await withPostgresSharedSchema<ApplicationAuthorityPostgresTransaction>(sql, {}, async sql => {
  for (const statement of applicationAuthorityPostgresSchemaStatements) await sql.unsafe(statement);

  });
}

/**
 * Canonical authority repository. Every service transaction takes the
 * application's PostgreSQL advisory transaction lock: shared to read authority
 * (authorize, revalidate, append audit, pin catalog references), exclusive
 * before writing an authority record (a grant, revocation, reservation or
 * approval transition) and bumping the revision. So any number of commands of
 * an application check authority concurrently, across replicas, while a write
 * still waits for every transaction that read the authority it changes, and
 * reservations and revision writes stay serialized.
 */
type ActivePostgresTransaction = {
  readonly sql: ApplicationAuthorityPostgresTransaction;
  mutated: boolean;
  /** Whether a record this transaction wrote changed authority, beyond its catalog and authority revision stamps. */
  authorityChanged?: boolean;
  /** Whether this transaction holds the application's lock exclusively (a write) or shared (a read). */
  exclusive: boolean;
};

/** Attempts of a repository's own transaction whose shared-to-exclusive upgrade PostgreSQL chose as a deadlock victim. */
const authorityUpgradeAttempts = 4;

function isPostgresDeadlock(error: unknown): boolean {
  const seen = new Set<unknown>();
  for (let current: unknown = error; current && typeof current === 'object' && !seen.has(current);
    current = Reflect.get(current, 'cause')) {
    seen.add(current);
    if (Reflect.get(current, 'code') === '40P01') return true;
  }
  return false;
}

/** Takes the application's lock exclusively in a transaction that holds it shared; a write needs it exclusively. */
async function upgradeApplicationLock(active: ActivePostgresTransaction, key: string): Promise<void> {
  if (active.exclusive) return;
  await active.sql.unsafe('SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended($1, 0))', [key]);
  active.exclusive = true;
}

type CachedCatalogEntry = {
  readonly state: string;
  readonly digest: string;
  readonly catalog: ApplicationOperationCatalog;
};

const MAX_CACHED_CATALOGS = 64;
const MAX_NON_ACTIVE_GET_CACHED = 2;

type SharedAuthoritySnapshotState = {
  cachedRecords: CachedAuthorityRecords | undefined;
  inflightRevision: Promise<string> | undefined;
  inflightSnapshot: Promise<ApplicationAuthoritySnapshot> | undefined;
};

const sharedAuthoritySnapshots = new WeakMap<ApplicationAuthorityPostgresSql, Map<string, SharedAuthoritySnapshotState>>();

function sharedAuthorityState(
  sql: ApplicationAuthorityPostgresSql,
  application: string,
): SharedAuthoritySnapshotState {
  let byApplication = sharedAuthoritySnapshots.get(sql);
  if (!byApplication) {
    byApplication = new Map();
    sharedAuthoritySnapshots.set(sql, byApplication);
  }
  let state = byApplication.get(application);
  if (!state) {
    state = { cachedRecords: undefined, inflightRevision: undefined, inflightSnapshot: undefined };
    byApplication.set(application, state);
  }
  return state;
}

const activeAuthorityTransactions = createOwnerAsyncLocalStorage<ActivePostgresTransaction>();
const activeAuthorityPublicPolicyPublications = createOwnerAsyncLocalStorage<boolean>();
const activeCatalogTransactions = createOwnerAsyncLocalStorage<ActivePostgresTransaction>();

export class PostgresApplicationAuthorityRepository implements ApplicationAuthorityRepository {
  readonly #sql: ApplicationAuthorityPostgresSql;
  readonly #application: string;
  readonly #shared: SharedAuthoritySnapshotState;
  readonly #observePreparation: ((point: string) => void) | undefined;
  readonly #clearPreparation: (() => void) | undefined;
  readonly #readOnly: boolean;
  #observationSequence = 0;

  constructor(
    sql: ApplicationAuthorityPostgresSql,
    application: string,
    observePreparation?: (point: string) => void,
    clearPreparation?: () => void,
    options: { readonly readOnly?: boolean } = {},
  ) {
    if (!application.trim()) throw new Error('PostgreSQL authority repository requires a non-empty application name.');
    this.#sql = sql;
    this.#application = application;
    this.#shared = sharedAuthorityState(sql, application);
    this.#observePreparation = observePreparation;
    this.#clearPreparation = clearPreparation;
    this.#readOnly = options.readOnly === true;
  }

  #observe(point: string): number {
    const sequence = ++this.#observationSequence;
    try { this.#observePreparation?.(point); } catch { /* Observation cannot change SQL or primary failure. */ }
    return sequence;
  }

  #clear(sequence: number): void {
    if (sequence !== this.#observationSequence) return;
    try { this.#clearPreparation?.(); } catch { /* Cleanup cannot change SQL or its exact failure. */ }
  }

  async #observed<T>(point: string, work: () => Promise<T>): Promise<T> {
    const sequence = this.#observe(point);
    try { return await work(); } finally { this.#clear(sequence); }
  }

  /** Deployment-only policy DATA publication through the existing canonical
   * publisher. Possessing a policy/digest grants no SQL or runtime authority.
   * A compiler-private caller binds genuine selected provenance before this
   * seam; the original publisher verifies the actual active catalog and CAS
   * in its own outer transaction. Never nest it in an unrelated transaction. */
  async publishPublicInvocationPolicies(
    binding: { readonly application: string; readonly catalogRevision: string; readonly catalogDigest: string; readonly policySetDigest: string },
    encodedSet: string,
    encodedPreviousDigests?: string,
  ): Promise<{ readonly changed: boolean; readonly catalogRevision: string; readonly authorityRevision: string; readonly policySetDigest: string }> {
    if (activeAuthorityTransactions.get(this) || activeAuthorityPublicPolicyPublications.get(this) || !binding || types.isProxy(binding)
      || ![Object.prototype, null].includes(Object.getPrototypeOf(binding))) throw new Error('PUBLIC_INVOCATION_UNAVAILABLE');
    const keys = Reflect.ownKeys(binding), descriptors = Object.getOwnPropertyDescriptors(binding);
    if (keys.length !== 4 || keys.some(key => typeof key !== 'string'
      || !['application', 'catalogRevision', 'catalogDigest', 'policySetDigest'].includes(key)
      || !Object.hasOwn(descriptors[key] ?? {}, 'value'))) throw new Error('PUBLIC_INVOCATION_UNAVAILABLE');
    const text = (key: 'application' | 'catalogRevision' | 'catalogDigest' | 'policySetDigest'): string => {
      const value: unknown = descriptors[key]?.value;
      if (typeof value !== 'string') throw new Error('PUBLIC_INVOCATION_UNAVAILABLE');
      return value;
    };
    const selected = Object.freeze({ application: text('application'), catalogRevision: text('catalogRevision'),
      catalogDigest: text('catalogDigest'), policySetDigest: text('policySetDigest') });
    if (selected.application !== this.#application || typeof encodedSet !== 'string'
      || (encodedPreviousDigests !== undefined && typeof encodedPreviousDigests !== 'string')) throw new Error('PUBLIC_INVOCATION_UNAVAILABLE');
    return activeAuthorityPublicPolicyPublications.run(this, true, async () => {
      // static-import-exception: the policy publisher loads only when publication runs.
      const { PostgresPublicInvocationPolicyPublisher } = await import('./public-invocation-policy-publisher.js');
      return new PostgresPublicInvocationPolicyPublisher(this.#sql, selected).publishSet(encodedSet, encodedPreviousDigests);
    });
  }

  async prepare(mode: 'migrate' | 'verify' = 'migrate'): Promise<void> {
    if (mode === 'verify') {
      await this.#sql.unsafe('SELECT application, revision FROM archimancy_authority_revisions LIMIT 0');
      await this.#sql.unsafe('SELECT application, kind, id, document, change_position FROM archimancy_authority_records LIMIT 0');
      await this.#sql.unsafe('SELECT application, id, document, occurred_at FROM archimancy_authority_audit LIMIT 0');
      await this.#sql.unsafe('SELECT application, revision, document FROM archimancy_operation_catalogs LIMIT 0');
      await this.#sql.unsafe('SELECT application, revision, kind, reference_id, operation_ids FROM archimancy_operation_catalog_references LIMIT 0');
      return;
    }
    await prepareApplicationAuthorityPostgres(this.#sql);
  }

  /**
   * Binds authority reads and writes to an already-open application
   * transaction. This is the pre-commit seam used by transactional model
   * operations: revocation is checked in the same PostgreSQL transaction that
   * will commit the model and outbox effects.
   */
  async withinTransaction<T>(
    transaction: ApplicationAuthorityPostgresTransaction,
    work: () => Promise<T>,
  ): Promise<T> {
    return this.#within(transaction, work, false);
  }

  /**
   * As `withinTransaction`, holding the application's authority lock exclusively from the start: for a caller that
   * writes authority records with its own SQL (public invocation capacity and policies) rather than through this
   * repository.
   */
  async withinExclusiveTransaction<T>(
    transaction: ApplicationAuthorityPostgresTransaction,
    work: () => Promise<T>,
  ): Promise<T> {
    return this.#within(transaction, work, true);
  }

  async #within<T>(transaction: ApplicationAuthorityPostgresTransaction, work: () => Promise<T>, exclusive: boolean): Promise<T> {
    const active = activeAuthorityTransactions.get(this);
    if (active) {
      if (exclusive) await upgradeApplicationLock(active, this.#lockKey);
      return work();
    }
    await transaction.unsafe(exclusive
      ? 'SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended($1, 0))'
      : 'SELECT pg_catalog.pg_advisory_xact_lock_shared(pg_catalog.hashtextextended($1, 0))', [this.#lockKey]);
    return this.#scope(transaction, exclusive, work);
  }

  /**
   * Runs `work` as the repository's transaction scope. The application's authority revision advances once in it, at
   * the first record it writes that changes authority: consumers bind to the revision, so a deploy that only restamps
   * records with a new catalog revision must not look like an authority change, and a change of many records is one.
   */
  #scope<T>(sql: ApplicationAuthorityPostgresTransaction, exclusive: boolean, work: () => Promise<T>): Promise<T> {
    return activeAuthorityTransactions.run(this, { sql, mutated: false, exclusive }, work);
  }

  get #lockKey(): string {
    return `archimancy.authority:${this.#application}`;
  }

  async currentRevision(): Promise<string> {
    const inTransaction = activeAuthorityTransactions.get(this) !== undefined;
    if (!inTransaction && this.#shared.inflightRevision) return this.#shared.inflightRevision;
    const read = async (): Promise<string> => {
      const revisionRows = await this.#current().unsafe(
        'SELECT revision FROM archimancy_authority_revisions WHERE application = $1',
        [this.#application],
      );
      return String(revisionRows[0]?.revision ?? 0);
    };
    if (inTransaction) return read();
    const promise = read();
    this.#shared.inflightRevision = promise;
    return promise.finally(() => {
      if (this.#shared.inflightRevision === promise) this.#shared.inflightRevision = undefined;
    });
  }

  async snapshot(): Promise<ApplicationAuthoritySnapshot> {
    const active = activeAuthorityTransactions.get(this);
    if (!active && this.#shared.inflightSnapshot) return this.#shared.inflightSnapshot;
    const load = async (): Promise<ApplicationAuthoritySnapshot> => {
      const sql = this.#current();
      const txMutated = active?.mutated === true;
      // Keep transaction-bound reads sequential. Some PostgreSQL adapters allow
      // parallel queries on a pool but not on one checked-out transaction
      // connection; the authority snapshot must work with either contract.
      // `unwritten`: this database transaction has written nothing yet, by any binding, repository or statement
      // (PostgreSQL assigns a transaction id at its first write), so what it reads is committed state.
      const revisionRows = await sql.unsafe(
        `SELECT revision, (SELECT max(change_position) FROM archimancy_authority_records
           WHERE application = $1 AND change_position IS NOT NULL)::text AS position,
           pg_current_xact_id_if_assigned() IS NULL AS unwritten
         FROM archimancy_authority_revisions WHERE application = $1`,
        [this.#application],
      );
      const revision = String(revisionRows[0]?.revision ?? 0);
      const newest = revisionRows[0]?.position;
      const committed = !txMutated && revisionRows[0]?.unwritten === true;
      const cached = this.#shared.cachedRecords;
      // Every record write takes a new change position inside an advisory-locked transaction, whether or not it
      // changed authority (and so the revision). When this transaction has not written, a matching revision and
      // newest position prove the cached snapshot is current: no record is read.
      if (!txMutated && revision !== '0' && cached?.revision === revision
        && (newest === null || newest === undefined ? 0n : BigInt(String(newest))) === cached.position) return cached.snapshot;
      // Otherwise read only the records written after the cached ones, or every
      // record the first time. A transaction that wrote authority reads its own
      // writes the same way but never publishes them to the shared cache.
      // Deliberate: a transaction whose view is older than the shared snapshot still gets the newer committed
      // authority, so a revocation takes effect even for a transaction that started before it.
      const rows = cached
        ? await sql.unsafe(
          `SELECT kind, id, document, change_position FROM archimancy_authority_records
           WHERE application = $1 AND change_position > $2::bigint
           ORDER BY change_position`,
          [this.#application, cached.position.toString()],
        )
        : await sql.unsafe(
          `SELECT kind, id, document, change_position FROM archimancy_authority_records
           WHERE application = $1
             AND kind IN (${authoritySnapshotKinds.map(kind => `'${kind}'`).join(', ')})
           ORDER BY kind, id`,
          [this.#application],
        );
      const byKind = new Map<string, Map<string, AuthorityRecord>>(
        authoritySnapshotKinds.map(kind => [kind, new Map(cached?.byKind.get(kind) ?? [])]),
      );
      let position = cached?.position ?? 0n;
      for (const row of rows) {
        const kind = String(row.kind ?? '');
        byKind.get(kind)?.set(String(row.id ?? ''), jsonDocument<AuthorityRecord>(row.document));
        if (row.change_position !== null && row.change_position !== undefined) {
          const changed = BigInt(String(row.change_position));
          if (changed > position) position = changed;
        }
      }
      const ordered = (kind: string): AuthorityRecord[] => {
        const values = byKind.get(kind) ?? new Map<string, AuthorityRecord>();
        return [...values.keys()].sort(compareText).map(id => values.get(id) as AuthorityRecord);
      };
      const listed = new Map<string, AuthorityRecord[]>(authoritySnapshotKinds.map(kind => [kind, ordered(kind)]));
      const snapshot: ApplicationAuthoritySnapshot = Object.freeze({
        revision,
        permissions: Object.freeze(records<ApplicationPermissionRecord>(listed, 'permission')),
        roles: Object.freeze(records<ApplicationRoleRecord>(listed, 'role')),
        roleAssignments: Object.freeze(records<ApplicationRoleAssignmentRecord>(listed, 'roleAssignment')),
        grants: Object.freeze(records<ApplicationGrantRecord>(listed, 'grant')),
        delegations: Object.freeze(records<ApplicationDelegationRecord>(listed, 'delegation')),
        requests: Object.freeze(records<ApplicationGrantRequestRecord>(listed, 'request')),
        approvals: Object.freeze(records<ApplicationApprovalRecord>(listed, 'approval')),
        outcomes: Object.freeze(records<ApplicationOutcomeDefinition>(listed, 'outcome')),
        reservations: Object.freeze(records<ApplicationGrantReservation>(listed, 'reservation')),
        tombstones: Object.freeze(records<ApplicationRevocationTombstone>(listed, 'tombstone')),
      });
      // Only committed state is shared: a snapshot read inside a transaction that has written may hold writes that
      // roll back, whichever binding made them. And the shared snapshot only moves forward: a reader that sees an
      // older committed state (REPEATABLE READ, or a transaction that started earlier) and finishes later must not
      // replace a newer one. Every record write takes a new position, so a later position is a later state.
      const published = this.#shared.cachedRecords;
      if (committed && revision !== '0' && (!published || position >= published.position)) {
        this.#shared.cachedRecords = Object.freeze({ revision, position, byKind, snapshot });
      }
      return snapshot;
    };
    if (active) return load();
    const promise = load();
    this.#shared.inflightSnapshot = promise;
    return promise.finally(() => {
      if (this.#shared.inflightSnapshot === promise) this.#shared.inflightSnapshot = undefined;
    });
  }

  putPermission(record: ApplicationPermissionRecord): Promise<void> { return this.#put('permission', record); }
  putRole(record: ApplicationRoleRecord): Promise<void> { return this.#put('role', record); }
  putRoleAssignment(record: ApplicationRoleAssignmentRecord): Promise<void> { return this.#put('roleAssignment', record); }
  putGrant(record: ApplicationGrantRecord): Promise<void> { return this.#put('grant', record); }
  putDelegation(record: ApplicationDelegationRecord): Promise<void> { return this.#put('delegation', record); }
  putRequest(record: ApplicationGrantRequestRecord): Promise<void> { return this.#put('request', record); }
  putApproval(record: ApplicationApprovalRecord): Promise<void> { return this.#put('approval', record); }
  putOutcome(record: ApplicationOutcomeDefinition): Promise<void> { return this.#put('outcome', record); }
  putReservation(record: ApplicationGrantReservation): Promise<void> { return this.#put('reservation', record); }
  putTombstone(record: ApplicationRevocationTombstone): Promise<void> { return this.#put('tombstone', record); }

  async putCatalogReference(
    revision: string,
    kind: 'grant' | 'envelope' | 'workflow' | 'session',
    referenceId: string,
    operationIds: readonly ApplicationOperationId[] = [],
  ): Promise<void> {
    await this.#mutate(false, async (sql) => {
      await sql.unsafe(
        `INSERT INTO archimancy_operation_catalog_references (application, revision, kind, reference_id, operation_ids)
         VALUES ($1, $2, $3, $4, $5::text::jsonb)
         ON CONFLICT (application, revision, kind, reference_id)
         DO UPDATE SET operation_ids = EXCLUDED.operation_ids`,
        [this.#application, revision, kind, referenceId, jsonParameter(sql, [...new Set(operationIds)].sort())],
      );
    });
  }

  async removeCatalogReference(
    revision: string,
    kind: 'grant' | 'envelope' | 'workflow' | 'session',
    referenceId: string,
  ): Promise<void> {
    await this.#mutate(false, async (sql) => {
      await sql.unsafe(
        `DELETE FROM archimancy_operation_catalog_references
         WHERE application = $1 AND revision = $2 AND kind = $3 AND reference_id = $4`,
        [this.#application, revision, kind, referenceId],
      );
    });
  }

  async appendAudit(event: ApplicationAuditEvent): Promise<void> {
    await this.#mutate(false, async (sql) => {
      await sql.unsafe(
        `INSERT INTO archimancy_authority_audit (application, id, document, occurred_at)
         VALUES ($1, $2, $3::text::jsonb, $4::timestamptz)
         ON CONFLICT (application, id) DO NOTHING`,
        [this.#application, event.id, jsonParameter(sql, event), event.occurredAt],
      );
    });
  }

  /**
   * Cold manifest reconciliation has one canonical lock winner. Followers
   * release their try-lock transactions before polling a committed snapshot
   * outside any transaction so concurrent pod rollouts never queue behind an
   * exclusive advisory lock. Ordinary mutations keep `transaction()` unchanged.
   */
  async preparationTransaction<T>(
    ready: () => Promise<T | undefined>,
    work: () => Promise<T>,
    timeoutMs = 90_000,
  ): Promise<T> {
    if (activeAuthorityTransactions.get(this)) return work();
    const deadline = Date.now() + timeoutMs;
    let sequence = this.#observe('preparation-poll');
    const assertDeadline = () => {
      if (Date.now() >= deadline) throw new Error('APPLICATION_AUTHORITY_PREPARATION_TIMEOUT');
    };
    try {
      for (;;) {
        assertDeadline();
        const prepared = await ready();
        assertDeadline();
        if (prepared !== undefined) return prepared;
        sequence = this.#observe('connection-acquisition');
        let attempt: { readonly acquired: false } | { readonly acquired: true; readonly value: T };
        try {
          attempt = await this.#sql.begin(async (transaction) => {
            const remainingMs = Math.max(1, Math.trunc(deadline - Date.now()));
            // Non-blocking writer election keeps concurrent pod rollouts from
            // queuing 35 connections behind one preparation, while letting the
            // single elected writer enter PostgreSQL's FIFO exclusive lock queue
            // so overlapping ShareLock readers never starve it.
            const rows = await this.#observed('advisory-try-lock', () => transaction.unsafe(
              `SELECT pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtextextended($1, 0)) AS acquired,
                      pg_catalog.set_config('statement_timeout', '${remainingMs}ms', true) AS statement_timeout,
                      pg_catalog.set_config('lock_timeout', '${remainingMs}ms', true) AS lock_timeout`,
              [`archimancy.authority.prepare:${this.#application}`],
            ));
            assertDeadline();
            if (rows[0]?.acquired !== true) return { acquired: false } as const;
            await this.#observed('advisory-lock', () => transaction.unsafe(
              'SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended($1, 0))',
              [`archimancy.authority:${this.#application}`],
            ));
            await transaction.unsafe("SELECT pg_catalog.set_config('lock_timeout', '0', true) AS lock_timeout");
            assertDeadline();
            await ensureRevisionRow(transaction, this.#application);
            const value = await this.#observed('transaction-work', () => this.#scope(transaction, true, work));
            sequence = this.#observe('commit');
            return { acquired: true, value } as const;
          });
        } catch (error) {
          if (isPostgresTimeoutError(error)) {
            throw new Error('APPLICATION_AUTHORITY_PREPARATION_TIMEOUT');
          }
          throw error;
        }
        if (attempt.acquired) return attempt.value;
        sequence = this.#observe('preparation-poll');
        assertDeadline();
        await new Promise((resolve) => setTimeout(resolve, Math.min(25, deadline - Date.now())));
      }
    } finally {
      this.#clear(sequence);
    }
  }

  /** Runs `work` inside a read-only snapshot with zero inserts, locks, or revision initialization. */
  async readOnlyTransaction<T>(work: () => Promise<T>): Promise<T> {
    if (activeAuthorityTransactions.get(this)) return work();
    return this.#sql.begin(async (transaction) => {
      await transaction.unsafe('SET TRANSACTION READ ONLY');
      return this.#scope(transaction, false, work);
    });
  }

  /** Runs `work` in its own transaction holding the authority lock shared; a write in it takes the lock exclusively. */
  async transaction<T>(work: () => Promise<T>): Promise<T> {
    if (this.#readOnly) {
      throw new Error('AUTHORITY_READ_ONLY_MUTATION_FORBIDDEN: write transactions cannot run on a read-only authority runtime.');
    }
    return this.#transaction(work, false);
  }

  async #transaction<T>(work: () => Promise<T>, exclusive: boolean): Promise<T> {
    if (this.#readOnly) {
      throw new Error('AUTHORITY_READ_ONLY_MUTATION_FORBIDDEN: write transactions cannot run on a read-only authority runtime.');
    }
    if (activeAuthorityTransactions.get(this)) return work();
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await this.#sql.begin(async (transaction) => {
          await transaction.unsafe(exclusive
            ? 'SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended($1, 0))'
            : 'SELECT pg_catalog.pg_advisory_xact_lock_shared(pg_catalog.hashtextextended($1, 0))', [this.#lockKey]);
          await ensureRevisionRow(transaction, this.#application);
          return this.#scope(transaction, exclusive, work);
        });
      } catch (error) {
        // Two readers that both start writing wait on each other's shared lock; PostgreSQL ends one of them.
        // The work is the repository's own SQL, rolled back with its transaction, so it runs again.
        if (attempt >= authorityUpgradeAttempts || !isPostgresDeadlock(error)) throw error;
      }
    }
  }

  async #put(kind: string, record: AuthorityRecord): Promise<void> {
    await this.#mutate(true, async (sql) => {
      // An identical record is not written again (no row returns). A record that differs only in its catalog and
      // authority revision stamps, or in what it keeps for draining revisions (always narrowed with its own fields), is
      // written (reads match records to catalogs by them) but changes no authority; the RETURNING subquery reads the
      // record as it was before this statement.
      const rows = await sql.unsafe(
        `INSERT INTO archimancy_authority_records (application, kind, id, document, updated_at)
         VALUES ($1, $2, $3, $4::text::jsonb, now())
         ON CONFLICT (application, kind, id)
         DO UPDATE SET document = EXCLUDED.document, updated_at = now()
         WHERE archimancy_authority_records.document IS DISTINCT FROM EXCLUDED.document
         RETURNING true AS written, NOT EXISTS (
           SELECT 1 FROM archimancy_authority_records previous
           WHERE previous.application = $1 AND previous.kind = $2 AND previous.id = $3
             AND previous.document - 'catalogRevision' - 'authorityRevision' - 'priorRevisions'
               = $4::text::jsonb - 'catalogRevision' - 'authorityRevision' - 'priorRevisions'
         ) AS authority_changed`,
        [this.#application, kind, record.id, jsonParameter(sql, record)],
      );
      const active = activeAuthorityTransactions.get(this);
      if (!active) throw new Error('Authority record writes run inside the repository transaction.');
      if (rows[0]?.written === true) active.mutated = true;
      // The first authority change of the transaction advances the revision, so its own reads see the new one.
      if (rows[0]?.authority_changed === true && !active.authorityChanged) {
        active.authorityChanged = true;
        await bumpRevision(sql, this.#application);
      }
    });
  }

  /** A write: `exclusive` for an authority record and its revision, shared for audit and catalog-reference rows. */
  async #mutate(exclusive: boolean, work: (sql: ApplicationAuthorityPostgresTransaction) => Promise<void>): Promise<void> {
    if (this.#readOnly) {
      throw new Error('AUTHORITY_READ_ONLY_MUTATION_FORBIDDEN: mutating authority operations cannot run on a read-only authority runtime.');
    }
    const active = activeAuthorityTransactions.get(this);
    if (active) {
      if (exclusive) await upgradeApplicationLock(active, this.#lockKey);
      return work(active.sql);
    }
    await this.#transaction(async () => work(this.#current()), exclusive);
  }

  #current(): ApplicationAuthorityPostgresTransaction {
    return activeAuthorityTransactions.get(this)?.sql ?? this.#sql;
  }
}

export class PostgresApplicationOperationCatalogRepository implements ApplicationOperationCatalogRepository {
  readonly #sql: ApplicationAuthorityPostgresSql;
  readonly #catalogCache = new Map<string, CachedCatalogEntry & { validatedUntilMs?: number }>();
  readonly #activeHeadersCache = new Map<string, CachedHeaderEntry<readonly ApplicationActiveOperationCatalogHeader[]>>();
  readonly #servedHeadersCache = new Map<string, CachedHeaderEntry<readonly {
    readonly revision: string;
    readonly state: 'active' | 'draining';
    readonly digest: string;
  }[]>>();
  readonly #inflightActiveHeaders = new Map<string, Promise<readonly ApplicationActiveOperationCatalogHeader[]>>();
  readonly #inflightServedHeaders = new Map<string, Promise<readonly {
    readonly revision: string;
    readonly state: 'active' | 'draining';
    readonly digest: string;
  }[]>>();
  readonly #inflightGet = new Map<string, Promise<ApplicationOperationCatalog | undefined>>();
  readonly #headerCacheTtlMs: number;
  readonly #now: () => number;

  readonly #observePreparation: ((point: string) => void) | undefined;
  readonly #clearPreparation: (() => void) | undefined;
  #observationSequence = 0;

  constructor(
    sql: ApplicationAuthorityPostgresSql,
    observePreparation?: (point: string) => void,
    clearPreparation?: () => void,
    options: PostgresApplicationOperationCatalogRepositoryOptions = {},
  ) {
    this.#sql = sql;
    this.#observePreparation = observePreparation;
    this.#clearPreparation = clearPreparation;
    this.#headerCacheTtlMs = Math.max(0, Math.trunc(options.headerCacheTtlMs ?? DEFAULT_CATALOG_HEADER_CACHE_TTL_MS));
    this.#now = options.now ?? (() => Date.now());
    let peers = catalogRepositoriesBySql.get(sql);
    if (!peers) {
      peers = new Set();
      catalogRepositoriesBySql.set(sql, peers);
    }
    peers.add(this);
    registerCatalogCacheControl(this, {
      retainOnlyActive: (application, activeCatalog) => this.#retainOnlyActiveCached(application, activeCatalog),
      cachedRevisions: (application) => this.#cachedRevisions(application),
    });
  }

  #invalidateApplicationCaches(application: string, evictedRevision?: string): void {
    this.#activeHeadersCache.delete(application);
    this.#servedHeadersCache.delete(application);
    const prefix = `${application}\0`;
    for (const [key, entry] of this.#catalogCache) {
      if (!key.startsWith(prefix)) continue;
      if (evictedRevision !== undefined && key === `${prefix}${evictedRevision}`) {
        this.#catalogCache.delete(key);
      } else {
        entry.validatedUntilMs = 0;
      }
    }
  }

  #observe(point: string): number {
    const sequence = ++this.#observationSequence;
    try { this.#observePreparation?.(point); } catch { /* Observation cannot change SQL or primary failure. */ }
    return sequence;
  }
  #clear(sequence: number): void {
    // An older concurrent read cannot erase a newer observation.
    if (sequence !== this.#observationSequence) return;
    try { this.#clearPreparation?.(); } catch { /* Cleanup cannot change SQL or its exact failure. */ }
  }
  async #observed<T>(point: string, work: () => Promise<T>): Promise<T> {
    const sequence = this.#observe(point);
    try { return await work(); } finally { this.#clear(sequence); }
  }

  /** `verify` only checks the catalog tables the framework migration created; it issues no DDL. */
  async prepare(mode: 'migrate' | 'verify' = 'migrate'): Promise<void> {
    if (mode === 'verify') {
      await this.#sql.unsafe('SELECT application, revision, document FROM archimancy_operation_catalogs LIMIT 0');
      await this.#sql.unsafe('SELECT application, revision, kind, reference_id, operation_ids FROM archimancy_operation_catalog_references LIMIT 0');
      return;
    }
    await prepareApplicationAuthorityPostgres(this.#sql);
  }

  /**
   * Binds catalog reads and references to an already-open application transaction. It holds the application's
   * catalog lock shared, so concurrent transactions read the catalog and pin references together; staging or
   * activating a catalog in it takes the lock exclusively.
   */
  async withinTransaction<T>(
    application: string,
    transaction: ApplicationAuthorityPostgresTransaction,
    work: () => Promise<T>,
  ): Promise<T> {
    if (activeCatalogTransactions.get(this)) return work();
    await transaction.unsafe('SELECT pg_catalog.pg_advisory_xact_lock_shared(pg_catalog.hashtextextended($1, 0))', [`archimancy.catalog:${application}`]);
    return activeCatalogTransactions.run(this, { sql: transaction, mutated: false, exclusive: false }, work);
  }

  /** Existing list is one SELECT snapshot, including each predecessor and active row. */
  preparationSnapshot(application: string): Promise<readonly ApplicationOperationCatalog[]> {
    return this.list(application);
  }

  async activeHeaders(application: string): Promise<readonly ApplicationActiveOperationCatalogHeader[]> {
    const inTransaction = activeCatalogTransactions.get(this) !== undefined;
    if (!inTransaction && this.#headerCacheTtlMs > 0) {
      const cached = this.#activeHeadersCache.get(application);
      if (cached && this.#now() < cached.expiresAtMs) {
        return cached.value;
      }
    }
    if (!inTransaction) {
      const inflight = this.#inflightActiveHeaders.get(application);
      if (inflight) return inflight;
    }
    const read = () => this.#observed('catalog-read-active-header', async () => {
      const rows = await this.#current().unsafe(
        `SELECT revision, digest
         FROM archimancy_operation_catalogs
         WHERE application = $1 AND state = 'active'
         ORDER BY revision`,
        [application],
      );
      const headers = Object.freeze(rows.map((row) => Object.freeze({
        revision: String(row.revision ?? ''),
        digest: String(row.digest ?? ''),
      })));
      if (!inTransaction && this.#headerCacheTtlMs > 0) {
        this.#activeHeadersCache.set(application, {
          value: headers,
          expiresAtMs: this.#now() + this.#headerCacheTtlMs,
        });
      }
      return headers;
    });
    if (inTransaction) return read();
    const promise = read();
    this.#inflightActiveHeaders.set(application, promise);
    return promise.finally(() => {
      if (this.#inflightActiveHeaders.get(application) === promise) {
        this.#inflightActiveHeaders.delete(application);
      }
    });
  }

  async servedHeaders(application: string): Promise<readonly {
    readonly revision: string;
    readonly state: 'active' | 'draining';
    readonly digest: string;
  }[]> {
    const inTransaction = activeCatalogTransactions.get(this) !== undefined;
    if (!inTransaction && this.#headerCacheTtlMs > 0) {
      const cached = this.#servedHeadersCache.get(application);
      if (cached && this.#now() < cached.expiresAtMs) {
        return cached.value;
      }
    }
    if (!inTransaction) {
      const inflight = this.#inflightServedHeaders.get(application);
      if (inflight) return inflight;
    }
    const read = () => this.#observed('catalog-read-served-headers', async () => {
      const rows = await this.#current().unsafe(
        `SELECT revision, state, digest
         FROM archimancy_operation_catalogs
         WHERE application = $1 AND state IN ('active', 'draining')
         ORDER BY revision`,
        [application],
      );
      const headers = Object.freeze(rows.map((row) => Object.freeze({
        revision: String(row.revision ?? ''),
        state: row.state === 'draining' ? 'draining' as const : 'active' as const,
        digest: String(row.digest ?? ''),
      })));
      if (!inTransaction && this.#headerCacheTtlMs > 0) {
        this.#servedHeadersCache.set(application, {
          value: headers,
          expiresAtMs: this.#now() + this.#headerCacheTtlMs,
        });
      }
      return headers;
    });
    if (inTransaction) return read();
    const promise = read();
    this.#inflightServedHeaders.set(application, promise);
    return promise.finally(() => {
      if (this.#inflightServedHeaders.get(application) === promise) {
        this.#inflightServedHeaders.delete(application);
      }
    });
  }

  async relevantCatalogs(
    application: string,
    revisions: readonly string[],
  ): Promise<readonly ApplicationOperationCatalog[]> {
    const uniqueRevisions = [...new Set(revisions)].sort();
    return this.#observed('catalog-read-list', async () => {
      const sql = this.#current();
      const txMutated = activeCatalogTransactions.get(this)?.mutated === true;
      if (!txMutated && this.#hasCachedForApplication(application)) {
        const headerRows = await sql.unsafe(
          `SELECT revision, state, digest
           FROM archimancy_operation_catalogs
           WHERE application = $1
             AND (state = 'active' OR revision = ANY($2::text[]))
           ORDER BY revision`,
          [application, uniqueRevisions],
        );
        if (headerRows.length === 0) return [];
        // Tolerate minimal mock fixtures that return full document rows.
        if (
          headerRows[0]?.state === undefined
          && headerRows[0]?.digest === undefined
          && headerRows[0]?.document !== undefined
        ) {
          return headerRows.map((row) => {
            const catalog = jsonDocument<ApplicationOperationCatalog>(row.document);
            return this.#cacheCatalog(`${application}\0${catalog.revision}`, catalog);
          });
        }
        const missingRevisions: string[] = [];
        const resolved = new Map<string, ApplicationOperationCatalog>();
        for (const row of headerRows) {
          const revision = String(row.revision ?? '');
          const state = String(row.state ?? '');
          const digest = String(row.digest ?? '');
          const cached = this.#catalogCache.get(`${application}\0${revision}`);
          if (cached && cached.state === state && cached.digest === digest) {
            if (this.#headerCacheTtlMs > 0) cached.validatedUntilMs = this.#now() + this.#headerCacheTtlMs;
            resolved.set(revision, cached.catalog);
          } else {
            missingRevisions.push(revision);
          }
        }
        if (missingRevisions.length === 0) {
          return headerRows.map((row) => resolved.get(String(row.revision ?? ''))!);
        }
        const missingRows = await sql.unsafe(
          `SELECT document
           FROM archimancy_operation_catalogs
           WHERE application = $1 AND revision = ANY($2::text[])
           ORDER BY revision`,
          [application, missingRevisions],
        );
        for (const row of missingRows) {
          const catalog = jsonDocument<ApplicationOperationCatalog>(row.document);
          resolved.set(catalog.revision, this.#cacheCatalog(`${application}\0${catalog.revision}`, catalog));
        }
        return headerRows
          .map((row) => resolved.get(String(row.revision ?? '')))
          .filter((catalog): catalog is ApplicationOperationCatalog => catalog !== undefined);
      }
      const rows = await sql.unsafe(
        `SELECT document
         FROM archimancy_operation_catalogs
         WHERE application = $1
           AND (state = 'active' OR revision = ANY($2::text[]))
         ORDER BY revision`,
        [application, uniqueRevisions],
      );
      const catalogs = rows.map((row) => jsonDocument<ApplicationOperationCatalog>(row.document));
      if (!txMutated) {
        return catalogs.map((catalog) =>
          this.#cacheCatalog(`${application}\0${catalog.revision}`, catalog));
      }
      return catalogs;
    });
  }

  #hasCachedForApplication(application: string): boolean {
    const prefix = `${application}\0`;
    for (const key of this.#catalogCache.keys()) {
      if (key.startsWith(prefix)) return true;
    }
    return false;
  }

  #cachedRevisions(application: string): readonly string[] {
    const prefix = `${application}\0`;
    const revisions: string[] = [];
    for (const key of this.#catalogCache.keys()) {
      if (key.startsWith(prefix)) revisions.push(key.slice(prefix.length));
    }
    return revisions.sort();
  }

  #retainOnlyActiveCached(application: string, activeCatalog?: ApplicationOperationCatalog): void {
    const prefix = `${application}\0`;
    const keepKey = activeCatalog && activeCatalog.application === application && activeCatalog.state === 'active'
      ? `${prefix}${activeCatalog.revision}`
      : undefined;
    for (const [key, entry] of this.#catalogCache) {
      if (!key.startsWith(prefix)) continue;
      if (keepKey !== undefined) {
        if (key !== keepKey) this.#catalogCache.delete(key);
      } else if (entry.state !== 'active') {
        this.#catalogCache.delete(key);
      }
    }
    if (keepKey !== undefined && activeCatalog) {
      this.#cacheCatalog(keepKey, activeCatalog);
    }
  }

  #evictOldestCached(preserveActive: boolean): void {
    if (preserveActive) {
      for (const [key, entry] of this.#catalogCache) {
        if (entry.state !== 'active') {
          this.#catalogCache.delete(key);
          return;
        }
      }
    }
    const oldest = this.#catalogCache.keys().next().value;
    if (oldest !== undefined) this.#catalogCache.delete(oldest);
  }

  #cacheCatalog(
    cacheKey: string,
    catalog: ApplicationOperationCatalog,
    options: { readonly boundNonActiveForApplication?: string } = {},
  ): ApplicationOperationCatalog {
    const frozen = Object.freeze({
      ...catalog,
      operations: Object.freeze([...catalog.operations]),
    });
    const state = String(catalog.state ?? '');
    if (this.#catalogCache.has(cacheKey)) {
      this.#catalogCache.delete(cacheKey);
    } else if (this.#catalogCache.size >= MAX_CACHED_CATALOGS) {
      this.#evictOldestCached(true);
    }
    if (options.boundNonActiveForApplication && state !== 'active') {
      const prefix = `${options.boundNonActiveForApplication}\0`;
      const nonActiveKeys: string[] = [];
      for (const [key, entry] of this.#catalogCache) {
        if (key.startsWith(prefix) && entry.state !== 'active') nonActiveKeys.push(key);
      }
      while (nonActiveKeys.length >= MAX_NON_ACTIVE_GET_CACHED) {
        const evicted = nonActiveKeys.shift();
        if (evicted !== undefined) this.#catalogCache.delete(evicted);
      }
    }
    this.#catalogCache.set(cacheKey, {
      state,
      digest: String(catalog.digest ?? ''),
      catalog: frozen,
      validatedUntilMs: this.#headerCacheTtlMs > 0 ? this.#now() + this.#headerCacheTtlMs : 0,
    });
    return frozen;
  }

  async list(application: string): Promise<readonly ApplicationOperationCatalog[]> {
    return this.#observed('catalog-read-list', async () => {
      const sql = this.#current();
      const txMutated = activeCatalogTransactions.get(this)?.mutated === true;
      if (!txMutated && this.#hasCachedForApplication(application)) {
        const headerRows = await sql.unsafe(
          `SELECT state, digest, revision
           FROM archimancy_operation_catalogs
           WHERE application = $1
           ORDER BY revision`,
          [application],
        );
        if (headerRows.length === 0) return [];
        // Tolerate minimal mock fixtures that match "SELECT document" and return full document rows.
        if (
          headerRows[0]?.state === undefined
          && headerRows[0]?.digest === undefined
          && headerRows[0]?.document !== undefined
        ) {
          return headerRows.map((row) => {
            const catalog = jsonDocument<ApplicationOperationCatalog>(row.document);
            return this.#cacheCatalog(`${application}\0${catalog.revision}`, catalog);
          });
        }
        const missingRevisions: string[] = [];
        const resolved = new Map<string, ApplicationOperationCatalog>();
        for (const row of headerRows) {
          const revision = String(row.revision ?? '');
          const state = String(row.state ?? '');
          const digest = String(row.digest ?? '');
          const cached = this.#catalogCache.get(`${application}\0${revision}`);
          if (cached && cached.state === state && cached.digest === digest) {
            if (this.#headerCacheTtlMs > 0) cached.validatedUntilMs = this.#now() + this.#headerCacheTtlMs;
            resolved.set(revision, cached.catalog);
          } else {
            missingRevisions.push(revision);
          }
        }
        if (missingRevisions.length === 0) {
          return headerRows.map((row) => resolved.get(String(row.revision ?? ''))!);
        }
        const missingRows = await sql.unsafe(
          `SELECT document
           FROM archimancy_operation_catalogs
           WHERE application = $1 AND revision = ANY($2::text[])
           ORDER BY revision`,
          [application, missingRevisions],
        );
        for (const row of missingRows) {
          const catalog = jsonDocument<ApplicationOperationCatalog>(row.document);
          resolved.set(catalog.revision, this.#cacheCatalog(`${application}\0${catalog.revision}`, catalog));
        }
        return headerRows
          .map((row) => resolved.get(String(row.revision ?? '')))
          .filter((catalog): catalog is ApplicationOperationCatalog => catalog !== undefined);
      }
      const rows = await sql.unsafe(
        'SELECT document FROM archimancy_operation_catalogs WHERE application = $1 ORDER BY revision',
        [application],
      );
      const catalogs = rows.map((row) => jsonDocument<ApplicationOperationCatalog>(row.document));
      if (!txMutated) {
        return catalogs.map((catalog) =>
          this.#cacheCatalog(`${application}\0${catalog.revision}`, catalog));
      }
      return catalogs;
    });
  }

  async get(application: string, revision: string): Promise<ApplicationOperationCatalog | undefined> {
    const cacheKey = `${application}\0${revision}`;
    const activeTx = activeCatalogTransactions.get(this);
    const inTransaction = activeTx !== undefined;
    const txMutated = activeTx?.mutated === true;
    if (!inTransaction && this.#headerCacheTtlMs > 0) {
      const cached = this.#catalogCache.get(cacheKey);
      if (cached && cached.validatedUntilMs !== undefined && this.#now() < cached.validatedUntilMs) {
        return cached.catalog;
      }
    }
    if (!inTransaction) {
      const inflight = this.#inflightGet.get(cacheKey);
      if (inflight) return inflight;
    }
    const read = () => this.#observed('catalog-read-existing', async () => {
      const sql = this.#current();
      const cached = !txMutated ? this.#catalogCache.get(cacheKey) : undefined;
      if (cached) {
        const headerRows = await sql.unsafe(
          `SELECT state, digest, revision
           FROM archimancy_operation_catalogs
           WHERE application = $1 AND revision = $2
           LIMIT 1`,
          [application, revision],
        );
        if (!headerRows[0]) {
          this.#catalogCache.delete(cacheKey);
          return undefined;
        }
        if (
          headerRows[0].state === undefined
          && headerRows[0].digest === undefined
          && headerRows[0].document !== undefined
        ) {
          const catalog = jsonDocument<ApplicationOperationCatalog>(headerRows[0].document);
          return this.#cacheCatalog(cacheKey, catalog);
        }
        if (
          String(headerRows[0].state ?? '') === cached.state
          && String(headerRows[0].digest ?? '') === cached.digest
        ) {
          if (!inTransaction && this.#headerCacheTtlMs > 0) {
            cached.validatedUntilMs = this.#now() + this.#headerCacheTtlMs;
          }
          return cached.catalog;
        }
      }
      const rows = await sql.unsafe(
        'SELECT document FROM archimancy_operation_catalogs WHERE application = $1 AND revision = $2 LIMIT 1',
        [application, revision],
      );
      if (!rows[0]) {
        this.#catalogCache.delete(cacheKey);
        return undefined;
      }
      const catalog = jsonDocument<ApplicationOperationCatalog>(rows[0].document);
      return !txMutated
        ? this.#cacheCatalog(cacheKey, catalog, { boundNonActiveForApplication: application })
        : catalog;
    });
    if (inTransaction) return read();
    const promise = read();
    this.#inflightGet.set(cacheKey, promise);
    return promise.finally(() => {
      if (this.#inflightGet.get(cacheKey) === promise) {
        this.#inflightGet.delete(cacheKey);
      }
    });
  }

  async put(catalog: ApplicationOperationCatalog): Promise<void> {
    const peers = catalogRepositoriesBySql.get(this.#sql);
    if (peers) {
      for (const peer of peers) peer.#invalidateApplicationCaches(catalog.application, catalog.revision);
    } else {
      this.#invalidateApplicationCaches(catalog.application, catalog.revision);
    }
    await this.#mutate(catalog.application, async (sql) => {
      const active = activeCatalogTransactions.get(this);
      if (active) active.mutated = true;
      await this.#observed('catalog-write', () => sql.unsafe(
        `INSERT INTO archimancy_operation_catalogs (application, revision, state, digest, document, updated_at)
         VALUES ($1, $2, $3, $4, $5::text::jsonb, now())
         ON CONFLICT (application, revision)
         DO UPDATE SET state = EXCLUDED.state, digest = EXCLUDED.digest, document = EXCLUDED.document, updated_at = now()`,
        [catalog.application, catalog.revision, catalog.state, catalog.digest, jsonParameter(sql, catalog)],
      ));
    });
  }

  async references(application: string, revision: string): Promise<ApplicationCatalogReferenceSnapshot> {
    const rows = await this.#current().unsafe(
      `SELECT kind, reference_id, operation_ids
       FROM archimancy_operation_catalog_references
       WHERE application = $1 AND revision = $2
       ORDER BY kind, reference_id`,
      [application, revision],
    );
    const values = (kind: string) => rows.filter((row) => row.kind === kind).map((row) => String(row.reference_id));
    const operationIdsByReference = Object.fromEntries(rows.map((row) => [
      `${String(row.kind)}:${String(row.reference_id)}`,
      stringArrayDocument(row.operation_ids),
    ]));
    return {
      grantIds: values('grant'),
      envelopeIds: values('envelope'),
      workflowIds: values('workflow'),
      sessionIds: values('session'),
      operationIdsByReference,
    };
  }

  /**
   * Repairs references written by command runtimes released before terminal
   * catalog pins were explicitly discharged. A terminal command result is the
   * durable proof that its envelope can no longer resume execution.
   *
   * Serialized under the canonical per-application catalog -> authority
   * advisory lock order with primary-key row lock ordering so concurrent
   * startup rollouts and authority/bookkeeping maintenance cannot deadlock.
   */
  async pruneTerminalCommandEnvelopeReferences(
    application: string,
    revision: string,
    options?: {
      readonly coordinatePreparation?: boolean;
      readonly skipIfLocked?: boolean;
      readonly targetActiveRevision?: string;
      readonly batchSize?: number;
      readonly timeoutMs?: number;
    },
  ): Promise<readonly string[]> {
    const batchSize = Math.max(1, Math.trunc(options?.batchSize ?? 1_000));
    const singleBatch = options?.skipIfLocked === true;
    const inspectPending = async (sql: ApplicationAuthorityPostgresTransaction) => {
      const summary = await sql.unsafe(
        `SELECT
           COALESCE(bool_or(kind = 'grant' AND operation_ids = '[]'::jsonb), false) AS has_unindexed_grants,
           COALESCE(bool_or(kind = 'envelope' AND operation_ids = '[]'::jsonb), false) AS has_unindexed_envelopes,
           COALESCE(bool_or(kind = 'envelope'), false) AS has_envelopes
         FROM archimancy_operation_catalog_references
         WHERE application = $1 AND revision = $2`,
        [application, revision],
      );
      const row = summary[0];
      return {
        hasUnindexedGrants: row?.has_unindexed_grants === true,
        hasUnindexedEnvelopes: row?.has_unindexed_envelopes === true,
        hasEnvelopes: row?.has_envelopes === true,
      };
    };

    const runPrune = async (): Promise<readonly string[]> => {
      const sql = this.#current();
      const pending = await inspectPending(sql);
      if (!pending.hasUnindexedGrants && !pending.hasEnvelopes) {
        return [];
      }
      if (pending.hasUnindexedGrants) {
        await sql.unsafe(
          'SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended($1, 0))',
          [`archimancy.authority:${application}`],
        );
        await sql.unsafe(
          `WITH targets AS (
             SELECT reference.application, reference.revision, reference.kind, reference.reference_id,
                    authority.document->'operationIds' AS operation_ids
             FROM archimancy_operation_catalog_references AS reference
             JOIN archimancy_authority_records AS authority
               ON authority.application = reference.application
              AND authority.kind = 'grant'
              AND authority.id = reference.reference_id
             WHERE reference.application = $1
               AND reference.revision = $2
               AND reference.kind = 'grant'
               AND reference.operation_ids = '[]'::jsonb
               AND jsonb_typeof(authority.document->'operationIds') = 'array'
             ORDER BY reference.application, reference.revision, reference.kind, reference.reference_id
             LIMIT ${batchSize}
             FOR UPDATE OF reference
           )
           UPDATE archimancy_operation_catalog_references AS reference
           SET operation_ids = targets.operation_ids
           FROM targets
           WHERE reference.application = targets.application
             AND reference.revision = targets.revision
             AND reference.kind = targets.kind
             AND reference.reference_id = targets.reference_id`,
          [application, revision],
        );
      }
      if (!pending.hasEnvelopes) return [];
      // A role that cannot read command admissions or results (a query-only gateway holds neither) skips the
      // envelope repair, as when the tables do not exist; a command workload's preparation still runs it.
      const tables = await sql.unsafe(
        `SELECT
           CASE WHEN has_table_privilege(to_regclass('archimancy_command_admissions'), 'SELECT')
             THEN to_regclass('archimancy_command_admissions') END AS admissions,
           CASE WHEN has_table_privilege(to_regclass('archimancy_command_results'), 'SELECT')
             THEN to_regclass('archimancy_command_results') END AS results`,
      );
      if (!tables[0]?.admissions) return [];
      if (pending.hasUnindexedEnvelopes) {
        // Set-based join against archimancy_command_admissions(command_id) in bounded batches.
        for (;;) {
          const updated = await sql.unsafe(
            `WITH candidate_refs AS (
               SELECT reference.application, reference.revision, reference.kind, reference.reference_id
               FROM archimancy_operation_catalog_references AS reference
               WHERE reference.application = $1
                 AND reference.revision = $2
                 AND reference.kind = 'envelope'
                 AND reference.operation_ids = '[]'::jsonb
               ORDER BY reference.application, reference.revision, reference.kind, reference.reference_id
               LIMIT ${batchSize}
               FOR UPDATE OF reference
             ),
             matched AS (
               SELECT DISTINCT ON (candidate.reference_id)
                      candidate.application,
                      candidate.revision,
                      candidate.kind,
                      candidate.reference_id,
                      jsonb_build_array(
                        (
                          CASE
                            WHEN jsonb_typeof(admission.authorization_receipt) = 'object'
                              THEN admission.authorization_receipt
                            WHEN jsonb_typeof(admission.authorization_receipt) = 'string'
                              THEN (admission.authorization_receipt #>> '{}')::jsonb
                            ELSE '{}'::jsonb
                          END
                        )->>'operationId'
                      ) AS operation_ids
               FROM candidate_refs AS candidate
               JOIN archimancy_command_admissions AS admission
                 ON admission.command_id = candidate.reference_id
               WHERE (
                 CASE
                   WHEN jsonb_typeof(admission.authorization_receipt) = 'object'
                     THEN admission.authorization_receipt
                   WHEN jsonb_typeof(admission.authorization_receipt) = 'string'
                     THEN (admission.authorization_receipt #>> '{}')::jsonb
                   ELSE '{}'::jsonb
                 END
               )->>'application' = candidate.application
                 AND (
                   CASE
                     WHEN jsonb_typeof(admission.authorization_receipt) = 'object'
                       THEN admission.authorization_receipt
                     WHEN jsonb_typeof(admission.authorization_receipt) = 'string'
                       THEN (admission.authorization_receipt #>> '{}')::jsonb
                     ELSE '{}'::jsonb
                   END
                 )->>'operationId' IS NOT NULL
               ORDER BY candidate.reference_id
             )
             UPDATE archimancy_operation_catalog_references AS reference
             SET operation_ids = matched.operation_ids
             FROM matched
             WHERE reference.application = matched.application
               AND reference.revision = matched.revision
               AND reference.kind = matched.kind
               AND reference.reference_id = matched.reference_id
             RETURNING reference.reference_id`,
            [application, revision],
          );
          if (singleBatch || updated.length < batchSize) break;
        }
      }
      if (!tables[0]?.results) return [];
      const prunedIds: string[] = [];
      const isoTimestampPattern = '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\\.[0-9]+)?(Z|[+-][0-9]{2}:[0-9]{2})$';
      for (;;) {
        // Set-based join across archimancy_command_admissions(command_id) and archimancy_command_results(scope)
        // in bounded batches so large historical tables never trigger correlated per-row scans.
        // Prune any envelope reference that has no live (non-terminal, non-expired) backing command admission:
        //  - terminal commands (matching archimancy_command_results row),
        //  - expired admissions (receipt expiresAt / principal expiresAt / principal deadline <= now()),
        //  - orphaned envelope references with no backing archimancy_command_admissions row at all.
        const rows = await sql.unsafe(
          `WITH terminal_refs AS (
             SELECT reference.application, reference.revision, reference.kind, reference.reference_id
             FROM archimancy_operation_catalog_references AS reference
             LEFT JOIN archimancy_command_admissions AS admission
               ON admission.command_id = reference.reference_id
             LEFT JOIN archimancy_command_results AS result
               ON result.scope = admission.scope
             WHERE reference.application = $1
               AND reference.revision = $2
               AND reference.kind = 'envelope'
             GROUP BY reference.application, reference.revision, reference.kind, reference.reference_id
             HAVING NOT COALESCE(bool_or(
               admission.command_id IS NOT NULL
               AND result.scope IS NULL
               AND (
                 CASE
                   WHEN jsonb_typeof(admission.authorization_receipt) = 'object'
                     THEN admission.authorization_receipt
                   WHEN jsonb_typeof(admission.authorization_receipt) = 'string'
                     THEN (admission.authorization_receipt #>> '{}')::jsonb
                   ELSE '{}'::jsonb
                 END
               )->>'application' = reference.application
               AND NOT (
                 (
                   CASE
                     WHEN (
                       CASE
                         WHEN jsonb_typeof(admission.authorization_receipt) = 'object'
                           THEN admission.authorization_receipt
                         WHEN jsonb_typeof(admission.authorization_receipt) = 'string'
                           THEN (admission.authorization_receipt #>> '{}')::jsonb
                         ELSE '{}'::jsonb
                       END
                     )->>'expiresAt' ~ '${isoTimestampPattern}'
                     THEN ((
                       CASE
                         WHEN jsonb_typeof(admission.authorization_receipt) = 'object'
                           THEN admission.authorization_receipt
                         WHEN jsonb_typeof(admission.authorization_receipt) = 'string'
                           THEN (admission.authorization_receipt #>> '{}')::jsonb
                         ELSE '{}'::jsonb
                       END
                     )->>'expiresAt')::timestamptz <= now()
                     ELSE false
                   END
                 )
                 OR (
                   CASE
                     WHEN (
                       CASE
                         WHEN jsonb_typeof(admission.authorization_receipt) = 'object'
                           THEN admission.authorization_receipt
                         WHEN jsonb_typeof(admission.authorization_receipt) = 'string'
                           THEN (admission.authorization_receipt #>> '{}')::jsonb
                         ELSE '{}'::jsonb
                       END
                     )->'principal'->>'expiresAt' ~ '${isoTimestampPattern}'
                     THEN ((
                       CASE
                         WHEN jsonb_typeof(admission.authorization_receipt) = 'object'
                           THEN admission.authorization_receipt
                         WHEN jsonb_typeof(admission.authorization_receipt) = 'string'
                           THEN (admission.authorization_receipt #>> '{}')::jsonb
                         ELSE '{}'::jsonb
                       END
                     )->'principal'->>'expiresAt')::timestamptz <= now()
                     ELSE false
                   END
                 )
                 OR (
                   CASE
                     WHEN (
                       CASE
                         WHEN jsonb_typeof(admission.authorization_receipt) = 'object'
                           THEN admission.authorization_receipt
                         WHEN jsonb_typeof(admission.authorization_receipt) = 'string'
                           THEN (admission.authorization_receipt #>> '{}')::jsonb
                         ELSE '{}'::jsonb
                       END
                     )->'principal'->>'deadline' ~ '${isoTimestampPattern}'
                     THEN ((
                       CASE
                         WHEN jsonb_typeof(admission.authorization_receipt) = 'object'
                           THEN admission.authorization_receipt
                         WHEN jsonb_typeof(admission.authorization_receipt) = 'string'
                           THEN (admission.authorization_receipt #>> '{}')::jsonb
                         ELSE '{}'::jsonb
                       END
                     )->'principal'->>'deadline')::timestamptz <= now()
                     ELSE false
                   END
                 )
               )
             ), false)
             ORDER BY reference.application, reference.revision, reference.kind, reference.reference_id
             LIMIT ${batchSize}
           ),
           locked AS (
             SELECT reference.application, reference.revision, reference.kind, reference.reference_id
             FROM archimancy_operation_catalog_references AS reference
             JOIN terminal_refs AS terminal
               ON reference.application = terminal.application
              AND reference.revision = terminal.revision
              AND reference.kind = terminal.kind
              AND reference.reference_id = terminal.reference_id
             ORDER BY reference.application, reference.revision, reference.kind, reference.reference_id
             FOR UPDATE OF reference
           )
           DELETE FROM archimancy_operation_catalog_references AS reference
           USING locked
           WHERE reference.application = locked.application
             AND reference.revision = locked.revision
             AND reference.kind = locked.kind
             AND reference.reference_id = locked.reference_id
           RETURNING reference.reference_id`,
          [application, revision],
        );
        for (const row of rows) prunedIds.push(String(row.reference_id));
        if (singleBatch || rows.length < batchSize) break;
      }
      return prunedIds;
    };

    if (options?.skipIfLocked && !activeCatalogTransactions.get(this)) {
      if (options.targetActiveRevision) {
        const active = await this.activeHeaders(application);
        if (active.some((header) => header.revision === options.targetActiveRevision)) {
          return [];
        }
      }
      const pending = await inspectPending(this.#sql);
      if (!pending.hasUnindexedGrants && !pending.hasEnvelopes) {
        return [];
      }
      const timeoutMs = Math.max(1, Math.trunc(options.timeoutMs ?? 10_000));
      try {
        return await this.#sql.begin(async (transaction) => {
          const rows = await transaction.unsafe(
            `SELECT pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtextextended($1, 0)) AS acquired,
                    pg_catalog.set_config('statement_timeout', '${timeoutMs}ms', true) AS statement_timeout,
                    pg_catalog.set_config('lock_timeout', '${timeoutMs}ms', true) AS lock_timeout`,
            [`archimancy.catalog:${application}`],
          );
          if (rows[0]?.acquired !== true) return [];
          return activeCatalogTransactions.run(this, { sql: transaction, mutated: false, exclusive: true }, runPrune);
        });
      } catch (error) {
        if (isPostgresTimeoutError(error)) return [];
        throw error;
      }
    }

    if (options?.coordinatePreparation && !activeCatalogTransactions.get(this)) {
      const ready = async (): Promise<readonly string[] | undefined> => {
        if (options.targetActiveRevision) {
          const active = await this.activeHeaders(application);
          if (active.some((header) => header.revision === options.targetActiveRevision)) {
            return [];
          }
        }
        const pending = await inspectPending(this.#sql);
        if (!pending.hasUnindexedGrants && !pending.hasEnvelopes) {
          return [];
        }
        return undefined;
      };
      return this.preparationTransaction(application, ready, runPrune, options.timeoutMs);
    }

    return this.transaction(application, runPrune);
  }

  async putReference(
    application: string,
    revision: string,
    kind: 'grant' | 'envelope' | 'workflow' | 'session',
    referenceId: string,
    operationIds: readonly ApplicationOperationId[] = [],
  ): Promise<void> {
    await this.#mutate(application, async (sql) => {
      await sql.unsafe(
        `INSERT INTO archimancy_operation_catalog_references (application, revision, kind, reference_id, operation_ids)
         VALUES ($1, $2, $3, $4, $5::text::jsonb)
         ON CONFLICT (application, revision, kind, reference_id)
         DO UPDATE SET operation_ids = EXCLUDED.operation_ids`,
        [application, revision, kind, referenceId, jsonParameter(sql, [...new Set(operationIds)].sort())],
      );
    }, false);
  }

  async removeReference(
    application: string,
    revision: string,
    kind: 'grant' | 'envelope' | 'workflow' | 'session',
    referenceId: string,
  ): Promise<void> {
    await this.#mutate(application, async (sql) => {
      await sql.unsafe(
        `DELETE FROM archimancy_operation_catalog_references
         WHERE application = $1 AND revision = $2 AND kind = $3 AND reference_id = $4`,
        [application, revision, kind, referenceId],
      );
    }, false);
  }

  /**
   * Cold preparation has one canonical lock winner. Followers release their
   * try-lock transactions before polling an atomic committed snapshot. Ordinary
   * writes/retirement keep the blocking transaction path below unchanged.
   */
  async preparationTransaction<T>(
    application: string,
    ready: () => Promise<T | undefined>,
    work: () => Promise<T>,
    timeoutMs = 90_000,
  ): Promise<T> {
    if (activeCatalogTransactions.get(this)) return work();
    // Host policy: 90 seconds of preparation polling (25 ms between attempts),
    // with transaction-local PostgreSQL statement_timeout and lock_timeout bound
    // to the remaining deadline so timed-out pods never leave orphaned queries
    // holding or queuing on `archimancy.catalog:<application>`.
    const deadline = Date.now() + timeoutMs;
    let sequence = this.#observe('preparation-poll');
    const assertDeadline = () => {
      if (Date.now() >= deadline) throw new Error('APPLICATION_CATALOG_PREPARATION_TIMEOUT');
    };
    try {
      for (;;) {
        assertDeadline();
        const prepared = await ready();
        assertDeadline();
        if (prepared !== undefined) return prepared;
        sequence = this.#observe('connection-acquisition');
        let attempt: { readonly acquired: false } | { readonly acquired: true; readonly value: T };
        try {
          attempt = await this.#sql.begin(async transaction => {
            const remainingMs = Math.max(1, Math.trunc(deadline - Date.now()));
            const rows = await this.#observed('advisory-try-lock', () => transaction.unsafe(
              `SELECT pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtextextended($1, 0)) AS acquired,
                      pg_catalog.set_config('statement_timeout', '${remainingMs}ms', true) AS statement_timeout,
                      pg_catalog.set_config('lock_timeout', '${remainingMs}ms', true) AS lock_timeout`,
              [`archimancy.catalog.prepare:${application}`]));
            assertDeadline();
            if (rows[0]?.acquired !== true) return { acquired: false } as const;
            await this.#observed('advisory-lock', () => transaction.unsafe(
              'SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended($1, 0))',
              [`archimancy.catalog:${application}`],
            ));
            await transaction.unsafe("SELECT pg_catalog.set_config('lock_timeout', '0', true) AS lock_timeout");
            assertDeadline();
            const value = await this.#observed('transaction-work', () => activeCatalogTransactions.run(this, { sql: transaction, mutated: false, exclusive: true }, work));
            sequence = this.#observe('commit');
            return { acquired: true, value } as const;
          });
        } catch (error) {
          if (isPostgresTimeoutError(error)) {
            throw new Error('APPLICATION_CATALOG_PREPARATION_TIMEOUT');
          }
          throw error;
        }
        if (attempt.acquired) return attempt.value;
        sequence = this.#observe('preparation-poll');
        assertDeadline();
        await new Promise(resolve => setTimeout(resolve, Math.min(25, deadline - Date.now())));
      }
    } finally { this.#clear(sequence); }
  }

  async transaction<T>(application: string, work: () => Promise<T>): Promise<T> {
    if (activeCatalogTransactions.get(this)) return work();
    let sequence = this.#observe('connection-acquisition');
    try {
      const result = await this.#sql.begin(async (transaction) => {
        await this.#observed('advisory-lock', () => transaction.unsafe(
          'SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended($1, 0))', [`archimancy.catalog:${application}`]));
        const value = await this.#observed('transaction-work', () => activeCatalogTransactions.run(this, { sql: transaction, mutated: false, exclusive: true }, work));
        sequence = this.#observe('commit');
        return value;
      });
      sequence = this.#observe('complete');
      return result;
    } finally { this.#clear(sequence); }
  }

  /** A write: `exclusive` for a catalog row, shared for a reference row a running operation pins. */
  async #mutate(
    application: string,
    work: (sql: ApplicationAuthorityPostgresTransaction) => Promise<void>,
    exclusive = true,
  ): Promise<void> {
    const active = activeCatalogTransactions.get(this);
    if (active) {
      if (exclusive) await upgradeApplicationLock(active, `archimancy.catalog:${application}`);
      return work(active.sql);
    }
    // Standing alone, the write takes the lock in its own mode: a reference row a command pins or releases only needs
    // the catalog not to change under it, so it waits for catalog writes but not for other commands' transactions.
    await this.#sql.begin(async (transaction) => {
      await transaction.unsafe(exclusive
        ? 'SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended($1, 0))'
        : 'SELECT pg_catalog.pg_advisory_xact_lock_shared(pg_catalog.hashtextextended($1, 0))', [`archimancy.catalog:${application}`]);
      return activeCatalogTransactions.run(this, { sql: transaction, mutated: false, exclusive }, () => work(transaction));
    });
  }

  #current(): ApplicationAuthorityPostgresTransaction {
    return activeCatalogTransactions.get(this)?.sql ?? this.#sql;
  }
}

function isPostgresTimeoutError(error: unknown): boolean {
  const seen = new Set<unknown>();
  let current: unknown = error;
  while (current && typeof current === 'object' && !seen.has(current)) {
    seen.add(current);
    const code = Reflect.get(current, 'code');
    if (code === '57014' || code === '55P03') return true;
    current = Reflect.get(current, 'cause');
  }
  return false;
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function records<T extends AuthorityRecord>(values: ReadonlyMap<string, AuthorityRecord[]>, kind: string): readonly T[] {
  // typecast: the repository's closed kind discriminator determines the
  // document record type at each call site after JSONB deserialization.
  return (values.get(kind) ?? []) as unknown as readonly T[];
}

function jsonParameter(
  _sql: ApplicationAuthorityPostgresTransaction,
  value: unknown,
): string {
  // Every call site forces this canonical JSON text through text before
  // jsonb. That avoids driver-side double encoding while keeping the
  // repository boundary free of adapter-branded parameter wrappers across
  // separately bundled application transaction modules.
  return JSON.stringify(value);
}

function jsonDocument<T>(value: unknown): T {
  return (typeof value === 'string' ? JSON.parse(value) : value) as T;
}

function stringArrayDocument(value: unknown): readonly ApplicationOperationId[] {
  const parsed: unknown = typeof value === 'string' ? JSON.parse(value) : value;
  if (!Array.isArray(parsed) || parsed.some((entry) => typeof entry !== 'string')) {
    throw new Error('PostgreSQL catalog reference operation_ids must be a JSON string array.');
  }
  return parsed as ApplicationOperationId[];
}
