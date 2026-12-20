/** Real PostgreSQL (PGlite) proof for per-model strict RLS on a mixed primary database. */
import { PGlite } from '@electric-sql/pglite';
import {
  app,
  applicationGraphFor,
  field,
  model,
  postgres,
  trustedContext,
} from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import type { ApplicationModelNode } from '@archimancy/core';
import { describe, expect, it } from 'vitest';
import { frameworkMigrationSql } from '../src/application-migrations/script.js';

describe('per-model strict RLS on a mixed primary PostgreSQL database', () => {
  it('enforces FORCE ROW LEVEL SECURITY per model under a non-bypassable role while global tables remain readable', async () => {
    const PrincipalScope = trustedContext('principalScope', { schema: type('string') });
    const WorkspaceId = trustedContext('workspaceId', { schema: type('string') });
    const workspaceRls = postgres.rls({
      context: WorkspaceId,
      column: 'tenantId',
      default: 'required',
    });

    const globalCatalog = model('global_catalog', {
      id: field.text('id').primaryKey(),
      title: field.text('title').notNull(),
    });
    const principalItems = model('principal_items', {
      id: field.text('id').primaryKey(),
      principalScope: field.text('principal_scope').notNull(),
      note: field.text('note').notNull(),
    }, { access: 'required' });
    const workspaceRights = model('workspace_rights', {
      id: field.text('id').primaryKey(),
      tenantId: field.text('tenant_id').notNull(),
      decision: field.text('decision').notNull(),
    }, { access: workspaceRls });

    const application = app('mixed-primary-rls-proof');
    application.database.postgres('primary', {
      schema: { globalCatalog, principalItems, workspaceRights },
      access: postgres.rls({
        context: PrincipalScope,
        column: 'principalScope',
        default: 'global',
      }),
    });

    const graph = applicationGraphFor(application.composition);
    if (!graph) throw new Error('Expected compiled application graph.');
    const models = graph.nodes.filter(
      (node): node is ApplicationModelNode => node.kind === 'model',
    );
    const migrationSql = frameworkMigrationSql(models);

    expect(migrationSql).toContain('ALTER TABLE "principal_items" FORCE ROW LEVEL SECURITY;');
    expect(migrationSql).toContain('ALTER TABLE "workspace_rights" FORCE ROW LEVEL SECURITY;');
    expect(migrationSql).not.toContain('ALTER TABLE "global_catalog" ENABLE ROW LEVEL SECURITY;');

    const engine = new PGlite();
    try {
      await engine.exec(`
        CREATE ROLE app_runtime NOSUPERUSER NOBYPASSRLS NOLOGIN;
        CREATE TABLE global_catalog (id text PRIMARY KEY, title text NOT NULL);
        CREATE TABLE principal_items (id text PRIMARY KEY, principal_scope text NOT NULL, note text NOT NULL);
        CREATE TABLE workspace_rights (id text PRIMARY KEY, tenant_id text NOT NULL, decision text NOT NULL);
        INSERT INTO global_catalog VALUES ('cat-1', 'Public Reference'), ('cat-2', 'Shared Entry');
        INSERT INTO principal_items VALUES ('p-1', 'user-a', 'User A private'), ('p-2', 'user-b', 'User B private');
        INSERT INTO workspace_rights VALUES ('w-1', 'ws-a', 'allow'), ('w-2', 'ws-b', 'deny');
        GRANT SELECT, INSERT, UPDATE, DELETE ON global_catalog, principal_items, workspace_rights TO app_runtime;
      `);

      await engine.exec('BEGIN');
      await engine.exec(migrationSql);
      await engine.exec('COMMIT');

      // Switch to a non-superuser, non-BYPASSRLS role to verify real PostgreSQL RLS enforcement.
      await engine.exec('SET ROLE app_runtime');

      // 1. Ambient / unscoped session (neither workspaceId nor principalScope set):
      // global_catalog works cleanly, while both strict RLS tables return 0 rows and reject writes.
      const ambientCatalog = await engine.query<{ id: string }>('SELECT id FROM global_catalog ORDER BY id');
      expect(ambientCatalog.rows.map((row) => row.id)).toEqual(['cat-1', 'cat-2']);

      const ambientRights = await engine.query<{ id: string }>('SELECT id FROM workspace_rights');
      expect(ambientRights.rows).toEqual([]);

      const ambientPrincipal = await engine.query<{ id: string }>('SELECT id FROM principal_items');
      expect(ambientPrincipal.rows).toEqual([]);

      await expect(
        engine.query("INSERT INTO workspace_rights (id, tenant_id, decision) VALUES ('w-ambient', 'ws-a', 'allow')"),
      ).rejects.toThrow(/row-level security policy/u);

      // 2. Scoped workspaceId='ws-a' transaction: sees only ws-a rows + global catalog; rejects ws-b insert and cross-tenant move.
      await engine.exec('BEGIN');
      await engine.query("SELECT set_config('archimancy.context.workspaceId', 'ws-a', true)");
      const wsARights = await engine.query<{ id: string }>('SELECT id FROM workspace_rights ORDER BY id');
      expect(wsARights.rows.map((row) => row.id)).toEqual(['w-1']);

      // Global catalog remains readable inside the workspace-scoped transaction.
      const wsACatalog = await engine.query<{ id: string }>('SELECT id FROM global_catalog ORDER BY id');
      expect(wsACatalog.rows.map((row) => row.id)).toEqual(['cat-1', 'cat-2']);

      // Setting workspaceId alone does NOT unlock principal_items.
      const wsAPrincipal = await engine.query<{ id: string }>('SELECT id FROM principal_items');
      expect(wsAPrincipal.rows).toEqual([]);

      // Writing own workspace row succeeds; writing foreign workspace row fails closed.
      await engine.query("INSERT INTO workspace_rights (id, tenant_id, decision) VALUES ('w-3', 'ws-a', 'review')");
      await expect(
        engine.query("INSERT INTO workspace_rights (id, tenant_id, decision) VALUES ('w-foreign', 'ws-b', 'allow')"),
      ).rejects.toThrow(/row-level security policy/u);
      await engine.exec('ROLLBACK');

      // 3. After transaction ends, SET LOCAL resets — workspace_rights is closed again.
      const afterRollbackRights = await engine.query<{ id: string }>('SELECT id FROM workspace_rights');
      expect(afterRollbackRights.rows).toEqual([]);

      // 4. Cross-context isolation: setting principalScope='user-a' unlocks ONLY principal_items, never workspace_rights.
      await engine.exec('BEGIN');
      await engine.query("SELECT set_config('archimancy.context.principalScope', 'user-a', true)");
      const userAItems = await engine.query<{ id: string }>('SELECT id FROM principal_items ORDER BY id');
      expect(userAItems.rows.map((row) => row.id)).toEqual(['p-1']);
      const userARights = await engine.query<{ id: string }>('SELECT id FROM workspace_rights');
      expect(userARights.rows).toEqual([]);
      await engine.exec('ROLLBACK');

      // 5. Scope immutability trigger rejects changing tenant_id even inside an authorized ws-a transaction.
      await engine.exec('BEGIN');
      await engine.query("SELECT set_config('archimancy.context.workspaceId', 'ws-a', true)");
      await expect(
        engine.query("UPDATE workspace_rights SET tenant_id = 'ws-b' WHERE id = 'w-1'"),
      ).rejects.toThrow(/row-level security policy/u);
      await engine.exec('ROLLBACK');
    } finally {
      await engine.close();
    }
  });
});
