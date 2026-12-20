import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { ApplicationRuntimeArtifact } from '@archimancy/deployment-contract';
import { build } from 'esbuild';
import { expect, it } from 'vitest';
import { createRetainedDebugCapsuleWriter } from '../src/artifacts/retained-debug-capsule.js';
import { captureLocalRuntimeArtifactInputs, changedLocalRuntimeArtifactInputs } from '../src/pipeline/local-runtime-artifact-inputs.js';

it.each([undefined, false])('selects only the workers that consumed each edited module with map policy %s', async localSourceMaps => {
  const workspace = await realpath(await mkdtemp(join(tmpdir(), 'neutral-runtime-inputs-')));
  const generation = join(workspace, 'runtime');
  const output = join(generation, 'typekro');
  const shared = join(workspace, 'shared.ts');
  const query = join(workspace, 'query.ts');
  const command = join(workspace, 'command.ts');
  try {
    await writeFile(join(workspace, 'package.json'), '{"type":"module"}');
    await writeFile(shared, 'export const prefix = "initial";');
    await writeFile(query, 'import { prefix } from "./shared"; export const result = prefix + " query";');
    await writeFile(command, 'import { prefix } from "./shared"; export const result = prefix + " command";');
    const artifacts: ApplicationRuntimeArtifact[] = [
      { role: 'processor', nodeId: 'processor.command', name: 'command',
        source: join(output, 'processors', 'command', 'processor.mjs'), digest: `sha256:${'a'.repeat(64)}` },
      { role: 'reactive', nodeId: 'gateway.query', name: 'query',
        source: join(output, 'reactive', 'query', 'runtime.mjs'), digest: `sha256:${'b'.repeat(64)}` },
    ];
    for (const artifact of artifacts) {
      await mkdir(dirname(artifact.source), { recursive: true });
      const module = artifact.role === 'processor' ? command : query;
      const result = await build({ entryPoints: [module], outfile: artifact.source, bundle: true, metafile: true, format: 'esm' });
      await writeFile(artifact.source.replace(/\.mjs$/u, '.esbuild-meta.json'), JSON.stringify(result.metafile));
    }
    await createRetainedDebugCapsuleWriter(output, localSourceMaps === undefined ? {} : { localSourceMaps }).finish();
    const baseline = await captureLocalRuntimeArtifactInputs(artifacts, generation, query);
    if (!baseline) throw new Error('Missing neutral artifact input witness');
    expect((await changedLocalRuntimeArtifactInputs(baseline))?.targets).toEqual(new Set());
    await writeFile(command, 'import { prefix } from "./shared"; export const result = prefix + " updated";');
    expect((await changedLocalRuntimeArtifactInputs(baseline))?.targets).toEqual(new Set(['processor:processor.command']));
    await writeFile(shared, 'export const prefix = "updated";');
    expect((await changedLocalRuntimeArtifactInputs(baseline))?.targets).toEqual(new Set(['processor:processor.command', 'reactive:gateway.query']));
    await rm(shared);
    expect(await changedLocalRuntimeArtifactInputs(baseline)).toBeUndefined();
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

it('captures large retained esbuild metafiles above 4 MiB up to 32 MiB and refuses metafiles above 32 MiB', async () => {
  const workspace = await realpath(await mkdtemp(join(tmpdir(), 'neutral-large-metafile-inputs-')));
  const generation = join(workspace, 'runtime');
  const output = join(generation, 'typekro');
  const query = join(workspace, 'query.ts');
  try {
    await writeFile(join(workspace, 'package.json'), '{"type":"module"}');
    await writeFile(query, 'export const result = "initial";');
    const artifact: ApplicationRuntimeArtifact = {
      role: 'reactive', nodeId: 'gateway.large', name: 'large',
      source: join(output, 'reactive', 'large', 'runtime.mjs'), digest: `sha256:${'c'.repeat(64)}`,
    };
    await mkdir(dirname(artifact.source), { recursive: true });
    const built = await build({ entryPoints: [query], outfile: artifact.source, bundle: true, metafile: true, format: 'esm' });
    const padding = 'p'.repeat(5 * 1024 * 1024);
    const largeMetafile = { ...built.metafile, inputs: { ...built.metafile.inputs, [`virtual:${padding}`]: { bytes: 0, imports: [] } } };
    await writeFile(artifact.source.replace(/\.mjs$/u, '.esbuild-meta.json'), JSON.stringify(largeMetafile));
    await createRetainedDebugCapsuleWriter(output, { localSourceMaps: false }).finish();
    const baseline = await captureLocalRuntimeArtifactInputs([artifact], generation, query);
    if (!baseline) throw new Error('Expected large retained metafile above 4 MiB to be captured.');
    await writeFile(query, 'export const result = "updated";');
    expect((await changedLocalRuntimeArtifactInputs(baseline))?.targets).toEqual(new Set(['reactive:gateway.large']));

    const oversizedGeneration = join(workspace, 'runtime-oversized');
    const oversizedOutput = join(oversizedGeneration, 'typekro');
    const oversizedArtifact: ApplicationRuntimeArtifact = {
      ...artifact, source: join(oversizedOutput, 'reactive', 'large', 'runtime.mjs'),
    };
    await mkdir(dirname(oversizedArtifact.source), { recursive: true });
    const oversizedBuilt = await build({ entryPoints: [query], outfile: oversizedArtifact.source, bundle: true, metafile: true, format: 'esm' });
    const oversizedMetafile = {
      ...oversizedBuilt.metafile,
      inputs: { ...oversizedBuilt.metafile.inputs, [`virtual:${'q'.repeat(33 * 1024 * 1024)}`]: { bytes: 0, imports: [] } },
    };
    await writeFile(oversizedArtifact.source.replace(/\.mjs$/u, '.esbuild-meta.json'), JSON.stringify(oversizedMetafile));
    await createRetainedDebugCapsuleWriter(oversizedOutput, { localSourceMaps: false }).finish();
    expect(await captureLocalRuntimeArtifactInputs([oversizedArtifact], oversizedGeneration, query)).toBeUndefined();
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});
