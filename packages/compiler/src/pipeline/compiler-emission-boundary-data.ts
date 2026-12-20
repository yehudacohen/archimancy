// Fixed DATA vocabulary shared by emission observation and private refusal codecs.
export const compilerEmissionBoundaries = Object.freeze(['reactive-planning', 'reactive-gateway', 'reactive-projection', 'reactive-search-projection', 'reactive-stream-processor', 'reactive-schedule-control', 'reactive-feed-worker', 'artifact-source-map-policy', 'execution-file-finalization', 'reactive-stream-layout', 'reactive-stream-contracts', 'reactive-stream-callbacks', 'reactive-stream-source', 'reactive-stream-runtime-contract', 'reactive-stream-batch', 'reactive-stream-artifact', 'bundle-resolution', 'bundle-missing-export'] as const);
export type CompilerEmissionBoundary = typeof compilerEmissionBoundaries[number];
/** @internal The predicate closes over the fixed runtime-frozen vocabulary;
 * copying/rebinding an exported collection cannot replace this lookup. */
export function readCompilerEmissionBoundary(value: unknown): CompilerEmissionBoundary | undefined {
  return compilerEmissionBoundaries.find(boundary => boundary === value);
}
