// The job store, schedule state and schedule admission run on a client the
// caller injects and owns (G20), and never end it.
import { randomUUID } from 'node:crypto';
import { type } from '@archimancy/archimancy';
import postgres from 'postgres';
import { afterAll, describe, expect, test } from 'vitest';
import { createApplicationJobBinding } from '../../archimancy/src/application-finite-jobs.js';
import { createDurableApplicationJobRuntime } from '../../archimancy/src/application-job-durable-runtime.js';
import { inspectApplicationScheduleRuntimeConformance } from '../../testing/src/schedule-runtime-conformance.js';
import { createPostgresApplicationJobStore } from '../src/job-store.js';
import { createApplicationPostgresSqlFromNative } from '../src/native-sql.js';
import { applicationScheduleOccurrencePostgresSchemaStatements, executePostgresApplicationScheduleAdmission } from '../src/schedule-occurrence.js';
import { applicationScheduleStatePostgresSchemaStatements, createPostgresApplicationScheduleStateAuthority } from '../src/schedule-state.js';

const databaseUrl = process.env.ARCHIMANCY_JOB_POSTGRES_URL;
const live = databaseUrl ? describe : describe.skip;

live('PostgreSQL runtime stores on an injected client', () => {
  const applicationId = `injected-${randomUUID()}`;
  const native = postgres(databaseUrl ?? '', { max: 2, onnotice: () => {} });
  const sql = createApplicationPostgresSqlFromNative(native);

  afterAll(async () => {
    await native`DELETE FROM archimancy_public_stream_events WHERE envelope->'authority'->>'applicationId' = ${applicationId}`.catch(() => undefined);
    await native`DELETE FROM archimancy_job_runs WHERE application_id = ${applicationId}`.catch(() => undefined);
    await native`DELETE FROM archimancy_schedule_instances WHERE application_id = ${applicationId}`.catch(() => undefined);
    await native.end({ timeout: 5 });
  });

  test('the job store runs a job on the injected client and leaves it open', async () => {
    const store = createPostgresApplicationJobStore({ sql, applicationId, deploymentId: 'injected' });
    const runtime = createDurableApplicationJobRuntime({ store, pollIntervalMs: 10 });
    const job = createApplicationJobBinding({ id: 'injected.double.v1',
      contract: { input: type({ value: 'number' }), output: type({ doubled: 'number' }) }, options: {},
      handler: async (input: { value: number }) => ({ doubled: input.value * 2 }),
    }, runtime);
    await expect(job({ value: 4 })).resolves.toEqual({ doubled: 8 });
    await runtime.close();
    await store.close();
    expect(await native`SELECT count(*)::int AS runs FROM archimancy_job_runs WHERE application_id = ${applicationId}`).toEqual([{ runs: 1 }]);
  });

  test('schedule state and admission pass the provider-neutral schedule contract on the injected client and leave it open', async () => {
    for (const statement of [...applicationScheduleStatePostgresSchemaStatements, ...applicationScheduleOccurrencePostgresSchemaStatements]) await native.unsafe(statement);
    const environments: string[] = [];
    const report = await inspectApplicationScheduleRuntimeConformance({
      name: 'postgres-schedules-injected',
      createStateAuthority: (scope) => {
        environments.push(scope.environmentId);
        return createPostgresApplicationScheduleStateAuthority({ sql, ...scope });
      },
      occurrenceExecutor: (execution) => executePostgresApplicationScheduleAdmission({ sql, ...execution }),
    });
    await native`DELETE FROM archimancy_schedule_instances WHERE application_id = 'conformance-schedules' AND environment_id IN ${native(environments)}`;
    expect(report.ok, report.checks.filter(check => !check.passed).map(check => `${check.id}: ${check.message}`).join('\n')).toBe(true);
    expect(await native`SELECT 1 AS open`).toEqual([{ open: 1 }]);
  });
});
