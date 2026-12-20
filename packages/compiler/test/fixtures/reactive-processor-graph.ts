// typecast-file-boundary: Labelled neutral serialized compiler graph; no native/SQL/credential effect authority.
import type { ApplicationGraph, ApplicationGraphNode, ApplicationProcessorDeploymentContract } from '@archimancy/core';

export function reactiveProcessorGraphFixture(invocation: 'event' | 'batch', concurrency: number | string | undefined, maxAckPending: number | string | undefined): ApplicationGraph {
  // This existing neutral Secret-reference shape is compiler input only. The
  // test neither resolves the Secret nor claims the provider-backed API path.
  const database = { name: 'neutral', connectionEnvName: 'NEUTRAL_DATABASE_URL',
    secretName: 'neutral-database', secretKey: 'uri', secretNamespace: 'neutral-system' };
  const schema = { kind: 'declared', runtime: 'arktype', jsonSchema: { type: 'object',
    properties: { id: { type: 'string' } }, required: ['id'] } };
  // Match the current normalized processor policy. Capacity values remain
  // deliberately caller-controlled for the existing negative-capacity cases.
  const policy = {
    resources: { requests: { cpu: '50m', memory: '128Mi' }, limits: { cpu: '1', memory: '512Mi' } },
    disruption: { disabled: true },
  } satisfies Pick<ApplicationProcessorDeploymentContract, 'resources' | 'disruption'>;
  const nodes = [{ id: 'stream.neutral.changed.v1', kind: 'stream', name: 'neutral.changed', version: 'v1', stability: 'stable',
    payload: schema, authority: 'postgres-outbox', delivery: 'at-least-once', replay: 'supported',
    retention: { maxAgeSeconds: 3600 }, partitioning: 'declared', compatibility: 'versioned-schema',
    authorization: 'application-defined', database, partitionSource: '(value) => value.id', authorizationSource: '() => true' },
  { id: 'streamProcessor.neutral-process', kind: 'streamProcessor', name: 'neutral-process', stability: 'stable',
    source: { nodeId: 'stream.neutral.changed.v1' }, database,
    handlerSource: 'async function handleNeutral(value) { void value; }', delivery: 'at-least-once', invocation,
    idempotency: invocation === 'batch' ? 'frozen-batch-id' : 'source-event-id', failure: 'pause',
    ...(invocation === 'batch' ? { batch: { maxItems: 20, maxBytes: 16384, maxWaitMs: 100,
      ordering: 'partition', acknowledgement: 'wholeBatch', membership: 'durableFrozenManifest' } } : {}),
    retry: { mode: 'boundedExponentialBackoff', maxAttempts: 2, initialDelayMs: 25, maxDelayMs: 100, factor: 2 },
    budgets: { timeoutMs: 2000, maxInputBytes: 16384 },
    deployment: { image: 'node:22-alpine', replicas: 1, concurrency, maxAckPending,
      healthPort: 8080, gracefulShutdownSeconds: 30, ...policy, scaling: { mode: 'fixed' } },
  }] as unknown as ApplicationGraphNode[];
  return { apiVersion: 'archimancy.appGraph/v1alpha1', kind: 'ApplicationGraph',
    metadata: { name: 'neutral-local-capacity', namespace: 'neutral-system' }, nodes, edges: [],
    providerRequirements: [], providerBindings: [], compatibility: { stablePublicApis: [], documentedInternalContracts: [],
      experimentalSurfaces: [], postV3Surfaces: [], labels: [] } };
}
