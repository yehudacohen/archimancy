// typecast-file-boundary: Persistence tests inspect serialized database fixtures after exercising schema validation.
import type { ApplicationOperationCatalog } from '@archimancy/core';
import type { Sql } from 'postgres';
import { describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { createPostgresApplicationMcpCallAudit, createPostgresApplicationMcpCatalogSource } from '../src/postgres.js';

describe('PostgreSQL MCP catalog source', () => {
  it('serves the active and draining catalogs of the canonical repository', async () => {
    const database = new FakePostgres();
    database.catalogs.set('catalog-1', catalog('catalog-1', 'retired'));
    database.catalogs.set('catalog-2', catalog('catalog-2', 'draining'));
    database.catalogs.set('catalog-3', catalog('catalog-3', 'active'));
    database.catalogs.set('catalog-4', catalog('catalog-4', 'staged'));
    const source = createPostgresApplicationMcpCatalogSource({
      // typecast: the fake implements the unsafe/begin subset exercised by the
      // canonical catalog repository.
      sql: database as unknown as Sql,
      headerCacheTtlMs: 0,
    });

    await expect(source.catalog.served('research')).resolves.toEqual([
      { revision: 'catalog-2', state: 'draining', operations: [] },
      { revision: 'catalog-3', state: 'active', operations: [] },
    ]);
    // The migration owns the catalog tables: the source only verifies them, so a workload role without DDL serves MCP.
    expect(database.queries.filter((query) => query.endsWith('LIMIT 0'))).toEqual([
      'SELECT application, revision, document FROM archimancy_operation_catalogs LIMIT 0',
      'SELECT application, revision, kind, reference_id, operation_ids FROM archimancy_operation_catalog_references LIMIT 0',
    ]);
    // Never performs full-table historical catalog list scans; loads only active/draining revisions once.
    expect(database.queries.filter((query) => query.includes('WHERE application = $1 ORDER BY revision'))).toEqual([]);
    expect(database.queries.filter((query) => query.startsWith('SELECT document FROM archimancy_operation_catalogs WHERE application = $1 AND revision = $2'))).toHaveLength(2);

    // Steady-state repeated probes (e.g. Kubernetes /ready every 5s) issue zero full-document SELECTs.
    const documentReadsBeforeProbes = database.queries.filter((query) => query.startsWith('SELECT document')).length;
    for (let probe = 0; probe < 5; probe += 1) {
      await expect(source.catalog.served('research')).resolves.toEqual([
        { revision: 'catalog-2', state: 'draining', operations: [] },
        { revision: 'catalog-3', state: 'active', operations: [] },
      ]);
    }
    expect(database.queries.filter((query) => query.startsWith('SELECT document')).length).toBe(documentReadsBeforeProbes);

    // Activating a new revision and retiring the old draining revision fetches only changed rows.
    database.catalogs.set('catalog-2', catalog('catalog-2', 'retired'));
    database.catalogs.set('catalog-4', catalog('catalog-4', 'active'));
    await expect(source.catalog.served('research')).resolves.toEqual([
      { revision: 'catalog-3', state: 'active', operations: [] },
      { revision: 'catalog-4', state: 'active', operations: [] },
    ]);
    expect(database.queries.filter((query) => query.startsWith('SELECT document')).length).toBe(documentReadsBeforeProbes + 1);
  });
});

describe('PostgreSQL MCP call audit', () => {
  it.each([
    [
      'unpartitioned PK (application, id)',
      `CREATE TABLE archimancy_authority_audit (application text NOT NULL, id text NOT NULL,
        document jsonb NOT NULL, occurred_at timestamptz NOT NULL, PRIMARY KEY (application, id))`,
    ],
    [
      'partitioned PK (application, id, occurred_at)',
      `CREATE TABLE archimancy_authority_audit (application text NOT NULL, id text NOT NULL,
        document jsonb NOT NULL, occurred_at timestamptz NOT NULL, PRIMARY KEY (application, id, occurred_at))
        PARTITION BY RANGE (occurred_at);
       CREATE TABLE archimancy_authority_audit_default PARTITION OF archimancy_authority_audit DEFAULT`,
    ],
  ])('appends each call to the authority audit as an mcp.tool-call event, once per record (%s)', async (_label, ddl) => {
    const engine = new PGlite();
    try {
      await engine.exec(ddl);
      const audit = createPostgresApplicationMcpCallAudit({
        application: 'neutral',
        // typecast: PGlite answers the one unsafe(query, parameters) call the audit makes.
        sql: { unsafe: async (query: string, parameters?: readonly unknown[]) => (await engine.query(query, [...(parameters ?? [])])).rows } as unknown as Pick<Sql, 'unsafe'>,
      });
      await audit.prepare();
      const record = {
        id: 'call-1', occurredAt: '2026-11-18T12:00:00.000Z', server: { id: 'catalog', name: 'catalog', version: 'server-1' },
        tool: 'archive_list', operation: { id: 'archimancy://models/List/operations/update' as const, version: 'v1' }, catalogRevision: 'catalog-1',
        onBehalfOf: { id: 'identity:oauth:1', kind: 'human' as const, issuer: 'https://identity.example.test', subject: 'owner' },
        principalId: 'principal:1', clientId: 'client-a', authorityRevision: 'authority-1', argumentsDigest: 'sha256:abc',
        correlationId: 'correlation-1', outcome: 'complete' as const,
        approval: { path: 'user-confirmed' as const, reviewId: 'review-1' },
      };
      await audit.record(record);
      await audit.record(record);
      const rows = (await engine.query<{ id: string; document: Record<string, unknown> }>('SELECT id, document FROM archimancy_authority_audit')).rows;
      expect(rows).toHaveLength(1);
      expect(rows[0]?.document).toMatchObject({
        apiVersion: 'archimancy.audit/v1alpha1', id: 'mcp-call:call-1', kind: 'mcp.tool-call',
        principal: record.onBehalfOf, operationId: record.operation.id, authorityRevision: 'authority-1', correlationId: 'correlation-1',
        details: { tool: 'archive_list', operationVersion: 'v1', clientId: 'client-a', outcome: 'complete', argumentsDigest: 'sha256:abc',
          approval: { path: 'user-confirmed', reviewId: 'review-1' } },
      });
    } finally {
      await engine.close();
    }
  });
});

class FakePostgres {
  readonly catalogs = new Map<string, ApplicationOperationCatalog>();
  readonly queries: string[] = [];

  async begin<T>(work: (transaction: FakePostgres) => Promise<T>): Promise<T> {
    return work(this);
  }

  async unsafe(
    query: string,
    parameters: readonly unknown[] = [],
  ): Promise<readonly Record<string, unknown>[]> {
    const normalized = query.replace(/\s+/gu, ' ').trim();
    this.queries.push(normalized);
    if (normalized.endsWith('LIMIT 0')) return [];
    if (
      normalized.startsWith(
        "SELECT revision, state, digest FROM archimancy_operation_catalogs WHERE application = $1 AND state IN ('active', 'draining') ORDER BY revision",
      )
    ) {
      return [...this.catalogs.values()]
        .filter((document) => document.state === 'active' || document.state === 'draining')
        .sort((left, right) => left.revision.localeCompare(right.revision))
        .map((document) => ({
          revision: document.revision,
          state: document.state,
          digest: document.digest,
        }));
    }
    if (
      normalized.startsWith(
        'SELECT document FROM archimancy_operation_catalogs WHERE application = $1 AND revision = $2',
      )
    ) {
      const revision = String(parameters[1] ?? '');
      const found = this.catalogs.get(revision);
      return found ? [{ document: found }] : [];
    }
    throw new Error(`Unexpected fake PostgreSQL query: ${normalized}`);
  }
}

function catalog(
  revision: string,
  state: ApplicationOperationCatalog['state'],
): ApplicationOperationCatalog {
  return {
    apiVersion: 'archimancy.operationCatalog/v1alpha1',
    application: 'research',
    revision,
    digest: `sha256:${revision}`,
    state,
    operations: [],
  };
}
