// Test-only grounded sequence; importing this file performs no database work.
// Uses a genuine compiler-issued fixture and the actual owned PG runtime from V2.
// Not a public provider/native authority or original-state reproduction.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import postgres from 'postgres';
import type { ApplicationArtifactDeploymentNode } from '@archimancy/deployment-contract';
import type { VerifiedApplicationPostgresRetainedMigrationSource } from '@archimancy/compiler/postgres-retained-migration-source';
import type { OwnedV6SqlSession } from './retained-v6-real-runtime-ports.js';
import { applicationPostgresRetainedMigrationClientArgumentsForTest,
  reconcileApplicationPostgresRetainedMigrationWithRuntimeForTest } from '../../src/postgres-retained-migration-executor.js';
import type { acquireApplicationAlchemyLease } from '../../src/lease.js';
import type { issueOwnedV6RealRuntime } from './retained-v6-real-runtime-ports.js';

/** Fixture source bytes replace inert SELECTs in the maintained managed-Drizzle
 * fixture. They make cross-tool phase order observable in actual durable rows. */
export const realV6SourceFiles = Object.freeze({
  '0000_base.sql': 'CREATE TABLE v6_sequence_probe (step text PRIMARY KEY);\n',
  '0001_a_parent.sql': "INSERT INTO v6_sequence_probe VALUES ('supplement-a');\n",
  '0001_b_parent_check.sql': "DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM v6_sequence_probe WHERE step='supplement-a') THEN RAISE EXCEPTION 'missing prior durable phase'; END IF; END $$; INSERT INTO v6_sequence_probe VALUES ('supplement-b');\n",
  '0002_after.sql': "DO $$ BEGIN IF (SELECT count(*) FROM v6_sequence_probe) <> 2 THEN RAISE EXCEPTION 'invalid durable supplemental prefix'; END IF; END $$; INSERT INTO v6_sequence_probe VALUES ('drizzle-second');\n",
  'zzzz_tail.sql': "DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM v6_sequence_probe WHERE step='drizzle-second') THEN RAISE EXCEPTION 'missing second Drizzle phase'; END IF; END $$; INSERT INTO v6_sequence_probe VALUES ('tail');\n",
});

interface RealSequenceFixture {
  readonly artifact: ApplicationArtifactDeploymentNode;
  readonly source: VerifiedApplicationPostgresRetainedMigrationSource;
  readonly lease: Awaited<ReturnType<typeof acquireApplicationAlchemyLease>>;
  readonly runtime: ReturnType<typeof issueOwnedV6RealRuntime>;
  readonly migrations: string;
  readonly journal: string;
  readonly connection: string;
  readonly expectedIdentity: { readonly database: string; readonly role: string };
  assertOwnedCurrent(): Promise<void>;
  assertSessionCurrent(sql: OwnedV6SqlSession): Promise<void>;
  ownClient(close: () => Promise<void>): () => Promise<void>;
  retainCheckpoint(value: { readonly action: string; readonly ready: boolean;
    readonly markerRows: readonly string[]; readonly ledgerRows: number }): Promise<void>;
}

/** Ground each complete:false step in a fresh query to the same owned database.
 * This intentionally does not manufacture observations from expected actions. */
export async function verifyRealV6IncrementalSequence(f: RealSequenceFixture): Promise<void> {
  const history = f.source.artifact.sourceHistory;
  assert.ok(history && history.entries.length === 2, 'Exact genuine two-entry sparse journal required');
  const options = applicationPostgresRetainedMigrationClientArgumentsForTest(f.connection);
  assert.equal(options.options.username, f.expectedIdentity.role);
  assert.equal(options.options.database, f.expectedIdentity.database);
  await f.assertOwnedCurrent();
  const sql = postgres(options.options);
  const close = f.ownClient(async () => { await sql.end({ timeout: 2 }); });
  try {
    await f.assertSessionCurrent({ unsafe: statement => sql.unsafe(statement) });
    const expected = [
      { action: 'apply-drizzle-pending', markers: [], ledger: 1 },
      { action: 'apply-source-supplemental', markers: ['supplement-a'], ledger: 1 },
      { action: 'apply-source-supplemental', markers: ['supplement-a', 'supplement-b'], ledger: 1 },
      { action: 'apply-drizzle-pending', markers: ['drizzle-second', 'supplement-a', 'supplement-b'], ledger: 2 },
      { action: 'apply-source-supplemental', markers: ['drizzle-second', 'supplement-a', 'supplement-b', 'tail'], ledger: 2 },
      { action: 'record-exact-adoption', markers: ['drizzle-second', 'supplement-a', 'supplement-b', 'tail'], ledger: 2 },
      { action: 'apply-archimancy-framework', markers: ['drizzle-second', 'supplement-a', 'supplement-b', 'tail'], ledger: 2 },
    ];
    for (const [index, phase] of expected.entries()) {
      await f.assertOwnedCurrent();
      const result = await reconcileApplicationPostgresRetainedMigrationWithRuntimeForTest({
        artifact: f.artifact, lease: f.lease, runtime: f.runtime, complete: false,
      });
      assert.equal(result.executed, phase.action);
      assert.equal(result.ready, index === expected.length - 1);
      const rows = await sql.unsafe('SELECT step FROM public.v6_sequence_probe ORDER BY step');
      const markers = rows.map(row => row.step);
      assert.deepEqual(markers, phase.markers);
      const ledger = await sql.unsafe('SELECT hash, created_at::bigint::text AS "createdAt" FROM drizzle.__drizzle_migrations ORDER BY id');
      assert.deepEqual(ledger.map(row => ({ hash: row.hash, createdAt: Number(row.createdAt) })),
        history.entries.slice(0, phase.ledger).map(entry => ({ hash: entry.hash, createdAt: entry.createdAt })));
      assert.equal(await readFile(join(f.migrations, 'meta/_journal.json'), 'utf8'), f.journal);
      await f.assertSessionCurrent({ unsafe: statement => sql.unsafe(statement) });
      await f.retainCheckpoint({ action: result.executed, ready: result.ready,
        markerRows: markers, ledgerRows: ledger.length });
    }
    const settled = await reconcileApplicationPostgresRetainedMigrationWithRuntimeForTest({
      artifact: f.artifact, lease: f.lease, runtime: f.runtime, complete: false,
    });
    assert.equal(settled.executed, 'none');
    assert.equal(settled.ready, true);
    assert.deepEqual((await sql.unsafe('SELECT step FROM public.v6_sequence_probe ORDER BY step')).map(row => row.step), expected[6]?.markers);
    await f.assertSessionCurrent({ unsafe: statement => sql.unsafe(statement) });
    await f.retainCheckpoint({ action: settled.executed, ready: settled.ready,
      markerRows: [...(expected[6]?.markers ?? [])], ledgerRows: 2 });
  } finally { await close(); }
}

/** Deliberately change ONLY the fresh neutral fixture after the positive witness.
 * Actual rows must then refuse, with no later effect or reset of that history. */
export async function verifyRealV6ChangedLedgerRefusal(f: RealSequenceFixture): Promise<void> {
  await f.assertOwnedCurrent();
  const options = applicationPostgresRetainedMigrationClientArgumentsForTest(f.connection);
  const sql = postgres(options.options);
  const close = f.ownClient(async () => { await sql.end({ timeout: 2 }); });
  try {
    const session = { unsafe: (statement: string) => sql.unsafe(statement) };
    await f.assertSessionCurrent(session);
    const before = (await sql.unsafe('SELECT step FROM public.v6_sequence_probe ORDER BY step')).map(row => row.step);
    const history = (await sql.unsafe('SELECT migration_kind, migration_key, digest FROM public.archimancy_migration_history ORDER BY applied_at, digest')).map(row => ({ kind: row.migration_kind, key: row.migration_key, digest: row.digest }));
    await f.assertSessionCurrent(session);
    // This is a fixed test mutation in a newly initialized owner-only DB.
    await sql.unsafe("UPDATE drizzle.__drizzle_migrations SET hash = repeat('d', 64) WHERE id = (SELECT min(id) FROM drizzle.__drizzle_migrations)");
    await f.assertSessionCurrent(session);
    await assert.rejects(
      reconcileApplicationPostgresRetainedMigrationWithRuntimeForTest({
        artifact: f.artifact, lease: f.lease, runtime: f.runtime, complete: false,
      }),
      (cause: unknown) => cause instanceof Error
        && Object.getOwnPropertyDescriptor(cause, 'code')?.value === 'POSTGRES_RETAINED_DRIZZLE_LEDGER_INVALID',
    );
    assert.deepEqual((await sql.unsafe('SELECT step FROM public.v6_sequence_probe ORDER BY step')).map(row => row.step), before);
    assert.deepEqual((await sql.unsafe('SELECT migration_kind, migration_key, digest FROM public.archimancy_migration_history ORDER BY applied_at, digest')).map(row => ({ kind: row.migration_kind, key: row.migration_key, digest: row.digest })), history);
    const ledger = await sql.unsafe('SELECT hash FROM drizzle.__drizzle_migrations ORDER BY id');
    assert.equal(ledger.length, 2);
    assert.equal(ledger[0]?.hash, 'd'.repeat(64));
    assert.equal(await readFile(join(f.migrations, 'meta/_journal.json'), 'utf8'), f.journal);
    await f.assertSessionCurrent(session);
    await f.retainCheckpoint({ action: 'refused-changed-ledger', ready: false,
      markerRows: before, ledgerRows: ledger.length });
  } finally { await close(); }
}
