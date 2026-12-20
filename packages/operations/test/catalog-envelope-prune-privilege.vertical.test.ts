// Catalog preparation's envelope repair joins command admissions and results. A query-only workload's role holds
// neither table (framework table grants per workload, 0al), so its preparation must skip the repair instead of
// failing; a role that can read them still repairs. Real PostgreSQL (PGlite), roles without BYPASSRLS.
import { PGlite } from '@electric-sql/pglite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ApplicationOperationCatalog } from '@archimancy/core';
import {
  type ApplicationAuthorityPostgresSql,
  type ApplicationAuthorityPostgresTransaction,
  PostgresApplicationOperationCatalogRepository,
  createApplicationOperationAuthorityRuntime,
  prepareApplicationAuthorityPostgres,
  prepareApplicationOperationalObservationPostgres,
} from '../src/index.js';

const application = 'neutral-app';
let database: PGlite;

function adapter(client: Pick<PGlite, 'query'>): ApplicationAuthorityPostgresTransaction {
  return { async unsafe(query, parameters = []) { return (await client.query<Record<string, unknown>>(query, [...parameters])).rows; } };
}
function sql(): ApplicationAuthorityPostgresSql {
  return { ...adapter(database), begin: work => database.transaction(transaction => work(adapter(transaction))) };
}

beforeEach(async () => {
  database = new PGlite();
  await prepareApplicationAuthorityPostgres(sql());
  await database.exec(`
    CREATE TABLE archimancy_command_admissions (scope text PRIMARY KEY, command text NOT NULL, binding_id text NOT NULL, command_id text NOT NULL,
      authorization_receipt jsonb NOT NULL, admitted_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE archimancy_command_results (scope text PRIMARY KEY, output jsonb, error jsonb, model_revision text NOT NULL,
      completed_at timestamptz NOT NULL DEFAULT now());
    INSERT INTO archimancy_operation_catalog_references (application, revision, kind, reference_id, operation_ids)
      VALUES ('${application}', 'r1', 'envelope', 'command-1', '[]'::jsonb);
    INSERT INTO archimancy_command_admissions (scope, command, binding_id, command_id, authorization_receipt)
      VALUES ('scope-1', 'neutral.update', 'binding-1', 'command-1', '{"application": "${application}", "operationId": "neutral-operation"}'::jsonb);
    INSERT INTO archimancy_command_results (scope, output, model_revision) VALUES ('scope-1', '{"private": true}'::jsonb, 'revision-1');
    CREATE ROLE query_gateway NOLOGIN NOBYPASSRLS;
    CREATE ROLE command_processor NOLOGIN NOBYPASSRLS;
    GRANT SELECT, INSERT, UPDATE, DELETE ON archimancy_operation_catalog_references, archimancy_authority_records TO query_gateway, command_processor;
    GRANT SELECT ON archimancy_command_admissions, archimancy_command_results TO command_processor;`);
});
afterEach(async () => { await database.close(); });

describe('catalog envelope repair under per-workload roles', () => {
  it('skips the repair for a role that cannot read command admissions and results, and repairs for one that can', async () => {
    const repository = new PostgresApplicationOperationCatalogRepository(sql());
    const references = () => database.query<{ reference_id: string }>('SELECT reference_id FROM archimancy_operation_catalog_references')
      .then(result => result.rows.map(row => row.reference_id));
    await database.exec('SET ROLE query_gateway');
    await expect(database.query('SELECT output FROM archimancy_command_results')).rejects.toThrow(/permission denied/u);
    expect(await repository.pruneTerminalCommandEnvelopeReferences(application, 'r1')).toEqual([]);
    await database.exec('RESET ROLE');
    expect(await references()).toEqual(['command-1']);
    await database.exec('SET ROLE command_processor');
    expect(await repository.pruneTerminalCommandEnvelopeReferences(application, 'r1')).toEqual(['command-1']);
    await database.exec('RESET ROLE');
    expect(await references()).toEqual([]);
  });

  it('prunes orphaned and expired envelope references while preserving live in-flight admissions and unblocks catalog activation', async () => {
    const repository = new PostgresApplicationOperationCatalogRepository(sql());
    await database.query(
      `INSERT INTO archimancy_operation_catalog_references (application, revision, kind, reference_id, operation_ids)
       VALUES ($1, 'r1', 'envelope', 'task:orphaned-0001', '["archimancy://models/Widget/operations/update"]'::jsonb),
              ($1, 'r1', 'envelope', 'task:expired-0002', '["archimancy://models/Widget/operations/update"]'::jsonb),
              ($1, 'r1', 'envelope', 'task:expired-deadline-0003', '["archimancy://models/Widget/operations/update"]'::jsonb),
              ($1, 'r1', 'envelope', 'task:inflight-0004', '["archimancy://models/Widget/operations/update"]'::jsonb)`,
      [application],
    );
    await database.query(
      `INSERT INTO archimancy_command_admissions (scope, command, binding_id, command_id, authorization_receipt)
       VALUES ('scope-expired', 'neutral.update', 'binding-1', 'task:expired-0002', $1::jsonb),
              ('scope-deadline', 'neutral.update', 'binding-1', 'task:expired-deadline-0003', $2::jsonb),
              ('scope-inflight', 'neutral.update', 'binding-1', 'task:inflight-0004', $3::jsonb)`,
      [
        JSON.stringify({
          application,
          operationId: 'archimancy://models/Widget/operations/update',
          expiresAt: '2020-01-01T00:00:00.000Z',
        }),
        JSON.stringify({
          application,
          operationId: 'archimancy://models/Widget/operations/update',
          principal: { deadline: '2020-01-01T00:00:00.000Z' },
        }),
        JSON.stringify({
          application,
          operationId: 'archimancy://models/Widget/operations/update',
          expiresAt: '2099-01-01T00:00:00.000Z',
        }),
      ],
    );

    const pruned = await repository.pruneTerminalCommandEnvelopeReferences(application, 'r1');
    expect([...pruned].sort()).toEqual([
      'command-1',
      'task:expired-0002',
      'task:expired-deadline-0003',
      'task:orphaned-0001',
    ]);

    const remaining = await database.query<{ reference_id: string }>(
      'SELECT reference_id FROM archimancy_operation_catalog_references ORDER BY reference_id',
    );
    expect(remaining.rows.map(row => row.reference_id)).toEqual(['task:inflight-0004']);

    // Now simulate a startup catalog transition where only an orphaned task:* envelope reference remains on r1.
    await database.query('DELETE FROM archimancy_operation_catalog_references');
    await database.query('DELETE FROM archimancy_command_admissions');
    await database.query('DELETE FROM archimancy_command_results');
    await sql().begin(transaction => prepareApplicationOperationalObservationPostgres(transaction));

    const makeCatalog = (revision: string, outputType: 'string' | 'number', predecessor?: string): ApplicationOperationCatalog => ({
      apiVersion: 'archimancy.operationCatalog/v1alpha1',
      application,
      revision,
      digest: `sha256:${revision}`,
      state: 'proposed',
      ...(predecessor ? { predecessor } : {}),
      operations: [{
        apiVersion: 'archimancy.operation/v1alpha1',
        id: 'archimancy://models/Widget/operations/update',
        version: '1',
        name: 'update',
        kind: 'model.update',
        input: { digest: 'sha256:in', schema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'], additionalProperties: false } },
        output: {
          digest: `sha256:out-${outputType}`,
          schema: { type: 'object', properties: { id: { type: 'string' }, value: { type: outputType } }, required: ['id', 'value'], additionalProperties: false },
        },
        errors: {},
        authority: { classification: 'assigned', grantable: true, delegable: false, checks: ['execution', 'pre-commit'], defaultScope: { kind: 'all' } },
        transports: [],
        placement: { nodeId: 'command-handler.widget-update', runtime: 'command-processor' },
      }],
    });

    const r1Runtime = createApplicationOperationAuthorityRuntime({
      sql: sql(),
      application,
      catalog: makeCatalog('r1', 'string'),
      schemaMode: 'verify',
    });
    await r1Runtime.prepare();

    // Seed an orphaned task:* envelope reference with no backing command admission.
    await database.query(
      `INSERT INTO archimancy_operation_catalog_references (application, revision, kind, reference_id, operation_ids)
       VALUES ($1, 'r1', 'envelope', 'task:00000000000000000000000000000001', '["archimancy://models/Widget/operations/update"]'::jsonb)`,
      [application],
    );

    const r2Runtime = createApplicationOperationAuthorityRuntime({
      sql: sql(),
      application,
      catalog: makeCatalog('r2', 'number', 'r1'),
      schemaMode: 'verify',
    });
    const activated = await r2Runtime.prepare();
    expect(activated.revision).toBe('r2');
    expect(activated.state).toBe('active');
  });
});
