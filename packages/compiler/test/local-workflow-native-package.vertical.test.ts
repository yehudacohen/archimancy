import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Metafile } from 'esbuild';
import { expect, it } from 'vitest';
import { workspaceScratchRoot } from '../../../test-support/workspace-scratch.js';
import { compileTypeKroComposition } from '../src/pipeline/index.js';
import { assertLocalRuntimeEntrypoint } from '../src/pipeline/local-runtime-entrypoint-validation.js';
import { installNativeFixture, nativeFixtureName, nativeFixtureValue } from './fixtures/native-package.js';

it('loads an installed native package from the emitted Local workflow worker', async () => {
  const application = await mkdtemp(join(await workspaceScratchRoot(), 'neutral-native-workflow-'));
  const outDir = await mkdtemp(join(tmpdir(), 'neutral-native-workflow-output-'));
  const entrypoint = join(application, 'application.ts');
  try {
    const { loader } = await installNativeFixture(application);
    await writeFile(entrypoint, `
import { app, Database, TransactionalDatabase, WorkflowEngine, WorkflowGateway } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { value } from ${JSON.stringify(nativeFixtureName)};

const application = app('neutral-image-worker');
const engine = WorkflowEngine.hatchet({
  provision: true, mode: 'stack', namespace: 'default',
});
const database = Database.postgres.local();
application.provide(TransactionalDatabase, database);
application.provide(WorkflowEngine, engine);
application.profile('local', profile => {
  profile.provide(TransactionalDatabase, database);
  profile.provide(WorkflowEngine, engine);
  profile.provide(WorkflowGateway, WorkflowGateway.local());
});
export const ImageMetadata = application.workflow('image.metadata.v1', {
  input: type({}), output: type({ value: 'string' }),
}, { worker: { group: 'neutral-image' }, retries: 0 }, async () => {
  return { value };
});
export const composition = application.composition;
`);
    const result = await compileTypeKroComposition({
      entrypoint, outDir, compositionName: 'composition', profile: 'local', executionTarget: 'local',
      runtimeVersionRange: '^0.1.0', handlerAbiVersion: 'archimancy.handler/v1alpha1', adapter: 'wasmComponent',
      portability: { deterministicBuild: true, allowEnvironmentAccess: false, allowFilesystemAccess: false,
        allowNetworkAccess: true, allowedHostImports: [], sourceMaps: { emit: true, includeSourceContent: false, redactPaths: false } },
    });
    expect(result.ok, result.ok ? undefined : result.error.message).toBe(true);
    if (!result.ok) return;
    const [worker] = result.value.artifacts.workflowArtifacts;
    if (!worker) throw new Error('Missing generated workflow worker');
    const metafile: Metafile = JSON.parse(await readFile(worker.metafilePath, 'utf8'));
    expect(Object.values(metafile.outputs).flatMap(output => output.imports)).toContainEqual(
      expect.objectContaining({ path: pathToFileURL(join(loader, 'index.cjs')).href, external: true }),
    );
    await assertLocalRuntimeEntrypoint({ workload: worker.workerId, source: worker.sourcePath, digest: worker.digest });

    // Node must load the addon before reaching this credential-free startup boundary.
    const started = spawnSync(process.execPath, ['--input-type=module', '-e', `
      import { pathToFileURL } from 'node:url';
      try { await import(pathToFileURL(process.argv[1]).href); }
      catch (failure) {
        console.error(failure.name + ': ' + failure.message);
        process.exitCode = 1;
      }
    `, worker.sourcePath], {
      cwd: outDir, env: { NEUTRAL_NATIVE_STARTUP_PROBE: '1' }, encoding: 'utf8', timeout: 10_000, maxBuffer: 16 * 1024 * 1024,
    });
    expect(started.error).toBeUndefined();
    expect(started.stdout.trim()).toBe(nativeFixtureValue);
    expect(started.status).toBe(1);
    expect(started.stderr.trim()).toBe(
      'Error: No token provided. Provide it by setting the HATCHET_CLIENT_TOKEN environment variable.',
    );
  } finally {
    await rm(outDir, { recursive: true, force: true });
    await rm(application, { recursive: true, force: true });
  }
}, 120_000);
