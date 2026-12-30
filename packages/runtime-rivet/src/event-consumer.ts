// typecast-file-boundary: stored envelope JSON is restored to the message contract only after structural validation; binding schemas validate payloads.
import type { ApplicationMessageEnvelope } from '@archimancy/archimancy/dsl';
import {
  type ApplicationEventConsumerBinding,
  executeApplicationEventConsumerBinding,
  type RunningApplicationEventConsumer,
} from '@archimancy/archimancy/event-log-runtime';
import {
  positiveInteger,
  type RivetDeliveryLoopLease,
  type RivetEventStreamHandle,
  rivetConsumerName,
  safeErrorType,
  startRivetDeliveryLoop,
  startRivetDeliveryLoopInternal,
} from './delivery-loop.js';
import { resolveRivetEventRetentionSeconds, rivetEventPool, rivetStreamName, subjectToken } from './event-log.js';
import type { RivetEventDelivery } from './event-stream-actor.js';
import type { RivetEngineConnection } from './host.js';

export interface RivetEventConsumerOptions extends RivetEngineConnection {
  readonly stream: string;
  /** Number of deterministic hash shards (`1..64`) per lane. Defaults to `1`. */
  readonly shards?: number;
  /** Priority-ordered lanes (for example `['hot', 'bulk']`). Defaults to `['default']`. */
  readonly lanes?: readonly string[];
  /** Optional explicit shard indices (`0..shards-1`) this consumer polls; defaults to all shards. */
  readonly shardSubset?: readonly number[];
  /** When `true`, poll the legacy single-actor `[stream]` key at highest priority during shard cutover. */
  readonly drainLegacyStream?: boolean;
  /** Durable consumer name; its cursor and outstanding deliveries survive restarts. */
  readonly consumer: string;
  readonly channel?: 'events' | 'dead-letter';
  readonly bindings: readonly ApplicationEventConsumerBinding[];
  readonly maxAttempts?: number;
  readonly retryDelayMs?: number;
  readonly maxRetryDelayMs?: number;
  readonly concurrency?: number;
  /** Unsettled deliveries become due again after this window. Defaults to 30 seconds. */
  readonly ackWaitMs?: number;
  readonly pollIntervalMs?: number;
  /** Optional adaptive idle backoff ceiling per shard target. */
  readonly maxIdlePollIntervalMs?: number;
  /** Retention applied to dead letters this consumer records. Defaults to seven days. */
  readonly retentionSeconds?: number;
  readonly logger?: (record: Readonly<Record<string, unknown>>) => void;
}

type Outcome = 'acked' | 'retried' | 'terminated';

export async function startRivetEventConsumer(options: RivetEventConsumerOptions): Promise<RunningApplicationEventConsumer> {
  validateBindings(options.bindings);
  const retentionMs = resolveRivetEventRetentionSeconds(options.retentionSeconds, process.env, { label: 'event consumer' }) * 1_000;
  return startRivetDeliveryLoop({
    connection: { ...options, pool: rivetEventPool(options.pool) },
    stream: rivetStreamName(options.stream),
    ...(options.shards !== undefined ? { shards: options.shards } : {}),
    ...(options.lanes !== undefined ? { lanes: options.lanes } : {}),
    ...(options.shardSubset !== undefined ? { shardSubset: options.shardSubset } : {}),
    ...(options.drainLegacyStream === true ? { drainLegacyStream: true } : {}),
    pull: { consumer: rivetConsumerName(options.consumer, 'event consumer'), channel: options.channel ?? 'events',
      ackWaitMs: positiveInteger(options.ackWaitMs ?? 30_000, 'event consumer ackWaitMs') },
    concurrency: positiveInteger(options.concurrency ?? 1, 'event consumer concurrency'),
    pollIntervalMs: positiveInteger(options.pollIntervalMs ?? 100, 'event consumer pollIntervalMs'),
    ...(options.maxIdlePollIntervalMs !== undefined ? { maxIdlePollIntervalMs: options.maxIdlePollIntervalMs } : {}),
    log: (event, context) => log(options, event, context),
  }, (delivery, stream) => handleRivetEventDelivery(delivery, stream, options, retentionMs));
}

/** @internal Exposed for deterministic multi-shard and multi-lane consumer unit tests without spawning a Rivet engine binary. */
export async function startRivetEventConsumerInternal(
  options: RivetEventConsumerOptions,
  acquireHost: (connection: RivetEngineConnection) => Promise<RivetDeliveryLoopLease>,
): Promise<RunningApplicationEventConsumer> {
  validateBindings(options.bindings);
  const retentionMs = resolveRivetEventRetentionSeconds(options.retentionSeconds, process.env, { label: 'event consumer' }) * 1_000;
  return startRivetDeliveryLoopInternal({
    connection: { ...options, pool: rivetEventPool(options.pool) },
    stream: rivetStreamName(options.stream),
    ...(options.shards !== undefined ? { shards: options.shards } : {}),
    ...(options.lanes !== undefined ? { lanes: options.lanes } : {}),
    ...(options.shardSubset !== undefined ? { shardSubset: options.shardSubset } : {}),
    ...(options.drainLegacyStream === true ? { drainLegacyStream: true } : {}),
    pull: { consumer: rivetConsumerName(options.consumer, 'event consumer'), channel: options.channel ?? 'events',
      ackWaitMs: positiveInteger(options.ackWaitMs ?? 30_000, 'event consumer ackWaitMs') },
    concurrency: positiveInteger(options.concurrency ?? 1, 'event consumer concurrency'),
    pollIntervalMs: positiveInteger(options.pollIntervalMs ?? 100, 'event consumer pollIntervalMs'),
    ...(options.maxIdlePollIntervalMs !== undefined ? { maxIdlePollIntervalMs: options.maxIdlePollIntervalMs } : {}),
    log: (event, context) => log(options, event, context),
  }, (delivery, stream) => handleRivetEventDelivery(delivery, stream, options, retentionMs), acquireHost);
}

async function handleRivetEventDelivery(
  delivery: RivetEventDelivery,
  stream: RivetEventStreamHandle,
  options: RivetEventConsumerOptions,
  retentionMs: number,
): Promise<Outcome> {
  const settlement = { consumer: options.consumer, sequence: delivery.sequence, deliveryCount: delivery.deliveryCount };
  let envelope: ApplicationMessageEnvelope<object>;
  try {
    envelope = eventEnvelope(delivery.envelope);
  } catch (cause) {
    return settle(options, delivery, 'terminated', () => stream.term(settlement), 'archimancy-event-envelope-invalid', { subject: delivery.subject, errorType: safeErrorType(cause) });
  }
  const binding = options.bindings.find((candidate) =>
    candidate.contract.name === envelope.contract.name && candidate.contract.version === envelope.contract.version);
  if (!binding) {
    return settle(options, delivery, 'terminated', () => stream.term(settlement), 'archimancy-event-binding-missing', { messageId: envelope.id, contract: envelope.contract });
  }
  const attempt = delivery.deliveryCount;
  let failure: unknown;
  try {
    await executeApplicationEventConsumerBinding(binding, envelope, { attempt, transport: 'rivet' });
  } catch (cause) {
    failure = cause ?? new Error('Event binding rejected without a reason.');
  }
  if (failure === undefined) {
    return settle(options, delivery, 'acked', () => stream.ack(settlement), 'archimancy-event-consumed', { messageId: envelope.id, binding: binding.bindingId, attempt });
  }
  const maximum = Math.max(1, options.maxAttempts ?? 5);
  const errorType = safeErrorType(failure);
  if (attempt < maximum) {
    const delayMs = retryDelay(attempt, options.retryDelayMs ?? 100, options.maxRetryDelayMs ?? 30_000);
    return settle(options, delivery, 'retried', () => stream.nak({ ...settlement, delayMs }), 'archimancy-event-retry', { messageId: envelope.id, binding: binding.bindingId, attempt, delayMs, errorType });
  }
  const deadLetter: ApplicationMessageEnvelope<object> = {
    ...envelope,
    id: `${envelope.id}:dead-letter`,
    causationId: envelope.id,
    routing: { ...(envelope.routing ?? {}), deadLetterBinding: binding.bindingId, failureType: errorType },
  };
  return settle(options, delivery, 'terminated', () => stream.deadLetter({
    ...settlement,
    deadLetter: {
      messageId: deadLetter.id,
      channel: 'dead-letter',
      subject: `dead-letter.${subjectToken(binding.bindingId)}`,
      envelope: JSON.stringify(deadLetter),
      retentionMs,
    },
  }), 'archimancy-event-dead-lettered', { messageId: envelope.id, binding: binding.bindingId, attempt, errorType });
}

/** A failed settlement is never fatal: the delivery becomes due again after its ack wait. */
async function settle(
  options: RivetEventConsumerOptions,
  delivery: RivetEventDelivery,
  outcome: Outcome,
  write: () => Promise<boolean>,
  event: string,
  context: Readonly<Record<string, unknown>>,
): Promise<Outcome> {
  try {
    if (!await write()) {
      log(options, 'archimancy-event-settlement-superseded', { sequence: delivery.sequence, deliveryCount: delivery.deliveryCount });
      return outcome;
    }
  } catch (cause) {
    log(options, 'archimancy-event-settlement-failed', { sequence: delivery.sequence, deliveryCount: delivery.deliveryCount, errorType: safeErrorType(cause) });
    return outcome;
  }
  log(options, event, context);
  return outcome;
}

function eventEnvelope(source: string): ApplicationMessageEnvelope<object> {
  const value: unknown = JSON.parse(source);
  if (!value || typeof value !== 'object') throw new Error('Envelope must be an object.');
  const contract = Reflect.get(value, 'contract');
  if (typeof Reflect.get(value, 'id') !== 'string' || !contract || typeof contract !== 'object'
    || typeof Reflect.get(contract, 'name') !== 'string' || typeof Reflect.get(contract, 'version') !== 'string'
    || !Reflect.get(value, 'payload') || typeof Reflect.get(value, 'payload') !== 'object'
    || typeof Reflect.get(value, 'recordedAt') !== 'string') {
    throw new Error('Envelope requires id, contract.name, contract.version, object payload, and recordedAt.');
  }
  return value as ApplicationMessageEnvelope<object>;
}

function validateBindings(bindings: readonly ApplicationEventConsumerBinding[]): void {
  if (bindings.length === 0) throw new Error('A Rivet event consumer requires at least one binding.');
  const contracts = new Set<string>();
  for (const binding of bindings) {
    const identity = `${binding.contract.name}\0${binding.contract.version}`;
    if (contracts.has(identity)) throw new Error(`Multiple Rivet event bindings consume ${binding.contract.name}.${binding.contract.version}.`);
    contracts.add(identity);
  }
}


function retryDelay(attempt: number, base: number, maximum: number): number {
  return Math.min(maximum, base * 2 ** Math.max(0, attempt - 1));
}



function log(options: Pick<RivetEventConsumerOptions, 'logger'>, event: string, context: Readonly<Record<string, unknown>>): void {
  options.logger?.({ event, ...context });
}
