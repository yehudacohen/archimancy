// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
import { access, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { discoverApplicationGraphWithExports } from '@archimancy/compiler';
import {
  createApplicationJetStreamStreamDeployment,
  prepareApplicationJetStreamStreamDeployment,
} from '@archimancy/deployment-alchemy/jetstream-stream';
import { expect, it } from 'vitest';

const entrypoint = new URL('./fixtures/application-jetstream-stream.ts', import.meta.url).pathname;

it('binds trusted execution to immutable source, graph, and selected-plan bytes', async () => {
  const discovered = await discover('local');
  const mutable = discovered as unknown as {
    sourceBundleDigest: string;
    graph: { metadata: { name: string } };
    selectedImplementationPlan: {
      profile: { digest: string };
      implementations: Array<{ configuration: { connectionSecret?: { name: string } } }>;
    };
  };
  const sourceBundleDigest = mutable.sourceBundleDigest;
  mutable.sourceBundleDigest = `sha256:${'f'.repeat(64)}`;
  expect(() => prepare(discovered)).toThrow('current compiler discovery result');
  mutable.sourceBundleDigest = sourceBundleDigest;

  const application = mutable.graph.metadata.name;
  mutable.graph.metadata.name = 'altered-application';
  expect(() => prepare(discovered)).toThrow('current compiler discovery result');
  mutable.graph.metadata.name = application;

  const profileDigest = mutable.selectedImplementationPlan.profile.digest;
  mutable.selectedImplementationPlan.profile.digest = `sha256:${'e'.repeat(64)}`;
  expect(() => prepare(discovered)).toThrow('current compiler discovery result');
  mutable.selectedImplementationPlan.profile.digest = profileDigest;

  const secret = mutable.selectedImplementationPlan.implementations
    .find(candidate => candidate.configuration.connectionSecret)?.configuration.connectionSecret;
  if (!secret) throw new Error('Fixture requires one selected Secret reference.');
  const secretName = secret.name;
  secret.name = 'altered-secret';
  expect(() => prepare(discovered)).toThrow('current compiler discovery result');
  secret.name = secretName;

  const prepared = prepare(discovered);
  mutable.sourceBundleDigest = `sha256:${'d'.repeat(64)}`;
  expect(() => createApplicationJetStreamStreamDeployment({
    prepared,
    stateRoot: join(tmpdir(), 'archimancy-jetstream-mutation-must-not-execute'),
  })).toThrow('SELECTED_EXECUTION_INVALID');
  mutable.sourceBundleDigest = sourceBundleDigest;
}, 180_000);

it('revokes prepared and created execution across configuration and profile generations', async () => {
  const stateRoot = await mkdtemp(join(tmpdir(), 'archimancy-jetstream-generation-'));
  await rm(stateRoot, { recursive: true, force: true });
  try {
    const first = await discover('local', { FIXTURE_GENERATION: 'first' });
    const firstPrepared = prepare(first);
    await discover('local', { FIXTURE_GENERATION: 'second' });
    expect(() => createApplicationJetStreamStreamDeployment({
      prepared: firstPrepared,
      stateRoot,
    })).toThrow('SELECTED_EXECUTION_INVALID');
    expect(() => prepare(first)).toThrow('current compiler discovery result');

    const beforeProfileChange = await discover('local');
    const beforeProfileChangePrepared = prepare(beforeProfileChange);
    await discover('alternate');
    expect(() => createApplicationJetStreamStreamDeployment({
      prepared: beforeProfileChangePrepared,
      stateRoot,
    })).toThrow('SELECTED_EXECUTION_INVALID');

    const current = await discover('alternate');
    const currentDeployment = createApplicationJetStreamStreamDeployment({
      prepared: prepare(current),
      stateRoot,
    });
    await discover('local');
    expect(() => currentDeployment.apply()).toThrow('SELECTED_DISCOVERY_EXECUTION_STALE');
    await expect(access(stateRoot)).rejects.toThrow();
  } finally {
    await rm(stateRoot, { recursive: true, force: true });
  }
}, 180_000);

async function discover(
  profile: 'local' | 'alternate',
  configuration?: Readonly<Record<string, string>>,
) {
  const result = await discoverApplicationGraphWithExports(entrypoint, 'tokenStack', {
    profile,
    isolation: 'worker',
    ...(configuration ? { configuration } : {}),
  });
  if (!result.ok || !result.value.selectedImplementationPlan) {
    throw new Error('Fixture discovery failed.');
  }
  return result.value;
}

function prepare(discovered: Awaited<ReturnType<typeof discover>>) {
  const implementation = discovered.selectedImplementationPlan?.implementations.find(candidate =>
    candidate.identity.provider.package === '@archimancy/archimancy'
    && candidate.identity.provider.export === 'EventLog.jetStream');
  if (!implementation) throw new Error('Fixture requires a selected JetStream implementation.');
  return prepareApplicationJetStreamStreamDeployment({
    discovered,
    implementationId: implementation.id,
    connection: {
      implementationId: implementation.id,
      configurationDigest: implementation.identity.configurationDigest,
      servers: ['nats://127.0.0.1:24222'],
      secret: {
        reference: {
          apiVersion: 'v1', kind: 'Secret', name: 'token-events', namespace: 'fixtures',
        },
        values: { token: 'opaque-token' },
      },
    },
  });
}
