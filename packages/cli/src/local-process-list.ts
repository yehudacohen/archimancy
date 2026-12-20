import type { ApplicationLocalProcessManifest } from '@archimancy/deployment-contract';

/**
 * The processes a Ready Local run spawned, from its process manifest: one
 * line per process with its kind and logical name (the layout group or the
 * authored unit), and the units it hosts when those differ from that name.
 */
export function formatLocalProcessList(manifest: Pick<ApplicationLocalProcessManifest, 'processes'>): string[] {
  const { processes } = manifest;
  if (!processes.length) return [];
  const width = Math.max(...processes.map(process => process.kind.length));
  return [`Processes (${processes.length}):`, ...processes.map(process => {
    const hosted = process.units.length === 1 && process.units[0] === process.group ? '' : `  hosts ${process.units.join(', ')}`;
    return `  ${process.kind.padEnd(width)}  ${process.group}${hosted}`;
  })];
}
