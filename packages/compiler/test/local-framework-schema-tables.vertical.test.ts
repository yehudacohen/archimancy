import { applicationPostgresFeedTables, applicationPostgresFrameworkTables, applicationPostgresJobTables, applicationPostgresQueryBatchTables, applicationPostgresRuntimeSecretTables, applicationPostgresSagaTables, applicationPostgresScheduleTables,
  applicationPostgresStreamProcessorTables } from '@archimancy/deployment-contract';
import { expect, it } from 'vitest';
import { localApplicationFrameworkPostgresSchema } from '../src/local-framework-schema.js';

it('lists exactly the tables the framework schema creates, for per-workload grants', () => {
  const created = [...new Set([...localApplicationFrameworkPostgresSchema().matchAll(/\bCREATE TABLE IF NOT EXISTS\s+([a-z][a-z0-9_]*)\s*\(/giu)]
    .flatMap(match => match[1] ? [match[1]] : []))].sort();
  expect([...applicationPostgresFrameworkTables, ...applicationPostgresRuntimeSecretTables, ...applicationPostgresScheduleTables,
    ...applicationPostgresStreamProcessorTables, ...applicationPostgresFeedTables, ...applicationPostgresSagaTables,
    ...applicationPostgresJobTables, ...applicationPostgresQueryBatchTables].sort()).toEqual(created);
});

it('creates the feed tables keyed by feed, generation and item key', () => {
  const schema = localApplicationFrameworkPostgresSchema();
  const table = (name: string) => new RegExp(`CREATE TABLE IF NOT EXISTS ${name} \\(([^;]*)\\);`, 'u').exec(schema)?.[1] ?? '';
  expect(table('archimancy_feed_cursors')).toMatch(/feed text PRIMARY KEY/u);
  expect(table('archimancy_feed_cursors')).toMatch(/phase text NOT NULL CHECK \(phase IN \('polling', 'resyncing'\)\)/u);
  expect(table('archimancy_feed_generations')).toMatch(/PRIMARY KEY \(feed, generation\)/u);
  expect(table('archimancy_feed_handled')).toMatch(/PRIMARY KEY \(feed, generation, key\)/u);
  expect(schema).toContain('CREATE INDEX IF NOT EXISTS archimancy_feed_handled_retention ON archimancy_feed_handled (feed, generation, handled_at);');
});

it('creates the journalled HTTP effect attempts table with single-pending and single-completed uniqueness', () => {
  const schema = localApplicationFrameworkPostgresSchema();
  const table = new RegExp('CREATE TABLE IF NOT EXISTS archimancy_http_effect_attempts \\(([^;]*)\\);', 'u').exec(schema)?.[1] ?? '';
  expect(table).toMatch(/attempt_id text PRIMARY KEY/u);
  expect(table).toMatch(/request_digest text NOT NULL/u);
  expect(table).toMatch(/response_body bytea/u);
  expect(table).toMatch(/tls_peer jsonb/u);
  expect(table).toMatch(/UNIQUE \(scope, idempotency_key, attempt_number\)/u);
  expect(table).toMatch(/status text NOT NULL CHECK \(status IN \('pending', 'completed', 'failed', 'indeterminate'\)\)/u);
  expect(schema).toContain("CREATE UNIQUE INDEX IF NOT EXISTS archimancy_http_effect_attempts_single_pending ON archimancy_http_effect_attempts (scope, idempotency_key) WHERE status = 'pending';");
  expect(schema).toContain("CREATE UNIQUE INDEX IF NOT EXISTS archimancy_http_effect_attempts_single_completed ON archimancy_http_effect_attempts (scope, idempotency_key) WHERE status = 'completed';");
  expect(schema).toContain("CREATE UNIQUE INDEX IF NOT EXISTS archimancy_http_effect_attempts_single_indeterminate ON archimancy_http_effect_attempts (scope, idempotency_key) WHERE status = 'indeterminate';");
});

it('creates the provider-neutral durable workflow schedule table with active contract index', () => {
  const schema = localApplicationFrameworkPostgresSchema();
  const table = new RegExp('CREATE TABLE IF NOT EXISTS archimancy_workflow_schedules \\(([^;]*)\\);', 'u').exec(schema)?.[1] ?? '';
  expect(table).toMatch(/application_id text NOT NULL/u);
  expect(table).toMatch(/contract text NOT NULL/u);
  expect(table).toMatch(/schedule_id text NOT NULL/u);
  expect(table).toMatch(/fencing_revision bigint/u);
  expect(table).toMatch(/enabled boolean NOT NULL/u);
  expect(table).toMatch(/PRIMARY KEY \(application_id, contract, schedule_id\)/u);
  expect(schema).toContain('CREATE INDEX IF NOT EXISTS archimancy_workflow_schedules_active ON archimancy_workflow_schedules (application_id, contract) WHERE enabled = true;');
});
