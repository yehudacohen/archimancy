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
  runOutboxDismissUnrecoverable,
  validateOutboxDismissUnrecoverableOptions,
} from '../src/application-outbox-command.js';

describe('outbox dismiss-unrecoverable CLI validation', () => {
  it('fails closed on conflicting mode flags, blank filters/reason, invalid limits, and ambiguous DB targets', () => {
    const env = {};
    expect(() =>
      validateOutboxDismissUnrecoverableOptions(
        { databaseUrl: 'postgres://local/db', dryRun: true, apply: true },
        env,
      ),
    ).toThrow(/at most one of --dry-run or --apply/u);
    expect(() =>
      validateOutboxDismissUnrecoverableOptions(
        { databaseUrl: 'postgres://local/db', reasonContains: '  ' },
        env,
      ),
    ).toThrow(/--reason-contains/u);
    expect(() =>
      validateOutboxDismissUnrecoverableOptions(
        { databaseUrl: 'postgres://local/db', partitionKey: '  ' },
        env,
      ),
    ).toThrow(/--partition-key/u);
    expect(() =>
      validateOutboxDismissUnrecoverableOptions(
        { databaseUrl: 'postgres://local/db', reason: '   ' },
        env,
      ),
    ).toThrow(/--reason/u);
    for (const badLimit of ['0', '-1', '10001', 'abc', '1.5']) {
      expect(() =>
        validateOutboxDismissUnrecoverableOptions(
          { databaseUrl: 'postgres://local/db', limit: badLimit },
          env,
        ),
        badLimit,
      ).toThrow(/Invalid --limit/u);
    }
    expect(() =>
      validateOutboxDismissUnrecoverableOptions(
        { databaseUrl: 'postgres://local/db', context: 'prod', namespace: 'app' },
        env,
      ),
    ).toThrow(/Ambiguous database target/u);
    expect(() =>
      validateOutboxDismissUnrecoverableOptions(
        { context: 'prod', namespace: 'app' },
        { DATABASE_URL: 'postgres://env/db' },
      ),
    ).toThrow(/DATABASE_URL in the environment/u);
    expect(() =>
      validateOutboxDismissUnrecoverableOptions({ context: 'prod' }, env),
    ).toThrow(/Missing --namespace/u);
    expect(() =>
      validateOutboxDismissUnrecoverableOptions({}, env),
    ).toThrow(/Missing database connection/u);
    expect(() =>
      validateOutboxDismissUnrecoverableOptions(
        { databaseUrl: 'postgres://local/db', clusterNamespace: 'db-shared' },
        env,
      ),
    ).toThrow(/--cluster-namespace requires --context/u);
    expect(() =>
      validateOutboxDismissUnrecoverableOptions(
        { databaseUrl: 'postgres://local/db', databaseSecret: 'custom-app' },
        env,
      ),
    ).toThrow(/--database-secret requires --context/u);
    expect(() =>
      validateOutboxDismissUnrecoverableOptions(
        { databaseUrl: 'postgres://local/db', secretKey: 'uri' },
        env,
      ),
    ).toThrow(/--secret-key requires --context/u);
    expect(() =>
      validateOutboxDismissUnrecoverableOptions(
        { databaseUrl: 'postgres://local/db', includeHeldOrphans: true, reasonContains: 'missing' },
        env,
      ),
    ).toThrow(/cannot be combined with --reason-contains/u);
    expect(
      validateOutboxDismissUnrecoverableOptions(
        { databaseUrl: 'postgres://local/db', includeHeldOrphans: true },
        env,
      ).includeHeldOrphans,
    ).toBe(true);
  });
});

describe('outbox dismiss-unrecoverable CLI execution', () => {
  afterEach(async () => {
    await activeEngine?.close();
    activeEngine = undefined;
  });

  it('defaults to dry-run, applies bounded dismissal with JSON and text summaries, and fails closed without stream table', async () => {
    activeEngine = new PGlite();
    await activeEngine.exec(`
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
      CREATE TABLE archimancy_public_stream_events (
        id text NOT NULL PRIMARY KEY,
        envelope jsonb NOT NULL,
        payload jsonb NOT NULL,
        recorded_at timestamptz NOT NULL DEFAULT now()
      );
      INSERT INTO archimancy_public_stream_events (id, envelope, payload, recorded_at)
      VALUES ('evt-live-stream', '{"id":"evt-live-stream"}'::jsonb, '{}'::jsonb, '2026-01-01T00:00:00.000Z');
      INSERT INTO archimancy_event_outbox
        (id, sequence, scope, contract_name, contract_version, partition_key, envelope, payload, created_at, refusal)
      VALUES
        ('evt-unrec', 1, 's1', 'item.changed', '1', 'p1', NULL, NULL, '2026-01-01T00:00:00.000Z',
         '{"code":"archimancy-eventlog-outbox-missing-stream-row","message":"missing stream row"}'::jsonb),
        ('evt-live-stream', 2, 's2', 'item.changed', '1', 'p2', NULL, NULL, '2026-01-01T00:01:00.000Z',
         '{"code":"archimancy-eventlog-message-refused","message":"actor.not_found"}'::jsonb);
    `);

    const lines: string[] = [];
    const io = { cwd: process.cwd(), stdout: (message: string) => lines.push(message) };

    await runOutboxDismissUnrecoverable(
      { databaseUrl: 'postgres://local/test', json: true },
      io,
    );
    expect(JSON.parse(lines[0] ?? '{}')).toMatchObject({
      mode: 'dry-run',
      dryRun: true,
      candidateCount: 1,
      dismissedCount: 0,
      skippedRecoverable: 1,
      dismissedIds: [],
    });

    await runOutboxDismissUnrecoverable(
      { databaseUrl: 'postgres://local/test', apply: true, reason: 'compacted row', json: true },
      io,
    );
    expect(JSON.parse(lines[1] ?? '{}')).toMatchObject({
      mode: 'apply',
      dryRun: false,
      candidateCount: 1,
      dismissedCount: 1,
      remaining: 0,
      skippedRecoverable: 1,
      dismissedIds: ['evt-unrec'],
      dismissedByPartition: { p1: 1 },
    });

    await runOutboxDismissUnrecoverable(
      { databaseUrl: 'postgres://local/test' },
      io,
    );
    expect(lines[2]).toContain('Dry run: 0 unrecoverable event outbox row(s) matched (0 mutated).');
    expect(lines[2]).toContain('skipped recoverable refused rows: 1');

    // Dropping the stream table makes the command fail closed.
    await activeEngine.exec('DROP TABLE archimancy_public_stream_events');
    await expect(
      runOutboxDismissUnrecoverable({ databaseUrl: 'postgres://local/test', apply: true }, io),
    ).rejects.toThrow(/archimancy_public_stream_events does not exist/u);
  });

  it('supports opt-in --include-held-orphans end-to-end while protecting live held rows', async () => {
    activeEngine = new PGlite();
    await activeEngine.exec(`
      CREATE TABLE archimancy_public_stream_events (
        id text NOT NULL PRIMARY KEY,
        envelope jsonb NOT NULL,
        payload jsonb NOT NULL,
        recorded_at timestamptz NOT NULL DEFAULT now()
      );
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
      INSERT INTO archimancy_public_stream_events (id, envelope, payload)
      VALUES ('evt-held-live', '{"id":"evt-held-live"}'::jsonb, '{}'::jsonb);
      INSERT INTO archimancy_event_outbox
        (id, sequence, scope, contract_name, contract_version, partition_key, envelope, payload, created_at, refusal)
      VALUES
        ('evt-held-orphan', 1, 's1', 'item.changed', '1', 'p1', NULL, NULL, '2026-01-01T00:00:00.000Z', NULL),
        ('evt-held-inline', 2, 's2', 'item.changed', '1', 'p1', '{"id":"evt-held-inline"}'::jsonb, '{}'::jsonb, '2026-01-01T00:01:00.000Z', NULL),
        ('evt-held-live', 3, 's3', 'item.changed', '1', 'p1', NULL, NULL, '2026-01-01T00:02:00.000Z', NULL);
    `);

    const lines: string[] = [];
    const io = { cwd: process.cwd(), stdout: (message: string) => lines.push(message) };
    await runOutboxDismissUnrecoverable(
      { databaseUrl: 'postgres://local/test', includeHeldOrphans: true, apply: true, json: true },
      io,
    );
    expect(JSON.parse(lines[0] ?? '{}')).toMatchObject({
      mode: 'apply',
      candidateCount: 1,
      dismissedCount: 1,
      skippedRecoverable: 2,
      dismissedIds: ['evt-held-orphan'],
    });
  });
});
