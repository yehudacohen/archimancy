// typecast-file-boundary: Database driver rows are schema-validated before being exposed through typed relational runtime contracts.
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { canonicalJsonV1String, type JsonValue } from '@archimancy/core';
import { nodeLegacyHmacHex } from '@archimancy/runtime/node-integrity';
import { and, eq, getTableColumns, type InferInsertModel, type InferSelectModel, sql } from 'drizzle-orm';
import type { AnyPgTable } from 'drizzle-orm/pg-core';
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import type { ApplicationDatabaseBinding } from './application.js';
import { applicationCommandCausalPrincipalId, applicationCommandPrincipal, type ApplicationCommandPrincipal } from './command-principal.js';
import { applicationModelFacet, getRequiredDrizzleApplicationModelFacet } from './native-model-runtime.js';
import type { ApplicationModelSnapshot, PromotedDrizzleTable } from './native-models.js';
import { type ApplicationModelChangeLogExecute, appendApplicationModelChanges, applicationModelChangeLogMigrationStatements, positionApplicationModelChanges } from './model-change-log.js';
import { runWithPostgresQueryCancelSignal } from './postgres-runtime-contract.js';
import type { ApplicationPostgresRlsPolicy } from './trusted-context.js';
import { applicationDatabaseModelAccessPolicies, canonicalTrustedContextJson, validateTrustedContextValue } from './trusted-context-runtime.js';

type ApplicationDatabaseDirectMember =
  | '$with'
  | 'count'
  | 'delete'
  | 'execute'
  | 'insert'
  | 'query'
  | 'refreshMaterializedView'
  | 'select'
  | 'selectDistinct'
  | 'selectDistinctOn'
  | 'transaction'
  | 'update'
  | 'with';

/**
 * The schema-preserving Drizzle surface supported equally by an execution
 * client and a declared database handle.
 *
 * Drizzle's driver object also exposes adapter internals such as `_`, `$cache`,
 * and `$count`. Those are not portable query capabilities and requiring them
 * made an otherwise valid direct handle incompatible with ordinary helpers.
 */
export type ApplicationDatabaseClient<TSchema extends Readonly<Record<string, unknown>>> =
  Pick<PostgresJsDatabase<TSchema>, Extract<keyof PostgresJsDatabase<TSchema>, ApplicationDatabaseDirectMember>>;

const applicationDatabaseDirectMembers = new Set<PropertyKey>([
  '$with',
  'count',
  'delete',
  'execute',
  'insert',
  'query',
  'refreshMaterializedView',
  'select',
  'selectDistinct',
  'selectDistinctOn',
  'transaction',
  'update',
  'with',
]);

/** A declared database that becomes an ordinary Drizzle client inside managed execution. */
export type ApplicationDatabaseHandle<TSchema extends Readonly<Record<string, unknown>>> =
  ApplicationDatabaseBinding<TSchema>
  & ApplicationDatabaseClient<TSchema>;

type ApplicationDatabaseRuntimeResolver = <TSchema extends Readonly<Record<string, unknown>>>(
  binding: ApplicationDatabaseBinding<TSchema>,
) => ApplicationDatabaseClient<TSchema>;

const applicationDatabaseRuntime = new AsyncLocalStorage<ApplicationDatabaseRuntimeResolver>();
interface ActiveRelationalQueryBudget {
  readonly signal: AbortSignal;
  readonly deadlineMs?: number;
  /** Optional execution-budget signal (aborts only on timeout/budget expiry). */
  readonly budgetSignal?: AbortSignal;
  /** Optional caller/disconnect signal distinguished from budget expiry. */
  readonly callerSignal?: AbortSignal;
}

export const relationalQueryCallerAbortedCode = 'ARCHIMANCY_QUERY_CALLER_ABORTED' as const;

function mergeOptionalAbortSignals(
  left: AbortSignal | undefined,
  right: AbortSignal | undefined,
): AbortSignal | undefined {
  if (!left) return right;
  if (!right || right === left) return left;
  return AbortSignal.any([left, right]);
}

/** @internal Creates a non-25P04 caller-abort error when a client disconnects before the query budget expires. */
export function createRelationalQueryCallerAbortedError(
  signal?: AbortSignal,
): Error & { readonly name: 'AbortError'; readonly code: typeof relationalQueryCallerAbortedCode } {
  const cause = signal?.aborted ? signal.reason : undefined;
  return Object.assign(
    new Error(
      'Application relational query aborted by caller.',
      cause !== undefined ? { cause } : undefined,
    ),
    {
      name: 'AbortError' as const,
      code: relationalQueryCallerAbortedCode,
    },
  );
}

/** @internal Returns true when an error represents a caller disconnect rather than SQLSTATE `25P04` budget expiry. */
export function isRelationalQueryCallerAbortedError(error: unknown): boolean {
  const seen = new Set<unknown>();
  let current: unknown = error;
  for (let depth = 0; depth < 6 && current && typeof current === 'object' && !seen.has(current); depth += 1) {
    seen.add(current);
    if (Reflect.get(current, 'code') === relationalQueryCallerAbortedCode) return true;
    current = Reflect.get(current, 'cause');
  }
  return false;
}

const activeRelationalQueryBudget = new AsyncLocalStorage<ActiveRelationalQueryBudget>();

/** @internal Binds a query-budget AbortSignal (and optional wall-clock deadline and split budget/caller signals) to relational and model reads within `run`. */
export function runWithRelationalQueryAbortSignal<T>(
  signal: AbortSignal,
  run: () => T,
  deadlineMs?: number,
  signals?: {
    readonly budgetSignal?: AbortSignal;
    readonly callerSignal?: AbortSignal;
  },
): T {
  const existing = activeRelationalQueryBudget.getStore();
  const mergedDeadlineMs = existing?.deadlineMs !== undefined && deadlineMs !== undefined
    ? Math.min(existing.deadlineMs, deadlineMs)
    : (deadlineMs ?? existing?.deadlineMs);
  const mergedBudgetSignal = mergeOptionalAbortSignals(existing?.budgetSignal, signals?.budgetSignal);
  const mergedCallerSignal = mergeOptionalAbortSignals(existing?.callerSignal, signals?.callerSignal);
  return runWithPostgresQueryCancelSignal(signal, () =>
    activeRelationalQueryBudget.run(
      {
        signal,
        ...(mergedDeadlineMs === undefined ? {} : { deadlineMs: mergedDeadlineMs }),
        ...(mergedBudgetSignal ? { budgetSignal: mergedBudgetSignal } : {}),
        ...(mergedCallerSignal ? { callerSignal: mergedCallerSignal } : {}),
      },
      run,
    ));
}

/** @internal Returns the active relational query budget, if any. */
export function currentRelationalQueryBudget(): ActiveRelationalQueryBudget | undefined {
  return activeRelationalQueryBudget.getStore();
}

/** @internal Computes the remaining positive millisecond budget before `deadlineMs`, or `undefined` when unbounded. */
export function remainingRelationalQueryBudgetMs(deadlineMs: number | undefined): number | undefined {
  if (deadlineMs === undefined) return undefined;
  return Math.max(0, Math.min(2_147_483_647, Math.floor(deadlineMs - Date.now())));
}

/**
 * Hydrates a declared database through the current managed execution without
 * leaking the relational context into domain code.
 */
export function applicationDatabaseHandle<TSchema extends Readonly<Record<string, unknown>>>(
  binding: ApplicationDatabaseBinding<TSchema>,
): ApplicationDatabaseHandle<TSchema> {
  return new Proxy(binding as ApplicationDatabaseHandle<TSchema>, {
    get(target, property, receiver) {
      if (Reflect.has(target, property)) return Reflect.get(target, property, receiver);
      if (!applicationDatabaseDirectMembers.has(property)) return undefined;
      const resolve = applicationDatabaseRuntime.getStore();
      if (!resolve) {
        throw new Error(
          `Application database ${binding.name} is only callable inside a managed query, command, event, or workflow execution.`,
        );
      }
      const database = resolve(binding);
      const value = Reflect.get(database, property, database);
      return typeof value === 'function' ? value.bind(database) : value;
    },
  });
}

/** Installs the execution-local database resolver used by direct bindings. */
export function withApplicationDatabaseRuntimeResolver<TResult>(
  resolve: ApplicationDatabaseRuntimeResolver,
  operation: () => TResult,
): TResult {
  return applicationDatabaseRuntime.run(resolve, operation);
}

export interface ApplicationAdmittedContext {
  readonly values: Readonly<Record<string, unknown>>;
  /** Server-held secret used to prevent raw access-context values from entering generic change records. */
  readonly digestSecret: string;
}

export type ApplicationRelationalChangeScopes = Readonly<Record<string, string>>;

export interface ApplicationModelChange {
  readonly model: string;
  readonly operation: 'insert' | 'update' | 'delete' | 'invalidate' | 'reset';
  readonly identity?: unknown;
  readonly revision?: string;
  readonly contextDigest: string;
  readonly changedFields?: readonly string[];
  readonly recordedAt: string;
  /**
   * A privacy-sanitized copy, in the shared change scope, of a change the same
   * transaction recorded in its access scope. It names no row, but it is not a
   * model-wide invalidation for a reader that sees every scope.
   */
  readonly sharedCopy?: true;
}

export interface ApplicationChangeOptions {
  readonly identity?: unknown;
  readonly revision?: string;
  readonly changedFields?: readonly string[];
  /** Complete locked row before the change; null explicitly means absent. */
  readonly before?: Readonly<Record<string, unknown>> | null;
  /** Complete returned row after the change; null explicitly means absent. */
  readonly after?: Readonly<Record<string, unknown>> | null;
}

export interface ApplicationChangeCollector {
  invalidate<TTable extends AnyPgTable>(model: PromotedDrizzleTable<TTable>, options?: ApplicationChangeOptions): void;
  reset<TTable extends AnyPgTable>(model: PromotedDrizzleTable<TTable>): void;
}

export interface ApplicationObservableTransaction<TSchema extends Readonly<Record<string, unknown>>> {
  readonly db: ApplicationDatabaseClient<TSchema>;
  readonly changes: ApplicationChangeCollector;
}

export interface ApplicationUpdateOptions {
  readonly ifRevision?: string;
}

export interface ApplicationModelUpdateResult<TValue, TIdentity> {
  readonly identity: TIdentity;
  readonly value: TValue;
  readonly revision?: string;
  readonly changed: boolean;
}

export class ApplicationModelRevisionConflict extends Error {
  readonly code = 'ARCHIMANCY_MODEL_REVISION_CONFLICT';
  constructor(readonly model: string, readonly identity: unknown, readonly expectedRevision: string) {
    super(`Model ${model} identity ${JSON.stringify(identity)} no longer has expected revision ${expectedRevision}.`);
    this.name = 'ApplicationModelRevisionConflict';
  }
}

interface RegisteredDatabase<TSchema extends Readonly<Record<string, unknown>> = Readonly<Record<string, unknown>>> {
  readonly binding: ApplicationDatabaseBinding<TSchema>;
  readonly db: ApplicationDatabaseClient<TSchema>;
}

type NotificationStatusReader = (id: string) => Promise<object | undefined>;

interface QueryNotificationStatusSnapshot {
  readonly binding: ApplicationDatabaseBinding;
  transaction<T>(
    run: (db: ApplicationDatabaseClient<Readonly<Record<string, unknown>>>, status: NotificationStatusReader) => Promise<T>,
  ): Promise<T>;
}

const queryNotificationStatus = new WeakMap<ApplicationRelationalContext, NotificationStatusReader>();

/** @internal Generated query adapter. Only the existing redacted status crosses this boundary. */
export async function readApplicationQueryNotificationStatus(context: ApplicationRelationalContext, id: string) {
  const status = queryNotificationStatus.get(context);
  if (!status) throw new Error('Notification status requires its selected query snapshot.');
  return status(id);
}

interface ActiveDatabaseScope {
  readonly database: string;
  readonly db: ApplicationDatabaseClient<Readonly<Record<string, unknown>>>;
  readonly changes?: MutableChangeCollector;
}

interface ActiveReadSnapshot {
  readonly owner: object;
  readonly database: ApplicationDatabaseBinding;
  readonly authorityDigest: string;
  readonly sequence: number;
  readonly asOf: string;
  readonly notificationStatus?: NotificationStatusReader;
  open: boolean;
}

// Shared across relational context instances so nesting under different admitted
// authority cannot silently open a second transaction behind the first lock.
const activeReadSnapshot = new AsyncLocalStorage<ActiveReadSnapshot>();

interface ActiveDatabaseScopeNode {
  readonly owner: object;
  readonly scope: ActiveDatabaseScope;
  readonly parent: ActiveDatabaseScopeNode | undefined;
}

// Single module-level AsyncLocalStorage keyed by relational context owner so
// per-request contexts never allocate new AsyncLocalStorage instances (which
// leak into Node's global async_hooks storageList and executionAsyncResource()).
const activeDatabaseScope = new AsyncLocalStorage<ActiveDatabaseScopeNode>();

function currentActiveDatabaseScope(owner: object): ActiveDatabaseScope | undefined {
  for (let node = activeDatabaseScope.getStore(); node !== undefined; node = node.parent) {
    if (node.owner === owner) return node.scope;
  }
  return undefined;
}

function runWithActiveDatabaseScope<T>(
  owner: object,
  scope: ActiveDatabaseScope,
  handler: () => T,
): T {
  return activeDatabaseScope.run(
    { owner, scope, parent: activeDatabaseScope.getStore() },
    handler,
  );
}

export interface ApplicationRelationalSnapshotMetadata {
  readonly sequence: number;
  readonly asOf: string;
}

export interface ApplicationRelationalContext {
  /** Exact server-admitted context used to install database policy state. */
  readonly admittedContext: ApplicationAdmittedContext;
  /** Provider-admitted values with framework-reserved transport metadata removed. */
  readonly trustedContext: Readonly<Record<string, JsonValue>>;
  database<TSchema extends Readonly<Record<string, unknown>>>(binding: ApplicationDatabaseBinding<TSchema>): ApplicationDatabaseClient<TSchema>;
  run<TSchema extends Readonly<Record<string, unknown>>, TResult>(
    binding: ApplicationDatabaseBinding<TSchema>,
    handler: () => TResult | Promise<TResult>,
    options?: { readonly timeoutMs?: number },
  ): Promise<TResult>;
  snapshot<TSchema extends Readonly<Record<string, unknown>>, TResult>(
    binding: ApplicationDatabaseBinding<TSchema>,
    handler: (snapshot: ApplicationRelationalSnapshotMetadata) => TResult | Promise<TResult>,
    options?: { readonly includeChangeSequence?: boolean; readonly timeoutMs?: number },
  ): Promise<{ readonly value: TResult; readonly sequence: number; readonly asOf: string }>;
  /**
   * The admitted scopes' model changes after a change position (a snapshot's `sequence` or an item's). `sequence` is
   * the change's commit position. `highWatermark` is the position this read is complete through, for every scope:
   * resume from it. `fields: 'invalidation'` reads only what an invalidation needs (position, model, operation, scope
   * digest, time), never row identities or changed field names, so a query-only gateway's role needs SELECT on those
   * columns alone.
   */
  changes<TSchema extends Readonly<Record<string, unknown>>>(binding: ApplicationDatabaseBinding<TSchema>, afterSequence: number, limit?: number,
    options?: { readonly fields?: 'record' | 'invalidation' }): Promise<{ readonly items: readonly (ApplicationModelChange & { readonly sequence: number })[]; readonly retentionFloor: number; readonly highWatermark: number }>;
  transaction<TSchema extends Readonly<Record<string, unknown>>, TResult>(binding: ApplicationDatabaseBinding<TSchema>, handler: (scope: ApplicationObservableTransaction<TSchema>) => TResult | Promise<TResult>): Promise<TResult>;
  get<TTable extends AnyPgTable>(model: PromotedDrizzleTable<TTable>, identity: unknown): Promise<ApplicationModelSnapshot<InferSelectModel<TTable>, unknown> | undefined>;
  update<TTable extends AnyPgTable>(model: PromotedDrizzleTable<TTable>, snapshot: ApplicationModelSnapshot<InferSelectModel<TTable>, unknown>, patch: Partial<InferInsertModel<TTable>>, options?: ApplicationUpdateOptions): Promise<ApplicationModelUpdateResult<InferSelectModel<TTable>, unknown>>;
}

// typecast-boundary: registered Drizzle databases preserve schema identity while transactions are held behind a provider-neutral map.
export function createApplicationRelationalContext(options: {
  readonly databases: readonly RegisteredDatabase[];
  readonly admittedContext: ApplicationAdmittedContext;
  /** @internal Only generated notification status queries supply this fixed reader. */
  readonly notificationStatus?: QueryNotificationStatusSnapshot;
  readonly now?: () => Date;
  readonly revision?: () => string;
}): ApplicationRelationalContext {
  const databases = new Map(options.databases.map((entry) => [entry.binding.name, entry]));
  // Capture one stable admitted JSON authority before any transaction, digest
  // or application context can observe a later caller mutation or toJSON.
  const admittedValuesCanonical = canonicalTrustedContextJson(options.admittedContext.values);
  // typecast: canonical JSON capture produces a plain record of JSON values.
  const admittedValues = freezeAdmittedJson(JSON.parse(admittedValuesCanonical) as Record<string, JsonValue>);
  const principal = applicationCommandPrincipal({ values: admittedValues });
  const admittedContext: ApplicationAdmittedContext = Object.freeze({
    values: admittedValues,
    digestSecret: options.admittedContext.digestSecret,
  });
  const snapshotOwner = {};
  function assertAdmittedAuthorityUnchanged(): void {
    if (options.admittedContext.digestSecret !== admittedContext.digestSecret
      || canonicalTrustedContextJson(options.admittedContext.values) !== admittedValuesCanonical) {
      throw new Error('Application relational admitted authority context changed after construction.');
    }
  }
  function enclosingSnapshot(binding: ApplicationDatabaseBinding): ActiveReadSnapshot | undefined {
    const enclosing = activeReadSnapshot.getStore();
    if (!enclosing) return undefined;
    if (!enclosing.open) throw new Error('The enclosing read snapshot has ended.');
    const registered = registeredDatabase(databases, binding);
    if (enclosing.owner !== snapshotOwner || enclosing.database !== registered.binding
      || options.admittedContext.digestSecret !== admittedContext.digestSecret
      || canonicalTrustedContextJson(options.admittedContext.values) !== admittedValuesCanonical
      || enclosing.authorityDigest !== contextDigest(admittedContext)) {
      throw new Error('Nested read snapshots require the same database and admitted authority context.');
    }
    return enclosing;
  }
  const now = options.now ?? (() => new Date());
  const nextRevision = options.revision ?? randomUUID;

  const context: ApplicationRelationalContext = {
    admittedContext,
    trustedContext: relationalTrustedContext(admittedContext),
    database(binding) {
      assertAdmittedAuthorityUnchanged();
      enclosingSnapshot(binding);
      const registered = registeredDatabase(databases, binding);
      const scope = currentActiveDatabaseScope(snapshotOwner);
      if (scope?.database === binding.name) {
        return scope.db as ApplicationDatabaseClient<typeof binding.schema>;
      }
      if (databaseAccessPolicies(registered.binding).length > 0) {
        throw new Error(`context.database(${binding.name}) requires an active request or transaction scope so PostgreSQL trusted context can be installed with SET LOCAL. Use context.run(...) or context.transaction(...).`);
      }
      return registered.db as ApplicationDatabaseClient<typeof binding.schema>;
    },
    async run(binding, handler, runOptions) {
      if (enclosingSnapshot(binding)) return handler();
      assertAdmittedAuthorityUnchanged();
      const registered = registeredDatabase(databases, binding);
      const trusted = prepareTrustedContext(registered.binding, admittedContext);
      const statementTimeoutMs = boundedStatementTimeoutMs(runOptions?.timeoutMs);
      const activeBudget = activeRelationalQueryBudget.getStore();
      const querySignal = activeBudget?.signal;
      const enclosingDeadlineMs = activeBudget?.deadlineMs;
      assertRelationalQueryWithinBudget(enclosingDeadlineMs, querySignal);
      return registered.db.transaction(async (tx) => {
        const ownDeadlineMs = statementTimeoutMs !== undefined ? Date.now() + statementTimeoutMs : undefined;
        const deadlineMs = ownDeadlineMs !== undefined && enclosingDeadlineMs !== undefined
          ? Math.min(ownDeadlineMs, enclosingDeadlineMs)
          : (ownDeadlineMs ?? enclosingDeadlineMs);
        if (statementTimeoutMs !== undefined) {
          assertRelationalQueryWithinBudget(deadlineMs, querySignal);
          const enclosingRemaining = remainingRelationalQueryBudgetMs(enclosingDeadlineMs);
          const appliedTimeoutMs = enclosingRemaining !== undefined
            ? Math.min(statementTimeoutMs, Math.max(1, enclosingRemaining))
            : statementTimeoutMs;
          await applyRelationalTransactionTimeout(tx, appliedTimeoutMs);
        }
        await installAdmittedContext(tx, trusted, principal);
        assertRelationalQueryWithinBudget(deadlineMs, querySignal);
        const scopedDb = deadlineMs !== undefined || querySignal !== undefined
          ? deadlineGuardedDatabaseClient(
              tx as ApplicationDatabaseClient<Readonly<Record<string, unknown>>>,
              deadlineMs,
              querySignal,
            )
          : tx as ApplicationDatabaseClient<Readonly<Record<string, unknown>>>;
        return runWithActiveDatabaseScope(
          snapshotOwner,
          { database: binding.name, db: scopedDb },
          handler,
        );
      });
    },
    async snapshot(binding, handler, snapshotOptions) {
      const enclosing = enclosingSnapshot(binding);
      if (enclosing) {
        const metadata: ApplicationRelationalSnapshotMetadata = Object.freeze({
          sequence: enclosing.sequence,
          asOf: enclosing.asOf,
        });
        return { value: await handler(metadata), sequence: enclosing.sequence, asOf: enclosing.asOf };
      }
      assertAdmittedAuthorityUnchanged();
      if (currentActiveDatabaseScope(snapshotOwner)) throw new Error('A read snapshot cannot start inside a non-snapshot transaction.');
      const registered = registeredDatabase(databases, binding);
      // PostgreSQL requires isolation selection before any transaction SQL.
      // Validate the trusted scope before even that first statement.
      const trusted = prepareTrustedContext(registered.binding, admittedContext);
      const statementTimeoutMs = boundedStatementTimeoutMs(snapshotOptions?.timeoutMs);
      const activeBudget = activeRelationalQueryBudget.getStore();
      const querySignal = activeBudget?.signal;
      const enclosingDeadlineMs = activeBudget?.deadlineMs;
      assertRelationalQueryWithinBudget(enclosingDeadlineMs, querySignal);
      const notificationStatus = options.notificationStatus;
      if (notificationStatus && (notificationStatus.binding !== binding || registered.binding !== binding)) {
        throw new Error('Notification status requires the exact selected database.');
      }
      const includeChangeSequence = snapshotOptions?.includeChangeSequence !== false;
      const snapshotTransaction = async (
        tx: ApplicationDatabaseClient<Readonly<Record<string, unknown>>>,
        status?: NotificationStatusReader,
      ) => {
        const ownDeadlineMs = statementTimeoutMs !== undefined ? Date.now() + statementTimeoutMs : undefined;
        const deadlineMs = ownDeadlineMs !== undefined && enclosingDeadlineMs !== undefined
          ? Math.min(ownDeadlineMs, enclosingDeadlineMs)
          : (ownDeadlineMs ?? enclosingDeadlineMs);
        await tx.execute(sql.raw('set transaction isolation level repeatable read read only'));
        if (statementTimeoutMs !== undefined) {
          assertRelationalQueryWithinBudget(deadlineMs, querySignal);
          const enclosingRemaining = remainingRelationalQueryBudgetMs(enclosingDeadlineMs);
          const appliedTimeoutMs = enclosingRemaining !== undefined
            ? Math.min(statementTimeoutMs, Math.max(1, enclosingRemaining))
            : statementTimeoutMs;
          await applyRelationalTransactionTimeout(tx, appliedTimeoutMs);
        }
        await installAdmittedContext(tx, trusted, principal);
        assertRelationalQueryWithinBudget(deadlineMs, querySignal);
        let sequence = 0;
        let asOf = now().toISOString();
        if (includeChangeSequence) {
          // The cursor is the change frontier this REPEATABLE READ snapshot
          // sees. Every change at or below it committed before the snapshot, so
          // the snapshot reflects it; anything positioned later lands above it
          // for changes() to return. Reads take no lock and never wait on writers.
          const rows = await tx.execute(sql`select position as sequence, transaction_timestamp()::text as as_of from archimancy_model_change_commit_frontier where singleton = true`);
          sequence = numericResult(rows, 'sequence');
          asOf = timestampResult(rows, 'as_of', now);
        }
        const snapshot: ActiveReadSnapshot = {
          owner: snapshotOwner, database: registered.binding,
          authorityDigest: contextDigest(admittedContext),
          sequence,
          asOf,
          open: true,
          ...(status ? { notificationStatus: status } : {}),
        };
        const metadata: ApplicationRelationalSnapshotMetadata = Object.freeze({
          sequence: snapshot.sequence,
          asOf: snapshot.asOf,
        });
        const scopedDb = deadlineMs !== undefined || querySignal !== undefined
          ? deadlineGuardedDatabaseClient(
              tx as ApplicationDatabaseClient<Readonly<Record<string, unknown>>>,
              deadlineMs,
              querySignal,
            )
          : tx as ApplicationDatabaseClient<Readonly<Record<string, unknown>>>;
        try {
          const value = await runWithActiveDatabaseScope(
            snapshotOwner,
            { database: binding.name, db: scopedDb },
            () => activeReadSnapshot.run(snapshot, () => handler(metadata)),
          );
          return { value, sequence: snapshot.sequence, asOf: snapshot.asOf };
        } finally {
          snapshot.open = false;
        }
      };
      return notificationStatus && trusted.hasPresentContext
        ? notificationStatus.transaction(snapshotTransaction)
        : registered.db.transaction(snapshotTransaction);
    },
    async changes(binding, afterSequence, limit = 100, changeOptions = {}) {
      if (!Number.isSafeInteger(afterSequence) || afterSequence < 0) throw new Error('Application model change cursor sequence must be a non-negative safe integer.');
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1_000) throw new Error('Application model change page limit must be between 1 and 1000.');
      const registered = registeredDatabase(databases, binding);
      return context.run(binding, async () => {
        const db = context.database(binding);
        const digests = relationalReadChangeScopeDigests(
          registered.binding,
          admittedContext,
        );
        const columns = changeOptions.fields === 'invalidation'
          ? sql.raw('commit_position, model, operation, context_digest, recorded_at')
          : sql.raw('commit_position, model, operation, identity, revision, context_digest, changed_fields, recorded_at');
        // Position committed changes first, in its own statement, then read
        // through the frontier it returns: nothing at or below it can appear later.
        const highWatermark = await positionApplicationModelChanges(drizzleChangeLogExecute(db));
        const rows = await db.execute(sql`
          select ${columns}
          from archimancy_model_changes
          where commit_position > ${afterSequence} and commit_position <= ${highWatermark}
            and context_digest in (${sql.join(digests.map((digest) => sql`${digest}`), sql`, `)})
          order by commit_position asc
          limit ${limit}
        `);
        const floorRows = await db.execute(sql`select coalesce(min(commit_position), 0) as floor from archimancy_model_changes`);
        const items = applicationChangeRows(rows);
        return {
          items,
          retentionFloor: numericResult(floorRows, 'floor'),
          highWatermark: items.length < limit ? highWatermark : items[items.length - 1]?.sequence ?? afterSequence,
        };
      });
    },
    async transaction(binding, handler) {
      if (enclosingSnapshot(binding)) throw new Error('Observable writes are not allowed inside a read snapshot.');
      assertAdmittedAuthorityUnchanged();
      const registered = registeredDatabase(databases, binding);
      const trusted = prepareTrustedContext(registered.binding, admittedContext);
      return registered.db.transaction(async (tx) => {
        await installAdmittedContext(tx, trusted, principal);
        const scopes = applicationRelationalChangeScopes(admittedContext);
        const changeScope = relationalChangeScopeDigest(registered.binding, admittedContext);
        const sharedChangeScope = applicationRelationalChangeScopeDigest(scopes);
        const collector = new MutableChangeCollector(
          registered.binding,
          changeScope,
          sharedChangeScope,
          scopes,
          admittedContext,
          now,
        );
        // typecast: the transaction is created by the same schema-bound Drizzle database and preserves that schema at runtime.
        const typedTransaction = tx as unknown as ApplicationDatabaseClient<typeof binding.schema>;
        const result = await runWithActiveDatabaseScope(
          snapshotOwner,
          { database: binding.name, db: typedTransaction as ApplicationDatabaseClient<Readonly<Record<string, unknown>>>, changes: collector },
          () => handler({ db: typedTransaction, changes: collector }),
        );
        const pending = collector.pending();
        await persistApplicationChanges(tx, pending);
        return result;
      });
    },
    async get<TTable extends AnyPgTable>(model: PromotedDrizzleTable<TTable>, identity: unknown): Promise<ApplicationModelSnapshot<InferSelectModel<TTable>, unknown> | undefined> {
      const binding = databaseForModel(databases, model);
      return context.run(binding, async () => {
        const db = context.database(binding);
        const facet = getRequiredDrizzleApplicationModelFacet(model);
        if (facet.identity.encoding !== 'scalar') throw new Error('archimancy-native-tuple-surface-unqualified: relational adapter');
        const identityField = facet.identity.fields[0];
        const identityColumn = identityField ? getTableColumns(model)[identityField] : undefined;
        if (!identityColumn) throw new Error(`Model ${facet.name} has no usable scalar identity column.`);
        const nativeTable: AnyPgTable = model;
        const rows = await db.select().from(nativeTable).where(eq(identityColumn, identity)).limit(1);
        // typecast: Drizzle selected the complete promoted native table; its row shape is the table's inferred select model.
        const value = rows[0] as InferSelectModel<TTable> | undefined;
        if (!value) return undefined;
        const revision = facet.revision ? String(Reflect.get(value, facet.revision.field)) : undefined;
        return { identity, value, ...(revision ? { revision } : {}) };
      });
    },
    async update<TTable extends AnyPgTable>(model: PromotedDrizzleTable<TTable>, snapshot: ApplicationModelSnapshot<InferSelectModel<TTable>, unknown>, patch: Partial<InferInsertModel<TTable>>, updateOptions: ApplicationUpdateOptions = {}): Promise<ApplicationModelUpdateResult<InferSelectModel<TTable>, unknown>> {
      const binding = databaseForModel(databases, model);
      const execute = async (): Promise<ApplicationModelUpdateResult<InferSelectModel<TTable>, unknown>> => {
        const db = context.database(binding);
        const facet = getRequiredDrizzleApplicationModelFacet(model);
        if (facet.identity.encoding !== 'scalar') throw new Error('archimancy-native-tuple-surface-unqualified: relational adapter');
        const effectivePolicy = facet.relationalAccess === 'global'
          ? undefined
          : facet.relationalAccessPolicy ?? binding.access;
        if (effectivePolicy && admittedContext.values[effectivePolicy.context.name] === undefined) {
          throw new Error(
            `Required trusted context ${effectivePolicy.context.name} is missing for model ${facet.name}.`,
          );
        }
        const scope = currentActiveDatabaseScope(snapshotOwner);
        if (!scope?.changes) throw new Error(`Model ${facet.name} update requires an observable transaction scope.`);
        if (Object.keys(patch).length === 0) return { identity: snapshot.identity, value: snapshot.value, ...(snapshot.revision ? { revision: snapshot.revision } : {}), changed: false };
        const identityField = facet.identity.fields[0];
        const identityColumn = identityField ? getTableColumns(model)[identityField] : undefined;
        if (!identityColumn) throw new Error(`Model ${facet.name} has no usable scalar identity column.`);
        const revisionField = facet.revision?.field;
        const revisionColumn = revisionField ? getTableColumns(model)[revisionField] : undefined;
        if (updateOptions.ifRevision && !revisionColumn) throw new Error(`Model ${facet.name} does not declare a revision column.`);
        const revision = revisionColumn ? nextRevision() : undefined;
        const nativeTable: TTable = model;
        const readableTable: AnyPgTable = model;
        const beforeRows = await db.select().from(readableTable)
          .where(eq(identityColumn, snapshot.identity))
          .for('update')
          .limit(1);
        const before = beforeRows[0] as InferSelectModel<TTable> | undefined;
        if (!before) {
          throw new Error(
            `Model ${facet.name} identity ${JSON.stringify(snapshot.identity)} was not found.`,
          );
        }
        if (
          updateOptions.ifRevision
          && revisionField
          && String(Reflect.get(before, revisionField)) !== updateOptions.ifRevision
        ) {
          throw new ApplicationModelRevisionConflict(
            facet.name,
            snapshot.identity,
            updateOptions.ifRevision,
          );
        }
        const where = updateOptions.ifRevision && revisionColumn
          ? and(eq(identityColumn, snapshot.identity), eq(revisionColumn, updateOptions.ifRevision))
          : eq(identityColumn, snapshot.identity);
        const values = { ...patch, ...(revisionField && revision ? { [revisionField]: revision } : {}) };
        const rows = await db.update(nativeTable).set(values).where(where).returning();
        // typecast: returning() selected the complete native table after the update.
        const value = rows[0] as InferSelectModel<TTable> | undefined;
        if (!value) {
          if (updateOptions.ifRevision) throw new ApplicationModelRevisionConflict(facet.name, snapshot.identity, updateOptions.ifRevision);
          throw new Error(`Model ${facet.name} identity ${JSON.stringify(snapshot.identity)} was not found.`);
        }
        scope.changes.record(model, 'update', {
          identity: snapshot.identity,
          ...(revision ? { revision } : {}),
          changedFields: Object.keys(patch).sort(),
          before,
          after: value,
        });
        return { identity: snapshot.identity, value, ...(revision ? { revision } : {}), changed: true };
      };
      const activeScope = currentActiveDatabaseScope(snapshotOwner);
      if (activeScope?.database === binding.name && activeScope?.changes) return execute();
      return context.transaction(binding, execute);
    },
  };
  if (options.notificationStatus) {
    const { binding } = options.notificationStatus;
    queryNotificationStatus.set(context, async (id) => {
      const snapshot = enclosingSnapshot(binding);
      if (!snapshot) throw new Error('Notification status requires an active read snapshot.');
      if (!snapshot.notificationStatus) throw new Error('Notification status requires an admitted scope.');
      const status = await snapshot.notificationStatus(id);
      enclosingSnapshot(binding);
      return status;
    });
  }
  return context;
}

class MutableChangeCollector implements ApplicationChangeCollector {
  readonly #changes: ApplicationModelChange[] = [];
  constructor(
    readonly database: ApplicationDatabaseBinding,
    readonly contextDigest: string,
    readonly sharedContextDigest: string,
    readonly scopes: ApplicationRelationalChangeScopes,
    readonly admitted: ApplicationAdmittedContext,
    readonly now: () => Date,
  ) {}
  invalidate<TTable extends AnyPgTable>(model: PromotedDrizzleTable<TTable>, options: ApplicationChangeOptions = {}): void {
    assertModelDatabase(model, this.database);
    this.record(model, 'invalidate', options);
  }
  reset<TTable extends AnyPgTable>(model: PromotedDrizzleTable<TTable>): void {
    assertModelDatabase(model, this.database);
    this.record(model, 'reset', {});
  }
  record<TTable extends AnyPgTable>(model: PromotedDrizzleTable<TTable>, operation: ApplicationModelChange['operation'], options: ApplicationChangeOptions): void {
    const facet = getRequiredDrizzleApplicationModelFacet(model);
        if (facet.identity.encoding !== 'scalar') throw new Error('archimancy-native-tuple-surface-unqualified: relational adapter');
    const effectivePolicy = facet.relationalAccess === 'global'
      ? undefined
      : facet.relationalAccessPolicy ?? this.database.access;
    if (!effectivePolicy) {
      this.#changes.push(Object.freeze({
        model: facet.name,
        operation,
        ...(options.identity !== undefined ? { identity: options.identity } : {}),
        ...(options.revision ? { revision: options.revision } : {}),
        contextDigest: this.sharedContextDigest,
        ...(options.changedFields ? { changedFields: [...new Set(options.changedFields)].sort() } : {}),
        recordedAt: this.now().toISOString(),
      }));
      return;
    }
    if (this.admitted.values[effectivePolicy.context.name] === undefined) {
      throw new Error(
        `Required trusted context ${effectivePolicy.context.name} is missing for model ${facet.name}.`,
      );
    }
    const modelContextDigest = applicationRelationalChangeScopeDigest(
      this.scopes,
      effectivePolicy.context.name,
    );
    const scopedChange = Object.freeze({
      model: facet.name,
      operation,
      ...(options.identity !== undefined ? { identity: options.identity } : {}),
      ...(options.revision ? { revision: options.revision } : {}),
      contextDigest: modelContextDigest,
      ...(options.changedFields ? { changedFields: [...new Set(options.changedFields)].sort() } : {}),
      recordedAt: this.now().toISOString(),
    });
    this.#changes.push(scopedChange);
    if (!facet.invalidation) return;
    if (operation !== 'reset') {
      if (!Object.hasOwn(options, 'before') || !Object.hasOwn(options, 'after')) {
        throw new Error(
          `Model ${facet.name} conditional shared invalidation requires explicit complete before and after rows; use null to mark an absent row.`,
        );
      }
      const { property, equals } = facet.invalidation.sharedWhen;
      const rowMatches = (
        row: Readonly<Record<string, unknown>> | null | undefined,
        position: 'before' | 'after',
      ): boolean => {
        if (row === null) return false;
        if (!row || !Object.hasOwn(row, property)) {
          throw new Error(
            `Model ${facet.name} conditional shared invalidation ${position} row is missing ${property}.`,
          );
        }
        return canonicalJsonV1String(Reflect.get(row, property))
          === canonicalJsonV1String(equals);
      };
      const sharedBefore = rowMatches(options.before, 'before');
      const sharedAfter = rowMatches(options.after, 'after');
      if (!sharedBefore && !sharedAfter) return;
    }
    this.#changes.push(Object.freeze({
      model: facet.name,
      operation: 'invalidate',
      contextDigest: this.sharedContextDigest,
      recordedAt: this.now().toISOString(),
      sharedCopy: true,
    }));
  }
  pending(): readonly ApplicationModelChange[] {
    return this.#changes;
  }
}

interface PreparedTrustedContext {
  readonly setting: string;
  readonly serialized: string;
}

interface PreparedTrustedContexts {
  readonly entries: readonly PreparedTrustedContext[];
  readonly hasPresentContext: boolean;
}

function databaseAccessPolicies(binding: ApplicationDatabaseBinding): readonly ApplicationPostgresRlsPolicy[] {
  const modelPolicies = applicationDatabaseModelAccessPolicies(binding);
  if (!binding.access && modelPolicies.length === 0) return [];
  const result: ApplicationPostgresRlsPolicy[] = [];
  const seenSettings = new Map<string, ApplicationPostgresRlsPolicy>();
  for (const policy of [...(binding.access ? [binding.access] : []), ...modelPolicies]) {
    const settingLower = policy.setting.toLowerCase();
    if (settingLower === 'archimancy.principal.id'
      || settingLower === 'archimancy.principal.causal_id') {
      throw new Error('Application relational access context cannot replace a reserved actor attribution setting.');
    }
    const existing = seenSettings.get(settingLower);
    if (existing) {
      if (
        existing.context.name !== policy.context.name
        || canonicalJsonV1String(existing.context.contract.jsonSchema)
          !== canonicalJsonV1String(policy.context.contract.jsonSchema)
      ) {
        throw new Error(
          `Database ${binding.name} binds PostgreSQL setting ${policy.setting} from incompatible trusted contexts ${existing.context.name} and ${policy.context.name}.`,
        );
      }
      continue;
    }
    seenSettings.set(settingLower, policy);
    result.push(policy);
  }
  return result;
}

function prepareTrustedContext(binding: ApplicationDatabaseBinding, admitted: ApplicationAdmittedContext): PreparedTrustedContexts {
  const policies = databaseAccessPolicies(binding);
  if (policies.length === 0) return { entries: [], hasPresentContext: false };
  const strictModelSettings = new Set(
    applicationDatabaseModelAccessPolicies(binding).map((policy) => policy.setting.toLowerCase()),
  );
  const entries: PreparedTrustedContext[] = [];
  let hasPresentContext = false;
  for (const policy of policies) {
    const isDatabaseDefault = binding.access !== undefined && policy === binding.access;
    const raw = admitted.values[policy.context.name];
    if (raw === undefined) {
      if (isDatabaseDefault) {
        if (policy.default === 'global') {
          // A mixed primary DB with a global default may still host models with
          // `access: 'required'`. Clear any pooled session GUC to empty string
          // so PostgreSQL FORCE ROW LEVEL SECURITY denies rows on those models.
          if (strictModelSettings.has(policy.setting.toLowerCase())) {
            entries.push({ setting: policy.setting, serialized: '' });
          }
          continue;
        }
        throw new Error(`Required trusted context ${policy.context.name} is missing for database ${binding.name}.`);
      }
      // Per-model strict RLS policy on a mixed database: clear any pooled session
      // GUC to empty string so PostgreSQL FORCE ROW LEVEL SECURITY denies rows
      // when this caller has no admitted value for that model's context.
      entries.push({ setting: policy.setting, serialized: '' });
      continue;
    }
    const value = validateTrustedContextValue(policy.context, raw);
    hasPresentContext = true;
    entries.push({
      setting: policy.setting,
      serialized: typeof value === 'string' ? value : JSON.stringify(value),
    });
  }
  return { entries, hasPresentContext };
}

function boundedStatementTimeoutMs(timeoutMs: number | undefined): number | undefined {
  if (timeoutMs === undefined) return undefined;
  if (typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs) || timeoutMs < 1) {
    throw new Error('Application relational query timeoutMs must be a positive finite number.');
  }
  // PostgreSQL statement_timeout accepts a 32-bit signed millisecond integer (max 2147483647ms).
  return Math.min(2_147_483_647, Math.max(1, Math.trunc(timeoutMs)));
}

const RELATIONAL_TRANSACTION_TIMEOUT_HEADROOM_MS = 2_000;

/**
 * Computes PostgreSQL 17 `transaction_timeout` with headroom strictly above
 * `statement_timeout`. In PostgreSQL 17, `transaction_timeout` raises FATAL
 * (`25P04`) and terminates the backend connection (surfacing `08P01: server
 * conn crashed?` under PgBouncer), whereas `statement_timeout` raises a clean
 * `ERROR 57014` without killing the backend. Giving `transaction_timeout` at
 * least +2000ms / 1.25x headroom guarantees single slow statements always hit
 * clean `57014` first while zombie multi-statement transactions still terminate.
 */
/** @internal Computes PostgreSQL 17 `transaction_timeout` strictly above `statement_timeout`. */
export function relationalTransactionTimeoutMs(statementTimeoutMs: number): number {
  const withHeadroom = Math.max(
    statementTimeoutMs + RELATIONAL_TRANSACTION_TIMEOUT_HEADROOM_MS,
    Math.ceil(statementTimeoutMs * 1.25),
  );
  return Math.min(2_147_483_647, withHeadroom);
}

/**
 * Sets both PostgreSQL `statement_timeout` and (on PostgreSQL 17+, where supported)
 * `transaction_timeout` (with headroom strictly above `statement_timeout`) in a
 * single round-trip so single slow statements cancel cleanly with `57014` without
 * killing pooled PgBouncer backends while hung multi-statement transactions still
 * terminate at the server.
 */
async function applyRelationalTransactionTimeout(
  tx: ApplicationDatabaseClient<Readonly<Record<string, unknown>>>,
  timeoutMs: number,
): Promise<void> {
  const statementValue = `${timeoutMs}ms`;
  const transactionValue = `${relationalTransactionTimeoutMs(timeoutMs)}ms`;
  await tx.execute(sql`select set_config(${'statement_timeout'}, ${statementValue}, true), case when exists (select 1 from pg_settings where name = ${'transaction_timeout'}) then set_config(${'transaction_timeout'}, ${transactionValue}, true) end`);
}

function createRelationalTransactionTimeoutError(signal?: AbortSignal): Error & { readonly code: string } {
  const cause = signal?.aborted ? signal.reason : undefined;
  const error = Object.assign(
    new Error(
      'Application relational query exceeded its transaction execution budget.',
      cause !== undefined ? { cause } : undefined,
    ),
    { code: '25P04' as const },
  );
  return error;
}

/** @internal Throws SQLSTATE `25P04` if the active relational query budget deadline or budget signal has expired, or `ARCHIMANCY_QUERY_CALLER_ABORTED` (`AbortError`) if only the caller disconnected. */
export function assertRelationalQueryWithinBudget(
  deadlineMs: number | undefined,
  signal: AbortSignal | undefined,
  signals?: {
    readonly budgetSignal?: AbortSignal;
    readonly callerSignal?: AbortSignal;
  },
): void {
  const active = signals ?? activeRelationalQueryBudget.getStore();
  if (
    active?.budgetSignal?.aborted
    || (deadlineMs !== undefined && Date.now() >= deadlineMs)
  ) {
    throw createRelationalTransactionTimeoutError(active?.budgetSignal?.aborted ? active.budgetSignal : signal);
  }
  if (active?.callerSignal?.aborted) {
    throw createRelationalQueryCallerAbortedError(active.callerSignal);
  }
  if (signal?.aborted) {
    throw createRelationalTransactionTimeoutError(signal);
  }
}

/**
 * Wraps a scoped transaction client so any subsequent SQL statement or Drizzle
 * query execution attempted after the wall-clock deadline or abort signal
 * rejects asynchronously with SQLSTATE `25P04` instead of throwing synchronously
 * or continuing as a zombie background transaction holding connections and heap.
 */
function deadlineGuardedDatabaseClient<TSchema extends Readonly<Record<string, unknown>>>(
  tx: ApplicationDatabaseClient<TSchema>,
  deadlineMs: number | undefined,
  signal: AbortSignal | undefined,
): ApplicationDatabaseClient<TSchema> {
  // Method shorthand avoids esbuild keepNames wrapper overhead while preserving lazy async rejection.
  const h = {
    c(): readonly [unknown] | undefined {
      try {
        assertRelationalQueryWithinBudget(deadlineMs, signal);
        return undefined;
      } catch (e) {
        return [e];
      }
    },
    a(fn: (...args: unknown[]) => unknown, self: unknown, args: unknown[]): unknown {
      const err = h.c();
      return err ? Promise.reject(err[0]) : fn.apply(self, args);
    },
    s(e: unknown): object {
      const r = function () { return Promise.reject(e); };
      const s: Record<string, unknown> = {
        execute: r,
        all: r,
        values: r,
        get: r,
        run: r,
        // biome-ignore lint/suspicious/noThenProperty: Intentional lazy thenable so expired Drizzle QueryPromise calls reject asynchronously.
        then(a?: (v: never) => unknown, b?: (x: unknown) => unknown) { return r().then(a, b); },
        catch(b?: (x: unknown) => unknown) { return r().catch(b); },
        finally(f?: () => void) { return r().finally(f); },
        setToken() { return s; },
        prepare() { return s; },
        mapResult(v: unknown) { return v; },
        isResponseInArrayMode() { return false; },
      };
      return s;
    },
  };
  let cachedSession: object | undefined;
  let cachedQueryApi: object | undefined;
  return new Proxy(tx, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, target);
      if (prop === 'session') {
        if (!value || typeof value !== 'object') return value;
        if (!cachedSession) {
          cachedSession = new Proxy(value as object, {
            get(sTarget, sProp, sReceiver) {
              const sVal = Reflect.get(sTarget, sProp, sReceiver);
              if (typeof sVal !== 'function') return sVal;
              if (sProp === 'prepareQuery') {
                return function (this: unknown, ...args: unknown[]) {
                  const err = h.c();
                  if (err) return h.s(err[0]);
                  const prepared = sVal.apply(this === sReceiver ? sTarget : this, args);
                  return prepared && typeof prepared === 'object'
                    ? new Proxy(prepared as object, {
                        get(pTarget, pProp, pReceiver) {
                          const pVal = Reflect.get(pTarget, pProp, pReceiver);
                          if (typeof pVal !== 'function') return pVal;
                          if (typeof pProp === 'string' && /^(execute|all|values|get|run)$/.test(pProp)) {
                            return function (this: unknown, ...pArgs: unknown[]) {
                              return h.a(pVal as (...a: unknown[]) => unknown, this === pReceiver ? pTarget : this, pArgs);
                            };
                          }
                          return pVal.bind(pTarget);
                        },
                      })
                    : prepared;
                };
              }
              if (sProp === 'execute' || sProp === 'transaction') {
                return function (this: unknown, ...args: unknown[]) {
                  return h.a(sVal as (...a: unknown[]) => unknown, this === sReceiver ? sTarget : this, args);
                };
              }
              return sVal.bind(sTarget);
            },
          });
        }
        return cachedSession;
      }
      if (prop === 'query') {
        if (!value || typeof value !== 'object') return value;
        if (!cachedQueryApi) {
          cachedQueryApi = new Proxy(value as object, {
            get(qTarget, qProp, qReceiver) {
              const tableApi = Reflect.get(qTarget, qProp, qReceiver);
              if (!tableApi || typeof tableApi !== 'object') return tableApi;
              return new Proxy(tableApi as object, {
                get(tTarget, tProp, tReceiver) {
                  const method = Reflect.get(tTarget, tProp, tReceiver);
                  if (typeof method !== 'function') return method;
                  return function (this: unknown, ...args: unknown[]) {
                    const err = h.c();
                    return err ? h.s(err[0]) : method.apply(this === tReceiver ? tTarget : this, args);
                  };
                },
              });
            },
          });
        }
        return cachedQueryApi;
      }
      if (typeof value !== 'function') return value;
      if (prop === 'transaction') {
        return function (
          this: unknown,
          callback: (nestedTx: ApplicationDatabaseClient<TSchema>) => unknown,
          ...rest: unknown[]
        ) {
          return h.a(value as (...a: unknown[]) => unknown, target, [
            typeof callback === 'function'
              ? (nestedTx: ApplicationDatabaseClient<TSchema>) => {
                  const err = h.c();
                  return err
                    ? Promise.reject(err[0])
                    : callback(deadlineGuardedDatabaseClient(nestedTx, deadlineMs, signal));
                }
              : callback,
            ...rest,
          ]);
        };
      }
      if (typeof prop === 'string' && !/^(\$?(with|count)|select(Distinct(On)?)?|insert|update|delete|refreshMaterializedView|rollback)$/.test(prop)) {
        return function (this: unknown, ...args: unknown[]) {
          return h.a(value as (...a: unknown[]) => unknown, this === receiver ? receiver : target, args);
        };
      }
      return value.bind(receiver);
    },
  });
}

async function installAdmittedContext<TSchema extends Readonly<Record<string, unknown>>>(
  db: ApplicationDatabaseClient<TSchema>,
  trusted: PreparedTrustedContexts,
  principal: ApplicationCommandPrincipal | undefined,
): Promise<void> {
  for (const entry of trusted.entries) {
    await db.execute(sql`select set_config(${entry.setting}, ${entry.serialized}, true)`);
  }
  // Match command attribution using the same canonical admitted principal.
  // Explicit empty local values clear any earlier pooled actor; a scope DTO
  // or malformed reserved value cannot supply an identity.
  await db.execute(sql`select set_config(${'archimancy.principal.id'}, ${principal?.id ?? ''}, true)`);
  await db.execute(sql`select set_config(${'archimancy.principal.causal_id'}, ${applicationCommandCausalPrincipalId(principal) ?? ''}, true)`);
}

async function persistApplicationChanges<TSchema extends Readonly<Record<string, unknown>>>(db: ApplicationDatabaseClient<TSchema>, changes: readonly ApplicationModelChange[]): Promise<void> {
  await appendApplicationModelChanges(drizzleChangeLogExecute(db), changes.map((change) => ({
    model: change.model,
    operation: change.operation,
    identityJson: change.identity === undefined ? null : JSON.stringify(change.identity),
    revision: change.revision ?? null,
    contextDigest: change.contextDigest,
    changedFieldsJson: change.changedFields ? JSON.stringify(change.changedFields) : null,
    recordedAt: change.recordedAt,
    sharedCopy: change.sharedCopy === true,
  })));
}

/** Runs the change log's numbered-parameter SQL through a Drizzle client. */
function drizzleChangeLogExecute<TSchema extends Readonly<Record<string, unknown>>>(db: ApplicationDatabaseClient<TSchema>): ApplicationModelChangeLogExecute {
  return async (text, parameters) => {
    const chunks = text.split(/\$(\d+)/u).map((part, index) => index % 2 === 0 ? sql.raw(part) : sql`${parameters[Number(part) - 1]}`);
    const result: unknown = await db.execute(sql.join(chunks, sql.raw('')));
    // postgres.js returns the rows; other Drizzle drivers wrap them.
    const rows: unknown = Array.isArray(result) ? result : result && typeof result === 'object' ? Reflect.get(result, 'rows') : undefined;
    return Array.isArray(rows) ? rows : [];
  };
}

function guardedRelationalDdlSql(relationName: string, ddl: string): string {
  const trimmed = ddl.trim().replace(/;+$/u, '');
  return `DO $archimancy_rel_ddl$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = current_schema() AND c.relname = ${quoteSqlLiteral(relationName)}
  ) THEN
    ${trimmed};
  END IF;
END
$archimancy_rel_ddl$;`;
}

export function applicationRelationalFrameworkMigrationSql(database: ApplicationDatabaseBinding, models: readonly RelationalModelRuntimeTable[]): string {
  const statements = [
    guardedRelationalDdlSql('archimancy_model_change_commit_frontier', `CREATE TABLE IF NOT EXISTS archimancy_model_change_commit_frontier (\n  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),\n  position bigint NOT NULL CHECK (position >= 0)\n)`),
    `DO $archimancy_frontier_seed$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM archimancy_model_change_commit_frontier WHERE singleton = true) THEN
    INSERT INTO archimancy_model_change_commit_frontier (singleton, position)
    VALUES (true, 0)
    ON CONFLICT (singleton) DO NOTHING;
  END IF;
END
$archimancy_frontier_seed$;`,
    guardedRelationalDdlSql('archimancy_model_changes', `CREATE TABLE IF NOT EXISTS archimancy_model_changes (\n  sequence bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,\n  commit_position bigint,\n  model text NOT NULL,\n  operation text NOT NULL CHECK (operation IN ('insert', 'update', 'delete', 'invalidate', 'reset')),\n  identity jsonb,\n  revision text,\n  context_digest text NOT NULL,\n  changed_fields jsonb,\n  recorded_at timestamptz NOT NULL\n)`),
    "DO $archimancy_add_col$ DECLARE rel oid := pg_catalog.to_regclass('archimancy_model_changes'); BEGIN IF rel IS NOT NULL AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_attribute WHERE attrelid = rel AND attname = 'commit_position' AND NOT attisdropped) THEN ALTER TABLE archimancy_model_changes ADD COLUMN IF NOT EXISTS commit_position bigint; END IF; END $archimancy_add_col$;",
    "DO $archimancy_add_col$ DECLARE rel oid := pg_catalog.to_regclass('archimancy_model_changes'); BEGIN IF rel IS NOT NULL AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_attribute WHERE attrelid = rel AND attname = 'shared_copy' AND NOT attisdropped) THEN ALTER TABLE archimancy_model_changes ADD COLUMN IF NOT EXISTS shared_copy boolean NOT NULL DEFAULT false; END IF; END $archimancy_add_col$;",
    guardedRelationalDdlSql('archimancy_model_changes_commit_position', 'CREATE UNIQUE INDEX IF NOT EXISTS archimancy_model_changes_commit_position ON archimancy_model_changes (commit_position)'),
    guardedRelationalDdlSql('archimancy_model_changes_model_commit_position', 'CREATE INDEX IF NOT EXISTS archimancy_model_changes_model_commit_position ON archimancy_model_changes (model, commit_position)'),
    guardedRelationalDdlSql('archimancy_model_changes_model_invalidation', "CREATE INDEX IF NOT EXISTS archimancy_model_changes_model_invalidation ON archimancy_model_changes (model, commit_position DESC) WHERE operation IN ('invalidate', 'reset') AND NOT shared_copy AND (identity IS NULL OR identity = 'null'::jsonb)"),
    guardedRelationalDdlSql('archimancy_model_changes_commit_position_active', 'CREATE INDEX IF NOT EXISTS archimancy_model_changes_commit_position_active ON archimancy_model_changes (commit_position, sequence) WHERE NOT shared_copy'),
    guardedRelationalDdlSql('archimancy_model_changes_pending_sequence', 'CREATE INDEX IF NOT EXISTS archimancy_model_changes_pending_sequence ON archimancy_model_changes (sequence) WHERE commit_position IS NULL'),
    guardedRelationalDdlSql('archimancy_model_changes_recorded_at_commit', 'CREATE INDEX IF NOT EXISTS archimancy_model_changes_recorded_at_commit ON archimancy_model_changes (recorded_at, commit_position)'),
    ...applicationModelChangeLogMigrationStatements(),
    `DO $archimancy_notify_fn$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = current_schema() AND p.proname = 'archimancy_notify_channel'
  ) THEN
    CREATE FUNCTION archimancy_notify_channel() RETURNS pg_catalog.trigger LANGUAGE plpgsql SECURITY INVOKER AS 'BEGIN PERFORM pg_catalog.pg_notify(TG_ARGV[0], COALESCE(TG_ARGV[1], '''')); RETURN NULL; END;';
  END IF;
END
$archimancy_notify_fn$;`,
    "DO $archimancy_notify_trg$ DECLARE rel oid := pg_catalog.to_regclass('archimancy_model_changes'); BEGIN IF rel IS NOT NULL AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger WHERE tgname = 'archimancy_model_changes_notify' AND tgrelid = rel AND NOT tgisinternal) THEN CREATE TRIGGER archimancy_model_changes_notify AFTER INSERT ON archimancy_model_changes FOR EACH STATEMENT EXECUTE FUNCTION archimancy_notify_channel('archimancy_model_changes_ready', ''); END IF; END $archimancy_notify_trg$;",
    guardedRelationalDdlSql('archimancy_public_stream_retention_floors', `CREATE TABLE IF NOT EXISTS archimancy_public_stream_retention_floors (\n  contract_name text NOT NULL,\n  contract_version text NOT NULL,\n  context_digest text NOT NULL,\n  deleted_through bigint NOT NULL CHECK (deleted_through >= 0),\n  updated_at timestamptz NOT NULL DEFAULT now(),\n  PRIMARY KEY (contract_name, contract_version, context_digest)\n)`),
  ];
  for (const model of models) {
    assertModelDatabase(model, database);
    const facet = getRequiredDrizzleApplicationModelFacet(model);
      if (facet.identity.encoding !== 'scalar') throw new Error('archimancy-native-tuple-surface-unqualified: relational adapter');
    if (facet.relationalAccess === 'global') continue;
    const policy = facet.relationalAccessPolicy ?? database.access;
    if (!policy) continue;
    const column = getTableColumns(model)[policy.column];
    if (!column) continue;
    const tableName = quoteSqlIdentifier(facet.table.name);
    const columnName = quoteSqlIdentifier(column.name);
    const rawPolicyName = `archimancy_${facet.table.name}_${policy.context.name}`;
    const policyName = quoteSqlIdentifier(rawPolicyName);
    const setting = quoteSqlLiteral(policy.setting);
    const colVariants = /^[a-z_][a-z0-9_]*$/u.test(column.name)
      ? [column.name, columnName]
      : [columnName];
    const predicates = colVariants.flatMap((name) => [
      `(${name} = current_setting(${setting}::text, true))`,
      `(${name}::text = current_setting(${setting}::text, true))`,
    ]);
    statements.push(`DO $archimancy_rls$
DECLARE
  rel oid;
BEGIN
  SELECT c.oid INTO rel FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = current_schema() AND c.relname = ${quoteSqlLiteral(facet.table.name)};
  IF rel IS NOT NULL AND EXISTS (
    SELECT 1 FROM pg_catalog.pg_class
    WHERE oid = rel AND (NOT relrowsecurity OR NOT relforcerowsecurity)
  ) THEN
    ALTER TABLE ${tableName} ENABLE ROW LEVEL SECURITY;
    ALTER TABLE ${tableName} FORCE ROW LEVEL SECURITY;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = current_schema()
      AND tablename = ${quoteSqlLiteral(facet.table.name)}
      AND policyname = ${quoteSqlLiteral(rawPolicyName)}
      AND qual = ANY(ARRAY[${predicates.map(quoteSqlLiteral).join(', ')}]::text[])
      AND with_check = qual
  ) THEN
    DROP POLICY IF EXISTS ${policyName} ON ${tableName};
    CREATE POLICY ${policyName} ON ${tableName} USING (${columnName}::text = current_setting(${setting}, true)) WITH CHECK (${columnName}::text = current_setting(${setting}, true));
  END IF;
END
$archimancy_rls$;`);
  }
  return `${statements.join('\n\n')}\n`;
}

export function applicationAdmittedContextDigest(admitted: ApplicationAdmittedContext): string {
  return contextDigest(admitted);
}

function registeredDatabase(databases: ReadonlyMap<string, RegisteredDatabase>, binding: ApplicationDatabaseBinding): RegisteredDatabase {
  const registered = databases.get(binding.name);
  if (!registered || binding.kind !== 'applicationDatabase' || binding.provider.kind !== registered.binding.provider.kind) throw new Error(`Database ${binding.name} is not registered in this relational runtime context.`);
  return registered;
}

function databaseForModel<TTable extends AnyPgTable>(databases: ReadonlyMap<string, RegisteredDatabase>, model: PromotedDrizzleTable<TTable>): ApplicationDatabaseBinding {
  const facet = getRequiredDrizzleApplicationModelFacet(model);
        if (facet.identity.encoding !== 'scalar') throw new Error('archimancy-native-tuple-surface-unqualified: relational adapter');
  const registered = databases.get(facet.database);
  if (!registered) throw new Error(`Model ${facet.name} references unregistered database ${facet.database}.`);
  return registered.binding;
}

function assertModelDatabase(model: AnyPgTable, database: ApplicationDatabaseBinding): void {
  const facet = getRequiredDrizzleApplicationModelFacet(model);
        if (facet.identity.encoding !== 'scalar') throw new Error('archimancy-native-tuple-surface-unqualified: relational adapter');
  if (facet.database !== database.name) throw new Error(`Model ${facet.name} belongs to database ${facet.database}, not ${database.name}; cross-database atomic work fails closed.`);
}

type RelationalModelRuntimeTable = AnyPgTable & {
  readonly [applicationModelFacet]: unknown;
};

function contextDigest(admitted: ApplicationAdmittedContext): string {
  const providerContext = Object.fromEntries(
    Object.entries(admitted.values).filter(([name]) => !name.startsWith('archimancy.com/')),
  );
  return nodeLegacyHmacHex({
    key: admitted.digestSecret,
    value: canonicalJsonV1String(providerContext),
  });
}

function freezeAdmittedJson<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) freezeAdmittedJson(child);
    Object.freeze(value);
  }
  return value;
}

function relationalTrustedContext(
  admitted: ApplicationAdmittedContext,
): Readonly<Record<string, JsonValue>> {
  const providerContext = Object.fromEntries(
    Object.entries(admitted.values).filter(
      ([name]) => !name.startsWith('archimancy.com/'),
    ),
  );
  // typecast-boundary: Canonical JSON v1 rejects non-JSON values before the admitted
  // provider context is exposed to application code.
  return freezeAdmittedJson(
    JSON.parse(canonicalJsonV1String(providerContext)) as Record<string, JsonValue>,
  );
}

/**
 * Change delivery follows the database's data-isolation boundary, not the
 * identity of the actor that happened to perform a write. Otherwise a worker,
 * controller, or administrator updating data on a user's behalf produces a
 * change that the user's live query can never observe.
 *
 * Global models therefore write one opaque invalidation scope. RLS-backed
 * models write one scope per validated access-context value, while readers of
 * an RLS-capable database follow both because one query may join scoped and
 * intentionally global models. Full principal, claims, authorization version,
 * and other trusted context remain bound into command/result and query cursors;
 * they are deliberately not change scopes.
 */
function relationalChangeScopeDigest(binding: ApplicationDatabaseBinding, admitted: ApplicationAdmittedContext): string {
  const access = binding.access;
  const scopes = applicationRelationalChangeScopes(admitted);
  if (!access) return applicationRelationalChangeScopeDigest(scopes);
  const raw = admitted.values[access.context.name];
  if (raw === undefined) {
    if (access.default === 'global') return applicationRelationalChangeScopeDigest(scopes);
    throw new Error(`Required trusted context ${access.context.name} is missing for database ${binding.name}.`);
  }
  return applicationRelationalChangeScopeDigest(scopes, access.context.name);
}

function relationalReadChangeScopeDigests(
  binding: ApplicationDatabaseBinding,
  admitted: ApplicationAdmittedContext,
): readonly string[] {
  const scopes = applicationRelationalChangeScopes(admitted);
  const globalDigest = applicationRelationalChangeScopeDigest(scopes);
  const digests: string[] = [];
  if (binding.access) {
    const raw = admitted.values[binding.access.context.name];
    if (raw === undefined) {
      if (binding.access.default !== 'global') {
        throw new Error(
          `Required trusted context ${binding.access.context.name} is missing for database ${binding.name}.`,
        );
      }
    } else {
      digests.push(applicationRelationalChangeScopeDigest(scopes, binding.access.context.name));
    }
  }
  digests.push(globalDigest);
  for (const policy of databaseAccessPolicies(binding)) {
    if (policy === binding.access) continue;
    if (admitted.values[policy.context.name] === undefined) continue;
    const digest = applicationRelationalChangeScopeDigest(scopes, policy.context.name);
    if (!digests.includes(digest)) digests.push(digest);
  }
  return digests;
}

/**
 * Precomputes opaque invalidation scopes at a secret-holding admission
 * boundary. Durable workers can then select the data scope for their target
 * model without receiving the signing secret or copying raw tenancy values
 * into the generic change log.
 */
export function applicationRelationalChangeScopes(admitted: ApplicationAdmittedContext): ApplicationRelationalChangeScopes {
  const scopes: Record<string, string> = {
    global: nodeLegacyHmacHex({
      key: admitted.digestSecret,
      value: 'archimancy.relational-change-scope.global.v1',
    }),
  };
  for (const [name, value] of Object.entries(admitted.values)) {
    if (name.startsWith('archimancy.com/')) continue;
    scopes[`context:${name}`] = nodeLegacyHmacHex({
      key: admitted.digestSecret,
      value: `archimancy.relational-change-scope.context.v1\0${name}\0${canonicalJsonV1String(value)}`,
    });
  }
  return Object.freeze(scopes);
}

export function applicationRelationalChangeScopeDigest(scopes: ApplicationRelationalChangeScopes, accessContext?: string): string {
  const key = accessContext ? `context:${accessContext}` : 'global';
  const digest = scopes[key];
  if (!digest || !/^[a-f0-9]{64}$/.test(digest)) {
    throw new Error(accessContext
      ? `Application relational change scopes do not contain validated trusted context ${accessContext}.`
      : 'Application relational change scopes do not contain a validated global scope.');
  }
  return digest;
}

function numericResult(rows: unknown, field: string): number {
  const first = Array.isArray(rows) ? rows[0] : undefined;
  const value = first && typeof first === 'object' ? Reflect.get(first, field) : undefined;
  const number = Number(value ?? 0);
  if (!Number.isSafeInteger(number) || number < 0) throw new Error(`PostgreSQL returned invalid ${field} cursor value.`);
  return number;
}

function timestampResult(rows: unknown, field: string, fallbackNow: () => Date): string {
  const first = Array.isArray(rows) ? rows[0] : undefined;
  const value = first && typeof first === 'object' ? Reflect.get(first, field) : undefined;
  if (value === undefined || value === null) return fallbackNow().toISOString();
  const parsed = value instanceof Date ? value : typeof value === 'string' ? new Date(value) : undefined;
  if (!parsed || Number.isNaN(parsed.getTime())) {
    throw new Error(`PostgreSQL returned invalid ${field} snapshot timestamp.`);
  }
  return parsed.toISOString();
}

// typecast-boundary: every reflected PostgreSQL change field is checked before a normalized change record is returned.
function applicationChangeRows(rows: unknown): readonly (ApplicationModelChange & { readonly sequence: number })[] {
  if (!Array.isArray(rows)) return [];
  return rows.map((row) => {
    if (!row || typeof row !== 'object') throw new Error('PostgreSQL returned an invalid application model change row.');
    const sequence = Number(Reflect.get(row, 'commit_position'));
    const model = Reflect.get(row, 'model');
    const operation = Reflect.get(row, 'operation');
    const contextDigestValue = Reflect.get(row, 'context_digest');
    const recordedAt = Reflect.get(row, 'recorded_at');
    if (!Number.isSafeInteger(sequence) || sequence < 1 || typeof model !== 'string' || !['insert', 'update', 'delete', 'invalidate', 'reset'].includes(String(operation)) || typeof contextDigestValue !== 'string') {
      throw new Error('PostgreSQL returned an invalid application model change row.');
    }
    return {
      sequence,
      model,
      operation: operation as ApplicationModelChange['operation'],
      ...(Reflect.get(row, 'identity') !== null && Reflect.get(row, 'identity') !== undefined ? { identity: Reflect.get(row, 'identity') } : {}),
      ...(typeof Reflect.get(row, 'revision') === 'string' ? { revision: Reflect.get(row, 'revision') as string } : {}),
      contextDigest: contextDigestValue,
      ...(Array.isArray(Reflect.get(row, 'changed_fields')) ? { changedFields: Reflect.get(row, 'changed_fields') as string[] } : {}),
      recordedAt: recordedAt instanceof Date ? recordedAt.toISOString() : String(recordedAt),
    };
  });
}

function quoteSqlIdentifier(value: string): string {
  return `"${value.replaceAll('"', '""')}"`;
}

function quoteSqlLiteral(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}
