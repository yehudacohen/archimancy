// Dependency-free writer slot for runtime secret handles. Generated workflow
// workers import it from @archimancy/archimancy/workflow-runtime, so it must not
// pull the authoring graph or provider modules into worker bundles.

export interface ApplicationRuntimeSecretGenerationInfoValue {
  readonly secret: string;
  readonly generation: number;
  readonly storedAt: string;
}

/** What a workflow worker supplies for the handle's operations. */
export interface ApplicationRuntimeSecretWriter {
  current(secret: string): Promise<{ readonly generation: number } | undefined>;
  store(secret: string, value: unknown): Promise<ApplicationRuntimeSecretGenerationInfoValue>;
  revoke(secret: string): Promise<{
    readonly secret: string;
    readonly generations: readonly number[];
    readonly keyDestroyed: boolean;
    readonly revokedAt: string;
  }>;
}

const writerResolverSymbol = Symbol.for('@archimancy/runtime-secret-writer-resolver');

/** @internal Installed by generated workflow workers. */
export function installApplicationRuntimeSecretWriterResolver(resolver: () => ApplicationRuntimeSecretWriter | undefined): () => void {
  const previous = Reflect.get(globalThis, writerResolverSymbol);
  Reflect.set(globalThis, writerResolverSymbol, resolver);
  return () => {
    if (Reflect.get(globalThis, writerResolverSymbol) !== resolver) return;
    if (previous === undefined) Reflect.deleteProperty(globalThis, writerResolverSymbol);
    else Reflect.set(globalThis, writerResolverSymbol, previous);
  };
}

/** @internal The writer installed for the current process, if any. */
export function currentApplicationRuntimeSecretWriter(): ApplicationRuntimeSecretWriter | undefined {
  const resolver = Reflect.get(globalThis, writerResolverSymbol);
  const writer: unknown = typeof resolver === 'function' ? resolver() : undefined;
  return writer && typeof writer === 'object' && typeof Reflect.get(writer, 'store') === 'function'
    // typecast: the slot holds only writers installed through installApplicationRuntimeSecretWriterResolver.
    ? writer as ApplicationRuntimeSecretWriter : undefined;
}
