import { jetstream, jetstreamManager, type JetStreamClient, type JetStreamManager } from '@nats-io/jetstream';
import type { NatsConnection } from '@nats-io/nats-core';
import {
  AuthorizationError,
  credsAuthenticator,
  InvalidArgumentError,
  InvalidSubjectError,
  PermissionViolationError,
  UserAuthenticationExpiredError,
} from '@nats-io/nats-core';
import { connect } from '@nats-io/transport-node';
import type { ApplicationMessageEnvelope } from '@archimancy/archimancy/dsl';
import { ApplicationEventLogRefusalError, isApplicationEventLogRefusal } from '@archimancy/archimancy/event-log-refusal';
import type { ApplicationEventLogPublisher, ApplicationMessageChannel } from '@archimancy/archimancy/event-log-runtime';
import { type NatsRuntimeCredentials, natsRuntimeCredentials } from './credentials.js';
import { describeJetStreamFailure, ensureJetStreamStream } from './stream-ensure.js';

export interface JetStreamEventLogOptions extends NatsRuntimeCredentials {
  readonly servers: readonly string[];
  readonly stream: string;
  readonly subjectPrefix: string;
  readonly connectionName?: string;
  readonly timeoutMs?: number;
  /**
   * Create the stream with these credentials when it does not exist, before verifying it. An existing stream is never
   * altered. Its subjects are `<subjectPrefix>.>`. Each outcome is logged as one bounded line.
   */
  readonly ensureStream?: { readonly replicas?: number };
  readonly logger?: (record: Readonly<Record<string, unknown>>) => void;
}

const textEncoder = new TextEncoder();

export function createJetStreamEventLog(options: JetStreamEventLogOptions): ApplicationEventLogPublisher {
  let connection: NatsConnection | undefined;
  let jetStream: JetStreamClient | undefined;
  let manager: JetStreamManager | undefined;
  let ensuredOutcomeLogged = false;
  const connected = async () => {
    if (connection && jetStream && manager) {
      return { connection, jetStream, manager };
    }
    connection = await connect({
      servers: [...options.servers],
      name: options.connectionName ?? 'archimancy-event-log',
      timeout: options.timeoutMs ?? 5_000,
      ...natsRuntimeCredentials(options, credsAuthenticator),
    });
    jetStream = jetstream(connection);
    manager = await jetstreamManager(connection, options.credentials === undefined ? undefined : { checkAPI: false });
    return { connection, jetStream, manager };
  };
  const verifyStream = async (): Promise<void> => {
    const runtime = await connected();
    if (options.ensureStream) {
      const log = options.logger ?? ((record) => console.log(JSON.stringify(record)));
      try {
        const outcome = await ensureJetStreamStream(runtime.manager, options.stream, {
          subjects: [`${options.subjectPrefix}.>`], replicas: options.ensureStream.replicas ?? 1,
        });
        if (!ensuredOutcomeLogged) { ensuredOutcomeLogged = true; log({ event: 'archimancy-event-log-stream-ensure', stream: options.stream, outcome }); }
      } catch (cause) {
        log({ event: 'archimancy-event-log-stream-ensure', stream: options.stream, outcome: 'failed', ...describeJetStreamFailure(cause) });
        throw cause;
      }
    }
    const info = await runtime.manager.streams.info(options.stream);
    const expected = `${options.subjectPrefix}.>`;
    if (!info.config.subjects?.includes(expected)) {
      throw new ApplicationEventLogRefusalError('archimancy-eventlog-stream-incompatible', `JetStream ${options.stream} must include subject ${expected}. Infrastructure lifecycle belongs to TypeKro; the runtime will not mutate the stream.`);
    }
  };
  const publishEnvelope = async (envelope: ApplicationMessageEnvelope<object>, channel: ApplicationMessageChannel) => {
    const runtime = await connected();
    const subject = eventLogSubject(options.subjectPrefix, envelope, channel);
    const acknowledgement = await runtime.jetStream.publish(subject, textEncoder.encode(JSON.stringify(envelope)), { msgID: envelope.id });
    if (acknowledgement.stream !== options.stream) {
      throw new ApplicationEventLogRefusalError('archimancy-eventlog-stream-mismatch', `Subject ${subject} was acknowledged by ${acknowledgement.stream}, expected ${options.stream}.`);
    }
    return { stream: acknowledgement.stream, sequence: acknowledgement.seq, duplicate: acknowledgement.duplicate, subject, messageId: envelope.id };
  };
  return {
    async verify() {
      try {
        await verifyStream();
      } catch (cause) {
        throw jetStreamEventLogFailure(cause);
      }
    },
    async publish(envelope, channel = 'events') {
      try {
        return await publishEnvelope(envelope, channel);
      } catch (cause) {
        throw jetStreamEventLogFailure(cause);
      }
    },
    async consumerLag(consumer) {
      const runtime = await connected();
      const info = await runtime.manager.consumers.info(options.stream, consumer);
      return { pending: info.num_pending, ackPending: info.num_ack_pending, redelivered: info.num_redelivered };
    },
    async drain() {
      if (!connection) {
        return;
      }
      await connection.drain();
      connection = undefined;
      jetStream = undefined;
      manager = undefined;
    },
  };
}

/**
 * NATS's own error classes that no wait can overcome become event-log
 * refusals: the server refused this workload's credentials or its permission
 * for the subject, or the client refused the subject or message. Connection,
 * timeout and no-responders failures stay transient.
 */
function jetStreamEventLogFailure(cause: unknown): unknown {
  if (isApplicationEventLogRefusal(cause)) return cause;
  let current: unknown = cause;
  for (let depth = 0; depth < 6 && current instanceof Error; depth += 1) {
    if (current instanceof AuthorizationError || current instanceof UserAuthenticationExpiredError) {
      return new ApplicationEventLogRefusalError('archimancy-eventlog-authorization-refused', current.message, { cause });
    }
    if (current instanceof PermissionViolationError) {
      return new ApplicationEventLogRefusalError('archimancy-eventlog-permission-refused', current.message, { cause });
    }
    if (current instanceof InvalidSubjectError || current instanceof InvalidArgumentError) {
      return new ApplicationEventLogRefusalError('archimancy-eventlog-message-refused', current.message, { cause });
    }
    current = current.cause;
  }
  return cause;
}

export function eventLogSubject(prefix: string, envelope: Pick<ApplicationMessageEnvelope<object>, 'contract' | 'partitionKey'>, channel: ApplicationMessageChannel = 'events'): string {
  const contract = natsSubjectToken(envelope.contract.name);
  const version = natsSubjectToken(envelope.contract.version);
  const partition = natsSubjectToken(envelope.partitionKey ?? 'unpartitioned');
  return `${prefix}.${channel}.${contract}.${version}.${partition}`;
}

function natsSubjectToken(value: string): string {
  const normalized = value.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
  return normalized || 'value';
}
