import type { SatelliteOutbox } from './store.js';
import {
  SatelliteHubUnreachable,
  type SatelliteRelayBatch,
  type SatelliteRelayEvent,
  type SatelliteRelayOutcome,
  type SatelliteTether,
  satelliteRelayEvent,
  satelliteRelayProtocol,
} from './tether.js';

export interface SatelliteRelayResult {
  /** Batches sent, including a heartbeat. */
  readonly batches: number;
  /** Events the hub answered with a final outcome, by outcome. */
  readonly outcomes: Readonly<Partial<Record<Exclude<SatelliteRelayOutcome, 'retry'>, readonly string[]>>>;
  /** Events kept local by the relay manifest and marked without leaving the machine. */
  readonly keptLocal: readonly string[];
  /**
   * Events whose batch alone would exceed the hub's request cap: the hub
   * can't take them, so they are rejected locally and marked without
   * leaving the machine.
   */
  readonly oversized: readonly string[];
  /**
   * The event the hub answered `retry` and every later event of its batch.
   * They stay queued in order, and the pass stopped there, so nothing after
   * them reached the hub out of order (design 3.6.2).
   */
  readonly retrying: readonly string[];
  /** Set when the hub was unreachable; everything not yet answered stays queued. */
  readonly stoppedBy?: SatelliteHubUnreachable;
}

export interface SatelliteRelayState {
  /** When the last batch (or heartbeat) was sent; drives the heartbeat. */
  lastSentAt?: number;
}

function jsonBytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value), 'utf8');
}

/** The serialized batch around its events, at its longest `through` and `sentAt`. */
function batchEnvelopeBytes(release: string): number {
  return jsonBytes({
    protocol: satelliteRelayProtocol, release, through: Number.MAX_SAFE_INTEGER, empty: false,
    sentAt: new Date(8.64e15).toISOString(), events: [],
  } satisfies SatelliteRelayBatch);
}

/**
 * Drains the outbox to the hub (design 3.6.2): local-sequence order, batches
 * of at most 500 events whose whole serialized request stays within the
 * tether's byte budget (the hub's body cap), one batch in flight, an empty heartbeat
 * batch when idle. Every outcome before the first `retry` is final and marked;
 * the pass stops at that `retry`, so the next pass resends from it and order
 * per install holds. Events outside the relay manifest are marked without
 * leaving the machine.
 */
export async function relaySatelliteOutbox(outbox: SatelliteOutbox, tether: SatelliteTether, state: SatelliteRelayState = {}): Promise<SatelliteRelayResult> {
  const outcomes: Partial<Record<Exclude<SatelliteRelayOutcome, 'retry'>, string[]>> = {};
  const keptLocal: string[] = [];
  const oversized: string[] = [];
  let retrying: string[] = [];
  let batches = 0;
  const finish = (stoppedBy?: SatelliteHubUnreachable): SatelliteRelayResult => ({
    batches, outcomes, keptLocal, oversized, retrying, ...(stoppedBy ? { stoppedBy } : {}),
  });
  // What the events of one batch may take: the request cap less the batch around them.
  const budget = tether.maxBatchBytes - batchEnvelopeBytes(tether.release);
  const send = async (events: readonly SatelliteRelayEvent[], empty: boolean) => {
    const batch: SatelliteRelayBatch = {
      protocol: satelliteRelayProtocol, release: tether.release, through: await outbox.through(),
      empty, sentAt: tether.now().toISOString(), events,
    };
    const response = await tether.channel.relay(batch);
    batches += 1;
    state.lastSentAt = tether.now().getTime();
    if (response.results.length !== events.length || response.results.some((result, index) => result.id !== events[index]?.id)) {
      throw new Error('SATELLITE_RELAY_RESPONSE_INVALID: the hub must answer every event of the batch once, in batch order.');
    }
    return response.results;
  };
  try {
    for (;;) {
      const entries = await outbox.read(tether.maxBatchEvents);
      const local = entries.filter(entry => !tether.relays(entry.envelope.contract));
      if (local.length > 0) {
        await outbox.mark(local.map(entry => entry.envelope.id));
        keptLocal.push(...local.map(entry => entry.envelope.id));
      }
      const events: SatelliteRelayEvent[] = [];
      const tooLarge: string[] = [];
      let bytes = 0;
      for (const entry of entries) {
        if (!tether.relays(entry.envelope.contract)) continue;
        const event = satelliteRelayEvent(entry);
        const size = jsonBytes(event);
        if (size > budget) {
          // No batch can carry it: resending would be refused forever.
          if (events.length > 0) break;
          tooLarge.push(event.id);
          continue;
        }
        // Events are joined by commas inside the batch.
        const added = size + (events.length > 0 ? 1 : 0);
        if (bytes + added > budget) break;
        events.push(event);
        bytes += added;
      }
      if (tooLarge.length > 0) {
        await outbox.mark(tooLarge);
        oversized.push(...tooLarge);
      }
      if (events.length === 0) {
        if (local.length > 0 || tooLarge.length > 0) continue;
        const due = state.lastSentAt === undefined || tether.now().getTime() - state.lastSentAt >= tether.heartbeatMs;
        if (due) await send([], true);
        return finish();
      }
      const remaining = (await outbox.pending()) - events.length;
      const results = await send(events, remaining <= 0);
      const firstRetry = results.findIndex(result => result.outcome === 'retry');
      const final = firstRetry === -1 ? results : results.slice(0, firstRetry);
      await outbox.mark(final.map(result => result.id));
      for (const result of final) {
        const { outcome } = result;
        if (outcome === 'retry') continue;
        const ids = outcomes[outcome] ?? [];
        ids.push(result.id);
        outcomes[outcome] = ids;
      }
      if (firstRetry !== -1) {
        // Answers after the first retry are not trusted as final: the hub
        // must hold them back too, and they are resent from here next pass.
        retrying = results.slice(firstRetry).map(result => result.id);
        return finish();
      }
    }
  } catch (error) {
    if (error instanceof SatelliteHubUnreachable) return finish(error);
    throw error;
  }
}
