// typecast-file-boundary: delivered command JSON is restored to the message contract only after structural validation; binding schemas validate payloads.
import { type ApplicationAuthorizationReceipt, validateApplicationAuthorizationReceipt } from '@archimancy/core';
import type { ApplicationModelCommandDeliveryOptions } from './application-models.js';
import type { ApplicationMessageEnvelope } from './dsl.js';
import { isDurableCommandRejectedError } from './model-command-postgres-runtime.js';
import { applicationDatabaseRefusal } from './postgres-error-classification.js';
import type { ApplicationCommandProcessorBinding } from './processor-runtime.js';

/**
 * What a transport does with one delivered command after the shared executor
 * ran it. `acknowledge` and `terminate` retire the delivery, `retry` returns
 * it after `delayMs`, and `exhausted` means the terminal failure is durably
 * recorded, so the transport may now retire it as a dead letter.
 */
export type ApplicationCommandDeliveryOutcome =
  | { readonly action: 'acknowledge' }
  | { readonly action: 'retry'; readonly delayMs: number }
  | { readonly action: 'terminate'; readonly reason: 'invalid-envelope' | 'unknown-binding' }
  | { readonly action: 'exhausted'; readonly bindingId: string; readonly envelope: ApplicationMessageEnvelope<object>; readonly error: unknown };

export interface ApplicationCommandDeliveryOptions {
  readonly bindings: readonly ApplicationCommandProcessorBinding[];
  /** One-based physical delivery attempt, restored from the transport's own delivery count. */
  readonly attempt: number;
  readonly databaseUrl?: string;
  readonly maxAttempts?: number;
  readonly retryDelayMs?: number;
  readonly maxRetryDelayMs?: number;
  /**
   * Runs after attempts are exhausted and before the terminal failure is
   * recorded; a transport that publishes dead letters separately does it here.
   */
  readonly beforeTerminalRecord?: (bindingId: string, envelope: ApplicationMessageEnvelope<object>, error: unknown) => Promise<void>;
  readonly logger?: (record: Readonly<Record<string, unknown>>) => void;
  /** Transport-specific routing detail for diagnostics, for example the broker subject. */
  readonly subject?: string;
}

const bindingIndexes = new WeakMap<readonly ApplicationCommandProcessorBinding[], ReadonlyMap<string, ApplicationCommandProcessorBinding>>();

/**
 * Executes one delivered model command under the provider-neutral command
 * contract: binding routing, durable authorization revalidation and release,
 * durable domain rejections, database refusals recorded as typed terminal
 * results, bounded exponential retry, and a terminal record before the
 * transport may retire an exhausted delivery. Transports own only receipt,
 * settlement and the attempt count.
 */
export async function executeApplicationCommandDelivery(
  /** The delivered message: its JSON text, or the value a transport already decoded from its own framing. */
  message: string | object,
  options: ApplicationCommandDeliveryOptions,
): Promise<ApplicationCommandDeliveryOutcome> {
  let envelope: ApplicationMessageEnvelope<object>;
  try {
    envelope = applicationCommandEnvelope(typeof message === 'string' ? JSON.parse(message) : message);
  } catch (error) {
    commandLog(options, 'archimancy-command-envelope-invalid', { ...(options.subject ? { subject: options.subject } : {}), error: safeErrorMessage(error) });
    return { action: 'terminate', reason: 'invalid-envelope' };
  }
  const binding = applicationCommandProcessorBindingFor(options.bindings, envelope.contract);
  if (!binding || (envelope.routing?.binding && envelope.routing.binding !== binding.bindingId)) {
    commandLog(options, 'archimancy-command-binding-missing', { messageId: envelope.id, contract: envelope.contract, requestedBinding: envelope.routing?.binding });
    return { action: 'terminate', reason: 'unknown-binding' };
  }
  const attempt = Math.max(1, options.attempt);
  const delivery: ApplicationModelCommandDeliveryOptions = {
    id: envelope.id,
    ...(envelope.tenant ? { tenant: envelope.tenant } : {}),
    ...(envelope.correlationId ? { correlationId: envelope.correlationId } : {}),
    ...(envelope.causationId ? { causationId: envelope.causationId } : {}),
    ...(envelope.traceparent ? { traceparent: envelope.traceparent } : {}),
    ...(envelope.telemetry ? { telemetry: envelope.telemetry } : {}),
    attempt,
    recordedAt: envelope.recordedAt,
    ...(envelope.expectedRevision ? { expectedRevision: envelope.expectedRevision } : {}),
    ...(envelope.trustedContext ? { context: envelope.trustedContext } : {}),
    ...(envelope.authorizationReceipt ? { authorizationReceipt: envelope.authorizationReceipt } : {}),
    ...(envelope.routing?.targetKey ? { targetKey: envelope.routing.targetKey } : {}),
    ...(envelope.routing?.idempotencyKey ? { idempotencyKey: envelope.routing.idempotencyKey } : {}),
    ...(options.databaseUrl ? { databaseUrl: options.databaseUrl } : {}),
  };
  try {
    if (envelope.authorizationReceipt) {
      if (!binding.revalidateAuthorization) {
        throw new Error(`archimancy-authorization-revalidator-missing: Binding ${binding.bindingId} received a protected durable command without an execution revalidator.`);
      }
      // Refuse before any effect runs, not after: a receipt that cannot be released would retry committed work.
      if (!binding.releaseAuthorization) {
        throw new Error(`archimancy-authorization-release-missing: Binding ${binding.bindingId} received a protected durable command without a catalog-reference releaser.`);
      }
      const authorization = await binding.revalidateAuthorization(envelope.authorizationReceipt, 'execution', delivery);
      if (!authorization.allowed) {
        if (!binding.recordTerminalFailure) {
          throw new Error(`archimancy-authorization-denied: ${authorization.code}: ${authorization.message}`);
        }
        await binding.recordTerminalFailure(envelope.payload, delivery, { code: 'authorization_denied', attempts: attempt });
        await releaseAuthorization(binding, envelope);
        commandLog(options, 'archimancy-command-authorization-denied', { messageId: envelope.id, binding: binding.bindingId, attempt, code: authorization.code });
        return { action: 'acknowledge' };
      }
    }
    const result = await binding.execute(envelope.payload, delivery);
    await releaseAuthorization(binding, envelope);
    commandLog(options, 'archimancy-command-processed', { messageId: envelope.id, binding: binding.bindingId, attempt, ...commandResultObservation(result) });
    return { action: 'acknowledge' };
  } catch (error) {
    if (isDurableCommandRejectedError(error)) {
      await releaseAuthorization(binding, envelope);
      commandLog(options, 'archimancy-command-rejected', { messageId: envelope.id, binding: binding.bindingId, attempt, rejection: error.rejection, replayed: error.replayed, observation: error.observation });
      return { action: 'acknowledge' };
    }
    // A constraint or privilege refusal repeats on every redelivery. Record it
    // as the command's typed terminal result now instead of exhausting attempts.
    const refusal = applicationDatabaseRefusal(error);
    if (refusal && binding.recordTerminalFailure) {
      await binding.recordTerminalFailure(envelope.payload, delivery, { code: 'database_refused', attempts: attempt, refusal });
      await releaseAuthorization(binding, envelope);
      commandLog(options, 'archimancy-command-database-refused', { messageId: envelope.id, binding: binding.bindingId, attempt, refusal });
      return { action: 'acknowledge' };
    }
    if (attempt < Math.max(1, options.maxAttempts ?? 5)) {
      const delayMs = applicationCommandRetryDelay(attempt, options.retryDelayMs ?? 100, options.maxRetryDelayMs ?? 30_000);
      commandLog(options, 'archimancy-command-retry', { messageId: envelope.id, binding: binding.bindingId, attempt, delayMs, error: safeErrorMessage(error) });
      return { action: 'retry', delayMs };
    }
    await options.beforeTerminalRecord?.(binding.bindingId, envelope, error);
    if (!binding.recordTerminalFailure) {
      throw new Error(`archimancy-command-terminal-recorder-missing: Binding ${binding.bindingId} cannot durably record exhausted delivery ${envelope.id}.`);
    }
    await binding.recordTerminalFailure(envelope.payload, delivery, { code: 'processing_failed', attempts: attempt });
    await releaseAuthorization(binding, envelope);
    commandLog(options, 'archimancy-command-dead-lettered', { messageId: envelope.id, binding: binding.bindingId, attempt, error: safeErrorMessage(error) });
    return { action: 'exhausted', bindingId: binding.bindingId, envelope, error };
  }
}

/** Every processor binds each command contract once and can durably record an exhausted delivery. */
export function validateApplicationCommandProcessorBindings(bindings: readonly ApplicationCommandProcessorBinding[]): void {
  const contracts = new Set<string>();
  for (const binding of bindings) {
    const contract = `${binding.contract.name}:${binding.contract.version}`;
    if (contracts.has(contract)) throw new Error(`archimancy-command-processor-ambiguous: Multiple bindings consume ${contract}.`);
    contracts.add(contract);
    if (!binding.recordTerminalFailure) throw new Error(`archimancy-command-processor-terminal-recorder-missing: Binding ${binding.bindingId} requires a durable terminal-failure recorder.`);
  }
  if (bindings.length === 0) throw new Error('archimancy-command-processor-empty: A processor requires at least one command binding.');
}

/** Bounded exponential backoff shared by every command transport. */
export function applicationCommandRetryDelay(attempt: number, initial: number, maximum: number): number {
  return Math.max(1, Math.min(maximum, initial * (2 ** Math.max(0, attempt - 1))));
}

function applicationCommandEnvelope(value: unknown): ApplicationMessageEnvelope<object> {
  if (!value || typeof value !== 'object') throw new Error('Envelope must be an object.');
  const id = Reflect.get(value, 'id');
  const contract = Reflect.get(value, 'contract');
  const payload = Reflect.get(value, 'payload');
  const recordedAt = Reflect.get(value, 'recordedAt');
  if (typeof id !== 'string' || !contract || typeof contract !== 'object' || typeof Reflect.get(contract, 'name') !== 'string' || typeof Reflect.get(contract, 'version') !== 'string' || !payload || typeof payload !== 'object' || typeof recordedAt !== 'string') {
    throw new Error('Envelope requires id, contract.name, contract.version, object payload, and recordedAt.');
  }
  const receipt = Reflect.get(value, 'authorizationReceipt');
  if (receipt !== undefined) {
    if (!receipt || typeof receipt !== 'object') throw new Error('Envelope authorizationReceipt must be an object.');
    const diagnostics = validateApplicationAuthorizationReceipt(receipt as ApplicationAuthorizationReceipt);
    if (diagnostics.length > 0) {
      throw new Error(`Envelope authorizationReceipt is invalid: ${diagnostics.map((diagnostic) => diagnostic.message).join(' ')}`);
    }
  }
  return value as ApplicationMessageEnvelope<object>;
}

function applicationCommandProcessorBindingFor(
  bindings: readonly ApplicationCommandProcessorBinding[],
  contract: { readonly name: string; readonly version: string },
): ApplicationCommandProcessorBinding | undefined {
  let index = bindingIndexes.get(bindings);
  if (!index) {
    index = new Map(bindings.map((binding) => [`${binding.contract.name}\u0000${binding.contract.version}`, binding]));
    bindingIndexes.set(bindings, index);
  }
  return index.get(`${contract.name}\u0000${contract.version}`);
}

async function releaseAuthorization(binding: ApplicationCommandProcessorBinding, envelope: ApplicationMessageEnvelope<object>): Promise<void> {
  if (!envelope.authorizationReceipt) return;
  if (!binding.releaseAuthorization) {
    throw new Error(`archimancy-authorization-release-missing: Binding ${binding.bindingId} received a protected durable command without a catalog-reference releaser.`);
  }
  await binding.releaseAuthorization(envelope.authorizationReceipt, envelope.id);
}

function commandResultObservation(result: unknown): Readonly<Record<string, unknown>> {
  if (!result || typeof result !== 'object') return {};
  const observation = Reflect.get(result, 'observation');
  return observation && typeof observation === 'object' ? { observation } : {};
}

function commandLog(options: Pick<ApplicationCommandDeliveryOptions, 'logger'>, event: string, context: Readonly<Record<string, unknown>>): void {
  options.logger?.({ event, component: 'archimancy-command-processor', ...context });
}

function safeErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
