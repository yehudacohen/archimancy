import { describe, expect, test } from 'vitest';
import {
  ApplicationNetworkUnavailableError,
  bindApplicationNetworkRuntime,
  Network,
} from '../src/application-network.js';

describe('Network.named(name, { egress }) token (G16)', () => {
  test('generates default-deny firewall rules from model-shaped egress sources and refuses unbound opaque sources', async () => {
    const approvedHostsModel = {
      async list() {
        return [
          { value: { host: 'warehouse.internal.test', port: 443, protocols: ['https' as const], pinnedAddresses: [{ address: '10.20.30.40', family: 4 as const }] } },
        ];
      },
    };
    const internal = Network.named('internal', { egress: approvedHostsModel });
    expect(internal.kind).toBe('applicationNetwork');
    expect(internal.name).toBe('internal');

    const plan = await internal.firewallRules();
    expect(plan.defaultPolicy).toBe('deny');
    expect(plan.allows({ host: 'warehouse.internal.test', port: 443, protocol: 'https', address: '10.20.30.40' })).toBe(true);
    expect(plan.allows({ host: 'other.internal.test', port: 443, protocol: 'https' })).toBe(false);
    expect(plan.kubernetesEgress[0]).toEqual({
      host: 'warehouse.internal.test',
      ports: [{ protocol: 'TCP', port: 443 }],
      cidrs: ['10.20.30.40/32'],
    });

    // Opaque model without a bound runtime fails closed.
    const opaque = Network.named('opaque-net', { egress: { table: 'approved_hosts' } });
    await expect(opaque.fetch('https://warehouse.internal.test/')).rejects.toBeInstanceOf(ApplicationNetworkUnavailableError);

    // Binding a runtime routes fetch through the bound handler and cleans up on unbind.
    const seen: string[] = [];
    const unbind = bindApplicationNetworkRuntime('opaque-net', {
      fetch: async (input) => {
        seen.push(String(input));
        return new Response('ok', { status: 200 });
      },
    });
    try {
      const response = await opaque.fetch('https://warehouse.internal.test/ping');
      expect(response.status).toBe(200);
      expect(seen).toEqual(['https://warehouse.internal.test/ping']);
    } finally {
      unbind();
    }
    await expect(opaque.fetch('https://warehouse.internal.test/ping')).rejects.toBeInstanceOf(ApplicationNetworkUnavailableError);
  });
});
