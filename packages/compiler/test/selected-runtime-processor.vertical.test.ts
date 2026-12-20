import { access, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applicationGraphFor } from '@archimancy/archimancy';
import { expect, test } from 'vitest';
import { compileTypeKroComposition } from '../src/pipeline/index.js';
import { application } from './fixtures/selected-runtime-processor-app.js';

test('selected local processor cannot mask an unbound sibling model connection', async () => {
  const graph = applicationGraphFor(application.composition);
  expect(graph?.nodes.some(node => node.kind === 'processor')).toBe(true);
  const outDir = await mkdtemp(join(tmpdir(), 'archimancy-selected-processor-'));
  try {
    const result = await compileTypeKroComposition({
      entrypoint: new URL('./fixtures/selected-runtime-processor-app.ts', import.meta.url).pathname,
      compositionName: 'composition', outDir, profile: 'developer',
      runtimeVersionRange: '^0.1.0', handlerAbiVersion: 'archimancy.handler/v1alpha1', adapter: 'wasmComponent',
      portability: { deterministicBuild: true, allowEnvironmentAccess: false, allowFilesystemAccess: false,
        allowNetworkAccess: true, allowedHostImports: [], sourceMaps: { emit: true, includeSourceContent: false, redactPaths: false } },
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.message).toContain('CONNECTION_PROVIDER_BINDING_MISSING');
    await expect(access(join(outDir, 'typekro', 'application-graph.json'))).rejects.toThrow();
  } finally { await rm(outDir, { recursive: true, force: true }); }
}, 120_000);
