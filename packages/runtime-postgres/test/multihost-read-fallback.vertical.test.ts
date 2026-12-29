// Replica-preferring multi-host PostgreSQL connection strings (`-ro:5432,-r:5432`)
// rely on postgres.js's native libpq multi-host parser and per-connection hostIndex = 0
// initialization: fresh connections always try the standby host first, immediately fall
// back to the secondary host on ECONNREFUSED without failing the query, and prefer the
// standby host again once it comes back online.
import postgres from 'postgres';
import { describe, expect, test } from 'vitest';
import { startScriptedPostgresServer } from './fixtures/scripted-postgres-server.mjs';

interface ScriptedSession {
  readonly statements: string[];
  readonly socket: { destroy(): void };
}

interface ScriptedServer {
  readonly port: number;
  readonly sessions: ScriptedSession[];
  readonly server: { close(cb?: () => void): void };
}

async function closeServer(instance: ScriptedServer): Promise<void> {
  for (const session of instance.sessions) session.socket.destroy();
  await new Promise<void>((resolve) => {
    instance.server.close(() => resolve());
  });
}

describe('multi-host replica-preferring PostgreSQL read connections', () => {
  test('prefers the first host, falls back on ECONNREFUSED, and snaps back after recovery', async () => {
    let roServer: ScriptedServer = await startScriptedPostgresServer();
    const roPort = roServer.port;
    const rServer: ScriptedServer = await startScriptedPostgresServer();
    const rPort = rServer.port;
    const url = `postgresql://reader:secret@127.0.0.1:${roPort},127.0.0.1:${rPort}/app`;

    try {
      // 1. When both hosts are reachable, queries land exclusively on the first (-ro) host.
      const firstClient = postgres(url, { max: 1, prepare: false, fetch_types: false, connect_timeout: 5, idle_timeout: 0, onnotice: () => {} });
      try {
        await firstClient.unsafe('select 1');
        expect(roServer.sessions.flatMap((session) => session.statements)).toEqual(['select 1']);
        expect(rServer.sessions).toHaveLength(0);
      } finally {
        await firstClient.end({ timeout: 1 });
      }

      // 2. When the first (-ro) host refuses connections, postgres.js falls back seamlessly to the second (-r) host.
      await closeServer(roServer);
      const failoverClient = postgres(url, { max: 1, prepare: false, fetch_types: false, connect_timeout: 5, idle_timeout: 0, onnotice: () => {} });
      try {
        await failoverClient.unsafe('select 2');
        expect(rServer.sessions.flatMap((session) => session.statements)).toEqual(['select 2']);
      } finally {
        await failoverClient.end({ timeout: 1 });
      }

      // 3. Once the first (-ro) host recovers, a fresh connection prefers it again instead of staying pinned to -r.
      roServer = await startScriptedPostgresServer({ port: roPort });
      const recoveredClient = postgres(url, { max: 1, prepare: false, fetch_types: false, connect_timeout: 5, idle_timeout: 0, onnotice: () => {} });
      try {
        await recoveredClient.unsafe('select 3');
        expect(roServer.sessions.flatMap((session) => session.statements)).toEqual(['select 3']);
        expect(rServer.sessions.flatMap((session) => session.statements)).toEqual(['select 2']);
      } finally {
        await recoveredClient.end({ timeout: 1 });
      }
    } finally {
      await closeServer(roServer).catch(() => {});
      await closeServer(rServer).catch(() => {});
    }
  });
});
