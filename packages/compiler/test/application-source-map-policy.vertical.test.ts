// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { applyGeneratedApplicationSourceMapPolicy } from '../src/pipeline/index.js';

describe('generated application source-map policy', () => {
  it('removes application runtime maps and their manifest references only when maps are disabled', async () => {
    const root = await mkdtemp(join(tmpdir(), 'archimancy-application-source-map-policy-'));
    try {
      const workload = join(root, 'http', 'api');
      await mkdir(workload, { recursive: true });
      await writeFile(join(workload, 'http.mjs'), 'runtime');
      await writeFile(join(workload, 'http.mjs.map'), 'diagnostic');
      await writeFile(join(workload, 'http.manifest.json'), JSON.stringify({
        metadata: { sourceMap: 'user-metadata' },
        spec: { runtime: { entrypoint: 'http.mjs', sourceMap: 'http.mjs.map' } },
      }));

      await applyGeneratedApplicationSourceMapPolicy(root, { emit: false });

      await expect(stat(join(workload, 'http.mjs'))).resolves.toBeDefined();
      await expect(stat(join(workload, 'http.mjs.map'))).rejects.toMatchObject({ code: 'ENOENT' });
      const manifest = JSON.parse(await readFile(join(workload, 'http.manifest.json'), 'utf8')) as { metadata: Record<string, unknown>; spec: { runtime: Record<string, unknown> } };
      expect(manifest.spec.runtime.sourceMap).toBeUndefined();
      expect(manifest.metadata.sourceMap).toBe('user-metadata');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('preserves normal application diagnostics when enabled', async () => {
    const root = await mkdtemp(join(tmpdir(), 'archimancy-application-source-map-policy-'));
    try {
      const workload = join(root, 'workflows', 'worker');
      await mkdir(workload, { recursive: true });
      await writeFile(join(workload, 'worker.mjs.map'), 'diagnostic');
      const manifest = JSON.stringify({ spec: { runtime: { sourceMap: 'worker.mjs.map' } }, metadata: { sourceMap: 'user-metadata' } });
      await writeFile(join(workload, 'worker.manifest.json'), manifest);

      await applyGeneratedApplicationSourceMapPolicy(root, { emit: true });

      await expect(stat(join(workload, 'worker.mjs.map'))).resolves.toBeDefined();
      expect(await readFile(join(workload, 'worker.manifest.json'), 'utf8')).toBe(manifest);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('rejects substituted runtime roots or nested links before touching their targets', async () => {
    const root = await mkdtemp(join(tmpdir(), 'archimancy-application-source-map-policy-'));
    const outside = await mkdtemp(join(tmpdir(), 'archimancy-application-source-map-policy-outside-'));
    try {
      const workload = join(root, 'http');
      await mkdir(workload, { recursive: true });
      await writeFile(join(workload, 'keep.mjs.map'), 'must-remain');
      const externalMap = join(outside, 'external.mjs.map');
      await writeFile(externalMap, 'external');
      await symlink(externalMap, join(workload, 'foreign.mjs.map'));

      await expect(applyGeneratedApplicationSourceMapPolicy(root, { emit: false })).rejects.toThrow('nested symlink');
      await expect(stat(join(workload, 'keep.mjs.map'))).resolves.toBeDefined();
      await expect(readFile(externalMap, 'utf8')).resolves.toBe('external');
    } finally {
      await rm(root, { recursive: true, force: true });
      await rm(outside, { recursive: true, force: true });
    }
  });
});
