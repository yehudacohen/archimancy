// Pure Vite output hooks, no buildStart/discovery/build or generated process.
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { applicationQueryValidationArtifactProtocol } from '@archimancy/compiler';
import { expect, it } from 'vitest';
import { archimancyVite } from '../src/index.js';

it('stamps canonical and compatibility web manifests at the maintained Vite publication boundary', async () => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-vite-query-version-'));
  try {
    await writeFile(join(root, 'app.ts'), '// no discovery in this hook-only fixture');
    const plugin = archimancyVite({ application: 'app.ts' });
    await plugin.configResolved({ root, build: { outDir: 'dist', ssr: true } });
    await plugin.generateBundle.handler({}, { 'entry.mjs': { type: 'chunk', fileName: 'entry.mjs', isEntry: true,
      code: 'export const ready=true;', modules: {} } });
    for (const relative of ['.archimancy/web-artifacts/server.json', '.archimancy/web-artifact.json']) {
      const manifest = JSON.parse(await readFile(join(root, relative), 'utf8'));
      expect(manifest.queryValidationProtocol).toBe(applicationQueryValidationArtifactProtocol);
      expect(manifest.entrypoint).toBe('entry.mjs'); expect(manifest.artifacts).toHaveLength(1);
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});
