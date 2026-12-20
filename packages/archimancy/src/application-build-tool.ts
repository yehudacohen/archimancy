// typecast-file-boundary: The dynamically loaded esbuild module is validated
// before restoring its published generic API; no application value crosses
// this authoring-only module boundary unchecked.
import { createRequire } from 'node:module';
import { isProxy } from 'node:util/types';
import type {
  BuildOptions,
  BuildResult,
  TransformOptions,
  TransformResult,
} from 'esbuild';

export type ApplicationBuildToolFailurePhase = 'module-load' | 'api-shape' | 'transform-call';
const failures = new WeakMap<object, ApplicationBuildToolFailurePhase>();
function recordFailure(cause: unknown, phase: ApplicationBuildToolFailurePhase): void {
  if (cause !== null && (typeof cause === 'object' || typeof cause === 'function')
    && !isProxy(cause) && !failures.has(cause)) failures.set(cause, phase);
}
/** @internal Exact Source-caught identity only; no message/code/cause inspection. */
export function applicationBuildToolFailurePhase(cause: unknown): ApplicationBuildToolFailurePhase | undefined {
  return cause !== null && (typeof cause === 'object' || typeof cause === 'function')
    && !isProxy(cause) ? failures.get(cause) : undefined;
}

interface ApplicationBuildTool {
  readonly buildSync: typeof import('esbuild').buildSync;
  readonly transformSync: (
    input: string,
    options?: TransformOptions,
  ) => TransformResult;
}

let loadedApplicationBuildTool: ApplicationBuildTool | undefined;

function applicationBuildTool(): ApplicationBuildTool {
  if (loadedApplicationBuildTool) return loadedApplicationBuildTool;
  // Keep the authoring-only tool opaque to generated application bundlers.
  // A literal require causes esbuild to recursively bundle its worker runtime
  // into each operation image, even though compilation is already complete.
  let loaded: Partial<ApplicationBuildTool>;
  try {
    // Discovery may bundle this facade into a temporary application module.
    // Resolve the owning package's normal public self-entry lazily: generated
    // workloads which never compile callbacks need no authoring dependency.
    const requireApplicationBuildTool = createRequire(import.meta.resolve('@archimancy/archimancy'));
    loaded = requireApplicationBuildTool(['es', 'build'].join('')) as Partial<ApplicationBuildTool>;
  } catch (cause) { recordFailure(cause, 'module-load'); throw cause; }
  try {
    if (typeof loaded.buildSync !== 'function' || typeof loaded.transformSync !== 'function') {
      throw new Error('Application callback compilation requires the esbuild authoring dependency.');
    }
  } catch (cause) { recordFailure(cause, 'api-shape'); throw cause; }
  loadedApplicationBuildTool = loaded as ApplicationBuildTool;
  return loadedApplicationBuildTool;
}

export function applicationBuildSync<T extends BuildOptions>(
  options: T,
): BuildResult<T> {
  // typecast: the wrapper preserves esbuild's generic write/metafile result
  // relationship; SameShape is an excess-property helper on the direct API.
  return applicationBuildTool().buildSync(options as never) as BuildResult<T>;
}

export function applicationTransformSync(
  input: string,
  options?: TransformOptions,
): TransformResult {
  const tool = applicationBuildTool();
  try { return tool.transformSync(input, options); }
  catch (cause) { recordFailure(cause, 'transform-call'); throw cause; }
}
