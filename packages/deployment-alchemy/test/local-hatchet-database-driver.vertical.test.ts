import { createServer, type Socket } from 'node:net';
import { expect, it } from 'vitest';
import { assertLocalHatchetDatabaseReady, localHatchetDatabaseFailureObservation } from '../src/local-hatchet-readiness.js';
import { createApplicationLocalHatchetArtifacts } from '../src/local-hatchet-artifacts.js';
import { withLocalHatchetArtifactFixture } from './fixtures/local-hatchet-private-artifacts.js';

// Real postgres.js and loopback sockets. The server emits synthetic PostgreSQL
// ErrorResponse frames; no real PostgreSQL query, Docker or dispatch is claimed.
async function withWireFailure(kind: '28P01' | '57014' | 'reset', run: (port: number) => Promise<void>) {
  const sockets = new Set<Socket>();
  const server = createServer(socket => {
    sockets.add(socket); socket.on('error', () => {}); socket.on('close', () => sockets.delete(socket));
    socket.once('data', () => {
      if (kind === 'reset') { socket.resetAndDestroy(); return; }
      const body = Buffer.from('SERROR\0VERROR\0C' + kind + '\0Msynthetic-private-wire-message\0\0');
      const header = Buffer.alloc(5); header[0] = 69; header.writeInt32BE(body.length + 4, 1);
      socket.end(Buffer.concat([header, body]));
    });
  });
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', () => { server.off('error', reject); resolve(); }); });
  try {
    const address = server.address(); if (!address || typeof address === 'string') throw Error('NEUTRAL_WIRE_LISTENER_MISSING');
    await run(address.port);
  } finally {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
}
it.each(['28P01', '57014', 'reset'] as const)('classifies the actual driver failure from loopback wire %s without a mocked SQL client', async kind => {
  await withWireFailure(kind, async port => withLocalHatchetArtifactFixture(async input => {
    await createApplicationLocalHatchetArtifacts(input, async () => {});
    const failure = await assertLocalHatchetDatabaseReady({ hostname: '127.0.0.1', port, database: 'hatchet', username: 'hatchet',
      artifactDirectory: input.directory, containerId: 'a'.repeat(64), maxConnections: 100 }, async () => {}).catch(cause => cause);
    expect(failure.message).toBe('LOCAL_HATCHET_OPERATIONAL_DATABASE_UNREADY'); expect(failure.cause).toBeUndefined();
    const observation = localHatchetDatabaseFailureObservation(failure);
    if (kind === 'reset') expect(['connection-reset', 'connection-closed']).toContain(observation?.failureClass);
    else expect(observation).toMatchObject({ sqlState: kind, failureClass: kind === '57014' ? 'timeout' : 'sqlstate' });
    expect(JSON.stringify(observation)).not.toContain('synthetic-private-wire-message');
  }));
}, 10000);
