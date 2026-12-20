import { access, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { compileTypeKroComposition } from '../src/pipeline/index.js';

const entrypoint = new URL('./fixtures/selected-runtime-connection-app.ts', import.meta.url).pathname;

test('model-only selected profile cannot emit an unbound qualified database connection', async () => {
  const outDir = await mkdtemp(join(tmpdir(), 'archimancy-selected-connection-'));
  try {
    const result = await compileTypeKroComposition({
      entrypoint, compositionName: 'composition', outDir, profile: 'developer',
      runtimeVersionRange: '^0.1.0', handlerAbiVersion: 'archimancy.handler/v1alpha1', adapter: 'wasmComponent',
      portability: { deterministicBuild: true, allowEnvironmentAccess: false, allowFilesystemAccess: false,
        allowNetworkAccess: true, allowedHostImports: [], sourceMaps: { emit: true, includeSourceContent: false, redactPaths: false } },
    });
    const emittedGraph = await access(join(outDir, 'typekro', 'application-graph.json')).then(() => true, () => false);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.message).toContain('CONNECTION_PROVIDER_BINDING_MISSING');
    expect(emittedGraph).toBe(false);
  } finally { await rm(outDir, { recursive: true, force: true }); }
}, 120_000);
