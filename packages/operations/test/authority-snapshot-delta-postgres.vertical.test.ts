import { PGlite } from '@electric-sql/pglite';
import { describe, expect, it } from 'vitest';
import type { ApplicationPermissionRecord } from '@archimancy/core';
import { PostgresApplicationAuthorityRepository, prepareApplicationAuthorityPostgres } from '../src/index.js';
import type { ApplicationAuthorityPostgresSql } from '../src/postgres.js';

describe('PostgreSQL authority snapshot cache', () => {
  it('reloads only the records written after the cached ones and nothing while the revision is unchanged', async () => {
    const database = new PGlite();
    const queries: string[] = [];
    let rowsRead = 0;
    const execute = async (run: (query: string, parameters: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>, query: string, parameters: readonly unknown[] = []) => {
      queries.push(query.replace(/\s+/g, ' ').trim());
      const { rows } = await run(query, [...parameters]);
      if (query.trimStart().startsWith('SELECT kind, id, document')) rowsRead += rows.length;
      return rows;
    };
    const sql: ApplicationAuthorityPostgresSql = {
      unsafe: (query, parameters) => execute((text, values) => database.query<Record<string, unknown>>(text, values), query, parameters),
      begin: work => database.transaction(connection => work({
        unsafe: (query, parameters) => execute((text, values) => connection.query<Record<string, unknown>>(text, values), query, parameters),
      })),
    };
    const permission = (index: number, name = `permission-${index}`): ApplicationPermissionRecord => ({
      apiVersion: 'archimancy.permission/v1alpha1',
      id: `perm-${String(index).padStart(4, '0')}`,
      name,
      origin: 'runtime',
      catalogRevision: 'r1',
      operationIds: ['archimancy://queries/entries/list'],
      scope: { kind: 'all' },
      grantable: true,
      createdAt: '2026-12-06T00:00:00.000Z',
    });
    try {
      await prepareApplicationAuthorityPostgres(sql);
      // A second preparation keeps the schema as it is.
      await prepareApplicationAuthorityPostgres(sql);
      const reader = new PostgresApplicationAuthorityRepository(sql, 'neutral');
      const writer = new PostgresApplicationAuthorityRepository(sql, 'neutral');
      for (let index = 0; index < 100; index += 1) await writer.putPermission(permission(index));
      // Records of other kinds take no change position.
      await database.query("INSERT INTO archimancy_authority_records (application, kind, id, document) VALUES ('neutral', 'capacity', 'c1', '{}')");
      await expect(database.query("SELECT count(*)::int AS count FROM archimancy_authority_records WHERE change_position IS NULL")).resolves.toMatchObject({ rows: [{ count: 1 }] });

      expect((await reader.snapshot()).permissions).toHaveLength(100);
      rowsRead = 0;
      for (let index = 100; index < 110; index += 1) {
        await writer.putPermission(permission(index));
        const snapshot = await reader.snapshot();
        expect(snapshot.permissions.map(entry => entry.id)).toEqual(Array.from({ length: index + 1 }, (_, value) => permission(value).id));
      }
      expect(rowsRead).toBe(10);

      await writer.putPermission(permission(3, 'renamed'));
      expect((await reader.snapshot()).permissions.find(entry => entry.id === permission(3).id)?.name).toBe('renamed');

      queries.length = 0;
      const first = await reader.snapshot();
      const second = await reader.snapshot();
      expect(second).toBe(first);
      expect(queries.filter(query => query.startsWith('SELECT kind, id, document'))).toEqual([]);
      // Each check is one row: the revision and the newest record position (an index probe), never the records.
      expect(queries.every(query => query.startsWith('SELECT revision, (SELECT max(change_position) FROM archimancy_authority_records'))).toBe(true);

      // A second repository instance bound to the same SQL pool shares the per-revision cache
      // with zero repeat full-table scans while the revision is unchanged, and reloads via delta when bumped.
      queries.length = 0;
      const sibling = new PostgresApplicationAuthorityRepository(sql, 'neutral');
      const siblingSnapshot = await sibling.snapshot();
      expect(siblingSnapshot).toBe(first);
      expect(queries.filter(query => query.startsWith('SELECT kind, id, document'))).toEqual([]);

      await writer.putPermission(permission(110));
      queries.length = 0;
      rowsRead = 0;
      const bumped = await sibling.snapshot();
      expect(bumped.permissions).toHaveLength(111);
      expect(rowsRead).toBe(1);
      expect(queries.filter(query => query.includes('AND kind IN'))).toEqual([]);
    } finally {
      await database.close();
    }
  });

  it('never shares a snapshot that saw a write its transaction then rolled back', async () => {
    // Neutral regression: a transaction revoked a record through one binding of the repository and then read the
    // snapshot through another. The reading binding had written nothing itself, so it published what it read, the
    // uncommitted revocation included, to the cache every reader of the pool shares. After the rollback every later
    // read reused that cache, and the record stayed revoked though no revocation ever committed.
    const database = new PGlite();
    const sql: ApplicationAuthorityPostgresSql = {
      unsafe: async (query, parameters = []) => (await database.query<Record<string, unknown>>(query, [...parameters])).rows,
      begin: work => database.transaction(connection => work({
        unsafe: async (query, parameters = []) => (await connection.query<Record<string, unknown>>(query, [...parameters])).rows,
      })),
    };
    const permission = (name: string): ApplicationPermissionRecord => ({
      apiVersion: 'archimancy.permission/v1alpha1',
      id: 'perm-rollback',
      name,
      origin: 'runtime',
      catalogRevision: 'r1',
      operationIds: ['archimancy://queries/entries/list'],
      scope: { kind: 'all' },
      grantable: true,
      createdAt: '2026-12-12T00:00:00.000Z',
    });
    try {
      await prepareApplicationAuthorityPostgres(sql);
      const repository = new PostgresApplicationAuthorityRepository(sql, 'neutral-rollback');
      await repository.putPermission(permission('committed'));
      expect((await repository.snapshot()).permissions.map(entry => entry.name)).toEqual(['committed']);
      await expect(sql.begin(async transaction => {
        await repository.withinTransaction(transaction, () => repository.putPermission(permission('rolled-back')));
        // A later binding on the same transaction sees its own transaction's write, as it must.
        const inside = await repository.withinTransaction(transaction, () => repository.snapshot());
        expect(inside.permissions.map(entry => entry.name)).toEqual(['rolled-back']);
        throw new Error('roll back');
      })).rejects.toThrow('roll back');
      // Only committed authority is read afterwards, by this repository and by a sibling on the same pool.
      expect((await repository.snapshot()).permissions.map(entry => entry.name)).toEqual(['committed']);
      expect((await new PostgresApplicationAuthorityRepository(sql, 'neutral-rollback').snapshot()).permissions.map(entry => entry.name))
        .toEqual(['committed']);
    } finally {
      await database.close();
    }
  });

  it('coalesces concurrent cold snapshot reads into one scan and avoids scanning records for revision-only reads', async () => {
    const database = new PGlite();
    const queries: string[] = [];
    const execute = async (run: (query: string, parameters: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>, query: string, parameters: readonly unknown[] = []) => {
      queries.push(query.replace(/\s+/g, ' ').trim());
      const { rows } = await run(query, [...parameters]);
      return rows;
    };
    const sql: ApplicationAuthorityPostgresSql = {
      unsafe: (query, parameters) => execute((text, values) => database.query<Record<string, unknown>>(text, values), query, parameters),
      begin: work => database.transaction(connection => work({
        unsafe: (query, parameters) => execute((text, values) => connection.query<Record<string, unknown>>(text, values), query, parameters),
      })),
    };
    try {
      await prepareApplicationAuthorityPostgres(sql);
      const writer = new PostgresApplicationAuthorityRepository(sql, 'neutral-burst');
      for (let index = 0; index < 40; index += 1) {
        await writer.putPermission({
          apiVersion: 'archimancy.permission/v1alpha1',
          id: `perm-${String(index).padStart(4, '0')}`,
          name: `permission-${index}`,
          origin: 'runtime',
          catalogRevision: 'r1',
          operationIds: ['archimancy://queries/entries/list'],
          scope: { kind: 'all' },
          grantable: true,
          createdAt: '2026-12-08T00:00:00.000Z',
        });
      }

      // Revision-only lookup on a cold SQL pool reads archimancy_authority_revisions only (0 record scans).
      const coldSql: ApplicationAuthorityPostgresSql = {
        unsafe: (query, parameters) => execute((text, values) => database.query<Record<string, unknown>>(text, values), query, parameters),
        begin: work => database.transaction(connection => work({
          unsafe: (query, parameters) => execute((text, values) => connection.query<Record<string, unknown>>(text, values), query, parameters),
        })),
      };
      const coldReader = new PostgresApplicationAuthorityRepository(coldSql, 'neutral-burst');
      queries.length = 0;
      const rev = await coldReader.currentRevision();
      expect(rev).toBe('40');
      expect(queries.filter(query => query.startsWith('SELECT kind, id, document'))).toEqual([]);

      // 12 concurrent cold snapshot() calls across sibling repositories on the same SQL pool
      // coalesce into a single archimancy_authority_records full scan.
      queries.length = 0;
      const siblingReader = new PostgresApplicationAuthorityRepository(coldSql, 'neutral-burst');
      const results = await Promise.all([
        ...Array.from({ length: 6 }, () => coldReader.snapshot()),
        ...Array.from({ length: 6 }, () => siblingReader.snapshot()),
      ]);
      for (const entry of results) {
        expect(entry).toBe(results[0]);
        expect(entry.permissions).toHaveLength(40);
      }
      expect(queries.filter(query => query.startsWith('SELECT kind, id, document'))).toHaveLength(1);
    } finally {
      await database.close();
    }
  });
});
