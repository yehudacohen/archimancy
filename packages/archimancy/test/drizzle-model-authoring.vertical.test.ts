import { getTableName, isTable, sql } from 'drizzle-orm';
import { getTableConfig, pgPolicy, pgTable, text } from 'drizzle-orm/pg-core';
import { describe, expect, test } from 'vitest';
import {
  app,
  applicationGraphFor,
} from '../src/application.js';
// These declarations emit Kubernetes resources: install the TypeKro emission the package root installs.
import '../src/application-deployment-typekro.js';
import { field, index, model } from '../src/drizzle.js';
import { type } from '../src/dsl.js';
import { promoteDrizzleTable } from '../src/native-models.js';
import { postgres, trustedContext } from '../src/trusted-context.js';

describe('model-first relational authoring', () => {
  test('declares one Drizzle-compatible model without exposing pgTable authoring', () => {
    const posts = model('posts', {
      id: field.text('id').primaryKey(),
      body: field.text('body').notNull(),
      revision: field.text('revision').notNull(),
    });

    expect(isTable(posts)).toBe(true);
    expect(getTableName(posts)).toBe('posts');

    const Post = promoteDrizzleTable(posts, {
      name: 'Post',
      database: 'chirp',
      revision: 'revision',
    });

    expect(Post).toBe(posts);
    expect(Post.$model.schema.select.assert({
      id: 'post-1',
      body: 'hello',
      revision: '1',
    })).toEqual({
      id: 'post-1',
      body: 'hello',
      revision: '1',
    });
  });

  test('binds authored models from the typed database schema without app.model promotion', () => {
    const entries = model('guestbook_entries', {
      id: field.text('id').primaryKey(),
      message: field.text('message').notNull(),
      revision: field.text('revision').notNull(),
    });
    const application = app('single-definition-model');

    application.database.postgres('guestbook', {
      schema: { entries },
    });

    expect(entries.$model.name).toBe('Entry');
    expect(entries.$model.database).toBe('guestbook');
    expect(entries.create).toBeTypeOf('function');
    expect(applicationGraphFor(application.composition)?.nodes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'model',
          name: 'Entry',
        }),
      ]),
    );
  });

  test('declares public identity and a domain revision exception once at the model', () => {
    const conversations = model(
      'application_conversations',
      {
        id: field.text('id').primaryKey(),
        revision: field.bigint('revision', { mode: 'number' }).notNull(),
      },
      (table) => [
        index('application_conversations_revision_idx').on(table.revision),
      ],
      {
        name: 'Conversation',
        revision: false,
      },
    );
    const application = app('declared-model-semantics');

    application.database.postgres('application', {
      schema: { internalConversationRows: conversations },
    });

    expect(conversations.$model.name).toBe('Conversation');
    expect(conversations.$model.revision).toBeUndefined();
    expect(conversations.$model.database).toBe('application');
  });

  test('carries a declared required-access override through automatic schema registration', () => {
    const entries = model('entries', {
      id: field.text('id').primaryKey(),
      organizationId: field.text('organization_id').notNull(),
    }, {
      access: 'required',
    });
    const OrganizationId = trustedContext('organizationId', {
      schema: type('string'),
    });
    const application = app('declared-required-access');

    application.database.postgres('application', {
      schema: { entries },
      access: postgres.rls({
        context: OrganizationId,
        column: 'organizationId',
        default: 'global',
      }),
    });

    const graph = applicationGraphFor(application.composition);
    const entry = graph?.nodes.find(
      (node) => node.kind === 'model' && node.name === 'Entry',
    );
    expect(entries.$model.relationalAccess).toBe('required');
    expect(entry?.kind === 'model'
      ? entry.runtime?.nativeRelational?.access
      : undefined).toMatchObject({
      context: 'organizationId',
      property: 'organizationId',
      column: 'organization_id',
    });
  });

  test('carries native Drizzle policies into the scoped migration contract', () => {
    const entries = model('policy_entries', {
      id: field.text('id').primaryKey(),
      organizationId: field.text('organization_id').notNull(),
      visibility: field.text('visibility').notNull(),
    }, (table) => [
      index('policy_entries_visibility_idx').on(table.visibility),
    ], { access: 'required', policies: (table) => [
      pgPolicy('policy_entries_shared_read', {
        for: 'select', using: sql`${table.visibility} = ${'public'}`,
      }),
      pgPolicy('policy_entries_shared_lock', {
        for: 'update', using: sql`${table.visibility} = ${'public'}`, withCheck: sql`false`,
      }),
    ] });
    const OrganizationId = trustedContext('organizationId', { schema: type('string') });
    const application = app('declared-drizzle-policy');
    application.database.postgres('application', {
      schema: { entries },
      access: postgres.rls({ context: OrganizationId, column: 'organizationId', default: 'global' }),
    });
    const graph = applicationGraphFor(application.composition);
    const entry = graph?.nodes.find((node) => node.kind === 'model' && node.name === 'Entry');
    expect(getTableConfig(entries).policies).toEqual([]);
    expect(entry?.kind === 'model' ? entry.runtime?.nativeRelational?.access?.policies : undefined).toEqual([
      { name: 'policy_entries_shared_read', for: 'select', using: '"policy_entries"."visibility" = \'public\'' },
      { name: 'policy_entries_shared_lock', for: 'update', using: '"policy_entries"."visibility" = \'public\'', withCheck: 'false' },
    ]);
  });

  test('supports per-model strict postgres.rls policies and scoped identityPolicy on mixed primary databases', () => {
    const PrincipalScope = trustedContext('principalScope', { schema: type('string') });
    const WorkspaceId = trustedContext('workspaceId', { schema: type('string') });
    const workspaceRls = postgres.rls({
      context: WorkspaceId,
      column: 'tenantId',
      default: 'required',
    });

    const catalogItems = model('catalog_items', {
      id: field.text('id').primaryKey(),
      title: field.text('title').notNull(),
    });
    const principalNotes = model('principal_notes', {
      id: field.text('id').primaryKey(),
      principalScope: field.text('principal_scope').notNull(),
      body: field.text('body').notNull(),
    }, { access: 'required' });
    const workspacePolicies = model('workspace_policies', {
      id: field.text('id').primaryKey(),
      tenantId: field.text('tenant_id').notNull(),
      status: field.text('status').notNull(),
    }, { access: workspaceRls });
    const workspaceOperations = model('workspace_operations', {
      id: field.text('id').primaryKey(),
      tenantId: field.text('tenant_id').notNull(),
      opaqueOperationId: field.text('opaque_operation_id').notNull(),
    }, {
      access: workspaceRls,
      identityPolicy: {
        apiVersion: 'archimancy.scopedScalarIdentity/v1alpha1',
        kind: 'trusted-context-opaque',
        context: 'workspaceId',
        opaqueProperty: 'opaqueOperationId',
      },
    });

    const application = app('mixed-database-per-model-rls');
    application.database.postgres('primary', {
      schema: { catalogItems, principalNotes, workspacePolicies, workspaceOperations },
      access: postgres.rls({
        context: PrincipalScope,
        column: 'principalScope',
        default: 'global',
      }),
    });

    const graph = applicationGraphFor(application.composition);
    const nodeByName = (name: string) =>
      graph?.nodes.find((node) => node.kind === 'model' && node.name === name);

    const catalogNode = nodeByName('CatalogItem');
    const principalNode = nodeByName('PrincipalNote');
    const workspaceNode = nodeByName('WorkspacePolicy');
    const operationNode = nodeByName('WorkspaceOperation');

    expect(catalogItems.$model.relationalAccess).toBe('global');
    expect(catalogNode?.kind === 'model' ? catalogNode.runtime?.nativeRelational?.access : undefined).toBeUndefined();

    expect(principalNotes.$model.relationalAccess).toBe('required');
    expect(principalNode?.kind === 'model' ? principalNode.runtime?.nativeRelational?.access : undefined).toMatchObject({
      context: 'principalScope',
      setting: 'archimancy.context.principalScope',
      property: 'principalScope',
      column: 'principal_scope',
    });

    expect(workspacePolicies.$model.relationalAccess).toBe('required');
    expect(workspaceNode?.kind === 'model' ? workspaceNode.runtime?.nativeRelational?.access : undefined).toMatchObject({
      context: 'workspaceId',
      setting: 'archimancy.context.workspaceId',
      property: 'tenantId',
      column: 'tenant_id',
    });

    expect(operationNode?.kind === 'model' ? operationNode.runtime?.nativeRelational?.access : undefined).toMatchObject({
      context: 'workspaceId',
      setting: 'archimancy.context.workspaceId',
      property: 'tenantId',
      column: 'tenant_id',
    });
    expect(operationNode?.kind === 'model' ? operationNode.runtime?.nativeRelational?.identityPolicy : undefined).toEqual({
      apiVersion: 'archimancy.scopedScalarIdentity/v1alpha1',
      kind: 'trusted-context-opaque',
      context: 'workspaceId',
      opaqueProperty: 'opaqueOperationId',
    });

    // Also works when the primary database declares NO database-level access policy at all.
    const noDbAccessApp = app('per-model-rls-without-db-access');
    const globalRef = model('global_ref', { id: field.text('id').primaryKey() });
    const scopedRef = model('scoped_ref', {
      id: field.text('id').primaryKey(),
      tenantId: field.text('tenant_id').notNull(),
    }, { access: workspaceRls });
    noDbAccessApp.database.postgres('primary', { schema: { globalRef, scopedRef } });
    const noDbGraph = applicationGraphFor(noDbAccessApp.composition);
    const scopedNode = noDbGraph?.nodes.find((node) => node.kind === 'model' && node.name === 'ScopedRef');
    expect(scopedNode?.kind === 'model' ? scopedNode.runtime?.nativeRelational?.access : undefined).toMatchObject({
      context: 'workspaceId',
      column: 'tenant_id',
    });

    // Fail closed on non-required per-model RLS policy, nullable column, mismatched identityPolicy, and setting collisions.
    const weakApp = app('weak-per-model-rls');
    const weakModel = model('weak_rows', {
      id: field.text('id').primaryKey(),
      tenantId: field.text('tenant_id').notNull(),
    }, { access: postgres.rls({ context: WorkspaceId, column: 'tenantId', default: 'global' }) });
    expect(() => weakApp.database.postgres('primary', { schema: { weakModel } })).toThrow(/default required/u);

    const nullableApp = app('nullable-per-model-rls');
    const nullableModel = model('nullable_rows', {
      id: field.text('id').primaryKey(),
      tenantId: field.text('tenant_id'),
    }, { access: workspaceRls });
    expect(() => nullableApp.database.postgres('primary', { schema: { nullableModel } })).toThrow(/must be non-null/u);

    const collisionApp = app('colliding-setting-per-model-rls');
    const sharedSetting = 'archimancy.context.shared';
    const firstModel = model('first_scoped', {
      id: field.text('id').primaryKey(),
      tenantId: field.text('tenant_id').notNull(),
    }, { access: postgres.rls({ context: WorkspaceId, column: 'tenantId', setting: sharedSetting }) });
    const secondModel = model('second_scoped', {
      id: field.text('id').primaryKey(),
      principalScope: field.text('principal_scope').notNull(),
    }, { access: postgres.rls({ context: PrincipalScope, column: 'principalScope', setting: sharedSetting }) });
    expect(() => collisionApp.database.postgres('primary', { schema: { firstModel, secondModel } })).toThrow(/incompatible trusted contexts/u);
  });

  test('allows app.model(table, { database, access: "required" }) on a pre-promoted table inheriting database.access while rejecting mismatched explicit per-model policies', () => {
    const AccountId = trustedContext('accountId', { schema: type('string > 0') });
    const WorkspaceId = trustedContext('workspaceId', { schema: type('string > 0') });

    // Case 1: plain pgTable pre-promoted with relationalAccess: 'required' (no policy), then registered via app.model(..., { database, access: 'required' }).
    const pgRecords = pgTable('pg_ledger_records', {
      id: text('id').primaryKey(),
      accountId: text('account_id').notNull(),
      workspaceId: text('workspace_id').notNull(),
    });
    const pgSchema = { pgRecords };
    const prePromotedPg = promoteDrizzleTable(pgRecords, {
      name: 'PgLedgerRecord',
      database: 'primary',
      schema: pgSchema,
      revision: false,
      relationalAccess: 'required',
    });

    // Case 2: model(...) pre-promoted with relationalAccess: 'required' (no policy), auto-registered by database.postgres and re-registered via app.model.
    const ledgerRows = model('ledger_rows', {
      id: field.text('id').primaryKey(),
      accountId: field.text('account_id').notNull(),
      workspaceId: field.text('workspace_id').notNull(),
    });
    const schema = { pgRecords, ledgerRows };
    const prePromotedModel = promoteDrizzleTable(ledgerRows, {
      name: 'LedgerRow',
      database: 'primary',
      schema,
      revision: false,
      relationalAccess: 'required',
    });

    const application = app('prepromoted-inherited-rls');
    const database = application.database.postgres('primary', {
      schema,
      access: postgres.rls({
        context: AccountId,
        column: 'accountId',
        default: 'global',
      }),
    });
    const registeredPg = application.model(pgRecords, {
      name: 'PgLedgerRecord',
      database,
      revision: false,
      access: 'required',
    });
    const registeredModel = application.model(ledgerRows, {
      name: 'LedgerRow',
      database,
      revision: false,
      access: 'required',
    });

    expect(registeredPg).toBe(prePromotedPg);
    expect(registeredModel).toBe(prePromotedModel);
    expect(registeredPg.$model.relationalAccess).toBe('required');
    expect(registeredModel.$model.relationalAccess).toBe('required');
    const graph = applicationGraphFor(application.composition);
    for (const modelName of ['PgLedgerRecord', 'LedgerRow']) {
      const node = graph?.nodes.find((candidate) => candidate.kind === 'model' && candidate.name === modelName);
      expect(node?.kind === 'model' ? node.runtime?.nativeRelational?.access : undefined).toMatchObject({
        context: 'accountId',
        setting: 'archimancy.context.accountId',
        property: 'accountId',
        column: 'account_id',
      });
    }

    const mismatchedApp = app('prepromoted-mismatched-explicit-rls');
    const mismatchedDb = mismatchedApp.database.postgres('primary', {
      schema: pgSchema,
      access: postgres.rls({
        context: AccountId,
        column: 'accountId',
        default: 'global',
      }),
    });
    expect(() => mismatchedApp.model(pgRecords, {
      name: 'PgLedgerRecord',
      database: mismatchedDb,
      revision: false,
      access: postgres.rls({
        context: WorkspaceId,
        column: 'workspaceId',
      }),
    })).toThrow(/already promoted with incompatible access/u);
  });

  test('inherits revision: false and custom revision columns from model(...) when registered directly via application.model(...)', () => {
    const DomainVersionedSnapshot = model('domain_versioned_snapshots', {
      id: field.text('id').primaryKey(),
      revision: field.integer('revision').notNull(),
      label: field.text('label').notNull(),
    }, { revision: false });
    const CustomRevisionRecord = model('custom_revision_records', {
      id: field.text('id').primaryKey(),
      etag: field.text('etag').notNull(),
      revision: field.integer('revision').notNull(),
    }, { revision: 'etag' });

    const application = app('inherited-model-revision');
    const database = application.database.postgres('primary', {
      schema: { DomainVersionedSnapshot, CustomRevisionRecord },
    });

    // Direct application.model(...) calls without repeating `revision` must inherit
    // the underlying model(...) declaration rather than misreading an integer `revision` column.
    const registeredSnapshot = application.model(DomainVersionedSnapshot, {
      database,
      access: 'global',
    });
    const registeredCustom = application.model(CustomRevisionRecord, {
      database,
      access: 'global',
    });

    expect(registeredSnapshot.$model.revision).toBeUndefined();
    expect(registeredCustom.$model.revision).toEqual({
      field: 'etag',
      authority: 'postgres-row',
    });

    // Also verify first-time registration when the table was not pre-listed in database.schema.
    const UnlistedSnapshot = model('unlisted_domain_snapshots', {
      id: field.text('id').primaryKey(),
      revision: field.integer('revision').notNull(),
    }, { revision: false });
    const registeredUnlisted = application.model(UnlistedSnapshot, {
      database,
      access: 'global',
    });
    expect(registeredUnlisted.$model.revision).toBeUndefined();
  });
});
