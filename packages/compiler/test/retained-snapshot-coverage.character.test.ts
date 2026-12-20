import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ApplicationPostgresMigrationPhase } from '@archimancy/archimancy/processor-runtime';
import { applicationOperationId } from '@archimancy/core';
import { PGlite } from '@electric-sql/pglite';
import { generateDrizzleJson, generateMigration } from 'drizzle-kit/api';
import { expect, it } from 'vitest';
import { emitGeneratedApplicationMigrationParticipant } from '../src/application-migrations/index.js';
import { applicationFrameworkMigrationReceiptSql, applicationMigrationHistorySql, applicationMigrationReceiptSql, frameworkMigrationSql, sha256 } from '../src/application-migrations/script.js';
import { applicationNativeOperationContracts } from '../src/application-native-operation-registration.js';
import { compileApplicationOperationCatalog } from '../src/application-operations/index.js';
import { discoverApplicationGraph } from '../src/pipeline/index.js';
import { snapshotFixtureSchema } from './fixtures/retained-snapshot-operations.js';

// Original one-operation guard RED is retained in the qualification receipt.
// This compiler promise does not execute SQL or certify the unlisted neighbor.
it('compiles the existing two-operation registry without implying unlisted foreign-scope source completion', async () => {
  const entrypoint = new URL('./fixtures/retained-snapshot-operations.ts', import.meta.url).pathname;
  const discovered = await discoverApplicationGraph(entrypoint, 'composition');
  if (!discovered.ok) throw new Error(discovered.error.message);
  const graph = discovered.value;
  const processor = graph.nodes.find(node => node.kind === 'streamProcessor' && node.operationBindings?.length === 2);
  if (processor?.kind !== 'streamProcessor' || !processor.operationBindings) throw new Error('Expected actual authored two-operation callable registration.');
  const catalog = compileApplicationOperationCatalog(graph);
  const registrations = applicationNativeOperationContracts(graph, processor, catalog);
  expect(registrations.map(value => value.model.name).sort()).toEqual(['Alpha', 'Beta']);
  for (const registration of registrations) {
    expect(catalog.operations.find(value => value.id === registration.operationId)?.authority)
      .toMatchObject({ classification: 'assigned', checks: ['execution'] });
  }
  const first = registrations.find(value => value.model.name === 'Alpha');
  if (!first) throw new Error('Expected actual Alpha registration.');
  const engine = new PGlite();
  const root = await mkdtemp(join(tmpdir(), 'archimancy-retained-snapshot-cardinality-'));
  try {
    const sourceSql = (await generateMigration(generateDrizzleJson({}), generateDrizzleJson(snapshotFixtureSchema()))).join('\n');
    const source = { key: '0000.sql', digest: sha256(`application\0${'0000.sql'}\0${sourceSql}`), sql: sourceSql };
    const framework = frameworkMigrationSql(graph.nodes.filter(node => node.kind === 'model'));
    const frameworkDigest = sha256(`framework\0${framework}`);
    await engine.transaction(async transaction => {
      await transaction.exec(applicationMigrationHistorySql());
      await transaction.exec(source.sql);
      await transaction.exec(applicationMigrationReceiptSql('actual-synthetic-preparation', source));
      await transaction.exec(framework);
      await transaction.exec(applicationFrameworkMigrationReceiptSql('actual-framework-preparation', frameworkDigest));
    });
    for (const [id, kind, scope] of [['alpha-one', 'alpha', 'workspace-one'], ['beta-one', 'beta', 'workspace-one'], ['unlisted-private', 'alpha', 'workspace-other']]) {
      await engine.query('INSERT INTO retained_snapshot_sources (id, kind, label, principal_scope, body, recorded_at) VALUES ($1,$2,$3,$4,$5,$6::timestamptz)',
        [id, kind, `label:${id}`, scope, `original:${id}`, '2026-09-28T12:00:00.123456Z']);
    }
    const observed = (await engine.query<{ id: string; source_json: string }>('SELECT id, to_jsonb(source_row)::text AS source_json FROM retained_snapshot_sources source_row ORDER BY id')).rows;
    expect(observed.map(row => row.id)).toEqual(['alpha-one', 'beta-one', 'unlisted-private']);
    const alpha = observed.find(row => row.id === 'alpha-one');
    if (!alpha) throw new Error('Expected actual synthetic source.');
    const phase: Omit<ApplicationPostgresMigrationPhase, 'moduleDigest'> = {
      schemaVersion: 'archimancy.postgresMigrationPhase/v1alpha1', application: graph.metadata.name,
      key: 'snapshot-cardinality-probe', lockScope: `${graph.metadata.name}:records`,
      providerNodeId: first.model.runtime.providerNodeId ?? first.model.runtime.clusterName ?? '',
      authorityName: first.model.runtime.authorityName ?? first.model.runtime.database,
      artifactDigest: sha256('diagnostic-unreleased-artifact'), mappingDigest: sha256('diagnostic-single-row-mapping'),
      frameworkDigest, preparationSources: [{ key: source.key, digest: source.digest }],
      operationId: applicationOperationId({ domain: 'models', owner: first.operation.model, operation: first.operation.name }), audience: 'snapshot-administration',
      source: { key: source.key, digest: source.digest, schema: 'public', table: 'retained_snapshot_sources', identityColumn: 'id',
        identity: alpha.id, rowDigestFormat: 'postgres-jsonb-text/v1', rowDigest: sha256(alpha.source_json) },
      fact: { eventId: 'alpha.retained.v1', idColumn: 'id', recordedAtColumn: 'recorded_at', bodyColumn: 'body', bodyFormat: 'text/v1', publicationDisposition: 'withheld/v1' },
    };
    try {
      const beta = registrations.find(value => value.model.name === 'Beta');
      const betaSource = observed.find(row => row.id === 'beta-one');
      if (!beta || !betaSource) throw new Error('Expected actual second operation/source.');
      const { sourcePath } = await emitGeneratedApplicationMigrationParticipant({ graph, database: processor.database,
        operationBindings: processor.operationBindings, coverage: {
          schemaVersion: 'archimancy.postgresMigrationCoverage/v1alpha1', key: 'snapshot-cardinality-probe',
          tables: [{ schema: 'public', table: 'retained_snapshot_sources', identityColumn: 'id' }],
          participants: [phase, { ...phase, key: 'snapshot-cardinality-beta',
            operationId: applicationOperationId({ domain: 'models', owner: beta.operation.model, operation: beta.operation.name }),
            source: { ...phase.source, identity: betaSource.id, rowDigest: sha256(betaSource.source_json) },
            fact: { ...phase.fact, eventId: 'beta.retained.v1', idColumn: 'id', recordedAtColumn: 'recorded_at',
              bodyColumn: 'body', bodyFormat: 'text/v1', publicationDisposition: 'withheld/v1' } }],
        }, outDir: root });
      const emitted = await readFile(sourcePath, 'utf8');
      expect(emitted).toContain('snapshot-cardinality-beta');
      expect(emitted).toContain('operations: functionNativeOperations');
      expect(emitted).not.toContain('coverageComplete');
    } finally {
      expect((await engine.query('SELECT id, to_jsonb(source_row)::text AS source_json FROM retained_snapshot_sources source_row ORDER BY id')).rows).toEqual(observed);
      for (const table of ['retained_snapshot_alpha', 'retained_snapshot_beta', 'archimancy_command_inbox', 'archimancy_command_results', 'archimancy_event_outbox']) {
        expect((await engine.query(`SELECT * FROM ${table}`)).rows).toEqual([]);
      }
      expect((await engine.query("SELECT * FROM archimancy_migration_history WHERE migration_kind IN ('native-fact', 'native-recovery', 'native-retirement')")).rows).toEqual([]);
    }
  } finally { await engine.close(); await rm(root, { recursive: true, force: true }); }
}, 60_000);
