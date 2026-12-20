// typecast-file-boundary: preserves the existing policy; JSON manifests are narrowed before rewriting and filesystem errors are inspected only for ENOENT.
import type { Dirent } from 'node:fs';
import { lstat, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { withCompilerEmissionBoundary } from './pipeline/compilation-failure-phase.js';
import type { createRetainedDebugCapsuleWriter } from './artifacts/retained-debug-capsule.js';

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

const generatedApplicationArtifactDirectories = [
  'agents',
  'http',
  'jobs',
  'lakehouse-publishers',
  'managed-models',
  'mcp',
  'processors',
  'reactive',
  'satellite-hubs',
  'workflows',
  'application-host',
] as const;

/**
 * Enforce the application source-map policy at the final TypeKro emission
 * boundary, reusing the same rules for early per-artifact finalization. Application emitters are intentionally independently usable and
 * therefore retain normal esbuild diagnostics by default; a profile that
 * disables maps must apply that policy to every generated application runtime,
 * not only to the operator handler bundle. Runtime manifests are scrubbed in
 * the same transaction so they never advertise a diagnostic file that was not
 * retained.
 */
export async function applyGeneratedApplicationSourceMapPolicy(
  outDir: string,
  sourceMaps: { readonly emit: boolean },
): Promise<void> {
  if (sourceMaps.emit) return;
  const outputRoot = await sourceMapOutputRoot(outDir);
  if (!outputRoot) return;
  await removeGeneratedApplicationSourceMaps(generatedApplicationArtifactDirectories.map(directory => join(outputRoot, directory)));
}

/** @internal Finalize only a completed family before the next emitter retains more output. */
export async function emitGeneratedApplicationFamilyWithSourceMapPolicy<T>(
  outDir: string,
  family: typeof generatedApplicationArtifactDirectories[number],
  sourceMaps: { readonly emit: boolean },
  emit: () => Promise<T>,
  retainedDebug?: Pick<ReturnType<typeof createRetainedDebugCapsuleWriter>, 'packFamilyMetafiles'>,
): Promise<T> {
  const retainMaps = sourceMaps.emit;
  if (typeof retainMaps !== 'boolean' || !generatedApplicationArtifactDirectories.some(directory => directory === family)) {
    throw new Error('Generated application source-map policy requires a known family and boolean policy.');
  }
  const result = await emit();
  if (!retainMaps) await withCompilerEmissionBoundary('artifact-source-map-policy', async () => {
    const outputRoot = await sourceMapOutputRoot(outDir);
    if (outputRoot) await removeGeneratedApplicationSourceMaps([join(outputRoot, family)]);
  });
  await retainedDebug?.packFamilyMetafiles(family);
  return result;
}

async function sourceMapOutputRoot(outDir: string): Promise<string | undefined> {
  const outputRoot = resolve(outDir);
  let outputStat: Awaited<ReturnType<typeof lstat>>;
  try {
    outputStat = await lstat(outputRoot);
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw cause;
  }
  if (!outputStat.isDirectory() || outputStat.isSymbolicLink()) {
    throw new Error(`Generated application source-map policy requires an owned, non-symlink output root: ${outputRoot}`);
  }
  return outputRoot;
}

/** @internal Same policy and link checks, scoped to one completed emitter directory. */
export async function applyGeneratedApplicationArtifactSourceMapPolicy(directory: string, sourceMaps: { readonly emit: boolean }): Promise<void> {
  if (!sourceMaps.emit) await withCompilerEmissionBoundary('artifact-source-map-policy', () => removeGeneratedApplicationSourceMaps([resolve(directory)]));
}

async function removeGeneratedApplicationSourceMaps(roots: readonly string[]): Promise<void> {
  const maps: string[] = [];
  const manifests: Array<{ readonly path: string; readonly value: Record<string, unknown> }> = [];
  for (const root of roots) {
    let entries: readonly Dirent[];
    try {
      const rootStat = await lstat(root);
      if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) {
        throw new Error(`Generated application source-map policy requires an owned, non-symlink runtime root: ${root}`);
      }
      entries = await readdir(root, { withFileTypes: true, recursive: true });
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code === 'ENOENT') continue;
      throw cause;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) {
        throw new Error(`Generated application source-map policy rejects a nested symlink: ${join(entry.parentPath, entry.name)}`);
      }
      if (!entry.isFile()) continue;
      const path = join(entry.parentPath, entry.name);
      if (entry.name.endsWith('.map')) {
        maps.push(path);
        continue;
      }
      if (!entry.name.endsWith('.manifest.json')) continue;
      manifests.push({ path, value: JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown> });
    }
  }
  for (const path of maps) await rm(path, { force: true });
  for (const { path, value } of manifests) {
    const spec = value.spec;
    if (!isRecord(spec)) continue;
    const runtime = spec.runtime;
    if (!isRecord(runtime)) continue;
    const { sourceMap: _sourceMap, ...runtimeWithoutSourceMap } = runtime;
    await writeFile(path, `${JSON.stringify({ ...value, spec: { ...spec, runtime: runtimeWithoutSourceMap } }, null, 2)}\n`);
  }
}
