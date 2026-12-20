import { access, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { writeArtifactInventory } from '../src/artifacts/storage.js';
import { cleanupCompilerOutputRun, createCompilerOutputRun, withCompilerOutputRun } from '../src/output-lifecycle.js';
import { type CompileOperatorRequest, compileTypeKroComposition, createCompilerPipeline } from '../src/pipeline/index.js';

async function exists(path: string): Promise<boolean> {
  try { await access(path); return true; } catch { return false; }
}

describe('compiler output lifecycle', () => {
  it('cleans successful and failed ephemeral runs without touching retained output', async () => {
    const root = await mkdtemp(join(tmpdir(), 'archimancy-output-lifecycle-'));
    const retained = join(root, 'retained');
    await writeFile(retained, 'current deployable artifact');
    await withCompilerOutputRun({ root, runId: 'success', retention: 'ephemeral' }, async (run) => { await writeFile(join(run.path, 'manifest.json'), '{}'); });
    await expect(withCompilerOutputRun({ root, runId: 'failure', retention: 'ephemeral' }, async (run) => { await writeFile(join(run.path, 'diagnostic.json'), '{}'); throw new Error('synthetic compile failure'); })).rejects.toThrow('synthetic compile failure');
    expect(await exists(join(root, 'success'))).toBe(false);
    expect(await exists(join(root, 'failure'))).toBe(false);
    expect(await readFile(retained, 'utf8')).toBe('current deployable artifact');
  });

  it('compiles above the retained threshold as ephemeral output and cleans it after success', async () => {
    const root = await mkdtemp(join(tmpdir(), 'archimancy-output-lifecycle-'));
    const entrypoint = join(root, 'operator-entry.ts');
    await writeFile(entrypoint, `import { sdk } from ${JSON.stringify(join(process.cwd(), 'packages/sdk/src/index.ts'))};

const spec = { kind: 'jsonSchema' as const, ref: { kind: 'jsonSchema' as const, exportName: 'Spec' }, schema: { type: 'object', additionalProperties: false, properties: {} } };
const status = { kind: 'jsonSchema' as const, ref: { kind: 'jsonSchema' as const, exportName: 'Status' }, schema: { type: 'object', additionalProperties: false, properties: {} } };
const Resource = sdk.crd({ apiVersion: 'qualification.archimancy.com/v1alpha1', kind: 'LifecycleProof', spec, status });
export const lifecycleProof = sdk.operator({ name: 'lifecycle-proof', deployment: { namespace: 'default', replicas: 1 }, resources: { Resource }, handlers: [] });
`);
    const successfulPath = await withCompilerOutputRun({ root: join(root, 'runs'), runId: 'compile-success', retention: 'ephemeral' }, async (run) => {
      const result = await createCompilerPipeline().run({
        entrypoint,
        outDir: run.path,
        runtimeVersionRange: '^0.1.0',
        handlerAbiVersion: 'archimancy.handler/v1alpha1',
        adapter: 'wasmComponent',
        portability: {
          deterministicBuild: true,
          allowEnvironmentAccess: false,
          allowFilesystemAccess: false,
          allowNetworkAccess: false,
          allowedHostImports: [],
          sourceMaps: { emit: true, includeSourceContent: false, redactPaths: false },
        },
        artifactStorage: { retention: run.retention, retainedOutputBudgetBytes: 1 },
      });
      expect(result.ok, result.ok ? undefined : result.error.message).toBe(true);
      if (!result.ok) throw new Error(result.error.message);
      const inventory = result.value.artifactInventory;
      expect(inventory).toBeDefined();
      if (!inventory) throw new Error('Compiler result omitted its artifact inventory.');
      expect(inventory.retention).toBe('ephemeral');
      expect(inventory.logicalBytes).toBeGreaterThan(inventory.retainedBudgetBytes);
      return run.path;
    });
    expect(await exists(successfulPath)).toBe(false);
    await rm(root, { recursive: true, force: true });
  }, 120_000);

  it('cleans inventoried ephemeral output after an interrupted operation', async () => {
    const root = await mkdtemp(join(tmpdir(), 'archimancy-output-lifecycle-'));
    await expect(withCompilerOutputRun({ root, runId: 'inventory-interrupted', retention: 'ephemeral' }, async (run) => {
      await writeFile(join(run.path, 'qualification.bin'), '123456');
      await writeArtifactInventory(run.path, { retention: run.retention, retainedOutputBudgetBytes: 1 });
      throw new Error('synthetic interruption');
    })).rejects.toThrow('synthetic interruption');
    expect(await exists(join(root, 'inventory-interrupted'))).toBe(false);
    await rm(root, { recursive: true, force: true });
  });

  it('keeps explicit retained output across interrupted execution', async () => {
    const root = await mkdtemp(join(tmpdir(), 'archimancy-output-lifecycle-'));
    const first = await withCompilerOutputRun({ root, runId: 'retained-a', retention: 'retained' }, async (run) => { await writeFile(join(run.path, 'manifest.json'), '{"run":1}'); return run.path; });
    await expect(withCompilerOutputRun({ root, runId: 'retained-b', retention: 'ephemeral' }, async () => { throw new Error('interrupted'); })).rejects.toThrow('interrupted');
    expect(await exists(first)).toBe(true);
    expect(await readFile(join(first, 'manifest.json'), 'utf8')).toBe('{"run":1}');
  });

  it('rejects a reused run identity rather than sharing another process output', async () => {
    const root = await mkdtemp(join(tmpdir(), 'archimancy-output-lifecycle-'));
    await withCompilerOutputRun({ root, runId: 'same', retention: 'retained' }, async () => undefined);
    await expect(withCompilerOutputRun({ root, runId: 'same', retention: 'ephemeral' }, async () => undefined)).rejects.toThrow();
  });

  it('rejects changing lifecycle on an owned run identity', async () => {
    const root = await mkdtemp(join(tmpdir(), 'archimancy-output-lifecycle-'));
    const run = await createCompilerOutputRun({ root, runId: 'fixed-lifecycle', retention: 'ephemeral' });
    await expect(cleanupCompilerOutputRun({ ...run, retention: 'retained' })).rejects.toThrow('ownership marker does not match');
    expect(await exists(run.path)).toBe(true);
    await cleanupCompilerOutputRun(run);
    expect(await exists(run.path)).toBe(false);
    await rm(root, { recursive: true, force: true });
  });

  it('rejects unsupported lifecycle values without allocating an output identity', async () => {
    const root = join(tmpdir(), `archimancy-output-lifecycle-unsupported-${Date.now()}`);
    // typecast: exercise runtime validation for JavaScript callers outside the TypeScript contract.
    await expect(createCompilerOutputRun({ root, runId: 'unsupported', retention: 'unsupported' as 'retained' })).rejects.toThrow('Unsupported compiler output retention');
    expect(await exists(root)).toBe(false);
  });
});


it.each(['operator', 'composition'])('the public %s compiler bounds newly owned failed runs and preserves protected API custody', async family => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-public-d2-')));
  const entrypoint = join(root, 'no-operator.ts');
  // Source discovery can fail without building bundles or starting any provider.
  await writeFile(entrypoint, 'export const neutral = true;\n');
  const category = join(root, '.archimancy', 'generated');
  const privateRoot = join(root, '.archimancy', 'local', 'private');
  const protectedFiles = [
    join(root, '.archimancy', 'state', 'owned.json'),
    join(root, '.archimancy', 'deploy', 'retained.json'),
    join(privateRoot, 'workflow-authority', 'state.json'),
    join(privateRoot, 'runtime', 'neutral-generation', 'worker.mjs'),
  ];
  try {
    for (const path of protectedFiles) { await mkdir(dirname(path), { recursive: true }); await writeFile(path, 'neutral protected custody'); }
    for (let index = 0; index < 5; index++) {
      const outDir = join(category, `run-${index}`);
      const request: CompileOperatorRequest = { entrypoint, outDir, runtimeVersionRange: '^0.1.0', handlerAbiVersion: 'archimancy.handler/v1alpha1',
        adapter: 'wasmComponent',
        portability: { deterministicBuild: true, allowEnvironmentAccess: false, allowFilesystemAccess: false,
          allowNetworkAccess: false, allowedHostImports: [],
          sourceMaps: { emit: false, includeSourceContent: false, redactPaths: true } },
      };
      const result = family === 'operator' ? await createCompilerPipeline().run(request)
        : await compileTypeKroComposition(request);
      expect(result.ok).toBe(false);
      const completed = JSON.parse(await readFile(join(outDir, '.archimancy-output-completed.json'), 'utf8'));
      expect(completed).toMatchObject({ version: 1, runId: `run-${index}`, path: outDir });
    }
    expect((await readdir(category)).sort()).toEqual(['run-2','run-3','run-4']);
    for (const path of protectedFiles) expect(await readFile(path, 'utf8')).toBe('neutral protected custody');
  } finally { await rm(root, { recursive: true, force: true }); }
});
