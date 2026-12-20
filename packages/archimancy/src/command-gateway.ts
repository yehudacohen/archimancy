// typecast-file-boundary: Authenticated command requests and durable progress envelopes are validated at this transport boundary before typed execution.

import type { ApplicationCommandProgress, ApplicationCommandSubmission } from '@archimancy/client';
import type { ApplicationPrincipal as ApplicationQueryPrincipal } from '@archimancy/core';
import { type ApplicationAdmissionContextV1, type ApplicationAdmissionInvocationContextV1, type ApplicationAuthorizationReceipt, type ApplicationOperationTransport, type ApplicationPrincipal, type ApplicationRequestAdmission, applicationAdmissionInvocationView, type ApplicationRequestError, applicationRequestErrorBody, applicationRequestErrorFromResponse, applicationRequestErrorHeaderName, applicationRequestErrorResponse, canonicalJsonV1Value, createApplicationRequestAdmissionContextV1, type JsonObject, type JsonValue, validateApplicationAuthorizationReceipt } from '@archimancy/core';
import {
  type ApplicationAdmissionObserverV1,
  applicationAdmissionRejectionCodeV1,
  deliverApplicationAdmissionObservationV1,
} from '@archimancy/core/admission';
import type { ApplicationInternalOperationInvocation } from '@archimancy/operations';
import { nodeKeyedDigestBase64Url } from '@archimancy/runtime/node-integrity';
import { createRollingSignedEnvelopeCodec, type RollingSignedEnvelopeCodec, signedEnvelopeUtf8Key, staticSignedEnvelopeKeyProvider } from '@archimancy/runtime/signed-envelope';
import { normalizeSchema } from '@archimancy/sdk/schema-runtime';
import { applicationAdmissionHttpRejection } from './admission-http.js';
import {
  type ApplicationAnonymousIntakeLimiter,
  ApplicationAnonymousIntakeRefusal,
  applicationAnonymousIntakeMaximumRequestBytes,
  assertAnonymousIntakeKey,
  assertAnonymousIntakeTransport,
  createApplicationAnonymousIntakeLimiter,
} from './anonymous-intake-admission.js';
import { applicationOperationInputDigest } from './application-operation-runtime.js';
import type { ApplicationGatewayAdmission } from './application-reactive.js';
import { createApplicationSchemaValidationFailure } from './application-schema-validation-failure.js';
import { captureApplicationTelemetryContext, observeApplicationRuntimeIntegrityEnvelope } from './application-telemetry-runtime.js';
import { ApplicationCommandAdmissionConflictError, admitDurableCommand, sameDurableCommandAuthorizationEvidence } from './command-authorization-admission.js';
import { type ApplicationCommandIntent, ApplicationCommandIntentScopeConflictError, validateCommandIntentScope } from './command-intent-admission.js';
import { applicationRequestContextValues } from './command-principal.js';
import { applicationCommandScope, canonicalApplicationCommandKey } from './command-runtime-contract.js';
import type { ApplicationEventLogPublisher } from './event-log-runtime.js';
import { ApplicationDatabaseRefusedError, isApplicationDatabaseRefusal } from './postgres-error-classification.js';
import { assertGatewayJsonBudget, readBoundedGatewayJsonObject } from './gateway-json.js';
import type { ApplicationPostgresSql } from './postgres-runtime-contract.js';
import { createApplicationPostgresSql } from './postgres-runtime-loader.js';
import { applicationAdmittedContextDigest, applicationRelationalChangeScopes } from './relational-runtime.js';

export interface ApplicationGatewayCommandRuntimeContract {
  readonly id: string;
  readonly application?: string;
  readonly bindingId: string;
  readonly model: string;
  /** Canonical operation-catalog identity emitted by the v0.7 compiler. */
  readonly operationId?: string;
  readonly operationVersion?: string;
  readonly inputSchema: JsonObject;
  /** Optional closed JSON schema of the durable receipt/output returned on command success. */
  readonly outputSchema?: JsonObject;
  readonly databaseUrl: string;
  readonly sql?: ApplicationPostgresSql;
  readonly key: (input: object, context: {
    readonly principal: ApplicationQueryPrincipal;
    readonly authorizationVersion: string;
    readonly trustedContext: Readonly<Record<string, JsonValue>>;
  }, messageId?: string) => unknown;
  readonly idempotencyKey?: (input: object) => string;
  /**
   * Append-only model create declared `.public({ anonymous: true })`: a
   * caller with no credential is admitted through `anonymous` below.
   */
  readonly anonymous?: true;
}

export interface ApplicationCommandGatewayOptions<TPrincipal extends ApplicationQueryPrincipal = ApplicationQueryPrincipal> {
  readonly commands: readonly ApplicationGatewayCommandRuntimeContract[];
  /** Returns undefined for a framework-recognized missing credential. Thrown provider errors remain internal failures. */
  readonly authenticate: (request: Request) => ApplicationGatewayAdmission | undefined | Promise<ApplicationGatewayAdmission | undefined>;
  /** Narrows an authenticated canonical principal to this audience and trusted context. */
  readonly admitPrincipal?: (request: {
    readonly admission: ApplicationGatewayAdmission;
    readonly command: ApplicationGatewayCommandRuntimeContract;
    readonly trustedContextDigest: string;
  }) => ApplicationPrincipal | Promise<ApplicationPrincipal>;
  /** @deprecated Compatibility callback. Prefer authorizeOperation so the durable envelope receives a canonical receipt. */
  readonly authorize?: (request: {
    readonly principal: TPrincipal;
    readonly authorizationVersion: string;
    readonly trustedContext: Readonly<Record<string, JsonValue>>;
    readonly command: string;
    readonly input: unknown;
  }) => boolean | Promise<boolean>;
  readonly authorizeOperation?: (request: {
    readonly admission: ApplicationAdmissionInvocationContextV1;
    readonly principal: ApplicationPrincipal;
    readonly authorizationVersion: string;
    readonly trustedContext: Readonly<Record<string, JsonValue>>;
    readonly command: ApplicationGatewayCommandRuntimeContract;
    readonly input: object;
    readonly commandId: string;
    readonly idempotencyKey: string;
    readonly targetKey: string;
    readonly targetDigest: string;
    readonly trustedContextDigest: string;
    readonly inputDigest: string;
  }) => Promise<
    | { readonly allowed: true; readonly receipt: ApplicationAuthorizationReceipt }
    | { readonly allowed: false; readonly code: string; readonly message: string }
  >;
  readonly revalidateOperation?: (request: {
    readonly receipt: ApplicationAuthorizationReceipt;
    readonly boundary: 'result-read';
    readonly principal: ApplicationPrincipal;
    readonly command: ApplicationGatewayCommandRuntimeContract;
    readonly trustedContextDigest: string;
  }) => Promise<
    | { readonly allowed: true }
    | { readonly allowed: false; readonly code: string; readonly message: string }
  >;
  /** Compensates a catalog pin when the admitted envelope was never published. */
  readonly releaseOperation?: (request: {
    readonly receipt: ApplicationAuthorizationReceipt;
    readonly commandId: string;
  }) => Promise<void>;
  readonly cursorSecret: string;
  /**
   * Application-wide key used only to derive admitted-context and relational
   * change-scope digests. It must be shared by every reader and writer for the
   * same database authority; cursorSecret remains gateway-local.
   */
  readonly contextSecret?: string;
  readonly eventLogPublisher: Pick<ApplicationEventLogPublisher, 'publish' | 'drain'> & Partial<Pick<ApplicationEventLogPublisher, 'verify'>>;
  readonly cursorTtlSeconds?: number;
  readonly maxRequestBytes?: number;
  /** Default synchronous wait window (ms) for `/execute` before returning `202 pending`. Defaults to 10_000. */
  readonly defaultExecuteWaitMs?: number;
  /** Maximum server-enforced synchronous wait window (ms) for `/execute`. Defaults to 30_000. */
  readonly maxExecuteWaitMs?: number;
  /** Polling interval (ms) while `/execute` awaits `archimancy_command_results`. Defaults to 25. */
  readonly executePollIntervalMs?: number;
  readonly now?: () => Date;
  /** Framework-owned bounded evidence sink; failures never alter the command result. */
  readonly observeAdmission?: ApplicationAdmissionObserverV1;
  /**
   * Anonymous intake for commands registered with `anonymous: true`. Only a
   * request with no credential at all (`credentialAbsent`) is admitted, after
   * the same-origin transport, key and rate-limit checks; a rejected
   * credential stays 401. `authorizeOperation` receives the anonymous
   * principal and must answer with a canonical anonymous intake receipt.
   */
  readonly anonymous?: {
    readonly credentialAbsent: (request: Request) => boolean | Promise<boolean>;
    readonly admit: (request: {
      readonly command: ApplicationGatewayCommandRuntimeContract;
      readonly trustedContextDigest: string;
    }) => Promise<ApplicationPrincipal>;
    readonly limiter?: ApplicationAnonymousIntakeLimiter;
  };
}

export interface ApplicationCommandGateway {
  handle(request: Request): Promise<Response | undefined>;
  /**
   * Executes an already admitted and signed internal transport invocation.
   * The command is still published to its existing durable processor; this
   * method waits only until the signed invocation deadline for its typed result.
   */
  invoke(input: {
    readonly operationId: string;
    readonly input: JsonValue;
    readonly invocation: ApplicationInternalOperationInvocation;
    readonly signal?: AbortSignal;
  }): Promise<JsonValue>;
  /** Verifies the EventLog (unless `includeEventLog: false`) and every durable-result database before readiness is advertised. */
  ready(options?: { readonly includeEventLog?: boolean }): Promise<void>;
  close(): Promise<void>;
}

interface ProgressCursor {
  readonly version: 2 | 3;
  readonly command: string;
  readonly commandId: string;
  readonly correlationId: string;
  /** Opaque lookup key; it is already a one-way digest of command and admitted-context scope. */
  readonly durableScope: string;
  readonly principalBinding: string;
  readonly authorizationBinding: string;
  readonly contextBinding: string;
  readonly receiptBinding?: string;
  readonly operationId?: string;
  readonly operationVersion?: string;
  readonly catalogRevision?: string;
  readonly authorityRevision?: string;
  readonly expiresAt: number;
}

/** Authenticated HTTP command admission plus durable PostgreSQL result observation. */
// typecast-boundary: authenticated JSON is validated before generic command callbacks and PostgreSQL rows cross typed protocol boundaries.
export function createApplicationCommandGateway<TPrincipal extends ApplicationQueryPrincipal = ApplicationQueryPrincipal>(options: ApplicationCommandGatewayOptions<TPrincipal>): ApplicationCommandGateway {
  return createApplicationCommandGatewayWithSql(options, createApplicationPostgresSql);
}

/** Generated runtime entry with a compiler-selected owner for SQL connections. */
export function createApplicationCommandGatewayWithSql<TPrincipal extends ApplicationQueryPrincipal>(
  options: ApplicationCommandGatewayOptions<TPrincipal>,
  /** Leases the process's shared pool for a database URL; the gateway ends each lease on close. */
  connect: (url: string) => ApplicationPostgresSql | Promise<ApplicationPostgresSql>,
): ApplicationCommandGateway {
  if (options.cursorSecret.length < 32) throw new Error('Application command gateway cursorSecret must contain at least 32 characters.');
  const contextSecret = options.contextSecret ?? options.cursorSecret;
  if (contextSecret.length < 32) throw new Error('Application command gateway contextSecret must contain at least 32 characters.');
  if (!options.authorize && !options.authorizeOperation) {
    throw new Error('Application command gateway requires authorizeOperation or the deprecated authorize callback.');
  }
  if (options.authorizeOperation && !options.revalidateOperation) {
    throw new Error('Application command gateway canonical operation authority requires revalidateOperation for durable result reads.');
  }
  const commands = new Map(options.commands.map((command) => [command.id, command]));
  if (commands.size !== options.commands.length) throw new Error('Application command gateway command registrations must be unique.');
  if (options.commands.some(command => command.anonymous) && (!options.anonymous || !options.authorizeOperation || !options.revalidateOperation)) {
    throw new Error('Application command gateway anonymous intake requires anonymous admission and canonical operation authority.');
  }
  const anonymousLimiter = options.anonymous?.limiter ?? createApplicationAnonymousIntakeLimiter();
  const publisher = options.eventLogPublisher;
  const databases = new Map<string, Promise<ApplicationPostgresSql>>();
  const database = (url: string): Promise<ApplicationPostgresSql> => {
    const existing = databases.get(url);
    if (existing) return existing;
    const sql = Promise.resolve().then(() => connect(url));
    databases.set(url, sql);
    return sql;
  };
  const now = options.now ?? (() => new Date());
  const cursorTtlSeconds = options.cursorTtlSeconds ?? 15 * 60;
  const maxRequestBytes = options.maxRequestBytes ?? 1024 * 1024;
  const defaultExecuteWaitMs = options.defaultExecuteWaitMs ?? 10_000;
  const maxExecuteWaitMs = options.maxExecuteWaitMs ?? 30_000;
  const executePollIntervalMs = options.executePollIntervalMs ?? 25;
  assertGatewayJsonBudget(maxRequestBytes);
  if (cursorTtlSeconds < 30 || cursorTtlSeconds > 24 * 60 * 60) {
    throw new Error('Application command gateway cursor lifetime must be between 30 seconds and 24 hours.');
  }
  if (!Number.isSafeInteger(defaultExecuteWaitMs) || defaultExecuteWaitMs < 0 || defaultExecuteWaitMs > 60_000) {
    throw new Error('Application command gateway defaultExecuteWaitMs must be an integer between 0 and 60000.');
  }
  if (!Number.isSafeInteger(maxExecuteWaitMs) || maxExecuteWaitMs < defaultExecuteWaitMs || maxExecuteWaitMs > 60_000) {
    throw new Error('Application command gateway maxExecuteWaitMs must be an integer between defaultExecuteWaitMs and 60000.');
  }
  if (!Number.isSafeInteger(executePollIntervalMs) || executePollIntervalMs < 1 || executePollIntervalMs > 1_000) {
    throw new Error('Application command gateway executePollIntervalMs must be an integer between 1 and 1000.');
  }
  const cursorKey = signedEnvelopeUtf8Key(options.cursorSecret);
  const cursorCodec = createRollingSignedEnvelopeCodec<ProgressCursor, ProgressCursor>({
    purpose: 'archimancy.command-cursor/v1',
    keys: staticSignedEnvelopeKeyProvider({
      current: { id: 'command-cursor-current', key: cursorKey },
    }),
    now: () => now().getTime(),
    maximumLifetimeMs: cursorTtlSeconds * 1_000,
    maximumEncodedBytes: 64 * 1_024,
    validatePayload: validateProgressCursor,
    observe: observeApplicationRuntimeIntegrityEnvelope,
    writer: 'legacy',
    legacy: {
      key: cursorKey,
      validatePayload: validateProgressCursor,
      toCurrent: (payload) => payload,
      fromCurrent: (payload) => canonicalJsonV1Value(payload),
    },
  });
  return {
    async handle(request) {
      const route = commandRoute(request);
      if (!route) return undefined;
      if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405, { allow: 'POST' });
      const command = commands.get(route.command);
      // A command that admits anonymous callers bounds every body it reads.
      const body = await readBoundedGatewayJsonObject(request, command?.anonymous ? Math.min(maxRequestBytes, applicationAnonymousIntakeMaximumRequestBytes) : maxRequestBytes);
      if (!body.ok) return json({ error: body.error }, body.error === 'request_too_large' ? 413 : 400);
      if (!command) return json({ error: 'not_found' }, 404);
      try {
        const authenticated = await admitted(options, request);
        // Anonymous intake: no credential at all (a rejected one stays 401), a
        // same-origin browser request, under the per-pseudonym budget. Reconcile
        // is not offered: re-submitting the same key and input replays.
        const anonymous = authenticated === undefined && command.anonymous === true && options.anonymous !== undefined
          && route.operation !== 'reconcile' && await options.anonymous.credentialAbsent(request);
        if (authenticated === undefined && !anonymous) return json({ error: 'authentication_failed' }, 401);
        if (anonymous) {
          assertAnonymousIntakeTransport(request);
          if (route.operation === 'submit' || route.operation === 'execute') anonymousLimiter.admit(request, command.id);
        }
        const anonymousContextDigest = anonymous ? applicationAdmittedContextDigest({ values: {}, digestSecret: contextSecret }) : undefined;
        const anonymousPrincipal = anonymous && anonymousContextDigest && options.anonymous
          ? await options.anonymous.admit({ command, trustedContextDigest: anonymousContextDigest })
          : undefined;
        if (anonymousPrincipal && anonymousPrincipal.kind !== 'anonymous') throw new Error('Application command gateway anonymous admission returned an identified principal.');
        let requestAdmission: ApplicationGatewayAdmission;
        if (authenticated) requestAdmission = authenticated;
        else if (anonymousPrincipal) requestAdmission = { principal: anonymousPrincipal, trustedContext: {} };
        else return json({ error: 'authentication_failed' }, 401);
        const admitPrincipal = (admission: ApplicationGatewayAdmission, trustedContextDigest: string) => anonymousPrincipal
          ?? options.admitPrincipal?.({ admission, command, trustedContextDigest })
          ?? admission.principal;
        if (route.operation === 'submit' || route.operation === 'execute') {
          const requestedWaitMs = route.operation === 'execute'
            ? parseExecuteWaitMs(body.value.waitMs, defaultExecuteWaitMs, maxExecuteWaitMs)
            : 0;
          const input = validateCommandInput(command, body.value.input);
          const commandId = requiredString(body.value.commandId, 'commandId');
          const idempotencyKey = requiredString(body.value.idempotencyKey, 'idempotencyKey');
          const contextDigest = applicationAdmittedContextDigest({ values: requestAdmission.trustedContext, digestSecret: contextSecret });
          const principal = await admitPrincipal(requestAdmission, contextDigest);
          const admission = await commandAdmissionContext(options, request, command, route.operation, commandId, {
            principal,
            trustedContext: requestAdmission.trustedContext,
          });
          if (options.authorize && !anonymousPrincipal && !await options.authorize({
            principal: admission.principal as TPrincipal,
            authorizationVersion: requestAdmission.principal.authorityRevision,
            trustedContext: admission.trustedContext.values,
            command: command.id,
            input,
          })) return json({ error: 'forbidden' }, 403);
          // typecast: command key callbacks are registered only from the public scalar/composite command-key contract.
          const targetKey = canonicalApplicationCommandKey(command.key(input, {
            principal: admission.principal,
            authorizationVersion: requestAdmission.principal.authorityRevision,
            trustedContext: admission.trustedContext.values,
          }, commandId) as string | number | boolean | Readonly<Record<string, string | number | boolean>>);
          if (anonymousPrincipal) assertAnonymousIntakeKey(commandId, idempotencyKey, targetKey);
          const correlationId = commandId;
          const durableContext = applicationRequestContextValues(principal, principal.authorityRevision, admission.trustedContext.values);
          const routedIdempotencyKey = command.idempotencyKey?.(input) ?? idempotencyKey;
          const durableScope = applicationCommandScope(command.bindingId, command.model, targetKey, routedIdempotencyKey, contextDigest);
          const inputDigest = applicationOperationInputDigest(input);
          let authorizationReceipt: ApplicationAuthorizationReceipt | undefined;
          let commandSql: ApplicationPostgresSql | undefined;
          if (options.authorizeOperation) {
            const authorization = await options.authorizeOperation({
              admission: applicationAdmissionInvocationView(admission),
              principal,
              // Identity-provider admission revision and canonical operation
              // authority revision are separate trust domains. Domain
              // authorization callbacks use the former to validate
              // identity-scoped capabilities (for example an object upload
              // completion receipt); the returned authorization receipt
              // remains pinned to the latter through `principal`.
              authorizationVersion: requestAdmission.principal.authorityRevision,
              trustedContext: admission.trustedContext.values,
              command,
              input,
              commandId,
              idempotencyKey: routedIdempotencyKey,
              targetKey,
              targetDigest: durableScope,
              trustedContextDigest: contextDigest,
              inputDigest,
            });
            if (!authorization.allowed) return json({ error: 'forbidden', code: authorization.code }, 403);
            assertCommandAuthorizationReceipt(
              authorization.receipt,
              command,
              principal,
              contextDigest,
              inputDigest,
            );
            authorizationReceipt = authorization.receipt;
            commandSql = command.sql ?? await database(command.databaseUrl);
            await persistCommandAdmission(commandSql, {
              scope: durableScope,
              command: command.id,
              bindingId: command.bindingId,
              commandId,
              receipt: authorizationReceipt,
              intent: { model: command.model, targetKey, idempotencyKey: routedIdempotencyKey },
              reconciliationKey: idempotencyKey,
            });
          }
          const telemetry = captureApplicationTelemetryContext();
          const envelope = {
            id: commandId,
            contract: commandContract(command.id),
            payload: input,
            recordedAt: now().toISOString(),
            correlationId,
            ...(telemetry ? { telemetry } : {}),
            partitionKey: targetKey,
            routing: { binding: command.bindingId, targetKey, idempotencyKey: routedIdempotencyKey },
            ...(typeof body.value.expectedRevision === 'string' ? { expectedRevision: body.value.expectedRevision } : {}),
            trustedContext: {
              values: durableContext,
              digest: contextDigest,
              changeScopes: applicationRelationalChangeScopes({ values: durableContext, digestSecret: contextSecret }),
            },
            ...(authorizationReceipt ? { authorizationReceipt } : {}),
          };
          try {
            await publisher.publish(envelope, 'commands');
          } catch (error) {
            if (authorizationReceipt) {
              if (!options.releaseOperation) {
                throw new Error(
                  'Application command gateway cannot release a protected catalog reference after publication failed.',
                  { cause: error },
                );
              }
              await options.releaseOperation({
                receipt: authorizationReceipt,
                commandId,
              });
            }
            throw error;
          }
          const cursorPayload: ProgressCursor = {
            version: authorizationReceipt ? 3 : 2,
            command: command.id,
            commandId,
            correlationId,
            durableScope,
            principalBinding: cursorBinding(options.cursorSecret, 'principal', principal.id),
            authorizationBinding: cursorBinding(options.cursorSecret, 'authorization', principal.authorityRevision),
            contextBinding: cursorBinding(options.cursorSecret, 'context', contextDigest),
            ...(authorizationReceipt ? commandReceiptCursorFields(options.cursorSecret, authorizationReceipt) : {}),
            expiresAt: now().getTime() + cursorTtlSeconds * 1000,
          };
          const cursor = await encodeCursor(cursorCodec, cursorPayload);
          const submission: ApplicationCommandSubmission = { protocol: 'archimancy.command/v1alpha1', command: command.id, commandId, correlationId, transport: 'acknowledged', durableResult: 'pending', progressCursor: cursor, workflow: 'notStarted', reconciliation: 'notObserved' };
          if (route.operation === 'submit') {
            return json(submission, 202);
          }
          const sql = commandSql ?? command.sql ?? await database(command.databaseUrl);
          const deadline = now().getTime() + requestedWaitMs;
          while (true) {
            const observed = await readDurableCommandProgress(sql, cursorPayload, cursor, command);
            if (observed.durableResult !== 'pending') {
              if (authorizationReceipt) {
                if (!options.revalidateOperation) {
                  throw new Error('Application command gateway cannot revalidate a protected result without canonical operation authority.');
                }
                const resultAuthorization = await options.revalidateOperation({
                  receipt: authorizationReceipt,
                  boundary: 'result-read',
                  principal,
                  command,
                  trustedContextDigest: contextDigest,
                });
                if (!resultAuthorization.allowed) return json({ error: 'forbidden', code: resultAuthorization.code }, 403);
              }
              return json(observed, 200);
            }
            if (request.signal.aborted || now().getTime() >= deadline) {
              return json(submission, 202);
            }
            const remaining = Math.max(1, deadline - now().getTime());
            await abortableSleep(Math.min(executePollIntervalMs, remaining), request.signal);
          }
        }
        if (route.operation === 'reconcile') {
          const commandId = requiredString(body.value.commandId, 'commandId');
          const idempotencyKey = requiredString(body.value.idempotencyKey, 'idempotencyKey');
          const contextDigest = applicationAdmittedContextDigest({ values: requestAdmission.trustedContext, digestSecret: contextSecret });
          const narrowedPrincipal = await options.admitPrincipal?.({
            admission: requestAdmission,
            command,
            trustedContextDigest: contextDigest,
          }) ?? requestAdmission.principal;
          const admission = await commandAdmissionContext(options, request, command, 'reconcile', commandId, {
            principal: narrowedPrincipal,
            trustedContext: requestAdmission.trustedContext,
          });
          const principal = admission.principal as TPrincipal;
          const sql = command.sql ?? await database(command.databaseUrl);
          const candidates = await sql.unsafe(
            `SELECT scope FROM archimancy_command_admissions
WHERE command = $1 AND binding_id = $2 AND command_id = $3 AND idempotency_key = $4
LIMIT 2`,
            [command.id, command.bindingId, commandId, idempotencyKey],
          );
          if (candidates.length === 0) return json({ error: 'not_found' }, 404);
          if (candidates.length !== 1 || typeof candidates[0]?.scope !== 'string') {
            throw new ApplicationCommandAdmissionConflictError(
              `Application command ${commandId} has ambiguous durable admission evidence.`,
            );
          }
          const durableScope = candidates[0].scope;
          if (!options.revalidateOperation) {
            throw new Error('Application command gateway cannot reconcile a protected result without canonical operation authority.');
          }
          const receipt = await readCommandAdmission(sql, durableScope);
          const issuanceContextDigest = receipt.trustedContextDigest;
          assertCommandAuthorizationReceipt(
            receipt,
            command,
            principal,
            issuanceContextDigest,
            receipt.inputDigest,
            'http',
            { allowHistoricalAuthorityRevision: true },
          );
          const authorization = await options.revalidateOperation({
            receipt,
            boundary: 'result-read',
            principal,
            command,
            trustedContextDigest: issuanceContextDigest,
          });
          if (!authorization.allowed) return json({ error: 'forbidden', code: authorization.code }, 403);
          const cursorPayload: ProgressCursor = {
            version: 3,
            command: command.id,
            commandId,
            correlationId: commandId,
            durableScope,
            principalBinding: cursorBinding(options.cursorSecret, 'principal', principal.id),
            authorizationBinding: cursorBinding(options.cursorSecret, 'authorization', receipt.principal.authorityRevision),
            contextBinding: cursorBinding(options.cursorSecret, 'context', issuanceContextDigest),
            ...commandReceiptCursorFields(options.cursorSecret, receipt),
            expiresAt: now().getTime() + cursorTtlSeconds * 1_000,
          };
          const encoded = await encodeCursor(cursorCodec, cursorPayload);
          return json(await readDurableCommandProgress(sql, cursorPayload, encoded, command), 200);
        }
        const encoded = requiredString(body.value.cursor, 'cursor');
        const cursor = await decodeCursor(cursorCodec, encoded, now().getTime());
        const contextDigest = applicationAdmittedContextDigest({ values: requestAdmission.trustedContext, digestSecret: contextSecret });
        const narrowedPrincipal = await admitPrincipal(requestAdmission, contextDigest);
        const admission = await commandAdmissionContext(options, request, command, 'progress', cursor.correlationId, {
          principal: narrowedPrincipal,
          trustedContext: requestAdmission.trustedContext,
        });
        const principal = admission.principal as TPrincipal;
        if (cursor.command !== command.id
          || cursor.principalBinding !== cursorBinding(options.cursorSecret, 'principal', principal.id)
          // Receipt-backed commands are revalidated against current authority
          // below. Their issuing authority revision is intentionally historic:
          // even a successful authorization audit may advance the current
          // revision between submission and the first result read. Legacy
          // receipt-less cursors retain revision-bound invalidation.
          || (cursor.version === 2
            && cursor.authorizationBinding !== cursorBinding(options.cursorSecret, 'authorization', principal.authorityRevision))) return json({ error: 'cursor_invalid' }, 400);
        const sql = command.sql ?? await database(command.databaseUrl);
        if (cursor.version === 3) {
          if (!options.revalidateOperation) {
            throw new Error('Application command gateway cannot revalidate a protected result without canonical operation authority.');
          }
          const receipt = await readCommandAdmission(sql, cursor.durableScope);
          // Receipt-backed progress is an observation of an already admitted
          // operation. Its original trusted context may have been consumed by
          // the operation itself (for example, deleting a workspace removes
          // the caller's membership). Bind the signed cursor and result-read
          // revalidation to the persisted issuance receipt while still
          // authenticating the current principal above.
          const issuanceContextDigest = receipt.trustedContextDigest;
          if (cursor.contextBinding !== cursorBinding(options.cursorSecret, 'context', issuanceContextDigest)) return json({ error: 'cursor_invalid' }, 400);
          assertCommandAuthorizationReceipt(
            receipt,
            command,
            principal,
            issuanceContextDigest,
            receipt.inputDigest,
            'http',
            { allowHistoricalAuthorityRevision: true },
          );
          assertCommandReceiptCursor(options.cursorSecret, cursor, receipt);
          const authorization = await options.revalidateOperation({
            receipt,
            boundary: 'result-read',
            principal,
            command,
            trustedContextDigest: issuanceContextDigest,
          });
          if (!authorization.allowed) return json({ error: 'forbidden', code: authorization.code }, 403);
        } else if (cursor.contextBinding !== cursorBinding(options.cursorSecret, 'context', contextDigest)) {
          return json({ error: 'cursor_invalid' }, 400);
        }
        return json(await readDurableCommandProgress(sql, cursor, encoded, command), 200);
      } catch (error) {
        if (error instanceof ApplicationAnonymousIntakeRefusal) {
          return json({ error: error.code }, error.status, error.retryAfterSeconds ? { 'retry-after': String(error.retryAfterSeconds) } : {});
        }
        if (error instanceof ApplicationCommandAdmissionConflictError
          || error instanceof ApplicationCommandIntentScopeConflictError) return json({ error: 'admission_conflict' }, 409);
        const admissionRejection = applicationAdmissionHttpRejection(error);
        if (admissionRejection) return json({ error: admissionRejection.error }, admissionRejection.status);
        const declared = applicationRequestErrorResponse(error);
        if (declared) return json(applicationRequestErrorBody(declared), declared.status, { [applicationRequestErrorHeaderName]: 'declared' });
        const message = error instanceof Error ? error.message : String(error);
        console.error(JSON.stringify({
          event: 'archimancy-command-gateway-error',
          command: route.command,
          operation: route.operation,
          error: {
            name: error instanceof Error ? error.name : 'Error',
            message,
          },
        }));
        if (error instanceof ApplicationCommandOutputContractError) {
          return json({ error: 'internal_error' }, 500);
        }
        return /^(?:Application command .* is required\.|.*validation.*|.*identity.*|.*cursor.*)$/i.test(message) ? json({ error: 'invalid_request' }, 400) : json({ error: 'internal_error' }, 500);
      }
    },
    async invoke(request) {
      const command = [...commands.values()].find(
        (candidate) => candidate.operationId === request.operationId,
      );
      if (!command) {
        throw new Error(
          `Application operation ${request.operationId} is unavailable at this command gateway.`,
        );
      }
      const input = validateCommandInput(command, request.input);
      const admission: ApplicationRequestAdmission = request.invocation.admission;
      const principal = admission.principal;
      const trustedContext = admission.trustedContext;
      const trustedContextDigest = principal.trustedContextDigest;
      const receipt = request.invocation.authorizationReceipt;
      const inputDigest = applicationOperationInputDigest(input);
      assertCommandAuthorizationReceipt(
        receipt,
        command,
        principal,
        trustedContextDigest,
        inputDigest,
        request.invocation.source.transport,
      );
      const idempotencyKey = requiredString(
        request.invocation.idempotencyKey,
        'idempotencyKey',
      );
      const targetKey = canonicalApplicationCommandKey(
        command.key(input, {
          principal,
          authorizationVersion: principal.authorityRevision,
          trustedContext,
        }, request.invocation.id) as
          | string
          | number
          | boolean
          | Readonly<Record<string, string | number | boolean>>,
      );
      const routedIdempotencyKey =
        command.idempotencyKey?.(input) ?? idempotencyKey;
      const durableScope = applicationCommandScope(
        command.bindingId,
        command.model,
        targetKey,
        routedIdempotencyKey,
        trustedContextDigest,
      );
      const commandId = `internal-${durableScope.slice('sha256:'.length)}`;
      const sql =
        command.sql
        ?? await database(command.databaseUrl);
      await persistCommandAdmission(sql, {
        scope: durableScope,
        command: command.id,
        bindingId: command.bindingId,
        commandId,
        receipt,
        intent: { model: command.model, targetKey, idempotencyKey: routedIdempotencyKey },
        reconciliationKey: idempotencyKey,
      });
      const durableContext = applicationRequestContextValues(
        principal,
        principal.authorityRevision,
        trustedContext,
      );
      const telemetry = captureApplicationTelemetryContext();
      await publisher.publish({
        id: commandId,
        contract: commandContract(command.id),
        payload: input,
        recordedAt: now().toISOString(),
        correlationId: commandId,
        ...(telemetry ? { telemetry } : {}),
        partitionKey: targetKey,
        routing: {
          binding: command.bindingId,
          targetKey,
          idempotencyKey: routedIdempotencyKey,
        },
        trustedContext: {
          values: durableContext,
          digest: trustedContextDigest,
          changeScopes: applicationRelationalChangeScopes({
            values: durableContext,
            digestSecret: contextSecret,
          }),
        },
        authorizationReceipt: receipt,
      }, 'commands');
      const expiresAt = Date.parse(request.invocation.expiresAt);
      while (!request.signal?.aborted && now().getTime() <= expiresAt) {
        const rows = await sql.unsafe(
          'SELECT output, error FROM archimancy_command_results WHERE scope = $1 LIMIT 1',
          [durableScope],
        );
        const row = rows[0] as {
          readonly output?: unknown;
          readonly error?: unknown;
        } | undefined;
        if (row) {
          if (row.error) {
            const rejection = durableRejection(row.error);
            const failure = durableTerminalFailure(rejection);
            if (failure?.code === 'database_refused') {
              throw new ApplicationDatabaseRefusedError(failure.refusal, `Application command ${command.id}`);
            }
            if (failure) {
              throw new Error(
                `Application command ${command.id} failed with ${failure.code}.`,
              );
            }
            // A rejection that carries a declared client error is answered as that error.
            throw durableDeclaredRejection(rejection) ?? new Error(
              `Application command ${command.id} was rejected with ${rejection.name}.`,
            );
          }
          return jsonValue(row.output);
        }
        await abortableSleep(100, request.signal);
      }
      if (request.signal?.aborted) {
        throw new Error(`Application command ${command.id} was cancelled.`);
      }
      throw new Error(
        `Application command ${command.id} did not complete before the internal invocation deadline.`,
      );
    },
    async ready(readyOptions?: { readonly includeEventLog?: boolean }) {
      if (readyOptions?.includeEventLog !== false) {
        await publisher.verify?.();
      }
      await Promise.all(options.commands.map(async (command) => {
        const sql = command.sql ?? await database(command.databaseUrl);
        await sql.unsafe('SELECT 1 AS archimancy_ready');
      }));
    },
    async close() { await Promise.all([publisher.drain(), ...[...databases.values()].map(async (sql) => (await sql).end({ timeout: 5 }))]); },
  };
}

function commandRoute(request: Request): { readonly command: string; readonly operation: 'submit' | 'execute' | 'progress' | 'reconcile' } | undefined {
  const parts = new URL(request.url).pathname.split('/').filter(Boolean);
  if (parts.length !== 3 || parts[0] !== 'commands' || (parts[2] !== 'submit' && parts[2] !== 'execute' && parts[2] !== 'progress' && parts[2] !== 'reconcile')) return undefined;
  return { command: decodeURIComponent(parts[1] ?? ''), operation: parts[2] };
}

async function admitted<TPrincipal extends ApplicationQueryPrincipal>(options: ApplicationCommandGatewayOptions<TPrincipal>, request: Request): Promise<ApplicationGatewayAdmission | undefined> {
  try {
    return await options.authenticate(request);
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

async function commandAdmissionContext<TPrincipal extends ApplicationQueryPrincipal>(
  options: ApplicationCommandGatewayOptions<TPrincipal>,
  request: Request,
  command: ApplicationGatewayCommandRuntimeContract,
  action: 'submit' | 'execute' | 'progress' | 'reconcile',
  correlationId: string,
  admission: ApplicationRequestAdmission,
): Promise<ApplicationAdmissionContextV1> {
  try {
    const traceparent = request.headers.get('traceparent') ?? undefined;
    const tracestate = request.headers.get('tracestate') ?? undefined;
    const context = createApplicationRequestAdmissionContextV1({
      admission,
      operation: {
        id: command.operationId ?? `archimancy://commands/${command.id}/${action}`,
        transport: 'http',
      },
      correlationId,
      ...(traceparent
        ? { trace: { traceparent, ...(tracestate ? { tracestate } : {}) } }
        : {}),
    });
    await deliverApplicationAdmissionObservationV1(options.observeAdmission, {
      state: 'admitted',
      boundary: 'request',
      admission: context,
    });
    return context;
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

function validateCommandInput(
  command: ApplicationGatewayCommandRuntimeContract,
  value: unknown,
): object {
  // typecast: normalizeSchema is the runtime authority for the command input boundary.
  const result = normalizeSchema(
    {
      kind: 'jsonSchema',
      ref: { kind: 'jsonSchema', exportName: `${command.id}.input` },
      schema: command.inputSchema,
    },
    `${command.id}.input`,
  ).validate(value as never);
  if (!result.ok) {
    throw createApplicationSchemaValidationFailure(
      `Application command ${command.id} input validation failed: ${result.error.message}`,
      result.error,
    );
  }
  if (!result.value || typeof result.value !== 'object' || Array.isArray(result.value)) {
    throw new Error(
      `Application command ${command.id} input validation failed: the validated input was not an object.`,
    );
  }
  return result.value;
}

function commandContract(id: string): { readonly name: string; readonly version: string } { const match = /^(.*)\.(v[1-9][0-9]*)$/.exec(id); if (!match?.[1] || !match[2]) throw new Error(`Application command ${id} is not versioned.`); return { name: match[1], version: match[2] }; }
function requiredString(value: unknown, field: string): string { if (typeof value !== 'string' || !value.trim()) throw new Error(`Application command ${field} is required.`); return value; }
function progress(cursor: ProgressCursor, encoded: string, durableResult: 'pending' | 'succeeded' | 'rejected' | 'failed'): ApplicationCommandProgress { return { protocol: 'archimancy.command/v1alpha1', command: cursor.command, commandId: cursor.commandId, correlationId: cursor.correlationId, transport: 'acknowledged', durableResult, progressCursor: encoded, workflow: 'notStarted', reconciliation: durableResult === 'succeeded' ? 'progressing' : durableResult === 'failed' ? 'failed' : 'notObserved' }; }
function durableRejection(value: unknown): { readonly name: string; readonly payload: unknown } { if (!value || typeof value !== 'object') return { name: 'unknown', payload: null }; const name = Reflect.get(value, 'name'); return { name: typeof name === 'string' ? name : 'unknown', payload: Reflect.get(value, 'payload') ?? null }; }
/** The declared client error a durable rejection carries (its status, code and notice), if any. */
function durableDeclaredRejection(value: { readonly name: string; readonly payload: unknown }): ApplicationRequestError | undefined {
  if (!value.payload || typeof value.payload !== 'object' || Array.isArray(value.payload)) return undefined;
  const status = Reflect.get(value.payload, 'status');
  return typeof status === 'number'
    ? applicationRequestErrorFromResponse(status, { error: Reflect.get(value.payload, 'code'), notice: Reflect.get(value.payload, 'notice') })
    : undefined;
}
function durableTerminalFailure(value: { readonly name: string; readonly payload: unknown }): NonNullable<ApplicationCommandProgress['failure']> | undefined {
  if (value.name !== 'internalFailure' || !value.payload || typeof value.payload !== 'object') return undefined;
  const code = Reflect.get(value.payload, 'code');
  const rawAttempts = Reflect.get(value.payload, 'attempts');
  const attempts = Number.isSafeInteger(rawAttempts) && Number(rawAttempts) > 0 ? { attempts: Number(rawAttempts) } : {};
  if (code === 'processing_failed' || code === 'authorization_denied') return { code, ...attempts };
  if (code !== 'database_refused') return undefined;
  const refusal = Reflect.get(value.payload, 'refusal');
  if (!isApplicationDatabaseRefusal(refusal)) return undefined;
  // Copy only the sanitized schema names; never echo other stored fields.
  return {
    code, ...attempts,
    refusal: {
      reason: refusal.reason, sqlState: refusal.sqlState,
      ...(refusal.constraint ? { constraint: refusal.constraint } : {}),
      ...(refusal.table ? { table: refusal.table } : {}),
      ...(refusal.column ? { column: refusal.column } : {}),
    },
  };
}

function parseExecuteWaitMs(
  value: unknown,
  defaultWaitMs: number,
  maxWaitMs: number,
): number {
  if (value === undefined) return defaultWaitMs;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new Error('Application command waitMs validation failed: waitMs must be a non-negative integer.');
  }
  return Math.min(value, maxWaitMs);
}

class ApplicationCommandOutputContractError extends Error {}

function validateCommandOutput(
  command: ApplicationGatewayCommandRuntimeContract,
  value: unknown,
): unknown {
  if (!command.outputSchema) return value;
  const result = normalizeSchema(
    {
      kind: 'jsonSchema',
      ref: { kind: 'jsonSchema', exportName: `${command.id}.output` },
      schema: command.outputSchema,
    },
    `${command.id}.output`,
  ).validate(jsonValue(value));
  if (!result.ok) {
    throw new ApplicationCommandOutputContractError(
      `Application command ${command.id} durable receipt did not match its declared output schema: ${result.error.message}`,
    );
  }
  return result.value;
}

async function readDurableCommandProgress(
  sql: ApplicationPostgresSql,
  cursor: ProgressCursor,
  encoded: string,
  command: ApplicationGatewayCommandRuntimeContract,
): Promise<ApplicationCommandProgress> {
  const rows = await sql.unsafe('SELECT output, error, model_revision FROM archimancy_command_results WHERE scope = $1 LIMIT 1', [cursor.durableScope]);
  const row = rows[0];
  if (!row || typeof row !== 'object') return progress(cursor, encoded, 'pending');
  const rowError = Reflect.get(row, 'error');
  const rowModelRevision = Reflect.get(row, 'model_revision');
  const modelRevision = typeof rowModelRevision === 'string' ? rowModelRevision : undefined;
  if (rowError) {
    const rejection = durableRejection(rowError);
    const failure = durableTerminalFailure(rejection);
    if (failure) return { ...progress(cursor, encoded, 'failed'), failure, ...(modelRevision ? { modelRevision } : {}) };
    return { ...progress(cursor, encoded, 'rejected'), rejection, ...(modelRevision ? { modelRevision } : {}) };
  }
  const output = validateCommandOutput(command, Reflect.get(row, 'output'));
  return {
    ...progress(cursor, encoded, 'succeeded'),
    output,
    ...(modelRevision
      ? {
          modelRevision,
          // The PostgreSQL command kernel records the result and the
          // authoritative model revision in the same transaction.
          reconciliation: 'ready' as const,
        }
      : {}),
  };
}

async function persistCommandAdmission(
  sql: ApplicationPostgresSql,
  admission: {
    readonly scope: string;
    readonly command: string;
    readonly bindingId: string;
    readonly commandId: string;
    readonly receipt: ApplicationAuthorizationReceipt;
    readonly intent: ApplicationCommandIntent;
    readonly reconciliationKey: string;
  },
): Promise<void> {
  const persisted = await sql.begin(async (transaction) => {
    const intentKey = await validateCommandIntentScope(transaction, admission.bindingId, admission.scope, admission.receipt, admission.intent);
    return admitDurableCommand(transaction, {
      scope: admission.scope,
      command: admission.command,
      bindingId: admission.bindingId,
      commandId: admission.commandId,
      receipt: admission.receipt,
      intentKey,
      idempotencyKey: admission.reconciliationKey,
    }, existing => existing.command === admission.command
      && existing.binding_id === admission.bindingId
      && existing.command_id === admission.commandId
      && (existing.idempotency_key === null || existing.idempotency_key === admission.reconciliationKey)
      && sameDurableCommandAuthorizationEvidence(existing.authorization_receipt, admission.receipt));
  });
  if (!persisted) {
    throw new ApplicationCommandAdmissionConflictError(
      `Application command admission ${admission.scope} conflicts with existing durable authorization evidence.`,
    );
  }
}

async function readCommandAdmission(
  sql: ApplicationPostgresSql,
  scope: string,
): Promise<ApplicationAuthorizationReceipt> {
  const rows = await sql.unsafe(
    'SELECT authorization_receipt FROM archimancy_command_admissions WHERE scope = $1 LIMIT 1',
    [scope],
  );
  const stored = rows[0] && typeof rows[0] === 'object'
    ? Reflect.get(rows[0], 'authorization_receipt')
    : undefined;
  // v0.7 development builds briefly encoded JSONB through JSON.stringify
  // before handing it to postgres-js, producing a JSON string scalar. Read it
  // compatibly so in-flight receipts survive the correction; all new writes
  // use the provider's native JSON parameter.
  const value = typeof stored === 'string'
    ? parseCommandAdmissionReceipt(stored)
    : stored;
  if (!value || typeof value !== 'object') {
    throw new Error(`Application command admission ${scope} has no durable authorization receipt.`);
  }
  // typecast: the complete receipt is validated before it crosses the durable boundary.
  return value as ApplicationAuthorizationReceipt;
}

function parseCommandAdmissionReceipt(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
}

function assertCommandAuthorizationReceipt(
  receipt: ApplicationAuthorizationReceipt,
  command: ApplicationGatewayCommandRuntimeContract,
  principal: ApplicationPrincipal,
  trustedContextDigest: string,
  inputDigest: string,
  transport: ApplicationOperationTransport = 'http',
  options: { readonly allowHistoricalAuthorityRevision?: boolean } = {},
): void {
  const diagnostics = validateApplicationAuthorizationReceipt(receipt);
  const expectedVersion = command.operationVersion ?? commandContract(command.id).version;
  if (diagnostics.length > 0
    || receipt.principal.id !== principal.id
    || (command.application !== undefined && receipt.application !== command.application)
    || receipt.catalogRevision !== principal.catalogRevision
    || (!options.allowHistoricalAuthorityRevision
      && receipt.authorityRevision !== principal.authorityRevision)
    || receipt.trustedContextDigest !== trustedContextDigest
    || receipt.inputDigest !== inputDigest
    || receipt.operationVersion !== expectedVersion
    || (command.operationId !== undefined && receipt.operationId !== command.operationId)
    || receipt.transport !== transport) {
    throw new Error(
      `Application command ${command.id} authority returned an invalid receipt: ${
        diagnostics.map((diagnostic) => diagnostic.message).join(' ') || 'operation, principal, context, input, or transport binding mismatch.'
      }`,
    );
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
  throw new Error('Application command result is not JSON serializable.');
}

function abortableSleep(
  milliseconds: number,
  signal: AbortSignal | undefined,
): Promise<void> {
  if (signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const timeout = setTimeout(done, milliseconds);
    const abort = () => done();
    function done() {
      clearTimeout(timeout);
      signal?.removeEventListener('abort', abort);
      resolve();
    }
    signal?.addEventListener('abort', abort, { once: true });
  });
}

function commandReceiptCursorFields(
  secret: string,
  receipt: ApplicationAuthorizationReceipt,
): Pick<ProgressCursor, 'receiptBinding' | 'operationId' | 'operationVersion' | 'catalogRevision' | 'authorityRevision'> {
  return {
    receiptBinding: cursorBinding(secret, 'receipt', receipt.id),
    operationId: receipt.operationId,
    operationVersion: receipt.operationVersion,
    catalogRevision: receipt.catalogRevision,
    authorityRevision: receipt.authorityRevision,
  };
}

function assertCommandReceiptCursor(
  secret: string,
  cursor: ProgressCursor,
  receipt: ApplicationAuthorizationReceipt,
): void {
  const expected = commandReceiptCursorFields(secret, receipt);
  if (cursor.version !== 3
    || cursor.receiptBinding !== expected.receiptBinding
    || cursor.operationId !== expected.operationId
    || cursor.operationVersion !== expected.operationVersion
    || cursor.catalogRevision !== expected.catalogRevision
    || cursor.authorityRevision !== expected.authorityRevision) {
    throw new Error('Application command cursor authorization changed.');
  }
}

function encodeCursor(codec: RollingSignedEnvelopeCodec<ProgressCursor>, payload: ProgressCursor): Promise<string> {
  return codec.sign(payload, { expiresAt: payload.expiresAt });
}

function cursorBinding(secret: string, domain: 'principal' | 'authorization' | 'context' | 'receipt', value: string): string {
  return nodeKeyedDigestBase64Url({
    key: secret,
    purpose: `archimancy.command-cursor.${domain}`,
    value,
  });
}

async function decodeCursor(codec: RollingSignedEnvelopeCodec<ProgressCursor>, value: string, now: number): Promise<ProgressCursor> {
  let cursor: ProgressCursor;
  try {
    cursor = await codec.verify(value);
  } catch {
    throw new Error('Application command cursor is invalid.');
  }
  if (cursor.expiresAt < now) throw new Error('Application command cursor is invalid or expired.');
  return cursor;
}

function validateProgressCursor(value: JsonValue): ProgressCursor {
  if (!isJsonObject(value)
    || (value.version !== 2 && value.version !== 3)
    || typeof value.command !== 'string'
    || typeof value.commandId !== 'string'
    || typeof value.correlationId !== 'string'
    || typeof value.durableScope !== 'string'
    || !/^sha256:[a-f0-9]{64}$/.test(value.durableScope)
    || !opaqueCursorField(value.principalBinding)
    || !opaqueCursorField(value.authorizationBinding)
    || !opaqueCursorField(value.contextBinding)
    || !Number.isSafeInteger(value.expiresAt)
    || Number(value.expiresAt) < 0
    || (value.version === 3 && (
      !opaqueCursorField(value.receiptBinding)
      || typeof value.operationId !== 'string'
      || typeof value.operationVersion !== 'string'
      || typeof value.catalogRevision !== 'string'
      || typeof value.authorityRevision !== 'string'
    ))) {
    throw new TypeError('Application command cursor contract is invalid.');
  }
  return value as unknown as ProgressCursor;
}

function isJsonObject(value: JsonValue): value is Readonly<Record<string, JsonValue>> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function opaqueCursorField(value: unknown): value is string { return typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value); }

function json(value: unknown, status: number, headers: Readonly<Record<string, string>> = {}): Response { return new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers } }); }
