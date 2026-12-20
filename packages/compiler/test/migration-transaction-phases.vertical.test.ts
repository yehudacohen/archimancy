import { describe, expect, it } from 'vitest';
import { applicationMigrationTransactionPhases } from '../src/application-migrations/transaction-phases.js';

describe('native migration enum transaction boundaries', () => {
  it('keeps ordinary SQL and procedural semicolons in one transaction', () => {
    const sql = "DO $$ BEGIN RAISE NOTICE 'ALTER TYPE state ADD VALUE ''x'';'; END $$;";
    expect(applicationMigrationTransactionPhases(sql)).toEqual({ preparations: [], remaining: sql });
  });

  it('commits the enum creation and addition prefix before its first use', () => {
    const prefix = "CREATE TYPE state AS ENUM ('draft');--> statement-breakpoint\nALTER TYPE state ADD VALUE 'published';";
    const remaining = "\nINSERT INTO records VALUES ('published');";
    expect(applicationMigrationTransactionPhases(prefix + '--> statement-breakpoint' + remaining))
      .toEqual({ preparations: [prefix], remaining });
  });

  it('retains ordered enum additions and quoted values without rewriting SQL', () => {
    const first = `-- published values\nALTER TYPE "public"."state" ADD VALUE IF NOT EXISTS 'it''s-ready' AFTER 'draft';`;
    const second = `\nALTER TYPE "public"."state" ADD VALUE 'archived' BEFORE 'it''s-ready';`;
    expect(applicationMigrationTransactionPhases(first + '--> statement-breakpoint' + second))
      .toEqual({ preparations: [first, second], remaining: '' });
  });

  it('does not guess statement boundaries in an unsegmented SQL file', () => {
    const sql = "ALTER TYPE state ADD VALUE 'published'; INSERT INTO records VALUES ('published');";
    expect(applicationMigrationTransactionPhases(sql)).toEqual({ preparations: [], remaining: sql });
  });
});
