import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createApplicationPostgresSql } from '@archimancy/runtime-postgres/sql';
import { describe, expect, it } from 'vitest';
import type { ApplicationRuntimeModelContract } from '../src/application-models.js';
import { applicationPostgresModelReadClients } from '../src/model-command-postgres-runtime.js';

function model(native: boolean): ApplicationRuntimeModelContract {
  return {
    name: 'BoundedSelection', tableName: native ? 'native_selection' : 'json_selection',
    provider: 'postgres', database: 'application', clusterName: 'test-db',
    secretName: 'test-db', secretKey: 'uri', connectionEnvName: 'UNUSED_QUERY_TEST_DATABASE',
    constraints: [], indexes: [], retention: { mode: 'retain' },
    // typecast: Keep the native storage discriminator narrow when conditionally spreading the fixture.
    ...(native ? { storageShape: 'native-relational' as const, nativeRelational: {
      identity: { property: 'id', column: 'id' },
      columns: [{ property: 'id', column: 'id' }, { property: 'group', column: 'group_id' }],
    } } : {}),
  };
}

describe('bounded model selection lookahead', () => {
  it.each([false, true])('keeps the sentinel row for storage native=%s', async native => {
    const rows = Array.from({ length: 101 }, (_, index) => ({
      id: String(index + 1).padStart(3, '0'), group_id: 'selected',
      spec: { group: 'selected' }, revision: 'r1',
    }));
    const queries: string[] = [];
    const database = {
      async unsafe(query: string) { queries.push(query); return rows; },
      json(value: unknown) { return value; },
      async end() {},
    };
    const clients = await applicationPostgresModelReadClients(database, [model(native)]);
    const page = await clients.BoundedSelection?.query({ where: { group: 'selected' }, limit: 101 });
    expect(page?.items).toHaveLength(101);
    expect(page?.items.at(-1)?.id).toBe('101');
    expect(queries).toHaveLength(1);
    expect(queries[0]).toContain('LIMIT 101');
    expect(queries[0]).not.toContain('FOR UPDATE');
  });

  it.each([0, -1, 1.5, 102, Number.NaN, Number.POSITIVE_INFINITY])('rejects invalid limit %s before querying', async limit => {
    let queried = false;
    const database = { async unsafe() { queried = true; return []; }, json(value: unknown) { return value; }, async end() {} };
    const clients = await applicationPostgresModelReadClients(database, [model(true)]);
    await expect(clients.BoundedSelection?.query({ limit })).rejects.toThrow(/query-limit-invalid/);
    expect(queried).toBe(false);
  });
});

describe.runIf(process.env.ARCHIMANCY_LOCAL_POSTGRES_TEST === '1')('owned PostgreSQL selection lookahead', () => {
  it('retains the 101st matching row and excludes a different group in both storage shapes', async () => {
    const name = `archimancy-query-lookahead-${randomUUID()}`;
    const docker = (args: string[]) => execFileSync('docker', args, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
    let database: ReturnType<typeof createApplicationPostgresSql> | undefined;
    try {
      docker(['run', '-d', '--name', name, '-p', '127.0.0.1::5432', '-e', 'POSTGRES_HOST_AUTH_METHOD=trust', '-e', 'POSTGRES_USER=archimancy', 'postgres:17-alpine']);
      const port = Number(docker(['inspect', '--format', '{{(index (index .NetworkSettings.Ports "5432/tcp") 0).HostPort}}', name]));
      database = createApplicationPostgresSql(`postgres://archimancy@127.0.0.1:${port}/archimancy`, { max: 1, prepare: false });
      const deadline = Date.now() + 30_000;
      for (;;) {
        try { await database.unsafe('SELECT 1'); break; }
        catch (error) { if (Date.now() >= deadline) throw error; await new Promise(resolve => setTimeout(resolve, 100)); }
      }
      await database.unsafe('CREATE TABLE native_selection (id text PRIMARY KEY, group_id text NOT NULL)');
      await database.unsafe('CREATE TABLE json_selection (id text PRIMARY KEY, spec jsonb NOT NULL, status jsonb, revision text NOT NULL)');
      await database.unsafe("INSERT INTO native_selection SELECT lpad(n::text,3,'0'), CASE WHEN n <= 101 THEN 'selected' ELSE 'other' END FROM generate_series(1,102) n");
      await database.unsafe("INSERT INTO json_selection SELECT id, jsonb_build_object('group',group_id),NULL,'r1' FROM native_selection");
      for (const native of [false, true]) {
        const clients = await applicationPostgresModelReadClients(database, [model(native)]);
        const ordinary = await clients.BoundedSelection?.query({ where: { group: 'selected' }, limit: 100 });
        expect(ordinary?.items).toHaveLength(100);
        const lookahead = await clients.BoundedSelection?.query({ where: { group: 'selected' }, limit: 101 });
        expect(lookahead?.items).toHaveLength(101);
        expect(lookahead?.items.at(-1)?.id).toBe('101');
        expect(lookahead?.items.every(item => Reflect.get(item.spec, 'group') === 'selected')).toBe(true);
      }
    } finally {
      await database?.end({ timeout: 5 });
      docker(['rm', '-f', name]);
    }
  }, 60_000);
});
