/**
 * @internal This module exports only the lookup: a generated runtime bundle
 * replaces this exact framework-owned module with its selected implementations' on-demand adapters, keyed by the
 * runtime adapter each implementation declares. Discovery and every other
 * context return undefined and load the adapter by specifier.
 */
export function applicationBundledRuntimeAdapter(_runtimeAdapter: string): Promise<unknown> | undefined {
  return undefined;
}
