import { createHash } from 'node:crypto';
import {
  type ApplicationTelemetryEnvelopeV1,
  CanonicalJsonV1Error,
  type CanonicalJsonV1Policy,
  canonicalJsonCompatibleV1Policy,
  canonicalJsonV1String,
  validateApplicationTelemetryEnvelopeV1,
} from '@archimancy/core';
import { defaultApplicationEventLogAdapters } from '@archimancy/archimancy/event-log-transports';
import { runApplicationTelemetryBoundary } from './application-telemetry-runtime.js';
import type { ApplicationMessageEnvelope } from './dsl.js';
import { ApplicationEventLogRefusalError } from './event-log-refusal.js';

export interface EventLogPublishAcknowledgement {
  readonly stream: string;
  /** Provider-native durable position. Kinesis sequence numbers exceed JS safe integers. */
  readonly sequence: number | string;
  readonly duplicate: boolean;
  readonly subject: string;
  readonly messageId: string;
}

export type ApplicationMessageChannel = 'commands' | 'events' | 'dead-letter';

export interface ApplicationEventLogConsumerLag {
  readonly pending: number;
  readonly ackPending: number;
  readonly redelivered: number;
}

/**
 * Provider-neutral runtime contract used by gateways, processors, and outbox
 * relays. Infrastructure/provider selection happens in the application graph;
 * generated runtime entrypoints inject the matching implementation.
 *
 * `verify` and `publish` reject with an `ApplicationEventLogRefusalError`
 * when the provider's own error taxonomy says waiting cannot make the
 * publication succeed. Every other rejection may be transient.
 */
export interface ApplicationEventLogPublisher {
  verify(): Promise<void>;
  publish(envelope: ApplicationMessageEnvelope<object>, channel?: ApplicationMessageChannel): Promise<EventLogPublishAcknowledgement>;
  /**
   * Optional batched publish preserving input order in the returned acknowledgements.
   * When omitted, callers fall back to sequential per-message `publish()`.
   */
  publishBatch?(
    envelopes: readonly ApplicationMessageEnvelope<object>[],
    channel?: ApplicationMessageChannel,
  ): Promise<readonly EventLogPublishAcknowledgement[]>;
  consumerLag(consumer: string): Promise<ApplicationEventLogConsumerLag>;
  drain(): Promise<void>;
}

/** One durable, versioned event subscription owned by a generated worker. */
export interface ApplicationEventConsumerBinding {
  readonly bindingId: string;
  readonly contract: { readonly name: string; readonly version: string };
  /** Resolve only after every authoritative side effect of this fact is durable. */
  execute(envelope: ApplicationMessageEnvelope<object>): Promise<unknown>;
}

export interface ApplicationEventDeliveryAttempt {
  /** One-based physical delivery attempt, restored from the provider authority. */
  readonly attempt: number;
  readonly transport: 'jetstream' | 'kinesis' | 'rivet';
  /** Explicit replay is reserved for providers that can prove replay from durable state. */
  readonly invocation?: 'live' | 'replay' | 'retry';
}

const applicationMessageDigestCanonicalJsonV1Policy: CanonicalJsonV1Policy = Object.freeze({
  ...canonicalJsonCompatibleV1Policy,
  name: 'application-message-semantic-digest',
});

/**
 * Digest the exact JSON value of a persisted envelope or delivered message.
 * The shared v1 codec supplies code-unit key ordering across JSONB and broker
 * observations; locale collation cannot change semantic message identity.
 */
export function canonicalApplicationMessageDigest(value: unknown): string {
  let canonical: string;
  try {
    canonical = canonicalJsonV1String(value, applicationMessageDigestCanonicalJsonV1Policy);
  } catch (cause) {
    if (!(cause instanceof CanonicalJsonV1Error)) throw cause;
    // Preserve the public message boundary's value-free diagnostics. The
    // shared codec's structural path is not part of this observation API.
    if (cause.code === 'CANONICAL_JSON_NON_FINITE_NUMBER') {
      throw new Error('Application message digest rejects non-finite numbers.');
    }
    if (cause.code === 'CANONICAL_JSON_UNDEFINED' && cause.path === '$') {
      throw new Error('Application message digest requires a JSON value.');
    }
    throw new Error('Application message digest rejects non-JSON values.');
  }
  return `sha256:${createHash('sha256').update(canonical).digest('hex')}`;
}

/**
 * Executes one admitted broker delivery under the canonical event boundary.
 *
 * Transport adapters own durable attempt/checkpoint mechanics. This shared
 * execution seam owns semantic event identity, validates the internal producer
 * carrier, and prevents every provider from inventing a different trace shape.
 * Invalid telemetry is discarded and can never fail or alter event delivery.
 */
export async function executeApplicationEventConsumerBinding(
  binding: ApplicationEventConsumerBinding,
  envelope: ApplicationMessageEnvelope<object>,
  delivery: ApplicationEventDeliveryAttempt,
): Promise<unknown> {
  if (!Number.isSafeInteger(delivery.attempt) || delivery.attempt < 1) {
    throw new Error('Application event delivery attempt must be a positive safe integer.');
  }
  const telemetry = applicationEventProducerTelemetry(envelope.telemetry);
  const admittedEnvelope = telemetry || envelope.telemetry === undefined
    ? envelope
    : withoutApplicationEventTelemetry(envelope);
  const contract = `${binding.contract.name}.${binding.contract.version}`;
  return runApplicationTelemetryBoundary({
    kind: 'event',
    identity: binding.bindingId,
    execution: `event:${binding.bindingId}:${envelope.id}`,
    definition: contract,
    instance: envelope.id,
    occurrence: envelope.id,
    attempt: delivery.attempt,
    invocation: delivery.invocation ?? (delivery.attempt > 1 ? 'retry' : 'live'),
    relationship: 'asynchronous',
    links: telemetry ? [telemetry] : [],
    attributes: {
      'archimancy.event.contract': contract,
      'archimancy.event.transport': delivery.transport,
    },
  }, () => binding.execute(admittedEnvelope));
}

function applicationEventProducerTelemetry(
  value: unknown,
): ApplicationTelemetryEnvelopeV1 | undefined {
  if (value === undefined) return undefined;
  try {
    validateApplicationTelemetryEnvelopeV1(value);
    return value;
  } catch {
    return undefined;
  }
}

function withoutApplicationEventTelemetry(
  envelope: ApplicationMessageEnvelope<object>,
): ApplicationMessageEnvelope<object> {
  const { telemetry: _telemetry, ...admitted } = envelope;
  return admitted;
}

export interface RunningApplicationEventConsumer {
  readonly closed: Promise<void>;
  drain(): Promise<void>;
}

export interface ApplicationEventLogEnvironmentOptions {
  /** Stable workload identity used only for provider connection diagnostics. */
  readonly connectionName: string;
  readonly environment?: Readonly<Record<string, string | undefined>>;
  /** Author-time JetStream defaults used by direct calls outside a generated host. */
  readonly nats?: {
    readonly servers?: readonly string[];
    readonly stream?: string;
    readonly subjectPrefix?: string;
  };
}

export interface ApplicationEventLogAdapterLoader {
  nats(options: {
    readonly servers: readonly string[];
    readonly stream: string;
    readonly subjectPrefix: string;
    readonly connectionName: string;
    readonly token?: string;
    readonly user?: string;
    readonly pass?: string;
  }): Promise<ApplicationEventLogPublisher>;
  kinesis(options: {
    readonly streamName: string;
    readonly checkpointTable?: string;
    readonly region?: string;
    readonly endpoint?: string;
  }): Promise<ApplicationEventLogPublisher>;
  /**
   * Supplied only by runtimes whose deployment selected Rivet. The default
   * loader deliberately omits it: RivetKit hosts actors through a native
   * addon that must not enter every generated runtime bundle.
   */
  rivet?(options: {
    readonly endpoint: string;
    readonly namespace: string;
    /** The engine node pool hosting the streams; never the application actors' pool. */
    readonly pool: string;
    readonly stream: string;
    readonly token?: string;
  }): Promise<ApplicationEventLogPublisher>;
}

/**
 * Creates a lazy provider-neutral event-log publisher from deployment-projected
 * runtime bindings. Provider packages stay out of application source while a
 * direct model call can still use its authored JetStream defaults.
 */
export function createApplicationEventLogPublisherFromEnvironment(
  options: ApplicationEventLogEnvironmentOptions,
  adapters: ApplicationEventLogAdapterLoader = defaultApplicationEventLogAdapters,
): ApplicationEventLogPublisher {
  return createApplicationEventLogPublisherFromEnvironmentWithAdapters(options, adapters);
}

/**
 * Generated runtimes use this required-adapter form so their deployment target
 * contributes exactly one transport implementation. Keeping the author-time
 * convenience default out of this call graph lets bundlers remove every
 * unselected provider SDK without changing the provider-neutral runtime API.
 */
export function createApplicationEventLogPublisherFromEnvironmentWithAdapters(
  options: ApplicationEventLogEnvironmentOptions,
  adapters: ApplicationEventLogAdapterLoader,
): ApplicationEventLogPublisher {
  const environment = options.environment ?? process.env;
  let resolved: Promise<ApplicationEventLogPublisher> | undefined;
  const publisher = () => {
    resolved ??= resolveApplicationEventLogPublisher(options, environment, adapters);
    return resolved;
  };
  return {
    async verify() { await (await publisher()).verify(); },
    async publish(envelope, channel) { return (await publisher()).publish(envelope, channel); },
    async consumerLag(consumer) { return (await publisher()).consumerLag(consumer); },
    async drain() { await (await publisher()).drain(); },
  };
}

async function resolveApplicationEventLogPublisher(
  options: ApplicationEventLogEnvironmentOptions,
  environment: Readonly<Record<string, string | undefined>>,
  adapters: ApplicationEventLogAdapterLoader,
): Promise<ApplicationEventLogPublisher> {
  const transport = environment.ARCHIMANCY_EVENT_TRANSPORT
    ?? (environment.ARCHIMANCY_EVENT_LOG_PROVIDER === 'kinesis' ? 'kinesis' : 'nats');
  if (transport === 'kinesis') {
    const region = environment.AWS_REGION ?? environment.AWS_DEFAULT_REGION;
    return adapters.kinesis({
      streamName: requiredEventLogEnvironment(environment, 'ARCHIMANCY_KINESIS_STREAM'),
      ...(environment.ARCHIMANCY_KINESIS_CHECKPOINT_TABLE ? { checkpointTable: environment.ARCHIMANCY_KINESIS_CHECKPOINT_TABLE } : {}),
      ...(region ? { region } : {}),
      ...(environment.ARCHIMANCY_AWS_ENDPOINT ? { endpoint: environment.ARCHIMANCY_AWS_ENDPOINT } : {}),
    });
  }
  if (transport === 'rivet') {
    if (!adapters.rivet) {
      throw invalidEventLogBinding('ARCHIMANCY_EVENT_TRANSPORT=rivet requires a runtime that supplies the @archimancy/runtime-rivet event-log adapter.');
    }
    const endpoint = requiredEventLogEnvironment(environment, 'ARCHIMANCY_RIVET_ENDPOINT');
    validateRivetEndpoint(endpoint);
    return adapters.rivet({
      endpoint,
      namespace: environment.ARCHIMANCY_RIVET_NAMESPACE ?? 'default',
      pool: environment.ARCHIMANCY_RIVET_EVENT_POOL ?? 'events',
      stream: requiredEventLogEnvironment(environment, 'ARCHIMANCY_RIVET_STREAM'),
      ...(environment.ARCHIMANCY_RIVET_TOKEN ? { token: environment.ARCHIMANCY_RIVET_TOKEN } : {}),
    });
  }
  if (transport !== 'nats') throw invalidEventLogBinding(`Unsupported ARCHIMANCY_EVENT_TRANSPORT ${JSON.stringify(transport)}; expected nats, kinesis, or rivet.`);
  const servers = environment.ARCHIMANCY_NATS_SERVERS
    ? parseEventLogServers(environment.ARCHIMANCY_NATS_SERVERS)
    : options.nats?.servers;
  if (!servers?.length) throw invalidEventLogBinding('Missing required event-log binding ARCHIMANCY_NATS_SERVERS.');
  validateEventLogServers(servers);
  return adapters.nats({
    servers,
    stream: environment.ARCHIMANCY_NATS_STREAM ?? options.nats?.stream ?? 'ARCHIMANCY_EVENTS',
    subjectPrefix: environment.ARCHIMANCY_NATS_SUBJECT_PREFIX ?? options.nats?.subjectPrefix ?? 'archimancy',
    connectionName: options.connectionName,
    ...(environment.ARCHIMANCY_NATS_TOKEN ? { token: environment.ARCHIMANCY_NATS_TOKEN } : {}),
    ...(environment.ARCHIMANCY_NATS_USER ? { user: environment.ARCHIMANCY_NATS_USER, pass: environment.ARCHIMANCY_NATS_PASSWORD ?? '' } : {}),
  });
}

function validateRivetEndpoint(endpoint: string): void {
  let url: URL;
  try { url = new URL(endpoint); } catch (cause) {
    throw invalidEventLogBinding('ARCHIMANCY_RIVET_ENDPOINT must be an absolute http(s) URL.', cause);
  }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password
    || endpoint.includes('${') || endpoint.includes('__KUBERNETES_REF___')) {
    throw invalidEventLogBinding('ARCHIMANCY_RIVET_ENDPOINT must be an absolute http(s) URL without embedded credentials.');
  }
}

function parseEventLogServers(source: string): readonly string[] {
  let parsed: unknown;
  try { parsed = JSON.parse(source); } catch (cause) {
    throw invalidEventLogBinding('ARCHIMANCY_NATS_SERVERS must be a JSON array of non-empty URLs.', cause);
  }
  validateEventLogServers(parsed);
  return parsed;
}

function validateEventLogServers(value: unknown): asserts value is readonly string[] {
  if (!Array.isArray(value) || value.length === 0 || value.some((server) =>
    typeof server !== 'string' || server.trim().length === 0
    || server.includes('${') || server.includes('__KUBERNETES_REF___'))) {
    throw invalidEventLogBinding('ARCHIMANCY_NATS_SERVERS must be a JSON array of non-empty URLs.');
  }
}

function requiredEventLogEnvironment(environment: Readonly<Record<string, string | undefined>>, name: string): string {
  const value = environment[name];
  if (!value) throw invalidEventLogBinding(`Missing required event-log binding ${name}.`);
  return value;
}

/** A workload whose event-log binding is missing or malformed cannot publish until it is redeployed. */
function invalidEventLogBinding(detail: string, cause?: unknown): ApplicationEventLogRefusalError {
  return new ApplicationEventLogRefusalError('archimancy-eventlog-binding-invalid', detail, cause === undefined ? undefined : { cause });
}
