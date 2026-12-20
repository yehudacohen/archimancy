import { chargePublicInvocationCapacityInTransaction } from './public-invocation-capacity-postgres.js';
import { decodePublicInvocationPolicyContract } from './public-invocation-policy-contract.js';
import { assertPublicInvocationNativePermissionsCurrent } from './public-invocation-native-child.js';
import { withPublicInvocationParticipantFrame, type PublicInvocationParticipantFrame, type ProvisionalPublicInvocationResult } from './public-invocation-participant-frame.js';
import { decodePublicInvocationAdmissionTime } from './public-invocation-admission-time.js';
import { createHash } from 'node:crypto';
import { createOwnerAsyncLocalStorage } from './owner-async-local-storage.js';
import { type ApplicationOperationCatalog, validateApplicationOperationCatalog } from '@archimancy/core';
import { applicationPublicInvocationOriginalKeyV2, decodeApplicationPublicInvocationDataV2 } from '@archimancy/core/admission';
import { PostgresApplicationAuthorityRepository, PostgresApplicationOperationCatalogRepository,
  type ApplicationAuthorityPostgresSql, type ApplicationAuthorityPostgresTransaction } from './postgres.js';
import type { PublicInvocationRepository, PublicInvocationTransaction } from './public-invocation-owner.js';
import { assertPublicInvocationPolicyCatalog, decodePublicInvocationPolicyRecord } from './public-invocation-policy-record.js';

/** Private deployment binding, not a policy grant or request-selected value.
 * The future compiled manifest/writer must supply these exact identities. */
interface PublicInvocationPostgresBinding {
  readonly application: string;
  readonly catalogRevision: string;
  readonly catalogDigest: string;
  readonly policyDigest: string;
}
interface Frame {
  readonly sql: ApplicationAuthorityPostgresTransaction;
  readonly provisional: boolean;
  originalInsertionStarted: boolean;
  active: boolean;
  readonly pending: Set<Promise<readonly Record<string, unknown>[]>>;
  readonly operations: Set<Promise<unknown>>;
  failed: boolean;
  failure: unknown;
}
const policyKind = 'public-invocation-policy-v2';
const originalKind = 'public-invocation-original-v2';
const unavailable = (): never => { throw new Error('PUBLIC_INVOCATION_UNAVAILABLE'); };
function digest(value: unknown): string {
  if (typeof value !== 'string' || !/^sha256:[a-f0-9]{64}$/u.test(value)) return unavailable();
  return value;
}
function text(value: unknown, maximum = 256): string {
  if (typeof value !== 'string' || !value.length || value.length > maximum
    || value.trim() !== value || /[\p{Cc}\p{Cs}]/u.test(value)) return unavailable();
  return value;
}
function document(value: unknown): Record<string, unknown> {
  // SELECT document::text fixes the driver contract: no caller objects/getters.
  if (typeof value !== 'string' || value.length > 8_192
    || new TextEncoder().encode(value).byteLength > 8_192) return unavailable();
  let parsed: unknown;
  try { parsed = JSON.parse(value); } catch { return unavailable(); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return unavailable();
  return Object.fromEntries(Object.entries(parsed));
}
function originalKey(encoded: string, application: string): string {
  const data = decodeApplicationPublicInvocationDataV2(encoded);
  if (data.application !== application) return unavailable();
  return `sha256:${createHash('sha256').update(applicationPublicInvocationOriginalKeyV2(
    application, data.operationId, data.idempotencyKey,
  )).digest('hex')}`;
}

/** UNSELECTED canonical PostgreSQL backing. Not exported by the package root,
 * no runtime/factory caller and no policy-writing/public API is supplied here.
 * Uses the existing catalog THEN authority locks in one NEW outer sql.begin;
 * borrowed withinTransaction completion is never presented as commit.
 * Policy reads require an explicit canonical v2 row, current deployed catalog,
 * exact operation and compiled policy content binding, and actual current authority revision.
 * Classification=public alone, a digest or request DTO cannot supply policy.
 * Every new canonical original charges stable same-store application/operation
 * request history; real lock/counter correctness and full abuse/concurrency/
 * terminal/native integration remain unqualified. No new schema is migrated;
 * the actual owning lifecycle must prepare the existing shared tables. */
const activePublicInvocationFrames = createOwnerAsyncLocalStorage<Frame>();

export class PostgresPublicInvocationRepository implements PublicInvocationRepository {
  readonly #begin: ApplicationAuthorityPostgresSql['begin'];
  readonly #binding: PublicInvocationPostgresBinding;
  readonly #catalogs: PostgresApplicationOperationCatalogRepository;
  readonly #authority: PostgresApplicationAuthorityRepository;

  constructor(sql: ApplicationAuthorityPostgresSql, binding: PublicInvocationPostgresBinding) {
    const application = text(binding.application);
    applicationPublicInvocationOriginalKeyV2(application, 'archimancy://http/validation/operations/validation', 'validation');
    this.#binding = Object.freeze({ application, catalogRevision: text(binding.catalogRevision),
      catalogDigest: digest(binding.catalogDigest), policyDigest: digest(binding.policyDigest) });
    this.#begin = sql.begin.bind(sql);
    this.#catalogs = new PostgresApplicationOperationCatalogRepository(sql);
    this.#authority = new PostgresApplicationAuthorityRepository(sql, application);
  }

  async transaction<T>(use: (transaction: PublicInvocationTransaction) => Promise<T>): Promise<T> {
    // A new outer commit is required. Never silently borrow an inner frame or
    // open a second lock-owning transaction from inside the same repository.
    if (activePublicInvocationFrames.get(this)) return unavailable();
    return this.#begin(sql => this.#withinFrame(sql, use));
  }

  /** PRIVATE borrowed participant. No begin/commit/rollback, no pool fallback.
   * The real native owner passes its EXACT active SQL transaction and owns
   * taint/join/rollback/commit of the returned pending value. The caller SQL
   * capability is not proof of profile selection or native permission; this
   * component has no public runtime factory. Same canonical locks/guards apply. */
  async withinProvisionalTransaction<T>(
    sql: ApplicationAuthorityPostgresTransaction,
    use: (frame: PublicInvocationParticipantFrame) => Promise<T>,
  ): Promise<ProvisionalPublicInvocationResult<T>> {
    if (activePublicInvocationFrames.get(this)) return unavailable();
    const value = await this.#withinFrame(sql, transaction =>
      withPublicInvocationParticipantFrame(this, transaction, use), true);
    return Object.freeze({ state: 'pending-commit', value });
  }

  async #withinFrame<T>(sql: ApplicationAuthorityPostgresTransaction,
    use: (transaction: PublicInvocationTransaction) => Promise<T>, provisional = false): Promise<T> {
    const frame: Frame = { sql: Object.freeze({ unsafe: sql.unsafe.bind(sql) }), provisional, originalInsertionStarted: false, active: true,
      pending: new Set(), operations: new Set(), failed: false, failure: undefined };
    return activePublicInvocationFrames.run(this, frame, async () => {
      const owningSql = Object.freeze({ unsafe: (query: string, parameters?: readonly unknown[]) =>
        this.#query(frame, query, parameters) });
      const transaction: PublicInvocationTransaction = Object.freeze({
        currentPolicy: (operationId: string) => this.#operation(frame, () => this.#policy(frame, operationId)),
        admissionTimeUnixMs: () => this.#operation(frame, () => this.#time(frame)),
        original: (key: string) => this.#operation(frame, () => this.#original(frame, key)),
        insertOriginal: (key: string, encoded: string) => this.#operation(frame, () => this.#insert(frame, key, encoded)),
      });
      try {
        const value = await this.#catalogs.withinTransaction(this.#binding.application, owningSql,
          () => this.#authority.withinExclusiveTransaction(owningSql, () => use(transaction)));
        await this.#retire(frame);
        if (frame.failed) throw frame.failure;
        return value;
      } catch (cause) {
        await this.#retire(frame);
        throw cause;
      } finally { frame.active = false; }
    });
  }

  #operation<T>(frame: Frame, work: () => Promise<T>): Promise<T> {
    // Denied late/foreign calls are not accepted operations and cannot poison
    // another frame. Accepted logical work includes its post-query validation.
    try { this.#assert(frame); } catch (cause) { return Promise.reject(cause); }
    const operation = Promise.resolve().then(() => { this.#assert(frame); return work(); });
    frame.operations.add(operation);
    void operation.then(() => frame.operations.delete(operation), cause => {
      this.#fail(frame, cause); frame.operations.delete(operation);
    });
    return operation;
  }

  async #retire(frame: Frame): Promise<void> {
    // No lifetime extension: new/late dispatch stops first. A detached logical
    // write that fails validation after its driver returns taints this entire
    // transaction, even when the caller ignored/caught its rejected promise.
    frame.active = false;
    await Promise.allSettled([...frame.operations]);
    await Promise.allSettled([...frame.pending]);
  }

  #fail(frame: Frame, cause: unknown): void {
    if (!frame.failed) { frame.failed = true; frame.failure = cause; }
  }

  #query(frame: Frame, query: string, parameters?: readonly unknown[]): Promise<readonly Record<string, unknown>[]> {
    this.#assert(frame);
    // Track before external driver dispatch, including synchronous driver throws.
    // Callback completion cannot commit over an outstanding accepted query.
    const operation = Promise.resolve().then(() => {
      this.#assert(frame);
      return frame.sql.unsafe(query, parameters);
    });
    frame.pending.add(operation);
    void operation.then(() => frame.pending.delete(operation), cause => {
      this.#fail(frame, cause); frame.pending.delete(operation);
    });
    return operation;
  }

  #assert(frame: Frame): void {
    if (!frame.active || activePublicInvocationFrames.get(this) !== frame) unavailable();
    if (frame.failed) throw frame.failure;
  }

  async #time(frame: Frame): Promise<number> {
    this.#assert(frame);
    // clock_timestamp(), not transaction-start now(): time spent waiting for
    // canonical locks must not lengthen an expired admission. Fixed SQL only,
    // under the same logical/driver join and sticky failure as policy/original.
    const rows = await this.#query(frame,
      "SELECT floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint::text AS admission_time_ms");
    this.#assert(frame);
    return decodePublicInvocationAdmissionTime(rows);
  }

  async #policy(frame: Frame, operationId: string): Promise<string | undefined> {
    this.#assert(frame);
    // Validate the URI using the existing DATA contract, not an SQL fragment.
    applicationPublicInvocationOriginalKeyV2(this.#binding.application, operationId, 'validation');
    let catalog: ApplicationOperationCatalog | undefined;
    if (typeof this.#catalogs.activeHeaders === 'function') {
      const headers = await this.#catalogs.activeHeaders(this.#binding.application);
      this.#assert(frame);
      if (headers.length !== 1 || headers[0]?.revision !== this.#binding.catalogRevision
        || headers[0]?.digest !== this.#binding.catalogDigest) return unavailable();
      catalog = await this.#catalogs.get(this.#binding.application, headers[0].revision);
      this.#assert(frame);
      if (catalog?.state !== 'active') return unavailable();
    } else {
      const active = (await this.#catalogs.list(this.#binding.application)).filter(entry => entry.state === 'active');
      this.#assert(frame);
      if (active.length !== 1) return unavailable();
      catalog = active[0];
    }
    if (!catalog || catalog.application !== this.#binding.application
      || catalog.revision !== this.#binding.catalogRevision || catalog.digest !== this.#binding.catalogDigest
      || validateApplicationOperationCatalog(catalog).length !== 0) return unavailable();
    const operation = catalog.operations.find(value => value.id === operationId);
    if (operation?.kind !== 'http.route' || operation.authority.classification !== 'public'
      || operation.authority.anonymousAccess !== undefined
      || !['admission', 'execution', 'pre-commit'].every(point => operation.authority.checks.some(value => value === point))
      || !operation.transports.some(value => value.transport === 'http' && value.route?.method === 'POST')) return unavailable();
    const rows = await this.#query(frame,
      'SELECT document::text AS document FROM archimancy_authority_records WHERE application = $1 AND kind = $2 AND id = $3',
      [this.#binding.application, policyKind, operationId],
    );
    this.#assert(frame);
    if (rows.length === 0) return undefined;
    if (rows.length !== 1) return unavailable();
    const encoded = rows[0]?.document;
    if (typeof encoded !== 'string') return unavailable();
    const policy = decodePublicInvocationPolicyRecord(encoded, this.#binding.policyDigest);
    if (policy.operationId !== operation.id || policy.enabled !== true) return unavailable();
    assertPublicInvocationPolicyCatalog(policy, catalog);
    await assertPublicInvocationNativePermissionsCurrent({ unsafe: (query, parameters) => this.#query(frame, query, parameters) },
      this.#binding.application, catalog, policy.nativeChildren);
    this.#assert(frame);
    const revisions = await this.#query(frame,
      'SELECT revision::text AS revision FROM archimancy_authority_revisions WHERE application = $1',
      [this.#binding.application],
    );
    this.#assert(frame);
    const revision = revisions[0]?.revision;
    if (revisions.length !== 1 || typeof revision !== 'string' || !/^(?:0|[1-9][0-9]{0,18})$/u.test(revision)
      || BigInt(revision) > 9_223_372_036_854_775_807n) return unavailable();
    // The shared closed decoder checked the compiled policy DATA; this exact
    // current authority revision is read in the same owning transaction.
    return JSON.stringify({ application: policy.application, operationId: policy.operationId,
      operationVersion: policy.operationVersion, catalogRevision: policy.catalogRevision,
      authorityRevision: revision, policyRevision: policy.policyRevision,
      origin: policy.origin, allowLoopbackHttp: policy.allowLoopbackHttp,
      enabled: true, maximumLifetimeMs: policy.maximumLifetimeMs,
      transport: policy.transport, credentialHandling: policy.credentialHandling, budgets: policy.budgets, replay: policy.replay,
      ...(policy.nativeChildren ? { nativeChildren: policy.nativeChildren } : {}),
      resultVisibility: policy.resultVisibility, effects: policy.effects });
  }

  async #original(frame: Frame, key: string): Promise<string | undefined> {
    this.#assert(frame); digest(key);
    const rows = await this.#query(frame,
      'SELECT document::text AS document FROM archimancy_authority_records WHERE application = $1 AND kind = $2 AND id = $3',
      [this.#binding.application, originalKind, key],
    );
    this.#assert(frame);
    if (rows.length === 0) return undefined;
    const encoded = rows[0]?.document;
    if (rows.length !== 1 || typeof encoded !== 'string') return unavailable();
    if (originalKey(encoded, this.#binding.application) !== key) return unavailable();
    return JSON.stringify(decodeApplicationPublicInvocationDataV2(encoded));
  }

  async #insert(frame: Frame, key: string, encoded: string): Promise<void> {
    this.#assert(frame); digest(key);
    if (originalKey(encoded, this.#binding.application) !== key) return unavailable();
    const data = decodeApplicationPublicInvocationDataV2(encoded);
    if (frame.provisional) {
      if (frame.originalInsertionStarted) return unavailable();
      // Register the one new public original BEFORE the first await. This
      // prevents a borrowed repository frame becoming an unbounded root batch.
      // It is NOT cross-repository/native-owner concurrency admission.
      frame.originalInsertionStarted = true;
    }
    const encodedPolicy = await this.#policy(frame, data.operationId);
    this.#assert(frame);
    if (encodedPolicy === undefined) return unavailable();
    const policy = document(encodedPolicy);
    if (data.operationVersion !== policy.operationVersion || data.catalogRevision !== policy.catalogRevision
      || data.authorityRevision !== policy.authorityRevision || data.policyRevision !== policy.policyRevision
      || data.origin !== policy.origin || typeof policy.maximumLifetimeMs !== 'number'
      || data.expiresAtUnixMs - data.issuedAtUnixMs > policy.maximumLifetimeMs) return unavailable();
    const contract = decodePublicInvocationPolicyContract(JSON.stringify({ transport: policy.transport,
      credentialHandling: policy.credentialHandling, budgets: policy.budgets, replay: policy.replay,
      resultVisibility: policy.resultVisibility, effects: policy.effects,
      ...(Object.hasOwn(policy, 'nativeChildren') ? { nativeChildren: policy.nativeChildren } : {}) }), policy.maximumLifetimeMs);
    const now = await this.#time(frame);
    if (frame.provisional && (now < data.issuedAtUnixMs || now >= data.expiresAtUnixMs)) return unavailable();
    // EVERY new canonical original, including legacy private receipt issuance,
    // spends current same-store request history using SQL time. Legacy host
    // fixture time cannot create an uncharged path. This is not native permission.
    await chargePublicInvocationCapacityInTransaction({ unsafe: (query, parameters) => this.#query(frame, query, parameters) },
      this.#binding.application, data.operationId, contract.budgets, now);
    const after = await this.#time(frame);
    if (after < now || (frame.provisional && after >= data.expiresAtUnixMs)) return unavailable();
    this.#assert(frame);
    const rows = await this.#query(frame,
      `INSERT INTO archimancy_authority_records (application, kind, id, document, updated_at)
       VALUES ($1, $2, $3, $4::text::jsonb, now())
       ON CONFLICT (application, kind, id) DO NOTHING RETURNING id`,
      [this.#binding.application, originalKind, key, JSON.stringify(data)],
    );
    this.#assert(frame);
    if (rows.length !== 1 || rows[0]?.id !== key) return unavailable();
    // Activity is not a policy revision. Do not invalidate the receipt by
    // bumping authority revision for its own original insertion.
  }
}
