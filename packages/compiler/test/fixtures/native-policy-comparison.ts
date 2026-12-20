/**
 * Neutral policy comparison fixture.
 * Literal-only in-process engine fixture; no application/provider/admission authority.
 */
import { PGlite } from '@electric-sql/pglite';
import type { ApplicationModelNode } from '@archimancy/core';
import { installCommandTrustedContexts } from '../../../archimancy/src/model-command-postgres-runtime.js';
import type { ApplicationPostgresTransactionSql } from '../../../archimancy/src/postgres-runtime-contract.js';
import { applicationAdmittedContextDigest, applicationRelationalChangeScopes } from '../../../archimancy/src/relational-runtime.js';
import { frameworkMigrationSql } from '../../src/application-migrations/script.js';
import { nativeMigrationGraph } from './native-migration-graph.js';

type Case = 'retained-permissive' | 'retained-restrictive' | 'fresh-current' | 'native-permissive' | 'native-restrictive-supplement' | 'native-scoped-only'
  | 'generated-before-trigger-relabel' | 'generated-broad-native' | 'generated-restrictive'
  | 'managed-shared-safe' | 'managed-shared-safe-restrictive' | 'managed-shared-without-immutable' | 'managed-shared-broad-native' | 'managed-shared-without-write-constraints' | 'managed-shared-before-trigger-relabel';
type Outcome = Readonly<{ state: 'complete' | 'refused'; ids: readonly string[]; sqlstate?: string; runtimeRefusal?: 'required-context-missing' }>;
type Action = 'read' | 'lock' | 'foreign-private-lock' | 'own-write' | 'foreign-public-write'
  | 'foreign-public-takeover' | 'foreign-private-takeover' | 'foreign-public-delete'
  | 'foreign-private-publish' | 'own-publish' | 'insert-own' | 'insert-foreign' | 'missing-context-read';
type Observation = Readonly<{
  case: Case;
  migration: 'complete' | 'refused';
  sqlstate?: string;
  frameworkModes: readonly string[];
  retainedPolicyCatalogUnchanged?: true;
  actions: readonly Readonly<{ action: Action; result: Outcome }>[];
}>;
const allowedIds = new Set(['own-private', 'foreign-private', 'foreign-public', 'own-public', 'inserted-own', 'inserted-foreign']);
function sqlstate(cause: unknown): string | undefined {
  if (!cause || typeof cause !== 'object') return undefined;
  const value: unknown = Object.getOwnPropertyDescriptor(cause, 'code')?.value;
  return typeof value === 'string' && /^[0-9A-Z]{5}$/u.test(value) ? value : undefined;
}
function ids(rows: readonly { id: string }[]): readonly string[] {
  if (rows.length > 6 || new Set(rows.map(row => row.id)).size !== rows.length
    || rows.some(row => !allowedIds.has(row.id))) throw new Error('NEUTRAL_POLICY_OBSERVATION_SHAPE');
  return Object.freeze(rows.map(row => row.id).sort());
}
function model(includeBroad = false, includeRestrictive = false): ApplicationModelNode {
  const original = nativeMigrationGraph('./neutral-never-read-drizzle').nodes
    .find((node): node is ApplicationModelNode => node.kind === 'model');
  if (!original?.runtime?.nativeRelational?.access) throw new Error('NEUTRAL_MODEL_MISSING');
  const native = original.runtime.nativeRelational;
  const access = native.access;
  if (!access) throw new Error('NEUTRAL_ACCESS_MISSING');
  const extras: NonNullable<typeof access.policies> = includeBroad
    ? [{ name: 'neutral_broad_native', for: 'all', using: "visibility = 'public'", withCheck: 'true' }]
    : includeRestrictive ? [{ name: 'neutral_extra_owner', as: 'restrictive', using: "revision = 'allowed'", withCheck: "revision = 'allowed'" }] : [];
  return { ...original, runtime: { ...original.runtime, nativeRelational: { ...native,
    access: { ...access, policies: [
      { name: 'neutral_public_read', for: 'select', using: "visibility = 'public'" },
      { name: 'neutral_public_lock', for: 'update', using: "visibility = 'public'", withCheck: 'false' },
      ...extras,
    ] },
  } } };
}
const tableSetup = [
  'CREATE ROLE neutral_reader NOSUPERUSER NOBYPASSRLS NOLOGIN;',
  "CREATE TABLE cards (id text PRIMARY KEY, organization_id text NOT NULL, visibility text NOT NULL, revision text NOT NULL DEFAULT 'original');",
  "INSERT INTO cards(id, organization_id, visibility) VALUES ('own-private','tenant-b','private'), ('foreign-private','tenant-a','private'), ('foreign-public','tenant-a','public'), ('own-public','tenant-b','public');",
  'ALTER TABLE cards ENABLE ROW LEVEL SECURITY; ALTER TABLE cards FORCE ROW LEVEL SECURITY;',
  'GRANT USAGE ON SCHEMA public TO neutral_reader;',
  'GRANT SELECT, INSERT, UPDATE, DELETE ON cards TO neutral_reader;',
].join('\n');
const scopedPolicy = [
  'CREATE POLICY "archimancy_cards_organizationId" ON cards AS PERMISSIVE',
  "USING (organization_id::text = current_setting('archimancy.context.organizationId', true))",
  "WITH CHECK (organization_id::text = current_setting('archimancy.context.organizationId', true));",
].join('\n');
const publicPolicies = [
  "CREATE POLICY neutral_public_read ON cards FOR SELECT USING (visibility = 'public');",
  "CREATE POLICY neutral_public_lock ON cards FOR UPDATE USING (visibility = 'public') WITH CHECK (false);",
].join('\n');
// Test-only SQL candidate. This is not compiler-generated or retained-compatible.
// Native grants compose permissively; framework write guards remain restrictive.
const candidateWriteConstraints = [
  "CREATE POLICY neutral_scope_insert ON cards AS RESTRICTIVE FOR INSERT WITH CHECK (organization_id::text = current_setting('archimancy.context.organizationId', true));",
  "CREATE POLICY neutral_scope_update ON cards AS RESTRICTIVE FOR UPDATE USING (true) WITH CHECK (organization_id::text = current_setting('archimancy.context.organizationId', true));",
  "CREATE POLICY neutral_scope_delete ON cards AS RESTRICTIVE FOR DELETE USING (organization_id::text = current_setting('archimancy.context.organizationId', true));",
].join('\n');
// AFTER UPDATE observes final NEW values, including changes by BEFORE triggers.
// RLS WITH CHECK alone cannot distinguish an old foreign owner from relabeling.
const candidateImmutableScope = `
CREATE FUNCTION neutral_preserve_scope() RETURNS trigger LANGUAGE plpgsql AS $neutral_scope$
BEGIN
  IF NEW.organization_id IS DISTINCT FROM OLD.organization_id THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'neutral scope is immutable';
  END IF;
  RETURN NEW;
END
$neutral_scope$;
CREATE TRIGGER neutral_preserve_scope AFTER UPDATE ON cards
FOR EACH ROW EXECUTE FUNCTION neutral_preserve_scope();`;
// A BEFORE trigger can rewrite NEW even if the caller did not SET scope.
const candidateBeforeRelabel = `
CREATE FUNCTION neutral_before_relabel() RETURNS trigger LANGUAGE plpgsql AS $neutral_before$
BEGIN
  IF OLD.id = 'foreign-public' THEN NEW.organization_id := 'tenant-b'; END IF;
  RETURN NEW;
END
$neutral_before$;
CREATE TRIGGER neutral_before_relabel BEFORE UPDATE ON cards
FOR EACH ROW EXECUTE FUNCTION neutral_before_relabel();`;
const broadNativeGrant = "CREATE POLICY neutral_broad_native ON cards FOR ALL USING (visibility = 'public') WITH CHECK (true);";
const actionSql: Readonly<Record<Exclude<Action, 'missing-context-read'>, string>> = {
  read: 'SELECT id FROM cards ORDER BY id',
  lock: 'SELECT id FROM cards ORDER BY id FOR UPDATE',
  'foreign-private-lock': "SELECT id FROM cards WHERE id='foreign-private' FOR UPDATE",
  'own-write': "UPDATE cards SET revision='changed' WHERE id='own-private' RETURNING id",
  'foreign-public-write': "UPDATE cards SET revision='changed' WHERE id='foreign-public' RETURNING id",
  'foreign-public-takeover': "UPDATE cards SET organization_id='tenant-b',revision='changed' WHERE id='foreign-public' RETURNING id",
  'foreign-private-takeover': "UPDATE cards SET organization_id='tenant-b' WHERE id='foreign-private' RETURNING id",
  'foreign-public-delete': "DELETE FROM cards WHERE id='foreign-public' RETURNING id",
  'foreign-private-publish': "UPDATE cards SET visibility='public' WHERE id='foreign-private' RETURNING id",
  'own-publish': "UPDATE cards SET visibility='public' WHERE id='own-private' RETURNING id",
  'insert-own': "INSERT INTO cards(id,organization_id,visibility) VALUES ('inserted-own','tenant-b','private') RETURNING id",
  'insert-foreign': "INSERT INTO cards(id,organization_id,visibility) VALUES ('inserted-foreign','tenant-a','private') RETURNING id",
};
// Closed literal action universe without a type assertion over Object.keys.
const actionsToObserve: readonly Exclude<Action, 'missing-context-read'>[] = [
  'read', 'lock', 'foreign-private-lock', 'own-write', 'foreign-public-write',
  'foreign-public-takeover', 'foreign-private-takeover', 'foreign-public-delete',
  'foreign-private-publish', 'own-publish', 'insert-own', 'insert-foreign',
];
async function neutralPolicyCatalog(engine: PGlite): Promise<string> {
  // This catalog belongs only to the newly created literal fixture. Never
  // point this helper at an application/provider/retained database.
  const result = await engine.query<{
    name: string; permissive: string; command: string; roles: string[];
    using_expression: string | null; check_expression: string | null;
  }>("SELECT policyname AS name, permissive, cmd AS command, roles, qual AS using_expression, with_check AS check_expression FROM pg_policies WHERE schemaname='public' AND tablename='cards' ORDER BY policyname");
  if (result.rows.length > 4 || result.rows.some(row => ![
    'archimancy_cards_organizationId', 'neutral_public_read', 'neutral_public_lock', 'neutral_extra_owner', 'neutral_broad_native',
  ].includes(row.name))) throw new Error('NEUTRAL_POLICY_CATALOG_SHAPE');
  return JSON.stringify(result.rows);
}
async function underSubject(engine: PGlite, sql: string, missingContext = false, managedContext = false): Promise<Outcome> {
  await engine.exec('BEGIN; SET LOCAL ROLE neutral_reader;');
  try {
    if (managedContext) {
      const subject = await engine.query<{ name: string; superuser: boolean; bypass: boolean; enabled: boolean; forced: boolean }>(
        "SELECT current_user AS name, r.rolsuper AS superuser, r.rolbypassrls AS bypass, c.relrowsecurity AS enabled, c.relforcerowsecurity AS forced FROM pg_roles r CROSS JOIN pg_class c WHERE r.rolname=current_user AND c.oid='public.cards'::regclass");
      const row = subject.rows[0];
      if (subject.rows.length !== 1 || row?.name !== 'neutral_reader' || row.superuser !== false || row.bypass !== false
        || row.enabled !== true || row.forced !== true) throw new Error('NEUTRAL_MANAGED_SUBJECT_UNQUALIFIED');
      const transaction: ApplicationPostgresTransactionSql = {
        async unsafe(statement, parameters = []) {
          return (await engine.query<Record<string, unknown>>(statement, [...parameters])).rows;
        },
        json: value => JSON.stringify(value),
      };
      const runtime = model().runtime;
      if (!runtime) throw new Error('NEUTRAL_MANAGED_MODEL_MISSING');
      const values: Record<string, string> = missingContext ? {} : { organizationId: 'tenant-b' };
      const admitted = { values, digestSecret: 'neutral-owned-context-only' };
      try {
        // Actual installer, not public admission or a fabricated user identity.
        await installCommandTrustedContexts(transaction, [runtime], {
          values: admitted.values, digest: applicationAdmittedContextDigest(admitted),
          changeScopes: applicationRelationalChangeScopes(admitted),
        });
      } catch (cause) {
        const message: unknown = cause && typeof cause === 'object' ? Object.getOwnPropertyDescriptor(cause, 'message')?.value : undefined;
        if (missingContext && message === 'archimancy-command-trusted-context-missing: Native model Card requires trusted context organizationId.') {
          return Object.freeze({ state: 'refused', ids: Object.freeze([]), runtimeRefusal: 'required-context-missing' });
        }
        throw cause;
      }
    } else if (!missingContext) {
      await engine.query("SELECT set_config('archimancy.context.organizationId', $1, true)", ['tenant-b']);
    }
    const role = await engine.query<{ name: string; superuser: boolean; bypass: boolean; scope: string | null }>(
      "SELECT current_user AS name, rolsuper AS superuser, rolbypassrls AS bypass, current_setting('archimancy.context.organizationId', true) AS scope FROM pg_roles WHERE rolname=current_user");
    const actual = role.rows[0];
    if (role.rows.length !== 1 || actual?.name !== 'neutral_reader' || actual.superuser !== false || actual.bypass !== false
      || (missingContext ? actual.scope !== null && actual.scope !== '' : actual.scope !== 'tenant-b')) {
      throw new Error('NEUTRAL_POLICY_ROLE_CONTEXT_UNQUALIFIED');
    }
    const enforcement = await engine.query<{ enabled: boolean; forced: boolean }>(
      "SELECT relrowsecurity AS enabled, relforcerowsecurity AS forced FROM pg_class WHERE oid='public.cards'::regclass");
    if (enforcement.rows.length !== 1 || enforcement.rows[0]?.enabled !== true || enforcement.rows[0]?.forced !== true) {
      throw new Error('NEUTRAL_POLICY_ENFORCEMENT_UNQUALIFIED');
    }
    try {
      return Object.freeze({ state: 'complete', ids: ids((await engine.query<{ id: string }>(sql)).rows) });
    } catch (cause) {
      const code = sqlstate(cause);
      if (!code) throw cause;
      return Object.freeze({ state: 'refused', ids: Object.freeze([]), sqlstate: code });
    }
  } finally {
    // Every mutation and role/context experiment is rolled back before return.
    await engine.exec('ROLLBACK');
  }
}
async function observe(kind: Case): Promise<Observation> {
  const engine = new PGlite();
  try {
    await engine.waitReady;
    await engine.exec(tableSetup);
    if (kind !== 'fresh-current') await engine.exec(kind === 'retained-restrictive' ? scopedPolicy.replace('AS PERMISSIVE', 'AS RESTRICTIVE') : scopedPolicy);
    if (kind !== 'native-scoped-only') await engine.exec(publicPolicies);
    if (kind === 'native-restrictive-supplement' || kind === 'managed-shared-safe-restrictive' || kind === 'generated-restrictive') {
      await engine.exec("CREATE POLICY neutral_extra_owner ON cards AS RESTRICTIVE USING (revision='allowed') WITH CHECK (revision='allowed');");
    }
    if (kind === 'generated-broad-native') await engine.exec(broadNativeGrant);
    if (kind === 'generated-before-trigger-relabel') await engine.exec(candidateBeforeRelabel);
    const managed = kind.startsWith('managed-');
    if (managed) {
      if (kind !== 'managed-shared-without-write-constraints') await engine.exec(candidateWriteConstraints);
      if (kind !== 'managed-shared-without-immutable') await engine.exec(candidateImmutableScope);
      if (kind === 'managed-shared-broad-native' || kind === 'managed-shared-without-write-constraints') await engine.exec(broadNativeGrant);
      if (kind === 'managed-shared-before-trigger-relabel') await engine.exec(candidateBeforeRelabel);
    }
    if (kind === 'retained-permissive' || kind === 'retained-restrictive' || kind === 'fresh-current' || kind.startsWith('generated-')) {
      const beforePolicies = await neutralPolicyCatalog(engine);
      try { await engine.exec(frameworkMigrationSql([model(kind === 'generated-broad-native', kind === 'generated-restrictive')])); }
      catch (cause) {
        const code = sqlstate(cause);
        if (!code) throw cause;
        const afterPolicies = await neutralPolicyCatalog(engine);
        if (kind === 'retained-restrictive' && afterPolicies !== beforePolicies) {
          throw new Error('NEUTRAL_RETAINED_POLICY_CHANGED_ON_REFUSAL');
        }
        const catalog = await engine.query<{ permissive: string }>(
          "SELECT permissive FROM pg_policies WHERE schemaname='public' AND tablename='cards' AND policyname='archimancy_cards_organizationId'");
        return Object.freeze({ case: kind, migration: 'refused', sqlstate: code,
          frameworkModes: Object.freeze(catalog.rows.map(row => row.permissive)),
          ...(kind === 'retained-restrictive' ? { retainedPolicyCatalogUnchanged: true as const } : {}),
          actions: Object.freeze([]) });
      }
    }
    const catalog = await engine.query<{ permissive: string }>(
      "SELECT permissive FROM pg_policies WHERE schemaname='public' AND tablename='cards' AND policyname='archimancy_cards_organizationId'");
    if (catalog.rows.length !== 1 || !['PERMISSIVE', 'RESTRICTIVE'].includes(catalog.rows[0]?.permissive ?? '')) {
      throw new Error('NEUTRAL_POLICY_CATALOG_UNQUALIFIED');
    }
    const actions: { action: Action; result: Outcome }[] = [];
    for (const action of actionsToObserve) {
      // Public visibility keeps INSERT RETURNING from masking the INSERT guard.
      const statement = action === 'insert-foreign' && (kind === 'managed-shared-broad-native' || kind === 'managed-shared-without-write-constraints' || kind === 'generated-broad-native')
        ? "INSERT INTO cards(id,organization_id,visibility) VALUES ('inserted-foreign','tenant-a','public') RETURNING id"
        : actionSql[action];
      actions.push({ action, result: await underSubject(engine, statement, false, managed) });
    }
    actions.push({ action: 'missing-context-read', result: await underSubject(engine, actionSql.read, true, managed) });
    return Object.freeze({ case: kind, migration: 'complete',
      frameworkModes: Object.freeze(catalog.rows.map(row => row.permissive)), actions: Object.freeze(actions) });
  } finally {
    // No timer/observed PID substitutes for this awaited original close.
    await engine.close();
  }
}
/** Comparison output may expose unsafe hypothetical semantics. It is never a
 * production mode change, passing application acceptance or a provider exploit. */
export async function observeNeutralNativePolicyComposition(): Promise<readonly Observation[]> {
  const output: Observation[] = [];
  for (const kind of ['retained-permissive', 'retained-restrictive', 'fresh-current', 'generated-before-trigger-relabel', 'generated-broad-native', 'generated-restrictive', 'native-permissive', 'native-restrictive-supplement', 'native-scoped-only', 'managed-shared-safe', 'managed-shared-safe-restrictive', 'managed-shared-without-immutable', 'managed-shared-broad-native', 'managed-shared-without-write-constraints', 'managed-shared-before-trigger-relabel'] as const) {
    output.push(await observe(kind));
  }
  return Object.freeze(output);
}
