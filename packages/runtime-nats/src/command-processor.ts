import type { ApplicationMessageEnvelope } from '@archimancy/archimancy/dsl';
import type { ApplicationCommandProcessorBinding, RunningApplicationCommandProcessor } from '@archimancy/archimancy/processor-runtime';
import { executeApplicationCommandDelivery, validateApplicationCommandProcessorBindings } from '@archimancy/archimancy/processor-runtime';
import { AckPolicy, type ConsumerConfig, type ConsumerInfo, type ConsumerMessages, type ConsumerUpdateConfig, connect, DeliverPolicy, ReplayPolicy, credsAuthenticator, type JetStreamClient, type JsMsg, type NatsConnection, StringCodec } from 'nats';
import { consumeWithBoundedConcurrency } from './bounded-concurrency.js';
import { type NatsRuntimeCredentials, natsRuntimeCredentials } from './credentials.js';
import { jetStreamErrorCode } from './stream-ensure.js';

export type { ApplicationCommandProcessorBinding } from '@archimancy/archimancy/processor-runtime';

export interface JetStreamCommandConsumerEnsureConfig {
  readonly filterSubjects: readonly string[];
  readonly ackWaitMs: number;
  readonly maxDeliver: number;
  readonly maxAckPending: number;
}

export interface JetStreamCommandConsumerEnsureManager {
  readonly consumers: {
    info(stream: string, consumer: string): Promise<Pick<ConsumerInfo, 'config'>>;
    add(stream: string, cfg: Partial<ConsumerConfig>): Promise<unknown>;
    update(stream: string, durable: string, cfg: Partial<ConsumerUpdateConfig>): Promise<unknown>;
  };
}

export type JetStreamCommandConsumerEnsureOutcome = 'created' | 'exists' | 'updated';

export interface JetStreamCommandProcessorOptions extends NatsRuntimeCredentials {
  readonly servers: readonly string[];
  readonly stream: string;
  readonly consumer: string;
  readonly subjectPrefix: string;
  readonly bindings: readonly ApplicationCommandProcessorBinding[];
  readonly connectionName?: string;
  readonly maxAttempts?: number;
  readonly retryDelayMs?: number;
  readonly maxRetryDelayMs?: number;
  readonly concurrency?: number;
  /** Create or reconcile mutable settings on the durable consumer with the processor's own credentials. */
  readonly ensureConsumer?: JetStreamCommandConsumerEnsureConfig;
  readonly databaseUrl?: string;
  readonly logger?: (record: Readonly<Record<string, unknown>>) => void;
}

export type RunningJetStreamCommandProcessor = RunningApplicationCommandProcessor;

const codec = StringCodec();

/**
 * Idempotently creates or updates a durable JetStream command consumer.
 * Preserves existing consumer state and reconciles mutable settings (`filter_subjects`, `ack_wait`,
 * `max_deliver`, `max_ack_pending`) across rolling upgrades without failing on `consumer already exists`.
 */
export async function ensureJetStreamCommandConsumer(
  manager: JetStreamCommandConsumerEnsureManager,
  stream: string,
  consumer: string,
  wanted: JetStreamCommandConsumerEnsureConfig,
): Promise<JetStreamCommandConsumerEnsureOutcome> {
  const createConfig: Partial<ConsumerConfig> = {
    durable_name: consumer,
    ack_policy: AckPolicy.Explicit,
    deliver_policy: DeliverPolicy.All,
    replay_policy: ReplayPolicy.Instant,
    ack_wait: wanted.ackWaitMs * 1_000_000,
    max_deliver: wanted.maxDeliver,
    max_ack_pending: wanted.maxAckPending,
    ...(wanted.filterSubjects.length > 0 ? { filter_subjects: [...wanted.filterSubjects] } : {}),
  };

  const reconcileExisting = async (existing: Pick<ConsumerInfo, 'config'>): Promise<'exists' | 'updated'> => {
    assertCompatibleImmutableConsumerConfig(stream, consumer, existing.config);
    if (matchesMutableCommandConsumerConfig(existing.config, wanted)) {
      return 'exists';
    }
    const updateConfig: Partial<ConsumerUpdateConfig> = {
      ack_wait: wanted.ackWaitMs * 1_000_000,
      max_deliver: wanted.maxDeliver,
      max_ack_pending: wanted.maxAckPending,
    };
    // nats v2 merges cfg into ci.config with Object.assign; explicitly clear any prior singular
    // filter_subject so JSON serialization never sends both filter_subject and filter_subjects (err_code 10138).
    Reflect.set(updateConfig, 'filter_subject', undefined);
    if (wanted.filterSubjects.length > 0) {
      updateConfig.filter_subjects = [...wanted.filterSubjects];
    } else {
      Reflect.set(updateConfig, 'filter_subjects', undefined);
    }
    await manager.consumers.update(stream, consumer, updateConfig);
    return 'updated';
  };

  try {
    const existing = await manager.consumers.info(stream, consumer);
    return await reconcileExisting(existing);
  } catch (cause) {
    if (!isConsumerNotFound(cause)) throw cause;
  }

  try {
    await manager.consumers.add(stream, createConfig);
    return 'created';
  } catch (cause) {
    if (!isConsumerAlreadyExists(cause)) throw cause;
    const existing = await manager.consumers.info(stream, consumer);
    return await reconcileExisting(existing);
  }
}

export async function startJetStreamCommandProcessor(options: JetStreamCommandProcessorOptions): Promise<RunningJetStreamCommandProcessor> {
  validateApplicationCommandProcessorBindings(options.bindings);
  const connection = await connect({
    servers: [...options.servers],
    name: options.connectionName ?? `archimancy-${options.consumer}`,
    ...natsRuntimeCredentials(options, credsAuthenticator),
  });
  try {
    const jetStream = connection.jetstream();
    if (options.ensureConsumer) {
      const outcome = await ensureJetStreamCommandConsumer(
        await connection.jetstreamManager(),
        options.stream,
        options.consumer,
        options.ensureConsumer,
      );
      options.logger?.({ event: 'archimancy-command-consumer-ensure', stream: options.stream, consumer: options.consumer, outcome });
    }
    const consumer = await jetStream.consumers.get(options.stream, options.consumer);
    const messages = await consumer.consume({
      max_messages: Math.max(1, options.concurrency ?? 1),
      abort_on_missing_resource: false,
    });
    const closed = consumeJetStreamCommandMessages(messages, connection, jetStream, options);
    return {
      closed,
      async drain() {
        await messages.close();
        await closed;
        await connection.drain();
      },
    };
  } catch (cause) {
    // A generated worker may retry while JetStream infrastructure is still
    // converging. Never leak the connection opened by a failed consumer setup.
    if (!connection.isClosed()) await connection.close();
    throw cause;
  }
}

export async function handleJetStreamCommandMessage(
  message: Pick<JsMsg, 'ack' | 'data' | 'info' | 'nak' | 'subject' | 'term'>,
  jetStream: Pick<JetStreamClient, 'publish'>,
  options: Pick<JetStreamCommandProcessorOptions, 'bindings' | 'databaseUrl' | 'logger' | 'maxAttempts' | 'maxRetryDelayMs' | 'retryDelayMs' | 'subjectPrefix'>,
): Promise<'acked' | 'retried' | 'terminated'> {
  const outcome = await executeApplicationCommandDelivery(codec.decode(message.data), {
    bindings: options.bindings,
    attempt: Math.max(1, message.info.deliveryCount),
    subject: message.subject,
    ...(options.databaseUrl ? { databaseUrl: options.databaseUrl } : {}),
    ...(options.maxAttempts !== undefined ? { maxAttempts: options.maxAttempts } : {}),
    ...(options.retryDelayMs !== undefined ? { retryDelayMs: options.retryDelayMs } : {}),
    ...(options.maxRetryDelayMs !== undefined ? { maxRetryDelayMs: options.maxRetryDelayMs } : {}),
    ...(options.logger ? { logger: options.logger } : {}),
    // JetStream publishes the dead letter on its own subject before the terminal record.
    beforeTerminalRecord: (bindingId, envelope, error) => publishDeadLetter(jetStream, options.subjectPrefix, bindingId, envelope, error),
  });
  switch (outcome.action) {
    case 'acknowledge':
      message.ack();
      return 'acked';
    case 'retry':
      message.nak(outcome.delayMs);
      return 'retried';
    case 'terminate':
      message.term(outcome.reason === 'invalid-envelope' ? 'invalid archimancy command envelope' : 'unknown archimancy command binding');
      return 'terminated';
    case 'exhausted':
      message.term('archimancy command attempts exhausted');
      return 'terminated';
  }
}

export async function consumeJetStreamCommandMessages(
  messages: ConsumerMessages,
  connection: NatsConnection,
  jetStream: JetStreamClient,
  options: JetStreamCommandProcessorOptions,
): Promise<void> {
  try {
    await consumeWithBoundedConcurrency(messages, options.concurrency ?? 1, async (message) => {
      await handleJetStreamCommandMessage(message, jetStream, options);
    });
  } finally {
    if (!connection.isClosed()) await connection.flush();
  }
}

async function publishDeadLetter(
  jetStream: Pick<JetStreamClient, 'publish'>,
  prefix: string,
  bindingId: string,
  envelope: ApplicationMessageEnvelope<object>,
  error: unknown,
): Promise<void> {
  const deadLetter = {
    ...envelope,
    id: `${envelope.id}:dead-letter`,
    causationId: envelope.id,
    routing: { ...(envelope.routing ?? {}), deadLetterBinding: bindingId, failure: safeErrorMessage(error) },
  };
  const subject = `${prefix}.dead-letter.${subjectToken(bindingId)}`;
  await jetStream.publish(subject, codec.encode(JSON.stringify(deadLetter)), { msgID: deadLetter.id });
}

function subjectToken(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'binding';
}

function safeErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function normalizedFilterSubjects(config: Pick<ConsumerConfig, 'filter_subject' | 'filter_subjects'>): readonly string[] {
  const raw = Array.isArray(config.filter_subjects) && config.filter_subjects.length > 0
    ? config.filter_subjects
    : typeof config.filter_subject === 'string' && config.filter_subject.length > 0
      ? [config.filter_subject]
      : [];
  return [...new Set(raw)].sort();
}

function assertCompatibleImmutableConsumerConfig(stream: string, consumer: string, config: ConsumerConfig): void {
  const mismatches: string[] = [];
  if (config.durable_name !== undefined && config.durable_name !== consumer) {
    mismatches.push(`durable_name=${String(config.durable_name)}`);
  }
  if (config.ack_policy !== AckPolicy.Explicit) {
    mismatches.push(`ack_policy=${String(config.ack_policy)}`);
  }
  if (config.deliver_policy !== DeliverPolicy.All) {
    mismatches.push(`deliver_policy=${String(config.deliver_policy)}`);
  }
  if (config.replay_policy !== ReplayPolicy.Instant) {
    mismatches.push(`replay_policy=${String(config.replay_policy)}`);
  }
  if (mismatches.length > 0) {
    throw new Error(
      `archimancy-command-consumer-incompatible: JetStream consumer ${stream}/${consumer} has incompatible immutable policy (${mismatches.join(', ')}).`,
    );
  }
}

function matchesMutableCommandConsumerConfig(
  config: ConsumerConfig,
  wanted: JetStreamCommandConsumerEnsureConfig,
): boolean {
  const existingSubjects = normalizedFilterSubjects(config);
  const wantedSubjects = [...new Set(wanted.filterSubjects)].sort();
  return config.ack_wait === wanted.ackWaitMs * 1_000_000
    && config.max_deliver === wanted.maxDeliver
    && config.max_ack_pending === wanted.maxAckPending
    && existingSubjects.length === wantedSubjects.length
    && existingSubjects.every((subject, index) => subject === wantedSubjects[index]);
}

function isConsumerNotFound(cause: unknown): boolean {
  return jetStreamErrorCode(cause) === 10014
    || (cause instanceof Error && /consumer not found/iu.test(cause.message));
}

function isConsumerAlreadyExists(cause: unknown): boolean {
  const code = jetStreamErrorCode(cause);
  return code === 10148
    || code === 10013
    || (cause instanceof Error && /consumer already exists|consumer name already in use/iu.test(cause.message));
}
