// typecast-file-boundary: The PGlite adapter implements the narrow PostgreSQL transaction contract.
import { PGlite, type Transaction } from '@electric-sql/pglite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applicationModelMigrationSql, type ApplicationModelCommandContext, type ApplicationModelCommandParticipantClient,
  type ApplicationModelFindPageOptions, type ApplicationModelQueryCursor, type ApplicationRuntimeModelContract } from '../src/application-models.js';
import { executePostgresModelCommand } from '../src/model-command-postgres-runtime.js';
import { applicationManagedModelIdentityKey, type ApplicationPostgresSql, type ApplicationPostgresTransactionSql } from '../src/postgres-runtime-contract.js';
import { isApplicationExecutionContractError } from '../src/application-execution-contract-error.js';

const domain: ApplicationRuntimeModelContract = { name: 'PageDomain', tableName: 'page_domain', provider: 'postgres',
  database: 'application', clusterName: 'fixture', secretName: 'fixture', secretKey: 'uri', connectionEnvName: 'UNUSED_PAGE_DATABASE',
  constraints: [], indexes: [], retention: { mode: 'retain' } };
const envelope: ApplicationRuntimeModelContract = { ...domain, name: 'PageEnvelope', tableName: 'page_envelope' };
const native: ApplicationRuntimeModelContract = { ...domain, name: 'PageNative', tableName: 'page_native', storageShape: 'native-relational',
  nativeRelational: { identity: { property: 'recordKey', column: 'record_key' }, columns: [
    { property: 'recordKey', column: 'record_key' }, { property: 'group', column: 'group_id' }, { property: 'createdAt', column: 'created_at' },
  ] } };

describe('active participant identity-keyset pages', () => {
  let engine: PGlite;
  let sql: ApplicationPostgresSql;
  let sequence: number;
  let queries: string[];
  beforeEach(async () => {
    engine = new PGlite(); sequence = 0; queries = [];
    await engine.exec(applicationModelMigrationSql(domain));
    await engine.exec(applicationModelMigrationSql(envelope));
    await engine.exec("CREATE TABLE page_native (record_key integer PRIMARY KEY, group_id text NOT NULL, created_at timestamptz NOT NULL DEFAULT '2026-01-01T00:00:00Z')");
    await engine.query('INSERT INTO page_domain (id,spec,revision) VALUES ($1,$2::jsonb,$3)', ['domain', JSON.stringify({ state: 'original' }), 'r1']);
    sql = adapter(engine, query => queries.push(query));
  });
  afterEach(async () => { await engine.close(); });

  const run = (models: readonly ApplicationRuntimeModelContract[], handler: (context: ApplicationModelCommandContext) => Promise<void>) => {
    const id = `page-command-${++sequence}`;
    return sql.begin(transaction => executePostgresModelCommand({ bindingId: 'neutral-page-command', command: { name: 'neutral.page', version: 'v1' },
      model: domain, models: [domain, ...models], selfRead: true, ordering: 'serial', retry: { mode: 'never' },
      history: false, outbox: [], commands: [], schemas: { input: {}, output: {}, errors: {}, events: {}, commands: {} },
      message: { id, input: {}, targetKey: 'domain', idempotencyKey: id, recordedAt: '2026-10-12T00:00:00Z' }, transaction,
      async handler(target, _input, context) { target.patch({ spec: { state: 'committed' } }); await handler(context); return {}; },
    }));
  };

  async function seed(count = 203) {
    await engine.query("INSERT INTO page_native (record_key,group_id) SELECT n, CASE WHEN n <= $1 THEN 'chosen' ELSE 'other' END FROM generate_series(1,$1::integer+1) n", [count]);
    await engine.query("INSERT INTO page_envelope SELECT lpad(record_key::text,4,'0'),jsonb_build_object('group',group_id),NULL,'r1' FROM page_native");
  }
  function page(client: ApplicationModelCommandParticipantClient | undefined, options: ApplicationModelFindPageOptions<object>) {
    if (!client?.findPage) throw new Error('Missing genuine participant page client');
    return client.findPage(options);
  }

  it('retains legacy 101 selection and refuses 102 before SQL inside the active command', async () => {
    await run([native], async context => {
      const client = context.models[native.name]; if (!client) throw new Error('Missing native participant');
      const before = queries.length;
      const overCap: number = 102;
      await expect(client.query({ limit: overCap })).rejects.toMatchObject({ code: 'COMMAND_PARTICIPANT_QUERY_LIMIT_INVALID', retryable: false });
      expect(queries).toHaveLength(before);
      await expect(client.query({ limit: 101 })).resolves.toEqual({ items: [] });
      expect(queries.slice(before)).toHaveLength(1);
      expect(queries.at(-1)).toContain('LIMIT 101 FOR SHARE');
    });
  });

  it.each([envelope, native])('walks more than 101 rows in bounded share-locked pages for $name', async model => {
    await seed(); const selected: string[] = [], values: unknown[] = [];
    await run([model], async context => {
      let cursor: ApplicationModelQueryCursor | undefined;
      do {
        const result = await page(context.models[model.name], { where: { group: 'chosen' }, limit: 100, ...(cursor ? { cursor } : {}) });
        expect(result.items.length).toBeLessThanOrEqual(100);
        selected.push(...result.items.map(row => row.id));
        values.push(...result.items.map(row => Reflect.get(row.spec, 'recordKey')));
        if (result.nextCursor) expect(JSON.stringify(result.nextCursor)).toBe('{}');
        cursor = result.nextCursor;
      } while (cursor);
    });
    expect(selected).toEqual(Array.from({ length: 203 }, (_, index) => model === native ? String(index + 1) : String(index + 1).padStart(4, '0')));
    if (model === native) expect(values).toEqual(Array.from({ length: 203 }, (_, index) => index + 1));
    const reads = queries.filter(query => query.startsWith('SELECT') && query.includes(`FROM "${model.tableName}"`));
    expect(reads).toHaveLength(3);
    for (const query of reads) { expect(query).toContain('LIMIT 101 FOR SHARE'); expect(query).not.toContain('OFFSET'); }
    expect(reads[1]).toContain(' > $2');
  });

  it('continues after an entirely hidden raw page without exposing deleting rows', async () => {
    await seed();
    const managed = { ...native, managed: { applicationId: 'neutral-page-app', statusSchemaVersion: 'v1', initialStatus: {} } };
    for (let identity = 1; identity <= 100; identity++) await engine.query(`INSERT INTO archimancy_managed_model_lifecycle (application_id,model_name,identity_key,identity,uid,generation,desired_digest,resource_version,status_schema_version,status,created_at,deletion_timestamp)
      VALUES ($1,$2,$3,$4::jsonb,$5::uuid,1,'neutral-fixture',1,'v1','{}',now(),now())`,
      ['neutral-page-app', native.name, applicationManagedModelIdentityKey(String(identity)), JSON.stringify(String(identity)), '00000000-0000-4000-8000-' + String(identity).padStart(12, '0')]);
    const values: string[] = [];
    await run([managed], async context => {
      const first = await page(context.models[native.name], { where: { group: 'chosen' }, limit: 100 });
      expect(first.items).toEqual([]); expect(first.nextCursor).toBeDefined();
      let cursor = first.nextCursor;
      while (cursor) { const result = await page(context.models[native.name], { where: { group: 'chosen' }, limit: 100, cursor });
        values.push(...result.items.map(row => row.id)); cursor = result.nextCursor; }
    });
    expect(values).toEqual(Array.from({ length: 103 }, (_, index) => String(index + 101)));
  });

  it('refuses changed filters and fabricated or foreign participant cursors before page SQL', async () => {
    await seed();
    await run([envelope, native], async context => {
      const first = await page(context.models[envelope.name], { where: { group: 'chosen' }, limit: 2 });
      if (!first.nextCursor) throw new Error('Missing continuation');
      const before = queries.length;
      for (const action of [
        () => page(context.models[envelope.name], { where: { group: 'other' }, limit: 2, cursor: first.nextCursor }),
        () => page(context.models[native.name], { where: { group: 'chosen' }, limit: 2, cursor: first.nextCursor }),
        () => page(context.models[envelope.name], { where: { group: 'chosen' }, limit: 2, cursor: {} as ApplicationModelQueryCursor }),
      ]) { let caught: unknown; try { await action(); } catch (cause) { caught = cause; }
        expect(caught).toBeInstanceOf(Error); expect(isApplicationExecutionContractError(caught)).toBe(true);
        expect(String(caught)).toContain('page-cursor-invalid'); }
      expect(queries).toHaveLength(before);
      const next = await page(context.models[envelope.name], { where: { group: 'chosen' }, limit: 2, cursor: first.nextCursor });
      expect(next.items.map(row => row.id)).toEqual(['0003', '0004']);
    });
  });

  it('rejects escaped clients and cursor transfer to a later transaction', async () => {
    await seed(); let saved: ApplicationModelCommandParticipantClient | undefined, cursor: ApplicationModelQueryCursor | undefined;
    await run([envelope], async context => { saved = context.models[envelope.name]; cursor = (await page(saved, { limit: 1 })).nextCursor; });
    const before = queries.length;
    await expect(page(saved, { limit: 1, cursor })).rejects.toThrow('participant-transaction-mismatch');
    expect(queries).toHaveLength(before);
    await run([envelope], async context => {
      await expect(page(saved, { limit: 1, cursor })).rejects.toThrow('participant-transaction-mismatch');
      await expect(page(context.models[envelope.name], { limit: 1, cursor })).rejects.toThrow('page-cursor-invalid');
    });
  });

  it.each([0, -1, 101, 1.5, NaN, Infinity])('rejects page limit %s without widening the existing SQL bound', async limit => {
    await run([envelope], async context => {
      const before = queries.length;
      await expect(page(context.models[envelope.name], { limit })).rejects.toThrow('page-limit-invalid');
      expect(queries).toHaveLength(before);
    });
  });

  it('binds native date filters by type and value without treating strings as identical', async () => {
    await seed();
    await run([native], async context => {
      const at = new Date('2026-01-01T00:00:00Z');
      const first = await page(context.models[native.name], { where: { createdAt: at, group: 'chosen' }, limit: 2 });
      if (!first.nextCursor) throw new Error('Missing date-filter continuation');
      const cursor = first.nextCursor;
      const second = await page(context.models[native.name], { where: { group: 'chosen', createdAt: new Date(at) }, limit: 2, cursor });
      expect(second.items.map(row => row.id)).toEqual(['3', '4']);
      const before = queries.length;
      for (const createdAt of [at.toISOString(), new Date('2026-01-02T00:00:00Z')]) {
        await expect(page(context.models[native.name], { where: { group: 'chosen', createdAt }, limit: 2, cursor }))
          .rejects.toMatchObject({ code: 'COMMAND_PARTICIPANT_PAGE_CURSOR_INVALID' });
      }
      expect(queries).toHaveLength(before);
    });
  });

  it('refuses invalid options and lossy non-finite filters before selection SQL', async () => {
    await run([native], async context => {
      const before = queries.length;
      for (const where of [{ group: NaN }, { group: Infinity }, { group: { nested: undefined } }]) {
        await expect(page(context.models[native.name], { where, limit: 1 })).rejects.toMatchObject({ code: 'COMMAND_PARTICIPANT_PAGE_FILTER_INVALID', retryable: false });
      }
      for (const invalid of [null, 3, []]) {
        await expect(page(context.models[native.name], invalid as never)).rejects.toMatchObject({ code: 'COMMAND_PARTICIPANT_QUERY_UNSUPPORTED' });
      }
      expect(queries).toHaveLength(before);
    });
  });

  it('refuses a bigint JSONB filter with a closed code before selection SQL', async () => {
    await run([envelope], async context => {
      const before = queries.length;
      await expect(page(context.models[envelope.name], { where: { group: 1n }, limit: 1 }))
        .rejects.toMatchObject({ code: 'COMMAND_PARTICIPANT_PAGE_FILTER_INVALID', retryable: false });
      expect(queries).toHaveLength(before);
    });
  });

  it('rolls back participant writes and the primary staged mutation after a paged overflow refusal', async () => {
    await seed(138);
    await expect(run([envelope, native], async context => {
      const journal = context.models[envelope.name]; if (!journal) throw new Error('Missing journal participant');
      await journal.create({ id: 'new-journal', spec: { group: 'journal' } });
      const first = await page(context.models[native.name], { where: { group: 'chosen' }, limit: 100 });
      const second = await page(context.models[native.name], { where: { group: 'chosen' }, limit: 100, cursor: first.nextCursor });
      if (first.items.length + second.items.length > 137) throw new Error('NEUTRAL_AUTHORED_SCAN_QUOTA_EXCEEDED');
    })).rejects.toThrow('NEUTRAL_AUTHORED_SCAN_QUOTA_EXCEEDED');
    expect((await engine.query('SELECT spec FROM page_domain WHERE id=$1', ['domain'])).rows).toEqual([{ spec: { state: 'original' } }]);
    expect((await engine.query('SELECT count(*)::int AS count FROM page_envelope WHERE id=$1', ['new-journal'])).rows).toEqual([{ count: 0 }]);
    expect((await engine.query('SELECT count(*)::int AS count FROM archimancy_command_results')).rows).toEqual([{ count: 0 }]);
  });

  it('allows page-and-delete cleanup without offset skips', async () => {
    await seed();
    await run([envelope], async context => {
      const client = context.models[envelope.name]; if (!client) throw new Error('Missing cleanup participant');
      let cursor: ApplicationModelQueryCursor | undefined, deleted = 0;
      do { const result = await page(client, { where: { group: 'chosen' }, limit: 100, ...(cursor ? { cursor } : {}) });
        for (const row of result.items) { await client.delete({ id: row.id }); deleted++; }
        cursor = result.nextCursor;
      } while (cursor);
      expect(deleted).toBe(203);
    });
    expect((await engine.query('SELECT id FROM page_envelope ORDER BY id')).rows).toEqual([{ id: '0204' }]);
  });
});

function adapter(engine: PGlite, observe: (query: string) => void): ApplicationPostgresSql {
  const transaction = (database: PGlite | Transaction): ApplicationPostgresTransactionSql => ({
    async unsafe(query, parameters) { observe(query); if (query.includes('pg_advisory_xact_lock')) return [];
      return (await database.query<Record<string, unknown>>(query, [...(parameters ?? [])])).rows; },
    json: value => JSON.stringify(value),
  });
  return { ...transaction(engine), begin: work => engine.transaction(scope => work(transaction(scope))), end: () => engine.close() };
}
