import { applicationCommandPrincipal } from '@archimancy/archimancy';
import type { ApplicationMessageEnvelope } from '@archimancy/archimancy/dsl';

/**
 * Raised when the hub can't be reached. Hub queries and operations fail fast
 * with it (design 3.2.1); the relay stops and leaves every event queued.
 */
export class SatelliteHubUnreachable extends Error {
  readonly code = 'SATELLITE_HUB_UNREACHABLE';
  constructor(readonly member: string, readonly since: string, options?: { readonly cause?: unknown }) {
    super(`The hub is unreachable for ${member} since ${since}.`, options);
    this.name = 'SatelliteHubUnreachable';
  }
}

export const satelliteRelayProtocol = 'archimancy.satellite-relay/v1';

/** One relayed event (design 3.6.2). */
export interface SatelliteRelayEvent {
  /** The kernel's deterministic envelope id; with the install id, the hub's dedupe key. */
  readonly id: string;
  /** The install's local sequence: commit order, not gap-free, never the dedupe key. */
  readonly localSequence: number;
  readonly contract: { readonly name: string; readonly version: string };
  readonly payload: object;
  /** The satellite's commit time. Advisory: the hub orders and authorizes by its own clock. */
  readonly occurredAt: string;
  readonly partitionKey?: string;
  /**
   * The local principal that acted, read from the envelope's trusted context.
   * Attribution only (3.2): the hub records `local:<install>:<id>` as the
   * causal principal, and it grants nothing.
   */
  readonly principal?: { readonly id: string };
}

/** One batch. Stage C signs the request with the install key (3.6.1). */
export interface SatelliteRelayBatch {
  readonly protocol: typeof satelliteRelayProtocol;
  readonly release: string;
  /** Highest local sequence committed when the batch was sent. */
  readonly through: number;
  /** True when this batch leaves the outbox empty. An empty batch is the heartbeat. */
  readonly empty: boolean;
  readonly sentAt: string;
  readonly events: readonly SatelliteRelayEvent[];
}

/** Per-event answer. Everything but `retry` is final for the satellite. */
export type SatelliteRelayOutcome = 'accepted' | 'duplicate' | 'rejected' | 'quarantined' | 'conflict' | 'retry';

export interface SatelliteRelayResponse {
  readonly results: readonly { readonly id: string; readonly outcome: SatelliteRelayOutcome; readonly code?: string }[];
}

/**
 * The transport to the hub's relay route. Stage C implements it over HTTPS
 * with the install certificate and a request signature; tests use the fake
 * hub. Throws `SatelliteHubUnreachable` when the hub can't be reached.
 */
export interface SatelliteHubChannel {
  relay(batch: SatelliteRelayBatch): Promise<SatelliteRelayResponse>;
}

export interface SatelliteTetherOptions {
  readonly channel: SatelliteHubChannel;
  readonly release: string;
  /**
   * The relay manifest: contract names this release may emit to the hub (the
   * `emit` entries of its inferred grant). Other events stay local and are
   * marked relayed without leaving the machine.
   */
  readonly relayContracts: readonly string[];
  readonly maxBatchEvents?: number;
  /** The whole serialized batch request, at most the hub's 1 MiB body cap. */
  readonly maxBatchBytes?: number;
  /** Send an empty batch after this long with nothing to relay. */
  readonly heartbeatMs?: number;
  readonly now?: () => Date;
}

export interface SatelliteTether {
  readonly channel: SatelliteHubChannel;
  readonly release: string;
  readonly maxBatchEvents: number;
  readonly maxBatchBytes: number;
  readonly heartbeatMs: number;
  relays(contract: { readonly name: string }): boolean;
  now(): Date;
}

export function createSatelliteTether(options: SatelliteTetherOptions): SatelliteTether {
  if (!options.release.trim()) throw new Error('SATELLITE_TETHER_INVALID: the tether needs the release it relays for.');
  const contracts = new Set(options.relayContracts);
  return Object.freeze({
    channel: options.channel,
    release: options.release,
    maxBatchEvents: Math.min(options.maxBatchEvents ?? 500, 500),
    maxBatchBytes: Math.min(options.maxBatchBytes ?? 1_048_576, 1_048_576),
    heartbeatMs: options.heartbeatMs ?? 60_000,
    relays: (contract: { readonly name: string }) => contracts.has(contract.name),
    now: options.now ?? (() => new Date()),
  });
}

/** One unrelayed entry as an outbox store holds it. */
export interface SatelliteOutboxEntry {
  readonly localSequence: number;
  readonly envelope: ApplicationMessageEnvelope<object>;
}

export function satelliteRelayEvent(entry: SatelliteOutboxEntry): SatelliteRelayEvent {
  const { envelope } = entry;
  const principal = applicationCommandPrincipal(envelope.trustedContext);
  return Object.freeze({
    id: envelope.id,
    localSequence: entry.localSequence,
    contract: { name: envelope.contract.name, version: envelope.contract.version },
    payload: envelope.payload,
    occurredAt: envelope.recordedAt,
    ...(envelope.partitionKey ? { partitionKey: envelope.partitionKey } : {}),
    ...(principal ? { principal: { id: principal.id } } : {}),
  });
}
