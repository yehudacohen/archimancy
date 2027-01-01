// typecast-file-boundary: Authenticated HTTP query input, cursor payloads, and provider results are validated at this transport boundary before typed dispatch.
import { randomUUID } from 'node:crypto';
import { runWithPostgresQueryCancelSignal } from './postgres-runtime-contract.js';
import { brotliCompressSync, constants as zlibConstants, gzipSync } from 'node:zlib';
import { type ApplicationQueryEvent, type ApplicationQueryMultiplexErrorFrame, type ApplicationQueryMultiplexFrame, type ApplicationQueryMultiplexSubscription, type ApplicationQuerySnapshot, queryInputKey } from '@archimancy/client';
import { type ApplicationAdmissionInvocationContextV1, type ApplicationAuthorizationReceipt as AuthenticatedAuthorizationReceipt, ApplicationQueryBudgetExceededError, applicationAdmissionInvocationView, applicationQueryBudgetExceededResponse, canonicalJsonV1Value, createApplicationRequestAdmissionContextV1, applicationRequestErrorBody, applicationRequestErrorHeaderName, applicationRequestErrorResponse, type JsonValue, validateApplicationAuthorizationReceipt } from '@archimancy/core';
import {
  type ApplicationAdmissionObserverV1,
  applicationAdmissionRejectionCodeV1,
  deliverApplicationAdmissionObservationV1,
} from '@archimancy/core/admission';
import type { ApplicationInternalOperationInvocation } from '@archimancy/operations';
import { nodeKeyedDigestBase64Url } from '@archimancy/runtime/node-integrity';
import { createRollingSignedEnvelopeCodec, type RollingSignedEnvelopeCodec, signedEnvelopeUtf8Key, staticSignedEnvelopeKeyProvider } from '@archimancy/runtime/signed-envelope';
import { applicationOperationInputDigest } from './application-operation-runtime.js';
import type { ApplicationQueryBinding, ApplicationQueryPrincipal } from './application-queries.js';
import { assertQuerySchemasCompatible, validateQueryInput, validateQueryOutput } from './application-query-runtime.js';
import { observeApplicationRuntimeIntegrityEnvelope, runApplicationTelemetryBoundary } from './application-telemetry-runtime.js';
import { applicationRequestContextValues } from './command-principal.js';
import { assertGatewayJsonBudget, parseUnambiguousGatewayJson, readBoundedGatewayJson } from './gateway-json.js';
import { invokeApplicationObserver } from './observer-callback.js';
import {
  type ApplicationAdmittedContext,
  type ApplicationRelationalContext,
  applicationAdmittedContextDigest,
  createRelationalQueryCallerAbortedError,
  isRelationalQueryCallerAbortedError,
  runWithRelationalQueryAbortSignal,
} from './relational-runtime.js';
import { validateTrustedContextValue } from './trusted-context-runtime.js';

const trustedQueryAuthenticationRejectionInstances = new WeakSet<object>();

function trustedQueryAuthenticationRejection(): Error {
  const error = Object.assign(new Error('Authentication is required.'), {
    code: 'ARCHIMANCY_AUTHENTICATION_REJECTED',
  });
  trustedQueryAuthenticationRejectionInstances.add(error);
  return error;
}

function isTrustedQueryAuthenticationRejection(value: unknown): value is Error {
  return typeof value === 'object' && value !== null
    && trustedQueryAuthenticationRejectionInstances.has(value);
}

export interface ApplicationGatewayIdentity<TPrincipal extends ApplicationQueryPrincipal = ApplicationQueryPrincipal> {
  readonly principal: TPrincipal;
  readonly admittedContext: ApplicationAdmittedContext;
  /** Canonical framework admission after request evidence has been verified. */
  readonly admission?: ApplicationAdmissionInvocationContextV1;
}

type ApplicationAuthorizationReceipt = AuthenticatedAuthorizationReceipt<ApplicationQueryPrincipal>;

export interface ApplicationQueryGatewayOptions<TRequest, TPrincipal extends ApplicationQueryPrincipal = ApplicationQueryPrincipal> {
  readonly queries: readonly ApplicationQueryBinding<unknown, unknown, TPrincipal>[];
  /** Returns undefined for a framework-recognized missing credential. Thrown provider errors remain internal failures. */
  readonly authenticate: (request: TRequest, query: ApplicationQueryBinding<unknown, unknown, TPrincipal>, input: unknown) => ApplicationGatewayIdentity<TPrincipal> | undefined | Promise<ApplicationGatewayIdentity<TPrincipal> | undefined>;
  readonly context: (identity: ApplicationGatewayIdentity<TPrincipal>, query: ApplicationQueryBinding<unknown, unknown, TPrincipal>) => ApplicationRelationalContext;
  readonly cursorSecret: string;
  readonly cursorTtlSeconds?: number;
  readonly pollIntervalMs?: number;
  readonly heartbeatMs?: number;
  readonly maxSessionMs?: number;
  readonly changePageSize?: number;
  readonly now?: () => Date;
  readonly sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  readonly subscriptionLimits?: { readonly perPrincipal?: number; readonly total?: number };
  readonly subscriptionLimiter?: ApplicationSubscriptionLimiter;
  readonly audit?: (record: ApplicationQueryGatewayAuditRecord) => void;
  /** Framework-owned bounded evidence sink; failures never alter the query result. */
  readonly observeAdmission?: ApplicationAdmissionObserverV1;
  /**
   * Installs the admitted query invocation as the active managed-execution
   * scope while application-authored query code runs. Generated Node gateways
   * use this boundary to hydrate function-native callables without putting
   * AsyncLocalStorage or provider implementations in this portable runtime.
   */
  readonly execute?: <T>(request: {
    readonly query: ApplicationQueryBinding<unknown, unknown, TPrincipal>;
    readonly identity: ApplicationGatewayIdentity<TPrincipal>;
    readonly authorizationReceipt?: ApplicationAuthorizationReceipt;
    readonly operation: 'snapshot' | 'invoke';
  }, run: () => Promise<T>) => Promise<T>;
  /**
   * Canonical operation-authority boundary. Generated production gateways
   * provide this in addition to the query's domain predicate; the returned
   * receipt is pinned into every cursor and revalidated on resume.
   */
  readonly authorizeOperation?: (request: {
    readonly boundary: 'admission' | 'subscription-resume';
    readonly query: ApplicationQueryBinding<unknown, unknown, TPrincipal>;
    readonly input: unknown;
    readonly identity: ApplicationGatewayIdentity<TPrincipal>;
    readonly inputDigest: string;
    readonly trustedContextDigest: string;
    /** Transport recorded on the receipt; absent means the gateway's own HTTP. */
    readonly transport?: 'http' | 'mcp';
  }) => ApplicationAuthorizationReceipt | false | Promise<ApplicationAuthorizationReceipt | false>;
  /**
   * Canonical anonymous admission for a query reached through another
   * transport's signed internal hop. Generated gateways provide it only when
   * they serve anonymous-capable queries.
   */
  readonly admitAnonymous?: (request: {
    readonly query: ApplicationQueryBinding<unknown, unknown, TPrincipal>;
    readonly input: unknown;
  }) => ApplicationGatewayIdentity<TPrincipal> | Promise<ApplicationGatewayIdentity<TPrincipal>>;
  /**
   * Exact-instance admission for capability-bearing query output. The gateway
   * discovers reserved signal references after schema validation and before
   * returning either a public or internal result.
   */
  readonly authorizeOutputCapability?: (request: {
    readonly query: ApplicationQueryBinding<unknown, unknown, TPrincipal>;
    readonly identity: ApplicationGatewayIdentity<TPrincipal>;
    readonly capability: ApplicationQuerySignalCapability;
  }) => boolean | Promise<boolean>;
}

export interface ApplicationQuerySignalCapability {
  readonly kind: 'signalReference';
  readonly contract: {
    readonly id: string;
    readonly name: string;
    readonly version: string;
  };
  readonly issuance: { readonly id: string };
  readonly expiresAt: string;
}

export interface ApplicationSubscriptionLimiter {
  acquire(principal: string): boolean;
  release(principal: string): void;
}

export function createApplicationSubscriptionLimiter(limits: { readonly perPrincipal: number; readonly total: number }): ApplicationSubscriptionLimiter {
  if (!Number.isSafeInteger(limits.perPrincipal) || !Number.isSafeInteger(limits.total) || limits.perPrincipal < 1 || limits.total < limits.perPrincipal) throw new Error('Application gateway subscription limits are invalid.');
  const activeByPrincipal = new Map<string, number>();
  let activeTotal = 0;
  return {
    acquire(principal) {
      const active = activeByPrincipal.get(principal) ?? 0;
      if (activeTotal >= limits.total || active >= limits.perPrincipal) return false;
      activeTotal += 1;
      activeByPrincipal.set(principal, active + 1);
      return true;
    },
    release(principal) {
      const active = activeByPrincipal.get(principal) ?? 0;
      if (active < 1 || activeTotal < 1) throw new Error('Application subscription limiter release was not paired with an acquisition.');
      activeTotal -= 1;
      if (active === 1) activeByPrincipal.delete(principal);
      else activeByPrincipal.set(principal, active - 1);
    },
  };
}

export interface ApplicationQueryGatewayAuditRecord {
  readonly event: 'snapshot' | 'subscription-admitted' | 'subscription-denied' | 'subscription-reset' | 'subscription-closed' | 'authorization-denied';
  readonly query: string;
  readonly principal?: string;
  readonly reason?: string;
}

export interface ApplicationQueryGateway<TRequest> {
  snapshot<TValue = unknown>(request: TRequest, query: string, input: unknown): Promise<ApplicationQuerySnapshot<TValue>>;
  subscribe(request: TRequest, query: string, input: unknown, cursor: string, options?: { readonly signal?: AbortSignal }): AsyncIterable<ApplicationQueryEvent>;
  /** Executes an admitted internal transport invocation through the existing query binding. */
  invoke(input: {
    readonly query: string;
    readonly input: JsonValue;
    readonly invocation: ApplicationInternalOperationInvocation;
  }): Promise<JsonValue>;
  /**
   * Executes an anonymous query reached through another transport. The
   * gateway admits the caller itself, exactly as for an anonymous HTTP
   * snapshot, and records that transport on the receipt.
   */
  invokeAnonymous(input: {
    readonly query: string;
    readonly input: JsonValue;
    readonly transport: 'mcp';
  }): Promise<JsonValue>;
}

export interface ApplicationQueryGatewayHttpOptions {
  /** Explicit read-only GET bindings. Input is one JSON-encoded `input` query parameter. */
  readonly getRoutes?: readonly { readonly path: string; readonly query: string }[];
  /** Explicit read-only POST bindings. JSON body is query input; response is the query value. */
  readonly postRoutes?: readonly { readonly path: string; readonly query: string }[];
  readonly basePath?: string;
  /**
   * Optional mapping from neutral public route slugs (e.g. `'categories'` or `'q_a1b2c3d4'`)
   * to internal query identifiers (e.g. `'CatalogRead.listCategories'`).
   */
  readonly routeAliases?: Readonly<Record<string, string>>;
  /**
   * When true, queries that have a `routeAliases` entry refuse requests using
   * their raw internal query identifier (404), keeping internal contract names private.
   */
  readonly hideInternalIds?: boolean;
  /**
   * Optional verifier allowing authenticated internal workload-to-workload snapshot
   * calls (such as signed HTTP route, task, or object-publication lookups) to address
   * queries by internal identifier even while `hideInternalIds` rejects public callers
   * with 404. Must return `false` for absent or invalid internal signatures so public
   * callers cannot distinguish hidden internal identifiers from nonexistent queries.
   */
  readonly allowInternalIdRequest?: (
    request: Request,
    query: string,
    input: unknown,
  ) => boolean | Promise<boolean>;
  /**
   * Public wire protocol version emitted in query snapshots and SSE frames.
   * `'neutral'` emits `'query/v1'` / `'query-multiplex/v1'` (no framework branding);
   * defaults to `'legacy'` (`'archimancy.query/v1alpha1'`) for backwards compatibility.
   */
  readonly wireProtocol?: 'neutral' | 'legacy';
  readonly maxRequestBytes?: number;
  /** Maximum logical subscriptions admitted through one physical SSE response. */
  readonly maxMultiplexSubscriptions?: number;
  /**
   * Operational diagnostics boundary. The HTTP response remains deliberately
   * redacted while generated runtimes can report the underlying failure.
   */
  readonly onError?: (error: unknown, context: {
    readonly query?: string;
    readonly operation?: 'snapshot' | 'subscribe';
  }) => void;
}

interface CursorPayload {
  readonly version: 2 | 3;
  readonly query: string;
  readonly inputBinding?: string;
  /** Legacy unhashed input key accepted on verify during rolling upgrades. */
  readonly inputKey?: string;
  readonly contextBinding: string;
  readonly authorizationBinding: string;
  readonly applicationBinding?: string;
  readonly principalBinding?: string;
  readonly operationId?: string;
  readonly operationVersion?: string;
  readonly catalogRevision?: string;
  readonly authorityRevision?: string;
  readonly receiptId?: string;
  /**
   * The model change commit position the cursor resumes after. Cursors from before change positions carried
   * `sequence`, an insertion order that is not a commit order; they no longer validate and the client requeries.
   */
  readonly position: number;
  /** Provider checkpoint/generation bound into the HMAC for non-relational snapshot authorities. */
  readonly providerRevision?: string;
  readonly expiresAt: number;
}

// typecast-boundary: authenticated query data is schema-validated before crossing generic snapshot and client protocol boundaries.
export function createApplicationQueryGateway<TRequest, TPrincipal extends ApplicationQueryPrincipal = ApplicationQueryPrincipal>(options: ApplicationQueryGatewayOptions<TRequest, TPrincipal>): ApplicationQueryGateway<TRequest> {
  if (options.cursorSecret.length < 32) throw new Error('Application query gateway cursorSecret must contain at least 32 characters.');
  const queries = new Map(options.queries.map((query) => [query.id, query]));
  if (queries.size !== options.queries.length) throw new Error('Application query gateway query registrations must have unique versioned IDs.');
  for (const query of queries.values()) assertQuerySchemasCompatible(query);
  const now = options.now ?? (() => new Date());
  const cursorTtlSeconds = options.cursorTtlSeconds ?? 15 * 60;
  const pollIntervalMs = options.pollIntervalMs ?? 1_000;
  const heartbeatMs = options.heartbeatMs ?? 15_000;
  const maxSessionMs = options.maxSessionMs ?? 5 * 60_000;
  const changePageSize = options.changePageSize ?? 100;
  const sleep = options.sleep ?? abortableSleep;
  const limits = { perPrincipal: options.subscriptionLimits?.perPrincipal ?? 20, total: options.subscriptionLimits?.total ?? 1_000 };
  if (!Number.isSafeInteger(limits.perPrincipal) || !Number.isSafeInteger(limits.total) || limits.perPrincipal < 1 || limits.total < limits.perPrincipal) throw new Error('Application query gateway subscription limits are invalid.');
  const limiter = options.subscriptionLimiter ?? createApplicationSubscriptionLimiter(limits);
  if (cursorTtlSeconds < 30 || cursorTtlSeconds > 24 * 60 * 60 || pollIntervalMs < 10 || heartbeatMs < pollIntervalMs || maxSessionMs < heartbeatMs || changePageSize < 1 || changePageSize > 1_000) throw new Error('Application query gateway polling, heartbeat, cursor, session, or page bounds are invalid.');
  const cursorKey = signedEnvelopeUtf8Key(options.cursorSecret);
  const cursorCodec = createRollingSignedEnvelopeCodec<CursorPayload, CursorPayload>({
    purpose: 'archimancy.query-cursor/v1',
    keys: staticSignedEnvelopeKeyProvider({
      current: { id: 'query-cursor-current', key: cursorKey },
    }),
    now: () => now().getTime(),
    maximumLifetimeMs: cursorTtlSeconds * 1_000,
    maximumEncodedBytes: 64 * 1_024,
    validatePayload: validateCursorPayload,
    observe: observeApplicationRuntimeIntegrityEnvelope,
    writer: 'legacy',
    legacy: {
      key: cursorKey,
      validatePayload: validateCursorPayload,
      toCurrent: (payload) => payload,
      fromCurrent: (payload) => canonicalJsonV1Value(payload),
    },
  });

  return {
    async snapshot<TValue>(request: TRequest, queryId: string, rawInput: unknown): Promise<ApplicationQuerySnapshot<TValue>> {
      const query = requiredQuery(queries, queryId);
      const input = validateQueryInput(query, rawInput);
      const requestSignal = request instanceof Request ? request.signal : undefined;
      const identity = await runQueryPhase(query.id, 'admitPrincipal', requestSignal, () =>
        admittedIdentity(options, request, query, input, 'snapshot'));
      if (!await runQueryPhase(query.id, 'authorize', requestSignal, () =>
        query.authorize(identity.principal, input, identity.admittedContext.values))) {
        invokeApplicationObserver(options.audit, { event: 'authorization-denied', query: query.id, principal: identity.principal.id });
        throw new ApplicationQueryAuthorizationError(query.id);
      }
      const receipt = await runQueryPhase(query.id, 'authorize', requestSignal, () =>
        authorizeQueryOperation(options, 'admission', query, input, identity));
      const database = query.database;
      if (!database) throw new Error(`Application query ${query.id} has no snapshot authority. Bind its first implementation to a registered database or declare reset-only provider behavior.`);
      const context = options.context(identity, query);
      const subscribable = identity.principal.kind !== 'anonymous' && query.subscriptionBehavior !== 'unsupported';
      const runSnapshot = async () => {
        if (!query.sourceRuntime) return query.run(context, identity.principal, input);
        return query.sourceRuntime.snapshot(async (source) => query.run(context, identity.principal, input, source));
      };
      const result = await runQueryPhase(query.id, 'snapshot', requestSignal, () => withTimeout(() => executeAdmittedQuery(options, {
        query,
        identity,
        ...(receipt ? { authorizationReceipt: receipt } : {}),
        operation: 'snapshot',
      }, () => context.snapshot(database, runSnapshot, {
        ...(subscribable ? {} : { includeChangeSequence: false }),
        timeoutMs: query.budgets.timeoutMs,
      })), query.budgets.timeoutMs, () => new ApplicationQueryBudgetExceededError(query.id, 'snapshot', query.budgets.timeoutMs), request instanceof Request ? request.signal : undefined));
      const providerSnapshot = query.sourceRuntime
        ? result.value as { readonly value: unknown; readonly revision: string }
        : undefined;
      const resultValue = providerSnapshot?.value ?? result.value;
      const output = validateQueryOutput(query, resultValue);
      enforceResultBudget(query, output, 'snapshot');
      await authorizeQueryOutputCapabilities(options, query, identity, output);
      const inputKey = queryInputKey(input);
      const cursorPayload: CursorPayload = {
        version: receipt ? 3 : 2,
        query: query.id,
        inputBinding: cursorBinding(options.cursorSecret, 'input', inputKey),
        contextBinding: cursorBinding(options.cursorSecret, 'context', applicationAdmittedContextDigest(identity.admittedContext)),
        authorizationBinding: cursorBinding(options.cursorSecret, 'authorization', identity.principal.authorityRevision),
        ...(receipt ? receiptCursorFields(options.cursorSecret, receipt) : {}),
        position: result.sequence,
        ...(providerSnapshot ? { providerRevision: providerSnapshot.revision } : {}),
        expiresAt: now().getTime() + cursorTtlSeconds * 1_000,
      };
      const cursor = await cursorCodec.sign(cursorPayload, {
        expiresAt: cursorPayload.expiresAt,
      });
      const snapshot = {
        kind: 'snapshot',
        protocol: 'archimancy.query/v1alpha1',
        query: query.id,
        inputKey,
        value: output as TValue,
        cursor,
        capability: query.subscriptionBehavior === 'unsupported' ? 'resetOnly' : 'resumableInvalidation',
        ...(identity.principal.kind === 'anonymous' || query.subscriptionBehavior === 'unsupported'
          ? { subscriptionBehavior: 'unsupported' as const }
          : {}),
        generatedAt: now().toISOString(),
      } as ApplicationQuerySnapshot<TValue>;
      invokeApplicationObserver(options.audit, { event: 'snapshot', query: query.id, principal: identity.principal.id });
      return snapshot;
    },
    async *subscribe(request: TRequest, queryId: string, rawInput: unknown, encoded: string, subscribeOptions: { readonly signal?: AbortSignal } = {}): AsyncIterable<ApplicationQueryEvent> {
      const query = requiredQuery(queries, queryId);
      const input = validateQueryInput(query, rawInput);
      // Only generated advisory workflow-observation bindings select this mode.
      if (query.subscriptionBehavior === 'unsupported') throw new Error('APPLICATION_QUERY_WORKFLOW_OBSERVATION_SUBSCRIPTION_UNSUPPORTED');
      const subscribeSignal = subscribeOptions.signal ?? (request instanceof Request ? request.signal : undefined);
      if (subscribeOptions.signal?.aborted) return;
      const identity = await runQueryPhase(query.id, 'admitPrincipal', subscribeSignal, () =>
        admittedIdentity(options, request, query, input, 'subscribe'), 'subscribe');
      if (subscribeOptions.signal?.aborted) return;
      if (!await runQueryPhase(query.id, 'authorize', subscribeSignal, () =>
        query.authorize(identity.principal, input, identity.admittedContext.values), 'subscribe')) {
        invokeApplicationObserver(options.audit, { event: 'authorization-denied', query: query.id, principal: identity.principal.id });
        throw new ApplicationQueryAuthorizationError(query.id);
      }
      if (subscribeOptions.signal?.aborted) return;
      const receipt = await runQueryPhase(query.id, 'authorize', subscribeSignal, () =>
        authorizeQueryOperation(options, 'subscription-resume', query, input, identity), 'subscribe');
      if (subscribeOptions.signal?.aborted) return;
      if (!limiter.acquire(identity.principal.id)) {
        invokeApplicationObserver(options.audit, { event: 'subscription-denied', query: query.id, principal: identity.principal.id, reason: 'limit' });
        throw new ApplicationQuerySubscriptionLimitError(query.id);
      }
      let primaryFailure: { readonly value: unknown } | undefined;
      let cleanupFailure: { readonly value: unknown } | undefined;
      try {
      invokeApplicationObserver(options.audit, { event: 'subscription-admitted', query: query.id, principal: identity.principal.id });
      if (!query.database) {
        yield resetEvent(query.id, 'providerReset', now());
        return;
      }
      let cursor: CursorPayload;
      try {
        cursor = await decodeCursor(cursorCodec, options.cursorSecret, encoded, {
          query: query.id,
          inputKey: queryInputKey(input),
          contextDigest: applicationAdmittedContextDigest(identity.admittedContext),
          authorizationVersion: identity.principal.authorityRevision,
          ...(receipt ? { receipt } : {}),
          now: now().getTime(),
        });
      } catch (error) {
        yield resetEvent(query.id, error instanceof CursorValidationError ? error.reason : 'cursorInvalid', now());
        return;
      }
      const context = options.context(identity, query);
      const relevantModels = queryModelNames(query);
      const started = now().getTime();
      let lastHeartbeat = started;
      while (!subscribeOptions.signal?.aborted && now().getTime() - started < maxSessionMs) {
        const currentIdentity = await runQueryPhase(query.id, 'admitPrincipal', subscribeSignal, () =>
          admittedIdentity(options, request, query, input, 'subscribe'), 'subscribe');
        const currentReceipt = await runQueryPhase(query.id, 'authorize', subscribeSignal, () =>
          authorizeQueryOperation(options, 'subscription-resume', query, input, currentIdentity), 'subscribe');
        if (currentIdentity.principal.authorityRevision !== identity.principal.authorityRevision
          || applicationAdmittedContextDigest(currentIdentity.admittedContext) !== applicationAdmittedContextDigest(identity.admittedContext)
          || !sameReceiptRevision(receipt, currentReceipt)
          || !await query.authorize(currentIdentity.principal, input, currentIdentity.admittedContext.values)) {
          invokeApplicationObserver(options.audit, { event: 'subscription-reset', query: query.id, principal: identity.principal.id, reason: 'authorizationChanged' });
          yield resetEvent(query.id, 'authorizationChanged', now());
          return;
        }
        const [page, providerRevision] = await Promise.all([
          // Only sequence, model and operation decide an invalidation; row identities stay unread.
          context.changes(query.database, cursor.position, changePageSize, { fields: 'invalidation' }),
          query.sourceRuntime?.revision(),
        ]);
        if (cursor.position > 0 && page.retentionFloor > cursor.position + 1) {
          yield resetEvent(query.id, 'retentionGap', now());
          return;
        }
        const providerChanged = providerRevision !== undefined && providerRevision !== cursor.providerRevision;
        // The read is complete through its high watermark for every scope, so the cursor follows it even when no
        // change was this query's: the next read starts there instead of rescanning other scopes' changes.
        if (page.items.length > 0 || page.highWatermark > cursor.position || providerChanged) {
          const sequence = Math.max(cursor.position, page.highWatermark);
          cursor = {
            ...cursor,
            position: sequence,
            ...(providerRevision === undefined ? {} : { providerRevision }),
            expiresAt: now().getTime() + cursorTtlSeconds * 1_000,
          };
          const nextCursor = await cursorCodec.sign(cursor, {
            expiresAt: cursor.expiresAt,
          });
          const relevant = page.items.filter((change) => relevantModels.has(change.model));
          if (relevant.some((change) => change.operation === 'reset')) {
            yield resetEvent(query.id, 'providerReset', now());
            return;
          }
          if (relevant.length > 0 || providerChanged) {
            const changedModels = providerChanged
              ? [...new Set([...relevantModels, ...relevant.map((change) => change.model)])].sort()
              : [...new Set(relevant.map((change) => change.model))].sort();
            yield { kind: 'invalidate', protocol: 'archimancy.query/v1alpha1', id: providerRevision ? `${query.id}:${sequence}:${providerRevision}` : `${query.id}:${sequence}`, sequence, query: query.id, cursor: nextCursor, models: changedModels };
          } else {
            yield { kind: 'keepalive', protocol: 'archimancy.query/v1alpha1', id: `${query.id}:advance:${sequence}`, sequence, query: query.id, cursor: nextCursor };
          }
          lastHeartbeat = now().getTime();
          if (page.items.length === changePageSize) continue;
        } else if (now().getTime() - lastHeartbeat >= heartbeatMs) {
          cursor = { ...cursor, expiresAt: now().getTime() + cursorTtlSeconds * 1_000 };
          yield { kind: 'keepalive', protocol: 'archimancy.query/v1alpha1', id: `${query.id}:heartbeat:${now().getTime()}`, sequence: cursor.position, query: query.id, cursor: await cursorCodec.sign(cursor, { expiresAt: cursor.expiresAt }) };
          lastHeartbeat = now().getTime();
        }
        await sleep(pollIntervalMs, subscribeOptions.signal);
      }
      } catch (error) {
        primaryFailure = { value: error };
        throw error;
      } finally {
        try {
          limiter.release(identity.principal.id);
        } catch (error) {
          cleanupFailure = { value: error };
        }
        try {
          invokeApplicationObserver(options.audit, { event: 'subscription-closed', query: query.id, principal: identity.principal.id });
        } catch (error) {
          cleanupFailure ??= { value: error };
        }
      }
      if (!primaryFailure && cleanupFailure) throw cleanupFailure.value;
    },
    async invokeAnonymous(request) {
      const query = requiredQuery(queries, request.query);
      const input = validateQueryInput(query, request.input);
      if (!options.admitAnonymous || !options.authorizeOperation) {
        throw new ApplicationQueryAuthorizationError(query.id);
      }
      const identity = await runQueryPhase(query.id, 'admitPrincipal', undefined, () =>
        options.admitAnonymous!({ query, input }), 'invoke');
      if (
        identity.principal.kind !== 'anonymous'
        || query.trustedContext.length > 0
        || Object.keys(identity.admittedContext.values).length > 0
        || !await runQueryPhase(query.id, 'authorize', undefined, () =>
          query.authorize(identity.principal, input, identity.admittedContext.values), 'invoke')
      ) {
        invokeApplicationObserver(options.audit, { event: 'authorization-denied', query: query.id, principal: identity.principal.id });
        throw new ApplicationQueryAuthorizationError(query.id);
      }
      const receipt = await runQueryPhase(query.id, 'authorize', undefined, () =>
        authorizeQueryOperation(options, 'admission', query, input, identity, request.transport), 'invoke');
      if (!query.database) throw new Error(`Application query ${query.id} has no snapshot authority.`);
      const context = options.context(identity, query);
      const result = await withTimeout(() => executeAdmittedQuery(options, {
        query,
        identity,
        ...(receipt ? { authorizationReceipt: receipt } : {}),
        operation: 'invoke',
      }, () => context.snapshot(query.database!, async () => {
        if (!query.sourceRuntime) return query.run(context, identity.principal, input);
        return query.sourceRuntime.snapshot(async (source) => query.run(context, identity.principal, input, source));
      }, { timeoutMs: query.budgets.timeoutMs })), query.budgets.timeoutMs, () => new ApplicationQueryBudgetExceededError(query.id, 'invoke', query.budgets.timeoutMs));
      const providerSnapshot = query.sourceRuntime
        ? result.value as { readonly value: unknown }
        : undefined;
      const output = validateQueryOutput(query, providerSnapshot?.value ?? result.value);
      enforceResultBudget(query, output, 'invoke');
      await authorizeQueryOutputCapabilities(options, query, identity, output);
      invokeApplicationObserver(options.audit, { event: 'snapshot', query: query.id, principal: identity.principal.id });
      return jsonValue(output);
    },
    async invoke(request) {
      const query = requiredQuery(queries, request.query);
      const input = validateQueryInput(query, request.input);
      return runApplicationTelemetryBoundary({
        kind: 'query',
        identity: query.id,
        definition: 'invoke',
        relationship: 'synchronous',
      }, async () => {
      // typecast-boundary: the internal handler has already validated the
      // canonical principal; generated query bindings use that common
      // principal contract rather than transport-specific credential shapes.
      const principal =
        request.invocation.admission.principal as TPrincipal;
      const trustedContext = request.invocation.admission.trustedContext;
      const admittedContext: ApplicationAdmittedContext = {
        values: applicationRequestContextValues(
          principal,
          principal.authorityRevision,
          trustedContext,
        ),
        digestSecret: options.cursorSecret,
      };
      if (!await query.authorize(principal, input, admittedContext.values)) {
        invokeApplicationObserver(options.audit, {
          event: 'authorization-denied',
          query: query.id,
          principal: principal.id,
        });
        throw new ApplicationQueryAuthorizationError(query.id);
      }
      if (!query.database) {
        throw new Error(
          `Application query ${query.id} has no snapshot authority.`,
        );
      }
      const identity: ApplicationGatewayIdentity<TPrincipal> = {
        principal,
        admittedContext,
        admission: applicationAdmissionInvocationView(request.invocation.context),
      };
      const context = options.context(identity, query);
      const result = await withTimeout(
        () => executeAdmittedQuery(options, {
          query,
          identity,
          authorizationReceipt: request.invocation.authorizationReceipt,
          operation: 'invoke',
        }, () => context.snapshot(query.database!, async () => {
          if (!query.sourceRuntime) {
            return query.run(context, principal, input);
          }
          return query.sourceRuntime.snapshot(async (source) =>
            query.run(context, principal, input, source),
          );
        }, { timeoutMs: query.budgets.timeoutMs })),
        query.budgets.timeoutMs,
        () => new ApplicationQueryBudgetExceededError(query.id, 'invoke', query.budgets.timeoutMs),
      );
      const providerSnapshot = query.sourceRuntime
        ? result.value as { readonly value: unknown }
        : undefined;
      const output = validateQueryOutput(
        query,
        providerSnapshot?.value ?? result.value,
      );
      enforceResultBudget(query, output, 'invoke');
      await authorizeQueryOutputCapabilities(options, query, identity, output);
      return jsonValue(output);
      });
    },
  };
}

async function executeAdmittedQuery<
  TRequest,
  TPrincipal extends ApplicationQueryPrincipal,
  T,
>(
  options: ApplicationQueryGatewayOptions<TRequest, TPrincipal>,
  request: {
    readonly query: ApplicationQueryBinding<unknown, unknown, TPrincipal>;
    readonly identity: ApplicationGatewayIdentity<TPrincipal>;
    readonly authorizationReceipt?: ApplicationAuthorizationReceipt;
    readonly operation: 'snapshot' | 'invoke';
  },
  run: () => Promise<T>,
): Promise<T> {
  return options.execute ? options.execute(request, run) : run();
}

async function authorizeQueryOutputCapabilities<
  TRequest,
  TPrincipal extends ApplicationQueryPrincipal,
>(
  options: ApplicationQueryGatewayOptions<TRequest, TPrincipal>,
  query: ApplicationQueryBinding<unknown, unknown, TPrincipal>,
  identity: ApplicationGatewayIdentity<TPrincipal>,
  output: unknown,
): Promise<void> {
  const capabilities = applicationQuerySignalCapabilities(output);
  if (capabilities.length === 0) return;
  if (!options.authorizeOutputCapability) {
    throw new ApplicationQueryAuthorizationError(query.id);
  }
  for (const capability of capabilities) {
    if (!await options.authorizeOutputCapability({
      query,
      identity,
      capability,
    })) {
      invokeApplicationObserver(options.audit, {
        event: 'authorization-denied',
        query: query.id,
        principal: identity.principal.id,
        reason: 'output-capability',
      });
      throw new ApplicationQueryAuthorizationError(query.id);
    }
  }
}

function applicationQuerySignalCapabilities(
  output: unknown,
): readonly ApplicationQuerySignalCapability[] {
  const capabilities = new Map<string, ApplicationQuerySignalCapability>();
  const pending: unknown[] = [output];
  const seen = new Set<object>();
  let visited = 0;
  while (pending.length > 0) {
    const value = pending.pop();
    visited += 1;
    if (visited > 100_000) {
      throw new Error(
        'Application query output capability scan exceeded its bounded node budget.',
      );
    }
    if (!value || typeof value !== 'object') continue;
    if (seen.has(value)) continue;
    seen.add(value);
    if (Array.isArray(value)) {
      pending.push(...value);
      continue;
    }
    const candidate = signalCapability(value);
    if (candidate) {
      capabilities.set(
        `${candidate.contract.id}\0${candidate.issuance.id}`,
        candidate,
      );
      continue;
    }
    pending.push(...Object.values(value));
  }
  return [...capabilities.values()];
}

function signalCapability(
  value: object,
): ApplicationQuerySignalCapability | undefined {
  if (Reflect.get(value, '$type') !== 'archimancy.signal/v1') return undefined;
  const contract = Reflect.get(value, 'contract');
  const issuance = Reflect.get(value, 'issuance');
  const expiresAt = Reflect.get(value, 'expiresAt');
  const contractId = contract && typeof contract === 'object'
    ? Reflect.get(contract, 'id')
    : undefined;
  const contractName = contract && typeof contract === 'object'
    ? Reflect.get(contract, 'name')
    : undefined;
  const contractVersion = contract && typeof contract === 'object'
    ? Reflect.get(contract, 'version')
    : undefined;
  const issuanceId = issuance && typeof issuance === 'object'
    ? Reflect.get(issuance, 'id')
    : undefined;
  if (
    !contract
    || typeof contract !== 'object'
    || !issuance
    || typeof issuance !== 'object'
    || typeof contractId !== 'string'
    || typeof contractName !== 'string'
    || typeof contractVersion !== 'string'
    || typeof issuanceId !== 'string'
    || typeof expiresAt !== 'string'
  ) {
    throw new Error(
      'Application query returned a malformed reserved signal capability.',
    );
  }
  return {
    kind: 'signalReference',
    contract: {
      id: contractId,
      name: contractName,
      version: contractVersion,
    },
    issuance: { id: issuanceId },
    expiresAt,
  };
}

export class ApplicationQueryAuthorizationError extends Error {
  readonly code = 'ARCHIMANCY_QUERY_FORBIDDEN';
  constructor(readonly query: string) {
    super(`Application query ${query} is not authorized for the established principal and input.`);
    this.name = 'ApplicationQueryAuthorizationError';
  }
}

/**
 * A query ran past its declared execution budget. This is a typed refusal
 * naming the query, the operation and the budget, not an internal error.
 */
export class ApplicationQuerySubscriptionLimitError extends Error {
  readonly code = 'ARCHIMANCY_QUERY_SUBSCRIPTION_LIMIT';
  constructor(readonly query: string) {
    super(`Application query ${query} subscription limit was reached.`);
    this.name = 'ApplicationQuerySubscriptionLimitError';
  }
}

function jsonValue(value: unknown): JsonValue {
  if (
    value === null
    || typeof value === 'string'
    || typeof value === 'number'
    || typeof value === 'boolean'
  ) {
    return value;
  }
  if (Array.isArray(value)) return value.map(jsonValue);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, jsonValue(item)]),
    );
  }
  throw new Error('Application query result is not JSON serializable.');
}

// typecast-boundary: bounded parsed request bodies remain unknown until the query binding validates them.
export function createApplicationQueryGatewayHttpHandler(gateway: ApplicationQueryGateway<Request>, options: ApplicationQueryGatewayHttpOptions = {}): (request: Request) => Promise<Response> {
  const basePath = `/${(options.basePath ?? 'queries').replace(/^\/+|\/+$/g, '')}/`;
  const maxRequestBytes = options.maxRequestBytes ?? 1024 * 1024;
  assertGatewayJsonBudget(maxRequestBytes);
  const maxMultiplexSubscriptions = options.maxMultiplexSubscriptions ?? 100;
  if (!Number.isSafeInteger(maxMultiplexSubscriptions) || maxMultiplexSubscriptions < 1 || maxMultiplexSubscriptions > 1_000) {
    throw new Error('Application query gateway maxMultiplexSubscriptions must be between 1 and 1000.');
  }
  const getRoutes = new Map<string, string>();
  for (const route of options.getRoutes ?? []) {
    if (!route.path.startsWith('/') || route.path.startsWith('//') || /[?#\\]/.test(route.path)
      || new URL(route.path, 'http://gateway.local').pathname !== route.path
      || !route.query.trim() || getRoutes.has(route.path)) {
      throw new Error('Application query gateway GET routes require unique absolute paths and query identities.');
    }
    getRoutes.set(route.path, route.query);
  }
  const postRoutes = new Map<string, string>();
  for (const route of options.postRoutes ?? []) {
    if (!route.path.startsWith('/') || route.path.startsWith('//') || /[?#\\]/.test(route.path)
      || new URL(route.path, 'http://gateway.local').pathname !== route.path
      || !route.query.trim() || postRoutes.has(route.path)) {
      throw new Error('Application query gateway POST routes require unique absolute paths and query identities.');
    }
    postRoutes.set(route.path, route.query);
  }
  const aliasToInternal = new Map<string, string>();
  const internalToAlias = new Map<string, string>();
  for (const [alias, internalId] of Object.entries(options.routeAliases ?? {})) {
    const trimmedAlias = alias.trim();
    const trimmedInternal = internalId.trim();
    if (!trimmedAlias || !trimmedInternal || trimmedAlias === 'multiplex') {
      throw new Error('Application query gateway routeAliases require non-empty public slugs and internal query identities.');
    }
    if (aliasToInternal.has(trimmedAlias)) {
      throw new Error(`Application query gateway duplicate public route alias ${trimmedAlias}.`);
    }
    aliasToInternal.set(trimmedAlias, trimmedInternal);
    if (!internalToAlias.has(trimmedInternal)) internalToAlias.set(trimmedInternal, trimmedAlias);
  }
  const hideInternalIds = options.hideInternalIds === true;
  const queryWireProtocol = options.wireProtocol === 'neutral' ? 'query/v1' as const : 'archimancy.query/v1alpha1' as const;
  const multiplexWireProtocol = options.wireProtocol === 'neutral' ? 'query-multiplex/v1' as const : 'archimancy.query-multiplex/v1alpha1' as const;
  const resolveWireQuery = (requested: string): { readonly internalId: string; readonly wireId: string } | undefined => {
    const aliased = aliasToInternal.get(requested);
    if (aliased) return { internalId: aliased, wireId: requested };
    if (hideInternalIds && internalToAlias.has(requested)) return undefined;
    return { internalId: requested, wireId: requested };
  };
  const projectSnapshot = <TValue>(snapshot: ApplicationQuerySnapshot<TValue>, wireId: string): ApplicationQuerySnapshot<TValue> => ({
    ...snapshot,
    protocol: queryWireProtocol,
    query: wireId,
  });
  const projectEvent = (event: ApplicationQueryEvent, wireId: string): ApplicationQueryEvent => ({
    ...event,
    protocol: queryWireProtocol,
    query: wireId,
  });
  return async (request) => {
    let query: string | undefined;
    let operation: string | undefined;
    try {
      const url = new URL(request.url);
      const getQuery = getRoutes.get(url.pathname), postQuery = postRoutes.get(url.pathname);
      if (getQuery || postQuery) {
        const allowed = [getQuery ? 'GET' : undefined, postQuery ? 'POST' : undefined].filter(Boolean).join(', ');
        if (request.method === 'POST' && postQuery) {
          query = postQuery; operation = 'snapshot';
          const parsed = await readBoundedGatewayJson(request, maxRequestBytes);
          if (!parsed.ok) return jsonResponse({ error: parsed.error }, parsed.error === 'request_too_large' ? 413 : 400);
          return await runApplicationTelemetryBoundary({
            kind: 'query', identity: postQuery, definition: 'snapshot', relationship: 'synchronous',
          }, async () => {
            const startedAt = performance.now();
            const result = (await gateway.snapshot(request, postQuery, parsed.value)).value;
            return compressedJsonResponse(request, result, 200, { 'server-timing': formatQueryServerTiming(postQuery, startedAt) });
          });
        }
        if (request.method !== 'GET' || !getQuery) return jsonResponse({ error: 'method_not_allowed' }, 405, { allow: allowed });
        query = getQuery;
        operation = 'snapshot';
        if (new TextEncoder().encode(url.search).byteLength > maxRequestBytes) return jsonResponse({ error: 'request_too_large' }, 413);
        const parameters = [...url.searchParams];
        // An absent `?input=` is the empty object: the query's input schema
        // decides whether that is acceptable, so a no-input query answers a
        // plain GET and a required field fails validation with a 400.
        let input: unknown = {};
        if (parameters.length > 0) {
          if (parameters.length !== 1 || parameters[0]?.[0] !== 'input') return jsonResponse({ error: 'invalid_request' }, 400);
          try { input = parseUnambiguousGatewayJson(parameters[0][1]); } catch { return jsonResponse({ error: 'invalid_json' }, 400); }
        }
        return await runApplicationTelemetryBoundary({
          kind: 'query', identity: query, definition: 'snapshot', relationship: 'synchronous',
        }, async () => {
          const startedAt = performance.now();
          const result = await gateway.snapshot(request, getQuery, input);
          return compressedJsonResponse(request, result, 200, { 'server-timing': formatQueryServerTiming(getQuery, startedAt) });
        });
      }
      if (request.method !== 'POST') return jsonResponse({ error: 'method_not_allowed' }, 405, { allow: 'POST' });
      if (!url.pathname.startsWith(basePath)) return jsonResponse({ error: 'not_found' }, 404);
      const tail = url.pathname.slice(basePath.length).split('/').filter(Boolean);
      const multiplex = tail.length === 1 && tail[0] === 'multiplex';
      query = tail[0] ? decodeURIComponent(tail[0]) : undefined;
      operation = tail[1];
      if (!multiplex && (!query || (operation !== 'snapshot' && operation !== 'subscribe') || tail.length !== 2)) return jsonResponse({ error: 'not_found' }, 404);
      const parsed = await readBoundedGatewayJson(request, maxRequestBytes);
      if (!parsed.ok) return jsonResponse({ error: parsed.error }, parsed.error === 'request_too_large' ? 413 : 400);
      const body = parsed.value;
      if (multiplex) {
        const subscriptions = validateMultiplexSubscriptions(body, maxMultiplexSubscriptions);
        if (!subscriptions) return jsonResponse({ error: 'invalid_subscriptions' }, 400);
        return multiplexQueryResponse(gateway, request, subscriptions, {
          resolveWireQuery,
          projectEvent,
          multiplexProtocol: multiplexWireProtocol,
        });
      }
      if (!body || typeof body !== 'object' || Array.isArray(body)) return jsonResponse({ error: 'invalid_request' }, 400);
      if (!query) return jsonResponse({ error: 'not_found' }, 404);
      let resolvedQuery = resolveWireQuery(query);
      if (
        !resolvedQuery
        && hideInternalIds
        && internalToAlias.has(query)
        && operation === 'snapshot'
        && 'input' in body
        && options.allowInternalIdRequest
        && await options.allowInternalIdRequest(request, query, body.input)
      ) {
        resolvedQuery = { internalId: query, wireId: query };
      }
      if (!resolvedQuery) return jsonResponse({ error: 'not_found' }, 404);
      if (!('input' in body)) return jsonResponse({ error: 'missing_input' }, 400);
      if (operation === 'snapshot') {
        const snapshotQuery = resolvedQuery.internalId;
        const wireQuery = resolvedQuery.wireId;
        return await runApplicationTelemetryBoundary({
          kind: 'query', identity: snapshotQuery, definition: 'snapshot', relationship: 'synchronous',
        }, async () => {
          const startedAt = performance.now();
          const result = projectSnapshot(await gateway.snapshot(request, snapshotQuery, body.input), wireQuery);
          return compressedJsonResponse(request, result, 200, { 'server-timing': formatQueryServerTiming(snapshotQuery, startedAt) });
        });
      }
      const cursor = Reflect.get(body, 'cursor');
      if (typeof cursor !== 'string') return jsonResponse({ error: 'missing_cursor' }, 400);
      const subscribeQuery = resolvedQuery.internalId;
      const subscribeWireQuery = resolvedQuery.wireId;
      const iterator = gateway.subscribe(request, subscribeQuery, body.input, cursor, { signal: request.signal })[Symbol.asyncIterator]();
      const encoder = new TextEncoder();
      const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
          try {
            await runApplicationTelemetryBoundary({
              kind: 'query', identity: subscribeQuery, definition: 'subscribe', relationship: 'synchronous',
            }, async () => {
              while (true) {
                const next = await iterator.next();
                if (next.done) break;
                const projected = projectEvent(next.value, subscribeWireQuery);
                controller.enqueue(encoder.encode(`event: ${projected.kind}\ndata: ${JSON.stringify(projected)}\n\n`));
              }
            });
            controller.close();
          } catch (error) {
            controller.error(normalizeApplicationQueryError(error));
          }
        },
        async cancel() {
          await Promise.allSettled([iterator.return?.()]);
        },
      });
      return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store, no-transform', connection: 'keep-alive', 'x-content-type-options': 'nosniff' } });
    } catch (error) {
      const authenticationRejected = isTrustedQueryAuthenticationRejection(error);
      const normalizedError = normalizeApplicationQueryError(error);
      const response = applicationQueryHttpErrorResponse(authenticationRejected, normalizedError);
      invokeApplicationObserver(options.onError, normalizedError, {
        ...(query ? { query } : {}),
        ...(operation === 'snapshot' || operation === 'subscribe' ? { operation } : {}),
      });
      return response;
    }
  };
}

function applicationQueryHttpErrorResponse(authenticationRejected: boolean, error: Error): Response {
  if (authenticationRejected) return jsonResponse({ error: 'authentication_failed' }, 401);
  if (isApplicationError(error, ApplicationQueryAuthorizationError)) return jsonResponse({ error: 'forbidden' }, 403);
  if (isApplicationError(error, ApplicationQuerySubscriptionLimitError)) return jsonResponse({ error: 'subscription_limit' }, 429, { 'retry-after': '5' });
  if (isApplicationError(error, ApplicationQueryBudgetExceededError)) {
    const exceeded = applicationQueryBudgetExceededResponse(error);
    return jsonResponse(exceeded.body, exceeded.status, exceeded.headers);
  }
  if (isRelationalQueryCallerAbortedError(error)) {
    return jsonResponse({ error: 'client_closed_request' }, 499);
  }
  if (isProjectionUnavailableError(error)) {
    return jsonResponse({ error: 'projection_unavailable' }, 503, { 'retry-after': '5' });
  }
  const declared = applicationRequestErrorResponse(error);
  if (declared) return jsonResponse(applicationRequestErrorBody(declared), declared.status, { [applicationRequestErrorHeaderName]: 'declared' });
  const message = safeApplicationErrorMessage(error);
  if (/Unknown application query/.test(message)) return jsonResponse({ error: 'not_found' }, 404);
  if (/validation failed|requires trusted context|identity provider returned/.test(message)) return jsonResponse({ error: 'invalid_request' }, 400);
  return jsonResponse({ error: 'internal_error' }, 500);
}

function validateMultiplexSubscriptions(value: unknown, maximum: number): readonly ApplicationQueryMultiplexSubscription[] | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const raw = Reflect.get(value, 'subscriptions');
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > maximum) return undefined;
  const ids = new Set<string>();
  const subscriptions: ApplicationQueryMultiplexSubscription[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return undefined;
    const id = Reflect.get(item, 'id');
    const query = Reflect.get(item, 'query');
    const cursor = Reflect.get(item, 'cursor');
    if (typeof id !== 'string' || id.length < 1 || id.length > 128 || ids.has(id)) return undefined;
    if (typeof query !== 'string' || query.length < 1 || query.length > 512) return undefined;
    if (typeof cursor !== 'string' || cursor.length < 1 || cursor.length > 16 * 1024) return undefined;
    if (!Reflect.has(item, 'input')) return undefined;
    ids.add(id);
    subscriptions.push({ id, query, cursor, input: Reflect.get(item, 'input') });
  }
  return subscriptions;
}

function multiplexQueryResponse(
  gateway: ApplicationQueryGateway<Request>,
  request: Request,
  subscriptions: readonly ApplicationQueryMultiplexSubscription[],
  wire: {
    readonly resolveWireQuery: (requested: string) => { readonly internalId: string; readonly wireId: string } | undefined;
    readonly projectEvent: (event: ApplicationQueryEvent, wireId: string) => ApplicationQueryEvent;
    readonly multiplexProtocol: 'archimancy.query-multiplex/v1alpha1' | 'query-multiplex/v1';
  },
): Response {
  const abort = new AbortController();
  const abortFromRequest = () => abort.abort();
  request.signal.addEventListener('abort', abortFromRequest, { once: true });
  if (request.signal.aborted) abortFromRequest();
  const iterators = subscriptions.map((subscription) => {
    const resolved = wire.resolveWireQuery(subscription.query);
    if (!resolved) {
      return {
        subscription,
        wireId: subscription.query,
        internalId: subscription.query,
        missing: true as const,
        iterator: undefined,
      };
    }
    return {
      subscription,
      wireId: resolved.wireId,
      internalId: resolved.internalId,
      missing: false as const,
      iterator: gateway.subscribe(request, resolved.internalId, subscription.input, subscription.cursor, { signal: abort.signal })[Symbol.asyncIterator](),
    };
  });
  const encoder = new TextEncoder();
  let closed = false;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const enqueue = (frame: ApplicationQueryMultiplexFrame) => {
        if (!closed && !abort.signal.aborted) controller.enqueue(encoder.encode(`data: ${JSON.stringify(frame)}\n\n`));
      };
      const pumps = iterators.map(async ({ subscription, wireId, internalId, missing, iterator }) => {
        if (missing || !iterator) {
          if (!abort.signal.aborted) {
            enqueue({ protocol: wire.multiplexProtocol, kind: 'error', subscriptionId: subscription.id, error: 'not_found' });
          }
          return;
        }
        try {
          await runApplicationTelemetryBoundary({
            kind: 'query', identity: internalId, definition: 'subscribe', relationship: 'synchronous',
          }, async () => {
            while (!abort.signal.aborted) {
              const next = await iterator.next();
              if (next.done) break;
              enqueue({
                protocol: wire.multiplexProtocol,
                kind: 'event',
                subscriptionId: subscription.id,
                event: wire.projectEvent(next.value, wireId),
              });
            }
          });
        } catch (error) {
          if (!abort.signal.aborted) enqueue(multiplexErrorFrame(subscription.id, error, wire.multiplexProtocol));
        } finally {
          try {
            await iterator.return?.();
          } catch {
            // Iterator cleanup must not replace the primary stream error or
            // create an unhandled rejection during sibling cancellation.
          }
        }
      });
      void Promise.all(pumps).then(() => {
        if (closed) return;
        closed = true;
        request.signal.removeEventListener('abort', abortFromRequest);
        controller.close();
      }).catch((error: unknown) => {
        if (closed) return;
        closed = true;
        request.signal.removeEventListener('abort', abortFromRequest);
        controller.error(normalizeApplicationQueryError(error));
      });
    },
    async cancel() {
      if (closed) return;
      closed = true;
      request.signal.removeEventListener('abort', abortFromRequest);
      abort.abort();
      await Promise.allSettled(iterators.map(({ iterator }) => iterator?.return?.()));
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store, no-transform', connection: 'keep-alive', 'x-content-type-options': 'nosniff' },
  });
}

function multiplexErrorFrame(
  subscriptionId: string,
  error: unknown,
  protocol: 'archimancy.query-multiplex/v1alpha1' | 'query-multiplex/v1' = 'archimancy.query-multiplex/v1alpha1',
): ApplicationQueryMultiplexErrorFrame {
  const normalizedError = normalizeApplicationQueryError(error);
  if (isApplicationError(normalizedError, ApplicationQueryAuthorizationError)) return { protocol, kind: 'error', subscriptionId, error: 'forbidden' };
  if (isApplicationError(normalizedError, ApplicationQuerySubscriptionLimitError)) return { protocol, kind: 'error', subscriptionId, error: 'subscription_limit', retryAfterSeconds: 5 };
  if (isProjectionUnavailableError(normalizedError)) return { protocol, kind: 'error', subscriptionId, error: 'projection_unavailable', retryAfterSeconds: 5 };
  if (isApplicationError(normalizedError, ApplicationQueryBudgetExceededError)) return { protocol, kind: 'error', subscriptionId, error: 'query_budget_exceeded', retryAfterSeconds: 1 };
  const message = safeApplicationErrorMessage(normalizedError);
  if (/Unknown application query/.test(message)) return { protocol, kind: 'error', subscriptionId, error: 'not_found' };
  if (/validation failed|requires trusted context|identity provider returned/.test(message)) return { protocol, kind: 'error', subscriptionId, error: 'invalid_request' };
  return { protocol, kind: 'error', subscriptionId, error: 'internal_error' };
}

function normalizeApplicationQueryError(value: unknown): Error {
  try {
    if (value instanceof Error) return value;
  } catch {
    // Hostile thrown objects must not prevent the public stream from failing.
  }
  return new Error('Application query operation failed.', { cause: value });
}

function isApplicationError<T extends Error>(value: unknown, type: abstract new (...args: never[]) => T): value is T {
  try {
    return value instanceof type;
  } catch {
    return false;
  }
}

function safeApplicationErrorMessage(value: Error): string {
  try {
    return value.message;
  } catch {
    return '';
  }
}

export interface ApplicationQueryLogErrorDetails {
  readonly errorName?: string;
  readonly pgCode?: string;
  readonly sqlstate?: string;
  readonly pgMessage?: string;
  readonly pgDetail?: string;
  readonly pgHint?: string;
  readonly pgWhere?: string;
  readonly pgConstraint?: string;
  readonly pgTable?: string;
  readonly pgColumn?: string;
  readonly pgRoutine?: string;
  readonly causeName?: string;
  readonly causeCode?: string;
  readonly causeMessage?: string;
  readonly error: string;
}

const PG_SQLSTATE_PATTERN = /^[0-9A-Z]{5}$/u;

function boundedLogString(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const collapsed = value.replace(/\s+/gu, ' ').trim();
  if (!collapsed) return undefined;
  return collapsed.length <= maxLength ? collapsed : `${collapsed.slice(0, maxLength - 3)}...`;
}

function readErrorStringField(target: object, ...keys: readonly string[]): string | undefined {
  for (const key of keys) {
    try {
      const value = Reflect.get(target, key);
      if (typeof value === 'string' && value.trim()) return value;
    } catch {
      // Ignore hostile getters on third-party error objects.
    }
  }
  return undefined;
}

function formatBoundedTopErrorPreview(error: unknown, maxLength = 400): string {
  const raw = error instanceof Error ? safeApplicationErrorMessage(error) : String(error);
  const withoutParams = raw.replace(/\r?\nparams:\s*[\s\S]*$/iu, '');
  return boundedLogString(withoutParams, maxLength) ?? 'Application query operation failed.';
}

/**
 * Formats a query failure for structured server logs so underlying PostgreSQL
 * diagnostics (`pgCode`/`sqlstate`, `pgMessage`, `pgDetail`, `pgHint`, `pgWhere`,
 * `causeMessage`) always appear in dedicated fields BEFORE (and independent of)
 * any bounded SQL preview (for example long Drizzle `Failed query: WITH ...` CTEs).
 */
export function formatApplicationQueryErrorForLog(error: unknown): ApplicationQueryLogErrorDetails {
  const errorName = error && typeof error === 'object' ? readErrorStringField(error, 'name') : undefined;
  let pgCode: string | undefined;
  let pgMessage: string | undefined;
  let pgDetail: string | undefined;
  let pgHint: string | undefined;
  let pgWhere: string | undefined;
  let pgConstraint: string | undefined;
  let pgTable: string | undefined;
  let pgColumn: string | undefined;
  let pgRoutine: string | undefined;
  let causeName: string | undefined;
  let causeCode: string | undefined;
  let causeMessage: string | undefined;

  const seen = new Set<unknown>();
  let current: unknown = error;
  for (let depth = 0; depth < 8 && current && typeof current === 'object' && !seen.has(current); depth += 1) {
    seen.add(current);
    const code = readErrorStringField(current, 'code');
    const detail = readErrorStringField(current, 'detail');
    const hint = readErrorStringField(current, 'hint');
    const where = readErrorStringField(current, 'where');
    const constraint = readErrorStringField(current, 'constraint_name', 'constraint');
    const table = readErrorStringField(current, 'table_name', 'table');
    const column = readErrorStringField(current, 'column_name', 'column');
    const routine = readErrorStringField(current, 'routine');
    const severity = readErrorStringField(current, 'severity_local', 'severity');
    const message = readErrorStringField(current, 'message');

    if (depth === 1) {
      causeName = readErrorStringField(current, 'name');
      causeCode = code;
      causeMessage = boundedLogString(message, 500);
    }

    const looksLikePgError = (code !== undefined && PG_SQLSTATE_PATTERN.test(code))
      || detail !== undefined
      || hint !== undefined
      || where !== undefined
      || constraint !== undefined
      || table !== undefined
      || column !== undefined
      || routine !== undefined
      || severity !== undefined;
    if (looksLikePgError && pgCode === undefined && pgMessage === undefined) {
      pgCode = code;
      pgMessage = boundedLogString(message, 500);
      pgDetail = boundedLogString(detail, 500);
      pgHint = boundedLogString(hint, 300);
      pgWhere = boundedLogString(where, 300);
      pgConstraint = boundedLogString(constraint, 200);
      pgTable = boundedLogString(table, 200);
      pgColumn = boundedLogString(column, 200);
      pgRoutine = boundedLogString(routine, 200);
    }

    try {
      current = Reflect.get(current, 'cause');
    } catch {
      break;
    }
  }

  return {
    ...(errorName ? { errorName } : {}),
    ...(pgCode ? { pgCode, sqlstate: pgCode } : {}),
    ...(pgMessage ? { pgMessage } : {}),
    ...(pgDetail ? { pgDetail } : {}),
    ...(pgHint ? { pgHint } : {}),
    ...(pgWhere ? { pgWhere } : {}),
    ...(pgConstraint ? { pgConstraint } : {}),
    ...(pgTable ? { pgTable } : {}),
    ...(pgColumn ? { pgColumn } : {}),
    ...(pgRoutine ? { pgRoutine } : {}),
    ...(causeName ? { causeName } : {}),
    ...(causeCode ? { causeCode } : {}),
    ...(causeMessage ? { causeMessage } : {}),
    error: formatBoundedTopErrorPreview(error),
  };
}

function isProjectionUnavailableError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  try {
    const code = Reflect.get(error, 'code');
    return code === 'ARCHIMANCY_ONLINE_PROJECTION_UNAVAILABLE'
      || code === 'ARCHIMANCY_ANALYTICAL_PROJECTION_NOT_CONFIGURED';
  } catch {
    return false;
  }
}

async function runQueryPhase<T>(
  queryId: string,
  phase: 'admitPrincipal' | 'authorize' | 'snapshot',
  signal: AbortSignal | undefined,
  run: () => T | Promise<T>,
  operation: 'snapshot' | 'subscribe' | 'invoke' = 'snapshot',
): Promise<T> {
  const startedAt = performance.now();
  let logged = false;
  const log = (event: 'archimancy-query-phase-aborted' | 'archimancy-query-phase-slow') => {
    logged = true;
    console.warn(JSON.stringify({ event, query: queryId, operation, phase, elapsedMs: Math.round(performance.now() - startedAt) }));
  };
  const onAbort = () => { if (!logged) log('archimancy-query-phase-aborted'); };
  if (signal?.aborted) {
    onAbort();
    throw signal.reason instanceof Error
      ? signal.reason
      : new DOMException('The operation was aborted.', 'AbortError');
  }
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    return await (signal ? runWithPostgresQueryCancelSignal(signal, run) : run());
  } catch (error) {
    if (signal?.aborted) onAbort();
    throw error;
  } finally {
    signal?.removeEventListener('abort', onAbort);
    if (!logged && Math.round(performance.now() - startedAt) >= 1_000) log('archimancy-query-phase-slow');
  }
}

async function admittedIdentity<TRequest, TPrincipal extends ApplicationQueryPrincipal>(
  options: ApplicationQueryGatewayOptions<TRequest, TPrincipal>,
  request: TRequest,
  query: ApplicationQueryBinding<unknown, unknown, TPrincipal>,
  input: unknown,
  action: 'snapshot' | 'subscribe',
): Promise<ApplicationGatewayIdentity<TPrincipal>> {
  try {
    const identity = await options.authenticate(request, query, input);
    if (identity === undefined) throw trustedQueryAuthenticationRejection();
    if (!identity || typeof identity !== 'object') throw new Error('Application query identity admission is invalid.');
    if (identity.principal.kind === 'anonymous') {
      if (action !== 'snapshot' || !options.authorizeOperation) throw new ApplicationQueryAuthorizationError(query.id);
      if (query.trustedContext.length > 0 || Object.keys(identity.admittedContext.values).length > 0) {
        throw new ApplicationQueryAuthorizationError(query.id);
      }
      // Anonymous admission has no identity context and cannot enter an execution/delegation envelope.
      return identity;
    }
    const traceparent = request instanceof Request
      ? request.headers.get('traceparent') ?? undefined
      : undefined;
    const tracestate = request instanceof Request
      ? request.headers.get('tracestate') ?? undefined
      : undefined;
    const admission = createApplicationRequestAdmissionContextV1({
      admission: {
        principal: identity.principal,
        // typecast-boundary: the canonical admission constructor validates every
        // value before exposing the normalized context.
        trustedContext: identity.admittedContext.values as Readonly<Record<string, JsonValue>>,
      },
      operation: {
        id: `archimancy://queries/${query.id}/${action}`,
        transport: 'http',
      },
      correlationId: request instanceof Request
        ? request.headers.get('x-request-id')?.trim() || randomUUID()
        : randomUUID(),
      ...(traceparent
        ? { trace: { traceparent, ...(tracestate ? { tracestate } : {}) } }
        : {}),
    });
    for (const context of query.trustedContext) {
      const value = admission.trustedContext.values[context.name];
      if (value === undefined) throw new Error(`Application query ${query.id} requires trusted context ${context.name}, but the identity/application provider did not establish it.`);
      validateTrustedContextValue(context, value);
    }
    await deliverApplicationAdmissionObservationV1(options.observeAdmission, {
      state: 'admitted',
      boundary: 'request',
      admission,
    });
    return {
      ...identity,
      // typecast-boundary: validation above preserves the caller's principal
      // subtype while normalizing it through the canonical admission contract.
      principal: admission.principal as TPrincipal,
      admittedContext: {
        ...identity.admittedContext,
        values: admission.trustedContext.values,
      },
      admission: applicationAdmissionInvocationView(admission),
    };
  } catch (error) {
    await deliverApplicationAdmissionObservationV1(options.observeAdmission, {
      state: 'rejected',
      boundary: 'request',
      transport: 'http',
      rejectionCode: applicationAdmissionRejectionCodeV1(error),
    });
    throw error;
  }
}

function requiredQuery<TPrincipal extends ApplicationQueryPrincipal>(queries: ReadonlyMap<string, ApplicationQueryBinding<unknown, unknown, TPrincipal>>, id: string): ApplicationQueryBinding<unknown, unknown, TPrincipal> {
  const query = queries.get(id);
  if (!query) throw new Error(`Unknown application query ${id}.`);
  return query;
}

function enforceResultBudget(query: ApplicationQueryBinding, value: unknown, operation: 'snapshot' | 'invoke'): void {
  if (Array.isArray(value) && value.length > query.budgets.maxRows) throw new ApplicationQueryBudgetExceededError(query.id, operation, query.budgets.maxRows, 'maxRows', value.length);
  const bytes = new TextEncoder().encode(JSON.stringify(value)).byteLength;
  if (bytes > query.budgets.maxResultBytes) throw new ApplicationQueryBudgetExceededError(query.id, operation, query.budgets.maxResultBytes, 'maxResultBytes', bytes);
}

function queryModelNames(query: ApplicationQueryBinding): Set<string> {
  const names = new Set<string>();
  for (const dependency of query.reads) {
    const source = Reflect.get(dependency, 'source');
    const target = Reflect.get(dependency, 'target');
    if (typeof source === 'string') names.add(source);
    if (typeof target === 'string') names.add(target);
    const facet = Reflect.get(dependency, '$model');
    const name = facet && typeof facet === 'object' ? Reflect.get(facet, 'name') : undefined;
    if (typeof name === 'string') names.add(name);
  }
  return names;
}

async function decodeCursor(
  codec: RollingSignedEnvelopeCodec<CursorPayload>,
  secret: string,
  cursor: string,
  expected: {
  readonly query: string;
  readonly inputKey: string;
  readonly contextDigest: string;
  readonly authorizationVersion: string;
  readonly now: number;
  readonly receipt?: ApplicationAuthorizationReceipt;
  },
): Promise<CursorPayload> {
  let payload: CursorPayload;
  try {
    payload = await codec.verify(cursor);
  } catch {
    throw new CursorValidationError('cursorInvalid');
  }
  if (payload.query !== expected.query) throw new CursorValidationError('queryVersionChanged');
  const expectedInputBinding = cursorBinding(secret, 'input', expected.inputKey);
  const inputMatches = (payload.inputBinding !== undefined || payload.inputKey !== undefined)
    && (payload.inputBinding === undefined || payload.inputBinding === expectedInputBinding)
    && (payload.inputKey === undefined || payload.inputKey === expected.inputKey);
  if (!inputMatches) throw new CursorValidationError('cursorInvalid');
  if (payload.contextBinding !== cursorBinding(secret, 'context', expected.contextDigest)) throw new CursorValidationError('contextChanged');
  if (payload.authorizationBinding !== cursorBinding(secret, 'authorization', expected.authorizationVersion)) throw new CursorValidationError('authorizationChanged');
  if (expected.receipt) {
    const fields = receiptCursorFields(secret, expected.receipt);
    if (payload.version !== 3
      || payload.applicationBinding !== fields.applicationBinding
      || payload.principalBinding !== fields.principalBinding
      || payload.operationId !== fields.operationId
      || payload.operationVersion !== fields.operationVersion
      || payload.catalogRevision !== fields.catalogRevision
      || payload.authorityRevision !== fields.authorityRevision) {
      throw new CursorValidationError('authorizationChanged');
    }
  } else if (payload.version === 3) {
    throw new CursorValidationError('authorizationChanged');
  }
  if (payload.expiresAt < expected.now) throw new CursorValidationError('cursorExpired');
  return payload;
}

function validateCursorPayload(value: JsonValue): CursorPayload {
  if (!isJsonObject(value)) {
    throw new TypeError('Query cursor payload is invalid.');
  }
  const hasInputBinding = value.inputBinding !== undefined;
  const hasLegacyInputKey = value.inputKey !== undefined;
  if (
    (value.version !== 2 && value.version !== 3)
    || typeof value.query !== 'string'
    || (!hasInputBinding && !hasLegacyInputKey)
    || (hasInputBinding && !opaqueCursorField(value.inputBinding))
    || (hasLegacyInputKey && typeof value.inputKey !== 'string')
    || !Number.isSafeInteger(value.position)
    || Number(value.position) < 0
    || !opaqueCursorField(value.contextBinding)
    || !opaqueCursorField(value.authorizationBinding)
    || !Number.isSafeInteger(value.expiresAt)
    || Number(value.expiresAt) < 0
  ) {
    throw new TypeError('Query cursor contract is invalid.');
  }
  if (value.providerRevision !== undefined && (
    typeof value.providerRevision !== 'string'
    || value.providerRevision.length < 1
    || value.providerRevision.length > 512
  )) {
    throw new TypeError('Query cursor provider revision is invalid.');
  }
  const optionalStrings = [
    'applicationBinding',
    'principalBinding',
    'operationId',
    'operationVersion',
    'catalogRevision',
    'authorityRevision',
    'receiptId',
  ] as const;
  for (const field of optionalStrings) {
    if (value[field] !== undefined && typeof value[field] !== 'string') {
      throw new TypeError(`Query cursor ${field} is invalid.`);
    }
  }
  return value as unknown as CursorPayload;
}

function isJsonObject(value: JsonValue): value is Readonly<Record<string, JsonValue>> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

async function authorizeQueryOperation<TRequest, TPrincipal extends ApplicationQueryPrincipal>(
  options: ApplicationQueryGatewayOptions<TRequest, TPrincipal>,
  boundary: 'admission' | 'subscription-resume',
  query: ApplicationQueryBinding<unknown, unknown, TPrincipal>,
  input: unknown,
  identity: ApplicationGatewayIdentity<TPrincipal>,
  transport?: 'mcp',
): Promise<ApplicationAuthorizationReceipt | undefined> {
  if (!options.authorizeOperation) return undefined;
  const inputDigest = applicationOperationInputDigest(input);
  const trustedContextDigest = applicationAdmittedContextDigest(identity.admittedContext);
  const result = await options.authorizeOperation({
    boundary,
    query,
    input,
    identity,
    inputDigest,
    trustedContextDigest,
    ...(transport ? { transport } : {}),
  });
  if (!result) throw new ApplicationQueryAuthorizationError(query.id);
  const diagnostics = validateApplicationAuthorizationReceipt(result, { anonymousQuery: true });
  if (diagnostics.length > 0
    || result.principal.id !== identity.principal.id
    || result.principal.kind !== identity.principal.kind
    || (identity.principal.kind === 'anonymous'
      && (!('queryOperationId' in identity.principal) || result.operationId !== identity.principal.queryOperationId))
    || result.inputDigest !== inputDigest
    || result.trustedContextDigest !== trustedContextDigest) {
    throw new Error(`Application query ${query.id} authority returned an invalid receipt: ${diagnostics.map((diagnostic) => diagnostic.message).join(' ')}`);
  }
  return result;
}

function receiptCursorFields(secret: string, receipt: ApplicationAuthorizationReceipt): Pick<
  CursorPayload,
  'applicationBinding' | 'principalBinding' | 'operationId' | 'operationVersion' | 'catalogRevision' | 'authorityRevision' | 'receiptId'
> {
  return {
    applicationBinding: cursorBinding(secret, 'application', receipt.application),
    principalBinding: cursorBinding(secret, 'principal', receipt.principal.id),
    operationId: receipt.operationId,
    operationVersion: receipt.operationVersion,
    catalogRevision: receipt.catalogRevision,
    authorityRevision: receipt.authorityRevision,
    receiptId: receipt.id,
  };
}

function sameReceiptRevision(
  admitted: ApplicationAuthorizationReceipt | undefined,
  current: ApplicationAuthorizationReceipt | undefined,
): boolean {
  if (!admitted || !current) return admitted === current;
  return admitted.operationId === current.operationId
    && admitted.application === current.application
    && admitted.operationVersion === current.operationVersion
    && admitted.catalogRevision === current.catalogRevision
    && admitted.authorityRevision === current.authorityRevision
    && admitted.principal.id === current.principal.id;
}

function cursorBinding(secret: string, domain: 'application' | 'authorization' | 'context' | 'input' | 'principal', value: string): string {
  return nodeKeyedDigestBase64Url({
    key: secret,
    purpose: `archimancy.query-cursor.${domain}`,
    value,
  });
}
function opaqueCursorField(value: unknown): value is string { return typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value); }

class CursorValidationError extends Error {
  constructor(readonly reason: Extract<ApplicationQueryEvent, { kind: 'reset' }>['reason']) { super(reason); }
}

function resetEvent(query: string, reason: Extract<ApplicationQueryEvent, { kind: 'reset' }>['reason'], now: Date): ApplicationQueryEvent {
  return { kind: 'reset', protocol: 'archimancy.query/v1alpha1', id: `${query}:reset:${now.getTime()}`, query, reason };
}

function isPostgresStatementTimeoutError(error: unknown): boolean {
  const seen = new Set<unknown>();
  let current: unknown = error;
  for (let depth = 0; depth < 6 && current && typeof current === 'object' && !seen.has(current); depth += 1) {
    seen.add(current);
    const code = Reflect.get(current, 'code') ?? Reflect.get(current, 'sqlState');
    if (code === '57014' || code === '25P04') return true;
    current = Reflect.get(current, 'cause');
  }
  return false;
}

function isAbortErrorName(error: unknown): boolean {
  const seen = new Set<unknown>();
  let current: unknown = error;
  for (let depth = 0; depth < 6 && current && typeof current === 'object' && !seen.has(current); depth += 1) {
    seen.add(current);
    if (Reflect.get(current, 'name') === 'AbortError') return true;
    current = Reflect.get(current, 'cause');
  }
  return false;
}

async function withTimeout<TValue>(
  run: (signal: AbortSignal) => Promise<TValue>,
  timeoutMs: number,
  refusal: () => Error,
  externalSignal?: AbortSignal,
): Promise<TValue> {
  const budgetController = new AbortController();
  const signal = externalSignal
    ? AbortSignal.any([budgetController.signal, externalSignal])
    : budgetController.signal;
  const deadlineMs = Date.now() + timeoutMs;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const promise = runWithRelationalQueryAbortSignal(
    signal,
    () => run(signal),
    deadlineMs,
    {
      budgetSignal: budgetController.signal,
      ...(externalSignal ? { callerSignal: externalSignal } : {}),
    },
  );
  // Prevent an unhandled rejection if the JS timer wins the race right before PostgreSQL cancels with 57014/25P04.
  void promise.catch(() => undefined);
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timeout = setTimeout(() => {
          const error = refusal();
          budgetController.abort(error);
          reject(error);
        }, timeoutMs);
      }),
    ]);
  } catch (error) {
    if (budgetController.signal.aborted) throw refusal();
    if (Date.now() >= deadlineMs && !isRelationalQueryCallerAbortedError(error)) throw refusal();
    if (externalSignal?.aborted) {
      if (isRelationalQueryCallerAbortedError(error)) throw error;
      if (isPostgresStatementTimeoutError(error) || isAbortErrorName(error)) {
        throw createRelationalQueryCallerAbortedError(externalSignal);
      }
      throw error;
    }
    if (isPostgresStatementTimeoutError(error)) throw refusal();
    throw error;
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

async function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return;
  await new Promise<void>((resolve) => {
    const timeout = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => { clearTimeout(timeout); resolve(); }, { once: true });
  });
}

const QUERY_COMPRESSION_THRESHOLD_BYTES = 1_024;

function formatQueryServerTiming(_queryId: string, startedAt: number): string {
  const durationMs = Math.max(0, performance.now() - startedAt).toFixed(1);
  return `query;dur=${durationMs}`;
}

function acceptsEncoding(header: string | null, token: 'br' | 'gzip'): boolean {
  if (!header) return false;
  for (const part of header.split(',')) {
    const [rawName, ...params] = part.trim().toLowerCase().split(';');
    if (rawName?.trim() !== token) continue;
    const qParam = params.map((item) => item.trim()).find((item) => item.startsWith('q='));
    if (qParam) {
      const quality = Number(qParam.slice(2));
      if (!Number.isFinite(quality) || quality <= 0) return false;
    }
    return true;
  }
  return false;
}

function compressedJsonResponse(request: Request, value: unknown, status: number, extraHeaders: Readonly<Record<string, string>> = {}): Response {
  const serialized = JSON.stringify(value);
  const baseHeaders: Record<string, string> = {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    ...extraHeaders,
  };
  if (status === 200 && serialized.length >= QUERY_COMPRESSION_THRESHOLD_BYTES) {
    const acceptEncoding = request.headers.get('accept-encoding');
    if (acceptsEncoding(acceptEncoding, 'br')) {
      const raw = Buffer.from(serialized, 'utf8');
      if (raw.byteLength >= QUERY_COMPRESSION_THRESHOLD_BYTES) {
        const compressed = brotliCompressSync(raw, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 4 } });
        if (compressed.byteLength < raw.byteLength) {
          return new Response(compressed, { status, headers: { ...baseHeaders, 'content-encoding': 'br', vary: 'Accept-Encoding' } });
        }
      }
    } else if (acceptsEncoding(acceptEncoding, 'gzip')) {
      const raw = Buffer.from(serialized, 'utf8');
      if (raw.byteLength >= QUERY_COMPRESSION_THRESHOLD_BYTES) {
        const compressed = gzipSync(raw, { level: 6 });
        if (compressed.byteLength < raw.byteLength) {
          return new Response(compressed, { status, headers: { ...baseHeaders, 'content-encoding': 'gzip', vary: 'Accept-Encoding' } });
        }
      }
    }
  }
  return new Response(serialized, { status, headers: baseHeaders });
}

function jsonResponse(value: unknown, status: number, extraHeaders: Readonly<Record<string, string>> = {}): Response {
  return new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...extraHeaders } });
}
