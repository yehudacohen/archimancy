// typecast-file-boundary: Compiler lakehouse fixtures inspect generated publication metadata through validated partial artifact shapes.
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import type { ApplicationGraph } from '@archimancy/core';
import { describe, expect, it } from 'vitest';
import { emitGeneratedApplicationLakehousePublishers } from '../src/application-lakehouse-publishers/index.js';
import { discoverApplicationGraphWithExports } from '../src/pipeline/index.js';

const lakehouseEntrypoint = new URL('./fixtures/v08-lakehouse-app.ts', import.meta.url).pathname;

describe('v0.8 lakehouse publication discovery', () => {
  it('lowers a Kubernetes ObjectStorage dataset without AWS catalog credentials', async () => {
    const discovered = await discoverApplicationGraphWithExports(
      lakehouseEntrypoint,
      'lakehouseProof',
    );
    expect(discovered.ok, discovered.ok ? undefined : discovered.error.message).toBe(true);
    if (!discovered.ok) return;
    const graph: ApplicationGraph = {
      ...discovered.value.graph,
      nodes: [
        ...discovered.value.graph.nodes.map((node) =>
          node.kind === 'provider' && node.id === 'provider.lakehouse-dataset.v1alpha1.historical-usage'
            ? {
                ...node,
                config: {
                  ...node.config,
                  targetSelection: {
                    ...node.config?.targetSelection as object,
                    targets: {
                      ...(node.config?.targetSelection as { readonly targets?: object } | undefined)?.targets,
                      kubernetes: {
                        implementation: 'object-storage-dataset',
                        configuration: {
                          kind: 'object-storage-dataset',
                          storage: {
                            kind: 's3',
                            name: 'history-objects',
                            bucket: 'logical-history',
                            region: 'us-east-1',
                            endpoint: 'http://rook-rgw.history.svc:80',
                            forcePathStyle: true,
                            ownership: 'external',
                            credentialsSecret: {
                              apiVersion: 'v1',
                              kind: 'Secret',
                              name: 'history-objects',
                              namespace: 'lakehouse-proof',
                            },
                          },
                          prefix: 'lakehouse/historical-usage',
                          schemaRevision: 'v1',
                        },
                      },
                    },
                  },
                },
              }
            : node),
        {
          id: 'provider.object-storage',
          kind: 'provider',
          name: 'ObjectStorage',
          stability: 'stable',
          interface: 'ObjectStorage',
          implementation: 's3',
          config: {
            objectStorage: {
              kind: 's3',
              name: 'history-objects',
              bucket: 'logical-history',
              region: 'us-east-1',
              endpoint: 'http://rook-rgw.history.svc:80',
              forcePathStyle: true,
              ownership: 'external',
              credentialsSecret: {
                apiVersion: 'v1',
                kind: 'Secret',
                name: 'history-objects',
                namespace: 'lakehouse-proof',
              },
            },
          },
        },
      ],
    };
    const [artifact] = await emitGeneratedApplicationLakehousePublishers({
      entrypoint: lakehouseEntrypoint,
      graph,
      outDir: await mkdtemp(join(tmpdir(), 'archimancy-object-lakehouse-publisher-')),
      executionTarget: 'kubernetes',
    });
    expect(artifact).toBeDefined();
    if (!artifact) return;
    const generated = await readFile(
      join(artifact.sourcePath, '..', 'publisher.cloud.generated.ts'),
      'utf8',
    );
    expect(generated).toContain('createObjectStorageApplicationLakehouseRuntime');
    expect(generated).toContain('createS3ApplicationObjectStorageRuntime');
    expect(generated).toContain("selected.kind === 'object-storage-dataset'");
    for (const source of [generated, await readFile(join(artifact.sourcePath, '..', 'publisher.local.generated.ts'), 'utf8')]) {
      const admissionIndex = source.indexOf('const eventLogServers = ');
      expect(admissionIndex).toBeGreaterThan(0);
      expect(admissionIndex).toBeLessThan(source.indexOf('const runtime = '));
      const admission = source.slice(admissionIndex, source.indexOf('function runtimeJsonSchema'));
      const runnerStart = source.indexOf('const runner = ');
      const runnerEnd = [source.indexOf('let nativeReady = ', runnerStart), source.indexOf('const heartbeat = ', runnerStart)]
        .filter(index => index >= 0).sort((left, right) => left - right)[0];
      if (runnerEnd === undefined) throw new Error('Missing publisher lifecycle boundary');
      const runner = source.slice(runnerStart, runnerEnd);
      const calls: unknown[] = [];
      const execute = (servers: readonly string[]) => runInNewContext(`(async () => { ${admission}\ncreateStorage();\n${runner}\n})()`, {
        requiredEnv: (name: string) => name === 'ARCHIMANCY_NATS_SERVERS' ? JSON.stringify(servers) : 'events',
        process: { env: {} }, binding: {},
        createStorage: () => { calls.push('storage'); },
        startJetStreamEventConsumer: (options: unknown) => { calls.push(options); },
      });
      for (const marker of [['$', '{schema.spec.server}'].join(''), '__KUBERNETES_REF___schema___spec.server__']) {
        for (const servers of [[marker], ['nats://events:4222', marker], [`nats://${marker}:4222`]]) {
          await expect(execute(servers)).rejects.toThrow(/ARCHIMANCY_NATS_SERVERS/u);
          expect(calls).toEqual([]);
        }
      }
      const concrete = ['nats://events-a:4222', 'nats://events-b:4223'];
      await execute(concrete);
      expect(calls).toEqual(['storage', expect.objectContaining({ servers: concrete })]);
    }
    const deployment = artifact.resources.find((resource) => resource.kind === 'Deployment');
    const environment = (deployment as unknown as {
      readonly spec: {
        readonly template: {
          readonly spec: {
            readonly containers: readonly [{ readonly env: readonly Readonly<Record<string, unknown>>[] }];
          };
        };
      };
    }).spec.template.spec.containers[0].env;
    expect(environment).toEqual(expect.arrayContaining([
      { name: 'ARCHIMANCY_OBJECT_STORAGE_BUCKET', value: 'logical-history' },
      { name: 'ARCHIMANCY_OBJECT_STORAGE_ENDPOINT', value: 'http://rook-rgw.history.svc:80' },
      { name: 'AWS_ACCESS_KEY_ID', valueFrom: { secretKeyRef: { name: 'history-objects', key: 'AWS_ACCESS_KEY_ID' } } },
      { name: 'AWS_SECRET_ACCESS_KEY', valueFrom: { secretKeyRef: { name: 'history-objects', key: 'AWS_SECRET_ACCESS_KEY' } } },
    ]));
    const policy = artifact.resources.find((resource) => resource.kind === 'NetworkPolicy');
    expect(JSON.stringify(policy)).toContain('"port":80');
  }, 60_000);

  it('omits a Kubernetes publisher when the target explicitly requires an external qualified provider', async () => {
    const discovered = await discoverApplicationGraphWithExports(
      lakehouseEntrypoint,
      'lakehouseProof',
    );
    expect(discovered.ok, discovered.ok ? undefined : discovered.error.message).toBe(true);
    if (!discovered.ok) return;
    const graph: ApplicationGraph = {
      ...discovered.value.graph,
      nodes: discovered.value.graph.nodes.map((node) => node.kind === 'provider' && node.id === 'provider.lakehouse-dataset.v1alpha1.historical-usage'
        ? {
            ...node,
            config: {
              ...node.config,
              targetSelection: {
                ...node.config?.targetSelection as object,
                targets: {
                  ...(node.config?.targetSelection as { readonly targets?: object } | undefined)?.targets,
                  kubernetes: {
                    implementation: 'qualified-lakehouse-provider-required',
                    configuration: {
                      kind: 'qualified-lakehouse-provider-required',
                      reason: 'Kubernetes requires an individually qualified provider.',
                    },
                  },
                },
              },
            },
          }
        : node),
    };
    await expect(emitGeneratedApplicationLakehousePublishers({
      entrypoint: lakehouseEntrypoint,
      graph,
      outDir: await mkdtemp(join(tmpdir(), 'archimancy-lakehouse-unconfigured-')),
      executionTarget: 'kubernetes',
    })).resolves.toEqual([]);
  }, 60_000);

  it('lowers exported publications into one provider-bound execution graph', async () => {
    const discovered = await discoverApplicationGraphWithExports(
      new URL('./fixtures/v08-lakehouse-app.ts', import.meta.url).pathname,
      'lakehouseProof',
    );
    expect(discovered.ok, discovered.ok ? undefined : discovered.error.message).toBe(true);
    if (!discovered.ok) return;

    expect(discovered.value.lakehousePublicationExports).toEqual([
      {
        name: 'HistoricalUsage',
        id: 'lakehouse-publication.usage.recorded.v1.historical-usage',
      },
    ]);
    expect(discovered.value.graph.nodes).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: 'lakehouse-publication.usage.recorded.v1.historical-usage',
        kind: 'lakehousePublication',
        sourceEventId: 'usage.recorded.v1',
        sourceContract: { name: 'usage.recorded', version: 'v1' },
        source: expect.objectContaining({
          jsonSchema: expect.objectContaining({ type: 'object' }),
        }),
        dataset: {
          interface: 'LakehouseDataset',
          nodeId: 'provider.lakehouse-dataset.v1alpha1.historical-usage',
        },
        eventLog: {
          interface: 'EventLog',
          nodeId: 'provider.event-log',
        },
        transform: expect.objectContaining({
          source: expect.stringContaining('output.append'),
          location: expect.objectContaining({ file: expect.stringContaining('v08-lakehouse-app.ts') }),
        }),
        partition: expect.objectContaining({
          source: expect.stringContaining('organizationId'),
          location: expect.objectContaining({ file: expect.stringContaining('v08-lakehouse-app.ts') }),
        }),
      }),
      expect.objectContaining({
        id: 'provider.lakehouse-dataset.v1alpha1.historical-usage',
        kind: 'provider',
        implementation: 'application-target-provider-selection',
        config: expect.objectContaining({
          targetSelection: expect.objectContaining({
            targets: expect.objectContaining({
              local: expect.objectContaining({ implementation: 'duckdb-dataset' }),
              aws: expect.objectContaining({ implementation: 's3-dataset' }),
              kubernetes: expect.objectContaining({ implementation: 's3-dataset' }),
            }),
          }),
        }),
      }),
    ]));
    expect(discovered.value.graph.providerRequirements).toEqual(expect.arrayContaining([
      expect.objectContaining({
        consumer: { nodeId: 'lakehouse-publication.usage.recorded.v1.historical-usage' },
        interface: 'LakehouseDataset',
        purpose: 'lakehouseDataset',
      }),
      expect.objectContaining({
        consumer: { nodeId: 'lakehouse-publication.usage.recorded.v1.historical-usage' },
        interface: 'EventLog',
        purpose: 'eventSubscription',
      }),
    ]));

    const [artifact] = await emitGeneratedApplicationLakehousePublishers({
      entrypoint: lakehouseEntrypoint,
      graph: discovered.value.graph,
      outDir: await mkdtemp(join(tmpdir(), 'archimancy-lakehouse-publisher-')),
      executionTarget: 'kubernetes',
    });
    const [awsArtifact] = await emitGeneratedApplicationLakehousePublishers({
      entrypoint: lakehouseEntrypoint,
      graph: discovered.value.graph,
      outDir: await mkdtemp(join(tmpdir(), 'archimancy-lakehouse-publisher-aws-')),
      executionTarget: 'aws',
    });
    expect(artifact).toBeDefined();
    expect(awsArtifact).toBeDefined();
    if (!artifact || !awsArtifact) return;
    expect(artifact.publicationId).toBe('lakehouse-publication.usage.recorded.v1.historical-usage');
    expect(artifact.eventConsumer).toEqual(expect.objectContaining({ name: artifact.name, ackWaitMs: 60000, maxDeliver: 5, maxAckPending: 16, filterSuffixes: ['events.usage-recorded.v1.>'] }));
    expect(artifact.name).toMatch(/^[a-z0-9](?:[-a-z0-9]*[a-z0-9])?$/u);
    expect(artifact.name).not.toContain('.');
    expect(artifact.resources).toEqual(expect.arrayContaining([
      expect.objectContaining({
        kind: 'Consumer',
        spec: expect.objectContaining({
          ackPolicy: 'explicit',
          durableName: artifact.name,
        }),
      }),
      expect.objectContaining({
        kind: 'Deployment',
        spec: expect.objectContaining({
          template: expect.objectContaining({
            spec: expect.objectContaining({
              containers: [expect.objectContaining({
                startupProbe: expect.objectContaining({ exec: expect.anything(), periodSeconds: 5, failureThreshold: 60 }),
                resources: {
                  requests: { cpu: '25m', memory: '128Mi' },
                  limits: { cpu: '500m', memory: '512Mi' },
                },
              })],
            }),
          }),
        }),
      }),
    ]));
    const bundled = await readFile(artifact.sourcePath, 'utf8');
    const generated = await readFile(
      join(artifact.sourcePath, '..', 'publisher.cloud.generated.ts'),
      'utf8',
    );
    const awsBundle = await readFile(awsArtifact.sourcePath, 'utf8');
    const awsGenerated = await readFile(join(awsArtifact.sourcePath, '..', 'publisher.cloud.generated.ts'), 'utf8');
    expect(awsGenerated).not.toContain('ARCHIMANCY_NATS_SERVERS');
    expect(awsGenerated).not.toContain('const eventLogServers = ');
    const localBundle = await readFile(artifact.localSourcePath, 'utf8');
    expect(bundled).toContain('startJetStreamEventConsumer');
    expect(generated).toContain("return normalizeSchema(");
    expect(generated).not.toContain('if (!normalized.ok)');
    expect(generated).toContain('transformCallback(event, { append })');
    expect(generated).toContain('const validated = rowSchema.validate(row)');
    expect(generated).toContain("typeof runtime.close === 'function'");
    expect(bundled).not.toContain('ARCHIMANCY_KINESIS_CHECKPOINT_TABLE');
    expect(awsBundle).toContain('ARCHIMANCY_KINESIS_CHECKPOINT_TABLE');
    expect(awsBundle).not.toContain('ARCHIMANCY_NATS_STREAM');
    expect(bundled).not.toContain('createDuckDbApplicationLakehouseRuntime');
    expect(awsBundle).not.toContain('createDuckDbApplicationLakehouseRuntime');
    // Minification may rewrite the imported constructor identifier. Assert the
    // stable provider protocol and lease machinery rather than a private local
    // symbol name.
    expect(localBundle).toContain('archimancy.duckdbLakehouse/v1alpha1');
    expect(localBundle).toContain('runtime.lease.json');
    expect(localBundle).toContain('startJetStreamEventConsumer');
    expect(localBundle).not.toContain('ARCHIMANCY_KINESIS_CHECKPOINT_TABLE');
    expect(Buffer.byteLength(bundled)).toBeLessThan(2 * 1024 * 1024);
    expect(Buffer.byteLength(awsBundle)).toBeLessThan(2 * 1024 * 1024);
    // Keep the local publisher bounded while accounting for the Iceberg dataset
    // runtime seam additions (measured local bundle: 540,940 bytes).
    expect(Buffer.byteLength(localBundle)).toBeLessThan(576 * 1024);
  }, 60_000);

  it('installs the selected telemetry runtime around the complete event-consumer lifecycle', async () => {
    const discovered = await discoverApplicationGraphWithExports(
      new URL('./fixtures/v08-observed-lakehouse-app.ts', import.meta.url).pathname,
      'observedLakehouseProof',
    );
    expect(discovered.ok, discovered.ok ? undefined : discovered.error.message).toBe(true);
    if (!discovered.ok) return;

    const [artifact] = await emitGeneratedApplicationLakehousePublishers({
      entrypoint: new URL('./fixtures/v08-observed-lakehouse-app.ts', import.meta.url).pathname,
      graph: discovered.value.graph,
      outDir: await mkdtemp(join(tmpdir(), 'archimancy-observed-lakehouse-publisher-')),
      executionTarget: 'kubernetes',
    });
    expect(artifact).toBeDefined();
    if (!artifact) return;
    const bundled = await readFile(artifact.sourcePath, 'utf8');
    const sourceMap = JSON.parse(await readFile(artifact.sourceMapPath, 'utf8')) as {
      readonly sources?: readonly unknown[];
    };
    const generated = await readFile(
      join(artifact.sourcePath, '..', 'publisher.cloud.generated.ts'),
      'utf8',
    );
    expect(bundled).toContain('startApplicationOpenTelemetryRuntime');
    const telemetrySources = (sourceMap.sources ?? []).filter(
      (source): source is string => typeof source === 'string'
        && /application-telemetry-runtime\.[jt]s$/u.test(source),
    );
    expect(telemetrySources).toHaveLength(1);
    expect(telemetrySources[0]).toContain('packages/archimancy/src/application-telemetry-runtime.ts');
    expect(generated).toContain('installApplicationTelemetryRuntimeResolver');
    expect(generated).toContain('closeApplicationTelemetryRuntime');
    expect(generated).toContain("finally { await drain('runner-closed'); }");
    expect(bundled).toContain('startJetStreamEventConsumer');
    // This worker contains both the selected S3/Glue dataset adapter and the
    // complete OTLP runtime. Keep a role-specific ceiling rather than reusing
    // the smaller agent-only budget.
    expect(Buffer.byteLength(bundled)).toBeLessThan(3 * 1024 * 1024);
  }, 60_000);
});
// typecast-file-boundary: Compiler lakehouse fixtures inspect generated publication metadata through validated partial artifact shapes.
