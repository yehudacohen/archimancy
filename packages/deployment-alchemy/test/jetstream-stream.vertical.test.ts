// typecast-file-boundary: Controlled graph and NATS-manager adversarial fixtures
// intentionally cross the serialized/runtime boundaries under test.

import { discoverApplicationGraphWithExports } from '@archimancy/compiler';
import { digestApplicationDeploymentValue } from '@archimancy/deployment-contract';
import {
  JetStreamApiCodes,
  JetStreamApiError,
  RetentionPolicy,
  StorageType,
  type StreamConfig,
  type StreamInfo,
} from '@nats-io/jetstream';
import { expect, it } from 'vitest';
import {
  applicationJetStreamStreamInputFromPlan,
  applicationJetStreamStreamOwnershipId,
  applicationJetStreamStreamResourcePlan,
  applicationJetStreamStreamResourcesFromPlan,
  deleteApplicationJetStreamStreamWithManager,
  observeApplicationJetStreamStreamWithManager,
  observeReopenedJetStreamStream,
  prepareApplicationJetStreamStreamDeployment,
  readyApplicationJetStreamStreamWithManager,
  reconcileApplicationJetStreamStreamWithManager,
} from '../src/jetstream-stream.js';

const implementationId = 'archimancy://applications/catalog/providers/event-log';
const ownershipId = applicationJetStreamStreamOwnershipId({
  implementationId,
  stream: 'CATALOG_EVENTS',
  subjectPrefix: 'catalog',
});
const input = {
  implementationId,
  servers: ['nats://127.0.0.1:4222'],
  stream: 'CATALOG_EVENTS',
  subjectPrefix: 'catalog',
  retention: 'delete' as const,
  ownershipId,
};

it('plans one application-owned stream on an externally owned NATS server', () => {
  const contribution = applicationJetStreamStreamResourcePlan(input);
  expect(contribution.nodes).toHaveLength(1);
  expect(contribution.nodes[0]).toMatchObject({
    id: `${implementationId}.stream`,
    provider: { interface: 'EventLog', implementation: 'alchemy-jetstream-stream' },
    lifecycle: { ownership: 'application', deletion: 'delete', adoption: 'createOnly' },
    spec: {
      resourceType: 'alchemy/JetStream/Stream',
      configuration: {
        servers: input.servers,
        stream: input.stream,
        subjectPrefix: input.subjectPrefix,
        ownershipId,
      },
    },
  });
  expect(contribution.physicalClaims).toEqual([expect.objectContaining({
    nodeId: `${implementationId}.stream`,
    resourceType: 'alchemy/JetStream/Stream',
    identity: input.stream,
  })]);
  expect(applicationJetStreamStreamInputFromPlan(contribution)).toEqual(input);
  expect(() => applicationJetStreamStreamResourcesFromPlan(contribution)).not.toThrow();
});

it('rejects caller-authored graph and binding bytes before any Stream effect', () => {
  expect(() => prepareApplicationJetStreamStreamDeployment({
    discovered: {
      graph: { metadata: { name: 'catalog' }, nodes: [], edges: [] },
      sourceBundleDigest: `sha256:${'1'.repeat(64)}`,
      operationExports: [], modelExports: [], signalExports: [], agentExports: [],
      objectStoreExports: [], durableExports: [], scheduleExports: [],
      lakehousePublicationExports: [], actorExports: [],
    } as never,
    implementationId,
    connection: {
      implementationId,
      configurationDigest: `sha256:${'2'.repeat(64)}`,
      servers: ['nats://127.0.0.1:24222'],
    },
  })).toThrow('current compiler discovery result');
});

it('rejects symbolic servers before native planning or manager effects', async () => {
  let effects = 0;
  const manager = { streams: {
    async info() { effects += 1; throw new Error('unexpected manager lookup'); },
    async add() { effects += 1; throw new Error('unexpected manager create'); },
  } } as never;
  for (const marker of [['$', '{schema.spec.server}'].join(''), '__KUBERNETES_REF___schema___spec.server__']) {
    for (const servers of [[marker], [`nats://${marker}:4222`], [...input.servers, `nats://${marker}:4222`]]) {
      expect(() => applicationJetStreamStreamResourcePlan({ ...input, servers })).toThrow(/unresolved installation references/u);
      const contribution = structuredClone(applicationJetStreamStreamResourcePlan(input));
      const configuration = contribution.nodes[0]?.spec.configuration;
      if (!configuration || typeof configuration !== 'object' || Array.isArray(configuration)) throw new Error('Expected native stream configuration.');
      Reflect.set(configuration, 'servers', servers);
      expect(() => applicationJetStreamStreamInputFromPlan(contribution)).toThrow(/unresolved installation references/u);
      expect(() => applicationJetStreamStreamResourcesFromPlan(contribution)).toThrow(/unresolved installation references/u);
      await expect(reconcileApplicationJetStreamStreamWithManager(manager, { ...input, servers })).rejects.toThrow(/unresolved installation references/u);
    }
  }
  expect(effects).toBe(0);
});

it('checks selected native connection bindings before preparation while retaining exact concrete endpoints', async () => {
  const result = await discoverApplicationGraphWithExports(
    new URL('../../cli/test/fixtures/application-jetstream-stream.ts', import.meta.url).pathname,
    'tokenStack', { profile: 'local', isolation: 'worker' },
  );
  if (!result.ok) throw new Error(result.error.message);
  const implementation = result.value.selectedImplementationPlan?.implementations.find(candidate =>
    candidate.identity.provider.package === '@archimancy/archimancy'
    && candidate.identity.provider.export === 'EventLog.jetStream');
  if (!implementation) throw new Error('Expected existing selected JetStream fixture.');
  const prepare = (servers: readonly string[]) => prepareApplicationJetStreamStreamDeployment({
    discovered: result.value, implementationId: implementation.id,
    connection: {
      implementationId: implementation.id, configurationDigest: implementation.identity.configurationDigest, servers,
      secret: { reference: { apiVersion: 'v1', kind: 'Secret', name: 'token-events', namespace: 'fixtures' }, values: { token: 'fixture-token' } },
    },
  });
  for (const marker of [['$', '{schema.spec.server}'].join(''), '__KUBERNETES_REF___schema___spec.server__']) {
    expect(() => prepare([`nats://${marker}:4222`])).toThrow(/unresolved installation references/u);
    expect(() => prepare([...input.servers, `nats://${marker}:4222`])).toThrow(/unresolved installation references/u);
  }
  const servers = ['nats://127.0.0.1:24222', 'nats://127.0.0.1:24223'];
  const prepared = prepare(servers);
  expect(applicationJetStreamStreamInputFromPlan(prepared.contribution).servers).toEqual(servers);
  expect(JSON.stringify(prepared)).not.toContain('fixture-token');
}, 60_000);

it('creates with an ownership marker, resumes only from retained state, and refuses replacements', async () => {
  const streams = new Map<string, StreamInfo>();
  let creates = 0;
  const missing = () => new JetStreamApiError({
    code: 404,
    err_code: JetStreamApiCodes.StreamNotFound,
    description: 'missing',
  });
  const conflict = () => new JetStreamApiError({
    code: 400,
    err_code: 10058,
    description: 'stream name already in use',
  });
  const manager = { streams: {
    async info(name: string) {
      const found = streams.get(name);
      if (!found) throw missing();
      return found;
    },
    async add(config: StreamConfig) {
      creates += 1;
      await Promise.resolve();
      if (streams.has(config.name)) throw conflict();
      const created = streamInfo(config, '2026-09-28T22:00:00.000Z');
      streams.set(config.name, created);
      return created;
    },
    async delete(name: string) {
      if (!streams.delete(name)) throw missing();
      return true;
    },
  } } as never;
  const desired = {
    servers: input.servers,
    stream: input.stream,
    subjectPrefix: input.subjectPrefix,
    ownershipId,
  };
  const [first, second] = await Promise.all([
    reconcileApplicationJetStreamStreamWithManager(manager, desired),
    reconcileApplicationJetStreamStreamWithManager(manager, desired),
  ]);
  expect(first).toEqual(second);
  expect(creates).toBe(2);
  const stopped = digestApplicationDeploymentValue(first);
  await expect(observeReopenedJetStreamStream(manager, desired, stopped)).resolves.toEqual(first);
  await expect(observeApplicationJetStreamStreamWithManager(manager, desired))
    .rejects.toThrow('cold adoption is refused');
  await expect(observeApplicationJetStreamStreamWithManager(manager, desired, first))
    .resolves.toEqual(first);
  await expect(readyApplicationJetStreamStreamWithManager(manager, desired, undefined))
    .rejects.toThrow('no compatible retained Alchemy creation identity');
  await expect(readyApplicationJetStreamStreamWithManager(manager, desired, { stream: first }))
    .resolves.toEqual(first);

  const owned = streams.get(input.stream);
  if (!owned) throw new Error('Expected the owned Stream fixture.');
  streams.set(input.stream, streamInfo({
    ...owned.config,
  }, '2026-09-28T22:01:00.000Z'));
  await expect(readyApplicationJetStreamStreamWithManager(manager, desired, { stream: first }))
    .rejects.toThrow('differs from retained deployment state');
  await expect(observeReopenedJetStreamStream(manager, desired, stopped)).rejects.toThrow('LOCAL_JETSTREAM_REOPEN_STREAM_CHANGED');
  await expect(deleteApplicationJetStreamStreamWithManager(manager, desired, first))
    .rejects.toThrow('retained deployment ownership identity');
  expect(streams.has(input.stream)).toBe(true);
  const replacement = streams.get(input.stream);
  if (!replacement) throw new Error('Expected the replacement Stream fixture.');
  streams.set(input.stream, streamInfo({
    ...replacement.config,
  }, first.createdAt));
  streams.set('FOREIGN', streamInfo({
    name: 'FOREIGN',
    subjects: ['foreign.>'],
    storage: StorageType.File,
    retention: RetentionPolicy.Limits,
    num_replicas: 1,
    metadata: { 'archimancy.io/ownership-id': 'foreign' },
  }, '2026-09-28T20:00:00.000Z'));
  await deleteApplicationJetStreamStreamWithManager(manager, desired, first);
  expect(streams.has(input.stream)).toBe(false);
  await expect(observeReopenedJetStreamStream(manager, desired, stopped)).rejects.toBeInstanceOf(JetStreamApiError);
  expect(creates).toBe(2);
  expect(streams.has('FOREIGN')).toBe(true);
});

it.each([
  ['subjects', { subjects: ['other.>'] }],
  ['storage', { storage: StorageType.Memory }],
  ['retention', { retention: RetentionPolicy.Interest }],
])('refuses an incompatible retained stream %s without mutation', async (_dimension, change) => {
  let writes = 0;
  const manager = { streams: {
    async info() {
      return streamInfo({
        name: input.stream,
        subjects: [`${input.subjectPrefix}.>`],
        storage: StorageType.File,
        retention: RetentionPolicy.Limits,
        num_replicas: 1,
        metadata: { 'archimancy.io/ownership-id': ownershipId },
        ...change,
      }, '2026-09-28T22:00:00.000Z');
    },
    async add() {
      writes += 1;
      throw new Error('must not create');
    },
  } } as never;
  await expect(reconcileApplicationJetStreamStreamWithManager(manager, {
    servers: input.servers,
    stream: input.stream,
    subjectPrefix: input.subjectPrefix,
    ownershipId,
  })).rejects.toThrow('incompatible with the declared stream');
  expect(writes).toBe(0);
});

it('propagates unavailable management transport without attempting creation', async () => {
  let writes = 0;
  const manager = { streams: {
    async info() {
      throw new Error('management transport unavailable');
    },
    async add() {
      writes += 1;
      throw new Error('must not create');
    },
  } } as never;
  await expect(reconcileApplicationJetStreamStreamWithManager(manager, {
    servers: input.servers,
    stream: input.stream,
    subjectPrefix: input.subjectPrefix,
    ownershipId,
  })).rejects.toThrow('management transport unavailable');
  expect(writes).toBe(0);
});

it('propagates denied creation even when a compatible stream appears afterward', async () => {
  const desired = {
    servers: input.servers,
    stream: input.stream,
    subjectPrefix: input.subjectPrefix,
    ownershipId,
  };
  const missing = () => new JetStreamApiError({
    code: 404,
    err_code: JetStreamApiCodes.StreamNotFound,
    description: 'missing',
  });
  let reads = 0;
  const denied = { streams: {
    async info() {
      reads += 1;
      if (reads === 1) throw missing();
      return streamInfo({
        name: input.stream,
        subjects: [`${input.subjectPrefix}.>`],
        storage: StorageType.File,
        retention: RetentionPolicy.Limits,
        num_replicas: 1,
        metadata: { 'archimancy.io/ownership-id': ownershipId },
      }, '2026-09-28T22:00:00.000Z');
    },
    async add() {
      throw new JetStreamApiError({
        code: 403,
        err_code: 10_039,
        description: 'permissions violation',
      });
    },
  } } as never;
  await expect(reconcileApplicationJetStreamStreamWithManager(denied, desired))
    .rejects.toThrow('permissions violation');
  expect(reads).toBe(1);
});

function streamInfo(
  config: Pick<StreamConfig, 'name'> & Partial<StreamConfig>,
  created: string,
): StreamInfo {
  return { config: config as StreamConfig, created } as StreamInfo;
}
