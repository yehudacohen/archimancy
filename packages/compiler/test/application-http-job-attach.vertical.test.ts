import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { expect, test } from 'vitest';
import { compileTypeKroComposition } from '../src/pipeline/index.js';
import { workspaceScratchRoot } from '../../../test-support/workspace-scratch.js';

test('modular attach-only HTTP routes bind the remote Job without rebuilding application state', async () => {
  const directory = await mkdtemp(join(await workspaceScratchRoot(), '.tmp-job-attach-'));
  try {
    await writeFile(join(directory, 'jobs.ts'), `
import { app, IdentityProvider, JobRuntime } from '@archimancy/archimancy';
import { type } from 'arktype';
export const application = app('attach-only-jobs');
application.database.postgres('entries', { schema: {} });
application.provide(JobRuntime, JobRuntime.local({ persistence: 'application-database' }));
application.provide(IdentityProvider, IdentityProvider.deterministic({
  mode: 'starter', application: 'attach-only-jobs', subject: 'reader', audience: ['attach-only-jobs'],
  catalogRevision: 'v1', authorityRevision: 'v1',
}));
export const Analyze = application.job('entries.analyze.v1', {
  input: type({ title: 'string' }), output: type({ length: 'number' }),
}, {}, async input => ({ length: input.title.length }));
`);
    await writeFile(join(directory, 'handlers.ts'), `
import { Analyze } from './jobs.js';
export async function readResult({ input }) {
  return (await Analyze.attach(input.run)).result();
}
export async function cancelRun({ input }) {
  const run = await Analyze.attach(input.run);
  const result = await run.cancel();
  return { status: result.status };
}
`);
    await writeFile(join(directory, 'application.ts'), `
import { application } from './jobs.js';
import { readResult, cancelRun } from './handlers.js';
import { type } from 'arktype';
const input = type({ run: { protocol: "'archimancy.jobRuntime/v1alpha1'", job: 'string', runId: 'string', admittedAt: 'string' } });
const api = application.http('jobs');
export const Result = api.post('result', '/result', { input, output: type({ length: 'number' }) }, readResult).public();
export const Cancel = api.post('cancel', '/cancel', { input, output: type({ status: 'string' }) }, cancelRun).public();
export const attachApplication = application.composition;
`);
    const result = await compileTypeKroComposition({
      entrypoint: join(directory, 'application.ts'), compositionName: 'attachApplication',
      executionTarget: 'local', outDir: directory, runtimeVersionRange: '^0.1.0',
      handlerAbiVersion: 'archimancy.handler/v1alpha1', adapter: 'wasmComponent',
      portability: { deterministicBuild: true, allowEnvironmentAccess: false, allowFilesystemAccess: false,
        allowNetworkAccess: true, allowedHostImports: [], sourceMaps: { emit: true, includeSourceContent: false, redactPaths: false } },
    });
    expect(result.ok, result.ok ? undefined : result.error.message).toBe(true);
    if (!result.ok) return;
    const [http] = result.value.artifacts.httpArtifacts;
    if (!http) throw new Error('Missing HTTP artifact');
    expect(http.runtimeEndpoints).toContainEqual(expect.objectContaining({ nodeId: 'provider.job-runtime' }));
    const emitted = await readFile(join(dirname(http.sourcePath), 'http.generated.ts'), 'utf8');
    expect(emitted).toContain('jobHandle("entries.analyze.v1"');
    for (const index of [0, 1]) {
      const callback = await readFile(join(dirname(http.sourcePath), `route-${index}.generated.ts`), 'utf8');
      expect(callback).toContain('__archimancyBindings');
      expect(callback).not.toContain('application.job(');
      expect(callback).not.toContain("app('attach-only-jobs')");
      expect(callback).toContain('.attach(');
    }
  } finally { await rm(directory, { recursive: true, force: true }); }
}, 120000);
