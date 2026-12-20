import { execFile } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { applicationBuildSourceMapPolicy } from '../src/application-build-source-map-policy.js';

const execFileAsync = promisify(execFile);
const retainedBudgetBytes = 700 * 1024 * 1024;

async function physicalFileBytes(directory: string): Promise<number> {
  let total = 0;
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) total += await physicalFileBytes(path);
    else if (entry.isFile()) total += (await stat(path)).size;
  }
  return total;
}

describe('application build source-map assembly policy', () => {
  it('physically omits optional maps only for the selected local assembly profile', () => {
    expect(applicationBuildSourceMapPolicy('local')).toEqual({
      emit: false, includeSourceContent: false, redactPaths: false,
    });
  });

  it('retains normal emitted maps without a profile and for unrelated profiles', () => {
    for (const profile of [undefined, 'starter', 'developer', 'dedicated', 'external', 'custom']) {
      expect(applicationBuildSourceMapPolicy(profile)).toEqual({
        emit: true, includeSourceContent: false, redactPaths: false,
      });
    }
  });

  it('builds a typed selected-local application without a map, then preserves the normal map and 700 MiB guard', async () => {
    const sourceRoot = resolve(process.cwd());
    const ignoredExamples = join(sourceRoot, 'examples', '.archimancy');
    await mkdir(ignoredExamples, { recursive: true });
    const project = await mkdtemp(join(ignoredExamples, 'source-map-profile-'));
    const outputs = await mkdtemp(join(tmpdir(), 'archimancy-source-map-profile-'));
    try {
      await cp(join(sourceRoot, 'packages/cli/test/fixtures/source-map-profile'), project, { recursive: true });
      await execFileAsync(process.execPath, [
        join(sourceRoot, 'node_modules/vite/bin/vite.js'), 'build', '--config', join(project, 'vite.config.ts'),
      ], { cwd: sourceRoot });
      await expect(stat(join(project, '.archimancy/web-artifacts/server.json'))).resolves.toBeDefined();
      const runner = join(sourceRoot, 'packages/cli/src/node-build-runner.mjs');
      const build = async (profile: string | undefined, outDir: string) => {
        const request = JSON.stringify({ entrypoint: join(project, 'application.ts'), cwd: sourceRoot,
          options: { typekro: true, compositionName: 'localStack',
            ...(profile ? { profile } : {}), outDir, outputRetention: 'retained',
            retainedOutputBudgetBytes: retainedBudgetBytes } });
        await execFileAsync(process.execPath, [runner, request], { cwd: sourceRoot });
      };
      const localDir = join(outputs, 'local');
      const normalDir = join(outputs, 'normal');
      await build('local', localDir);
      const map = 'operators/preflight-operator/bundle/handler.js.map';
      await expect(stat(join(localDir, map))).rejects.toMatchObject({ code: 'ENOENT' });
      await expect(stat(join(localDir, 'operators/preflight-operator/bundle/handler.js'))).resolves.toBeDefined();
      await expect(stat(join(localDir, 'operators/preflight-operator/wasm/handler.wasm'))).resolves.toBeDefined();
      // typecast: the compiler's versioned inventories and composition manifest own these JSON artifact shapes.
      const localInventory = JSON.parse(await readFile(join(localDir, 'operators/preflight-operator/artifact-inventory.json'), 'utf8')) as { readonly logicalBytes: number; readonly retainedBudgetBytes: number; readonly entries: readonly { readonly path: string }[] };
      expect(localInventory.entries.some(({ path }) => path.endsWith('.js.map'))).toBe(false);
      expect(localInventory.retainedBudgetBytes).toBe(retainedBudgetBytes);
      expect(await physicalFileBytes(localDir)).toBeLessThan(retainedBudgetBytes);
      // typecast: the checked-in TypeKro bundle specifies selectedProfile for its concrete provider graph.
      const composition = JSON.parse(await readFile(join(localDir, 'typekro/typekro-composition.json'), 'utf8')) as { readonly spec: { readonly selectedProfile?: string } };
      expect(composition.spec.selectedProfile).toBe('local');
      // typecast: emitted implementation plans carry provider-constructor identities.
      const plans = JSON.parse(await readFile(join(localDir, 'typekro/application-implementation-plans.json'), 'utf8')) as { readonly plans: readonly { readonly profile: { readonly id: string }; readonly implementations: readonly { readonly identity: { readonly provider: { readonly export: string } } }[] }[] };
      const selected = plans.plans.find(({ profile }) => profile.id === 'local');
      expect(selected?.implementations.map(({ identity }) => identity.provider.export)).toEqual(expect.arrayContaining([
        'Database.postgres.local', 'EventLog.jetStream', 'AgenticStarter.identity', 'ApplicationHost.managed',
      ]));

      await build(undefined, normalDir);
      await expect(stat(join(normalDir, map))).resolves.toBeDefined();
      // typecast: the normal compiler inventory is the same versioned artifact shape.
      const normalInventory = JSON.parse(await readFile(join(normalDir, 'operators/preflight-operator/artifact-inventory.json'), 'utf8')) as { readonly retainedBudgetBytes: number; readonly entries: readonly { readonly path: string }[] };
      expect(normalInventory.entries).toContainEqual(expect.objectContaining({ path: 'bundle/handler.js.map' }));
      expect(normalInventory.retainedBudgetBytes).toBe(retainedBudgetBytes);
      expect(await physicalFileBytes(normalDir)).toBeLessThan(retainedBudgetBytes);
    } finally {
      await rm(project, { recursive: true, force: true });
      await rm(outputs, { recursive: true, force: true });
    }
  }, 120_000);
});
