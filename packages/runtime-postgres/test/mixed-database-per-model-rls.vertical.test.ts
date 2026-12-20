// typecast-file-boundary: test bridges PGlite Drizzle transactions into the provider-neutral ApplicationDatabaseClient contract.
import { PGlite } from '@electric-sql/pglite';
import {
  app,
  type ApplicationDatabaseClient,
  applicationRelationalFrameworkMigrationSql,
  createApplicationRelationalContext,
  postgres as postgresAccess,
  trustedContext,
} from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { drizzle } from 'drizzle-orm/pglite';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { describe, expect, test } from 'vitest';
import { installPostgresQueryBatchTrustedContext } from '../src/query-batch.js';

function errorChainMessage(error: unknown): string {
  const parts: string[] = [];
  let current: unknown = error;
  while (current instanceof Error) {
    parts.push(current.message);
    current = (current as { readonly cause?: unknown }).cause;
  }
  return parts.join(' :: ');
}

describe('per-model access: "required" override on a mixed primary PostgreSQL database', () => {
  test('isolates access:"required" and custom per-model RLS models alongside global models on one primary database and clears stale session GUCs', async () => {
    const PrincipalScope = trustedContext('principalScope', { schema: type('string') });
    const WorkspaceId = trustedContext('workspaceId', { schema: type('string') });
    const workspaceRls = postgresAccess.rls({
      context: WorkspaceId,
      column: 'workspaceId',
      default: 'required',
    });

    const globalCatalog = pgTable('mixed_global_catalog', {
      id: text('id').primaryKey(),
      title: text('title').notNull(),
    });
    const restrictedRights = pgTable('mixed_restricted_rights', {
      id: text('id').primaryKey(),
      principalScope: text('principal_scope').notNull(),
      decision: text('decision').notNull(),
    });
    const workspaceEntitlements = pgTable('mixed_workspace_entitlements', {
      id: text('id').primaryKey(),
      workspaceId: text('workspace_id').notNull(),
      tier: text('tier').notNull(),
    });

    const application = app('mixed-primary-runtime-proof');
    const database = application.database.postgres('primary', {
      schema: { globalCatalog, restrictedRights, workspaceEntitlements },
      access: postgresAccess.rls({
        context: PrincipalScope,
        column: 'principalScope',
        default: 'global',
      }),
    });

    const GlobalCatalog = application.model(globalCatalog, {
      name: 'MixedGlobalCatalog',
      database,
    });
    const RestrictedRights = application.model(restrictedRights, {
      name: 'MixedRestrictedRights',
      database,
      access: 'required',
    });
    const WorkspaceEntitlement = application.model(workspaceEntitlements, {
      name: 'MixedWorkspaceEntitlement',
      database,
      access: workspaceRls,
    });

    const migrationSql = applicationRelationalFrameworkMigrationSql(database, [
      GlobalCatalog,
      RestrictedRights,
      WorkspaceEntitlement,
    ]);
    expect(migrationSql).not.toContain('ALTER TABLE "mixed_global_catalog" ENABLE ROW LEVEL SECURITY');
    expect(migrationSql).toContain('ALTER TABLE "mixed_restricted_rights" FORCE ROW LEVEL SECURITY');
    expect(migrationSql).toContain('ALTER TABLE "mixed_workspace_entitlements" FORCE ROW LEVEL SECURITY');

    const engine = new PGlite();
    try {
      await engine.exec(`
        CREATE ROLE app_runtime NOSUPERUSER NOBYPASSRLS NOLOGIN;
        CREATE TABLE mixed_global_catalog (id text PRIMARY KEY, title text NOT NULL);
        CREATE TABLE mixed_restricted_rights (id text PRIMARY KEY, principal_scope text NOT NULL, decision text NOT NULL);
        CREATE TABLE mixed_workspace_entitlements (id text PRIMARY KEY, workspace_id text NOT NULL, tier text NOT NULL);
        INSERT INTO mixed_global_catalog VALUES ('cat-1', 'Public Reference');
        INSERT INTO mixed_restricted_rights VALUES
          ('r-a', 'user-a', 'allow'),
          ('r-b', 'user-b', 'deny');
        INSERT INTO mixed_workspace_entitlements VALUES
          ('w-a', 'ws-a', 'pro'),
          ('w-b', 'ws-b', 'starter');
      `);
      await engine.exec(migrationSql);
      await engine.exec(`
        GRANT SELECT, INSERT, UPDATE, DELETE ON
          mixed_global_catalog,
          mixed_restricted_rights,
          mixed_workspace_entitlements,
          archimancy_model_changes,
          archimancy_model_change_commit_frontier
        TO app_runtime;
        GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO app_runtime;
        SET ROLE app_runtime;
      `);

      const db = drizzle(engine, {
        schema: { globalCatalog, restrictedRights, workspaceEntitlements },
      }) as unknown as ApplicationDatabaseClient<typeof database.schema>;

      const contextFor = (values: Readonly<Record<string, string>>) =>
        createApplicationRelationalContext({
          databases: [{ binding: database, db }],
          admittedContext: { values, digestSecret: 'mixed-primary-test-secret' },
        });

      const userA = contextFor({ principalScope: 'user-a' });
      const userB = contextFor({ principalScope: 'user-b' });
      const unscoped = contextFor({});
      const workspaceA = contextFor({ workspaceId: 'ws-a' });

      // 1. User A sees global catalog + ONLY user-a restricted rights; 0 workspace entitlements.
      const userAResult = await userA.run(database, async () => {
        const tx = userA.database(database);
        return {
          catalog: await tx.select().from(GlobalCatalog),
          rights: await tx.select().from(RestrictedRights),
          entitlements: await tx.select().from(WorkspaceEntitlement),
        };
      });
      expect(userAResult.catalog.map((row) => row.id)).toEqual(['cat-1']);
      expect(userAResult.rights.map((row) => row.id)).toEqual(['r-a']);
      expect(userAResult.entitlements).toEqual([]);

      // 2. User B sees ONLY user-b restricted rights and cannot write a user-a row.
      const userBRights = await userB.run(database, () =>
        userB.database(database).select().from(RestrictedRights),
      );
      expect(userBRights.map((row) => row.id)).toEqual(['r-b']);
      let forgedError: unknown;
      try {
        await userB.transaction(database, async ({ db: tx, changes }) => {
          await tx.insert(RestrictedRights).values({
            id: 'r-forged',
            principalScope: 'user-a',
            decision: 'allow',
          });
          changes.invalidate(RestrictedRights, { identity: 'r-forged' });
        });
      } catch (error) {
        forgedError = error;
      }
      expect(errorChainMessage(forgedError)).toMatch(/row-level security policy/u);

      // 3. Stale session-level GUC on a pooled connection MUST be cleared to '' by
      //    prepareTrustedContext even when database.access.default === 'global',
      //    so an unscoped caller still gets 0 rows on the access:'required' model
      //    while continuing to read and write the global model cleanly.
      await engine.exec("SELECT set_config('archimancy.context.principalScope', 'user-a', false)");
      const unscopedRead = await unscoped.run(database, async () => {
        const tx = unscoped.database(database);
        return {
          catalog: await tx.select().from(GlobalCatalog),
          rights: await tx.select().from(RestrictedRights),
          entitlements: await tx.select().from(WorkspaceEntitlement),
        };
      });
      expect(unscopedRead.catalog.map((row) => row.id)).toEqual(['cat-1']);
      expect(unscopedRead.rights).toEqual([]);
      expect(unscopedRead.entitlements).toEqual([]);

      // Unscoped writes succeed on global model, fail closed on access:'required' model.
      await unscoped.transaction(database, async ({ db: tx, changes }) => {
        await tx.insert(GlobalCatalog).values({ id: 'cat-2', title: 'Unscoped Global Entry' });
        changes.invalidate(GlobalCatalog, { identity: 'cat-2' });
      });
      await expect(
        unscoped.transaction(database, async ({ changes }) => {
          changes.invalidate(RestrictedRights, { identity: 'r-a' });
        }),
      ).rejects.toThrow(/Required trusted context principalScope is missing for model MixedRestrictedRights/u);

      // 4. Independent per-model policy (workspaceId) on the same DB isolates workspaceEntitlements
      //    without exposing restrictedRights (and clears any stale principalScope session GUC).
      const wsAResult = await workspaceA.run(database, async () => {
        const tx = workspaceA.database(database);
        return {
          catalog: await tx.select().from(GlobalCatalog),
          rights: await tx.select().from(RestrictedRights),
          entitlements: await tx.select().from(WorkspaceEntitlement),
        };
      });
      expect(wsAResult.catalog.map((row) => row.id).sort()).toEqual(['cat-1', 'cat-2']);
      expect(wsAResult.rights).toEqual([]);
      expect(wsAResult.entitlements.map((row) => row.id)).toEqual(['w-a']);
    } finally {
      await engine.close();
    }
  });

  test('enforces mixed global-default and per-model required access in query-batch trusted-context installation on real PostgreSQL', async () => {
    const engine = new PGlite();
    try {
      await engine.exec(`
        CREATE ROLE app_runtime NOSUPERUSER NOBYPASSRLS NOLOGIN;
        CREATE TABLE mixed_batch_global (id text PRIMARY KEY, title text NOT NULL);
        CREATE TABLE mixed_batch_restricted (id text PRIMARY KEY, principal_scope text NOT NULL, title text NOT NULL);
        INSERT INTO mixed_batch_global VALUES ('g-1', 'Alpha'), ('g-2', 'Beta');
        INSERT INTO mixed_batch_restricted VALUES
          ('r-a', 'user-a', 'A Only'),
          ('r-b', 'user-b', 'B Only');
        ALTER TABLE mixed_batch_restricted ENABLE ROW LEVEL SECURITY;
        ALTER TABLE mixed_batch_restricted FORCE ROW LEVEL SECURITY;
        CREATE POLICY archimancy_mixed_batch_restricted_principalScope ON mixed_batch_restricted
          USING (principal_scope::text = current_setting('archimancy.context.principalScope', true))
          WITH CHECK (principal_scope::text = current_setting('archimancy.context.principalScope', true));
        GRANT SELECT ON mixed_batch_global, mixed_batch_restricted TO app_runtime;
        SET ROLE app_runtime;
      `);

      const pgliteTx = {
        unsafe: async (query: string, parameters?: readonly unknown[]) => {
          const result = await engine.query(query, parameters ? [...parameters] : []);
          return result.rows;
        },
      } as unknown as Parameters<typeof installPostgresQueryBatchTrustedContext>[0];

      const mixedDbAccess = {
        context: 'principalScope',
        setting: 'archimancy.context.principalScope',
        default: 'global' as const,
      };

      // 1. Stale session GUC is cleared when running a global query-batch unscoped on a mixed DB.
      await engine.exec("SELECT set_config('archimancy.context.principalScope', 'user-a', false)");
      await engine.exec('BEGIN');
      await installPostgresQueryBatchTrustedContext(
        pgliteTx,
        mixedDbAccess,
        [{ context: 'principalScope', setting: 'archimancy.context.principalScope' }],
        {},
      );
      const globalRows = await engine.query<{ id: string }>('SELECT id FROM mixed_batch_global ORDER BY id');
      const hiddenRestrictedRows = await engine.query<{ id: string }>('SELECT id FROM mixed_batch_restricted ORDER BY id');
      await engine.exec('ROLLBACK');
      expect(globalRows.rows.map((row) => row.id)).toEqual(['g-1', 'g-2']);
      expect(hiddenRestrictedRows.rows).toEqual([]);

      // 2. Query-batch targeting the access:'required' model fails closed when principalScope is missing.
      await engine.exec('BEGIN');
      await expect(
        installPostgresQueryBatchTrustedContext(
          pgliteTx,
          mixedDbAccess,
          [{ context: 'principalScope', setting: 'archimancy.context.principalScope', required: true }],
          {},
        ),
      ).rejects.toThrow(/trusted context principalScope is required/u);
      await engine.exec('ROLLBACK');

      // 3. Query-batch targeting the access:'required' model with user-a sees ONLY user-a rows.
      await engine.exec('BEGIN');
      await installPostgresQueryBatchTrustedContext(
        pgliteTx,
        mixedDbAccess,
        [{ context: 'principalScope', setting: 'archimancy.context.principalScope', required: true }],
        { principalScope: 'user-a' },
      );
      const scopedRows = await engine.query<{ id: string }>('SELECT id FROM mixed_batch_restricted ORDER BY id');
      await engine.exec('ROLLBACK');
      expect(scopedRows.rows.map((row) => row.id)).toEqual(['r-a']);
    } finally {
      await engine.close();
    }
  });
});
