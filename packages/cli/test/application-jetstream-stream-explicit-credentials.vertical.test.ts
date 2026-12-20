import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { createSelectedApplicationJetStreamStreamDeployment } from '../src/application-jetstream-stream-deployment.js';

const entrypoint = new URL('./fixtures/application-jetstream-stream.ts', import.meta.url).pathname;

it('uses explicit public credential keys without retaining their values', async () => {
  const stateRoot = await mkdtemp(join(tmpdir(), 'archimancy-jetstream-explicit-credentials-'));
  try {
    const deployment = await createSelectedApplicationJetStreamStreamDeployment({
      entrypoint,
      compositionName: 'explicitStack',
      profile: 'local',
      connection: {
        servers: ['nats://127.0.0.1:24222'],
        secret: {
          reference: {
            apiVersion: 'v1', kind: 'Secret', name: 'explicit-events', namespace: 'fixtures',
          },
          values: { login: 'fixture-user', passcode: 'opaque-password' },
        },
      },
      stateRoot,
    });
    expect(deployment.stack.identity.application).toBe('jetstream-explicit-credential-fixture');
    expect(JSON.stringify(deployment)).not.toContain('fixture-user');
    expect(JSON.stringify(deployment)).not.toContain('opaque-password');
  } finally {
    await rm(stateRoot, { recursive: true, force: true });
  }
}, 120_000);
