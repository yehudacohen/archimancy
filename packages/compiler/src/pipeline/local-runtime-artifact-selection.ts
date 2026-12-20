import { AsyncLocalStorage } from 'node:async_hooks';
import { applicationRuntimeArtifactId, type ApplicationRuntimeArtifactRole } from '@archimancy/deployment-contract';

interface ArtifactSelection {
  readonly targets: ReadonlySet<string>;
  open: boolean;
}

const selectedArtifacts = new AsyncLocalStorage<ArtifactSelection>();

/** The isolated Local compiler may emit a subset of the fully discovered
 * graph. The API compiler owns the plan and verifies exact output membership. */
export async function withLocalRuntimeArtifactSelection<T>(targets: readonly string[] | undefined, emit: () => Promise<T>): Promise<T> {
  if (!targets) return emit();
  const selection: ArtifactSelection = { targets: new Set(targets), open: true };
  try { return await selectedArtifacts.run(selection, emit); }
  finally { selection.open = false; }
}

export function localRuntimeArtifactSelectionActive(): boolean {
  return selectedArtifacts.getStore()?.open === true;
}

export function shouldEmitLocalRuntimeArtifact(role: ApplicationRuntimeArtifactRole, nodeId: string): boolean {
  const selection = selectedArtifacts.getStore();
  return !selection?.open || selection.targets.has(applicationRuntimeArtifactId({ role, nodeId }));
}
