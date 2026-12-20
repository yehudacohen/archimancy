import { createHash } from 'node:crypto';
import { lstat, readdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { isAbsolute, join, relative } from 'node:path';
import type { CompilerOutputRetention } from '../output-lifecycle.js';
import { observeCompilationPhase } from '../pipeline/compilation-observation.js';

export const DEFAULT_RETAINED_OUTPUT_BUDGET_BYTES = 700 * 1024 * 1024;

export interface ArtifactStorageOptions {
  /** Output lifecycle. Omitted programmatic compiler requests are retained. */
  readonly retention?: CompilerOutputRetention;
  readonly retainedOutputBudgetBytes?: number;
  /** Completed owned runs kept per disposable .archimancy category; default 3. */
  readonly maxCompletedRuns?: number;
}

export interface ArtifactInventoryEntry {
  readonly path: string;
  readonly bytes: number;
  readonly allocatedBytes?: number;
  readonly digest: string;
  readonly class: 'deploy/runtime-required' | 'diagnostic/debug' | 'build-only' | 'accidental-duplication';
  readonly retention: CompilerOutputRetention;
}

export interface ArtifactDuplicateGroup {
  readonly digest: string;
  readonly paths: readonly string[];
  readonly logicalBytes: number;
  readonly duplicateContentOpportunityBytes: number;
}

export interface ArtifactInventory {
  readonly apiVersion: 'archimancy.artifactInventory/v1alpha1';
  /** Portable receipt: the inventory root is always represented as `.`. */
  readonly root: '.';
  readonly includesReceipt: false;
  readonly retention: CompilerOutputRetention;
  readonly logicalBytes: number;
  /** Filesystem allocation where the host reports trustworthy block counts. */
  readonly allocatedBytes?: number;
  /** Bytes that could be saved if duplicate content were intentionally shared. */
  readonly duplicateContentOpportunityBytes: number;
  readonly retainedBudgetBytes: number;
  readonly entries: readonly ArtifactInventoryEntry[];
  readonly duplicateGroups: readonly ArtifactDuplicateGroup[];
}

/** Resolve the maintained finite logical-output cap before compiling or creating API state. */
export function resolveRetainedOutputBudgetBytes(value?: number): number {
  return budget(value, DEFAULT_RETAINED_OUTPUT_BUDGET_BYTES, 'retained');
}

export async function writeArtifactInventory(root: string, options: ArtifactStorageOptions = {},
  layout: { readonly portable?: true } = {}): Promise<ArtifactInventory> {
  return observeCompilationPhase('artifact-inventory', async () => {
  const rootInfo = await lstat(root);
  if (rootInfo.isSymbolicLink()) throw new Error('ARTIFACT_SYMLINK_REJECTED: root');
  if (!rootInfo.isDirectory()) throw new Error('ARTIFACT_ROOT_NOT_DIRECTORY: root');
  const resolvedRoot = await realpath(root);
  if (!isAbsolute(resolvedRoot)) throw new Error('Artifact inventory root must be absolute.');
  const retention = outputRetention(options.retention);
  const inventoryPath = join(resolvedRoot, 'artifact-inventory.json');
  await assertStableInventoryRetention(inventoryPath, retention);
  const retainedBudgetBytes = resolveRetainedOutputBudgetBytes(options.retainedOutputBudgetBytes);
  const entries: ArtifactInventoryEntry[] = [];
  await collect(resolvedRoot, resolvedRoot, entries, retention, layout.portable !== true);
  entries.sort((left, right) => left.path.localeCompare(right.path));
  const groups = new Map<string, { paths: string[]; bytes: number }>();
  for (const entry of entries) {
    const group = groups.get(entry.digest) ?? { paths: [], bytes: entry.bytes };
    group.paths.push(entry.path);
    groups.set(entry.digest, group);
  }
  const duplicateGroups = [...groups.entries()]
    .filter(([, group]) => group.paths.length > 1)
    .map(([digest, group]) => ({ digest, paths: group.paths, logicalBytes: group.bytes * group.paths.length, duplicateContentOpportunityBytes: group.bytes * (group.paths.length - 1) }))
    .sort((left, right) => right.logicalBytes - left.logicalBytes);
  const logicalBytes = entries.reduce((sum, entry) => sum + entry.bytes, 0);
  const allocatedValues = entries.map((entry) => entry.allocatedBytes).filter((value): value is number => value !== undefined);
  const allocatedBytes = allocatedValues.length === entries.length ? allocatedValues.reduce((sum, value) => sum + value, 0) : undefined;
  const duplicateContentOpportunityBytes = duplicateGroups.reduce((sum, group) => sum + group.duplicateContentOpportunityBytes, 0);
  if (retention === 'retained' && logicalBytes > retainedBudgetBytes) throw new Error(`ARTIFACT_RETENTION_BUDGET_EXCEEDED: measured logical bytes ${logicalBytes} exceed retained budget ${retainedBudgetBytes}.`);
  const inventory: ArtifactInventory = { apiVersion: 'archimancy.artifactInventory/v1alpha1', root: '.', includesReceipt: false, retention, logicalBytes, ...(allocatedBytes === undefined ? {} : { allocatedBytes }), duplicateContentOpportunityBytes, retainedBudgetBytes, entries, duplicateGroups };
  await writeFile(inventoryPath, `${JSON.stringify(inventory, null, 2)}\n`, { mode: 0o600 });
  return inventory;

  });
}

async function collect(root: string, directory: string, entries: ArtifactInventoryEntry[], retention: CompilerOutputRetention,
  measureAllocation: boolean): Promise<void> {
  for (const item of await readdir(directory, { withFileTypes: true })) {
    if (directory === root && item.name === 'artifact-inventory.json') continue;
    const path = join(directory, item.name);
    const relativePath = relative(root, path).replaceAll('\\', '/');
    const linkInfo = await lstat(path);
    if (linkInfo.isSymbolicLink()) throw new Error(`ARTIFACT_SYMLINK_REJECTED: ${relativePath}`);
    if (linkInfo.isDirectory()) { await collect(root, path, entries, retention, measureAllocation); continue; }
    if (!linkInfo.isFile()) throw new Error(`ARTIFACT_SPECIAL_FILE_REJECTED: ${relativePath}`);
    const actualPath = await realpath(path);
    if (actualPath !== path) throw new Error(`ARTIFACT_REPLACED_PATH_REJECTED: ${relativePath}`);
    const content = await readFile(path);
    const fileInfo = await stat(path);
    const bytes = fileInfo.size;
    const digest = `sha256:${createHash('sha256').update(content).digest('hex')}`;
    const allocatedBytes = measureAllocation && Number.isSafeInteger(fileInfo.blocks) ? fileInfo.blocks * 512 : undefined;
    entries.push({ path: relativePath, bytes, ...(allocatedBytes === undefined ? {} : { allocatedBytes }), digest, class: classify(relativePath), retention });
  }
}

// typecast-boundary: JSON and filesystem errors are runtime trust boundaries validated below.
async function assertStableInventoryRetention(inventoryPath: string, retention: CompilerOutputRetention): Promise<void> {
  let source: string;
  try {
    const inventoryInfo = await lstat(inventoryPath);
    if (inventoryInfo.isSymbolicLink()) throw new Error('ARTIFACT_SYMLINK_REJECTED: artifact-inventory.json');
    if (!inventoryInfo.isFile()) throw new Error('ARTIFACT_SPECIAL_FILE_REJECTED: artifact-inventory.json');
    if (await realpath(inventoryPath) !== inventoryPath) throw new Error('ARTIFACT_REPLACED_PATH_REJECTED: artifact-inventory.json');
    source = await readFile(inventoryPath, 'utf8');
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw cause;
  }
  let current: unknown;
  try {
    current = JSON.parse(source);
  } catch (cause) {
    throw new Error('ARTIFACT_INVENTORY_INVALID: existing artifact inventory is not valid JSON.', { cause });
  }
  if (typeof current !== 'object' || current === null || (current as { apiVersion?: unknown }).apiVersion !== 'archimancy.artifactInventory/v1alpha1') {
    throw new Error('ARTIFACT_INVENTORY_INVALID: existing artifact inventory has an unsupported identity.');
  }
  // Inventories emitted before lifecycle awareness contained retained entries only.
  const currentRetention = outputRetention((current as { retention?: CompilerOutputRetention }).retention ?? 'retained');
  if (currentRetention !== retention) {
    throw new Error(`ARTIFACT_RETENTION_CHANGE_REJECTED: existing inventory is ${currentRetention}; requested ${retention}.`);
  }
}

function classify(path: string): ArtifactInventoryEntry['class'] {
  if (path === 'artifact-inventory.json' || path === 'retained-debug-capsule.json') return 'diagnostic/debug';
  if (path.endsWith('.map') || path.endsWith('.mjs.map.gz') || path.endsWith('esbuild-meta.json') || path.endsWith('esbuild-meta.json.gz')) return 'diagnostic/debug';
  if (path.endsWith('.generated.ts') || path.endsWith('.generated.ts.gz')) return 'build-only';
  return 'deploy/runtime-required';
}

function budget(value: number | undefined, fallback: number, name: string): number {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || value < 0) throw new Error(`Invalid ${name} artifact budget: expected a non-negative safe integer byte count.`);
  return value;
}

function outputRetention(value: CompilerOutputRetention | undefined): CompilerOutputRetention {
  const retention = value ?? 'retained';
  if (retention !== 'ephemeral' && retention !== 'retained') throw new Error(`Unsupported artifact output retention ${String(retention)}; use ephemeral or retained.`);
  return retention;
}
