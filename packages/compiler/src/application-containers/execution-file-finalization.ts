import { AsyncLocalStorage } from 'node:async_hooks';
import { withCompilerEmissionBoundary } from '../pipeline/compilation-failure-phase.js';
import { lstat, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { applyGeneratedApplicationArtifactSourceMapPolicy } from '../generated-application-source-map-policy.js';
import type { GeneratedApplicationContainerArtifact } from './index.js';
import { assertGeneratedRuntimeExecutionFilesCurrent, generatedRuntimeExecutionFilesFailureDetails } from './execution-files.js';

interface Artifact { readonly container: GeneratedApplicationContainerArtifact; readonly manifestPath: string; }
interface Finalization { readonly root: string; readonly sourceMaps: { readonly emit: boolean }; nextIndex: number; }
const scope = new AsyncLocalStorage<Finalization>();

/** @internal Compiler-owned policy only. Standalone emitters retain diagnostics
 * unless their caller explicitly supplies the same compilation policy. */
export function withGeneratedExecutionFileFinalization<T>(root: string, sourceMaps: { readonly emit: boolean }, run: () => Promise<T>): Promise<T> {
  return scope.run({ root, sourceMaps: { emit: sourceMaps.emit }, nextIndex: 0 }, run);
}

/** Called after one artifact's manifest and selected files have been written,
 * before later emission batches/families. Present contracts never degrade. */
export async function finalizeGeneratedExecutionArtifact<T extends Artifact>(artifact: T): Promise<T> {
  return withCompilerEmissionBoundary('execution-file-finalization', async () => {
    const current = scope.getStore();
    if (current) {
      const index = current.nextIndex++;
      // The selected map policy also applies to ordinary workers whose optional
      // execution-file contract is absent. Do not retain their transient maps
      // until the final whole-application pass or later emission batches.
      if (!current.sourceMaps.emit) {
        const root = resolve(current.root), directory = resolve(dirname(artifact.manifestPath));
        const location = relative(root, directory);
        if (isAbsolute(location) || location === '..' || location.startsWith(`..${sep}`)) {
          throw new Error('GENERATED_ARTIFACT_SOURCE_MAP_ROOT_INVALID');
        }
        try {
          const rootInfo = await lstat(root), canonicalRoot = await realpath(root);
          if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()
            || await realpath(directory) !== resolve(canonicalRoot, location)) {
            throw new Error('GENERATED_ARTIFACT_SOURCE_MAP_ROOT_INVALID');
          }
        } catch { throw new Error('GENERATED_ARTIFACT_SOURCE_MAP_ROOT_INVALID'); }
        await applyGeneratedApplicationArtifactSourceMapPolicy(directory, current.sourceMaps);
      }
      // Present contracts still require the exact original verification; an
      // omitted contract gains no execution or currentness eligibility here.
      await assertFinalizedGeneratedExecutionArtifact(artifact, current.root, index, 'post-policy');
    }
    return artifact;
  });
}

/** Repeated after debug packing, which may remove diagnostic-only files. The
 * final parent inventory still independently re-proves the untrusted handoff. */
export async function assertFinalizedGeneratedExecutionArtifact(artifact: Artifact, root: string, index: number,
  stage: 'post-policy' | 'post-packing'): Promise<void> {
  const contract = artifact.container.executionFiles;
  if (!contract) return;
  try { await assertGeneratedRuntimeExecutionFilesCurrent(artifact.container.contextPath, root, contract); }
  catch (cause) {
    const details = generatedRuntimeExecutionFilesFailureDetails(cause);
    if (!details) throw cause;
    // No raw nested cause or path; index is the completion ordinal in this
    // emission scope (the final inventory reports its own manifest index).
    const context = Object.freeze({ family: 'reactive', index, stage, ...details });
    throw Object.assign(new Error(`LOCAL_RUNTIME_EXECUTION_FILES_INVALID: family=reactive index=${index} stage=${stage} check=${details.check} kind=${details.memberKind ?? 'context'}`),
      { code: 'LOCAL_RUNTIME_EXECUTION_FILES_INVALID', context });
  }
}
