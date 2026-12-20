import { join, resolve } from 'node:path';
import { type ApplicationRuntimeArtifact, parseApplicationRuntimeExecutionFiles } from '@archimancy/deployment-contract';
import { snapshotLocalRuntimePreflightInput, type LocalRuntimePreflightInput } from './local-runtime-preflight-process.js';

/** Exact parser work list only. The original inventory/byte owner must verify
 * the complete declared contract before AND after dispatch. A file-table DTO
 * does not become source, publication, unit, native or execution authority. */
export function runtimeArtifactPreflightInputs(artifact: ApplicationRuntimeArtifact, applicationEntrypoint?: string): readonly LocalRuntimePreflightInput[] {
  const workload = `${artifact.role}:${artifact.nodeId}`, container = artifact.container;
  if (container?.executionFiles?.apiVersion !== 'archimancy.runtimeExecutionFiles/v2alpha1')
    return Object.freeze([snapshotLocalRuntimePreflightInput({ workload, source: artifact.source, digest: artifact.digest })]);
  const contract = parseApplicationRuntimeExecutionFiles(container.executionFiles);
  const entry = contract?.files.find(file => file.kind === 'entrypoint');
  if (!contract || !entry || join(container.contextPath, entry.path) !== artifact.source || entry.digest !== artifact.digest)
    throw Error('COMPILER_RUNTIME_EXECUTION_FILES_INVALID');
  const code = contract.files.filter(file => file.kind === 'entrypoint' || file.kind === 'module');
  const allowedModuleFiles = Object.freeze(code.map(file => join(container.contextPath, file.path)));
  return Object.freeze(code.map((file, index) => snapshotLocalRuntimePreflightInput({
    workload: workload + ':module-' + index, source: join(container.contextPath, file.path), digest: file.digest,
    expectedBytes: file.bytes, importRoot: container.contextPath, allowedModuleFiles,
    ...(applicationEntrypoint ? { nativePackageOwner: resolve(applicationEntrypoint) } : {}),
  })));
}

/** A chunk that several workloads of one family load is parsed once, against
 * the modules every one of those workloads carries: its imports then lie in
 * each workload's own closure. Other inputs pass through unchanged. */
export function mergeSharedModulePreflightInputs(inputs: readonly LocalRuntimePreflightInput[]): readonly LocalRuntimePreflightInput[] {
  const merged = new Map<string, LocalRuntimePreflightInput>(), result: (LocalRuntimePreflightInput | string)[] = [];
  for (const input of inputs) {
    if (!input.allowedModuleFiles || !input.importRoot) { result.push(input); continue; }
    const key = JSON.stringify([input.source, input.digest, input.expectedBytes ?? null, input.importRoot, input.nativePackageOwner ?? null]);
    const prior = merged.get(key);
    if (!prior) { merged.set(key, input); result.push(key); continue; }
    const allowed = new Set(input.allowedModuleFiles);
    merged.set(key, snapshotLocalRuntimePreflightInput({ ...prior, allowedModuleFiles: (prior.allowedModuleFiles ?? []).filter(path => allowed.has(path)) }));
  }
  return Object.freeze(result.map(row => typeof row === 'string' ? merged.get(row) ?? fail() : row));
}
const fail = (): never => { throw Error('COMPILER_RUNTIME_EXECUTION_FILES_INVALID'); };
