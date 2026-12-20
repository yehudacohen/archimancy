import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { app, applicationGraphFor, Database, IdentityProvider, postgres, TransactionalDatabase, trustedContext, type } from '@archimancy/archimancy';
import type { ApplicationGraph, ApplicationGraphNode } from '@archimancy/core';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import { compileApplicationOperationCatalog } from '../../compiler/src/application-operations/index.js';
import {
  auditApplicationGraph,
  runApplicationAudit,
} from '../src/application-audit-command.js';

function objectSchema(properties: Record<string, object>) {
  return {
    kind: 'declared' as const,
    runtime: 'arktype' as const,
    jsonSchema: {
      type: 'object',
      properties,
      required: Object.keys(properties),
      additionalProperties: false,
    },
  };
}

const database = {
  nodeId: 'provider.database.main',
  name: 'main',
  connectionEnvName: 'ARCHIMANCY_DB_MAIN',
  secretName: 'ledger-db',
  secretKey: 'url',
  secretNamespace: 'ledger-ns',
  roleSecretName: 'ledger-db-role',
  roleSecretKey: 'url',
  roleSecretNamespace: 'ledger-ns',
  schema: 'public',
  tables: ['accounts', 'audit_notes'],
} as const;

function buildAuditFixtureGraph(options: {
  readonly accountHasRls: boolean;
  readonly notesHasRls: boolean;
  readonly queryClassification: 'public' | 'assigned' | 'unclassified';
  readonly queryAuthorizeSource: string;
}): ApplicationGraph {
  // typecast: concise fixture omits unrelated optional graph properties
  const nodes = [
    {
      id: 'provider.database.main',
      kind: 'provider',
      name: 'main',
      stability: 'stable',
      interface: 'Database',
      implementation: 'postgres',
      config: { connectionSecret: { name: 'ledger-db', key: 'url', namespace: 'ledger-ns' } },
    },
    {
      id: 'model.account',
      kind: 'model',
      name: 'Account',
      stability: 'stable',
      database: { interface: 'TransactionalDatabase', nodeId: 'provider.database.main' },
      storage: 'postgres',
      table: 'accounts',
      columns: [
        { name: 'id', type: 'text', primaryKey: true, nullable: false },
        { name: 'tenant_id', type: 'text', primaryKey: false, nullable: false },
      ],
      schema: { identity: ['id'] },
      common: {
        identity: { fields: ['id'], encoding: 'scalar' },
        snapshot: { shape: 'identity-value-revision', revisionOptional: true },
        changes: { authority: 'postgres-outbox', rawWrites: 'observed' },
        relationships: [],
        ...(options.accountHasRls
          ? {
              access: {
                context: 'tenant',
                enforcement: 'postgres-rls' as const,
                providerField: 'principalScope',
              },
            }
          : {}),
      },
    },
    {
      id: 'model.audit-note',
      kind: 'model',
      name: 'AuditNote',
      stability: 'stable',
      database: { interface: 'TransactionalDatabase', nodeId: 'provider.database.main' },
      storage: 'postgres',
      table: 'audit_notes',
      columns: [
        { name: 'id', type: 'text', primaryKey: true, nullable: false },
        { name: 'body', type: 'text', primaryKey: false, nullable: false },
      ],
      schema: { identity: ['id'] },
      common: {
        identity: { fields: ['id'], encoding: 'scalar' },
        snapshot: { shape: 'identity-value-revision', revisionOptional: true },
        changes: { authority: 'postgres-outbox', rawWrites: 'observed' },
        relationships: [],
        ...(options.notesHasRls
          ? {
              access: {
                context: 'tenant',
                enforcement: 'postgres-rls' as const,
                providerField: 'principalScope',
              },
            }
          : {}),
      },
    },
    {
      id: 'query.accounts.list.v1',
      kind: 'query',
      name: 'accounts.list',
      version: 'v1',
      stability: 'stable',
      input: objectSchema({}),
      output: {
        kind: 'declared',
        runtime: 'arktype',
        jsonSchema: {
          type: 'array',
          items: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
        },
      },
      reads: [{ model: { nodeId: 'model.account' }, relationship: 'set' }],
      authorization: 'application-defined',
      authority: {
        classification: options.queryClassification,
        ...(options.queryClassification === 'public' ? { anonymousAccess: true as const } : {}),
        scope: { kind: 'all' },
        grantable: options.queryClassification === 'assigned',
      },
      trustedContext: [],
      budgets: { timeoutMs: 1_000, maxResultBytes: 10_000, maxRows: 100 },
      snapshotResume: 'resumableInvalidation',
      incremental: 'invalidation-requery',
      cursor: 'opaque-query-version-context-scoped',
      database,
      authorizationSource: options.queryAuthorizeSource,
      handlerSource: 'async () => []',
    },
  // typecast: concise fixture omits unrelated optional graph properties
  ] as unknown as ApplicationGraphNode[];

  return {
    apiVersion: 'archimancy.appGraph/v1alpha1',
    kind: 'ApplicationGraph',
    metadata: { name: 'ledger', namespace: 'ledger-ns' },
    nodes,
    edges: [],
    providerRequirements: [],
    providerBindings: [],
    compatibility: {
      stablePublicApis: [],
      documentedInternalContracts: [],
      experimentalSurfaces: [],
      postV3Surfaces: [],
      labels: [],
    },
  };
}

describe('archimancy audit CLI authority & RLS verification', () => {
  it('catches unguarded public reads over RLS-protected models and missing RLS on sibling tables', () => {
    const graph = buildAuditFixtureGraph({
      accountHasRls: true,
      notesHasRls: false,
      queryClassification: 'public',
      queryAuthorizeSource: '() => true',
    });
    const catalog = compileApplicationOperationCatalog(graph);
    const report = auditApplicationGraph(graph, catalog);

    expect(report.summary.errors).toBe(2);
    expect(report.findings.map((finding) => finding.code)).toContain('AUDIT_UNGUARDED_PUBLIC_READ');
    expect(report.findings.map((finding) => finding.code)).toContain('AUDIT_MODEL_MISSING_RLS');
    expect(
      report.findings.find((finding) => finding.code === 'AUDIT_MODEL_MISSING_RLS')?.subject,
    ).toBe('model.audit-note');
  });

  it('catches unclassified externally reachable operations and missing RLS under --require-rls', () => {
    const graph = buildAuditFixtureGraph({
      accountHasRls: false,
      notesHasRls: false,
      queryClassification: 'unclassified',
      queryAuthorizeSource: '({ principal }) => Boolean(principal)',
    });
    const catalog = compileApplicationOperationCatalog(graph);
    const report = auditApplicationGraph(graph, catalog, { requireRls: true });

    expect(report.findings.map((finding) => finding.code)).toContain('AUDIT_UNCLASSIFIED_OPERATION');
    expect(
      report.findings.filter((finding) => finding.code === 'AUDIT_MODEL_MISSING_RLS' && finding.severity === 'error'),
    ).toHaveLength(2);
  });

  it('returns exit code 0 and structured JSON when RLS and query authorization are cleanly enforced', async () => {
    const ledgerApp = app('ledger', { namespace: 'ledger-ns' });
    ledgerApp.provide(IdentityProvider, IdentityProvider.deterministic({
      mode: 'starter',
      application: 'ledger',
      subject: 'operator',
      audience: ['ledger'],
      catalogRevision: 'catalog-v1',
      authorityRevision: 'authority-v1',
    }));
    const tenant = trustedContext('tenant', {
      schema: type('string > 0'),
    });
    const accounts = pgTable('accounts', {
      id: text('id').primaryKey(),
      tenantId: text('tenant_id').notNull(),
    });
    const rlsPolicy = postgres.rls({
      context: tenant,
      column: 'tenantId',
      default: 'required',
    });
    const db = ledgerApp.database.bind('main', {
      provider: ledgerApp.provide(TransactionalDatabase, Database.postgres.local({ access: rlsPolicy })),
      access: rlsPolicy,
      schema: { accounts },
    });
    const Account = ledgerApp.model(accounts, {
      name: 'Account',
      database: db,
      access: rlsPolicy,
    });
    const ListAccounts = Account.view({
      input: type({}),
      output: Account.schema.select.array(),
      database: db,
      authorize: ({ principal }) => Boolean(principal),
      budgets: { maxRows: 50 },
    }, function listAccounts(_input, context) {
      return context.select(Account).orderBy((row) => row.id.asc());
    });
    const Reader = ledgerApp.serviceIdentity('ledger-reader');
    Reader.can(ListAccounts);

    const graph = applicationGraphFor(ledgerApp);
    if (!graph) throw new Error('Expected the ledger application graph.');
    const catalog = compileApplicationOperationCatalog(graph);

    const dir = await mkdtemp(join(tmpdir(), 'archimancy-audit-cli-'));
    try {
      const typekroDir = join(dir, '.archimancy', 'deploy', 'typekro');
      await mkdir(typekroDir, { recursive: true });
      await writeFile(join(typekroDir, 'application-graph.json'), JSON.stringify(graph), 'utf8');
      await writeFile(join(typekroDir, 'operation-catalog.json'), JSON.stringify(catalog), 'utf8');

      const stdout: string[] = [];
      const stderr: string[] = [];
      const code = await runApplicationAudit(
        { outDir: '.archimancy/deploy', requireRls: true, json: true },
        {
          cwd: dir,
          stdout: (line) => stdout.push(line),
          stderr: (line) => stderr.push(line),
        },
      );

      expect(code).toBe(0);
      expect(stderr).toEqual([]);
      const parsed = JSON.parse(stdout[0] ?? '{}');
      expect(parsed).toMatchObject({
        apiVersion: 'archimancy.audit/v1alpha1',
        application: 'ledger',
        summary: {
          modelsChecked: 1,
          rlsProtectedModels: 1,
          queriesChecked: 1,
          errors: 0,
          warnings: 0,
        },
        findings: [],
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
