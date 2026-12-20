import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ApplicationModelNode } from '@archimancy/core';
import { describe, expect, it } from 'vitest';
import { applicationMigrationRelations, frameworkFeedStatements } from '../src/application-migrations/script.js';
import { localApplicationMigrationSourceIdentity } from '../src/pipeline/local-application-runtime.js';
import { nativeMigrationGraph } from './fixtures/native-migration-graph.js';

describe('model table migration coverage', () => {
  it('recognizes the relations a migration set creates, and ignores comments', () => {
    const created = applicationMigrationRelations([
      { sql: 'CREATE TABLE "records" (id integer);\nCREATE TABLE IF NOT EXISTS "Ledger"."Entries" (id integer);' },
      { sql: 'create unlogged table Scratch (id integer); CREATE OR REPLACE VIEW "public"."summaries" AS SELECT 1;\n'
        + 'CREATE MATERIALIZED VIEW totals AS SELECT 1; ALTER TABLE IF EXISTS ONLY "old_name" RENAME TO "renamed";\n'
        + '-- CREATE TABLE "commented" (id integer);\n/* CREATE TABLE "blocked" (id integer); */' },
    ]);
    expect([...created.keys()].sort()).toEqual(['*.records', '*.renamed', '*.scratch', '*.totals', 'Ledger.Entries', 'public.summaries']);
  });

  it('follows each table\'s columns and their NOT NULL through the migrations, in order', () => {
    const relations = applicationMigrationRelations([
      { sql: `CREATE TABLE "reviews" (\n\t"id" text PRIMARY KEY NOT NULL,\n\t"request_id" text NOT NULL,\n\t"amount" numeric(10, 2) DEFAULT '0,0' NOT NULL,\n\t"note" text,\n\tCONSTRAINT "reviews_request_unique" UNIQUE("request_id")\n);
--> statement-breakpoint
CREATE TABLE ledger.entries (entry text, line integer, PRIMARY KEY (entry, line));
DO $$ BEGIN CREATE TYPE "state" AS ENUM('a', 'b'); EXCEPTION WHEN duplicate_object THEN null; END $$;
CREATE VIEW "summaries" AS SELECT 1;` },
      { sql: `ALTER TABLE "reviews" ALTER COLUMN "request_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "reviews" ADD COLUMN "digest" text;
ALTER TABLE reviews ADD COLUMN IF NOT EXISTS consumed_at timestamp with time zone NOT NULL, DROP COLUMN note;
ALTER TABLE "reviews" ADD CONSTRAINT "reviews_digest_unique" UNIQUE("digest");
ALTER TABLE "reviews" RENAME COLUMN "amount" TO "total";
CREATE TABLE "scratch" (id text); DROP TABLE IF EXISTS "scratch" CASCADE;` },
    ]);
    const columns = (key: string) => Object.fromEntries([...relations.get(key)?.columns ?? []].map(([name, { notNull }]) => [name, notNull]));
    expect(columns('*.reviews')).toEqual({ id: true, request_id: false, total: true, digest: false, consumed_at: true });
    expect(columns('ledger.entries')).toEqual({ entry: true, line: true });
    expect(relations.get('*.summaries')).toEqual({});
    expect(relations.has('*.scratch')).toBe(false);
  });

  it('refuses at admission a native model whose table no migration creates, naming the model and table', async () => {
    const root = await mkdtemp(join(tmpdir(), 'archimancy-model-table-coverage-'));
    try {
      const graph = nativeMigrationGraph('./migrations');
      const model = graph.nodes[0];
      if (model?.kind !== 'model' || !model.runtime) throw new Error('Expected native model fixture.');
      // A second model of the same migration set that no migration creates.
      const unmigrated: ApplicationModelNode = { ...model, id: 'model.unmigrated', name: 'Unmigrated', runtime: { ...model.runtime, tableName: 'unmigrated_records' } };
      const withBoth = { ...graph, nodes: [model, unmigrated] };
      await writeFile(join(root, 'app.ts'), '');
      await mkdir(join(root, 'migrations'));
      await writeFile(join(root, 'migrations', '0000_cards.sql'), 'CREATE TABLE "cards" (id text PRIMARY KEY, organization_id text NOT NULL, revision text NOT NULL);\n');
      const entrypoint = join(root, 'app.ts');
      await expect(localApplicationMigrationSourceIdentity(withBoth, entrypoint))
        .rejects.toThrow(/^APPLICATION_MODEL_TABLE_NOT_MIGRATED: no migration creates the table of Unmigrated \(public\.unmigrated_records, migrations \.\/migrations\)\./u);
      // A migration that creates it admits the application.
      await writeFile(join(root, 'migrations', '0001_unmigrated.sql'), 'CREATE TABLE unmigrated_records (id text PRIMARY KEY, organization_id text NOT NULL, revision text NOT NULL);\n');
      await expect(localApplicationMigrationSourceIdentity(withBoth, entrypoint)).resolves.toMatch(/^sha256:[a-f0-9]{64}$/u);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('uses the framework feed migration for typed feed-control models', async () => {
    const root = await mkdtemp(join(tmpdir(), 'archimancy-feed-table-coverage-'));
    try {
      const graph = nativeMigrationGraph('./migrations');
      const model = graph.nodes[0];
      if (model?.kind !== 'model' || !model.runtime?.nativeRelational) throw new Error('Expected native model fixture.');
      const feed: ApplicationModelNode = { ...model, runtime: { ...model.runtime, tableName: 'archimancy_feed_controls',
        nativeRelational: { ...model.runtime.nativeRelational, columns: [
          { property: 'feed', column: 'feed', nullable: false },
          { property: 'paused', column: 'paused', nullable: false },
          { property: 'lastFailure', column: 'last_failure', nullable: true },
        ] },
      } };
      await mkdir(join(root, 'migrations'));
      const entrypoint = join(root, 'app.ts');
      await writeFile(entrypoint, '');
      await writeFile(join(root, 'migrations', '0000_cards.sql'), 'CREATE TABLE cards (id text PRIMARY KEY);');
      const adopted = { ...graph, nodes: [feed] };
      await expect(localApplicationMigrationSourceIdentity(adopted, entrypoint)).resolves.toMatch(/^sha256:[a-f0-9]{64}$/u);
      await writeFile(join(root, 'migrations', '0001_bad_feed_override.sql'), 'CREATE TABLE archimancy_feed_controls (feed text PRIMARY KEY);');
      await expect(localApplicationMigrationSourceIdentity(adopted, entrypoint)).rejects.toThrow(/paused is missing.*last_failure is missing/u);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('follows the columns the framework adds to its own tables after creating them', async () => {
    // The framework feed migration creates archimancy_feed_cursors, then adds later columns with a guarded block.
    const cursors = applicationMigrationRelations([{ sql: frameworkFeedStatements.join(';\n') }]).get('*.archimancy_feed_cursors');
    expect([...cursors?.columns?.keys() ?? []]).toEqual(expect.arrayContaining(['reset_reason', 'retire_generation', 'retire_cursor', 'automatic_resync']));
    const root = await mkdtemp(join(tmpdir(), 'archimancy-feed-cursor-coverage-'));
    try {
      const graph = nativeMigrationGraph('./migrations');
      const model = graph.nodes[0];
      if (model?.kind !== 'model' || !model.runtime?.nativeRelational) throw new Error('Expected native model fixture.');
      const columns = [['feed', false], ['generation', false], ['cursor', true], ['phase', false], ['resync_cursor', true],
        ['reset_reason', true], ['retire_generation', true], ['retire_cursor', true], ['automatic_resync', true], ['updated_at', false]] as const;
      const feedCursor: ApplicationModelNode = { ...model, runtime: { ...model.runtime, tableName: 'archimancy_feed_cursors',
        nativeRelational: { ...model.runtime.nativeRelational,
          columns: columns.map(([column, nullable]) => ({ property: column, column, nullable })) } } };
      await mkdir(join(root, 'migrations'));
      const entrypoint = join(root, 'app.ts');
      await writeFile(entrypoint, '');
      await writeFile(join(root, 'migrations', '0000_cards.sql'), 'CREATE TABLE cards (id text PRIMARY KEY);');
      await expect(localApplicationMigrationSourceIdentity({ ...graph, nodes: [feedCursor] }, entrypoint)).resolves.toMatch(/^sha256:[a-f0-9]{64}$/u);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('refuses at admission a model whose table gained a column (or dropped NOT NULL) that no migration follows', async () => {
    // A package's model table changes; the consumer adopts the package but has not generated the migration.
    const root = await mkdtemp(join(tmpdir(), 'archimancy-model-column-coverage-'));
    try {
      const graph = nativeMigrationGraph('./migrations');
      const model = graph.nodes[0];
      if (model?.kind !== 'model' || !model.runtime?.nativeRelational) throw new Error('Expected native model fixture.');
      const nativeRelational = model.runtime.nativeRelational;
      const changed: ApplicationModelNode = { ...model, runtime: { ...model.runtime, nativeRelational: { ...nativeRelational, columns: [
        ...nativeRelational.columns.map(column => column.column === 'organization_id' ? { ...column, nullable: true } : column),
        { property: 'inputDigest', column: 'input_digest', nullable: true },
      ] } } };
      await writeFile(join(root, 'app.ts'), '');
      await mkdir(join(root, 'migrations'));
      await writeFile(join(root, 'migrations', '0000_cards.sql'), 'CREATE TABLE "cards" (id text PRIMARY KEY, organization_id text NOT NULL, revision text NOT NULL);\n');
      const entrypoint = join(root, 'app.ts');
      const adopted = { ...graph, nodes: [changed] };
      await expect(localApplicationMigrationSourceIdentity(adopted, entrypoint)).rejects.toThrow(
        /^APPLICATION_MODEL_COLUMNS_NOT_MIGRATED: the migrations do not match the model columns of Card \(public\.cards, migrations \.\/migrations\): organization_id is NOT NULL but the model allows null, input_digest is missing\./u);
      // The consumer's generated migration for the change admits it.
      await writeFile(join(root, 'migrations', '0001_cards_input_digest.sql'),
        'ALTER TABLE "cards" ALTER COLUMN "organization_id" DROP NOT NULL;--> statement-breakpoint\nALTER TABLE "cards" ADD COLUMN "input_digest" text;\n');
      await expect(localApplicationMigrationSourceIdentity(adopted, entrypoint)).resolves.toMatch(/^sha256:[a-f0-9]{64}$/u);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('refuses an approval-gated model whose migrations leave the approval review table behind the gate', async () => {
    const root = await mkdtemp(join(tmpdir(), 'archimancy-approval-gate-coverage-'));
    try {
      const graph = nativeMigrationGraph('./migrations');
      const model = graph.nodes[0];
      if (model?.kind !== 'model' || !model.common) throw new Error('Expected native model fixture.');
      // typecast: the fixture model gains one approval-gated operation; only its authority is read here.
      const gated = { ...model, common: { ...model.common, operations: [{ name: 'publish', authority: { approval: { reviewers: 'operators' } } }] } } as unknown as ApplicationModelNode;
      await writeFile(join(root, 'app.ts'), '');
      await mkdir(join(root, 'migrations'));
      const entrypoint = join(root, 'app.ts');
      const adopted = { ...graph, nodes: [gated] };
      await writeFile(join(root, 'migrations', '0000_cards.sql'), 'CREATE TABLE "cards" (id text PRIMARY KEY, organization_id text NOT NULL, revision text NOT NULL);\n');
      await expect(localApplicationMigrationSourceIdentity(adopted, entrypoint)).rejects.toThrow(
        /^APPLICATION_MODEL_TABLE_NOT_MIGRATED: no migration creates the table of the approval gate of Card \(public\.archimancy_approval_reviews, migrations \.\/migrations\)\./u);
      // The review table as an earlier approvals package declared it: the newer columns are missing.
      await writeFile(join(root, 'migrations', '0001_reviews.sql'), `CREATE TABLE "archimancy_approval_reviews" ("id" text PRIMARY KEY NOT NULL, "grant_request_id" text NOT NULL,
  "principal_scope" text NOT NULL, "requested_by_identity_id" text NOT NULL, "operation_id" text NOT NULL, "target" jsonb NOT NULL,
  "requested_scope" jsonb NOT NULL, "evidence" jsonb NOT NULL, "intended_outcome_id" text, "status" text DEFAULT 'pending' NOT NULL,
  "reviewer_identity_id" text, "decision_reason" text, "authority_revision" text NOT NULL, "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "decided_at" timestamp with time zone, "expires_at" timestamp with time zone NOT NULL);\n`);
      await expect(localApplicationMigrationSourceIdentity(adopted, entrypoint)).rejects.toThrow(
        /^APPLICATION_MODEL_COLUMNS_NOT_MIGRATED: .*the approval gate of Card \(public\.archimancy_approval_reviews, migrations \.\/migrations\): grant_request_id is NOT NULL but the model allows null, input_digest is missing, consumed_at is missing, consumed_by_invocation_id is missing\./u);
      await writeFile(join(root, 'migrations', '0002_reviews_call_approvals.sql'), `ALTER TABLE "archimancy_approval_reviews" ALTER COLUMN "grant_request_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "archimancy_approval_reviews" ADD COLUMN "input_digest" text;--> statement-breakpoint
ALTER TABLE "archimancy_approval_reviews" ADD COLUMN "consumed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "archimancy_approval_reviews" ADD COLUMN "consumed_by_invocation_id" text;\n`);
      await expect(localApplicationMigrationSourceIdentity(adopted, entrypoint)).resolves.toMatch(/^sha256:[a-f0-9]{64}$/u);
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});
