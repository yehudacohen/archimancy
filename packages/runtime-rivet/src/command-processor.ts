import type { ApplicationMessageEnvelope } from '@archimancy/archimancy/dsl';
import {
  type ApplicationCommandProcessorBinding,
  executeApplicationCommandDelivery,
  type RunningApplicationCommandProcessor,
  validateApplicationCommandProcessorBindings,
} from '@archimancy/archimancy/processor-runtime';
import { positiveInteger, type RivetEventStreamHandle, rivetConsumerName, safeErrorType, startRivetDeliveryLoop } from './delivery-loop.js';
import { resolveRivetEventRetentionSeconds, rivetEventPool, rivetStreamName, subjectToken } from './event-log.js';
import type { RivetEventDelivery } from './event-stream-actor.js';
import type { RivetEngineConnection } from './host.js';

export interface RivetCommandProcessorOptions extends RivetEngineConnection {
  readonly stream: string;
  /** Number of deterministic hash shards (`1..64`) per lane. Defaults to `1`. */
  readonly shards?: number;
  /** Priority-ordered lanes (for example `['hot', 'bulk']`). Defaults to `['default']`. */
  readonly lanes?: readonly string[];
  /** Optional explicit shard indices (`0..shards-1`) this processor polls; defaults to all shards. */
  readonly shardSubset?: readonly number[];
  /** When `true`, poll the legacy single-actor `[stream]` key at highest priority during shard cutover. */
  readonly drainLegacyStream?: boolean;
  /** Durable consumer name; its cursor and outstanding deliveries survive restarts. */
  readonly consumer: string;
  readonly bindings: readonly ApplicationCommandProcessorBinding[];
  readonly concurrency?: number;
  readonly databaseUrl?: string;
  readonly maxAttempts?: number;
  readonly retryDelayMs?: number;
  readonly maxRetryDelayMs?: number;
  /** Unsettled deliveries become due again after this window. Defaults to 30 seconds. */
  readonly ackWaitMs?: number;
  readonly pollIntervalMs?: number;
  /** Optional adaptive idle backoff ceiling per shard target. */
  readonly maxIdlePollIntervalMs?: number;
  /** Retention applied to the dead letters this processor records. Defaults to seven days. */
  readonly retentionSeconds?: number;
  readonly logger?: (record: Readonly<Record<string, unknown>>) => void;
}

/**
 * Durable model-command processing on the Rivet event log: the processor's
 * cursor receives only the commands its bindings consume, runs each through
 * the provider-neutral command executor, and settles the delivery in the
 * stream actor. An exhausted command's dead letter and the retirement of its
 * delivery commit together, after its terminal result is recorded.
 */
export async function startRivetCommandProcessor(options: RivetCommandProcessorOptions): Promise<RunningApplicationCommandProcessor> {
  validateApplicationCommandProcessorBindings(options.bindings);
  const retentionMs = resolveRivetEventRetentionSeconds(options.retentionSeconds, process.env, {
    label: 'command processor',
  }) * 1_000;
  return startRivetDeliveryLoop({
    connection: { ...options, pool: rivetEventPool(options.pool) },
    stream: rivetStreamName(options.stream),
    ...(options.shards !== undefined ? { shards: options.shards } : {}),
    ...(options.lanes !== undefined ? { lanes: options.lanes } : {}),
    ...(options.shardSubset !== undefined ? { shardSubset: options.shardSubset } : {}),
    ...(options.drainLegacyStream === true ? { drainLegacyStream: true } : {}),
    pull: {
      consumer: rivetConsumerName(options.consumer, 'command processor'),
      channel: 'commands',
      ackWaitMs: positiveInteger(options.ackWaitMs ?? 30_000, 'command processor ackWaitMs'),
      subjects: rivetCommandSubjects(options.bindings),
    },
    concurrency: positiveInteger(options.concurrency ?? 1, 'command processor concurrency'),
    pollIntervalMs: positiveInteger(options.pollIntervalMs ?? 100, 'command processor pollIntervalMs'),
    ...(options.maxIdlePollIntervalMs !== undefined ? { maxIdlePollIntervalMs: options.maxIdlePollIntervalMs } : {}),
    log: (event, context) => options.logger?.({ event, component: 'archimancy-command-processor', ...context }),
  }, (delivery, stream) => handleRivetCommandDelivery(delivery, stream, options, retentionMs));
}

/** The subject prefix of each bound command contract, as `rivetEventSubject` writes it. */
export function rivetCommandSubjects(bindings: readonly Pick<ApplicationCommandProcessorBinding, 'contract'>[]): readonly string[] {
  return [...new Set(bindings.map(({ contract }) => `commands.${subjectToken(contract.name)}.${subjectToken(contract.version)}.`))].sort();
}

async function handleRivetCommandDelivery(
  delivery: RivetEventDelivery,
  stream: RivetEventStreamHandle,
  options: RivetCommandProcessorOptions,
  retentionMs: number,
): Promise<void> {
  const settlement = { consumer: options.consumer, sequence: delivery.sequence, deliveryCount: delivery.deliveryCount };
  let outcome: Awaited<ReturnType<typeof executeApplicationCommandDelivery>>;
  try {
    outcome = await executeApplicationCommandDelivery(delivery.envelope, {
      bindings: options.bindings,
      attempt: delivery.deliveryCount,
      subject: delivery.subject,
      ...(options.databaseUrl ? { databaseUrl: options.databaseUrl } : {}),
      ...(options.maxAttempts !== undefined ? { maxAttempts: options.maxAttempts } : {}),
      ...(options.retryDelayMs !== undefined ? { retryDelayMs: options.retryDelayMs } : {}),
      ...(options.maxRetryDelayMs !== undefined ? { maxRetryDelayMs: options.maxRetryDelayMs } : {}),
      ...(options.logger ? { logger: options.logger } : {}),
    });
  } catch (cause) {
    // An unrecorded terminal result or a missing durable hook: leave the
    // delivery outstanding so it becomes due again after its ack wait.
    options.logger?.({ event: 'archimancy-command-delivery-unsettled', component: 'archimancy-command-processor',
      sequence: delivery.sequence, deliveryCount: delivery.deliveryCount, errorType: safeErrorType(cause) });
    return;
  }
  try {
    const settled = outcome.action === 'acknowledge' ? await stream.ack(settlement)
      : outcome.action === 'retry' ? await stream.nak({ ...settlement, delayMs: outcome.delayMs })
        : outcome.action === 'terminate' ? await stream.term(settlement)
          : await stream.deadLetter({ ...settlement, deadLetter: rivetCommandDeadLetter(outcome.bindingId, outcome.envelope, outcome.error, retentionMs) });
    if (!settled) {
      options.logger?.({ event: 'archimancy-event-settlement-superseded', component: 'archimancy-command-processor',
        sequence: delivery.sequence, deliveryCount: delivery.deliveryCount });
    }
  } catch (cause) {
    // A failed settlement is never fatal: the delivery becomes due again after its ack wait.
    options.logger?.({ event: 'archimancy-event-settlement-failed', component: 'archimancy-command-processor',
      sequence: delivery.sequence, deliveryCount: delivery.deliveryCount, errorType: safeErrorType(cause) });
  }
}

function rivetCommandDeadLetter(bindingId: string, envelope: ApplicationMessageEnvelope<object>, error: unknown, retentionMs: number) {
  const deadLetter: ApplicationMessageEnvelope<object> = {
    ...envelope,
    id: `${envelope.id}:dead-letter`,
    causationId: envelope.id,
    // The failure type only: an error message can carry row values.
    routing: { ...(envelope.routing ?? {}), deadLetterBinding: bindingId, failureType: safeErrorType(error) },
  };
  return { messageId: deadLetter.id, channel: 'dead-letter' as const, subject: `dead-letter.${subjectToken(bindingId)}`,
    envelope: JSON.stringify(deadLetter), retentionMs };
}
