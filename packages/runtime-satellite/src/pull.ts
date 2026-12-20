import type { ApplicationSatelliteMe } from '@archimancy/archimancy';
import type { SatelliteWorkUnit } from './executor.js';
import { SatelliteHubRefused, type SatelliteHubPullChannel, type SatellitePulledDelivery } from './http-channel.js';
import type { SatellitePulledSubscriptionRegistration } from './hub.js';
import { runInSatelliteProviderCallScope } from './provider-operations.js';
import { SatelliteHubUnreachable } from './tether.js';

/** What a pulled handler receives besides its event. */
export interface SatellitePulledHandlerContext {
  readonly me: ApplicationSatelliteMe;
  /** The lease: retries of one event reuse `id`; `attempt` counts failures, never lease expiries. */
  readonly delivery: { readonly id: string; readonly attempt: number; readonly epoch: number; readonly expiresAt: string };
  /** Aborted when the hub answers `SATELLITE_LEASE_LOST` for this delivery. */
  readonly signal: AbortSignal;
}

export interface SatellitePullOptions {
  readonly channel: SatelliteHubPullChannel;
  readonly subscriptions: readonly SatellitePulledSubscriptionRegistration[];
  readonly me: ApplicationSatelliteMe;
  /** Events leased per pull; the hub caps it at 100. */
  readonly max?: number;
  /** Runs each handler, for example inside the install's operation scope so the handler can call local operations. */
  readonly invoke?: <TResult>(subscription: string, delivery: SatellitePulledDelivery, body: () => Promise<TResult>) => Promise<TResult>;
}

function pulledEvent(delivery: SatellitePulledDelivery) {
  const { event } = delivery;
  return Object.freeze({
    id: event.id, sequence: event.sequence, contract: event.contract, payload: event.payload, detail: event.payload,
    partitionKey: event.partitionKey, recordedAt: event.recordedAt, occurredAt: event.recordedAt, source: event.source,
  });
}

/**
 * The satellite half of a pulled subscription (design 3.6.3): pull a batch
 * of leases, run the handler for each in order and acknowledge (or report the
 * failure of) each as it completes. While the batch runs, its unsettled
 * leases are heartbeated at half their length; a lease the hub answers
 * `SATELLITE_LEASE_LOST` for is aborted (its handler sees `signal`) or, if
 * not started, skipped, since the hub may already have offered it elsewhere.
 * A handler is idempotent by its own local receipt, so a lost acknowledgement
 * only costs a redelivery it skips. Offline, a pass finds no work and the
 * loop backs off. A refusal (a revoked install, a subscription its release no
 * longer grants) is reported once through the executor's `onError` and that
 * subscription stops pulling in this process: resending won't change the
 * answer, and a new credential means a new runtime.
 */
export function pulledSubscriptionsUnit(options: SatellitePullOptions): SatelliteWorkUnit {
  const refused = new Set<string>();
  return Object.freeze({
    name: 'pulled-subscriptions',
    async tick() {
      let active = false;
      for (const subscription of options.subscriptions) {
        if (refused.has(subscription.id)) continue;
        let pulled: readonly SatellitePulledDelivery[];
        const pulledAt = Date.now();
        try {
          pulled = (await options.channel.pull({ subscription: subscription.id, ...(options.max ? { max: options.max } : {}) })).deliveries;
        } catch (error) {
          if (error instanceof SatelliteHubUnreachable) return { active: false };
          if (error instanceof SatelliteHubRefused) refused.add(subscription.id);
          throw error;
        }
        if (pulled.length === 0) continue;
        active = true;
        const open = new Map(pulled.map(delivery => [delivery.deliveryId, { delivery, controller: new AbortController() }] as const));
        const heartbeat = leaseHeartbeat(options.channel, subscription.id, open, pulled, pulledAt);
        try {
          for (const delivery of pulled) {
            const lease = open.get(delivery.deliveryId);
            // Lost before it started: the hub may already have offered it to another install.
            if (!lease || lease.controller.signal.aborted) continue;
            let result: { readonly deliveryId: string; readonly epoch: number; readonly outcome: 'acknowledged' | 'failed'; readonly error?: string };
            try {
              // Provider calls are keyed to the event, so every lease of it makes the same calls with the same ids.
              // typecast: the registration's handler is typed by its own contract; the pulled event and context are that contract's shape.
              const run = async () => { await runInSatelliteProviderCallScope({ declaration: subscription.id, execution: `processor:${delivery.event.id}` }, () => subscription.handler(pulledEvent(delivery) as never, Object.freeze({
                me: options.me,
                delivery: { id: delivery.deliveryId, attempt: delivery.attempt, epoch: delivery.epoch, expiresAt: delivery.expiresAt },
                signal: lease.controller.signal,
              }) as never)); };
              await (options.invoke ? options.invoke(subscription.id, delivery, run) : run());
              result = { deliveryId: delivery.deliveryId, epoch: delivery.epoch, outcome: 'acknowledged' };
            } catch (error) {
              result = { deliveryId: delivery.deliveryId, epoch: delivery.epoch, outcome: 'failed', error: error instanceof Error ? `${error.name}: ${error.message}`.slice(0, 1_024) : 'failed' };
            }
            open.delete(delivery.deliveryId);
            try {
              // Settled as it completes, so later leases of the batch don't wait on it.
              await options.channel.acknowledge({ subscription: subscription.id, results: [result] });
            } catch (error) {
              // The leases expire and the hub offers the events again; handlers skip what they already did.
              if (error instanceof SatelliteHubUnreachable) return { active: false };
              throw error;
            }
          }
        } finally {
          await heartbeat.stop();
        }
      }
      return { active };
    },
  });
}

/**
 * Extends a pulled batch's unsettled leases at half the lease length the hub
 * granted (measured on this clock from the pull, at least every second), and
 * aborts each lease the hub reports lost. Unreachable is ignored: the
 * acknowledgement or the next heartbeat tries again.
 */
function leaseHeartbeat(
  channel: SatelliteHubPullChannel,
  subscription: string,
  open: ReadonlyMap<string, { readonly delivery: SatellitePulledDelivery; readonly controller: AbortController }>,
  pulled: readonly SatellitePulledDelivery[],
  pulledAt: number,
): { stop(): Promise<void> } {
  const granted = Math.min(...pulled.map(delivery => Date.parse(delivery.expiresAt) - pulledAt));
  const interval = Math.max(1_000, Number.isFinite(granted) ? granted / 2 : 1_000);
  let beating: Promise<void> | undefined;
  const beat = async () => {
    const leases = [...open.values()];
    if (leases.length === 0) return;
    try {
      const answer = await channel.acknowledge({
        subscription,
        results: leases.map(({ delivery }) => ({ deliveryId: delivery.deliveryId, epoch: delivery.epoch, outcome: 'heartbeat' as const })),
      });
      for (const entry of answer.results) if (entry.result === 'SATELLITE_LEASE_LOST') open.get(entry.deliveryId)?.controller.abort();
    } catch {
      // Unreachable or refused: the lease runs out on its own, and the acknowledgement reports the outcome.
    }
  };
  const timer = setInterval(() => { beating ??= beat().finally(() => { beating = undefined; }); }, interval);
  timer.unref?.();
  return {
    async stop() {
      clearInterval(timer);
      await beating;
    },
  };
}
