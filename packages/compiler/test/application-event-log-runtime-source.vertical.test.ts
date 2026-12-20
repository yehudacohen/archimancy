import { runInNewContext } from 'node:vm';
import type { ApplicationGraph, JsonObject } from '@archimancy/core';
import { describe, expect, it } from 'vitest';
import {
  applicationEventLogTransportSelection,
  type ApplicationRuntimeExecutionTarget,
  generatedApplicationEventLogPublisherSource,
  generatedApplicationEventLogServersSource,
} from '../src/application-event-log-runtime-source.js';

describe('generated target-native event-log publishers', () => {
  const cases: ReadonlyArray<readonly [
    ApplicationRuntimeExecutionTarget,
    string,
    string,
    string,
    string,
  ]> = [
    ['kubernetes', '@archimancy/runtime-nats/event-log', 'ARCHIMANCY_NATS_STREAM', '@archimancy/runtime-aws/kinesis', 'ARCHIMANCY_KINESIS_STREAM'],
    ['local', '@archimancy/runtime-nats/event-log', 'ARCHIMANCY_NATS_STREAM', '@archimancy/runtime-aws/kinesis', 'ARCHIMANCY_KINESIS_STREAM'],
    ['aws-local', '@archimancy/runtime-aws/kinesis', 'ARCHIMANCY_KINESIS_STREAM', '@archimancy/runtime-nats/event-log', 'ARCHIMANCY_NATS_STREAM'],
    ['aws', '@archimancy/runtime-aws/kinesis', 'ARCHIMANCY_KINESIS_STREAM', '@archimancy/runtime-nats/event-log', 'ARCHIMANCY_NATS_STREAM'],
  ];

  it.each(cases)(
    'emits only the %s transport',
    (executionTarget, expectedImport, expectedEnvironment, excludedImport, excludedEnvironment) => {
      const generated = generatedApplicationEventLogPublisherSource({
        executionTarget,
        variableName: 'events',
        connectionName: 'proof',
      });

      expect(generated.importSource).toContain(expectedImport);
      expect(generated.declarationSource).toContain(expectedEnvironment);
      expect(`${generated.importSource}\n${generated.declarationSource}`).not.toContain(excludedImport);
      expect(generated.declarationSource).not.toContain(excludedEnvironment);
    },
  );

  it.each([
    ['${schema.spec.eventLogServer}'],
    ['__KUBERNETES_REF___schema___spec.eventLogServer__'],
    ['nats://events:4222', '${schema.spec.eventLogServer}'],
    ['nats://events:4222', '__KUBERNETES_REF___schema___spec.eventLogServer__'],
    ['nats://${schema.spec.host}:4222'],
    ['   '],
  ])('denies symbolic servers %j in the generated publisher before construction', (...servers) => {
    const generated = generatedApplicationEventLogPublisherSource({ executionTarget: 'local', variableName: 'events', connectionName: 'proof' });
    const calls: unknown[] = [];
    expect(() => runInNewContext(generated.declarationSource, {
      requiredEnv: () => JSON.stringify(servers), process: { env: {} },
      createJetStreamEventLog: (options: unknown) => { calls.push(options); },
    })).toThrow(/ARCHIMANCY_NATS_SERVERS/u);
    expect(calls).toEqual([]);
  });

  it('preserves the exact concrete array in generated publisher and processor admission', () => {
    const servers = ['nats://events-a:4222', 'nats://events-b:4223'];
    const generated = generatedApplicationEventLogPublisherSource({ executionTarget: 'local', variableName: 'events', connectionName: 'proof' });
    const calls: unknown[] = [];
    runInNewContext(generated.declarationSource, {
      requiredEnv: (name: string) => name === 'ARCHIMANCY_NATS_SERVERS' ? JSON.stringify(servers) : 'events',
      process: { env: {} }, createJetStreamEventLog: (options: unknown) => { calls.push(options); },
    });
    expect(calls).toEqual([expect.objectContaining({ servers })]);
    expect(runInNewContext(generatedApplicationEventLogServersSource(), { requiredEnv: () => JSON.stringify(servers) })).toEqual(servers);
  });

  it('extracts and emits Rivet EventLog shards and lanes while omitting them when undeclared', () => {
    type ProviderNode = Extract<ApplicationGraph['nodes'][number], { readonly kind: 'provider' }>;
    const baseNode = (config: JsonObject): ProviderNode => ({
      id: 'provider.event-log',
      kind: 'provider',
      name: 'EventLog',
      stability: 'stable',
      interface: 'EventLog',
      implementation: 'rivet-event-log',
      contract: {
        apiVersion: 'archimancy.provider/v1alpha1',
        interface: 'EventLog',
        version: 'v1alpha1',
        requirements: [],
        guarantees: [],
        implementation: { name: 'rivet-event-log' },
        surface: 'stablePublicApi',
        support: 'implemented',
        diagnostics: [],
      },
      config,
    });

    const plainTransport = applicationEventLogTransportSelection(
      baseNode({ stream: 'orders', pool: 'events', retentionSeconds: 3600 }),
    );
    expect(plainTransport).toEqual({ kind: 'rivet', retentionSeconds: 3600 });
    const plainGenerated = generatedApplicationEventLogPublisherSource({
      executionTarget: 'kubernetes',
      variableName: 'events',
      connectionName: 'proof',
      transport: plainTransport,
    });
    expect(plainGenerated.declarationSource).not.toContain('shards:');
    expect(plainGenerated.declarationSource).not.toContain('lanes:');

    const shardedTransport = applicationEventLogTransportSelection(
      baseNode({ stream: 'orders', pool: 'events', retentionSeconds: 3600, shards: 8, lanes: ['hot', 'bulk'] }),
    );
    expect(shardedTransport).toEqual({ kind: 'rivet', retentionSeconds: 3600, shards: 8, lanes: ['hot', 'bulk'] });
    const shardedGenerated = generatedApplicationEventLogPublisherSource({
      executionTarget: 'kubernetes',
      variableName: 'events',
      connectionName: 'proof',
      transport: shardedTransport,
    });
    expect(shardedGenerated.declarationSource).toContain('shards: 8,');
    expect(shardedGenerated.declarationSource).toContain('lanes: ["hot","bulk"],');

    const calls: unknown[] = [];
    runInNewContext(shardedGenerated.declarationSource, {
      requiredEnv: (name: string) => name,
      process: { env: {} },
      createRivetEventLog: (options: unknown) => { calls.push(options); },
    });
    expect(calls).toEqual([
      expect.objectContaining({
        mode: 'client',
        retentionSeconds: 3600,
        shards: 8,
        lanes: ['hot', 'bulk'],
      }),
    ]);

    expect(() => applicationEventLogTransportSelection(baseNode({ stream: 'orders', pool: 'events', retentionSeconds: 3600, shards: 0 }))).toThrow(/invalid shards/u);
    expect(() => applicationEventLogTransportSelection(baseNode({ stream: 'orders', pool: 'events', retentionSeconds: 3600, shards: 65 }))).toThrow(/invalid shards/u);
    expect(() => applicationEventLogTransportSelection(baseNode({ stream: 'orders', pool: 'events', retentionSeconds: 3600, lanes: [] }))).toThrow(/invalid lanes/u);
    expect(() => applicationEventLogTransportSelection(baseNode({ stream: 'orders', pool: 'events', retentionSeconds: 3600, lanes: ['hot', 'hot'] }))).toThrow(/duplicate lane/u);
  });
});
