// typecast-file-boundary: throwaway local PostgreSQL JSONB/codec round-trip regression checks.
import { spawn, spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq, sql as drizzleSql } from 'drizzle-orm';
import { jsonb, pgTable, text } from 'drizzle-orm/pg-core';
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApplicationPostgresDrizzle, createApplicationPostgresSql } from '../src/sql.js';

const sampleTable = pgTable('archimancy_jsonb_codec_samples', {
  id: text('id').primaryKey(),
  payload: jsonb('payload'),
});

function transactionDatabase(tx: { readonly database?: unknown }): PostgresJsDatabase {
  if (!tx.database) throw new Error('Expected tx.database on ApplicationPostgresTransactionSql.');
  return tx.database as PostgresJsDatabase;
}

function hasLocalPostgresBinaries(): boolean {
  const initdb = spawnSync('initdb', ['--version'], { encoding: 'utf8' });
  const pg = spawnSync('postgres', ['--version'], { encoding: 'utf8' });
  return initdb.status === 0 && pg.status === 0;
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        server.close();
        reject(new Error('Expected numeric TCP port.'));
        return;
      }
      const { port } = address;
      server.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

async function startTempPostgres() {
  const dir = await mkdtemp(join(tmpdir(), 'archimancy-jsonb-codecs-'));
  const dataDir = join(dir, 'data');
  await rm(dataDir, { recursive: true, force: true });
  const init = spawnSync('initdb', ['-D', dataDir, '-U', 'postgres', '-A', 'trust', '--encoding=UTF8', '--locale=C'], {
    encoding: 'utf8',
  });
  if (init.status !== 0) throw new Error(`initdb failed: ${init.stderr}`);
  const port = await freePort();
  const child = spawn('postgres', ['-D', dataDir, '-p', String(port), '-h', '127.0.0.1', '-k', ''], {
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr += String(chunk); });
  const url = `postgres://postgres@127.0.0.1:${port}/postgres`;
  const deadline = Date.now() + 15_000;
  let ready = false;
  while (Date.now() < deadline) {
    const probe = postgres(url, { max: 1, connect_timeout: 1 });
    try {
      await probe`SELECT 1`;
      ready = true;
      await probe.end({ timeout: 1 });
      break;
    } catch {
      await probe.end({ timeout: 1 }).catch(() => undefined);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  if (!ready) {
    child.kill('SIGTERM');
    throw new Error(`postgres failed to become ready: ${stderr}`);
  }
  return {
    url,
    async stop() {
      child.kill('SIGTERM');
      await new Promise((resolve) => child.once('exit', resolve));
      await rm(dir, { recursive: true, force: true });
    },
  };
}

const live = hasLocalPostgresBinaries() ? describe : describe.skip;

live('native shared pool tx.database JSONB and relational codecs against PostgreSQL', () => {
  let server: Awaited<ReturnType<typeof startTempPostgres>>;
  let nativeSql: ReturnType<typeof createApplicationPostgresSql>;
  let relational: ReturnType<typeof createApplicationPostgresDrizzle>;

  beforeAll(async () => {
    server = await startTempPostgres();
    nativeSql = createApplicationPostgresSql(server.url);
    relational = createApplicationPostgresDrizzle(server.url);
    await nativeSql.unsafe(`
      CREATE TABLE archimancy_jsonb_codec_samples (
        id text PRIMARY KEY,
        payload jsonb
      )
    `);
  }, 30_000);

  afterAll(async () => {
    await relational?.client.end();
    await nativeSql?.end();
    await server?.stop();
  });

  it('encodes JSONB values once through tx.database on default createApplicationPostgresSql including nested savepoints', async () => {
    const objectValue = { a: 1, nested: [true, 'x'] };
    const arrayValue = [1, 2, 'three'];

    await nativeSql.begin(async (tx) => {
      const db = transactionDatabase(tx);
      await db.insert(sampleTable).values([
        { id: 'obj', payload: objectValue },
        { id: 'arr', payload: arrayValue },
        { id: 'str', payload: 'hello' },
        { id: 'num', payload: 42 },
        { id: 'bool', payload: true },
        { id: 'nil', payload: null },
      ]);
      // Nested Drizzle savepoint must also carry relational codecs.
      await db.transaction(async (sp) => {
        await sp.insert(sampleTable).values([
          { id: 'sp-obj', payload: { inside: 'savepoint' } },
          { id: 'sp-str', payload: 'nested-str' },
        ]);
      });
    });

    const inspect = await nativeSql.unsafe(`
      SELECT id, jsonb_typeof(payload) AS typeof_payload, payload #>> '{}' AS text_value
      FROM archimancy_jsonb_codec_samples
      ORDER BY id
    `) as {
      id: string;
      typeof_payload: string | null;
      text_value: string | null;
    }[];
    const byId = new Map(inspect.map((row) => [row.id, row]));

    expect(byId.get('obj')?.typeof_payload).toBe('object');
    expect(byId.get('arr')?.typeof_payload).toBe('array');
    expect(byId.get('str')).toEqual({ id: 'str', typeof_payload: 'string', text_value: 'hello' });
    expect(byId.get('num')).toEqual({ id: 'num', typeof_payload: 'number', text_value: '42' });
    expect(byId.get('bool')).toEqual({ id: 'bool', typeof_payload: 'boolean', text_value: 'true' });
    expect(byId.get('nil')).toEqual({ id: 'nil', typeof_payload: null, text_value: null });
    expect(byId.get('sp-obj')?.typeof_payload).toBe('object');
    expect(byId.get('sp-str')).toEqual({ id: 'sp-str', typeof_payload: 'string', text_value: 'nested-str' });

    await nativeSql.begin(async (tx) => {
      const rows = await transactionDatabase(tx).select().from(sampleTable);
      const loaded = new Map(rows.map((row) => [row.id, row.payload]));
      expect(loaded.get('obj')).toEqual(objectValue);
      expect(loaded.get('arr')).toEqual(arrayValue);
      expect(loaded.get('str')).toBe('hello');
      expect(loaded.get('num')).toBe(42);
      expect(loaded.get('bool')).toBe(true);
      expect(loaded.get('nil')).toBeNull();
      expect(loaded.get('sp-obj')).toEqual({ inside: 'savepoint' });
      expect(loaded.get('sp-str')).toBe('nested-str');
    });
  });

  it('preserves native codecs on raw sql.unsafe/tx.unsafe and matches createApplicationPostgresDrizzle', async () => {
    await nativeSql.begin(async (tx) => {
      // Raw tx.unsafe keeps native postgres-js codecs (JS object -> jsonb object, timestamptz -> Date).
      await tx.unsafe(
        'INSERT INTO archimancy_jsonb_codec_samples (id, payload) VALUES ($1, $2::jsonb)',
        ['raw-obj', { raw: 1 }],
      );
      const [tsRow] = await tx.unsafe("SELECT '2026-01-02T03:04:05.000Z'::timestamptz AS ts");
      expect(tsRow?.ts).toBeInstanceOf(Date);
    });
    const [rootTsRow] = await nativeSql.unsafe("SELECT '2026-01-02T03:04:05.000Z'::timestamptz AS ts");
    expect(rootTsRow?.ts).toBeInstanceOf(Date);

    const [rawInspect] = await nativeSql.unsafe(`
      SELECT jsonb_typeof(payload) AS typeof_payload, payload
      FROM archimancy_jsonb_codec_samples
      WHERE id = 'raw-obj'
    `);
    expect(rawInspect?.typeof_payload).toBe('object');
    expect(rawInspect?.payload).toEqual({ raw: 1 });

    // Relational lease writes and reads identically to native tx.database.
    await relational.database.insert(sampleTable).values({ id: 'rel-obj', payload: { mode: 'relational' } });
    const [relInspect] = await nativeSql.unsafe(`
      SELECT jsonb_typeof(payload) AS typeof_payload
      FROM archimancy_jsonb_codec_samples
      WHERE id = 'rel-obj'
    `);
    expect(relInspect?.typeof_payload).toBe('object');
    const [relLoaded] = await relational.database
      .select()
      .from(sampleTable)
      .where(eq(sampleTable.id, 'rel-obj'));
    expect(relLoaded?.payload).toEqual({ mode: 'relational' });

    // Temporal/numeric text returned through tx.database matches createApplicationPostgresDrizzle exactly.
    const query = drizzleSql`SELECT
      ${JSON.stringify({ k: [1, 'v'] })}::json AS json_val,
      ${JSON.stringify({ k: [1, 'v'] })}::jsonb AS jsonb_val,
      ${'2026-01-02 03:04:05.123456+00'}::timestamptz AS timestamptz_val,
      ${'2026-01-02 03:04:05.123456'}::timestamp AS timestamp_val,
      ${'2026-01-02'}::date AS date_val,
      ${'03:04:05'}::time AS time_val,
      ${'12345.6789'}::numeric AS numeric_val`;
    const [expected] = await relational.database.execute(query);
    const [actual] = await nativeSql.begin(async (tx) => transactionDatabase(tx).execute(query));
    expect(actual).toEqual(expected);
  });
});
