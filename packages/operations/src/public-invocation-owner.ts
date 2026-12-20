import { runPublicInvocationParticipant, type PublicInvocationParticipantFrame, type ProvisionalPublicInvocationResult } from './public-invocation-participant-frame.js';
import { createHash, randomUUID } from 'node:crypto';
import { canonicalJsonV1String } from '@archimancy/core';
import { decodePublicInvocationPolicyContract, type PublicInvocationPolicyContract } from './public-invocation-policy-contract.js';
import {
  type ApplicationPublicInvocationDataV2,
  applicationPublicInvocationOriginalKeyV2,
  decodeApplicationPublicCommandCarrierDataV2,
  decodeApplicationPublicInvocationDataV2,
  decodeApplicationPublicInvocationRequestV2,
} from '@archimancy/core/admission';

/** UNSELECTED package-private authority building block. No public factory or
 * HTTP/runtime caller exports this module. Its future backing implementation
 * must be the SAME selected canonical authority/native transaction, with
 * current policy locks, original-key serialization and actual commit/rollback.
 * This interface is not a user-authored policy callback or a SQL bridge. */
export interface PublicInvocationPolicy extends PublicInvocationPolicyContract {
  readonly application: string;
  readonly operationId: string;
  readonly operationVersion: string;
  readonly catalogRevision: string;
  readonly authorityRevision: string;
  readonly policyRevision: string;
  readonly origin: string;
  readonly allowLoopbackHttp: boolean;
  readonly enabled: boolean;
  readonly maximumLifetimeMs: number;
}
export interface PublicInvocationTransaction {
  /** Closed JSON from the canonical current policy, never request metadata. */
  currentPolicy(operationId: string): Promise<string | undefined>;
  /** Private canonical authority clock, read in the SAME active transaction.
   * Required for provisional native admission; never caller/request time.
   * Optional only for the legacy unselected full-owner repository seam. */
  admissionTimeUnixMs?(): Promise<number>;
  /** Original namespace is stable across policy/session/version/expiry. */
  original(originalKey: string): Promise<string | undefined>;
  /** Requires owning original-key serialization; must not overwrite a record. */
  insertOriginal(originalKey: string, encoded: string): Promise<void>;
}
export interface PublicInvocationRepository {
  /** Resolves only after real commit; rejects rollback/uncertain commit. No
   * network callbacks may be introduced under its owning transaction locks. */
  transaction<T>(use: (transaction: PublicInvocationTransaction) => Promise<T>): Promise<T>;
}
export interface IssuedPublicInvocation {
  readonly data: ApplicationPublicInvocationDataV2;
}
interface Frame {
  readonly transaction: PublicInvocationTransaction;
  readonly originalKey: string;
  readonly encoded: string;
  readonly data: ApplicationPublicInvocationDataV2;
  readonly policy: string;
  readonly admissionTime: () => Promise<number>;
  readonly nativeChildren: PublicInvocationPolicy['nativeChildren'];
  active: boolean;
}
const unavailable = (): never => { throw new Error('PUBLIC_INVOCATION_UNAVAILABLE'); };

/** Nominal, active-transaction-only issuance. DATA codecs are never an issuer.
 * No mutation effect, rate reservation, public result read or native command
 * permission is implemented by this owner alone. */
export class PublicInvocationOwner {
  readonly #transaction: PublicInvocationRepository['transaction'];
  readonly #repository: PublicInvocationRepository;
  readonly #application: string;
  readonly #now: () => number;
  readonly #issued = new WeakMap<object, Frame>();
  readonly #pending = new Set<Promise<unknown>>();
  #accepting = true;
  #closing: Promise<void> | undefined;

  constructor(repository: PublicInvocationRepository, application: string, now: () => number = Date.now) {
    // Reuse the closed coordinate validator instead of trimming identity.
    applicationPublicInvocationOriginalKeyV2(application, 'archimancy://http/validation/operations/validation', 'validation');
    this.#repository = repository;
    this.#transaction = repository.transaction.bind(repository);
    this.#application = application;
    this.#now = now;
  }

  withInvocation<T>(requestJson: string, use: (invocation: IssuedPublicInvocation) => Promise<T>): Promise<T> {
    if (!this.#accepting) return Promise.reject(new Error('PUBLIC_INVOCATION_UNAVAILABLE'));
    // Capture all input before the first repository await. Strings are DATA;
    // no accessor/proxy/toJSON is invoked to obtain admission coordinates.
    const request = decodeApplicationPublicInvocationRequestV2(requestJson);
    const originalKey = `sha256:${createHash('sha256').update(
      applicationPublicInvocationOriginalKeyV2(this.#application, request.operationId, request.idempotencyKey),
    ).digest('hex')}`;
    const execute = (originalTransaction: PublicInvocationTransaction): Promise<T> =>
      this.#executeInTransaction(request, originalKey, originalTransaction, use);
    // Register accepted work before invoking repository code. Even a repository
    // that synchronously calls back into close() must see this operation and
    // wait for its actual commit/rollback promise to settle.
    const operation = Promise.resolve().then(() => {
      if (!this.#accepting) return unavailable();
      return this.#transaction(execute);
    });
    this.#pending.add(operation);
    void operation.then(() => this.#pending.delete(operation), () => this.#pending.delete(operation));
    return operation;
  }

  /** Private composition inside the canonical repository's nominal borrowed
   * participant. The parent native owner MUST await actual outer commit.
   * This admits NEW originals only and returns pending-commit. Every retained
   * original requires separate observation before any callback; this is not
   * public result read/terminal replay or native child permission.
   * close() joins the accepted inner body, not a borrowed caller's SQL commit. */
  withProvisionalInvocation<T>(
    frame: PublicInvocationParticipantFrame, requestJson: string,
    use: (invocation: IssuedPublicInvocation) => Promise<T>,
  ): Promise<ProvisionalPublicInvocationResult<T>> {
    if (!this.#accepting) return Promise.reject(new Error('PUBLIC_INVOCATION_UNAVAILABLE'));
    const request = decodeApplicationPublicInvocationRequestV2(requestJson);
    const originalKey = `sha256:${createHash('sha256').update(
      applicationPublicInvocationOriginalKeyV2(this.#application, request.operationId, request.idempotencyKey),
    ).digest('hex')}`;
    const operation = runPublicInvocationParticipant(frame, this.#repository, async transaction => {
      if (!this.#accepting) return unavailable();
      const value = await this.#executeInTransaction(request, originalKey, transaction, use, 'new-only');
      return Object.freeze({ state: 'pending-commit' as const, value });
    });
    this.#pending.add(operation);
    void operation.then(() => this.#pending.delete(operation), () => this.#pending.delete(operation));
    return operation;
  }

  /** Inner invocation work only. This private body neither opens a transaction
   * nor acknowledges commit. The original public owner still owns acceptance,
   * pending/close lifetime and the real outer repository commit. A future
   * same-authority native join must keep provisional work distinct from that
   * final result; extracting this body grants no borrowed transaction or public
   * native permission. */
  async #executeInTransaction<T>(
    request: ReturnType<typeof decodeApplicationPublicInvocationRequestV2>,
    originalKey: string,
    originalTransaction: PublicInvocationTransaction,
    use: (invocation: IssuedPublicInvocation) => Promise<T>,
    originalMode: 'propagation' | 'new-only' = 'propagation',
  ): Promise<T> {
    const transaction: PublicInvocationTransaction = Object.freeze({
      currentPolicy: originalTransaction.currentPolicy.bind(originalTransaction),
      original: originalTransaction.original.bind(originalTransaction),
      insertOriginal: originalTransaction.insertOriginal.bind(originalTransaction),
    });
    // Capture before awaits. Legacy full-owner propagation retains its old
    // fixture clock; a provisional native frame MUST use canonical SQL time.
    // This is admission/expiry time, never the model business recording clock.
    const canonicalTime = originalTransaction.admissionTimeUnixMs?.bind(originalTransaction);
    let lastTime: number | undefined;
    const admissionTime = async (): Promise<number> => {
      if (!this.#accepting) return unavailable();
      const now = originalMode === 'new-only'
        ? (canonicalTime ? await canonicalTime() : unavailable()) : this.#time();
      if (!this.#accepting || !Number.isSafeInteger(now) || now < 0
        || (originalMode === 'new-only' && lastTime !== undefined && now < lastTime)) return unavailable();
      lastTime = now;
      return now;
    };
    let encoded: string | undefined;
    if (originalMode === 'new-only') {
      // The provisional native path never re-stages a retained request. Read
      // its stable original coordinate BEFORE current write-policy admission;
      // a withdrawn/expired/revised write cannot reconstruct the old result.
      // A read/store error is never absence. Observation needs its separate
      // current public result policy/journal, not this receipt or a new key.
      encoded = await transaction.original(originalKey);
      if (!this.#accepting) return unavailable();
      if (encoded !== undefined) throw new Error('PUBLIC_INVOCATION_ORIGINAL_OBSERVATION_REQUIRED');
    }
    const policy = await this.#policy(transaction, request.operationId, admissionTime);
    if (!this.#accepting || policy.origin !== request.origin) return unavailable();
    if (originalMode === 'propagation') encoded = await transaction.original(originalKey);
    if (!this.#accepting) return unavailable();
    if (encoded === undefined) {
      const issuedAtUnixMs = await admissionTime();
      const expiresAtUnixMs = Math.min(request.deadlineUnixMs, issuedAtUnixMs + policy.maximumLifetimeMs);
      const data = decodeApplicationPublicInvocationDataV2(JSON.stringify({
        ...request, apiVersion: 'archimancy.public-invocation/v2', subject: 'public-invocation', purpose: 'invoke',
        receiptId: randomUUID(), application: this.#application, operationVersion: policy.operationVersion,
        catalogRevision: policy.catalogRevision, authorityRevision: policy.authorityRevision,
        policyRevision: policy.policyRevision, issuedAtUnixMs, expiresAtUnixMs,
      }));
      encoded = JSON.stringify(data);
      await transaction.insertOriginal(originalKey, encoded);
    }
    const data = decodeApplicationPublicInvocationDataV2(encoded);
    // Old originals are NEVER replaced on version/revision/deadline/expiry.
    // Legacy full-owner mode is receipt propagation only. Provisional native
    // mode refuses every retained original before this callback path; neither
    // mode supplies terminal-result read or business redispatch permission.
    if (data.application !== this.#application || data.operationId !== request.operationId
      || data.inputDigest !== request.inputDigest || data.idempotencyKey !== request.idempotencyKey
      || data.origin !== request.origin || data.deadlineUnixMs !== request.deadlineUnixMs) return unavailable();
    const frame: Frame = { transaction, originalKey, encoded: JSON.stringify(data), data, policy: canonicalJsonV1String(policy), admissionTime, nativeChildren: policy.nativeChildren, active: true };
    const issued = Object.freeze({ data });
    this.#issued.set(issued, frame);
    try {
      await this.assertCurrent(issued);
      const result = await use(issued);
      // Owner close or policy/record loss before commit cannot become success.
      await this.assertCurrent(issued);
      return result;
    } finally { frame.active = false; this.#issued.delete(issued); }
  }

  async assertCurrent(issued: IssuedPublicInvocation): Promise<void> {
    const frame = this.#frame(issued);
    try {
      const policy = await this.#policy(frame.transaction, frame.data.operationId, frame.admissionTime);
      this.#assertFrame(issued, frame);
      const data = frame.data;
      if (canonicalJsonV1String(policy) !== frame.policy) return unavailable();
      if (policy.operationVersion !== data.operationVersion || policy.catalogRevision !== data.catalogRevision
        || policy.authorityRevision !== data.authorityRevision || policy.policyRevision !== data.policyRevision
        || policy.origin !== data.origin || data.expiresAtUnixMs - data.issuedAtUnixMs > policy.maximumLifetimeMs) return unavailable();
      const encoded = await frame.transaction.original(frame.originalKey);
      this.#assertFrame(issued, frame);
      if (encoded === undefined || JSON.stringify(decodeApplicationPublicInvocationDataV2(encoded)) !== frame.encoded) return unavailable();
      const now = await frame.admissionTime();
      this.#assertFrame(issued, frame);
      if (now < data.issuedAtUnixMs || now >= data.expiresAtUnixMs) return unavailable();
    } catch (cause) {
      // A known failed proof cannot be caught and repaired in the same frame.
      // New work requires a new owning transaction, never resurrected authority.
      frame.active = false;
      throw cause;
    }
  }

  /** Private propagation after current owning reproof. Returned JSON is DATA,
   * never a transferable nominal handle or authority to execute a command. */
  async commandCarrier(issued: IssuedPublicInvocation, operationId: string, inputDigest: string): Promise<string> {
    // Snapshot before reproof's awaits; validate the child DATA via Core later.
    const frame = this.#frame(issued), data = frame.data;
    const encoded = JSON.stringify({ apiVersion: 'archimancy.public-command-carrier/v2', invocation: data,
      commandOperationId: operationId, commandInputDigest: inputDigest });
    // Exact child admission remains separate. This method never grants it.
    decodeApplicationPublicCommandCarrierDataV2(encoded);
    await this.assertCurrent(issued);
    this.#assertFrame(issued, frame);
    if (!frame.nativeChildren?.some(child => child.operationId === operationId)) return unavailable();
    // Explicit current purpose is necessary even for propagation, but DATA
    // cannot execute a child or evaluate its operation/permission scopes.
    // All native v2 execution guards remain closed until the real assembler.
    return encoded;
  }

  /** Joins accepted work; does not cancel or independently time-bound a hung
   * callback/repository. The real owner's external deadline remains required. */
  close(): Promise<void> {
    this.#accepting = false;
    this.#closing ??= (async () => {
      const results = await Promise.allSettled([...this.#pending]);
      const failures = results.flatMap(result => result.status === 'rejected' ? [result.reason] : []);
      if (failures.length) throw new AggregateError(failures, 'Public invocation owner joined failed work.');
    })();
    return this.#closing;
  }

  #frame(issued: IssuedPublicInvocation): Frame {
    const frame = this.#issued.get(issued);
    if (!frame) return unavailable();
    this.#assertFrame(issued, frame);
    return frame;
  }
  #assertFrame(issued: IssuedPublicInvocation, frame: Frame): void {
    if (!this.#accepting || !frame.active || this.#issued.get(issued) !== frame) unavailable();
  }
  #time(): number {
    const now = this.#now();
    if (!Number.isSafeInteger(now) || now < 0) return unavailable();
    return now;
  }
  async #policy(transaction: PublicInvocationTransaction, operationId: string,
    admissionTime: () => Promise<number>): Promise<PublicInvocationPolicy> {
    const encoded = await transaction.currentPolicy(operationId);
    if (typeof encoded !== 'string' || encoded.length > 8_192
      || new TextEncoder().encode(encoded).byteLength > 8_192) return unavailable();
    let policy: unknown;
    try { policy = JSON.parse(encoded); } catch { return unavailable(); }
    if (!policy || typeof policy !== 'object' || Array.isArray(policy)) return unavailable();
    const fields = Object.fromEntries(Object.entries(policy));
    const names = ['application', 'operationId', 'operationVersion', 'catalogRevision', 'authorityRevision', 'policyRevision', 'origin', 'allowLoopbackHttp', 'enabled', 'maximumLifetimeMs',
      'transport', 'credentialHandling', 'budgets', 'replay', 'resultVisibility', 'effects'];
    if (names.some(key => !Object.hasOwn(fields, key)) || Object.keys(fields).some(key => !names.includes(key) && key !== 'nativeChildren')
      || fields.application !== this.#application || fields.operationId !== operationId || fields.enabled !== true
      || typeof fields.allowLoopbackHttp !== 'boolean'
      || typeof fields.maximumLifetimeMs !== 'number' || !Number.isSafeInteger(fields.maximumLifetimeMs)
      || fields.maximumLifetimeMs < 1 || fields.maximumLifetimeMs > 60_000) return unavailable();
    const contract = decodePublicInvocationPolicyContract(JSON.stringify({ transport: fields.transport,
      credentialHandling: fields.credentialHandling, budgets: fields.budgets, replay: fields.replay,
      resultVisibility: fields.resultVisibility, effects: fields.effects,
      ...(Object.hasOwn(fields, 'nativeChildren') ? { nativeChildren: fields.nativeChildren } : {}) }), fields.maximumLifetimeMs);
    // The receipt decoder checks every textual binding without any authority
    // issuance. Use a neutral validation tuple only for grammar, not as a grant.
    const now = await admissionTime();
    const checked = decodeApplicationPublicInvocationDataV2(JSON.stringify({
      application: fields.application, operationId: fields.operationId, operationVersion: fields.operationVersion,
      catalogRevision: fields.catalogRevision, authorityRevision: fields.authorityRevision, policyRevision: fields.policyRevision, origin: fields.origin,
      apiVersion: 'archimancy.public-invocation/v2', subject: 'public-invocation', purpose: 'invoke',
      receiptId: '00000000-0000-0000-0000-000000000000', inputDigest: `sha256:${'0'.repeat(64)}`,
      idempotencyKey: 'validation', deadlineUnixMs: now + fields.maximumLifetimeMs,
      issuedAtUnixMs: now, expiresAtUnixMs: now + fields.maximumLifetimeMs,
    }));
    const selectedOrigin = new URL(checked.origin);
    if (selectedOrigin.protocol !== 'https:' && !(fields.allowLoopbackHttp
      && selectedOrigin.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(selectedOrigin.hostname))) return unavailable();
    return Object.freeze({ ...contract, application: checked.application, operationId: checked.operationId,
      operationVersion: checked.operationVersion, catalogRevision: checked.catalogRevision,
      authorityRevision: checked.authorityRevision, policyRevision: checked.policyRevision, origin: checked.origin,
      allowLoopbackHttp: fields.allowLoopbackHttp, enabled: true, maximumLifetimeMs: fields.maximumLifetimeMs });
  }
}
