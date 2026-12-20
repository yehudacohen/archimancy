// typecast-file-boundary: PostgreSQL rows and operation callback values are validated at this disposable provider boundary before becoming public runtime results.
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { access, lstat, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { type ApplicationModelCommandBinding, applicationAdmittedContextDigest, applicationCommandPrincipalValues, applicationGeneratedModelCommandFor, applicationGraphFor, applicationRelationalChangeScopes, DurableCommandRejectedError } from '@archimancy/archimancy';
import type { ApplicationPostgresTransactionSql } from '@archimancy/archimancy/postgres-runtime-contract';
import { validateApplicationImplementationProviderAuthority, validateApplicationProfileProviderAuthority } from '@archimancy/archimancy/profile-authority';
import type {
  ApplicationOperationContract,
  ApplicationOperationRuntime,
  ApplicationQuerySnapshot,
  ApplicationRuntimeInvocationOptions,
} from '@archimancy/client';
import { queryInputKey } from '@archimancy/client';
import { type ApplicationCommandHandlerNode, type ApplicationGraph, type ApplicationImplementationPlan, type ApplicationPrincipal, type ApplicationProfileProviderSelectionContract, canonicalJsonV1String, type JsonValue } from '@archimancy/core';
import {
  type ApplicationLocalWorkloadTableAccess,
  type ApplicationPostgresMigrationArtifact,
  type ApplicationPostgresRetainedMigrationObservation,
  planApplicationPostgresRetainedMigration,
  validateApplicationPostgresMigrationArtifact,
} from '@archimancy/deployment-contract';
import { PGlite, type QueryOptions, type Transaction } from '@electric-sql/pglite';
import { sql as drizzleSql } from 'drizzle-orm';
import { type MigrationMeta, readMigrationFiles } from 'drizzle-orm/migrator';
import { PgDialect, type PgTransactionConfig } from 'drizzle-orm/pg-core';
import { PgliteSession, PgliteTransaction } from 'drizzle-orm/pglite';
import type { JourneyEvidenceReference } from './journey.js';

const digestPattern = /^sha256:[a-f0-9]{64}$/u;
const allowedPsqlDirectives = new Set(['set', 'gset', 'if', 'else', 'endif', 'echo']);
const providerAuthorities = new WeakMap<object, {
  readonly clock: () => Date;
  readonly isCurrent: () => boolean;
  readonly reference: DisposableProviderAuthorityReference;
}>();

export interface DisposableProfileAuthorityReference {
  readonly selection: ApplicationProfileProviderSelectionContract;
  readonly subject: object;
  readonly providerNodeId: string;
}

export interface DisposableImplementationAuthorityReference {
  /** Exact live plan returned by application.implementationPlan(profile). JSON is not authority. */
  readonly plan: ApplicationImplementationPlan;
  readonly subject: object;
  readonly providerNodeId: string;
  readonly bindingId: string;
}

type DisposableProviderAuthorityReference =
  | { readonly profileAuthority: DisposableProfileAuthorityReference; readonly implementationAuthority?: never }
  | { readonly implementationAuthority: DisposableImplementationAuthorityReference; readonly profileAuthority?: never };

export interface DisposablePostgresProviderSelection {
  readonly apiVersion: 'archimancy.disposablePostgresBinding/v1alpha1';
  /** The sole assembly-policy selector used to choose this concrete provider. */
  readonly profile: string;
  readonly variant: string;
  readonly providerNodeId: string;
  readonly authorityName: string;
  readonly implementationId: string;
  readonly configurationDigest: string;
  readonly runtimeAdapter: string;
  readonly secretDigest: string;
}

export interface DisposablePostgresProviderAuthority {
  readonly selection: DisposablePostgresProviderSelection;
  readonly expiresAt: string;
  revoke(): void;
}

export function createDisposablePostgresProviderAuthority(
  selection: DisposablePostgresProviderSelection,
  options: DisposableProviderAuthorityReference & {
    readonly expiresAt: string;
    readonly clock?: () => Date;
  },
): DisposablePostgresProviderAuthority {
  validateProviderSelection(selection);
  const reference = options.implementationAuthority
    ? { implementationAuthority: Object.freeze({ ...options.implementationAuthority }) }
    : { profileAuthority: Object.freeze({ ...options.profileAuthority }) };
  if (Boolean(options.profileAuthority) === Boolean(options.implementationAuthority)) {
    throw new DisposablePostgresAdmissionError('Disposable provider authority requires exactly one authenticated selection lane.');
  }
  validateTrustedSelection(selection, reference);
  if (!Number.isFinite(Date.parse(options.expiresAt))) {
    throw new DisposablePostgresAdmissionError('Disposable provider authority expiry is invalid.');
  }
  let revoked = false;
  const authority = {
    selection: deepFreezeJson(selection), expiresAt: options.expiresAt,
    revoke() { revoked = true; },
  };
  providerAuthorities.set(authority, {
    clock: options.clock ?? (() => new Date()), isCurrent: () => !revoked,
    reference,
  });
  return Object.freeze(authority);
}

export interface DisposableExecutionPrincipal {
  readonly token: string;
  readonly principalId: string;
  readonly workspaceId: string;
  readonly causalId?: string;
  readonly principalScope?: string;
  /** Gateway-admitted actor, bound to this credential rather than a command input. */
  readonly commandPrincipal?: ApplicationPrincipal;
  /** Provider-admitted values for native participant RLS contexts. */
  readonly trustedContextValues?: Readonly<Record<string, JsonValue>>;
}

export interface DisposableGeneratedModelRegistration {
  /** Exact graph-owned operation identity; never a caller-supplied handle. */
  readonly operationId: string;
  /** Source-owned operation identity resolves the current executable binding privately. */
  readonly operation: object;
  /** The application composition holding the graph and its registered operation. */
  readonly composition: object;
}

export type DisposablePostgresValue = string | number | boolean | null;

export interface DisposablePostgresPredicate {
  readonly column: string;
  readonly equals: DisposablePostgresValue;
}

export interface DisposablePostgresApplicationCapability {
  select<TRow extends Record<string, unknown> = Record<string, unknown>>(request: {
    readonly table: string;
    readonly columns: readonly string[];
    readonly where?: readonly DisposablePostgresPredicate[];
    readonly orderBy?: readonly { readonly column: string; readonly direction?: 'asc' | 'desc' }[];
  }): Promise<readonly TRow[]>;
  insert(request: {
    readonly table: string;
    readonly values: Readonly<Record<string, DisposablePostgresValue>>;
  }): Promise<void>;
  update(request: {
    readonly table: string;
    readonly values: Readonly<Record<string, DisposablePostgresValue>>;
    readonly where: readonly DisposablePostgresPredicate[];
  }): Promise<void>;
  sessionContext(): Promise<Readonly<{
    readonly principalId: string;
    readonly workspaceId: string;
    readonly causalId: string;
    readonly principalScope: string;
    readonly currentUser: string;
  }>>;
}

export interface DisposableOperationContext {
  readonly principalId: string;
  readonly workspaceId: string;
  readonly receiptId?: string;
  /** Structured, transaction-scoped access to public application tables. */
  readonly database: DisposablePostgresApplicationCapability;
}

export interface DisposableOperationHandler<TInput = unknown, TOutput = unknown> {
  readonly operationId: string;
  readonly handle: (input: TInput, context: DisposableOperationContext) => TOutput | Promise<TOutput>;
}

export interface DisposableControlRequest<TInput = JsonValue> {
  readonly id: string;
  readonly run: DisposableExecutionRunBinding;
  readonly action: string;
  readonly input: TInput;
}

export interface DisposableControlOccurrenceReceipt<TOutput = JsonValue> {
  readonly apiVersion: 'archimancy.disposableControlOccurrence/v1alpha1';
  readonly requestId: string;
  readonly run: DisposableExecutionRunBinding;
  readonly action: string;
  readonly principalId: string;
  readonly workspaceId: string;
  readonly inputDigest: string;
  readonly status: 'applied' | 'rejected';
  readonly output?: TOutput;
  readonly rejection?: { readonly code: string; readonly message: string };
  readonly evidence: readonly DisposableExecutionEvidence[];
  readonly replayed: boolean;
  readonly occurrence: string;
}

export interface DisposablePostgresExecutionRuntimeOptions {
  readonly application: string;
  readonly applicationDigest: string;
  readonly authority: DisposablePostgresProviderAuthority;
  readonly migration: {
    readonly artifact: ApplicationPostgresMigrationArtifact;
    /** Exact compiler-emitted psql artifact. */
    readonly sql: string;
    /** Exact separate compiler-emitted v5 adoption artifact; never synthesized fixture state. */
    readonly retainedAdoptionSql?: string;
    /** Exact separate compiler-emitted v5 supplemental artifact. */
    readonly retainedAfterFrameworkSql?: string;
  };
  /** Explicit source-owned historical execution; never a completed native migration or external import. */
  readonly historicalBaseline?: DisposableHistoricalBaseline;
  readonly principals: readonly DisposableExecutionPrincipal[];
  readonly commands?: readonly DisposableOperationHandler[];
  readonly queries?: readonly DisposableOperationHandler[];
  readonly runtimes?: readonly DisposableOperationHandler[];
  readonly controls?: readonly DisposableOperationHandler[];
  /** In-process generated bindings are installed only after graph/migration authority checks. */
  readonly generatedModels?: readonly DisposableGeneratedModelRegistration[];
  /**
   * The database access of the workload under test, exactly as Local grants its login role: one entry of
   * `readLocalWorkloadDatabaseAccess(...)` from `@archimancy/compiler` over the application's compile output
   * (or an explicit table/function list). The runtime role holds only these tables and functions, so an
   * undeclared read (for example a trigger reading another table) is refused as on Local.
   *
   * Required by default unless `allowUnrestrictedTableAccess: true` is explicitly set for pure in-process
   * handler unit fixtures that run no compiled workload.
   */
  readonly databaseAccess?: DisposableWorkloadDatabaseAccess;
  /**
   * Explicit opt-out granting the runtime role access to every `public` application table when
   * `databaseAccess` is omitted. Intended only for pure in-process handler unit fixtures that run no
   * compiled workload; cannot be combined with `databaseAccess`.
   */
  readonly allowUnrestrictedTableAccess?: boolean;
  readonly parentDirectory?: string;
  readonly clock?: () => Date;
}

export interface DisposableWorkloadDatabaseAccess {
  readonly tables: readonly ApplicationLocalWorkloadTableAccess[];
  /** Functions in `public` the workload may execute, by name (every overload). */
  readonly functions?: readonly string[];
}

export interface DisposableHistoricalBaseline {
  readonly owner: 'drizzle-orm/postgres@0.45.2';
  /** Original source entrypoint, used by the public compiler to resolve its migration declaration. */
  readonly entrypoint: string;
  readonly migrationsFolder: string;
  readonly journalDigest: string;
  readonly prefixLength: number;
}

export interface DisposableHistoricalBaselineState {
  readonly apiVersion: 'archimancy.disposableHistoricalBaseline/v1alpha1';
  readonly owner: DisposableHistoricalBaseline['owner'];
  readonly descriptorDigest: string;
  readonly sources: readonly { readonly key: string; readonly sourceDigest: string; readonly hash: string; readonly createdAt: number }[];
  /** Disposable observed-prefix acknowledgement; not a production adoption receipt. */
  readonly adopted: boolean;
  readonly nativeReady: boolean;
  readonly store: string;
  /** Runtime-owned occurrence, not an external database adoption or native completion. */
  readonly occurrence: string;
}

export interface DisposableCommandReceipt<TOutput = JsonValue> {
  readonly apiVersion: 'archimancy.disposableCommandReceipt/v1alpha1';
  readonly id: string;
  readonly operationId: string;
  readonly principalId: string;
  readonly workspaceId: string;
  readonly idempotencyKey: string;
  readonly inputDigest: string;
  readonly state: 'committed';
  readonly replayed: boolean;
  readonly output: TOutput;
}

export interface DisposableExecutionRunBinding {
  readonly runId: string;
  readonly sourceRevision: string;
  readonly sourceDigest: string;
  readonly lease: { readonly id: string; readonly scope: string; readonly expiresAt: string };
  readonly artifacts: Readonly<Record<string, string>>;
}

export interface DisposableExecutionEvidence {
  readonly kind: 'physical' | 'provider' | 'public-operation' | 'migration';
  readonly id: string;
  readonly digest: string;
  readonly runId: string;
  readonly leaseId: string;
}

export interface DisposableExecutionClaimIntegrityReceipt {
  readonly requestId: string;
  readonly run: DisposableExecutionRunBinding;
  readonly action: string;
  readonly operationId: string;
  readonly evidence: readonly DisposableExecutionEvidence[];
  /** Integrity only. This seal does not prove that the named action occurred. */
  readonly seal: string;
}

export type DisposableExecutionClaimIntegrityCore = Omit<DisposableExecutionClaimIntegrityReceipt, 'seal'>;

export interface DisposableEngineReopenReceipt {
  readonly apiVersion: 'archimancy.disposableEngineReopenReceipt/v1alpha1';
  readonly run: DisposableExecutionRunBinding;
  readonly action: 'engine-reopen';
  readonly before: { readonly engineSession: string; readonly store: string };
  readonly after: { readonly engineSession: string; readonly store: string };
  readonly evidence: readonly DisposableExecutionEvidence[];
  readonly occurrence: string;
}

export interface DisposableMigrationTransitionRequest {
  readonly id: string;
  readonly run: DisposableExecutionRunBinding;
  readonly fromApplicationDigest: string;
  readonly toApplicationDigest: string;
  readonly migration: DisposablePostgresExecutionRuntimeOptions['migration'];
}

export interface DisposableMigrationTransitionReceipt {
  readonly apiVersion: 'archimancy.disposableMigrationTransitionReceipt/v1alpha1';
  readonly id: string;
  readonly run: DisposableExecutionRunBinding;
  readonly fromApplicationDigest: string;
  readonly toApplicationDigest: string;
  readonly migrationDigest: string;
  readonly store: string;
  readonly evidence: readonly DisposableExecutionEvidence[];
  readonly occurrence: string;
}

export interface DisposablePostgresExecutionRuntime extends ApplicationOperationRuntime {
  readonly profile: string;
  readonly providerReceipt: JourneyEvidenceReference;
  readonly physicalResourceReceipt: JourneyEvidenceReference;
  readonly migrationReceipt: JourneyEvidenceReference;
  /** Observed owned Drizzle execution, separate from native completion. */
  historicalBaselineState(): Promise<DisposableHistoricalBaselineState>;
  /** Execute/replay an increasing source-bound prefix through the pinned Drizzle protocol. */
  applyHistoricalBaseline(prefixLength: number): Promise<DisposableHistoricalBaselineState>;
  /**
   * Acknowledge an observed exact prefix in this disposable store. Legacy native
   * history is translated here; v5 canonical adoption is issued only by the
   * compiler artifact after genuine pending Drizzle execution completes.
   * Neither acknowledgement installs the framework or grants production authority.
   */
  adoptHistoricalBaseline(): Promise<DisposableHistoricalBaselineState>;
  /** Engine-session evidence. It is not an operating-system process identity. */
  physicalState(): { readonly engineSession: string; readonly store: string };
  /** Returns the provider-authenticated identity active in the current asynchronous execution. */
  activePrincipal(): Readonly<DisposableOperationContextWithoutQuery>;
  runAs<T>(token: string, closure: () => T): T;
  /** Execute the source-generated model command in this provider's authenticated transaction. */
  executeGeneratedModel(
    operationId: string,
    input: object,
    delivery: { readonly id: string },
  ): Promise<Awaited<ReturnType<ApplicationModelCommandBinding['execute']>>>;
  executeWithReceipt<TInput, TOutput>(
    operation: ApplicationOperationContract,
    input: TInput,
    options?: ApplicationRuntimeInvocationOptions,
  ): Promise<DisposableCommandReceipt<TOutput>>;
  snapshotQuery<TInput, TValue>(operation: ApplicationOperationContract, input: TInput): Promise<ApplicationQuerySnapshot<TValue>>;
  recover<TOutput>(receiptId: string): Promise<DisposableCommandReceipt<TOutput>>;
  bindRun(binding: DisposableExecutionRunBinding): DisposableExecutionRunBinding;
  verifyFixture(
    admission: { readonly lease: DisposableExecutionRunBinding['lease']; readonly evidence?: readonly JourneyEvidenceReference[] },
    binding: DisposableExecutionRunBinding,
    expectedEvidence: readonly JourneyEvidenceReference[],
  ): Promise<boolean>;
  /** Claim-integrity only; this cannot qualify an occurrence-bearing control. */
  sealClaimIntegrity<TClaim extends DisposableExecutionClaimIntegrityCore>(
    claim: TClaim,
  ): Readonly<TClaim & Pick<DisposableExecutionClaimIntegrityReceipt, 'seal'>>;
  verifyClaimIntegrity<TClaim extends DisposableExecutionClaimIntegrityCore>(claim: TClaim): Promise<boolean>;
  dropNextAcknowledgement(): void;
  reopenEngine(): Promise<DisposableEngineReopenReceipt>;
  verifyEngineReopen(receipt: DisposableEngineReopenReceipt): Promise<boolean>;
  applyMigrationTransition(request: DisposableMigrationTransitionRequest): Promise<DisposableMigrationTransitionReceipt>;
  verifyMigrationTransition(receipt: DisposableMigrationTransitionReceipt): Promise<boolean>;
  executeControl<TInput, TOutput = JsonValue>(request: DisposableControlRequest<TInput>): Promise<DisposableControlOccurrenceReceipt<TOutput>>;
  verifyControlOccurrence(receipt: DisposableControlOccurrenceReceipt): Promise<boolean>;
  close(): Promise<void>;
  teardown(): Promise<{ readonly removed: true; readonly pathDigest: string }>;
}

export class DisposablePostgresAcknowledgementLostError extends Error {
  readonly code = 'ARCHIMANCY_DISPOSABLE_ACKNOWLEDGEMENT_LOST';
  constructor(readonly receiptId: string) {
    super(`Disposable command ${receiptId} committed before its acknowledgement was lost.`);
    this.name = 'DisposablePostgresAcknowledgementLostError';
  }
}

export class DisposablePostgresAdmissionError extends Error {
  readonly code = 'ARCHIMANCY_DISPOSABLE_ADMISSION_REJECTED';
  constructor(message: string) {
    super(message);
    this.name = 'DisposablePostgresAdmissionError';
  }
}

interface ActivePrincipal {
  readonly principalId: string;
  readonly workspaceId: string;
  readonly causalId: string;
  readonly principalScope: string;
  readonly commandPrincipal?: ApplicationPrincipal;
  readonly trustedContextValues?: Readonly<Record<string, JsonValue>>;
}

type DisposableOperationContextWithoutQuery = Pick<ActivePrincipal, 'principalId' | 'workspaceId'>;

interface ReceiptRow {
  readonly receipt_id: string;
  readonly operation_id: string;
  readonly principal_id: string;
  readonly workspace_id: string;
  readonly idempotency_key: string;
  readonly input_digest: string;
  readonly output: unknown;
}

interface ControlOccurrenceRow {
  readonly request_id: string;
  readonly action: string;
  readonly principal_id: string;
  readonly workspace_id: string;
  readonly input_digest: string;
  readonly status: 'applied' | 'rejected';
  readonly output: unknown;
  readonly error_code: string | null;
  readonly error_message: string | null;
}

/**
 * Starts a private PostgreSQL engine, executes one validated emitted migration,
 * and exposes authenticated command/query/runtime bindings through the public
 * ApplicationOperationRuntime contract. It never connects to an existing server.
 */
export async function createDisposablePostgresExecutionRuntime(
  options: DisposablePostgresExecutionRuntimeOptions,
): Promise<DisposablePostgresExecutionRuntime> {
  validateOptions(options);
  const historical = await prepareHistoricalBaseline(options);
  assertProviderAuthority(options.authority);
  const generatedModels = generatedModelMap(options.generatedModels ?? [], options);
  const parent = options.parentDirectory ?? tmpdir();
  const root = await mkdtemp(join(parent, 'archimancy-disposable-postgres-'));
  let client: PGlite | undefined;
  let running = false;
  let closed = false;
  let tornDown = false;
  let loseAcknowledgement = false;
  let processId = '';
  const activePrincipal = new AsyncLocalStorage<ActivePrincipal>();
  const principals = new Map(options.principals.map((principal) => [principal.token, deepFreezeJson(principal)]));
  const commands = operationMap(options.commands ?? [], 'command');
  const queries = operationMap(options.queries ?? [], 'query');
  const runtimes = operationMap(options.runtimes ?? [], 'runtime');
  const controls = operationMap(options.controls ?? [], 'control');
  const rootDigest = sha256(root);
  const claimIntegrityKey = randomBytes(32);
  const occurrenceKey = randomBytes(32);
  const admittedContextSecret = randomBytes(32).toString('hex');
  const runBindings = new Map<string, DisposableExecutionRunBinding>();
  const clock = options.clock ?? (() => new Date());
  let currentApplicationDigest = options.applicationDigest;
  let historicalPrefix = historical?.declaration.prefixLength ?? 0;
  const retainedDrizzle = options.migration.artifact.execution.format === 'drizzle-v7-then-psql/v1';
  let historicalAdopted = false;
  let nativeReady = !historical;
  let migrationInProgress = false;
  let nativeTargetCompleted = false;
  let nativeTargetRejected = false;
  const validateNativeTarget = async (database: PGlite | Transaction, artifact: ApplicationPostgresMigrationArtifact, complete: boolean): Promise<void> => {
    if (nativeTargetRejected) throw new DisposablePostgresAdmissionError('Native target history failed verified completion and cannot be resumed.');
    try { await assertNativeTargetHistory(database, artifact, complete); }
    catch (error) { nativeTargetRejected = true; throw error; }
  };

  const start = async (): Promise<void> => {
    client = new PGlite(root);
    await client.waitReady;
    running = true;
    await client.query('SELECT 1');
    processId = `pglite-session/${randomUUID()}`;
  };

  try {
    await start();
    const initializedClient = client;
    if (!initializedClient) throw new Error('Disposable PostgreSQL client did not initialize.');
    assertProviderAuthority(options.authority);
    await initializedClient.exec(`
      DO $role$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'archimancy_disposable_migrator') THEN
          CREATE ROLE archimancy_disposable_migrator NOSUPERUSER NOBYPASSRLS NOINHERIT;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'archimancy_disposable_runtime') THEN
          CREATE ROLE archimancy_disposable_runtime NOSUPERUSER NOBYPASSRLS NOINHERIT;
        END IF;
      END $role$;
      REVOKE CREATE ON SCHEMA public FROM PUBLIC;
      GRANT USAGE, CREATE ON SCHEMA public TO archimancy_disposable_migrator;
      CREATE SCHEMA archimancy_disposable_private;
      REVOKE ALL ON SCHEMA archimancy_disposable_private FROM PUBLIC;
      CREATE TABLE archimancy_disposable_private.command_receipts (
        receipt_id text PRIMARY KEY,
        operation_id text NOT NULL,
        principal_id text NOT NULL,
        workspace_id text NOT NULL,
        idempotency_key text NOT NULL,
        input_digest text NOT NULL,
        output jsonb NOT NULL,
        committed_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (operation_id, principal_id, workspace_id, idempotency_key)
      );
      CREATE TABLE archimancy_disposable_private.migration_transitions (
        transition_id text PRIMARY KEY,
        from_application_digest text NOT NULL,
        to_application_digest text NOT NULL,
        migration_digest text NOT NULL,
        committed_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE archimancy_disposable_private.control_occurrences (
        request_id text PRIMARY KEY,
        action text NOT NULL,
        principal_id text NOT NULL,
        workspace_id text NOT NULL,
        input_digest text NOT NULL,
        status text NOT NULL CHECK (status IN ('applied', 'rejected')),
        output jsonb,
        error_code text,
        error_message text,
        committed_at timestamptz NOT NULL DEFAULT now()
      );
      REVOKE ALL ON ALL TABLES IN SCHEMA archimancy_disposable_private FROM PUBLIC;
      REVOKE ALL ON ALL TABLES IN SCHEMA archimancy_disposable_private FROM archimancy_disposable_migrator;
    `);
    if (historical) {
      assertProviderAuthority(options.authority);
      await executeHistoricalPrefix(initializedClient, historical, historicalPrefix);
    } else {
      try {
        await initializedClient.transaction(async (transaction) => {
          // Emitted BEGIN/COMMIT boundaries must not restore session-owner authority.
          assertProviderAuthority(options.authority);
          await transaction.exec('SET ROLE archimancy_disposable_migrator');
          await executePsqlArtifact(transaction, options.migration.sql);
          await transaction.exec('RESET ROLE');
        });
      } finally { await initializedClient.exec('RESET ROLE'); }
    }
    await grantApplicationTableAccess(initializedClient, options.databaseAccess, !historical, options.allowUnrestrictedTableAccess === true);
  } catch (error) {
    await stopAndRemove(root, client);
    throw error;
  }

  const selection = options.authority.selection;
  const bindingDigest = sha256(JSON.stringify(selection));
  const artifactDigest = sha256(JSON.stringify(options.migration.artifact));
  const providerReceipt = Object.freeze({
    kind: 'archimancy.disposable-postgres-provider/v1alpha1',
    reference: `profile/${selection.profile}/implementation/${selection.implementationId}`,
    digest: bindingDigest,
  });
  const physicalResourceReceipt = Object.freeze({
    kind: 'archimancy.disposable-postgres-resource/v1alpha1',
    reference: `postgres/${rootDigest.slice(7, 31)}`,
    digest: sha256(`${rootDigest}\0embedded-pglite\0${selection.configurationDigest}`),
  });
  const migrationReceipt = Object.freeze({
    kind: 'archimancy.postgres-migration/v1alpha1',
    reference: `migration/${options.migration.artifact.history.receiptName}`,
    digest: artifactDigest,
  });

  const requireActive = (): ActivePrincipal => {
    requireBoundary();
    const principal = activePrincipal.getStore();
    if (!principal) throw new DisposablePostgresAdmissionError('Disposable execution requires an authenticated principal.');
    return principal;
  };
  const requireClient = (): PGlite => {
    if (closed || tornDown || !running || !client) throw new Error('Disposable PostgreSQL runtime is not running.');
    return client;
  };
  const requireBoundary = (binding?: DisposableExecutionRunBinding): DisposableExecutionRunBinding => {
    if (migrationInProgress) throw new DisposablePostgresAdmissionError('Disposable migration is in progress.');
    assertProviderAuthority(options.authority);
    const active = binding ?? [...runBindings.values()][0];
    if (!active || clock().getTime() >= Date.parse(active.lease.expiresAt)) {
      throw new DisposablePostgresAdmissionError('Disposable execution run lease is unavailable or expired.');
    }
    const retained = runBindings.get(active.runId);
    if (!retained || sha256(JSON.stringify(retained)) !== sha256(JSON.stringify(active))) {
      throw new DisposablePostgresAdmissionError('Disposable execution run provenance does not match its immutable binding.');
    }
    return retained;
  };

  const runtime: DisposablePostgresExecutionRuntime = {
    profile: selection.profile,
    providerReceipt,
    physicalResourceReceipt,
    get migrationReceipt() {
      if (!nativeReady) throw new DisposablePostgresAdmissionError('Disposable native migration has not completed.');
      return migrationReceipt;
    },
    async historicalBaselineState() {
      requireBoundary();
      if (!historical) throw new DisposablePostgresAdmissionError('Disposable historical baseline was not selected.');
      try {
        await assertHistoricalLedger(requireClient(), historical, historicalPrefix);
        if (historicalAdopted) {
          await assertAdoptedPrefix(requireClient(), historical, historicalPrefix, retainedDrizzle);
          await validateNativeTarget(requireClient(), options.migration.artifact, nativeReady || nativeTargetCompleted);
          if (retainedDrizzle) await assertRetainedAdoption(requireClient(), options.migration.artifact, nativeReady || nativeTargetCompleted);
        }
      } catch (error) { nativeReady = false; throw error; }
      const payload = { apiVersion: 'archimancy.disposableHistoricalBaseline/v1alpha1' as const,
        owner: historical.declaration.owner, descriptorDigest: historical.digest,
        sources: historical.sources.slice(0, historicalPrefix).map(({ key, sourceDigest, hash, createdAt }) => ({ key, sourceDigest, hash, createdAt })),
        adopted: historicalAdopted, nativeReady, store: physicalResourceReceipt.reference };
      return deepFreezeJson({ ...payload, occurrence: provenanceSeal(occurrenceKey, payload) });
    },
    async applyHistoricalBaseline(prefixLength) {
      requireActive();
      if (!historical || historicalAdopted || nativeReady || !Number.isSafeInteger(prefixLength)
        || prefixLength < historicalPrefix || prefixLength > historical.sources.length) {
        throw new DisposablePostgresAdmissionError('Disposable historical prefix cannot be changed after adoption or decreased.');
      }
      await assertHistoricalSources(options, historical);
      // No await between this last admission and starting the owned transition.
      const run = requireBoundary();
      migrationInProgress = true;
      try {
        await assertHistoricalLedger(requireClient(), historical, historicalPrefix);
        await assertHistoricalSources(options, historical);
        assertProviderAuthority(options.authority);
        validateRunBinding(run, clock);
        await executeHistoricalPrefix(requireClient(), historical, prefixLength);
        assertProviderAuthority(options.authority);
        validateRunBinding(run, clock);
        historicalPrefix = prefixLength;
        await grantApplicationTableAccess(requireClient(), options.databaseAccess, false, options.allowUnrestrictedTableAccess === true);
      } finally { migrationInProgress = false; }
      return runtime.historicalBaselineState();
    },
    async adoptHistoricalBaseline() {
      requireActive();
      if (!historical) throw new DisposablePostgresAdmissionError('Disposable historical baseline was not selected.');
      await assertHistoricalSources(options, historical);
      const run = requireBoundary();
      migrationInProgress = true;
      try {
        await requireClient().transaction(async (transaction) => {
          assertProviderAuthority(options.authority);
          await assertHistoricalLedger(transaction, historical, historicalPrefix);
          if (historicalAdopted) {
            await assertAdoptedPrefix(transaction, historical, historicalPrefix, retainedDrizzle);
            return;
          }
          const existing = await transaction.query<{ present: boolean }>("SELECT to_regclass('public.archimancy_migration_history') IS NOT NULL AS present");
          if (existing.rows[0]?.present) throw new DisposablePostgresAdmissionError('Disposable historical adoption refuses unknown native history.');
          await assertHistoricalSources(options, historical);
          assertProviderAuthority(options.authority);
          validateRunBinding(run, clock);
          await transaction.exec(`SET LOCAL ROLE archimancy_disposable_migrator;
            CREATE TABLE public.archimancy_migration_history (
              digest text PRIMARY KEY, name text NOT NULL, migration_kind text NOT NULL DEFAULT 'legacy',
              migration_key text, applied_at timestamptz NOT NULL DEFAULT now(), source_key text, source_digest text
            );`);
          for (const source of retainedDrizzle ? [] : historical.sources.slice(0, historicalPrefix)) {
            assertProviderAuthority(options.authority);
            validateRunBinding(run, clock);
            await transaction.query(`INSERT INTO public.archimancy_migration_history
              (digest, name, migration_kind, migration_key) VALUES ($1, $2, 'application', $3)`,
            [source.sourceDigest, options.migration.artifact.history.receiptName, source.key]);
          }
          await transaction.exec('SET LOCAL ROLE NONE');
          assertProviderAuthority(options.authority);
          validateRunBinding(run, clock);
          await transaction.exec(`CREATE TABLE archimancy_disposable_private.historical_adoption (
            descriptor_digest text PRIMARY KEY, prefix_length integer NOT NULL, source_keys jsonb NOT NULL
          );`);
          assertProviderAuthority(options.authority);
          validateRunBinding(run, clock);
          await transaction.query(`INSERT INTO archimancy_disposable_private.historical_adoption
            (descriptor_digest, prefix_length, source_keys) VALUES ($1, $2, $3::jsonb)`,
          [historical.digest, historicalPrefix, JSON.stringify(historical.sources.slice(0, historicalPrefix).map(source => source.key))]);
          assertProviderAuthority(options.authority);
          validateRunBinding(run, clock);
          await grantApplicationTableAccess(transaction, options.databaseAccess, false, options.allowUnrestrictedTableAccess === true);
        });
        historicalAdopted = true;
      } finally { migrationInProgress = false; }
      return runtime.historicalBaselineState();
    },
    physicalState() {
      requireBoundary();
      requireClient();
      return Object.freeze({ engineSession: processId, store: physicalResourceReceipt.reference });
    },
    activePrincipal() {
      const principal = requireActive();
      return Object.freeze({ principalId: principal.principalId, workspaceId: principal.workspaceId });
    },
    runAs(token, closure) {
      requireBoundary();
      const registered = principals.get(token);
      if (!registered) throw new DisposablePostgresAdmissionError('Disposable execution credential was rejected.');
      return activePrincipal.run({
        principalId: registered.principalId,
        workspaceId: registered.workspaceId,
        causalId: registered.causalId ?? registered.principalId,
        principalScope: registered.principalScope ?? registered.workspaceId,
        ...(registered.commandPrincipal ? { commandPrincipal: registered.commandPrincipal } : {}),
        ...(registered.trustedContextValues ? { trustedContextValues: registered.trustedContextValues } : {}),
      }, closure);
    },
    async executeGeneratedModel(operationId, input, delivery) {
      const principal = requireActive();
      if (!nativeReady) throw new DisposablePostgresAdmissionError('Generated native handlers are unavailable in historical baseline stage.');
      const binding = generatedModels.get(operationId);
      if (!binding) throw new DisposablePostgresAdmissionError(`Generated model operation ${operationId} is not installed.`);
      if (!principal.commandPrincipal) throw new DisposablePostgresAdmissionError('Generated model commands require a gateway-admitted principal bound to the credential.');
      if (principal.commandPrincipal.expiresAt && Date.parse(principal.commandPrincipal.expiresAt) <= clock().getTime()) {
        throw new DisposablePostgresAdmissionError('Generated model principal expired before execution.');
      }
      if (!delivery.id.trim()) throw new DisposablePostgresAdmissionError('Generated model delivery identity is invalid.');
      const contextValues = Object.freeze({
        ...(principal.trustedContextValues ?? {}),
        ...applicationCommandPrincipalValues(principal.commandPrincipal),
      });
      const admitted = { values: contextValues, digestSecret: admittedContextSecret };
      const context = Object.freeze({ values: contextValues,
        digest: applicationAdmittedContextDigest(admitted),
        changeScopes: applicationRelationalChangeScopes(admitted),
      });
      const route = binding.route(input, delivery.id, {
        principal: principal.commandPrincipal,
        authorizationVersion: principal.commandPrincipal.authorityRevision,
        trustedContext: principal.trustedContextValues ?? {},
      });
      const outcome = await requireClient().transaction(async (transaction) => {
        await installPrincipal(transaction, principal);
        try {
          return { accepted: true as const, result: await binding.execute(input, {
            id: delivery.id, targetKey: route.targetKey, idempotencyKey: route.idempotencyKey,
            context, transaction: applicationPgliteTransactionSql(transaction),
          }) };
        } catch (error) {
          // A declared rejection has already written its durable inbox/result inside
          // the generated kernel. Let the owned transaction commit that result, then
          // reject the caller after commit; unexpected failures still roll back.
          if (error instanceof DurableCommandRejectedError) return { accepted: false as const, error };
          throw error;
        }
      });
      if (!outcome.accepted) throw outcome.error;
      return outcome.result;
    },
    async execute<TInput, TOutput>(operation: ApplicationOperationContract, input: TInput, invocation: ApplicationRuntimeInvocationOptions = {}): Promise<TOutput> {
      if (operation.transport === 'command') {
        const receipt = await runtime.executeWithReceipt<TInput, TOutput>(operation, input, invocation);
        return receipt.output;
      }
      if (operation.transport !== 'runtime') {
        throw new Error(`Disposable runtime cannot execute ${operation.transport} operation ${operation.id}; use snapshotQuery for reads.`);
      }
      const principal = requireActive();
      const handler = requireHandler(runtimes, operation);
      return withPrincipalTransaction(requireClient(), principal, (database) => handler.handle(input, { ...principal, database })) as Promise<TOutput>;
    },
    async snapshotQuery<TInput, TValue>(operation: ApplicationOperationContract, input: TInput): Promise<ApplicationQuerySnapshot<TValue>> {
      if (operation.transport !== 'query') throw new Error(`Disposable query gateway cannot snapshot ${operation.transport} operation ${operation.id}.`);
      const principal = requireActive();
      const handler = requireHandler(queries, operation);
      const value = await withPrincipalTransaction(requireClient(), principal, (database) => handler.handle(input, { ...principal, database })) as TValue;
      const generatedAt = new Date().toISOString();
      return deepFreezeJson({ kind: 'snapshot', protocol: 'archimancy.query/v1alpha1', query: operation.id,
        inputKey: queryInputKey(input), value: deepFreezeJson(value),
        cursor: `disposable:${sha256(`${operation.id}\0${principal.principalId}\0${principal.workspaceId}\0${generatedAt}`).slice(7)}`,
        capability: 'resetOnly', generatedAt });
    },
    async executeWithReceipt<TInput, TOutput>(operation: ApplicationOperationContract, input: TInput, invocation: ApplicationRuntimeInvocationOptions = {}): Promise<DisposableCommandReceipt<TOutput>> {
      if (operation.transport !== 'command') throw new Error(`Disposable command gateway cannot execute ${operation.transport} operation ${operation.id}.`);
      const principal = requireActive();
      const handler = requireHandler(commands, operation);
      const idempotencyKey = exactIdempotencyKey(invocation.idempotencyKey ?? randomUUID());
      const inputDigest = sha256(JSON.stringify(jsonValue(input, 'command input')));
      const receiptId = `dpr_${sha256(`${operation.id}\0${principal.principalId}\0${principal.workspaceId}\0${idempotencyKey}`).slice(7, 39)}`;
      let replayed = false;
      const output = await requireClient().transaction(async (transaction) => {
        await transaction.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [receiptId]);
        const existing = await transaction.query<ReceiptRow>(`
          SELECT receipt_id, operation_id, principal_id, workspace_id, idempotency_key, input_digest, output
          FROM archimancy_disposable_private.command_receipts WHERE receipt_id = $1
        `, [receiptId]);
        const prior = existing.rows[0];
        if (prior) {
          if (prior.operation_id !== operation.id || prior.principal_id !== principal.principalId
            || prior.workspace_id !== principal.workspaceId || prior.idempotency_key !== idempotencyKey
            || prior.input_digest !== inputDigest) {
            throw new DisposablePostgresAdmissionError('Disposable command receipt identity does not match the invocation.');
          }
          replayed = true;
          return jsonValue(prior.output, 'durable command output');
        }
        await installPrincipal(transaction, principal);
        const result = jsonValue(await withApplicationCapability(transaction, principal,
          (database) => handler.handle(input, { ...principal, receiptId, database })), 'command output');
        await transaction.exec('SET LOCAL ROLE NONE');
        await transaction.query(`
          INSERT INTO archimancy_disposable_private.command_receipts
            (receipt_id, operation_id, principal_id, workspace_id, idempotency_key, input_digest, output)
          VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
        `, [receiptId, operation.id, principal.principalId, principal.workspaceId, idempotencyKey, inputDigest, JSON.stringify(result)]);
        return result;
      });
      const receipt = receiptValue<TOutput>({ receiptId, operationId: operation.id, principal, idempotencyKey, inputDigest, replayed, output });
      if (loseAcknowledgement && !replayed) {
        loseAcknowledgement = false;
        throw new DisposablePostgresAcknowledgementLostError(receiptId);
      }
      return receipt;
    },
    async recover<TOutput>(receiptId: string): Promise<DisposableCommandReceipt<TOutput>> {
      const principal = requireActive();
      if (!/^dpr_[a-f0-9]{32}$/u.test(receiptId)) throw new DisposablePostgresAdmissionError('Disposable command receipt is malformed.');
      const rows = await requireClient().query<ReceiptRow>(`
        SELECT receipt_id, operation_id, principal_id, workspace_id, idempotency_key, input_digest, output
        FROM archimancy_disposable_private.command_receipts WHERE receipt_id = $1
      `, [receiptId]);
      const row = rows.rows[0];
      if (!row || row.principal_id !== principal.principalId || row.workspace_id !== principal.workspaceId) {
        throw new DisposablePostgresAdmissionError('Disposable command receipt is unavailable to this principal and workspace.');
      }
      return receiptValue<TOutput>({ receiptId, operationId: row.operation_id, principal, idempotencyKey: row.idempotency_key, inputDigest: row.input_digest, replayed: true, output: jsonValue(row.output, 'durable command output') });
    },
    bindRun(binding) {
      assertProviderAuthority(options.authority);
      validateRunBinding(binding, clock);
      const frozen = freezeRunBinding(binding);
      const retained = runBindings.get(binding.runId);
      if (retained) {
        if (sha256(JSON.stringify(retained)) !== sha256(JSON.stringify(frozen))) {
          throw new DisposablePostgresAdmissionError('Disposable execution run binding is immutable and conflicts with the retained binding.');
        }
        return retained;
      }
      if (runBindings.size > 0) throw new DisposablePostgresAdmissionError('Disposable runtime is already bound to another run.');
      runBindings.set(binding.runId, frozen);
      return frozen;
    },
    async verifyFixture(admission, binding, expectedEvidence) {
      try { requireBoundary(binding); } catch { return false; }
      if (!sameLease(admission.lease, binding.lease)) return false;
      const evidence = admission.evidence ?? [];
      return expectedEvidence.length > 0 && expectedEvidence.every((expected) => Boolean(expected.digest && digestPattern.test(expected.digest))
        && evidence.some((actual) => actual.kind === expected.kind
        && actual.reference === expected.reference && actual.digest === expected.digest));
    },
    sealClaimIntegrity(claim) {
      requireBoundary(claim.run);
      validateClaimIntegrityCore(claim);
      const copied = deepFreezeJson(claim);
      const seal = provenanceSeal(claimIntegrityKey, copied);
      return deepFreezeJson({ ...copied, seal });
    },
    async verifyClaimIntegrity(claim) {
      try { requireBoundary(claim.run); validateClaimIntegrityCore(claim); } catch { return false; }
      const seal = Reflect.get(claim, 'seal');
      if (typeof seal !== 'string' || !digestPattern.test(seal)) return false;
      const payload = Object.fromEntries(Object.entries(claim).filter(([key]) => key !== 'seal'));
      const expected = provenanceSeal(claimIntegrityKey, payload);
      return timingSafeEqual(Buffer.from(seal), Buffer.from(expected));
    },
    dropNextAcknowledgement() {
      requireBoundary();
      if (closed || tornDown) throw new Error('Disposable PostgreSQL runtime is closed.');
      loseAcknowledgement = true;
    },
    async reopenEngine() {
      const run = requireBoundary();
      const before = runtime.physicalState();
      const current = client;
      client = undefined;
      if (current) await current.close();
      running = false;
      await start();
      if (historical) await runtime.historicalBaselineState();
      const after = runtime.physicalState();
      const evidence = [
        controlEvidence('provider', providerReceipt, run),
        controlEvidence('physical', physicalResourceReceipt, run),
      ];
      const payload = { apiVersion: 'archimancy.disposableEngineReopenReceipt/v1alpha1' as const,
        run, action: 'engine-reopen' as const, before, after, evidence };
      return deepFreezeJson({ ...payload, occurrence: provenanceSeal(occurrenceKey, payload) });
    },
    async verifyEngineReopen(receipt) {
      try { requireBoundary(receipt.run); } catch { return false; }
      if (receipt.action !== 'engine-reopen' || receipt.before.store !== receipt.after.store
        || receipt.before.engineSession === receipt.after.engineSession
        || receipt.after.store !== physicalResourceReceipt.reference) return false;
      const { occurrence, ...payload } = receipt;
      return verifySeal(occurrenceKey, occurrence, payload);
    },
    async applyMigrationTransition(request) {
      const run = requireBoundary(request.run);
      const principal = requireActive();
      const migration = deepFreezeJson(request.migration);
      const requireRetainedCompleteTarget = nativeReady || nativeTargetCompleted;
      if (!request.id.trim() || !digestPattern.test(request.fromApplicationDigest)
        || !digestPattern.test(request.toApplicationDigest) || request.fromApplicationDigest === request.toApplicationDigest) {
        throw new DisposablePostgresAdmissionError('Disposable migration transition identity is invalid.');
      }
      validateMigration(options, migration);
      if (historical) {
        if (!historicalAdopted) throw new DisposablePostgresAdmissionError('Historical baseline requires observed adoption before native transition.');
        await assertHistoricalSources(options, historical);
        if (sha256(migration.sql) !== options.migration.artifact.sqlDigest
          || sha256(JSON.stringify(migration.artifact)) !== artifactDigest) {
          throw new DisposablePostgresAdmissionError('Historical native transition must use its exact admitted complete target artifact.');
        }
        for (const source of historical.sources.slice(0, historicalPrefix)) {
          if (!migration.artifact.sources.some(candidate => candidate.key === source.key
            && candidate.digest === source.sourceDigest && candidate.phase !== 'after-framework')) {
            throw new DisposablePostgresAdmissionError('Native transition omits or changes observed historical source.');
          }
        }
      }
      if (currentApplicationDigest !== request.fromApplicationDigest) {
        throw new DisposablePostgresAdmissionError('Disposable migration transition conflicts with current application state.');
      }
      const migrationDigest = sha256(JSON.stringify(migration.artifact));
      requireBoundary(request.run);
      migrationInProgress = true;
      if (historical) nativeReady = false;
      try {
        if (historical && retainedDrizzle) {
          // The actual Drizzle owner completes pending source SQL before any
          // adoption receipt is issued. A refused source transaction leaves its
          // observed prefix intact; native history never stands in for it.
          await assertHistoricalLedger(requireClient(), historical, historicalPrefix);
          await assertAdoptedPrefix(requireClient(), historical, historicalPrefix, true);
          await validateNativeTarget(requireClient(), migration.artifact, requireRetainedCompleteTarget);
          await assertHistoricalSources(options, historical);
          assertProviderAuthority(options.authority);
          validateRunBinding(run, clock);
          await executeHistoricalPrefix(requireClient(), historical, historical.sources.length);
          await assertHistoricalSources(options, historical);
          assertProviderAuthority(options.authority);
          validateRunBinding(run, clock);
          historicalPrefix = historical.sources.length;
          await requireClient().query(`UPDATE archimancy_disposable_private.historical_adoption
            SET prefix_length = $1, source_keys = $2::jsonb WHERE descriptor_digest = $3`,
          [historicalPrefix, JSON.stringify(historical.sources.map(source => source.key)), historical.digest]);
          assertProviderAuthority(options.authority);
          validateRunBinding(run, clock);
        }
        await requireClient().transaction(async (transaction) => {
          assertProviderAuthority(options.authority);
          const existing = await transaction.query('SELECT transition_id FROM archimancy_disposable_private.migration_transitions WHERE transition_id = $1', [request.id]);
          if (existing.rows.length > 0) throw new DisposablePostgresAdmissionError('Disposable migration transition cannot be repeated.');
          if (historical) {
            await assertHistoricalLedger(transaction, historical, historicalPrefix);
            await assertAdoptedPrefix(transaction, historical, historicalPrefix, retainedDrizzle);
            await validateNativeTarget(transaction, migration.artifact, requireRetainedCompleteTarget);
            await assertHistoricalSources(options, historical);
          }
          assertProviderAuthority(options.authority);
          validateRunBinding(run, clock);
          await transaction.exec('SET ROLE archimancy_disposable_migrator');
          if (retainedDrizzle) {
            // Reuse the production retained-phase planner. In particular a
            // committed framework plus pending supplemental preparations resumes
            // that phase; it does not rerun a pre-framework adoption guard.
            for (let phase = 0; phase < 4; phase += 1) {
              if (historical) await assertHistoricalLedger(transaction, historical, historicalPrefix);
              await validateNativeTarget(transaction, migration.artifact, requireRetainedCompleteTarget);
              const next = planApplicationPostgresRetainedMigration(migration.artifact,
                await observeRetainedMigration(transaction, migration.artifact));
              if (next.status === 'ready') break;
              const source = next.action === 'record-exact-adoption' ? migration.retainedAdoptionSql
                : next.action === 'apply-archimancy-framework' ? migration.sql
                  : next.action === 'apply-after-framework' ? migration.retainedAfterFrameworkSql : undefined;
              if (source === undefined) throw new DisposablePostgresAdmissionError('Retained phase has no exact admitted execution artifact.');
              if (historical) {
                await assertHistoricalSources(options, historical);
                await assertHistoricalLedger(transaction, historical, historicalPrefix);
              }
              assertProviderAuthority(options.authority);
              validateRunBinding(run, clock);
              await executePsqlArtifact(transaction, source);
              await assertRetainedAdoption(transaction, migration.artifact);
              await transaction.exec('RESET ROLE');
              assertProviderAuthority(options.authority);
              validateRunBinding(run, clock);
              await grantApplicationTableAccess(transaction, options.databaseAccess, false, options.allowUnrestrictedTableAccess === true);
              await transaction.exec('SET ROLE archimancy_disposable_migrator');
            }
          } else {
            await executePsqlArtifact(transaction, migration.sql);
          }
          await transaction.exec('RESET ROLE');
          // Emitted phases may already have committed. Inconsistent custody
          // must not become a successful transition record or native readiness.
          if (historical) {
            await assertHistoricalSources(options, historical);
            await assertHistoricalLedger(transaction, historical, historicalPrefix);
            await assertAdoptedPrefix(transaction, historical, historicalPrefix, retainedDrizzle);
            if (retainedDrizzle) await assertRetainedAdoption(transaction, migration.artifact);
            await validateNativeTarget(transaction, migration.artifact, true);
          }
          assertProviderAuthority(options.authority);
          validateRunBinding(run, clock);
          await grantApplicationTableAccess(transaction, options.databaseAccess, true, options.allowUnrestrictedTableAccess === true);
          assertProviderAuthority(options.authority);
          validateRunBinding(run, clock);
          await transaction.query(`INSERT INTO archimancy_disposable_private.migration_transitions
            (transition_id, from_application_digest, to_application_digest, migration_digest) VALUES ($1, $2, $3, $4)`,
          [request.id, request.fromApplicationDigest, request.toApplicationDigest, migrationDigest]);
        });
        currentApplicationDigest = request.toApplicationDigest;
        if (historical) nativeTargetCompleted = true;
        nativeReady = true;
      } finally {
        try { await requireClient().exec('RESET ROLE'); }
        finally { migrationInProgress = false; }
      }
      const transitionMigrationReceipt: JourneyEvidenceReference = {
        kind: 'archimancy.postgres-migration-transition/v1alpha1', reference: `transition/${request.id}`, digest: migrationDigest,
      };
      const evidence = [
        controlEvidence('provider', providerReceipt, run),
        controlEvidence('physical', physicalResourceReceipt, run),
        controlEvidence('migration', transitionMigrationReceipt, run),
      ];
      const payload = { apiVersion: 'archimancy.disposableMigrationTransitionReceipt/v1alpha1' as const,
        id: request.id, run, fromApplicationDigest: request.fromApplicationDigest,
        toApplicationDigest: request.toApplicationDigest, migrationDigest,
        store: physicalResourceReceipt.reference, evidence, principalId: principal.principalId };
      return deepFreezeJson({ ...payload, occurrence: provenanceSeal(occurrenceKey, payload) });
    },
    async verifyMigrationTransition(receipt) {
      try { requireBoundary(receipt.run); } catch { return false; }
      if (receipt.store !== physicalResourceReceipt.reference || receipt.evidence.length !== 3
        || receipt.evidence.some((item) => item.runId !== receipt.run.runId || item.leaseId !== receipt.run.lease.id)
        || !receipt.evidence.some((item) => item.kind === 'provider' && item.digest === providerReceipt.digest)
        || !receipt.evidence.some((item) => item.kind === 'physical' && item.digest === physicalResourceReceipt.digest)
        || !receipt.evidence.some((item) => item.kind === 'migration' && item.digest === receipt.migrationDigest)) return false;
      const { occurrence, ...payload } = receipt;
      if (!verifySeal(occurrenceKey, occurrence, payload)) return false;
      if (historical) {
        try {
          await assertHistoricalLedger(requireClient(), historical, historicalPrefix);
          await assertAdoptedPrefix(requireClient(), historical, historicalPrefix, retainedDrizzle);
          if (retainedDrizzle) await assertRetainedAdoption(requireClient(), options.migration.artifact);
          await validateNativeTarget(requireClient(), options.migration.artifact, true);
        } catch { nativeReady = false; return false; }
        if (!nativeReady) return false;
      }
      return true;
    },
    async executeControl<TInput, TOutput = JsonValue>(request: DisposableControlRequest<TInput>) {
      const run = requireBoundary(request.run);
      const principal = requireActive();
      const handler = requireHandler(controls, { id: request.action, transport: 'command' } as ApplicationOperationContract);
      if (!request.id.trim() || !request.action.trim()) throw new DisposablePostgresAdmissionError('Disposable control identity is invalid.');
      const input = jsonValue(request.input, 'control input');
      const inputDigest = sha256(JSON.stringify(input));
      const database = requireClient();
      const prior = await database.query<ControlOccurrenceRow>('SELECT * FROM archimancy_disposable_private.control_occurrences WHERE request_id = $1', [request.id]);
      let row = prior.rows[0];
      let replayed = Boolean(row);
      if (row && (row.action !== request.action || row.principal_id !== principal.principalId
        || row.workspace_id !== principal.workspaceId || row.input_digest !== inputDigest)) {
        throw new DisposablePostgresAdmissionError('Disposable control occurrence identity conflicts with its durable request.');
      }
      if (!row) {
        try {
          const output = await database.transaction(async (transaction) => {
            await installPrincipal(transaction, principal);
            const result = jsonValue(await withApplicationCapability(transaction, principal,
              (applicationDatabase) => handler.handle(input, { ...principal, database: applicationDatabase })), 'control output');
            await transaction.exec('SET LOCAL ROLE NONE');
            await transaction.query(`INSERT INTO archimancy_disposable_private.control_occurrences
              (request_id, action, principal_id, workspace_id, input_digest, status, output)
              VALUES ($1, $2, $3, $4, $5, 'applied', $6::jsonb)`,
            [request.id, request.action, principal.principalId, principal.workspaceId, inputDigest, JSON.stringify(result)]);
            return result;
          });
          row = { request_id: request.id, action: request.action, principal_id: principal.principalId,
            workspace_id: principal.workspaceId, input_digest: inputDigest, status: 'applied', output,
            error_code: null, error_message: null };
        } catch (error) {
          const rejection = errorIdentity(error);
          await database.query(`INSERT INTO archimancy_disposable_private.control_occurrences
            (request_id, action, principal_id, workspace_id, input_digest, status, error_code, error_message)
            VALUES ($1, $2, $3, $4, $5, 'rejected', $6, $7)`,
          [request.id, request.action, principal.principalId, principal.workspaceId, inputDigest, rejection.code, rejection.message]);
          row = { request_id: request.id, action: request.action, principal_id: principal.principalId,
            workspace_id: principal.workspaceId, input_digest: inputDigest, status: 'rejected', output: null,
            error_code: rejection.code, error_message: rejection.message };
        }
        replayed = false;
      }
      return controlOccurrenceReceipt<TOutput>(row, run, replayed, providerReceipt, physicalResourceReceipt, occurrenceKey);
    },
    async verifyControlOccurrence(receipt) {
      try { requireBoundary(receipt.run); } catch { return false; }
      const rows = await requireClient().query<ControlOccurrenceRow>('SELECT * FROM archimancy_disposable_private.control_occurrences WHERE request_id = $1', [receipt.requestId]);
      const row = rows.rows[0];
      if (!row) return false;
      const { occurrence, ...payload } = receipt;
      const durableDigest = sha256(canonicalJsonV1String(controlRowValue(row)));
      return row.action === receipt.action && row.principal_id === receipt.principalId
        && row.workspace_id === receipt.workspaceId && row.input_digest === receipt.inputDigest
        && row.status === receipt.status && receipt.evidence.some((item) => item.kind === 'public-operation'
          && item.id === row.request_id && item.digest === durableDigest)
        && verifySeal(occurrenceKey, occurrence, payload);
    },
    async close() {
      if (closed || tornDown) return;
      closed = true;
      const current = client;
      client = undefined;
      if (current) await current.close();
      running = false;
    },
    async teardown() {
      if (tornDown) return Object.freeze({ removed: true as const, pathDigest: rootDigest });
      await runtime.close();
      await rm(root, { recursive: true, force: true });
      try {
        await access(root);
        throw new Error('Disposable PostgreSQL teardown left owned residue.');
      } catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
          tornDown = true;
          return Object.freeze({ removed: true as const, pathDigest: rootDigest });
        }
        throw error;
      }
    },
  };
  return Object.freeze(runtime);
}

interface PreparedHistoricalBaseline {
  readonly declaration: DisposableHistoricalBaseline;
  readonly digest: string;
  readonly migrations: readonly MigrationMeta[];
  readonly sources: readonly { readonly key: string; readonly sourceDigest: string; readonly hash: string; readonly createdAt: number }[];
}

async function prepareHistoricalBaseline(options: DisposablePostgresExecutionRuntimeOptions): Promise<PreparedHistoricalBaseline | undefined> {
  const value = options.historicalBaseline;
  if (value === undefined) return undefined;
  if (!value || typeof value !== 'object' || Object.keys(value).some(key => !['owner', 'entrypoint', 'migrationsFolder', 'journalDigest', 'prefixLength'].includes(key))
    || value.owner !== 'drizzle-orm/postgres@0.45.2' || !digestPattern.test(value.journalDigest)
    || !Number.isSafeInteger(value.prefixLength) || value.prefixLength < 1
    || typeof value.entrypoint !== 'string' || !value.entrypoint.trim() || value.entrypoint.includes('\0')
    || !/\.(?:[cm]?[jt]s|[jt]sx)$/u.test(value.entrypoint)
    || typeof value.migrationsFolder !== 'string' || !value.migrationsFolder.trim() || value.migrationsFolder.includes('\0')) {
    throw new DisposablePostgresAdmissionError('Disposable historical baseline declaration is invalid or unsupported.');
  }
  const declaration = Object.freeze({ ...value });
  if (!(await lstat(declaration.entrypoint)).isFile()) throw new DisposablePostgresAdmissionError('Historical entrypoint must be a regular source file.');
  const reference = providerAuthorities.get(options.authority)?.reference;
  const subject = reference?.implementationAuthority?.subject ?? reference?.profileAuthority?.subject;
  const graph = subject && (applicationGraphFor(subject) ?? subject as ApplicationGraph);
  const folder = await realpath(resolve(declaration.migrationsFolder));
  const consumers = options.migration.artifact.databaseConsumerNodeIds;
  for (const id of consumers) {
    const model = graph?.nodes.find(node => node.kind === 'model' && node.id === id);
    const path = model?.kind === 'model' && model.native?.artifact.migrations?.path;
    if (!path || await realpath(resolve(dirname(declaration.entrypoint), path)) !== folder) {
      throw new DisposablePostgresAdmissionError('Historical sources do not match live compiler source declarations.');
    }
  }
  const journalPath = join(folder, 'meta', '_journal.json');
  if (!(await lstat(journalPath)).isFile()) throw new DisposablePostgresAdmissionError('Historical journal must be a regular source file.');
  const journalBytes = await readFile(journalPath, 'utf8');
  if (sha256(journalBytes) !== declaration.journalDigest) throw new DisposablePostgresAdmissionError('Historical journal digest mismatch.');
  const journal: unknown = JSON.parse(journalBytes);
  if (!journal || typeof journal !== 'object' || Array.isArray(journal)
    || Reflect.get(journal, 'version') !== '7' || Reflect.get(journal, 'dialect') !== 'postgresql') {
    throw new DisposablePostgresAdmissionError('Historical journal owner/version is unsupported.');
  }
  const entries: unknown = Reflect.get(journal, 'entries');
  const sources = options.migration.artifact.sources.filter(source => source.phase !== 'after-framework');
  if (!Array.isArray(entries) || entries.length !== sources.length || declaration.prefixLength > entries.length) {
    throw new DisposablePostgresAdmissionError('Historical journal must correspond to the complete ordinary compiler source set.');
  }
  const observed: PreparedHistoricalBaseline['sources'][number][] = [];
  for (const [index, entry] of entries.entries()) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)
      || !Number.isSafeInteger(entry.idx) || entry.idx < 0
      || (index > 0 && entry.idx <= Number(Reflect.get(entries[index - 1], 'idx')))
      || entry.version !== '7' || typeof entry.breakpoints !== 'boolean'
      || typeof entry.tag !== 'string' || !/^[A-Za-z0-9_-]+$/u.test(entry.tag)
      || !Number.isSafeInteger(entry.when) || entry.when < 0
      || (index > 0 && entry.when <= (observed[index - 1]?.createdAt ?? -1))) {
      throw new DisposablePostgresAdmissionError('Historical journal prefix is ambiguous, duplicated or reordered.');
    }
    const key = `${entry.tag}.sql`;
    const path = join(folder, key);
    if (!(await lstat(path)).isFile()) throw new DisposablePostgresAdmissionError('Historical SQL must be a regular source file.');
    const bytes = await readFile(path, 'utf8');
    const sourceDigest = sha256(`application\0${key}\0${bytes}`);
    if (sources[index]?.key !== key || sources[index]?.digest !== sourceDigest) {
      throw new DisposablePostgresAdmissionError('Historical SQL differs from exact ordered compiler sources.');
    }
    if (/^\s*\\/mu.test(bytes)) throw new DisposablePostgresAdmissionError('Historical Drizzle SQL cannot contain psql control directives.');
    validateProviderCapabilities(bytes);
    observed.push({ key, sourceDigest, hash: sha256(bytes).slice(7), createdAt: entry.when });
  }
  // Reuse the pinned owner's actual reader and delimiters, not another SQL parser.
  const migrations = readMigrationFiles({ migrationsFolder: folder });
  if (migrations.length !== observed.length || migrations.some((migration, index) => migration.hash !== observed[index]?.hash
    || migration.folderMillis !== observed[index]?.createdAt)) {
    throw new DisposablePostgresAdmissionError('Historical reader disagrees with the verified source journal.');
  }
  const digest = sha256(canonicalJsonV1String({ owner: declaration.owner,
    entrypointDigest: sha256(await readFile(declaration.entrypoint, 'utf8')), journalDigest: declaration.journalDigest, sources: observed }));
  assertProviderAuthority(options.authority);
  return { declaration, digest, migrations, sources: observed };
}

async function assertHistoricalSources(options: DisposablePostgresExecutionRuntimeOptions, expected: PreparedHistoricalBaseline): Promise<void> {
  const actual = await prepareHistoricalBaseline(options);
  if (!actual || actual.digest !== expected.digest) throw new DisposablePostgresAdmissionError('Historical source provenance changed.');
}

async function assertHistoricalLedger(database: PGlite | Transaction, baseline: PreparedHistoricalBaseline, prefixLength: number): Promise<void> {
  const rows = await database.query<{ id: number; hash: string; created_at: string }>(
    'SELECT id, hash, created_at FROM drizzle.__drizzle_migrations ORDER BY id');
  if (rows.rows.length !== prefixLength || rows.rows.some((row, index) => !Number.isSafeInteger(row.id) || row.id <= 0
    || (index > 0 && row.id <= (rows.rows[index - 1]?.id ?? 0))
    || row.hash !== baseline.sources[index]?.hash || Number(row.created_at) !== baseline.sources[index]?.createdAt)) {
    throw new DisposablePostgresAdmissionError('Historical ledger is unknown, partial, reordered or forged.');
  }
}

async function assertAdoptedPrefix(database: PGlite | Transaction, baseline: PreparedHistoricalBaseline, prefixLength: number, retainedDrizzle = false): Promise<void> {
  const rows = await database.query<{ descriptor_digest: string; prefix_length: number }>(
    'SELECT descriptor_digest, prefix_length FROM archimancy_disposable_private.historical_adoption');
  if (rows.rows.length !== 1 || rows.rows[0]?.descriptor_digest !== baseline.digest || rows.rows[0]?.prefix_length !== prefixLength) {
    throw new DisposablePostgresAdmissionError('Historical adoption record is inconsistent.');
  }
  for (const source of retainedDrizzle ? [] : baseline.sources.slice(0, prefixLength)) {
    const observed = await database.query<{ digest: string }>(
      "SELECT digest FROM public.archimancy_migration_history WHERE migration_kind = 'application' AND migration_key = $1", [source.key]);
    if (observed.rows.length !== 1 || observed.rows[0]?.digest !== source.sourceDigest) {
      throw new DisposablePostgresAdmissionError('Adopted historical history differs from the observed source prefix.');
    }
  }
}

/** Read compiler-issued custody; never manufacture an adoption table/receipt. */
async function observeRetainedMigration(database: PGlite | Transaction, artifact: ApplicationPostgresMigrationArtifact): Promise<ApplicationPostgresRetainedMigrationObservation> {
  const drizzle = await database.query<{ hash: string; created_at: string }>('SELECT hash, created_at FROM drizzle.__drizzle_migrations ORDER BY id');
  const present = await database.query<{ present: boolean }>(
    "SELECT to_regclass('public.archimancy_migration_adoptions') IS NOT NULL AS present");
  const descriptorDigest = present.rows[0]?.present ? await assertRetainedAdoption(database, artifact) : undefined;
  const adoptionSources = present.rows[0]?.present ? await database.query<{
    source_key: string; source_digest: string; source_hash: string; source_created_at: string;
  }>('SELECT source_key, source_digest, source_hash, source_created_at FROM public.archimancy_migration_adoption_sources WHERE lock_scope = $1 ORDER BY source_index',
  [artifact.history.lockScope]) : undefined;
  const native = await database.query<{ migration_kind: string; migration_key: string | null; digest: string; source_key: string | null; source_digest: string | null }>(
    'SELECT migration_kind, migration_key, digest, source_key, source_digest FROM public.archimancy_migration_history');
  return {
    drizzleLedger: drizzle.rows.map(row => ({ hash: row.hash, createdAt: Number(row.created_at) })),
    ...(adoptionSources ? { adoption: { descriptorDigest: descriptorDigest ?? '',
      entries: adoptionSources.rows.map(row => ({ key: row.source_key, digest: row.source_digest,
        hash: row.source_hash, createdAt: Number(row.source_created_at) })) } } : {}),
    archimancyHistory: native.rows.map(row => ({ migrationKind: row.migration_kind, migrationKey: row.migration_key,
      digest: row.digest, sourceKey: row.source_key, sourceDigest: row.source_digest })),
  };
}

async function assertRetainedAdoption(database: PGlite | Transaction, artifact: ApplicationPostgresMigrationArtifact, required = true): Promise<string | undefined> {
  const history = artifact.sourceHistory;
  if (!history) throw new DisposablePostgresAdmissionError('Retained adoption source history is missing.');
  const present = await database.query<{ present: boolean }>(
    "SELECT to_regclass('public.archimancy_migration_adoptions') IS NOT NULL AS present");
  if (!present.rows[0]?.present && !required) return;
  const headers = await database.query<{ descriptor_digest: string; protocol: string; owner: string; journal_digest: string; source_count: number }>(
    'SELECT descriptor_digest, protocol, owner, journal_digest, source_count FROM public.archimancy_migration_adoptions WHERE lock_scope = $1',
    [artifact.history.lockScope]);
  const header = headers.rows[0];
  if (headers.rows.length !== 1 || !header || header.descriptor_digest !== history.descriptorDigest
    || header.protocol !== history.protocol || header.owner !== history.owner || header.journal_digest !== history.journalDigest
    || header.source_count !== history.entries.length) {
    throw new DisposablePostgresAdmissionError('Retained adoption provenance is missing or changed.');
  }
  const sources = await database.query<{ source_index: number; source_key: string; source_digest: string; source_hash: string; source_created_at: string }>(
    'SELECT source_index, source_key, source_digest, source_hash, source_created_at FROM public.archimancy_migration_adoption_sources WHERE lock_scope = $1 ORDER BY source_index',
    [artifact.history.lockScope]);
  if (sources.rows.length !== history.entries.length || sources.rows.some((source, index) => source.source_index !== index
    || source.source_key !== history.entries[index]?.key || source.source_digest !== history.entries[index]?.digest
    || source.source_hash !== history.entries[index]?.hash || Number(source.source_created_at) !== history.entries[index]?.createdAt)) {
    throw new DisposablePostgresAdmissionError('Retained adoption source custody is missing or changed.');
  }
  return header.descriptor_digest;
}

/** Validate actual history against the admitted contract, not parsed emitted SQL. */
async function assertNativeTargetHistory(database: PGlite | Transaction, artifact: ApplicationPostgresMigrationArtifact, complete: boolean): Promise<void> {
  const nativeSources = artifact.execution.format === 'drizzle-v7-then-psql/v1'
    ? artifact.sources.filter(source => source.phase === 'after-framework') : artifact.sources;
  const expected = nativeSources.map(source => ({ kind: 'application', key: source.key, digest: source.digest }));
  const after = nativeSources.findIndex(source => source.phase === 'after-framework');
  expected.splice(after < 0 ? expected.length : after, 0,
    { kind: 'framework', key: artifact.frameworkDigest, digest: artifact.frameworkDigest });
  const positions = new Map(expected.map((entry, index) => [`${entry.kind}\0${entry.key}`, index]));
  const sources = new Map(artifact.sources.map(source => [source.key, source]));
  const rows = await database.query<{ digest: string; migration_kind: string; migration_key: string | null;
    source_key: string | null; source_digest: string | null }>(
    'SELECT digest, migration_kind, migration_key, source_key, source_digest FROM public.archimancy_migration_history');
  const seen = new Set<number>();
  for (const row of rows.rows.filter(value => value.migration_kind !== 'application-preparation')) {
    const index = positions.get(`${row.migration_kind}\0${row.migration_key}`);
    if (index === undefined || seen.has(index) || row.digest !== expected[index]?.digest) {
      throw new DisposablePostgresAdmissionError('Native target history is unknown, duplicated or changed.');
    }
    seen.add(index);
  }
  let prefix = 0;
  while (seen.has(prefix)) prefix += 1;
  if (seen.size !== prefix || (complete && prefix !== expected.length)) {
    throw new DisposablePostgresAdmissionError('Native target history is incomplete or out of execution order.');
  }
  const preparationIndices = new Map<string, Set<number>>();
  for (const row of rows.rows.filter(value => value.migration_kind === 'application-preparation')) {
    const source = row.source_key ? sources.get(row.source_key) : undefined;
    const position = source ? positions.get(`application\0${source.key}`) : undefined;
    let key: unknown;
    try { key = JSON.parse(row.migration_key ?? ''); }
    catch { throw new DisposablePostgresAdmissionError('Native target history preparation key is invalid.'); }
    if (!source || position === undefined || position > prefix || row.source_digest !== source.digest
      || !digestPattern.test(row.digest) || !Array.isArray(key) || key.length !== 2 || key[0] !== source.key
      || !Number.isSafeInteger(key[1]) || key[1] < 0 || JSON.stringify(key) !== row.migration_key) {
      throw new DisposablePostgresAdmissionError('Native target history preparation is unknown, changed or out of execution order.');
    }
    const indices = preparationIndices.get(source.key) ?? new Set<number>();
    if (indices.has(key[1])) throw new DisposablePostgresAdmissionError('Native target history preparation is duplicated.');
    indices.add(key[1]); preparationIndices.set(source.key, indices);
  }
  // Native enum preparation can commit before its source does. Preserve a
  // contiguous preparation prefix for the first pending source, not a fake
  // source completion or preparations belonging to later execution phases.
  for (const indices of preparationIndices.values()) {
    if ([...indices].sort((left, right) => left - right).some((value, index) => value !== index)) {
      throw new DisposablePostgresAdmissionError('Native target history preparation prefix is incomplete.');
    }
  }
}

async function executeHistoricalPrefix(database: PGlite, baseline: PreparedHistoricalBaseline, prefixLength: number): Promise<void> {
  const dialect = new PgDialect();
  // Drizzle owns schema/table creation and its all-pending-files transaction.
  // Its existing transaction hook adds the restricted role and adapts only the
  // private driver's parameter-free transport, not source text or migration order.
  const session = new class extends PgliteSession<Record<string, never>, Record<string, never>> {
    override transaction<T>(callback: (transaction: PgliteTransaction<Record<string, never>, Record<string, never>>) => Promise<T>, config?: PgTransactionConfig): Promise<T> {
      return database.transaction(async connection => {
        const transport = new Proxy(connection, {
          get(target, key) {
            if (key === 'query') return async (query: string, params: unknown[] = [], options?: QueryOptions) => {
              if (params.length > 0) return target.query(query, params, options);
              // The maintained simple-query driver accepts an unchanged batch,
              // including quoted/dollar-body semicolons and empty chunks. Drizzle's
              // execute contract consumes the final actual result, not invented
              // aggregate rows/counts. SQL errors propagate without a retry path.
              const results = await target.exec(query, options);
              const result = results.at(-1);
              if (!result) throw new DisposablePostgresAdmissionError('Historical simple-query transport returned no driver result.');
              return result;
            };
            return Reflect.get(target, key, target);
          },
        });
        const scopedSession = new PgliteSession<Record<string, never>, Record<string, never>>(transport, dialect, undefined);
        const transaction = new PgliteTransaction<Record<string, never>, Record<string, never>>(dialect, scopedSession, undefined);
        if (config) await transaction.setTransaction(config);
        for (const statement of [
          'GRANT USAGE ON SCHEMA drizzle TO archimancy_disposable_migrator',
          'GRANT SELECT, INSERT ON drizzle.__drizzle_migrations TO archimancy_disposable_migrator',
          'GRANT USAGE, SELECT ON drizzle.__drizzle_migrations_id_seq TO archimancy_disposable_migrator',
          'SET ROLE archimancy_disposable_migrator',
        ]) await transaction.execute(drizzleSql.raw(statement));
        return callback(transaction);
      });
    }
  }(database, dialect, undefined);
  try {
    await dialect.migrate([...baseline.migrations.slice(0, prefixLength)], session, { migrationsFolder: baseline.declaration.migrationsFolder });
  } finally { await database.exec('RESET ROLE'); }
  await assertHistoricalLedger(database, baseline, prefixLength);
}

function validateClaimIntegrityCore(claim: DisposableExecutionClaimIntegrityCore): void {
  if (!claim.requestId.trim() || !claim.action.trim() || !claim.operationId.trim()
    || claim.evidence.some((item) => item.runId !== claim.run.runId
      || item.leaseId !== claim.run.lease.id || !item.id.trim() || !digestPattern.test(item.digest))) {
    throw new DisposablePostgresAdmissionError('Disposable claim-integrity provenance is invalid.');
  }
}

function validateProviderSelection(selection: DisposablePostgresProviderSelection): void {
  if (selection.apiVersion !== 'archimancy.disposablePostgresBinding/v1alpha1' || !selection.profile.trim() || !selection.variant.trim()
    || !selection.providerNodeId.trim() || !selection.authorityName.trim() || !selection.implementationId.trim()
    || !digestPattern.test(selection.configurationDigest) || !selection.runtimeAdapter.trim()
    || !digestPattern.test(selection.secretDigest)) {
    throw new DisposablePostgresAdmissionError('Disposable PostgreSQL provider selection is invalid.');
  }
}

function assertProviderAuthority(authority: DisposablePostgresProviderAuthority): void {
  const retained = providerAuthorities.get(authority);
  if (!retained?.isCurrent() || retained.clock().getTime() >= Date.parse(authority.expiresAt)) {
    throw new DisposablePostgresAdmissionError('Disposable PostgreSQL provider authority is untrusted, stale, revoked or expired.');
  }
  validateTrustedSelection(authority.selection, retained.reference);
  validateProviderSelection(authority.selection);
}

function validateTrustedSelection(selection: DisposablePostgresProviderSelection, reference: DisposableProviderAuthorityReference): void {
  if (reference.implementationAuthority) validateTrustedImplementationSelection(selection, reference.implementationAuthority);
  else validateTrustedProfileSelection(selection, reference.profileAuthority);
}

function validateTrustedImplementationSelection(
  selection: DisposablePostgresProviderSelection,
  authority: DisposableImplementationAuthorityReference,
): void {
  const diagnostics = validateApplicationImplementationProviderAuthority(
    authority.plan, authority.subject, authority.providerNodeId, authority.bindingId,
  );
  if (diagnostics.length > 0) {
    throw new DisposablePostgresAdmissionError('Disposable provider authority does not match a current application-owned implementation selection.');
  }
  const binding = authority.plan.bindings.find(candidate => candidate.id === authority.bindingId);
  const implementation = authority.plan.implementations.find(candidate => candidate.id === binding?.implementation);
  // The public registry validator above authenticates the exact graph or
  // attached composition before this portable-contract narrowing is used.
  const graph = applicationGraphFor(authority.subject) ?? authority.subject as ApplicationGraph;
  const credentials = implementation?.configurationSources.filter(source => source.kind === 'secret').map(source => source.reference);
  if (authority.providerNodeId !== selection.providerNodeId
    || authority.plan.profile.id !== selection.profile || selection.variant !== selection.profile
    || binding?.capability.interface !== 'TransactionalDatabase@v1alpha1'
    || !implementation || implementation.id !== selection.implementationId
    || implementation.runtimeAdapter !== selection.runtimeAdapter
    || sha256(canonicalJsonV1String(implementation.configuration)) !== selection.configurationDigest
    || sha256(canonicalJsonV1String(credentials ?? [])) !== selection.secretDigest
    || !graph?.nodes.some(node => node.kind === 'model' && node.native
      && node.database.nodeId === selection.providerNodeId
      && (node.runtime?.authorityName ?? node.runtime?.database) === selection.authorityName)) {
    throw new DisposablePostgresAdmissionError('Disposable provider authority does not match a current application-owned implementation selection.');
  }
}

function validateTrustedProfileSelection(
  selection: DisposablePostgresProviderSelection,
  authority: DisposableProfileAuthorityReference,
): void {
  const diagnostics = validateApplicationProfileProviderAuthority(
    authority.selection, authority.subject, authority.providerNodeId,
  );
  const branch = authority.selection.branches.find((candidate) => candidate.variant === selection.variant);
  const configurationDigest = branch ? sha256(canonicalJsonV1String(branch.config ?? {})) : '';
  const secretDigest = branch ? sha256(canonicalJsonV1String(branch.credentialReferences)) : '';
  if (diagnostics.length > 0 || authority.providerNodeId !== selection.providerNodeId
    || authority.selection.profileId !== selection.profile || authority.selection.descriptor.application.trim().length === 0
    || !branch || branch.implementation !== selection.implementationId
    || configurationDigest !== selection.configurationDigest || secretDigest !== selection.secretDigest) {
    throw new DisposablePostgresAdmissionError('Disposable provider authority does not match a current application-owned profile selection.');
  }
}

function validateProviderCapabilities(sql: string): void {
  const qualification = qualifyDisposablePostgresMigration(sql);
  if (!qualification.supported) {
    throw new DisposablePostgresAdmissionError(`${qualification.message}; qualification stopped before allocation.`);
  }
}

export function qualifyDisposablePostgresMigration(sql: string):
  | { readonly supported: true; readonly sqlDigest: string }
  | { readonly supported: false; readonly sqlDigest: string; readonly code: 'UNSUPPORTED_POSTGRES_EXTENSION'; readonly extension: string; readonly message: string } {
  const sqlDigest = sha256(sql);
  const extension = /\bCREATE\s+EXTENSION(?:\s+IF\s+NOT\s+EXISTS)?\s+["']?([A-Za-z0-9_-]+)/iu.exec(sql)?.[1];
  if (extension) return { supported: false, sqlDigest, code: 'UNSUPPORTED_POSTGRES_EXTENSION', extension,
    message: `Disposable PostgreSQL provider does not support required extension ${extension}` };
  return { supported: true, sqlDigest };
}

function validateMigration(
  options: DisposablePostgresExecutionRuntimeOptions,
  migration: DisposablePostgresExecutionRuntimeOptions['migration'],
): void {
  const binding = options.authority.selection;
  const diagnostics = validateApplicationPostgresMigrationArtifact(migration.artifact);
  if (diagnostics.length > 0 || migration.artifact.application !== options.application
    || migration.artifact.databaseAuthority.providerNodeId !== binding.providerNodeId
    || migration.artifact.databaseAuthority.authorityName !== binding.authorityName
    || migration.artifact.databaseAuthority.implementationId !== binding.implementationId
    || migration.artifact.databaseAuthority.configurationDigest !== binding.configurationDigest
    || migration.artifact.databaseAuthority.runtimeAdapter !== binding.runtimeAdapter
    || sha256(migration.sql) !== migration.artifact.sqlDigest) {
    throw new DisposablePostgresAdmissionError('Disposable migration transition does not match the current provider authority.');
  }
  validatePsqlControl(migration.sql);
  validateProviderCapabilities(migration.sql);
  validateRetainedArtifacts(migration);
}

function validateRetainedArtifacts(migration: DisposablePostgresExecutionRuntimeOptions['migration']): void {
  if (migration.artifact.schemaVersion === 'archimancy.postgresMigration/v1alpha6') {
    throw new DisposablePostgresAdmissionError('RETAINED_SUPPLEMENTAL_EXECUTION_UNCONNECTED: ordered source execution is not admitted before allocation.');
  }
  const expected = migration.artifact.retainedExecution;
  for (const [sql, digest, label] of [
    [migration.retainedAdoptionSql, expected?.adoptionSqlDigest, 'adoption'],
    [migration.retainedAfterFrameworkSql, expected?.afterFrameworkSqlDigest, 'after-framework'],
  ] as const) {
    if (digest === undefined && sql === undefined) continue;
    if (typeof sql !== 'string' || digest === undefined || sha256(sql) !== digest) {
      throw new DisposablePostgresAdmissionError(`Exact compiler-emitted retained ${label} SQL is missing or changed.`);
    }
    validatePsqlControl(sql);
    validateProviderCapabilities(sql);
  }
}

function validateOptions(options: DisposablePostgresExecutionRuntimeOptions): void {
  if (!options.application.trim() || options.application !== options.migration.artifact.application) throw new Error('Disposable provider application does not match its migration artifact.');
  if (!digestPattern.test(options.applicationDigest)) throw new Error('Disposable application digest is invalid.');
  assertProviderAuthority(options.authority);
  const reference = providerAuthorities.get(options.authority)?.reference;
  if (reference?.implementationAuthority && reference.implementationAuthority.plan.application !== options.application) {
    throw new DisposablePostgresAdmissionError('Disposable migration application does not match the current implementation owner.');
  }
  const binding = options.authority.selection;
  const diagnostics = validateApplicationPostgresMigrationArtifact(options.migration.artifact);
  if (diagnostics.length > 0) throw new Error(`Disposable PostgreSQL migration artifact is invalid: ${diagnostics.join(', ')}.`);
  const authority = options.migration.artifact.databaseAuthority;
  if (authority.providerNodeId !== binding.providerNodeId || authority.authorityName !== binding.authorityName
    || authority.implementationId !== binding.implementationId || authority.configurationDigest !== binding.configurationDigest
    || authority.runtimeAdapter !== binding.runtimeAdapter) {
    throw new Error('Disposable PostgreSQL migration authority does not match the concrete profile binding.');
  }
  if (sha256(options.migration.sql) !== options.migration.artifact.sqlDigest) throw new Error('Disposable PostgreSQL migration SQL digest mismatch.');
  validatePsqlControl(options.migration.sql);
  validateProviderCapabilities(options.migration.sql);
  validateRetainedArtifacts(options.migration);
  if (options.migration.artifact.execution.format === 'drizzle-v7-then-psql/v1' && !options.historicalBaseline) {
    throw new DisposablePostgresAdmissionError('Retained Drizzle execution requires an explicit source-owned historical baseline before allocation.');
  }
  if (options.databaseAccess && options.allowUnrestrictedTableAccess === true) {
    throw new DisposablePostgresAdmissionError('Disposable PostgreSQL execution cannot combine workload databaseAccess with allowUnrestrictedTableAccess: true.');
  }
  if (!options.databaseAccess && options.allowUnrestrictedTableAccess !== true) {
    throw new DisposablePostgresAdmissionError(
      'Disposable PostgreSQL execution requires explicit workload databaseAccess grants (for example from readLocalWorkloadDatabaseAccess(...)) so undeclared table and function reads are refused as in Local. Pass allowUnrestrictedTableAccess: true only for pure in-process handler unit fixtures.',
    );
  }
  if (options.principals.length < 2) throw new Error('Disposable execution requires at least two principals.');
  const tokens = new Set<string>();
  const identities = new Set<string>();
  for (const principal of options.principals) {
    if (!principal.token || !principal.principalId.trim() || !principal.workspaceId.trim()) throw new Error('Disposable execution principal is invalid.');
    if (tokens.has(principal.token) || identities.has(`${principal.principalId}\0${principal.workspaceId}`)) throw new Error('Disposable execution principals must be unique.');
    tokens.add(principal.token);
    identities.add(`${principal.principalId}\0${principal.workspaceId}`);
    if (principal.commandPrincipal) {
      if (principal.commandPrincipal.id !== principal.principalId
        || !Number.isFinite(Date.parse(principal.commandPrincipal.admittedAt))
        || (principal.commandPrincipal.expiresAt && Date.parse(principal.commandPrincipal.expiresAt) <= (options.clock ?? (() => new Date()))().getTime())) {
        throw new DisposablePostgresAdmissionError('Generated model principal is not current or does not match its registered credential.');
      }
      applicationCommandPrincipalValues(principal.commandPrincipal);
    }
    if (principal.trustedContextValues) {
      if ('archimancy.com/principal' in principal.trustedContextValues) {
        throw new DisposablePostgresAdmissionError('Provider-admitted context cannot overwrite the reserved command principal.');
      }
      for (const name of Object.keys(principal.trustedContextValues)) {
        if (!/^[A-Za-z][A-Za-z0-9._-]*$/.test(name) || name === 'principalScope' || name === 'workspaceId') {
          throw new DisposablePostgresAdmissionError(`Registered trusted context ${JSON.stringify(name)} cannot override reserved provider settings.`);
        }
      }
      canonicalJsonV1String(principal.trustedContextValues);
    }
  }
}

function validateRunBinding(binding: DisposableExecutionRunBinding, clock: () => Date): void {
  if (!binding.runId.trim() || !binding.sourceRevision.trim() || !digestPattern.test(binding.sourceDigest)
    || !binding.lease.id.trim() || !binding.lease.scope.trim() || !Number.isFinite(Date.parse(binding.lease.expiresAt))
    || Date.parse(binding.lease.expiresAt) <= clock().getTime()) {
    throw new DisposablePostgresAdmissionError('Disposable execution run binding is invalid or expired.');
  }
  const artifacts = Object.entries(binding.artifacts);
  if (artifacts.length === 0 || artifacts.some(([name, digest]) => !name.trim() || !digestPattern.test(digest))) {
    throw new DisposablePostgresAdmissionError('Disposable execution run artifacts are invalid.');
  }
}

function freezeRunBinding(binding: DisposableExecutionRunBinding): DisposableExecutionRunBinding {
  return Object.freeze({
    runId: binding.runId, sourceRevision: binding.sourceRevision, sourceDigest: binding.sourceDigest,
    lease: Object.freeze({ ...binding.lease }), artifacts: Object.freeze({ ...binding.artifacts }),
  });
}

function sameLease(left: DisposableExecutionRunBinding['lease'], right: DisposableExecutionRunBinding['lease']): boolean {
  return left.id === right.id && left.scope === right.scope && left.expiresAt === right.expiresAt;
}

function controlEvidence(
  kind: DisposableExecutionEvidence['kind'],
  reference: JourneyEvidenceReference,
  run: DisposableExecutionRunBinding,
): DisposableExecutionEvidence {
  if (!reference.digest) throw new Error(`Disposable ${kind} receipt lacks a digest.`);
  return Object.freeze({ kind, id: reference.reference, digest: reference.digest, runId: run.runId, leaseId: run.lease.id });
}

function provenanceSeal(key: Uint8Array, value: unknown): string {
  return `sha256:${createHmac('sha256', key).update(canonicalJsonV1String(value as JsonValue)).digest('hex')}`;
}

function verifySeal(key: Uint8Array, seal: string, value: unknown): boolean {
  if (!digestPattern.test(seal)) return false;
  const expected = provenanceSeal(key, value);
  return timingSafeEqual(Buffer.from(seal), Buffer.from(expected));
}

function validatePsqlControl(sql: string): void {
  for (const [index, line] of sql.split(/\r?\n/u).entries()) {
    const match = /^\s*\\([A-Za-z]+)\b/u.exec(line);
    if (match && !allowedPsqlDirectives.has((match[1] ?? '').toLowerCase())) {
      throw new Error(`Disposable PostgreSQL migration contains unsupported psql control directive at line ${index + 1}.`);
    }
  }
}

function operationMap(handlers: readonly DisposableOperationHandler[], transport: string): ReadonlyMap<string, DisposableOperationHandler> {
  const result = new Map<string, DisposableOperationHandler>();
  for (const handler of handlers) {
    if (!handler.operationId.trim() || result.has(handler.operationId)) throw new Error(`Disposable ${transport} operation registrations must be unique.`);
    result.set(handler.operationId, handler);
  }
  return result;
}

function generatedModelMap(
  registrations: readonly DisposableGeneratedModelRegistration[],
  options: DisposablePostgresExecutionRuntimeOptions,
): ReadonlyMap<string, ApplicationModelCommandBinding> {
  const result = new Map<string, ApplicationModelCommandBinding>();
  for (const registration of registrations) {
    const { operationId } = registration;
    const generated = applicationGeneratedModelCommandFor(registration.composition, registration.operation);
    const binding = generated?.binding;
    const graph = generated?.graph;
    if (!operationId.trim() || result.has(operationId) || (options.commands ?? []).some((handler) => handler.operationId === operationId)) {
      throw new DisposablePostgresAdmissionError('Generated model operation identities must be unique and cannot shadow caller handlers.');
    }
    if (!binding || !graph || graph.kind !== 'ApplicationGraph' || graph.metadata.name !== options.application
      || graph.apiVersion !== 'archimancy.appGraph/v1alpha1'
      || binding.kind !== 'applicationModelCommand') {
      throw new DisposablePostgresAdmissionError('Generated model binding does not belong to this emitted application graph.');
    }
    const handler = graph.nodes.find((node): node is ApplicationCommandHandlerNode => node.kind === 'commandHandler' && node.name === binding.name);
    const model = handler && graph.nodes.find((node) => node.kind === 'model' && node.id === handler.model.nodeId);
    const command = handler && graph.nodes.find((node) => node.kind === 'command' && node.id === handler.command.nodeId);
    if (!handler || !model || model.kind !== 'model' || model.name !== binding.model
      || !command || command.kind !== 'command' || command.name !== binding.command
      || !model.common?.operations?.some((operation) => operation.name === operationId || `${model.name}.${operation.name}` === operationId)
      || handler.transaction.models.some((participant) => !graph.nodes.some((node) => node.kind === 'model' && node.id === participant.nodeId)
        || !options.migration.artifact.databaseConsumerNodeIds.includes(participant.nodeId))
      || model.database.nodeId !== options.migration.artifact.databaseAuthority.providerNodeId) {
      throw new DisposablePostgresAdmissionError('Generated model operation or its declared participants are absent from the source graph.');
    }
    result.set(operationId, binding);
  }
  return result;
}

function applicationPgliteTransactionSql(transaction: Transaction): ApplicationPostgresTransactionSql {
  return Object.freeze({
    async unsafe(query: string, parameters: readonly unknown[] = []) {
      // typecast: PGlite's query accepts provider-normalized SQL parameters and returns validated row objects.
      const result = await transaction.query<Record<string, unknown>>(query, [...parameters]);
      return result.rows;
    },
    json(value: unknown) {
      const serialized = JSON.stringify(value);
      if (serialized === undefined) throw new DisposablePostgresAdmissionError('Native model JSON parameter is invalid.');
      return serialized;
    },
  });
}

function requireHandler(map: ReadonlyMap<string, DisposableOperationHandler>, operation: ApplicationOperationContract): DisposableOperationHandler {
  const handler = map.get(operation.id);
  if (!handler) throw new Error(`Disposable ${operation.transport} operation ${operation.id} is not installed.`);
  return handler;
}

async function withPrincipalTransaction<T>(
  sql: PGlite,
  principal: ActivePrincipal,
  closure: (database: DisposablePostgresApplicationCapability) => Promise<T> | T,
): Promise<T> {
  return sql.transaction(async (transaction) => {
    await installPrincipal(transaction, principal);
    return withApplicationCapability(transaction, principal, closure);
  });
}

async function installPrincipal(sql: PGlite | Transaction, principal: ActivePrincipal): Promise<void> {
  await sql.query(`SELECT
    set_config('archimancy.principal.id', $1, true),
    set_config('archimancy.principal.causal_id', $2, true),
    set_config('archimancy.context.principalScope', $3, true),
    set_config('archimancy.context.workspaceId', $4, true)`,
  [principal.principalId, principal.causalId, principal.principalScope, principal.workspaceId]);
  // These values are credential-registered at provider construction, never
  // accepted from a query or command payload. Install them for scoped reads as
  // well as generated commands; SET LOCAL prevents pooled-session bleed.
  for (const [name, value] of Object.entries(principal.trustedContextValues ?? {})) {
    if (!/^[A-Za-z][A-Za-z0-9._-]*$/.test(name)) {
      throw new DisposablePostgresAdmissionError(`Registered trusted context ${JSON.stringify(name)} is invalid.`);
    }
    await sql.query('SELECT set_config($1, $2, true)', [
      `archimancy.context.${name}`, typeof value === 'string' ? value : canonicalJsonV1String(value),
    ]);
  }
  await sql.exec('SET LOCAL ROLE archimancy_disposable_runtime');
}

/**
 * Grants the runtime role its database access. With a workload's declared access, it holds exactly those
 * tables (and the sequences of the tables it writes) and functions, like the Local login role; a declared
 * table is refused as missing once the migration is complete. Unrestricted access to all `public` tables
 * is granted only when `allowUnrestrictedTableAccess` is explicitly enabled.
 */
async function grantApplicationTableAccess(
  sql: PGlite | Transaction,
  access: DisposableWorkloadDatabaseAccess | undefined,
  complete: boolean,
  allowUnrestrictedTableAccess: boolean,
): Promise<void> {
  if (access) {
    await sql.exec(workloadGrantSql(access, complete));
    return;
  }
  if (!allowUnrestrictedTableAccess) {
    throw new DisposablePostgresAdmissionError(
      'Disposable PostgreSQL execution refused unrestricted table grants because databaseAccess was omitted without allowUnrestrictedTableAccess: true.',
    );
  }
  await sql.exec(`
    GRANT USAGE ON SCHEMA public TO archimancy_disposable_runtime;
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO archimancy_disposable_runtime;
    GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO archimancy_disposable_runtime;
    DO $history$ BEGIN
      IF to_regclass('public.archimancy_migration_history') IS NOT NULL THEN
        REVOKE INSERT, UPDATE, DELETE ON public.archimancy_migration_history FROM archimancy_disposable_runtime;
      END IF;
      IF to_regclass('public.archimancy_migration_adoptions') IS NOT NULL THEN
        REVOKE INSERT, UPDATE, DELETE ON public.archimancy_migration_adoptions FROM archimancy_disposable_runtime;
      END IF;
      IF to_regclass('public.archimancy_migration_adoption_sources') IS NOT NULL THEN
        REVOKE INSERT, UPDATE, DELETE ON public.archimancy_migration_adoption_sources FROM archimancy_disposable_runtime;
      END IF;
    END $history$;
  `);
}

function workloadGrantSql(access: DisposableWorkloadDatabaseAccess, complete: boolean): string {
  const relation = /^[A-Za-z_][A-Za-z0-9_$]{0,62}$/u;
  const keys = new Set<string>();
  for (const table of access.tables) {
    const key = `${table.schema}.${table.table}`;
    if (!relation.test(table.schema) || !relation.test(table.table) || keys.has(key) || (table.access !== 'read' && table.access !== 'append' && table.access !== 'write')
      || (table.columns !== undefined && (table.access !== 'read' || table.columns.length === 0 || table.columns.some(column => !relation.test(column))))) {
      throw new DisposablePostgresAdmissionError('Disposable workload database access is invalid.');
    }
    keys.add(key);
  }
  const functions = access.functions ?? [];
  if (new Set(functions).size !== functions.length || functions.some(name => !/^[a-z_][a-z0-9_]{0,62}$/u.test(name))) {
    throw new DisposablePostgresAdmissionError('Disposable workload database access is invalid.');
  }
  const desired = JSON.stringify(access.tables.map(table => ({ schema: table.schema, table: table.table, write: table.access === 'write',
    append: table.access === 'append', columns: [...table.columns ?? []] })));
  return `DO $archimancy_disposable_grants$
DECLARE
  entry jsonb;
  relation regclass;
  held record;
BEGIN
  FOR entry IN SELECT * FROM jsonb_array_elements(${sqlLiteral(desired)}::jsonb) LOOP
    relation := to_regclass(format('%I.%I', entry->>'schema', entry->>'table'));
    IF relation IS NULL THEN
      IF ${complete ? 'true' : 'false'} THEN
        RAISE EXCEPTION 'POSTGRES_WORKLOAD_GRANT_TABLE_MISSING: %', format('%I.%I', entry->>'schema', entry->>'table');
      END IF;
      CONTINUE;
    END IF;
    EXECUTE format('GRANT USAGE ON SCHEMA %I TO archimancy_disposable_runtime', entry->>'schema');
    IF (entry->>'write')::boolean THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %s TO archimancy_disposable_runtime', relation);
      FOR held IN SELECT s.oid::regclass AS sequence FROM pg_depend d JOIN pg_class s ON s.oid = d.objid AND s.relkind = 'S'
          WHERE d.refobjid = relation AND d.deptype IN ('a', 'i') LOOP
        EXECUTE format('GRANT USAGE, SELECT ON SEQUENCE %s TO archimancy_disposable_runtime', held.sequence);
      END LOOP;
    ELSIF (entry->>'append')::boolean THEN
      EXECUTE format('GRANT SELECT, INSERT ON %s TO archimancy_disposable_runtime', relation);
      FOR held IN SELECT s.oid::regclass AS sequence FROM pg_depend d JOIN pg_class s ON s.oid = d.objid AND s.relkind = 'S'
          WHERE d.refobjid = relation AND d.deptype IN ('a', 'i') LOOP
        EXECUTE format('GRANT USAGE, SELECT ON SEQUENCE %s TO archimancy_disposable_runtime', held.sequence);
      END LOOP;
    ELSIF jsonb_array_length(entry->'columns') > 0 THEN
      -- A column-scoped read (a query gateway's change index columns) grants only those columns.
      EXECUTE format('GRANT SELECT (%s) ON %s TO archimancy_disposable_runtime',
        (SELECT string_agg(format('%I', column_name), ', ') FROM jsonb_array_elements_text(entry->'columns') AS columns(column_name)), relation);
    ELSE
      EXECUTE format('GRANT SELECT ON %s TO archimancy_disposable_runtime', relation);
    END IF;
  END LOOP;
  FOR held IN SELECT p.oid::regprocedure AS routine FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' AND p.proname IN (SELECT jsonb_array_elements_text(${sqlLiteral(JSON.stringify(functions))}::jsonb)) LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO archimancy_disposable_runtime', held.routine);
  END LOOP;
END
$archimancy_disposable_grants$;`;
}

function sqlLiteral(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

async function withApplicationCapability<T>(
  sql: PGlite | Transaction,
  principal: ActivePrincipal,
  closure: (database: DisposablePostgresApplicationCapability) => Promise<T> | T,
): Promise<T> {
  let active = true;
  const requireActiveCapability = (): void => {
    if (!active) throw new DisposablePostgresAdmissionError('Disposable application database capability is no longer active.');
  };
  const applicationTable = (table: string): string => `"public".${quotedIdentifier(table, 'table')}`;
  const predicates = (where: readonly DisposablePostgresPredicate[] = [], offset = 1): {
    readonly clause: string;
    readonly parameters: readonly DisposablePostgresValue[];
  } => {
    if (where.length === 0) return { clause: '', parameters: [] };
    const parameters: DisposablePostgresValue[] = [];
    const clause = where.map((predicate, index) => {
      parameters.push(predicate.equals);
      return `${quotedIdentifier(predicate.column, 'column')} IS NOT DISTINCT FROM $${offset + index}`;
    }).join(' AND ');
    return { clause: ` WHERE ${clause}`, parameters };
  };
  const capability: DisposablePostgresApplicationCapability = Object.freeze({
    async select<TRow extends Record<string, unknown>>(request: {
      readonly table: string;
      readonly columns: readonly string[];
      readonly where?: readonly DisposablePostgresPredicate[];
      readonly orderBy?: readonly { readonly column: string; readonly direction?: 'asc' | 'desc' }[];
    }): Promise<readonly TRow[]> {
      requireActiveCapability();
      if (request.columns.length === 0) throw new DisposablePostgresAdmissionError('Disposable application selection requires columns.');
      const selected = request.columns.map((column) => quotedIdentifier(column, 'column')).join(', ');
      const filtered = predicates(request.where);
      const ordered = request.orderBy?.length
        ? ` ORDER BY ${request.orderBy.map((item) => `${quotedIdentifier(item.column, 'column')} ${sortDirection(item.direction)}`).join(', ')}`
        : '';
      return (await sql.query<TRow>(`SELECT ${selected} FROM ${applicationTable(request.table)}${filtered.clause}${ordered}`, [...filtered.parameters])).rows;
    },
    async insert(request: { readonly table: string; readonly values: Readonly<Record<string, DisposablePostgresValue>> }): Promise<void> {
      requireActiveCapability();
      const entries = Object.entries(request.values);
      if (entries.length === 0) throw new DisposablePostgresAdmissionError('Disposable application insertion requires values.');
      const columns = entries.map(([column]) => quotedIdentifier(column, 'column')).join(', ');
      const placeholders = entries.map((_, index) => `$${index + 1}`).join(', ');
      await sql.query(`INSERT INTO ${applicationTable(request.table)} (${columns}) VALUES (${placeholders})`, entries.map(([, value]) => value));
    },
    async update(request: {
      readonly table: string;
      readonly values: Readonly<Record<string, DisposablePostgresValue>>;
      readonly where: readonly DisposablePostgresPredicate[];
    }): Promise<void> {
      requireActiveCapability();
      const entries = Object.entries(request.values);
      if (entries.length === 0 || request.where.length === 0) {
        throw new DisposablePostgresAdmissionError('Disposable application update requires values and predicates.');
      }
      const assignments = entries.map(([column], index) => `${quotedIdentifier(column, 'column')} = $${index + 1}`).join(', ');
      const filtered = predicates(request.where, entries.length + 1);
      await sql.query(`UPDATE ${applicationTable(request.table)} SET ${assignments}${filtered.clause}`,
        [...entries.map(([, value]) => value), ...filtered.parameters]);
    },
    async sessionContext() {
      requireActiveCapability();
      const result = await sql.query<Record<string, string>>(`SELECT
        current_setting('archimancy.principal.id', true) AS principal_id,
        current_setting('archimancy.principal.causal_id', true) AS causal_id,
        current_setting('archimancy.context.principalScope', true) AS principal_scope,
        current_setting('archimancy.context.workspaceId', true) AS workspace_id,
        current_user AS current_user`);
      const row = result.rows[0];
      if (!row || row.principal_id !== principal.principalId || row.causal_id !== principal.causalId
        || row.principal_scope !== principal.principalScope || row.workspace_id !== principal.workspaceId) {
        throw new DisposablePostgresAdmissionError('Disposable application database capability lost its authenticated context.');
      }
      return Object.freeze({ ...principal, currentUser: row.current_user ?? '' });
    },
  });
  try {
    return await closure(capability);
  } finally {
    active = false;
  }
}

function quotedIdentifier(identifier: string, kind: 'table' | 'column'): string {
  if (!/^[a-z_][a-z0-9_]*$/u.test(identifier)) {
    throw new DisposablePostgresAdmissionError(`Disposable application ${kind} identifier is invalid.`);
  }
  return `"${identifier}"`;
}

function sortDirection(direction: unknown): 'ASC' | 'DESC' {
  if (direction === undefined || direction === 'asc') return 'ASC';
  if (direction === 'desc') return 'DESC';
  throw new DisposablePostgresAdmissionError('Disposable application sort direction is invalid.');
}

function receiptValue<TOutput>(values: { readonly receiptId: string; readonly operationId: string; readonly principal: ActivePrincipal; readonly idempotencyKey: string; readonly inputDigest: string; readonly replayed: boolean; readonly output: unknown }): DisposableCommandReceipt<TOutput> {
  return deepFreezeJson({
    apiVersion: 'archimancy.disposableCommandReceipt/v1alpha1', id: values.receiptId,
    operationId: values.operationId, principalId: values.principal.principalId,
    workspaceId: values.principal.workspaceId, idempotencyKey: values.idempotencyKey,
    inputDigest: values.inputDigest, state: 'committed', replayed: values.replayed,
    output: deepFreezeJson(values.output) as TOutput,
  });
}

function controlOccurrenceReceipt<TOutput>(
  row: ControlOccurrenceRow,
  run: DisposableExecutionRunBinding,
  replayed: boolean,
  providerReceipt: JourneyEvidenceReference,
  physicalReceipt: JourneyEvidenceReference,
  key: Uint8Array,
): DisposableControlOccurrenceReceipt<TOutput> {
  const durableDigest = sha256(canonicalJsonV1String(controlRowValue(row)));
  const evidence = [
    controlEvidence('provider', providerReceipt, run),
    controlEvidence('physical', physicalReceipt, run),
    { kind: 'public-operation' as const, id: row.request_id, digest: durableDigest, runId: run.runId, leaseId: run.lease.id },
  ];
  const payload = {
    apiVersion: 'archimancy.disposableControlOccurrence/v1alpha1' as const,
    requestId: row.request_id, run, action: row.action, principalId: row.principal_id,
    workspaceId: row.workspace_id, inputDigest: row.input_digest, status: row.status,
    ...(row.status === 'applied' ? { output: row.output as TOutput }
      : { rejection: { code: row.error_code ?? 'UNKNOWN', message: row.error_message ?? 'Control rejected.' } }),
    evidence, replayed,
  };
  return deepFreezeJson({ ...payload, occurrence: provenanceSeal(key, payload) });
}

function controlRowValue(row: ControlOccurrenceRow): JsonValue {
  return {
    requestId: row.request_id, action: row.action, principalId: row.principal_id,
    workspaceId: row.workspace_id, inputDigest: row.input_digest, status: row.status,
    output: row.output === undefined ? null : jsonValue(row.output, 'control occurrence output'),
    errorCode: row.error_code, errorMessage: row.error_message,
  };
}

function errorIdentity(error: unknown): { readonly code: string; readonly message: string } {
  const message = error instanceof Error ? error.message : String(error);
  const code = error && typeof error === 'object' && typeof Reflect.get(error, 'code') === 'string'
    ? Reflect.get(error, 'code') as string : 'CONTROL_REJECTED';
  return { code, message };
}

function exactIdempotencyKey(value: string): string {
  if (!value || value.trim() !== value || value.length > 256 || /[\r\n\0]/u.test(value)) throw new Error('Disposable command requires a non-empty exact idempotency key of at most 256 characters.');
  return value;
}

function jsonValue(value: unknown, label: string): JsonValue {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error(`${label} must contain finite JSON values.`);
    return value;
  }
  if (Array.isArray(value)) return value.map((item) => jsonValue(item, label));
  if (value && typeof value === 'object') {
    const result: Record<string, JsonValue> = {};
    for (const [key, item] of Object.entries(value)) {
      if (item === undefined) throw new Error(`${label} cannot contain undefined.`);
      result[key] = jsonValue(item, label);
    }
    return result;
  }
  throw new Error(`${label} must contain JSON values.`);
}

function deepFreezeJson<T>(value: T): T {
  const cloned = jsonValue(value, 'published receipt');
  const freeze = (item: JsonValue): JsonValue => {
    if (Array.isArray(item)) {
      for (const value of item) freeze(value);
      return Object.freeze(item);
    }
    if (item && typeof item === 'object') {
      for (const value of Object.values(item)) freeze(value);
      return Object.freeze(item);
    }
    return item;
  };
  return freeze(cloned) as T;
}

/** Executes the bounded psql control subset emitted by the Archimancy migration compiler. */
async function executePsqlArtifact(database: PGlite | Transaction, sql: string): Promise<void> {
  const variables = new Map<string, unknown>();
  const conditions: Array<{ readonly parent: boolean; condition: boolean }> = [];
  let statements: string[] = [];
  const active = () => conditions.every((frame) => frame.parent && frame.condition);
  const flush = async (capture: boolean): Promise<void> => {
    const statement = statements.join('\n').trim();
    statements = [];
    if (!statement || !active()) return;
    const results = await database.exec(statement);
    if (!capture) return;
    const row = results.at(-1)?.rows[0];
    if (!row || typeof row !== 'object') throw new Error('Disposable psql \\gset requires one result row.');
    for (const [name, value] of Object.entries(row)) variables.set(name, value);
  };
  for (const [index, original] of sql.split(/\r?\n/u).entries()) {
    const inlineGset = /^(.*)\\gset\s*$/u.exec(original);
    if (inlineGset) {
      statements.push(inlineGset[1] ?? '');
      await flush(true);
      continue;
    }
    const directive = /^\s*\\([A-Za-z]+)\b\s*(.*)$/u.exec(original);
    if (!directive) {
      if (active()) statements.push(original);
      continue;
    }
    const command = (directive[1] ?? '').toLowerCase();
    const argument = (directive[2] ?? '').trim();
    if (!allowedPsqlDirectives.has(command)) throw new Error(`Disposable PostgreSQL migration contains unsupported psql control directive at line ${index + 1}.`);
    if (command === 'set') {
      if (!/^ON_ERROR_STOP\s+(?:on|1|true)$/iu.test(argument)) throw new Error('Disposable psql permits only ON_ERROR_STOP enablement.');
      continue;
    }
    if (command === 'if') {
      await flush(false);
      const name = /^:([A-Za-z_][A-Za-z0-9_]*)$/u.exec(argument)?.[1];
      if (!name || !variables.has(name)) throw new Error(`Disposable psql condition ${argument || '<empty>'} is unresolved.`);
      const parent = active();
      conditions.push({ parent, condition: psqlBoolean(variables.get(name)) });
      continue;
    }
    if (command === 'else') {
      await flush(false);
      const frame = conditions.at(-1);
      if (!frame || argument) throw new Error('Disposable psql \\else is unbalanced.');
      frame.condition = !frame.condition;
      continue;
    }
    if (command === 'endif') {
      await flush(false);
      if (argument || !conditions.pop()) throw new Error('Disposable psql \\endif is unbalanced.');
      continue;
    }
    if (command === 'echo') continue;
    throw new Error(`Disposable psql directive \\${command} must be attached to a SQL result.`);
  }
  await flush(false);
  if (conditions.length > 0) throw new Error('Disposable psql migration has an unterminated conditional.');
}

function psqlBoolean(value: unknown): boolean {
  if (value === true || value === 1 || value === '1' || value === 't' || value === 'true' || value === 'on') return true;
  if (value === false || value === 0 || value === '0' || value === 'f' || value === 'false' || value === 'off') return false;
  throw new Error('Disposable psql condition is not boolean.');
}

function sha256(value: string): string {
  return `sha256:${createHash('sha256').update(value).digest('hex')}`;
}

async function stopAndRemove(root: string, client: PGlite | undefined): Promise<void> {
  try { await client?.close(); } catch { /* preserve the original failure */ }
  await rm(root, { recursive: true, force: true });
}
