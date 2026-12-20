// Real postgres.js transport to a neutral owned silent TCP peer; no real SQL
// server, restricted-role row, PostgreSQL rollback or original intake is claimed.
import { createServer, type Socket } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it, vi } from 'vitest';
import { createApplicationLocalPostgresArtifacts } from '../src/local-postgres-artifacts.js';
import { observeApplicationLocalPostgresRestrictedRuntime } from '../src/local-postgres-connection.js';

it('joins real postgres.js connection retirement when claim loss interrupts a silent readiness peer', async () => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-restricted-transport-'));
  const sockets = new Set<Socket>(); let accepted = 0, closed = 0;
  const server = createServer(socket => { accepted++; sockets.add(socket); socket.on('error', () => {});
    socket.once('close', () => { closed++; sockets.delete(socket); }); socket.resume(); });
  const loss = new AbortController(), cause = new Error('neutral restricted readiness epoch expired');
  let pending: Promise<unknown> | undefined;
  try {
    const artifactDirectory = join(root, 'database'); await createApplicationLocalPostgresArtifacts(artifactDirectory, 'archimancy_runtime');
    await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    const address = server.address(); if (!address || typeof address === 'string') throw new Error('Neutral TCP address unavailable');
    pending = observeApplicationLocalPostgresRestrictedRuntime({ artifactDirectory, hostname: '127.0.0.1', port: address.port }, loss.signal).catch(error => error);
    await vi.waitFor(() => expect(accepted).toBe(1), { timeout: 2000 });
    loss.abort(cause);
    await vi.waitFor(() => expect(closed).toBe(1), { timeout: 2000 });
    expect(await pending).toBe(cause); expect(sockets.size).toBe(0);
  } finally {
    loss.abort(cause); for (const socket of sockets) socket.destroy();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await pending; await rm(root, { recursive: true, force: true });
  }
}, 12000);
