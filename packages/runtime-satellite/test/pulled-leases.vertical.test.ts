// The satellite half of pulled delivery (design 3.6.3): each lease is acknowledged as its handler
// completes, unsettled leases are heartbeated, and a lease the hub reports lost is aborted or skipped.
import { describe, expect, test } from 'vitest';
import type { SatelliteHubPullChannel, SatellitePulledDelivery } from '../src/http-channel.js';
import { pulledSubscriptionsUnit } from '../src/pull.js';

function delivery(id: string, leaseMs: number): SatellitePulledDelivery {
  return {
    deliveryId: id, epoch: 1, attempt: 1, expiresAt: new Date(Date.now() + leaseMs).toISOString(),
    event: { id, sequence: 1, contract: { name: 'neutral.item-changed', version: 'v1' }, payload: {}, partitionKey: id, recordedAt: new Date().toISOString(), source: { kind: 'hub', id: 'neutral.item-changed' } },
  };
}

describe('pulled leases on the satellite', () => {
  test('each lease is settled as it completes; a lease the heartbeat finds lost aborts its handler, and one not started is skipped', async () => {
    const settled: { readonly outcome: string; readonly ids: readonly string[] }[] = [];
    let pulls = 0;
    const channel: SatelliteHubPullChannel = {
      async pull() {
        pulls += 1;
        return { deliveries: pulls === 1 ? [delivery('d-1', 2_000), delivery('d-2', 2_000)] : [] };
      },
      async acknowledge(request) {
        settled.push({ outcome: request.results[0]?.outcome ?? '', ids: request.results.map(result => result.deliveryId) });
        // The hub gave both leases to another install meanwhile.
        return { results: request.results.map(result => ({ deliveryId: result.deliveryId, result: result.outcome === 'heartbeat' ? 'SATELLITE_LEASE_LOST' as const : 'ok' as const })) };
      },
    };
    const handled: string[] = [];
    const aborted: string[] = [];
    const unit = pulledSubscriptionsUnit({
      channel, me: { install: { id: 'install-1', release: 'r1', labels: {}, timezone: 'UTC' }, operator: { id: 'operator-1', kind: 'human', role: 'field-operator' } },
      // typecast: minimal test subscription fixture exercising only the lease heartbeat/abort handler path.
      subscriptions: [{
        id: 'neutral-satellite.items',
        handler: async (event: { readonly id: string }, context: { readonly signal: AbortSignal }) => {
          handled.push(event.id);
          // A slow handler: it stops when its lease is lost.
          await new Promise<void>((resolve) => {
            const timeout = setTimeout(resolve, 3_000);
            context.signal.addEventListener('abort', () => {
              aborted.push(event.id);
              clearTimeout(timeout);
              resolve();
            });
          });
        },
      } as never],
    });
    expect(await unit.tick?.()).toEqual({ active: true });
    expect(handled).toEqual(['d-1']);
    expect(aborted).toEqual(['d-1']);
    expect(settled).toEqual([
      { outcome: 'heartbeat', ids: ['d-1', 'd-2'] },
      { outcome: 'acknowledged', ids: ['d-1'] },
    ]);
  }, 10_000);
});
