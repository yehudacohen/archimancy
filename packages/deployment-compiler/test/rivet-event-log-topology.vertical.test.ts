import type { ApplicationGraph } from '@archimancy/core';
import { readApplicationAwsPlatformOutputs, readApplicationEksProductBindings } from '@archimancy/deployment-contract';
import { describe, expect, it } from 'vitest';
import {
  applicationEventLogTransportSelection,
  applicationRivetEventLogEnvironment,
  generatedRivetEventLogTopologyOptionsSource,
} from '../../compiler/src/application-event-log-runtime-source.js';
import { compileApplicationEksProductPlan } from '../src/eks-product-plan.js';
import { neutralIdentityPlatformOutputs, neutralProductSpec } from './fixtures/eks-product-spec.js';

function rivetPlatformOutputs() {
  const base = neutralIdentityPlatformOutputs();
  return readApplicationAwsPlatformOutputs(JSON.stringify({
    ...base,
    services: {
      ...base.services,
      rivet: {
        namespace: 'platform-rivet',
        service: 'rivet',
        port: 6420,
        pools: ['actors', 'events', 'workflows'],
        credentialsPath: '/platform/rivet/token',
        tenants: [
          {
            product: 'guestbook',
            environment: 'staging',
            credentialsPath: '/guestbook/staging/rivet',
            namespace: 'guestbook-staging',
            pools: ['actors', 'events', 'workflows'],
          },
        ],
      },
    },
  }));
}

describe('EventLog.rivet shards and drainLegacyStream propagation', () => {
  it('propagates shards: 8 and drainLegacyStream: true through eks-product-plan, bindings validation, and compiler runtime source', () => {
    const compiled = compileApplicationEksProductPlan(
      rivetPlatformOutputs(),
      neutralProductSpec({
        uses: {
          actorRuntime: 'rivet',
          eventLog: 'rivet',
        },
        eventLog: {
          shards: 8,
          drainLegacyStream: true,
        },
      }),
    );

    const parsed = readApplicationEksProductBindings(JSON.stringify(compiled.bindings));
    expect(parsed?.eventLog).toMatchObject({
      kind: 'rivet',
      stream: 'GUESTBOOK_STAGING',
      pool: 'events',
      shards: 8,
      drainLegacyStream: true,
    });
    expect(parsed?.eventLog?.kind === 'rivet' ? parsed.eventLog.lanes : undefined).toBeUndefined();

    // Verify compiler runtime source helper emits shards and drainLegacyStream without inventing lanes.
    const providerNode: Extract<ApplicationGraph['nodes'][number], { readonly kind: 'provider' }> = {
      id: 'provider:event-log',
      kind: 'provider',
      name: 'event-log',
      stability: 'stable',
      interface: 'EventLog',
      implementation: 'rivet-event-log',
      config: {
        stream: 'GUESTBOOK_STAGING',
        pool: 'events',
        retentionSeconds: 604_800,
        shards: 8,
        drainLegacyStream: true,
      },
    };
    const transport = applicationEventLogTransportSelection(providerNode);
    expect(transport).toEqual({
      kind: 'rivet',
      retentionSeconds: 604_800,
      shards: 8,
      drainLegacyStream: true,
    });
    if (transport.kind !== 'rivet') throw new Error('Expected Rivet transport.');
    const source = generatedRivetEventLogTopologyOptionsSource(transport);
    expect(source).toContain('shards: 8,');
    expect(source).toContain('drainLegacyStream: true,');
    expect(source).not.toContain('lanes:');
    expect(applicationRivetEventLogEnvironment(providerNode)).toEqual([
      { name: 'ARCHIMANCY_EVENT_TRANSPORT', value: 'rivet' },
      { name: 'ARCHIMANCY_RIVET_STREAM', value: 'GUESTBOOK_STAGING' },
      { name: 'ARCHIMANCY_RIVET_EVENT_POOL', value: 'events' },
      { name: 'ARCHIMANCY_RIVET_EVENT_SHARDS', value: '8' },
      { name: 'ARCHIMANCY_RIVET_EVENT_DRAIN_LEGACY', value: 'true' },
    ]);
  });

  it('rejects invalid eventLog topology settings and non-rivet eventLog options', () => {
    expect(() =>
      compileApplicationEksProductPlan(
        rivetPlatformOutputs(),
        neutralProductSpec({
          uses: { eventLog: 'jetstream' },
          eventLog: { shards: 8 },
        }),
      ),
    ).toThrow('PRODUCT_EVENT_LOG_INVALID');

    expect(() =>
      compileApplicationEksProductPlan(
        rivetPlatformOutputs(),
        neutralProductSpec({
          uses: { actorRuntime: 'rivet', eventLog: 'rivet' },
          eventLog: { shards: 0 },
        }),
      ),
    ).toThrow('PRODUCT_EVENT_LOG_INVALID');

    expect(() =>
      compileApplicationEksProductPlan(
        rivetPlatformOutputs(),
        neutralProductSpec({
          uses: { actorRuntime: 'rivet', eventLog: 'rivet' },
          eventLog: { lanes: ['hot', 'hot'] },
        }),
      ),
    ).toThrow('PRODUCT_EVENT_LOG_INVALID');
  });
});
