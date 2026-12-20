/** @internal Private correspondence DATA only; validation/custody belongs to
 * each owning producer. Shared exact wire for consumed callback and fresh replay. */
interface Query { readonly specifier: string; readonly importer: string; readonly resolveDir: string; readonly kind: string; }
interface Outcome { readonly path: string; readonly namespace: string; readonly suffix: string; readonly external: boolean; readonly sideEffects: boolean; }
export function applicationBuildResolutionQueryKey(query: Query): string {
  return JSON.stringify(['esbuild-resolve/v1', query.specifier, query.importer, query.resolveDir, query.kind]);
}
export function applicationBuildResolutionWire(query: Query, outcome: Outcome) {
  return Object.freeze({ query: applicationBuildResolutionQueryKey(query),
    outcome: JSON.stringify([outcome.path, outcome.namespace, outcome.suffix, outcome.external, outcome.sideEffects]) });
}
