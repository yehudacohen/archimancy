import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
import { workspaceScratchRoot } from '../../../test-support/workspace-scratch.js';
import { emitGeneratedApplicationJobs } from '../src/application-jobs/index.js';
import { emitGeneratedApplicationLakehousePublishers } from '../src/application-lakehouse-publishers/index.js';
import { discoverApplicationGraphWithExports } from '../src/pipeline/index.js';
import { assertLocalRuntimeEntrypoint } from '../src/pipeline/local-runtime-entrypoint-validation.js';
import { installNativeFixture, nativeFixtureName, nativeFixtureValue } from './fixtures/native-package.js';

const exec = promisify(execFile);

const emitters = [
  {
    kind: 'job controller',
    application: `
import { app, Database, JobRuntime, TransactionalDatabase, type } from '@archimancy/archimancy';
const application = app('neutral-native-jobs');
const database = Database.postgres.local();
const provider = application.provide(TransactionalDatabase, database);
application.database.bind('jobs', { provider, schema: {} });
const jobs = JobRuntime.local({ persistence: 'application-database' });
application.provide(JobRuntime, jobs);
// Local keeps job runs in the application database, so the profile binds it.
application.profile('local', profile => {
  profile.provide(TransactionalDatabase, database);
  profile.provide(JobRuntime, jobs);
});
export const Run = application.job('neutral.run.v1', { input: type({}), output: type({ value: 'string' }) }, {},
  async () => ({ value }));
`,
    async emit(options: Parameters<typeof emitGeneratedApplicationJobs>[0]) {
      const [artifact] = await emitGeneratedApplicationJobs(options);
      if (!artifact) throw new Error('Missing generated job controller');
      return { source: artifact.sourcePath, digest: artifact.digest };
    },
    startup: 'Missing required environment variable ARCHIMANCY_JOB_DATABASE_URL',
  },
  {
    kind: 'lakehouse publisher',
    application: `
import { app, EventLog, event, Lakehouse, LakehouseDataset, LakehouseQuery, type } from '@archimancy/archimancy';
const application = app('neutral-native-lakehouse');
const History = LakehouseDataset.named('history');
const Queries = LakehouseQuery.named('history');
const dataset = Lakehouse.duckdbDataset({ root: './history', cursorSecretEnvironment: 'NEUTRAL_HISTORY_CURSOR_SECRET',
  maximumObjectsPerSnapshot: 7, retainedSnapshots: 3 });
const queries = Lakehouse.duckdbQueries({ maximumRows: 100 });
const events = EventLog.jetStream({ name: 'neutral-events', namespace: 'neutral' });
application.provide(History, dataset);
application.provide(Queries, queries);
application.provide(EventLog, events);
application.profile('local', profile => {
  profile.provide(History, dataset);
  profile.provide(Queries, queries);
  profile.provide(EventLog, events);
});
const Changed = event('neutral.history-changed.v1', { payload: type({ id: 'string' }) });
export const Publication = Changed.publish(History, type({ id: 'string', value: 'string' }),
  (row, output) => output.append({ id: row.id, value }));
`,
    async emit(options: Parameters<typeof emitGeneratedApplicationLakehousePublishers>[0]) {
      const [artifact] = await emitGeneratedApplicationLakehousePublishers(options);
      if (!artifact) throw new Error('Missing generated lakehouse publisher');
      return { source: artifact.localSourcePath, digest: artifact.localDigest };
    },
    startup: 'Missing required environment variable',
  },
];

it.each(emitters)('loads the platform payload when starting the emitted Local $kind', async fixture => {
  const application = await mkdtemp(join(await workspaceScratchRoot(), 'neutral-local-native-'));
  const entrypoint = join(application, 'application.ts');
  try {
    await installNativeFixture(application);
    await writeFile(entrypoint, `import { value } from ${JSON.stringify(nativeFixtureName)};\n${fixture.application}
export const composition = application.composition;
`);
    const result = await discoverApplicationGraphWithExports(entrypoint, 'composition', { profile: 'local' });
    if (!result.ok) throw new Error(result.error.message);
    const outDir = join(application, 'runtime-output');
    const artifact = await fixture.emit({ graph: result.value.graph, entrypoint, outDir, executionTarget: 'local' });
    await assertLocalRuntimeEntrypoint({ ...artifact, workload: fixture.kind });
    await expect(exec(process.execPath, [artifact.source], {
      cwd: outDir, env: { NEUTRAL_NATIVE_STARTUP_PROBE: '1' }, encoding: 'utf8', timeout: 10_000,
    })).rejects.toMatchObject({ code: 1, stdout: `${nativeFixtureValue}\n`, stderr: expect.stringContaining(fixture.startup) });
  } finally { await rm(application, { recursive: true, force: true }); }
}, 120_000);
