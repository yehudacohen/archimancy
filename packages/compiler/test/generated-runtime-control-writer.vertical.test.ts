import { lstat, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it } from 'vitest';
import { writeGeneratedRuntimeControlFile } from '../src/application-containers/generated-control-writer.js';
import { createLocalDevReactiveBuildOwner, withLocalDevReactiveWriterQuiescence } from '../src/bundling/local-dev-reactive-build-owner.js';
import { reactiveProcessorGraphFixture } from './fixtures/reactive-processor-graph.js';
it('rewrites only an original live writer inode and refuses changed, missing, foreign or paused controls', async () => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-owned-controls-')), path = join(root, 'Dockerfile');
  const make = () => createLocalDevReactiveBuildOwner({ graph: reactiveProcessorGraphFixture('event', 2, 8), applicationEntrypoint: import.meta.filename });
  const owner = make(), other = make();
  try {
    await owner.run(() => writeGeneratedRuntimeControlFile(path, 'before\n'));
    const first = await lstat(path);
    await owner.run(() => writeGeneratedRuntimeControlFile(path, 'after\n'));
    expect((await lstat(path)).ino).toBe(first.ino); expect(await readFile(path, 'utf8')).toBe('after\n');
    await expect(other.run(() => writeGeneratedRuntimeControlFile(path, 'foreign\n'))).rejects.toThrow();
    await expect(owner.run(() => withLocalDevReactiveWriterQuiescence(() => writeGeneratedRuntimeControlFile(path, 'paused\n'))))
      .rejects.toThrow('check=writer-quiescent');
    expect(await readFile(path, 'utf8')).toBe('after\n');
    await writeFile(path, 'external\n');
    await expect(owner.run(() => writeGeneratedRuntimeControlFile(path, 'ignored\n'))).rejects.toThrow('SHARED_RUNTIME_CONTAINER_CONTROL_CHANGED');
    expect(await readFile(path, 'utf8')).toBe('external\n');
    await rm(path);
    await expect(owner.run(() => writeGeneratedRuntimeControlFile(path, 'must-not-recreate\n'))).rejects.toThrow();
    await expect(lstat(path)).rejects.toThrow();
  } finally { await owner.close(); await other.close(); await rm(root, { recursive: true, force: true }); }
});
