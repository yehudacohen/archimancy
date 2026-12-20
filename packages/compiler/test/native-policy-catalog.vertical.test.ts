/** Real isolated catalog checks for the production-emitted scope protections. */
import { PGlite } from '@electric-sql/pglite';
import type { ApplicationModelNode } from '@archimancy/core';
import { describe, expect, it } from 'vitest';
import { frameworkMigrationSql } from '../src/application-migrations/script.js';
import { nativeMigrationGraph } from './fixtures/native-migration-graph.js';

function scopedModel(): ApplicationModelNode {
  const base = nativeMigrationGraph('./neutral-never-read-drizzle').nodes
    .find((node): node is ApplicationModelNode => node.kind === 'model');
  const native = base?.runtime?.nativeRelational;
  if (!base?.runtime || !native?.access) throw new Error('NEUTRAL_MODEL_MISSING');
  return { ...base, runtime: { ...base.runtime, nativeRelational: { ...native,
    access: { ...native.access, policies: [
      { name: 'neutral_public_read', for: 'select', using: "visibility = 'public'" },
      { name: 'neutral_public_lock', for: 'update', using: "visibility = 'public'", withCheck: 'false' },
    ] },
  } } };
}
const setup = `
CREATE ROLE neutral_reader NOSUPERUSER NOBYPASSRLS NOLOGIN;
CREATE TABLE cards (id text PRIMARY KEY, organization_id text NOT NULL, visibility text NOT NULL, revision text NOT NULL);
CREATE POLICY neutral_public_read ON cards FOR SELECT USING (visibility = 'public');
CREATE POLICY neutral_public_lock ON cards FOR UPDATE USING (visibility = 'public') WITH CHECK (false);`;
async function apply(engine: PGlite, source: string): Promise<void> {
  // Production encloses framework DDL and its receipt in one transaction.
  await engine.exec('BEGIN');
  try { await engine.exec(source); await engine.exec('COMMIT'); }
  catch (cause) { await engine.exec('ROLLBACK'); throw cause; }
}
async function catalog(engine: PGlite): Promise<string> {
  const policies = await engine.query("SELECT policyname, permissive, roles, cmd, qual, with_check FROM pg_policies WHERE schemaname='public' AND tablename='cards' ORDER BY policyname");
  const functions = await engine.query("SELECT p.proname,p.prosrc,p.prosecdef,p.proconfig,p.proisstrict FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname LIKE 'archimancy_scope_%' ORDER BY p.proname");
  const triggers = await engine.query("SELECT tgname,tgfoid,tgtype,tgenabled,tgattr::text,tgqual::text FROM pg_trigger WHERE tgrelid='public.cards'::regclass AND NOT tgisinternal ORDER BY tgname");
  return JSON.stringify([policies.rows, functions.rows, triggers.rows]);
}
type Names = Readonly<{ insert: string; update: string; delete: string; immutable: string }>;
async function names(engine: PGlite): Promise<Names> {
  const result = await engine.query<{ policyname: string }>("SELECT policyname FROM pg_policies WHERE schemaname='public' AND tablename='cards' AND cmd='INSERT' AND permissive='RESTRICTIVE'");
  const insert = result.rows[0]?.policyname;
  if (result.rows.length !== 1 || !insert || !/^archimancy_scope_[a-f0-9]{32}_insert$/u.test(insert)) throw new Error('NEUTRAL_GUARD_NAMES');
  const prefix = insert.slice(0, -'_insert'.length);
  return { insert, update: `${prefix}_update`, delete: `${prefix}_delete`, immutable: `${prefix}_immutable` };
}
const mutations: readonly Readonly<{ label: string; sql: (n: Names) => string; refusal: string }>[] = [
  { label: 'INSERT check broadened', sql: n => `ALTER POLICY "${n.insert}" ON cards WITH CHECK (true)`, refusal: 'RLS write policy conflict' },
  { label: 'UPDATE roles changed', sql: n => `ALTER POLICY "${n.update}" ON cards TO neutral_reader`, refusal: 'RLS write policy conflict' },
  { label: 'DELETE scope broadened', sql: n => `ALTER POLICY "${n.delete}" ON cards USING (true)`, refusal: 'RLS write policy conflict' },
  { label: 'write policy made permissive', sql: n => `DROP POLICY "${n.insert}" ON cards; CREATE POLICY "${n.insert}" ON cards FOR INSERT WITH CHECK (true)`, refusal: 'RLS write policy conflict' },
  { label: 'function body replaced', sql: n => `CREATE OR REPLACE FUNCTION "${n.immutable}"() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN RETURN NEW; END;'`, refusal: 'RLS scope function conflict' },
  { label: 'function SECURITY DEFINER', sql: n => `ALTER FUNCTION "${n.immutable}"() SECURITY DEFINER`, refusal: 'RLS scope function conflict' },
  { label: 'function search path changed', sql: n => `ALTER FUNCTION "${n.immutable}"() SET search_path = public`, refusal: 'RLS scope function conflict' },
  { label: 'function strictness changed', sql: n => `ALTER FUNCTION "${n.immutable}"() STRICT`, refusal: 'RLS scope function conflict' },
  { label: 'trigger disabled', sql: n => `ALTER TABLE cards DISABLE TRIGGER "${n.immutable}"`, refusal: 'RLS scope trigger conflict' },
  { label: 'trigger moved BEFORE', sql: n => `DROP TRIGGER "${n.immutable}" ON cards; CREATE TRIGGER "${n.immutable}" BEFORE UPDATE ON cards FOR EACH ROW EXECUTE FUNCTION "${n.immutable}"()`, refusal: 'RLS scope trigger conflict' },
  { label: 'trigger limited to one column', sql: n => `DROP TRIGGER "${n.immutable}" ON cards; CREATE TRIGGER "${n.immutable}" AFTER UPDATE OF revision ON cards FOR EACH ROW EXECUTE FUNCTION "${n.immutable}"()`, refusal: 'RLS scope trigger conflict' },
  { label: 'undeclared policy', sql: () => 'CREATE POLICY neutral_unknown ON cards USING (true)', refusal: 'undeclared table policy' },
  { label: 'declared native predicate changed', sql: () => 'ALTER POLICY neutral_public_read ON cards USING (true)', refusal: 'declared pgPolicy neutral_public_read does not match' },
  { label: 'retained restrictive baseline', sql: () => `DROP POLICY "archimancy_cards_organizationId" ON cards; CREATE POLICY "archimancy_cards_organizationId" ON cards AS RESTRICTIVE USING (organization_id::text = current_setting('archimancy.context.organizationId', true)) WITH CHECK (organization_id::text = current_setting('archimancy.context.organizationId', true))`, refusal: 'expected one exact scoped policy' },
  { label: 'baseline role changed', sql: () => 'ALTER POLICY "archimancy_cards_organizationId" ON cards TO neutral_reader', refusal: 'expected one exact scoped policy' },
];

describe('production-emitted native scoped policy catalog', () => {
  it('creates and revalidates exact write guards without changing declared native policies', async () => {
    const engine = new PGlite();
    try {
      await engine.waitReady; await engine.exec(setup);
      const source = frameworkMigrationSql([scopedModel()]);
      await apply(engine, source);
      const before = await catalog(engine);
      await apply(engine, source);
      expect(await catalog(engine)).toBe(before);
      const count = await engine.query<{ count: number }>("SELECT count(*)::int AS count FROM pg_policies WHERE schemaname='public' AND tablename='cards'");
      expect(count.rows).toEqual([{ count: 6 }]);
      const temporary = await engine.query<{ count: number }>("SELECT count(*)::int AS count FROM pg_policies WHERE schemaname='public' AND tablename='cards' AND policyname LIKE 'archimancy_expected_%'");
      expect(temporary.rows).toEqual([{ count: 0 }]);
    } finally { await engine.close(); }
  });
  it.each(mutations)('refuses $label without replacing or repairing retained objects', async mutation => {
    const engine = new PGlite();
    try {
      await engine.waitReady; await engine.exec(setup);
      const source = frameworkMigrationSql([scopedModel()]);
      await apply(engine, source);
      await engine.exec(mutation.sql(await names(engine)));
      const before = await catalog(engine);
      await expect(apply(engine, source)).rejects.toThrow(mutation.refusal);
      expect(await catalog(engine)).toBe(before);
    } finally { await engine.close(); }
  });
  it('rejects a native declaration colliding with a generated write policy before SQL execution', () => {
    const model = scopedModel();
    const native = model.runtime?.nativeRelational;
    if (!model.runtime || !native?.access) throw new Error('NEUTRAL_MODEL_MISSING');
    const source = frameworkMigrationSql([model]);
    const reserved = /CREATE POLICY "(archimancy_scope_[a-f0-9]{32}_insert)"/u.exec(source)?.[1];
    if (!reserved) throw new Error('NEUTRAL_GUARD_NAME_MISSING');
    const collision: ApplicationModelNode = { ...model, runtime: { ...model.runtime, nativeRelational: {
      ...native, access: { ...native.access, policies: [{ name: reserved, for: 'insert', withCheck: 'true' }] },
    } } };
    expect(() => frameworkMigrationSql([collision])).toThrow('reserved pgPolicy name');
  });
});
