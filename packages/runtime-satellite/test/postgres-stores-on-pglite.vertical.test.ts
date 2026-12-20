// G20 (design 8.1): the PostgreSQL job store, schedule state and schedule
// admission take an injected `sql`, so they run on the satellite's one
// embedded database instead of opening a client from a URL.

import { createDurableApplicationJobRuntime } from '@archimancy/archimancy/job-runtime-durable';
import { createPostgresApplicationJobStore } from '@archimancy/runtime-postgres/job-store';
import { applicationScheduleOccurrencePostgresSchemaStatements, executePostgresApplicationScheduleAdmission } from '@archimancy/runtime-postgres/schedule-occurrence';
import { applicationScheduleStatePostgresSchemaStatements, createPostgresApplicationScheduleStateAuthority } from '@archimancy/runtime-postgres/schedule-state';
import { afterEach, describe, expect, test } from 'vitest';
import { inspectApplicationJobRuntimeConformance } from '../../testing/src/job-runtime-conformance.js';
import { inspectApplicationScheduleRuntimeConformance } from '../../testing/src/schedule-runtime-conformance.js';
import { openPgliteSatelliteStore } from '../src/pglite-store.js';
import type { SatelliteRelationalStore } from '../src/store.js';

/** Each test opens embedded PGlite stores, which start slowly on a loaded machine. */
const pgliteTimeout = { timeout: 30_000 };

const stores: SatelliteRelationalStore[] = [];
afterEach(async () => { for (const store of stores.splice(0)) await store.close(); });

async function embedded(): Promise<SatelliteRelationalStore> {
  const store = await openPgliteSatelliteStore({ migrations: [
    { kind: 'framework', key: 'schedules', digest: 'sha256:schedules', sql: [...applicationScheduleStatePostgresSchemaStatements, ...applicationScheduleOccurrencePostgresSchemaStatements].join(';\n') },
  ] });
  stores.push(store);
  return store;
}

describe('PostgreSQL runtime stores on an injected embedded client', pgliteTimeout, () => {
  test('the job store passes the provider-neutral JobRuntime contract and leaves the client open', async () => {
    const { sql } = await embedded();
    const closers: { close(): Promise<void> }[] = [];
    let sequence = 0;
    const report = await inspectApplicationJobRuntimeConformance({
      name: 'postgres-job-store-on-pglite',
      createRuntime({ maximumConcurrency }) {
        sequence += 1;
        const store = createPostgresApplicationJobStore({ sql, applicationId: 'neutral-jobs', deploymentId: `contract-${sequence}` });
        const runtime = createDurableApplicationJobRuntime({ store, maximumConcurrency, leaseSeconds: 1, pollIntervalMs: 10 });
        closers.push(runtime, store);
        return runtime;
      },
    });
    for (const closer of closers) await closer.close();
    expect(report.ok, report.checks.filter(check => !check.passed).map(check => `${check.id}: ${check.message}`).join('\n')).toBe(true);
    // Closing every store left the caller's client usable.
    expect(await sql.unsafe('SELECT count(*)::int AS runs FROM archimancy_job_runs', [])).toEqual([{ runs: expect.any(Number) }]);
    expect(() => createPostgresApplicationJobStore({ sql, databaseUrl: 'postgres://ignored', applicationId: 'a', deploymentId: 'd' })).toThrow('not both');
  });

  test('schedule state and occurrence admission pass the provider-neutral schedule contract and leave the client open', async () => {
    const { sql } = await embedded();
    const report = await inspectApplicationScheduleRuntimeConformance({
      name: 'postgres-schedules-on-pglite',
      createStateAuthority: (scope) => createPostgresApplicationScheduleStateAuthority({ sql, ...scope }),
      occurrenceExecutor: (execution) => executePostgresApplicationScheduleAdmission({ sql, ...execution }),
    });
    expect(report.checks.map(({ id }) => id)).toContain('failed-attempt-retries-then-terminal');
    expect(report.ok, report.checks.filter(check => !check.passed).map(check => `${check.id}: ${check.message}`).join('\n')).toBe(true);
    // Neither the authorities nor admission ended the caller's client.
    expect(await sql.unsafe('SELECT count(*)::int AS occurrences FROM archimancy_schedule_occurrences', [])).toEqual([{ occurrences: 4 }]);
  });
});
