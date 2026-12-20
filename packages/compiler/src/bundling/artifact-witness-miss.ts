/** Closed path-free witness result DATA. Safe for pre-bootstrap diagnostics;
 * no filesystem/compiler imports, exception traversal or authority. */
// typecast: immutable literal-only diagnostic labels, not an identity, filesystem or unit assertion.
export const artifactWitnessMisses = Object.freeze([
  'input-changed', 'probe-changed', 'symlink-changed', 'virtual-changed',
  'resolution-changed', 'supplier-changed', 'options-changed', 'output-corrupt', 'witness-bound',
  'read-indeterminate', 'configuration-unclosed', 'resolution-unclosed', 'plugin-unclosed',
] as const);
export type ArtifactWitnessMiss = typeof artifactWitnessMisses[number];
const missCodes: ReadonlySet<string> = new Set(artifactWitnessMisses);
export function isArtifactWitnessMiss(value: unknown): value is ArtifactWitnessMiss {
  return typeof value === 'string' && missCodes.has(value);
}
