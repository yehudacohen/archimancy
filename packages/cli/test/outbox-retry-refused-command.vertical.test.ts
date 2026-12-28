import { PGlite } from '@electric-sql/pglite';
import { afterEach, describe, expect, it, vi } from 'vitest';

let activeEngine: PGlite | undefined;

vi.mock('postgres', () => ({
  default: () => {
    const engine = activeEngine;
    if (!engine) throw new Error('Expected active PGlite test database.');
    return {
      unsafe: async (query: string, parameters: readonly unknown[] = []) =>
        (await engine.query<Record<string, unknown>>(query, [...parameters])).rows,
      begin: async (callback: (tx: { unsafe: (query: string, parameters?: readonly unknown[]) => Promise<readonly Record<string, unknown>[]>; json: (value: unknown) => unknown }) => Promise<unknown>) =>
        engine.transaction(async (tx) =>
          callback({
            unsafe: async (query: string, parameters: readonly unknown[] = []) =>
              (await tx.query<Record<string, unknown>>(query, [...parameters])).rows,
            json: (value: unknown) => value,
          })),
      end: async () => {},
    };
  },
}));

import {
  runOutboxRetryRefused,
  validateOutboxRetryRefusedOptions,
} from '../src/application-outbox-command.js';

describe('outbox retry-refused CLI validation', () => {
  it('fails closed on missing filters, conflicting mode flags, invalid limits, and ambiguous DB targets', () => {
    const env = {};
    expect(() =>
      validateOutboxRetryRefusedOptions({ databaseUrl: 'postgres://local/db' }, env),
    ).toThrow(/--transient-only/u);
    expect(() =>
      validateOutboxRetryRefusedOptions(
        { databaseUrl: 'postgres://local/db', transientOnly: true, dryRun: true, apply: true },
        env,
      ),
    ).toThrow(/at most one of --dry-run or --apply/u);
    expect(() =>
      validateOutboxRetryRefusedOptions(
        { databaseUrl: 'postgres://local/db', reasonContains: '  ' },
        env,
      ),
    ).toThrow(/--reason-contains/u);
    expect(() =>
      validateOutboxRetryRefusedOptions(
        { databaseUrl: 'postgres://local/db', transientOnly: true, partitionKey: '  ' },
        env,
      ),
    ).toThrow(/--partition-key/u);
    for (const badLimit of ['0', '-1', '10001', 'abc', '1.5']) {
      expect(() =>
        validateOutboxRetryRefusedOptions(
          { databaseUrl: 'postgres://local/db', transientOnly: true, limit: badLimit },
          env,
        ),
        badLimit,
      ).toThrow(/Invalid --limit/u);
    }
    expect(() =>
      validateOutboxRetryRefusedOptions(
        { databaseUrl: 'postgres://local/db', context: 'prod', namespace: 'app', transientOnly: true },
        env,
      ),
    ).toThrow(/Ambiguous database target/u);
    expect(() =>
      validateOutboxRetryRefusedOptions(
        { context: 'prod', namespace: 'app', transientOnly: true },
        { DATABASE_URL: 'postgres://env/db' },
      ),
    ).toThrow(/DATABASE_URL in the environment/u);
    expect(() =>
      validateOutboxRetryRefusedOptions(
        { context: 'prod', transientOnly: true },
        env,
      ),
    ).toThrow(/Missing --namespace/u);
    expect(() =>
      validateOutboxRetryRefusedOptions({ transientOnly: true }, env),
    ).toThrow(/Missing database connection/u);
    expect(() =>
      validateOutboxRetryRefusedOptions(
        { databaseUrl: 'postgres://local/db', clusterNamespace: 'db-shared', transientOnly: true },
        env,
      ),
    ).toThrow(/--cluster-namespace requires --context/u);
    expect(() =>
      validateOutboxRetryRefusedOptions(
        { databaseUrl: 'postgres://local/db', databaseSecret: 'custom-app', transientOnly: true },
        env,
      ),
    ).toThrow(/--database-secret requires --context/u);
    expect(() =>
      validateOutboxRetryRefusedOptions(
        { databaseUrl: 'postgres://local/db', secretKey: 'uri', transientOnly: true },
        env,
      ),
    ).toThrow(/--secret-key requires --context/u);
  });
});

describe('outbox retry-refused CLI execution', () => {
  afterEach(async () => {
    await activeEngine?.close();
    activeEngine = undefined;
  });

  it('prints structured JSON for dry-run and apply runs against PostgreSQL', async () => {
    const engine = new PGlite();
    activeEngine = engine;
    await engine.exec(`
      CREATE TABLE archimancy_event_outbox (
        id text NOT NULL,
        sequence bigint NOT NULL,
        scope text NOT NULL,
        contract_name text NOT NULL,
        contract_version text NOT NULL,
        partition_key text NOT NULL,
        envelope jsonb,
        payload jsonb,
        published_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(),
        refusal jsonb,
        PRIMARY KEY (id, created_at)
      );
      INSERT INTO archimancy_event_outbox
        (id, sequence, scope, contract_name, contract_version, partition_key, envelope, payload, created_at, refusal)
      VALUES
        ('evt-t1', 1, 's1', 'item.updated', '1', 'p1', '{}'::jsonb, '{}'::jsonb, '2026-12-27T01:00:00.000Z',
         '{"code":"archimancy-eventlog-message-refused","message":"archimancy-eventlog-message-refused: Rivet refused the publication with namespace.not_found"}'::jsonb),
        ('evt-missing-1', 2, 's2', 'item.updated', '1', 'p-missing', NULL, NULL, '2026-12-27T01:00:30.000Z',
         '{"code":"archimancy-eventlog-message-refused","message":"archimancy-eventlog-message-refused: Rivet refused the publication with namespace.not_found"}'::jsonb),
        ('evt-p1', 3, 's3', 'item.updated', '1', 'p2', '{}'::jsonb, '{}'::jsonb, '2026-12-27T01:01:00.000Z',
         '{"code":"archimancy-eventlog-message-refused","message":"archimancy-eventlog-message-refused: message.incoming_too_long"}'::jsonb);
    `);

    const lines: string[] = [];
    const io = { cwd: process.cwd(), stdout: (message: string) => { lines.push(message); } };

    await runOutboxRetryRefused(
      { databaseUrl: 'postgres://unused.local/app', transientOnly: true, json: true },
      io,
    );
    const dryJson: unknown = JSON.parse(lines[0] ?? '{}');
    expect(dryJson).toMatchObject({
      mode: 'dry-run',
      matched: 1,
      requeued: 0,
      remaining: 1,
      unrecoverableMissingStreamRow: 1,
      distinctPartitions: 1,
      blockedDownstream: 0,
    });

    await runOutboxRetryRefused(
      { databaseUrl: 'postgres://unused.local/app', transientOnly: true, apply: true, limit: '10', json: true },
      io,
    );
    const applyJson: unknown = JSON.parse(lines[1] ?? '{}');
    expect(applyJson).toMatchObject({
      mode: 'apply',
      matched: 1,
      requeued: 1,
      remaining: 0,
      unrecoverableMissingStreamRow: 1,
      requeuedIds: ['evt-t1'],
    });

    await runOutboxRetryRefused(
      { databaseUrl: 'postgres://unused.local/app', transientOnly: true },
      io,
    );
    expect(lines[2]).toContain('Skipped 1 unrecoverable missing-stream-row entry(ies)');
  });
});
