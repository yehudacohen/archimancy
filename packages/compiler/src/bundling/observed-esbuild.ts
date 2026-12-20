import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { type BuildOptions, type BuildResult, build as esbuildBuild } from './compiler-esbuild-api.js';
import { observeCompilationPhase } from '../pipeline/compilation-observation.js';

export interface BundlingObservation { readonly index: number; readonly entryCount: number; readonly outputPathDigest: string; readonly durationMs: number; readonly queueMs?: number; readonly purpose?: 'discovery' | 'emission' | 'source-reproof'; }
interface Scope { index: number; queue: Promise<void>; readonly observe: (row: BundlingObservation) => void;
  readonly started?: ((index: number) => void) | undefined; readonly finished?: ((index: number) => void) | undefined; closed: boolean; }
const active = new AsyncLocalStorage<Scope>();
const purpose = new AsyncLocalStorage<'discovery' | 'emission' | 'source-reproof'>();
/** @internal Fixed source phase label, never an application identifier. */
export function withCompilerBuildPurpose<T>(value: 'discovery' | 'source-reproof', use: () => Promise<T>): Promise<T> { return purpose.run(value, use); }
/** @internal Native compiler child serializes maintained build invocations.
 * Multiple entrypoints in one call share cost; CLI/cloud remain unchanged. */
export async function withBundlingObservation<T>(observe: (row: BundlingObservation) => void, use: () => Promise<T>, started?: (index: number) => void, finished?: (index: number) => void): Promise<T> {
  const scope: Scope = { index: 0, queue: Promise.resolve(), observe, started, finished, closed: false };
  try { return await active.run(scope, use); } finally { scope.closed = true; }
}
/** Same maintained esbuild arguments/results; child queue and numeric diagnostics. */
export function build<T extends BuildOptions>(options: T & { [Key in Exclude<keyof T, keyof BuildOptions>]: never }): Promise<BuildResult<T>> {
  const scope = active.getStore();
  if (!scope || scope.closed) return observeCompilationPhase('bundling', () => esbuildBuild<T>(options));
  const buildPurpose = purpose.getStore() ?? 'emission';
  const index = scope.index++, queuedAt = performance.now(), previous = scope.queue;
  let release: () => void = () => {};
  scope.queue = new Promise<void>(resolve => { release = resolve; });
  return previous.then(async () => {
    const startedAt = performance.now();
    try { scope.started?.(index); } catch { /* Passive observer. */ }
    try { return await observeCompilationPhase('bundling', () => esbuildBuild<T>(options)); }
    finally {
      // Lifecycle pairing is independent of the bounded passive row inventory.
      try { scope.finished?.(index); } catch { /* Passive observer. */ }
      if (!scope.closed && index < 256) {
        const entryCount = options.entryPoints ? Object.keys(options.entryPoints).length : options.stdin ? 1 : 0;
        const outputs = options.outfile ? [options.outfile] : options.outdir ? [options.outdir] : [];
        const row = Object.freeze({ index, entryCount, purpose: buildPurpose, outputPathDigest: 'sha256:' + createHash('sha256').update(JSON.stringify(outputs.sort())).digest('hex'),
          durationMs: Math.round(Math.max(0, performance.now() - startedAt) * 1000) / 1000,
          queueMs: Math.round(Math.max(0, startedAt - queuedAt) * 1000) / 1000 });
        try { scope.observe(row); } catch { /* Observer cannot change esbuild outcome. */ }
      }
      release();
    }
  });
}
