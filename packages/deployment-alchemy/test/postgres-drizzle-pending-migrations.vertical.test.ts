import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { describe, expect, it } from 'vitest';
import {
  applyApplicationDrizzlePendingMigrations,
  migrationRequiresOutsideTransaction,
  type DrizzlePendingMigrationExecutor,
  type DrizzlePendingMigrationSql,
} from '../src/postgres-drizzle-pending-migrations.js';

interface RecordedLedgerRow {
  readonly id: number;
  readonly hash: string;
  readonly created_at: string;
}

interface RecordedEvent {
  readonly kind: 'begin' | 'commit' | 'rollback' | 'direct' | 'tx';
  readonly txId?: number;
  readonly query?: string;
  readonly parameters?: readonly (string | number)[];
}

function createRecordingSql(options?: {
  readonly failOnQuery?: (query: string) => Error | undefined;
}): {
  readonly sql: DrizzlePendingMigrationSql;
  readonly events: RecordedEvent[];
  readonly ledger: RecordedLedgerRow[];
} {
  const events: RecordedEvent[] = [];
  const ledger: RecordedLedgerRow[] = [];
  let nextTxId = 1;

  const execute = async (
    query: string,
    parameters: (string | number)[] | undefined,
    scope: { readonly kind: 'direct' } | { readonly kind: 'tx'; readonly txId: number; readonly staged: RecordedLedgerRow[] },
  ): Promise<readonly Record<string, unknown>[]> => {
    events.push({
      kind: scope.kind,
      ...(scope.kind === 'tx' ? { txId: scope.txId } : {}),
      query,
      ...(parameters ? { parameters: [...parameters] } : {}),
    });
    const failure = options?.failOnQuery?.(query);
    if (failure) throw failure;

    if (query.startsWith('SELECT id, hash, created_at FROM "drizzle"."__drizzle_migrations"')) {
      const sorted = [...ledger].sort((left, right) => Number(right.created_at) - Number(left.created_at));
      const latest = sorted[0];
      return latest ? [{ id: latest.id, hash: latest.hash, created_at: latest.created_at }] : [];
    }
    if (query.startsWith('INSERT INTO "drizzle"."__drizzle_migrations"')) {
      const hash = String(parameters?.[0] ?? '');
      const createdAt = String(parameters?.[1] ?? '');
      const row: RecordedLedgerRow = {
        id: ledger.length + (scope.kind === 'tx' ? scope.staged.length : 0) + 1,
        hash,
        created_at: createdAt,
      };
      if (scope.kind === 'tx') {
        scope.staged.push(row);
      } else {
        ledger.push(row);
      }
      return [];
    }
    return [];
  };

  const sql: DrizzlePendingMigrationSql = {
    unsafe: (query, parameters) => execute(query, parameters, { kind: 'direct' }),
    begin: async callback => {
      const txId = nextTxId++;
      const staged: RecordedLedgerRow[] = [];
      events.push({ kind: 'begin', txId });
      const tx: DrizzlePendingMigrationExecutor = {
        unsafe: (query, parameters) => execute(query, parameters, { kind: 'tx', txId, staged }),
      };
      try {
        await callback(tx);
        ledger.push(...staged);
        events.push({ kind: 'commit', txId });
      } catch (error) {
        events.push({ kind: 'rollback', txId });
        throw error;
      }
    },
  };

  return { sql, events, ledger };
}

async function writeFixtureFolder(files: readonly {
  readonly tag: string;
  readonly when: number;
  readonly sql: string;
}[]): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-drizzle-per-file-'));
  await mkdir(join(root, 'meta'), { recursive: true });
  for (const file of files) {
    await writeFile(join(root, `${file.tag}.sql`), file.sql, 'utf8');
  }
  await writeFile(
    join(root, 'meta/_journal.json'),
    JSON.stringify({
      version: '7',
      dialect: 'postgresql',
      entries: files.map((file, idx) => ({
        idx,
        version: '7',
        when: file.when,
        tag: file.tag,
        breakpoints: true,
      })),
    }),
    'utf8',
  );
  return root;
}

describe('applyApplicationDrizzlePendingMigrations', () => {
  it('commits one separate transaction per pending migration file and is an idempotent no-op on rerun', async () => {
    const folder = await writeFixtureFolder([
      {
        tag: '0000_create_items',
        when: 1700000001000,
        sql: 'CREATE TABLE items (id text PRIMARY KEY);\n--> statement-breakpoint\nCREATE INDEX items_id_idx ON items (id);\n',
      },
      {
        tag: '0001_create_orders',
        when: 1700000002000,
        sql: 'CREATE TABLE orders (id text PRIMARY KEY);\n',
      },
      {
        tag: '0002_create_receipts',
        when: 1700000003000,
        sql: 'CREATE TABLE receipts (id text PRIMARY KEY);\n',
      },
    ]);
    try {
      const expectedMeta = readMigrationFiles({ migrationsFolder: folder });
      const harness = createRecordingSql();

      await applyApplicationDrizzlePendingMigrations(harness.sql, folder);

      // Exactly 3 independent transactions: file 1 commits before file 2 starts, etc.
      const txBoundaries = harness.events
        .filter(event => event.kind === 'begin' || event.kind === 'commit' || event.kind === 'rollback')
        .map(event => `${event.kind}:${event.txId}`);
      expect(txBoundaries).toEqual([
        'begin:1', 'commit:1',
        'begin:2', 'commit:2',
        'begin:3', 'commit:3',
      ]);

      // Verify exact statement placement inside each per-file transaction.
      const tx1Queries = harness.events.filter(event => event.kind === 'tx' && event.txId === 1).map(event => event.query?.trim());
      const tx2Queries = harness.events.filter(event => event.kind === 'tx' && event.txId === 2).map(event => event.query?.trim());
      const tx3Queries = harness.events.filter(event => event.kind === 'tx' && event.txId === 3).map(event => event.query?.trim());
      expect(tx1Queries).toEqual([
        'CREATE TABLE items (id text PRIMARY KEY);',
        'CREATE INDEX items_id_idx ON items (id);',
        'INSERT INTO "drizzle"."__drizzle_migrations" ("hash", "created_at") VALUES ($1, $2)',
      ]);
      expect(tx2Queries).toEqual([
        'CREATE TABLE orders (id text PRIMARY KEY);',
        'INSERT INTO "drizzle"."__drizzle_migrations" ("hash", "created_at") VALUES ($1, $2)',
      ]);
      expect(tx3Queries).toEqual([
        'CREATE TABLE receipts (id text PRIMARY KEY);',
        'INSERT INTO "drizzle"."__drizzle_migrations" ("hash", "created_at") VALUES ($1, $2)',
      ]);

      // Ledger matches Drizzle's readMigrationFiles hash and folderMillis exactly.
      expect(harness.ledger).toEqual(expectedMeta.map((entry, index) => ({
        id: index + 1,
        hash: entry.hash,
        created_at: String(entry.folderMillis),
      })));

      // Re-running after all migrations succeed performs zero transactions and zero DDL.
      const countBeforeRerun = harness.events.length;
      await applyApplicationDrizzlePendingMigrations(harness.sql, folder);
      const rerunEvents = harness.events.slice(countBeforeRerun);
      expect(rerunEvents.filter(event => event.kind === 'begin' || event.kind === 'tx')).toEqual([]);
      expect(harness.ledger).toHaveLength(3);
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });

  it('preserves committed earlier files when a later file fails and skips them on retry', async () => {
    const folder = await writeFixtureFolder([
      { tag: '0000_alpha', when: 1700000010000, sql: 'CREATE TABLE alpha (id text PRIMARY KEY);\n' },
      { tag: '0001_beta', when: 1700000020000, sql: 'CREATE TABLE beta (id text PRIMARY KEY);\n' },
      { tag: '0002_gamma', when: 1700000030000, sql: 'CREATE TABLE gamma (id text PRIMARY KEY);\n' },
    ]);
    try {
      let failBeta = true;
      const harness = createRecordingSql({
        failOnQuery: query => (failBeta && query.includes('CREATE TABLE beta') ? new Error('simulated transient lock timeout') : undefined),
      });

      await expect(applyApplicationDrizzlePendingMigrations(harness.sql, folder)).rejects.toThrow('simulated transient lock timeout');

      // File 1 committed durably; file 2 rolled back cleanly; file 3 never started.
      expect(harness.ledger).toHaveLength(1);
      expect(harness.ledger[0]?.created_at).toBe('1700000010000');
      expect(harness.events.filter(event => event.kind === 'commit' || event.kind === 'rollback')).toEqual([
        { kind: 'commit', txId: 1 },
        { kind: 'rollback', txId: 2 },
      ]);

      // Retry succeeds and applies ONLY files 2 and 3 (never re-runs file 1).
      failBeta = false;
      const retryStart = harness.events.length;
      await applyApplicationDrizzlePendingMigrations(harness.sql, folder);
      const retryTxQueries = harness.events
        .slice(retryStart)
        .filter(event => event.kind === 'tx')
        .map(event => event.query?.trim());
      expect(retryTxQueries).toEqual([
        'CREATE TABLE beta (id text PRIMARY KEY);',
        'INSERT INTO "drizzle"."__drizzle_migrations" ("hash", "created_at") VALUES ($1, $2)',
        'CREATE TABLE gamma (id text PRIMARY KEY);',
        'INSERT INTO "drizzle"."__drizzle_migrations" ("hash", "created_at") VALUES ($1, $2)',
      ]);
      expect(harness.ledger).toHaveLength(3);
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });

  it('executes CONCURRENTLY index migrations outside a transaction block while keeping comment/literal mentions transactional', async () => {
    const folder = await writeFixtureFolder([
      {
        tag: '0000_comment_and_literal_only',
        when: 1700000100000,
        sql: [
          '-- Note: CREATE INDEX CONCURRENTLY is mentioned only in a comment',
          '/* nested /* DROP INDEX CONCURRENTLY */ comment */',
          "CREATE TABLE notes (id text PRIMARY KEY, body text DEFAULT 'CREATE INDEX CONCURRENTLY');",
          'CREATE FUNCTION noop_fn() RETURNS text LANGUAGE sql AS $fn$ SELECT \'CREATE INDEX CONCURRENTLY\' $fn$;',
        ].join('\n'),
      },
      {
        tag: '0001_concurrent_indexes',
        when: 1700000200000,
        sql: [
          'CREATE INDEX CONCURRENTLY IF NOT EXISTS notes_body_idx ON notes (body);',
          'CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS notes_id_body_idx ON notes (id, body);',
        ].join('\n'),
      },
      {
        tag: '0002_drop_concurrent_index',
        when: 1700000300000,
        sql: 'DROP INDEX CONCURRENTLY IF EXISTS notes_body_idx;\n',
      },
    ]);
    try {
      expect(migrationRequiresOutsideTransaction([
        "-- CREATE INDEX CONCURRENTLY\nSELECT 'DROP INDEX CONCURRENTLY';",
      ])).toBe(false);
      expect(migrationRequiresOutsideTransaction([
        'CREATE INDEX CONCURRENTLY idx_a ON items (id);',
      ])).toBe(true);
      expect(migrationRequiresOutsideTransaction([
        'DROP INDEX CONCURRENTLY IF EXISTS idx_a;',
      ])).toBe(true);

      const harness = createRecordingSql();
      await applyApplicationDrizzlePendingMigrations(harness.sql, folder);

      // Only file 0000 ran inside a transaction; 0001 and 0002 ran directly outside transactions.
      const begins = harness.events.filter(event => event.kind === 'begin');
      expect(begins).toHaveLength(1);
      expect(begins[0]?.txId).toBe(1);

      // File 0001's two CONCURRENTLY statements were split into separate direct executions
      // so PostgreSQL does not wrap them in an implicit multi-statement transaction block.
      const directQueries = harness.events
        .filter(event => event.kind === 'direct')
        .map(event => event.query?.trim());
      expect(directQueries).toContain('CREATE INDEX CONCURRENTLY IF NOT EXISTS notes_body_idx ON notes (body)');
      expect(directQueries).toContain('CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS notes_id_body_idx ON notes (id, body)');
      expect(directQueries).toContain('DROP INDEX CONCURRENTLY IF EXISTS notes_body_idx');

      // All 3 migrations are recorded in drizzle.__drizzle_migrations in order.
      expect(harness.ledger.map(row => row.created_at)).toEqual([
        '1700000100000',
        '1700000200000',
        '1700000300000',
      ]);
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });
});
