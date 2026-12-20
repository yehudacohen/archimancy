/** Directory, relative to a family root, that holds the code its workloads share. */
export const runtimeSharedChunkDirectory = 'shared';
/**
 * A shared chunk's path relative to its family root: `shared/<pass>/chunk-<hash>.mjs`. Each bundling pass writes
 * under its own `<pass>` (a digest of its workload set), because esbuild names a chunk only within one build: two
 * passes into one family (for example its gateways and its stream processors) can emit the same chunk name with
 * different bytes, and the second would overwrite a chunk the first pass's workloads load and have digested.
 */
export const runtimeSharedChunkPathPattern = /^shared\/[a-f0-9]{12}\/chunk-[A-Z0-9]+\.mjs$/u;
