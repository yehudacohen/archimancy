import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createCompilationObservation } from '@archimancy/compiler';
import { expect, test } from 'vitest';
import { openApiLocalNativeOperationController } from '../src/local-native-operation-api.js';

// The runner's own read of the admitted application (for example its facade)
// is handed the controller's admitted discovery: an unchanged source is not
// evaluated again, another controller has its own owner, and an edit is seen.
test('hands the admitted discovery to the runner without a process-wide owner', async () => {
  const temporaryRoot = resolve('.archimancy-tmp');
  await mkdir(temporaryRoot, { recursive: true });
  const directory = await mkdtemp(join(temporaryRoot, 'native-admitted-discovery-'));
  const counter = join(directory, 'evaluations.txt'), entrypoint = join(directory, 'application.ts');
  const original = await readFile(resolve('packages/server/test/fixtures/local-native-api-in-process-app.ts'), 'utf8');
  const complete = "Database.postgres.local({ context: 'in-process-daemon', image,\n  physical: { port: 24341, containerName: 'in-process-primary', volumeName: 'in-process-primary-data' } })";
  expect(original).toContain(complete);
  // A missing physical declaration refuses admission right after discovery.
  const writeSource = (marker: string) => writeFile(entrypoint, [
    "import { appendFileSync } from 'node:fs';",
    `appendFileSync(${JSON.stringify(counter)}, ${JSON.stringify(marker)});`,
    original.replace(complete, "Database.postgres.local({ context: 'neutral-selected-daemon', maxConnections: 64 })"),
  ].join('\n'));
  await writeSource('x');
  await writeFile(counter, '');
  const evaluations = async () => (await readFile(counter, 'utf8')).length;
  const open = (name: string) => openApiLocalNativeOperationController({ operationId: 'development', application: 'in-process-native-api',
    entrypoint, compositionName: 'composition', profile: 'local', stateRoot: join(directory, name, 'state'),
    privateArtifactRoot: join(directory, name, 'artifacts'), releasedSnapshotRoot: join(directory, name, 'released'),
    configurationEnvironment: {}, genericSupervisorRecordPaths: [join(directory, name, 'legacy.json')], environment: 'fresh', apiOwner: 'neutral-host' });
  const read = async (controller: Awaited<ReturnType<typeof open>>) => {
    const observation = createCompilationObservation();
    const result = await observation.run(() => controller.admittedDiscovery());
    return { result, phases: observation.snapshot().phases.map(row => row.phase).filter(phase => phase.startsWith('discovery-reuse-')).sort() };
  };
  const first = await open('first');
  let second: Awaited<ReturnType<typeof open>> | undefined;
  try {
    await expect(first.admit()).rejects.toThrow('LOCAL_NATIVE_COMPILER_PHYSICAL_DECLARATION_INVALID');
    expect(await evaluations()).toBe(1);

    const handed = await read(first);
    expect(handed.result.ok && handed.result.value.graph.metadata.name).toBe('in-process-native-api');
    expect(handed.phases).toEqual(['discovery-reuse-applied', 'discovery-reuse-reproof']);
    expect(await evaluations()).toBe(1);

    // Another controller has its own owner: nothing is shared through the process.
    second = await open('second');
    expect((await read(second)).phases).toEqual([]);
    expect(await evaluations()).toBe(2);

    // The file witness detects the edit before bundle reproof. The new source
    // is evaluated exactly once by the first controller.
    await writeSource('y');
    const edited = await read(first);
    expect(edited.result.ok).toBe(true);
    expect(edited.phases).toEqual(['discovery-reuse-changed']);
    expect(await readFile(counter, 'utf8')).toBe('xxy');
  } finally {
    await first.close();
    await second?.close();
    await rm(directory, { recursive: true, force: true });
  }
}, 240_000);
