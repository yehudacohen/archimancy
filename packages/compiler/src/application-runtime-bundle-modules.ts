import { existsSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { applicationOnDemandRuntimeAdapterCapabilities } from '@archimancy/archimancy/provider-extension-runtime';
import type { ApplicationGraph } from '@archimancy/core';
import { selectedApplicationImplementationPlanAuthority } from './application-profile-authority.js';
import { createCompressedGeneratedJsonRenderer, generatedCompressedJsonImports } from './generated-compressed-json.js';

// Framework modules a runtime bundle replaces with compiler-generated data.
// Each lookup names exact package paths, including the workspace source
// equivalent, and never matches an application file by basename.

/**
 * The framework package's `dist` directory, found from its installed
 * directory rather than its built entry, so the workspace source paths
 * resolve before (or without) a build.
 */
function archimancyDistDirectory(): string {
  const name = '@archimancy/archimancy';
  for (const base of createRequire(import.meta.url).resolve.paths(name) ?? []) {
    const directory = join(base, name);
    if (existsSync(join(directory, 'package.json'))) return join(realpathSync(directory), 'dist');
  }
  throw new Error(`${name} is not installed where the compiler resolves packages.`);
}

/** @internal The marker module of a runtime bundle: callback closures were
 * resolved and admitted at compile time, so the bundle never resolves them
 * from authoring source (packages/archimancy/src/application-compiled-runtime.ts). */
export const compiledApplicationRuntimeModule = 'export const applicationCompiledRuntime = true;\n';

/** Exact package paths of the compiled-runtime marker, including its workspace source equivalent. */
export function applicationCompiledRuntimeModulePaths(): ReadonlySet<string> {
  const directory = archimancyDistDirectory();
  const candidates = [resolve(directory, 'application-compiled-runtime.js'),
    resolve(directory, '../src/application-compiled-runtime.ts')];
  return new Set(candidates.flatMap(path => existsSync(path) ? [realpathSync(path)] : []));
}

/**
 * @internal The admitted durable task and workflow handlers of a generated
 * runtime, keyed by handler node identity. A registration replayed in that
 * runtime takes its compiled handler by reference; nothing is re-derived from
 * bundled function text. Absent handlers keep the framework's lookup default.
 */
export function admittedApplicationDurableHandlerModule(graph: ApplicationGraph | undefined): string | undefined {
  const selected = (graph?.nodes ?? []).flatMap(node => node.kind === 'taskHandler' || node.kind === 'workflowHandler'
    ? [[node.id, {
        source: node.handlerSource,
        ...(node.handlerDependencies ? { dependencies: { source: node.handlerDependencies.source, resolveDir: node.handlerDependencies.resolveDir } } : {}),
        ...(node.sourceLocation ? { location: { file: node.sourceLocation.file, line: node.sourceLocation.line, column: node.sourceLocation.column } } : {}),
      }] as const]
    : []).sort(([left], [right]) => left.localeCompare(right));
  if (!selected.length) return undefined;
  const render = createCompressedGeneratedJsonRenderer({ maximumEntries: 0, maximumBytes: 0 });
  return `${generatedCompressedJsonImports}
const entries = new Map(${render(selected)}.map(([key, value]) => [key, Object.freeze({ ...value,
  ...(value.dependencies ? { dependencies: Object.freeze(value.dependencies) } : {}),
  ...(value.location ? { location: Object.freeze(value.location) } : {}),
})]));
export function lookupAdmittedApplicationDurableHandler(handlerNodeId) { return entries.get(handlerNodeId); }
`;
}

/** Exact package paths of the admitted handler lookup, including its workspace source equivalent. */
export function applicationAdmittedDurableHandlerModulePaths(): ReadonlySet<string> {
  const directory = archimancyDistDirectory();
  const candidates = [resolve(directory, 'application-admitted-durable-handlers.js'),
    resolve(directory, '../src/application-admitted-durable-handlers.ts')];
  return new Set(candidates.flatMap(path => existsSync(path) ? [realpathSync(path)] : []));
}

/**
 * @internal The runtime adapters a generated runtime bundles: those its
 * selected implementations declare for the capabilities the framework loads on
 * demand. Each is a literal import, so the bundler includes it; the framework
 * otherwise resolves the adapter by specifier, which a bundle cannot.
 */
export function bundledApplicationRuntimeAdapterModule(graph: ApplicationGraph | undefined): string | undefined {
  const plan = graph && selectedApplicationImplementationPlanAuthority(graph);
  const onDemand = new Set(applicationOnDemandRuntimeAdapterCapabilities);
  const adapters = [...new Set((plan?.implementations ?? [])
    .filter(implementation => onDemand.has(implementation.identity.capability.interface))
    .map(implementation => implementation.runtimeAdapter))].sort();
  if (!adapters.length) return undefined;
  return `const adapters = new Map([
${adapters.map(adapter => `  [${JSON.stringify(adapter)}, () => import(${JSON.stringify(adapter)})],`).join('\n')}
]);
export function applicationBundledRuntimeAdapter(runtimeAdapter) { return adapters.get(runtimeAdapter)?.(); }
`;
}

/** Exact package paths of the bundled-adapter lookup, including its workspace source equivalent. */
export function applicationBundledRuntimeAdapterModulePaths(): ReadonlySet<string> {
  const directory = archimancyDistDirectory();
  const candidates = [resolve(directory, 'application-bundled-runtime-adapters.js'),
    resolve(directory, '../src/application-bundled-runtime-adapters.ts')];
  return new Set(candidates.flatMap(path => existsSync(path) ? [realpathSync(path)] : []));
}
