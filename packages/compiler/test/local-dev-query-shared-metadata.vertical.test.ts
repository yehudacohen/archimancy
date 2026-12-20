// Real shared emitter, file publisher and metadata; no SDK/helper/application.
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { ApplicationRuntimeArtifact } from '@archimancy/deployment-contract';
import { expect, it } from 'vitest';
import { emitGeneratedApplicationContainer } from '../src/application-containers/index.js';
import { captureGeneratedRuntimeModuleClosure } from '../src/application-containers/module-closure.js';
import { observeGeneratedRuntimeExecutionFileInventory } from '../src/application-containers/execution-files.js';
import { createPrivateArtifactOutputPublisher } from '../src/bundling/artifact-output-publisher.js';
import { deriveLocalDevQueryArtifactMetadata } from '../src/pipeline/local-dev-query-artifact-metadata.js';
import { runtimeArtifactPreflightInputs } from '../src/pipeline/runtime-artifact-preflight-inputs.js';
const hash = (text: string): `sha256:${string}` => `sha256:${createHash('sha256').update(text).digest('hex')}`;
it('changes image/restart metadata for a dependency-only edit and retains all published module identities', async () => {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'neutral-module-metadata-')));
  const publisher = await createPrivateArtifactOutputPublisher(join(home, 'publisher'));
  let pin: Awaited<ReturnType<typeof publisher.pin>> | undefined;
  try {
    const emit = async (generation: string, value: number) => {
      const root = join(home, generation), directory = join(root, 'receiver');
      await mkdir(directory, { recursive: true, mode: 0o700 }); await mkdir(join(root, 'shared'), { mode: 0o700 });
      const source = join(directory, 'runtime.mjs'), module = join(root, 'shared/chunk-NEUTRAL.mjs');
      const text = "import {value} from '../shared/chunk-NEUTRAL.mjs'; throw Error('NEVER_EXECUTE_ENTRY'); export {value};\n";
      await writeFile(source, text, { mode: 0o600 });
      await writeFile(module, `throw Error('NEVER_EXECUTE_DEPENDENCY'); export const value=${value};\n`, { mode: 0o600 });
      const closure = await captureGeneratedRuntimeModuleClosure(root, source, [source, module]);
      const container = await emitGeneratedApplicationContainer({ graphName: 'neutral-shared', workloadName: 'receiver', role: 'queryGateway',
        artifactDir: directory, sourcePath: source, sourceDigest: closure.digest, moduleClosure: closure,
        entrypoint: '/app/runtime.mjs', baseImage: `node:22-alpine@sha256:${'a'.repeat(64)}`, recordExecutionFiles: true });
      const sourceDigest: `sha256:${string}` = `sha256:${container.sourceDigest.slice(7)}`;
      if (sourceDigest !== container.sourceDigest) throw Error('NEUTRAL_DIGEST_REQUIRED');
      const artifact: ApplicationRuntimeArtifact = { nodeId: 'gateway.receiver', name: 'receiver', role: 'reactive', source,
        digest: hash(text), container: { ...container, sourceDigest } };
      return { root, artifact };
    };
    const before = await emit('before', 1), after = await emit('after', 2), contract = after.artifact.container?.executionFiles;
    if (!contract) throw Error('NEUTRAL_FILE_TABLE_REQUIRED');
    expect(before.artifact.digest).toBe(after.artifact.digest);
    expect(before.artifact.container?.sourceDigest).not.toBe(after.artifact.container?.sourceDigest);
    const outputs = await Promise.all(contract.files.map(async file => ({ path: join(after.root, file.path), mode: file.mode,
      contents: await readFile(join(after.root, file.path)) })));
    const placement = await publisher.publish(after.root, after.artifact.source, outputs); pin = await publisher.pin(placement);
    const files = await observeGeneratedRuntimeExecutionFileInventory(placement.directory, placement.directory, contract);
    const publication = { nodeId: before.artifact.nodeId, placement, files, executionFiles: contract };
    const result = await deriveLocalDevQueryArtifactMetadata('neutral-shared', before.artifact, publication);
    expect(result.container?.sourceDigest).toBe(after.artifact.container?.sourceDigest);
    expect(result.container?.executionFiles).toEqual(contract);
    const inputs = runtimeArtifactPreflightInputs(result);
    expect(inputs).toHaveLength(2); expect(inputs.every(input => input.allowedModuleFiles?.length === 2)).toBe(true);
    await pin.assertCurrent();
    await writeFile(join(placement.directory, 'shared/chunk-NEUTRAL.mjs'), 'export const value=3;');
    await expect(deriveLocalDevQueryArtifactMetadata('neutral-shared', before.artifact, publication)).rejects.toThrow('check=bytes');
  } finally { pin?.release(); await publisher.close(); await rm(home, { recursive: true, force: true }); }
});
