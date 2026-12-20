// Actual discovery/compiler/issuer, no provider or process effects.
// Needs canonical worker build and an owned supplier window before launch.
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createCompilationObservation } from '@archimancy/compiler';
import { expect, it } from 'vitest';
import { createApiLocalNativeCompilerIssuer, isApiCompilerIssuedLocalWorkloads } from '../src/local-native-compiler-issuer.js';

it('reissues an exact original generation after a source reversion and still refuses changed cached bytes', async () => {
  const parent = resolve('.archimancy-tmp'); await mkdir(parent, { recursive: true });
  const sourceRoot = await mkdtemp(join(parent, 'neutral-generation-reversion-'));
  const root = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-generation-reversion-')));
  const entrypoint = join(sourceRoot, 'application.ts');
  const authored = await readFile(resolve('packages/server/test/fixtures/local-native-http-application.ts'), 'utf8');
  await writeFile(entrypoint, authored, { mode: 0o600 });
  const issuer = createApiLocalNativeCompilerIssuer({ operationId: 'development', application: 'native-http-application',
    entrypoint, compositionName: 'composition', profile: 'local', privateArtifactRoot: root,
    releasedSnapshotRoot: join(root, 'snapshot'), configurationEnvironment: {}, environment: 'fresh',
    genericSupervisorRecordPaths: [join(root, 'legacy.json')] });
  const issue = async () => {
    const observation = createCompilationObservation();
    const value = await observation.run(() => issuer.issue('development'));
    const workloads = value?.compilerExecution?.workloads;
    if (!workloads || !isApiCompilerIssuedLocalWorkloads(workloads)) throw Error('NEUTRAL_ISSUED_GENERATION_MISSING');
    return { workloads, observation: observation.snapshot() };
  };
  try {
    const first = await issue();
    await writeFile(entrypoint, authored.replace('generated application is running', 'edited neutral response'), { mode: 0o600 });
    const changed = await issue();
    expect(changed.workloads).not.toBe(first.workloads);
    expect(changed.workloads.processes[0]?.artifact.digest).not.toBe(first.workloads.processes[0]?.artifact.digest);
    await writeFile(entrypoint, authored, { mode: 0o600 });
    const reverted = await issue();
    expect(reverted.workloads).toBe(first.workloads);
    expect(reverted.observation.phases.find(value => value.phase === 'cache-hit')?.calls).toBe(1);
    expect(reverted.observation.phases.some(value => value.phase === 'cache-revalidation')).toBe(true);
    expect(reverted.observation.phases.some(value => value.phase === 'discovery')).toBe(true);
    const process = first.workloads.processes[0]; if (!process) throw Error('NEUTRAL_PROCESS_MISSING');
    const original = await readFile(process.artifact.source);
    try {
      await writeFile(process.artifact.source, 'throw new Error("neutral-cache-corruption");');
      await expect(issue()).rejects.toThrow(/LOCAL_RUNTIME_ENTRYPOINT_/u);
    } finally { await writeFile(process.artifact.source, original); }
  } finally {
    await issuer.close(); await rm(root, { recursive: true, force: true }); await rm(sourceRoot, { recursive: true, force: true });
  }
}, 180000);
