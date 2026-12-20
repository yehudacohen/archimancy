// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
import { access, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { compileTypeKroComposition } from '../src/pipeline/index.js';

test('explicitly named database bindings compile in the selected Starter profile', async () => {
  const outDir = await mkdtemp(join(tmpdir(), 'archimancy-selected-connection-positive-'));
  try {
    const result = await compileTypeKroComposition({
      entrypoint: new URL('./fixtures/selected-runtime-connection-app.ts', import.meta.url).pathname,
      compositionName: 'composition', outDir, profile: 'starter',
      runtimeVersionRange: '^0.1.0', handlerAbiVersion: 'archimancy.handler/v1alpha1', adapter: 'wasmComponent',
      portability: { deterministicBuild: true, allowEnvironmentAccess: false, allowFilesystemAccess: false,
        allowNetworkAccess: true, allowedHostImports: [], sourceMaps: { emit: true, includeSourceContent: false, redactPaths: false } },
    });
    expect(result.ok, result.ok ? undefined : result.error.message).toBe(true);
    await expect(access(join(outDir, 'typekro', 'application-graph.json'))).resolves.toBeUndefined();
  } finally { await rm(outDir, { recursive: true, force: true }); }
}, 120_000);

test('a selected Database.postgres profile emits only its exact typed Secret projections', async () => {
  const outDir = await mkdtemp(join(tmpdir(), 'archimancy-selected-postgres-projection-'));
  try {
    const result = await compileTypeKroComposition({
      entrypoint: new URL('./fixtures/selected-runtime-connection-app.ts', import.meta.url).pathname,
      compositionName: 'composition', outDir, profile: 'postgres',
      runtimeVersionRange: '^0.1.0', handlerAbiVersion: 'archimancy.handler/v1alpha1', adapter: 'wasmComponent',
      portability: { deterministicBuild: true, allowEnvironmentAccess: false, allowFilesystemAccess: false,
        allowNetworkAccess: true, allowedHostImports: [], sourceMaps: { emit: true, includeSourceContent: false, redactPaths: false } },
    });
    expect(result.ok, result.ok ? undefined : result.error.message).toBe(true);
    const graph = JSON.parse(await readFile(join(outDir, 'typekro', 'application-graph.json'), 'utf8')) as {
      nodes: Array<{ kind: string; runtime?: Record<string, unknown> }>;
    };
    const connections = graph.nodes.flatMap(node => node.kind === 'model' && node.runtime ? [node.runtime] : []);
    expect(connections).toHaveLength(2);
    for (const connection of connections) {
      expect(connection).toMatchObject({
        clusterName: 'selected-runtime-postgres', secretName: 'selected-runtime-postgres-app',
        secretKey: 'application-uri', secretNamespace: 'selected-runtime-system',
      });
      expect(connection.connectionKind).toBeUndefined();
      expect(connection).not.toHaveProperty('DATABASE_URL');
    }
  } finally { await rm(outDir, { recursive: true, force: true }); }
}, 120_000);
