// typecast-file-boundary: Durable task payloads are decoded from validated JSON protocol envelopes into their declared generic schemas.
import { createApplicationSchemaValidationFailure } from './application-schema-validation-failure.js';
import { type ApplicationDatabaseRefusal, applicationDatabaseRefusalMessage, isApplicationDatabaseRefusal } from './postgres-error-classification.js';
import { ApplicationCommandAdmissionConflictError, ApplicationIdempotencyKeyReuseError, persistCommandAuthorizationAdmission } from './command-authorization-admission.js';

export { ApplicationCommandAdmissionConflictError, ApplicationIdempotencyKeyReuseError } from './command-authorization-admission.js';

import { createHash } from 'node:crypto';
import {
  canonicalJsonV1String,
  type ApplicationAdmittedPrincipal,
  type ApplicationAuthorizationReceipt,
  type ApplicationCausalPrincipalContext,
  type ApplicationExecutionPrincipal,
  type ApplicationScopeExpression,
  type ApplicationWorkloadAuthorityEnvelope,
  type JsonObject,
  type JsonValue,
} from '@archimancy/core';
import { normalizeSchema } from '@archimancy/sdk/schema-runtime';
import { captureApplicationTelemetryContext } from './application-telemetry-runtime.js';
import { applicationRequestContextValues } from './command-principal.js';
import { applicationCommandScope, canonicalApplicationCommandKey } from './command-runtime-contract.js';
import type { ApplicationMessageEnvelope } from './dsl.js';
import { refuseCommandOutboxRow } from './outbox-refusal.js';
import {
  type ApplicationEventLogRefusal,
  applicationEventLogRefusal,
  isApplicationEventLogRefusal,
  isApplicationEventLogRefusalRecord,
} from './event-log-refusal.js';
import type { ApplicationEventLogPublisher } from './event-log-runtime.js';
import type { ApplicationPostgresSql, ApplicationPostgresTransactionSql } from './postgres-runtime-contract.js';
import { createApplicationPostgresSql } from './postgres-runtime-loader.js';
import { applicationAdmittedContextDigest, applicationRelationalChangeScopes } from './relational-runtime.js';

const applicationTaskOperationAuthorityErrorInstances = new WeakSet<object>();
const applicationTaskOperationFailedErrorInstances = new WeakSet<object>();

function trustedApplicationTaskOperationAuthorityError(
  code: string,
  operationId: string,
  message: string,
): ApplicationTaskOperationAuthorityError {
  const error = new ApplicationTaskOperationAuthorityError(code, operationId, message);
  applicationTaskOperationAuthorityErrorInstances.add(error);
  return error;
}

function trustedApplicationTaskOperationFailedError(
  command: string,
  failure: ApplicationTaskOperationFailedError['failure'],
  refusal?: ApplicationDatabaseRefusal,
  options?: ApplicationTaskOperationFailureOptions,
): ApplicationTaskOperationFailedError {
  const error = new ApplicationTaskOperationFailedError(command, failure, refusal, options);
  applicationTaskOperationFailedErrorInstances.add(error);
  return error;
}

export interface ApplicationTaskOperationRuntimeContract {
  readonly id: string;
  readonly bindingId: string;
  readonly model: string;
  readonly inputSchema: JsonObject;
  readonly databaseUrl: string;
  readonly sql?: ApplicationPostgresSql;
  readonly key: (input: object) => unknown;
  readonly idempotencyKey?: (input: object) => string;
}

export type ApplicationTaskOperationPrincipal = (
  | ApplicationAdmittedPrincipal
  | ApplicationExecutionPrincipal
) & {
  readonly trustedContext?: JsonObject;
  readonly causalPrincipalId?: string;
  readonly causalPrincipal?: ApplicationCausalPrincipalContext['identity'];
  readonly causalGrantIds?: readonly string[];
};

export interface ApplicationTaskServicePrincipalInput {
  readonly id: string;
  readonly roles?: readonly string[];
  readonly attributes?: JsonObject;
  readonly authorizationVersion: string;
  readonly trustedContext?: JsonObject;
}

export interface CanonicalApplicationTaskPrincipalOptions {
  readonly application: string;
  readonly workerId: string;
  readonly catalogRevision: string;
  readonly authorityRevision: string;
  readonly invocationId: string;
  readonly contextSecret: string;
  readonly causalPrincipal?: ApplicationCausalPrincipalContext;
  readonly now?: () => Date;
}

export interface ApplicationTaskOperationInvocation {
  readonly invocationId: string;
  readonly idempotencyKey: string;
  /** Release-A compatibility defaults legacy task invocations to attempt one. */
  readonly attempt?: number;
  readonly correlationId?: string;
  readonly causationId?: string;
  readonly traceparent?: string;
  readonly signal: AbortSignal;
  readonly deadline?: string;
  readonly cancellationRevision?: string;
  /**
   * Digest of the caller's request that owns `idempotencyKey`, such as an
   * HTTP request's method, route and canonical body. A command admitted for
   * another request under the same key is refused, never replayed.
   */
  readonly requestDigest?: string;
  /** Provider-admitted data context inherited by durable children. */
  readonly trustedContext?: {
    readonly values: Readonly<Record<string, JsonValue>>;
    readonly digest: string;
    readonly changeScopes?: Readonly<Record<string, string>>;
  };
}

export interface ApplicationTaskOperationRuntimeOptions {
  readonly commands: readonly ApplicationTaskOperationRuntimeContract[];
  readonly cursorSecret: string;
  readonly eventLogPublisher: Pick<ApplicationEventLogPublisher, 'publish' | 'drain'> & Partial<Pick<ApplicationEventLogPublisher, 'verify'>>;
  readonly resultTimeoutMs?: number;
  readonly now?: () => Date;
  readonly admitExecution?: (request: {
    readonly principal: ApplicationTaskOperationPrincipal;
    readonly invocation: ApplicationTaskOperationInvocation;
    readonly envelopes: readonly ApplicationWorkloadAuthorityEnvelope[];
    readonly trustedContextDigest: string;
  }) => Promise<ApplicationExecutionPrincipal>;
  readonly authorizeExecution?: (request: {
    readonly principal: ApplicationExecutionPrincipal;
    readonly envelope: ApplicationWorkloadAuthorityEnvelope;
    readonly target: ApplicationScopeExpression;
    readonly inputDigest: string;
    readonly trustedContextDigest: string;
    readonly idempotencyKey: string;
    readonly commandId: string;
    readonly targetDigest: string;
    readonly cancellationRevision: string;
  }) => Promise<
    | { readonly allowed: true; readonly receipt: ApplicationAuthorizationReceipt }
      | { readonly allowed: false; readonly code: string; readonly message: string }
  >;
  /**
   * Authenticated request-boundary authority used by generated HTTP workers.
   * This shares the durable command publisher/result observer with tasks but
   * keeps the end-user principal canonical instead of manufacturing a
   * workload execution principal.
   */
  readonly authorizeOperation?: (request: {
    readonly principal: ApplicationTaskOperationPrincipal;
    readonly operationId: string;
    readonly target: ApplicationScopeExpression;
    readonly inputDigest: string;
    readonly trustedContextDigest: string;
    readonly idempotencyKey: string;
    readonly commandId: string;
    readonly targetDigest: string;
  }) => Promise<
    | { readonly allowed: true; readonly receipt: ApplicationAuthorizationReceipt }
    | { readonly allowed: false; readonly code: string; readonly message: string }
  >;
  readonly releaseEnvelope?: (receipt: ApplicationAuthorizationReceipt, envelopeId: string) => Promise<void>;
}

export interface ApplicationTaskOperationRuntime {
  bind(
    aliases: Readonly<Record<string, ApplicationTaskOperationAliasBinding>>,
    principal: ApplicationTaskOperationPrincipal,
    invocation: ApplicationTaskOperationInvocation,
    executionSource?: object,
  ): Readonly<Record<string, (input: object, options?: { readonly idempotencyKey?: string; readonly expectedRevision?: string }) => Promise<unknown>>>;
  close(): Promise<void>;
}

export type ApplicationTaskOperationAliasBinding =
  | string
  | {
    readonly commandId: string;
    readonly operationId: string;
    readonly boundKeys: readonly string[];
    readonly project?: (source: object) => Readonly<Record<string, unknown>>;
    readonly envelope?: ApplicationWorkloadAuthorityEnvelope;
  };

/**
 * Promotes the intentionally small authoring-time service identity into the
 * complete admitted principal consumed by the operation-authority boundary.
 * The worker, never application code, owns revision binding and context
 * integrity.
 */
export function canonicalApplicationTaskServicePrincipal(
  principal: ApplicationTaskServicePrincipalInput,
  options: CanonicalApplicationTaskPrincipalOptions,
): ApplicationTaskOperationPrincipal & {
  readonly authorizationVersion: string;
  readonly trustedContext: JsonObject;
} {
  if (!principal || typeof principal !== 'object'
    || typeof principal.id !== 'string' || !principal.id.trim()
    || typeof principal.authorizationVersion !== 'string' || !principal.authorizationVersion.trim()) {
    throw new Error('Application task service principal is incomplete.');
  }
  const trustedContext = principal.trustedContext ?? {};
  if (!trustedContext || typeof trustedContext !== 'object' || Array.isArray(trustedContext)) {
    throw new Error('Application task service principal trustedContext must be an object.');
  }
  for (const [name, value] of Object.entries({
    application: options.application,
    workerId: options.workerId,
    catalogRevision: options.catalogRevision,
    authorityRevision: options.authorityRevision,
    invocationId: options.invocationId,
  })) {
    if (typeof value !== 'string' || !value.trim()) {
      throw new Error(`Application task principal ${name} is required.`);
    }
  }
  if (options.contextSecret.length < 32) {
    throw new Error('Application task principal contextSecret must contain at least 32 characters.');
  }
  const authorityRevision = options.authorityRevision.trim();
  const application = options.application.trim();
  const id = principal.id.trim();
  return Object.freeze({
    id,
    identity: Object.freeze({
      id: `identity:${application}:service:${id}`,
      kind: 'service',
      issuer: `archimancy://${application}`,
      subject: id,
    }),
    kind: 'service',
    authenticationMethod: `archimancy-task-service-principal/${principal.authorizationVersion.trim()}`,
    audience: Object.freeze([options.workerId.trim()]),
    ...(principal.roles ? { roles: Object.freeze([...principal.roles]) } : {}),
    ...(principal.attributes ? { attributes: Object.freeze({ ...principal.attributes }) } : {}),
    trustedContextDigest: applicationAdmittedContextDigest({
      values: trustedContext,
      digestSecret: options.contextSecret,
    }),
    catalogRevision: options.catalogRevision.trim(),
    authorityRevision,
    admittedAt: (options.now ?? (() => new Date()))().toISOString(),
    authorizationVersion: authorityRevision,
    trustedContext: Object.freeze({ ...trustedContext }),
    sessionId: options.invocationId.trim(),
    ...(options.causalPrincipal
      ? {
          causalPrincipalId: options.causalPrincipal.id,
          causalPrincipal: options.causalPrincipal.identity,
          causalGrantIds: Object.freeze([
            ...options.causalPrincipal.grantIds,
          ]),
        }
      : {}),
  });
}

/**
 * Internal task effect adapter. It deliberately publishes the same command
 * envelope consumed by generated command processors and observes the same
 * durable PostgreSQL result. No handler receives EventLog/database credentials
 * or a way to manufacture a different principal.
 */
export function createApplicationTaskOperationRuntime(options: ApplicationTaskOperationRuntimeOptions): ApplicationTaskOperationRuntime {
  if (options.cursorSecret.length < 32) throw new Error('Application task operation cursorSecret must contain at least 32 characters.');
  const commands = new Map(options.commands.map((command) => [command.id, command]));
  if (commands.size !== options.commands.length) throw new Error('Application task operation contracts must be unique.');
  const publisher = options.eventLogPublisher;
  const databases = new Map<string, Promise<ApplicationPostgresSql>>();
  const now = options.now ?? (() => new Date());
  const resultTimeoutMs = options.resultTimeoutMs ?? 120_000;
  if (!Number.isSafeInteger(resultTimeoutMs) || resultTimeoutMs < 1_000 || resultTimeoutMs > 15 * 60_000) {
    throw new Error('Application task operation resultTimeoutMs must be between 1 second and 15 minutes.');
  }
  let verified: Promise<void> | undefined;
  const publishOnce = async (envelope: ApplicationMessageEnvelope<object>): Promise<void> => {
    verified ??= Promise.resolve(publisher.verify?.()).catch((error) => {
      verified = undefined;
      throw error;
    });
    await verified;
    await publisher.publish(envelope, 'commands');
  };

  return {
    bind(aliases, principal, invocation, executionSource = {}) {
      if (Object.keys(aliases).length === 0) return Object.freeze({});
      validatePrincipal(principal);
      if (!invocation.invocationId.trim() || !invocation.idempotencyKey.trim()) throw new Error('Application task operation invocation identity is incomplete.');
      const inheritedContext = invocation.trustedContext;
      const durableContext = applicationRequestContextValues(
        principal,
        principal.authorityRevision,
        inheritedContext?.values ?? principal.trustedContext ?? {},
      );
      const contextDigest = inheritedContext?.digest
        ?? applicationAdmittedContextDigest({ values: durableContext, digestSecret: options.cursorSecret });
      if (!/^[a-f0-9]{64}$/i.test(contextDigest)) {
        throw new Error('Application task operation inherited an invalid trusted-context digest.');
      }
      const changeScopes = inheritedContext?.changeScopes
        ?? applicationRelationalChangeScopes({ values: durableContext, digestSecret: options.cursorSecret });
      if (!validRelationalChangeScopes(changeScopes)) {
        throw new Error('Application task operation inherited invalid relational change scopes.');
      }
      const envelopes = Object.values(aliases).flatMap((binding) =>
        typeof binding === 'string' || !binding.envelope ? [] : [binding.envelope]);
      const requiresAuthority = envelopes.length > 0;
      if (requiresAuthority && (!options.admitExecution || !options.authorizeExecution)) {
        throw new Error('Application task operation runtime received workload envelopes without execution authority callbacks.');
      }
      const executionPrincipal = requiresAuthority
        ? principal.kind === 'execution'
          ? Promise.resolve(validateTaskExecutionPrincipal(
              principal,
              invocation,
              envelopes,
              contextDigest,
            ))
          : options.admitExecution?.({
              principal,
              invocation,
              envelopes,
              trustedContextDigest: contextDigest,
            })
        : undefined;
      const bound = Object.fromEntries(Object.entries(aliases).map(([alias, aliasBinding]) => {
        const commandId = typeof aliasBinding === 'string' ? aliasBinding : aliasBinding.commandId;
        const command = commands.get(commandId);
        if (!command) throw new Error(`Application task operation alias ${alias} references undeclared command ${commandId}.`);
        return [alias, async (input: object, commandOptions: { readonly idempotencyKey?: string; readonly expectedRevision?: string } = {}) => {
          if (invocation.signal.aborted) throw abortError();
          const completeInput = typeof aliasBinding === 'string'
            ? input
            : completeBoundInput(alias, aliasBinding, executionSource, input);
          const validInput = validateInput(command, completeInput);
          const targetKey = canonicalApplicationCommandKey(command.key(validInput) as string | number | boolean | Readonly<Record<string, string | number | boolean>>);
          const inputDigest = digestJson(validInput);
          const idempotencyKey = command.idempotencyKey?.(validInput)
            ?? commandOptions.idempotencyKey
            ?? `${invocation.idempotencyKey}:${alias}:${inputDigest}`;
          if (!idempotencyKey.trim()) throw new Error(`Application task operation ${alias} produced an empty idempotency key.`);
          const commandId = stableCommandId(invocation.invocationId, alias, idempotencyKey);
          const target = { kind: 'target' as const, model: command.model, identity: { key: targetKey } };
          const targetDigest = digestJson(target);
          let authorizationReceipt: ApplicationAuthorizationReceipt | undefined;
          if (typeof aliasBinding !== 'string' && aliasBinding.envelope) {
            const admitted = await executionPrincipal;
            if (!admitted || !options.authorizeExecution) {
              throw new Error(`Application task operation ${alias} has no admitted execution principal.`);
            }
            const decision = await options.authorizeExecution({
              principal: admitted,
              envelope: aliasBinding.envelope,
              target,
              inputDigest,
              trustedContextDigest: contextDigest,
              idempotencyKey,
              commandId,
              targetDigest,
              cancellationRevision: invocation.cancellationRevision ?? `active:${invocation.invocationId}`,
            });
            if (!decision.allowed) {
              throw trustedApplicationTaskOperationAuthorityError(
                decision.code,
                aliasBinding.operationId,
                decision.message,
              );
            }
            authorizationReceipt = decision.receipt;
          } else if (
            typeof aliasBinding !== 'string'
            && options.authorizeOperation
          ) {
            const decision = await options.authorizeOperation({
              principal,
              operationId: aliasBinding.operationId,
              target,
              inputDigest,
              trustedContextDigest: contextDigest,
              idempotencyKey,
              commandId,
              targetDigest,
            });
            if (!decision.allowed) {
              throw trustedApplicationTaskOperationAuthorityError(
                decision.code,
                aliasBinding.operationId,
                decision.message,
              );
            }
            authorizationReceipt = decision.receipt;
          }
          // Reserve and validate the durable intent before publication or retained-result reads.
          // The processor uses this same transaction-safe admission rule.
          const releaseEnvelopeBestEffort = async (): Promise<void> => {
            if (!authorizationReceipt || !options.releaseEnvelope) return;
            try {
              await options.releaseEnvelope(authorizationReceipt, commandId);
            } catch {
              // Best-effort discharge: startup pruning reconciles any missed release.
            }
          };
          const scope = applicationCommandScope(command.bindingId, command.model, targetKey, idempotencyKey, contextDigest);
          const telemetry = captureApplicationTelemetryContext();
          const envelope: ApplicationMessageEnvelope<object> = {
            id: commandId,
            contract: commandContract(command.id),
            payload: validInput,
            recordedAt: now().toISOString(),
            correlationId: invocation.correlationId ?? invocation.invocationId,
            ...(invocation.causationId ? { causationId: invocation.causationId } : {}),
            ...(invocation.traceparent ? { traceparent: invocation.traceparent } : {}),
            ...(telemetry ? { telemetry } : {}),
            partitionKey: targetKey,
            routing: { binding: command.bindingId, targetKey, idempotencyKey },
            ...(commandOptions.expectedRevision ? { expectedRevision: commandOptions.expectedRevision } : {}),
            ...(authorizationReceipt ? { authorizationReceipt } : {}),
            trustedContext: { values: durableContext, digest: contextDigest, changeScopes },
          };
          let resultScope = scope;
          let publishFailure: unknown;
          let markedPublished: Promise<unknown> | undefined;
          try {
            if (authorizationReceipt) {
              const receipt = authorizationReceipt;
              const database = command.sql ?? await commandDatabase(databases, command.databaseUrl);
              const admission = await database.begin(async (transaction): Promise<{
                readonly scope: string;
                readonly pending?: ApplicationMessageEnvelope<object>;
              }> => {
                const request = invocation.requestDigest
                  ? { key: invocation.idempotencyKey, digest: invocation.requestDigest }
                  : undefined;
                // A replay adopting its original admission answers with the original's result: the original's
                // outbox row owns this command id, and only a refused delivery is published again.
                const original = await originalCommandAdmission(transaction, command, commandId, idempotencyKey, scope, receipt, request);
                if (original) {
                  // A retry re-attempts a refused row or a stale unpublished row (> 3s old).
                  const reopened = await reopenRefusedCommandPublication(transaction, commandId);
                  return reopened ? { scope: original, pending: reopened } : { scope: original };
                }
                await persistCommandAuthorizationAdmission(
                  transaction, command.bindingId, commandContract(command.id),
                  { id: commandId, authorizationReceipt: receipt }, scope, { model: command.model, targetKey, idempotencyKey },
                  request?.digest,
                );
                const pending = await recordCommandPublication(transaction, envelope, scope);
                return pending ? { scope, pending } : { scope };
              });
              resultScope = admission.scope;
              const pending = admission.pending;
              // The admission committed its command to the outbox, so the outbox relay delivers it even when
              // this process stops or the event log refuses it now. Publishing here only makes delivery prompt.
              if (pending) {
                try {
                  await publishOnce(pending);
                  // Marked while the call waits for its result: an unmarked row is only published again.
                  markedPublished = database.unsafe(
                    'UPDATE archimancy_command_outbox SET published_at = now() WHERE id = $1 AND published_at IS NULL',
                    [pending.id],
                  ).catch(() => undefined);
                } catch (error) {
                  // A transient failure leaves the delivery to the outbox relay. A permanent refusal ends it: the
                  // row records the refusal, so the relay does not deliver the command later, and this call fails now.
                  if (!isApplicationEventLogRefusal(error)) {
                    publishFailure = error;
                    const reason = error instanceof Error ? error.message : String(error);
                    console.warn(JSON.stringify({
                      event: 'archimancy-command-immediate-publish-fallback',
                      command: command.id,
                      outboxId: pending.id,
                      reason,
                    }));
                  } else {
                    const refusal = applicationEventLogRefusal(error);
                    await refuseCommandOutboxRow(database, pending.id, refusal);
                    throw trustedApplicationTaskOperationFailedError(command.id, 'event_log_refused', undefined, { eventLogRefusal: refusal, cause: error });
                  }
                }
              }
            } else {
              // Nothing durable was admitted, so a failed publication leaves nothing to deliver later.
              await publishOnce(envelope);
            }
          } catch (error) {
            await releaseEnvelopeBestEffort();
            throw error;
          }
          try {
            const output = await waitForResult({
              command, scope: resultScope, signal: invocation.signal, publishFailure,
              ...(authorizationReceipt ? { outboxId: commandId } : {}),
            });
            await markedPublished;
            await releaseEnvelopeBestEffort();
            return output;
          } catch (error) {
            if (error instanceof ApplicationTaskOperationRejectedError
              || isApplicationTaskOperationFailedError(error)) {
              await releaseEnvelopeBestEffort();
            }
            throw error;
          }
        }];
      }));
      return Object.freeze(bound);
    },
    async close() {
      await Promise.all([publisher.drain(), ...[...databases.values()].map(async (database) => (await database).end({ timeout: 5 }))]);
      databases.clear();
    },
  };

  async function waitForResult(input: {
    readonly command: ApplicationTaskOperationRuntimeContract;
    readonly scope: string;
    readonly signal: AbortSignal;
    /** Why this call could not publish its admitted command itself; the outbox relay still delivers it. */
    readonly publishFailure?: unknown;
    /** The command's outbox row, whose recorded refusal ends the wait: no delivery will produce a result. */
    readonly outboxId?: string;
  }): Promise<unknown> {
    const scope = input.scope;
    const database = input.command.sql ?? await commandDatabase(databases, input.command.databaseUrl);
    const deadline = Date.now() + resultTimeoutMs;
    let delayMs = 50;
    while (true) {
      if (input.signal.aborted) throw abortError();
      const rows = input.outboxId === undefined
        ? await database.unsafe('SELECT output, error, model_revision FROM archimancy_command_results WHERE scope = $1 LIMIT 1', [scope])
        : await database.unsafe(`(SELECT output, error, model_revision, NULL::jsonb AS refusal FROM archimancy_command_results WHERE scope = $1 LIMIT 1)
UNION ALL
(SELECT NULL::jsonb, NULL::jsonb, NULL::text, refusal FROM archimancy_command_outbox WHERE id = $2 AND refusal IS NOT NULL LIMIT 1)`, [scope, input.outboxId]);
      const result = rows.find(row => row.refusal == null) as { readonly output?: unknown; readonly error?: unknown; readonly model_revision?: unknown } | undefined;
      const refused = result ? undefined : rows.find(row => row.refusal != null)?.refusal;
      if (refused !== undefined) {
        const refusal: unknown = typeof refused === 'string' ? JSON.parse(refused) : refused;
        if (!isApplicationEventLogRefusalRecord(refusal)) {
          throw new Error(`Application task operation ${input.command.id} command outbox row ${input.outboxId} holds an invalid refusal.`);
        }
        throw trustedApplicationTaskOperationFailedError(input.command.id, 'event_log_refused', undefined, { eventLogRefusal: refusal });
      }
      if (result) {
        if (result.error) {
          const error = durableRejection(result.error);
          const failureCode = error.name === 'internalFailure' && error.payload && typeof error.payload === 'object'
            ? Reflect.get(error.payload, 'code')
            : undefined;
          if (failureCode === 'processing_failed' || failureCode === 'authorization_denied') {
            throw trustedApplicationTaskOperationFailedError(input.command.id, failureCode);
          }
          const refusal = failureCode === 'database_refused' ? Reflect.get(error.payload as object, 'refusal') : undefined;
          if (isApplicationDatabaseRefusal(refusal)) {
            throw trustedApplicationTaskOperationFailedError(input.command.id, 'database_refused', refusal);
          }
          throw new ApplicationTaskOperationRejectedError(input.command.id, error);
        }
        return result.output;
      }
      if (Date.now() >= deadline) {
        throw new ApplicationTaskOperationResultTimeoutError(input.command.id, resultTimeoutMs,
          input.publishFailure === undefined ? undefined : { cause: input.publishFailure });
      }
      await abortableSleep(delayMs, input.signal);
      delayMs = Math.min(1_000, Math.ceil(delayMs * 1.75));
    }
  }
}

function validRelationalChangeScopes(value: Readonly<Record<string, string>>): boolean {
  return typeof value.global === 'string'
    && /^[a-f0-9]{64}$/i.test(value.global)
    && Object.values(value).every((digest) => /^[a-f0-9]{64}$/i.test(digest));
}

function completeBoundInput(
  alias: string,
  binding: Exclude<ApplicationTaskOperationAliasBinding, string>,
  executionSource: object,
  supplied: object,
): object {
  if (binding.boundKeys.length === 0) return supplied;
  const overridden = binding.boundKeys.filter((key) => Object.hasOwn(supplied, key));
  if (overridden.length > 0) {
    throw trustedApplicationTaskOperationAuthorityError(
      'AUTHORITY_BOUND_FIELD_OVERRIDE',
      binding.operationId,
      `Task operation ${alias} caller attempted to override execution-bound field(s): ${overridden.join(', ')}.`,
    );
  }
  if (!binding.project) {
    throw trustedApplicationTaskOperationAuthorityError(
      'AUTHORITY_EXECUTION_BINDING_MISSING',
      binding.operationId,
      `Task operation ${alias} declares bound keys without a generated projection.`,
    );
  }
  const projected = binding.project(executionSource);
  if (!projected || typeof projected !== 'object' || Array.isArray(projected)) {
    throw trustedApplicationTaskOperationAuthorityError(
      'AUTHORITY_EXECUTION_BINDING_INVALID',
      binding.operationId,
      `Task operation ${alias} execution projection did not return an object.`,
    );
  }
  const expected = [...binding.boundKeys].sort();
  const actual = Object.keys(projected).sort();
  if (expected.length !== actual.length || expected.some((key, index) => key !== actual[index])) {
    throw trustedApplicationTaskOperationAuthorityError(
      'AUTHORITY_EXECUTION_BINDING_INVALID',
      binding.operationId,
      `Task operation ${alias} execution projection changed its key set; expected ${expected.join(', ')}, received ${actual.join(', ')}.`,
    );
  }
  return { ...supplied, ...projected };
}

export class ApplicationTaskOperationAuthorityError extends Error {
  constructor(
    readonly code:
      | 'AUTHORITY_BOUND_FIELD_OVERRIDE'
      | 'AUTHORITY_EXECUTION_BINDING_MISSING'
      | 'AUTHORITY_EXECUTION_BINDING_INVALID'
      | string,
    readonly operationId: string,
    message: string,
  ) {
    super(message);
    this.name = 'ApplicationTaskOperationAuthorityError';
  }
}

export function isApplicationTaskOperationAuthorityError(
  value: unknown,
): value is ApplicationTaskOperationAuthorityError {
  return (typeof value === 'object' && value !== null)
    && applicationTaskOperationAuthorityErrorInstances.has(value);
}

function digestJson(value: unknown): string {
  return `sha256:${createHash('sha256').update(stableJson(value)).digest('hex')}`;
}

function stableJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  return `{${Object.entries(value)
    .filter(([, entry]) => entry !== undefined)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, entry]) => `${JSON.stringify(key)}:${stableJson(entry)}`)
    .join(',')}}`;
}

export class ApplicationTaskOperationRejectedError extends Error {
  readonly code = 'ARCHIMANCY_TASK_OPERATION_REJECTED';
  constructor(readonly command: string, readonly rejection: { readonly name: string; readonly payload: unknown }) {
    const detail = rejection.payload
      && typeof rejection.payload === 'object'
      && typeof Reflect.get(rejection.payload, 'message') === 'string'
      && String(Reflect.get(rejection.payload, 'message')).trim()
      ? `: ${String(Reflect.get(rejection.payload, 'message')).trim()}`
      : '';
    super(`Application task operation ${command} was rejected with ${rejection.name}${detail}.`);
    this.name = 'ApplicationTaskOperationRejectedError';
  }
}

export interface ApplicationTaskOperationFailureOptions {
  /** Present exactly when the failure is `event_log_refused`: the event log's diagnostic code and message. */
  readonly eventLogRefusal?: ApplicationEventLogRefusal;
  readonly cause?: unknown;
}

export class ApplicationTaskOperationFailedError extends Error {
  readonly code = 'ARCHIMANCY_TASK_OPERATION_FAILED';
  /** Present exactly when `failure` is `event_log_refused`. */
  readonly eventLogRefusal?: ApplicationEventLogRefusal;
  constructor(
    readonly command: string,
    readonly failure: 'processing_failed' | 'authorization_denied' | 'database_refused' | 'event_log_refused' = 'processing_failed',
    /** Present exactly when `failure` is `database_refused`. */
    readonly refusal?: ApplicationDatabaseRefusal,
    options?: ApplicationTaskOperationFailureOptions,
  ) {
    const eventLogRefusal = failure === 'event_log_refused' ? options?.eventLogRefusal : undefined;
    super(failure === 'authorization_denied'
      ? `Application task operation ${command} was denied when its durable authorization was revalidated.`
      : failure === 'database_refused' && refusal
        ? applicationDatabaseRefusalMessage(`Application task operation ${command}`, refusal)
        : failure === 'event_log_refused'
          ? `Application task operation ${command} was not delivered: the event log refused it${eventLogRefusal ? ` (${eventLogRefusal.message})` : ''}. `
            + 'Waiting cannot change this; once the event log or the request is fixed, a retry with the same idempotency key delivers it.'
          : `Application task operation ${command} failed after exhausting bounded command processing attempts.`,
    options?.cause === undefined ? undefined : { cause: options.cause });
    if (eventLogRefusal) this.eventLogRefusal = eventLogRefusal;
    this.name = 'ApplicationTaskOperationFailedError';
}
}

export function isApplicationTaskOperationFailedError(
  value: unknown,
): value is ApplicationTaskOperationFailedError {
  return (typeof value === 'object' && value !== null)
    && applicationTaskOperationFailedErrorInstances.has(value);
}

export class ApplicationTaskOperationResultTimeoutError extends Error {
  readonly code = 'ARCHIMANCY_TASK_OPERATION_RESULT_TIMEOUT';
  constructor(readonly command: string, readonly timeoutMs: number, options?: ErrorOptions) {
    super(`Application task operation ${command} did not produce a durable result within ${timeoutMs}ms.`, options);
    this.name = 'ApplicationTaskOperationResultTimeoutError';
  }
}

function validateInput(command: ApplicationTaskOperationRuntimeContract, input: unknown): object {
  const result = normalizeSchema({ kind: 'jsonSchema', ref: { kind: 'jsonSchema', exportName: `${command.id}.input` }, schema: command.inputSchema }, `${command.id}.input`).validate(input as never);
  if (!result.ok) {
    throw createApplicationSchemaValidationFailure(
      `Application task operation ${command.id} input validation failed: ${result.error.message}`, result.error,
    );
  }
  if (!result.value || typeof result.value !== 'object' || Array.isArray(result.value)) {
    throw new Error(
      `Application task operation ${command.id} input validation failed: the validated input was not an object.`,
    );
  }
  return result.value;
}

function validatePrincipal(principal: ApplicationTaskOperationPrincipal): void {
  if (!principal || typeof principal !== 'object' || !principal.id?.trim() || !principal.catalogRevision?.trim() || !principal.authorityRevision?.trim()) {
    throw new Error('Application task operation principal requires one canonical admitted principal.');
  }
  JSON.stringify(principal.trustedContext ?? {});
}

function validateTaskExecutionPrincipal(
  principal: ApplicationExecutionPrincipal,
  invocation: ApplicationTaskOperationInvocation,
  envelopes: readonly ApplicationWorkloadAuthorityEnvelope[],
  trustedContextDigest: string,
): ApplicationExecutionPrincipal {
  if (
    principal.executionKind !== 'task'
    || principal.executionId !== invocation.invocationId
    || principal.attempt !== (invocation.attempt ?? 1)
    || principal.trustedContextDigest !== trustedContextDigest
    || (invocation.deadline !== undefined
      && principal.deadline !== invocation.deadline)
    || (invocation.cancellationRevision !== undefined
      && principal.cancellationRevision !== invocation.cancellationRevision)
  ) {
    throw new Error(
      'Application task operation execution principal does not match its canonical invocation.',
    );
  }
  for (const envelope of envelopes) {
    if (
      envelope.catalogRevision !== principal.catalogRevision
      || !sameIdentity(envelope.workloadIdentity, principal.workloadIdentity)
      || !sameOptionalIdentity(
        envelope.serviceIdentity,
        principal.serviceIdentity,
      )
      || envelope.audiences.some(
        (audience) => !principal.audience.includes(audience),
      )
    ) {
      throw new Error(
        `Application task operation envelope ${envelope.id} does not match its canonical execution principal.`,
      );
    }
  }
  return principal;
}

function sameIdentity(
  left: ApplicationExecutionPrincipal['workloadIdentity'],
  right: ApplicationExecutionPrincipal['workloadIdentity'],
): boolean {
  return left.id === right.id
    && left.kind === right.kind
    && left.issuer === right.issuer
    && left.subject === right.subject;
}

function sameOptionalIdentity(
  left: ApplicationExecutionPrincipal['serviceIdentity'],
  right: ApplicationExecutionPrincipal['serviceIdentity'],
): boolean {
  if (!left || !right) return left === right;
  return sameIdentity(left, right);
}

/**
 * A command id names one operation call of one invocation, and the event log
 * deduplicates it. When a replay of that call computes another scope (its
 * handler regenerated the input, for example a random target id), the log
 * drops the replay's message, so only the originally admitted command can
 * produce a result. Returns that command's scope for the replay to adopt.
 *
 * With a request digest, every command this caller admitted under the same
 * idempotency key must come from the same request; another request reusing
 * the key is refused. The lock serializes racing first admissions of a key.
 */
async function originalCommandAdmission(
  transaction: ApplicationPostgresTransactionSql,
  command: ApplicationTaskOperationRuntimeContract,
  commandId: string,
  idempotencyKey: string,
  scope: string,
  receipt: ApplicationAuthorizationReceipt,
  request: { readonly key: string; readonly digest: string } | undefined,
): Promise<string | undefined> {
  await transaction.unsafe('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`command-key:${command.bindingId}:${idempotencyKey}`]);
  const rows = await transaction.unsafe(
    `SELECT scope, command_id, authorization_receipt, request_digest FROM archimancy_command_admissions
WHERE command = $1 AND binding_id = $2 AND command_id = $3 AND idempotency_key = $4
UNION
SELECT scope, command_id, authorization_receipt, request_digest FROM archimancy_command_admissions
WHERE $5::boolean AND binding_id = $2 AND idempotency_key = $4 AND request_digest IS NOT NULL
  AND authorization_receipt->>'trustedContextDigest' = $6`,
    [command.id, command.bindingId, commandId, idempotencyKey, request !== undefined, receipt.trustedContextDigest],
  );
  const caller = admittedCaller(receipt);
  let identical = false;
  let original: string | undefined;
  for (const row of rows) {
    const own = admittedCaller(row.authorization_receipt) === caller;
    if (!own && row.command_id === commandId) {
      throw new ApplicationCommandAdmissionConflictError(
        `Application task operation ${command.id} command ${commandId} was admitted for another caller or context.`,
      );
    }
    if (!own) continue;
    if (request && typeof row.request_digest === 'string' && row.request_digest !== request.digest) {
      throw new ApplicationIdempotencyKeyReuseError(request.key);
    }
    if (row.scope === scope) identical = true;
    else if (row.command_id === commandId) {
      if (original !== undefined || typeof row.scope !== 'string') {
        throw new ApplicationCommandAdmissionConflictError(
          `Application task operation ${command.id} command ${commandId} has ambiguous durable admission evidence.`,
        );
      }
      original = row.scope;
    }
  }
  return identical ? undefined : original;
}

/**
 * The caller a receipt admits: a replay adopts only a command of the same
 * principal and context. A managed execution is re-admitted on every attempt
 * under an attempt-scoped principal id, so its execution id names it instead.
 */
function admittedCaller(value: unknown): string | undefined {
  let receipt = value;
  if (typeof receipt === 'string') {
    try {
      receipt = JSON.parse(receipt);
    } catch {
      return undefined;
    }
  }
  if (!receipt || typeof receipt !== 'object') return undefined;
  const principal = Reflect.get(receipt, 'principal');
  if (!principal || typeof principal !== 'object') return undefined;
  return canonicalJsonV1String({
    application: Reflect.get(receipt, 'application') ?? null,
    trustedContextDigest: Reflect.get(receipt, 'trustedContextDigest') ?? null,
    principal: {
      id: (Reflect.get(principal, 'kind') === 'execution' ? Reflect.get(principal, 'executionId') : Reflect.get(principal, 'id')) ?? null,
      kind: Reflect.get(principal, 'kind') ?? null,
      identity: Reflect.get(principal, 'identity') ?? null,
    },
  });
}

/**
 * Seconds an admitted command's outbox row waits before the outbox relay
 * publishes it. The admitting call publishes the command itself right after
 * commit and marks the row published, so the relay, woken by the same commit,
 * does not publish it a second time. The relay publishes it only when that call
 * stopped or failed before marking it.
 */
const admittedCommandRelayDelaySeconds = 1;

/**
 * Writes an admitted command to the command outbox in its admission
 * transaction, so a committed admission is always delivered. An identical
 * replay finds the row its first call wrote: it publishes that row's envelope
 * while the row is pending, and nothing once the row is published.
 */
async function recordCommandPublication(
  transaction: ApplicationPostgresTransactionSql,
  envelope: ApplicationMessageEnvelope<object>,
  scope: string,
): Promise<ApplicationMessageEnvelope<object> | undefined> {
  // The stored JSON is what the relay would publish, so this call publishes exactly the same envelope.
  // typecast: a JSON round trip of an envelope keeps its shape.
  const durable = JSON.parse(JSON.stringify(envelope)) as ApplicationMessageEnvelope<object>;
  // One round trip: the row this command id already has, or a new one.
  const rows = await transaction.unsafe(
    `WITH existing AS (
  SELECT envelope, published_at, refusal FROM archimancy_command_outbox WHERE id = $1 ORDER BY created_at LIMIT 1
), inserted AS (
  INSERT INTO archimancy_command_outbox (id, scope, contract_name, contract_version, partition_key, envelope, payload, created_at)
  SELECT $1, $2, $3, $4, $5, $6::jsonb, 'null'::jsonb, now() + make_interval(secs => $7)
  WHERE NOT EXISTS (SELECT 1 FROM existing)
  RETURNING id
)
SELECT envelope, published_at, refusal IS NOT NULL AS refused, false AS inserted FROM existing
UNION ALL SELECT NULL::jsonb, NULL::timestamptz, false, true FROM inserted`,
    [durable.id, scope, durable.contract.name, durable.contract.version, durable.partitionKey ?? '',
      transaction.json(durable), admittedCommandRelayDelaySeconds],
  );
  const row = rows[0];
  if (!row) throw new Error(`Application task operation command ${durable.id} was not recorded in the command outbox.`);
  if (row.inserted === true) return durable;
  if (row.refused === true) return reopenRefusedCommandPublication(transaction, durable.id);
  if (row.published_at != null) return undefined;
  const stored = typeof row.envelope === 'string' ? JSON.parse(row.envelope) : row.envelope;
  // typecast: this runtime wrote the row's envelope from the same command contract.
  return stored as ApplicationMessageEnvelope<object>;
}

/**
 * Re-opens a command outbox row whose delivery was refused or has remained
 * unpublished past the stale threshold (3s past `created_at`) so the retry
 * re-attempts immediate publish.
 */
async function reopenRefusedCommandPublication(
  transaction: ApplicationPostgresTransactionSql,
  id: string,
): Promise<ApplicationMessageEnvelope<object> | undefined> {
  const rows = await transaction.unsafe(
    "UPDATE archimancy_command_outbox SET published_at = NULL, refusal = NULL WHERE id = $1 AND (refusal IS NOT NULL OR (published_at IS NULL AND created_at <= now() - interval '3s')) RETURNING envelope",
    [id],
  );
  const stored = rows[0]?.envelope;
  if (stored == null) return undefined;
  // typecast: this runtime wrote the row's envelope from the same command contract.
  return (typeof stored === 'string' ? JSON.parse(stored) : stored) as ApplicationMessageEnvelope<object>;
}

function stableCommandId(invocationId: string, alias: string, idempotencyKey: string): string {
  const digest = createHash('sha256').update(`${invocationId}\0${alias}\0${idempotencyKey}`).digest('hex').slice(0, 32);
  return `task:${digest}`;
}

function commandContract(id: string): { readonly name: string; readonly version: string } {
  const match = /^(.*)\.(v[1-9][0-9]*)$/.exec(id);
  if (!match?.[1] || !match[2]) throw new Error(`Application task operation ${id} is not versioned.`);
  return { name: match[1], version: match[2] };
}

function commandDatabase(databases: Map<string, Promise<ApplicationPostgresSql>>, url: string): Promise<ApplicationPostgresSql> {
  const existing = databases.get(url);
  if (existing) return existing;
  const database = createApplicationPostgresSql(url);
  databases.set(url, database);
  return database;
}

function durableRejection(value: unknown): { readonly name: string; readonly payload: unknown } {
  if (!value || typeof value !== 'object') return { name: 'unknown', payload: null };
  const name = Reflect.get(value, 'name');
  return { name: typeof name === 'string' ? name : 'unknown', payload: Reflect.get(value, 'payload') ?? null };
}

function abortError(): Error {
  const error = new Error('Application task operation was aborted.');
  error.name = 'AbortError';
  return error;
}

function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(abortError());
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(done, ms);
    const abort = () => {
      clearTimeout(timeout);
      signal.removeEventListener('abort', abort);
      reject(abortError());
    };
    function done() {
      signal.removeEventListener('abort', abort);
      resolve();
    }
    signal.addEventListener('abort', abort, { once: true });
  });
}
