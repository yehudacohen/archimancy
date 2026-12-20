import { createServer, type Server } from 'node:net';
import { mkdtemp, rm, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LocalSupervisorPlan } from '@archimancy/deployment-contract';
import { describe, expect, it } from 'vitest';
import { startLocalSupervisor, type LocalSupervisorDriver } from '../src/local-supervisor.js';
import { LocalPortReservations } from '../src/local-port-reservations.js';

async function listen(port: number): Promise<Server> {
  const server = createServer(socket => socket.destroy());
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  return server;
}
async function close(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
}

describe('local port reservations', () => {
  it('prevents another listener from taking allocated ports until each handoff', async () => {
    const broker = new LocalPortReservations();
    try {
      const first = await broker.allocate();
      const second = await broker.allocate();
      expect(first).not.toBe(second);
      for (const port of [first, second]) { expect(port).toBeGreaterThanOrEqual(20_000); expect(port).toBeLessThan(30_000); }
      await expect(listen(first)).rejects.toMatchObject({ code: 'EADDRINUSE' });
      await expect(listen(second)).rejects.toMatchObject({ code: 'EADDRINUSE' });
      await broker.release([first]);
      const workload = await listen(first);
      try {
        await expect(listen(second)).rejects.toMatchObject({ code: 'EADDRINUSE' });
      } finally { await close(workload); }
      await broker.close();
      const remaining = await listen(second);
      await close(remaining);
    } finally { await broker.close(); }
  });

  it('fails on an occupied retained port without replacing it or disturbing its owner', async () => {
    const owner = await listen(0);
    const address = owner.address();
    if (!address || typeof address === 'string') throw new Error('Missing listener address');
    const broker = new LocalPortReservations();
    try {
      await expect(broker.reserve([address.port])).rejects.toThrow(`Local port ${address.port} is unavailable`);
      expect(owner.listening).toBe(true);
    } finally { await broker.close(); await close(owner); }
  });

  it('can reserve the same retained mapping again after workload shutdown', async () => {
    const broker = new LocalPortReservations();
    try {
      const port = await broker.allocate();
      await broker.release([port]);
      const workload = await listen(port);
      await close(workload);
      await broker.reserve([port, port]);
      await expect(listen(port)).rejects.toMatchObject({ code: 'EADDRINUSE' });
    } finally { await broker.close(); }
  });
});

async function supervisorProof(failFirst: boolean): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-port-handoff-'));
  const servers = new Map<string, Server>();
  const ports: number[] = [];
  const plan: LocalSupervisorPlan = {
    apiVersion: 'archimancy.localSupervisor/v1alpha1', application: 'port-proof',
    target: 'aws-local', profile: 'local', projectDigest: 'sha256:port-proof', diagnostics: [],
    bindings: [
      { id: 'endpoint:first:http', owner: 'first', kind: 'endpoint', sensitivity: 'public' },
      // typecast: Keep mapped binding kind and sensitivity within the deployment contract unions.
      ...['first', 'second'].map(id => ({ id: `port:${id}:http`, owner: id, kind: 'port' as const, sensitivity: 'public' as const })),
    ],
    resources: ['first', 'second'].map(id => ({
      id, kind: 'process', command: process.execPath, args: [], cwd: root,
      environment: [{ name: 'PORT', binding: `port:${id}:http` }], watch: [], reloadGroup: 'web',
      dependsOn: id === 'second' ? ['first'] : [],
      lifecycle: { ownership: 'application', retention: 'ephemeral' },
      health: { kind: 'tcp', portBinding: `port:${id}:http`, timeoutMs: 1000 },
      provenance: { graphNodeId: `server.${id}` },
    })),
  };
  const driver: LocalSupervisorDriver = {
    async startProcess(resource, environment) {
      const port = Number(environment.PORT);
      servers.set(resource.id, await listen(port));
      return { resourceId: resource.id, runtimeId: resource.id, kind: 'process' };
    },
    async startContainer() { throw new Error('Unexpected container'); },
    async waitHealthy(resource, bindings) {
      if (resource.id !== 'first') return;
      const first = Number(bindings['port:first:http']);
      const second = Number(bindings['port:second:http']);
      expect(bindings['endpoint:first:http']).toBe(`http://127.0.0.1:${first}`);
      ports.push(first, second);
      await expect(listen(second)).rejects.toMatchObject({ code: 'EADDRINUSE' });
      if (failFirst) throw new Error('Controlled startup failure');
    },
    async stop(resource) {
      const server = servers.get(resource.resourceId);
      if (server) { servers.delete(resource.resourceId); await close(server); }
    },
    async remove() {},
  };
  const stateRoot = join(root, 'state');
  try {
    const starting = startLocalSupervisor(plan, { cwd: root, stdout() {}, stderr() {} }, { stateRoot, driver });
    if (failFirst) await expect(starting).rejects.toThrow('Controlled startup failure');
    else {
      const session = await starting;
      expect(servers.size).toBe(2);
      await session.reload();
      expect(servers.size).toBe(2);
      expect(ports.slice(2)).toEqual(ports.slice(0, 2));
      await session.stop();
    }
    expect(ports).toHaveLength(failFirst ? 2 : 4);
    expect(servers.size).toBe(0);
    for (const port of ports) { const probe = await listen(port); await close(probe); }
    await expect(access(join(stateRoot, 'lease.json'))).rejects.toMatchObject({ code: 'ENOENT' });
  } finally {
    for (const server of servers.values()) await close(server);
    await rm(root, { recursive: true, force: true });
  }
}

it('holds later resource ports while an earlier resource is starting and releases only at handoff', async () => {
  await supervisorProof(false);
});

it('releases unused reservations and the ownership lease when an earlier resource fails', async () => {
  await supervisorProof(true);
});


it('reports exhaustion without taking an occupied port or disturbing its owner', async () => {
  const owner = await listen(0);
  const address = owner.address();
  if (!address || typeof address === 'string') throw new Error('Missing listener address');
  const broker = new LocalPortReservations([address.port, address.port]);
  try {
    await expect(broker.allocate()).rejects.toThrow(`could not reserve a service port in ${address.port}–${address.port}`);
    expect(owner.listening).toBe(true);
  } finally { await broker.close(); await close(owner); }
});
