import { expect, it } from 'vitest';
import { ensureApplicationLocalPostgresNetwork } from '../src/local-postgres-network.js';
import { localPostgresInspectMounts } from './fixtures/local-postgres-inspect-mounts.js';

const input = { context: 'owned-primary', containerName: 'owned-postgres', containerId: 'a'.repeat(64),
  implementationId: 'database.primary', image: `postgres@sha256:${'b'.repeat(64)}`,
  volumeName: 'owned-postgres-data', port: 23451, credentialFile: '/private/owned/postgres/admin' };

function inspected(networks: Record<string, unknown>, overrides: Record<string, unknown> = {}) {
  return JSON.stringify({ Id: input.containerId, Name: `/${input.containerName}`, Config: { Image: input.image }, State: { Running: true },
    HostConfig: { NetworkMode: 'bridge', PortBindings: { '5432/tcp': [{ HostIp: '127.0.0.1', HostPort: String(input.port) }] } },
    NetworkSettings: { Networks: networks, Ports: { '5432/tcp': [{ HostIp: '127.0.0.1', HostPort: String(input.port) }] } },
    Mounts: localPostgresInspectMounts(input), ...overrides });
}

it('repairs only a detached default bridge for the exact returned native resource', async () => {
  const calls: string[] = [];
  const result = await ensureApplicationLocalPostgresNetwork(input, async args => {
    calls.push(args.join(' '));
    if (args[0] === 'inspect' && args[2] === '{{json .}}') return inspected({});
    if (args[0] === 'inspect') return input.containerId;
    if (args[0] === 'network') return '';
    if (args[0] === 'port') return `127.0.0.1:${input.port}`;
    throw new Error('unexpected');
  }, async () => {});
  expect(calls).toContain(`network connect bridge ${input.containerId}`);
  expect(calls).toContain(`port ${input.containerId} 5432/tcp`);
  expect(result).toBe('repaired');
});

it('refuses default-bridge mutation without a current lease fence', async () => {
  const calls: string[] = [];
  const command = async (args: readonly string[]) => {
    calls.push(args[0] ?? '');
    return inspected({});
  };
  await expect(ensureApplicationLocalPostgresNetwork(input, command)).rejects.toThrow('network identity');
  await expect(ensureApplicationLocalPostgresNetwork(input, command, async () => { throw new Error('stale epoch'); }))
    .rejects.toThrow('network identity');
  expect(calls).toEqual(['inspect', 'inspect']);
});

it('does not mutate a healthy exact bridge attachment', async () => {
  const calls: string[] = [];
  const result = await ensureApplicationLocalPostgresNetwork(input, async args => {
    calls.push(args[0] ?? '');
    if (args[0] === 'inspect' && args[2] === '{{json .}}') return inspected({ bridge: {} });
    if (args[0] === 'inspect') return input.containerId;
    return `127.0.0.1:${input.port}`;
  });
  expect(calls).not.toContain('network');
  expect(result).toBe('attached');
});

it('refuses missing identity, retained volume, loopback binding, foreign network and post-repair race', async () => {
  for (const changed of [
    { Id: 'b'.repeat(64) }, { Name: '/another-postgres' },
    { HostConfig: { NetworkMode: 'bridge', PortBindings: { '5432/tcp': [{ HostIp: '0.0.0.0', HostPort: String(input.port) }] } } },
    { Mounts: [] }, { NetworkSettings: { Networks: { foreign: {} } } },
    { HostConfig: { NetworkMode: 'bridge', PortBindings: { '5432/tcp': [{ HostIp: '127.0.0.1', HostPort: String(input.port) }], '8080/tcp': [{ HostIp: '0.0.0.0', HostPort: '18080' }] } } },
    { NetworkSettings: { Networks: {}, Ports: { '5432/tcp': [{ HostIp: '0.0.0.0', HostPort: String(input.port) }] } } },
    { Mounts: [...localPostgresInspectMounts(input), { Type: 'bind', Source: '/foreign', Destination: '/foreign', RW: true }] },
  ]) {
    const calls: string[] = [];
    await expect(ensureApplicationLocalPostgresNetwork(input, async args => {
      calls.push(args[0] ?? '');
      return inspected({}, changed);
    })).rejects.toThrow('network identity');
    expect(calls).toEqual(['inspect']);
  }
  await expect(ensureApplicationLocalPostgresNetwork(input, async args => {
    if (args[0] === 'inspect' && args[2] === '{{json .}}') return inspected({});
    if (args[0] === 'inspect') return 'b'.repeat(64);
    return '';
  })).rejects.toThrow('network identity');
});
