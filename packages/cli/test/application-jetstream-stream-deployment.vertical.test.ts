import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { discoverApplicationGraphWithExports } from '@archimancy/compiler';
import { prepareApplicationJetStreamStreamDeployment } from '@archimancy/deployment-alchemy/jetstream-stream';
import { expect, it } from 'vitest';
import { createSelectedApplicationJetStreamStreamDeployment } from '../src/application-jetstream-stream-deployment.js';

const entrypoint = new URL('./fixtures/application-jetstream-stream.ts', import.meta.url).pathname;

it('issues one executor from trusted profile discovery and public credential defaults', async () => {
  const stateRoot = await mkdtemp(join(tmpdir(), 'archimancy-jetstream-selection-'));
  try {
    const staleTokenDiscovery = await discoverApplicationGraphWithExports(entrypoint, 'tokenStack', {
      profile: 'local',
      isolation: 'worker',
    });
    if (!staleTokenDiscovery.ok) throw new Error('Fixture discovery failed.');
    const tokenReference = {
      apiVersion: 'v1', kind: 'Secret', name: 'token-events', namespace: 'fixtures',
    };
    const token = await createSelectedApplicationJetStreamStreamDeployment({
      entrypoint,
      compositionName: 'tokenStack',
      profile: 'local',
      connection: {
        servers: ['nats://127.0.0.1:24222'],
        secret: { reference: tokenReference, values: { token: 'opaque-token' } },
      },
      stateRoot,
    });
    expect(token.stack.identity.application).toBe('jetstream-token-fixture');
    expect(JSON.stringify(token)).not.toContain('opaque-token');
    await expect(token.ready()).rejects.toThrow('no compatible retained Alchemy creation identity');
    const staleTokenImplementation = staleTokenDiscovery.value.selectedImplementationPlan?.implementations.find(candidate =>
      candidate.identity.provider.package === '@archimancy/archimancy'
      && candidate.identity.provider.export === 'EventLog.jetStream');
    if (!staleTokenImplementation) throw new Error('Fixture requires a selected JetStream implementation.');
    expect(() => prepareApplicationJetStreamStreamDeployment({
      discovered: staleTokenDiscovery.value,
      implementationId: staleTokenImplementation.id,
      connection: {
        implementationId: staleTokenImplementation.id,
        configurationDigest: staleTokenImplementation.identity.configurationDigest,
        servers: ['nats://127.0.0.1:24222'],
        secret: { reference: tokenReference, values: { token: 'opaque-token' } },
      },
    })).toThrow('current compiler discovery result');

    const userReference = {
      apiVersion: 'v1', kind: 'Secret', name: 'user-events', namespace: 'fixtures',
    };
    const user = await createSelectedApplicationJetStreamStreamDeployment({
      entrypoint,
      compositionName: 'userStack',
      profile: 'local',
      connection: {
        servers: ['nats://127.0.0.1:24222'],
        secret: { reference: userReference, values: { user: 'fixture-user', password: 'opaque-password' } },
      },
      stateRoot,
    });
    expect(user.stack.identity.application).toBe('jetstream-user-fixture');
    expect(JSON.stringify(user)).not.toContain('opaque-password');
  } finally {
    await rm(stateRoot, { recursive: true, force: true });
  }
}, 120_000);
