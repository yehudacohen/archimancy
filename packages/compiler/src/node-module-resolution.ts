import type { Plugin } from 'esbuild';
import { realpath } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { basename, dirname, join, resolve } from 'node:path';

/**
 * Module roots available to compiler-authored generated entrypoints.
 *
 * Application dependencies resolve from the selected application workspace. Dependencies
 * imported solely by generated source resolve from the compiler package that
 * owns those imports. This keeps generated implementation details out of an
 * application's direct dependency manifest and works from both src/ and dist/.
 */
export function generatedRuntimeNodePaths(cwd = process.cwd()): readonly string[] {
  const compilerRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  return [...new Set([
    ...applicationNodeModulePaths(cwd),
    join(compilerRoot, 'node_modules'),
    ...containingNodeModules(compilerRoot),
  ])];
}

/**
 * Resolve generated reactive framework imports at the selected application.
 * Esbuild checks the generated importer's ancestors before nodePaths, so an
 * output directory under another application can shadow even the correct
 * fallback roots. Authored and transitive imports keep their own importers.
 */
export async function generatedReactiveDependencies(
  applicationEntrypoint: string, generatedEntrypoints: readonly string[],
  selectedPackage?: string,
): Promise<{ nodePaths: string[]; plugin: Plugin }> {
  const [importer, entries] = await Promise.all([
    realpath(applicationEntrypoint), Promise.all(generatedEntrypoints.map(path => realpath(path))),
  ]);
  const resolveDir = dirname(importer);
  const generated = new Set(entries);
  const resolving = {};
  const plugin: Plugin = {
    name: 'archimancy-generated-reactive-framework-resolution',
    setup(build) {
      build.onResolve({ filter: /^[a-z@]/, namespace: 'file' }, async args => {
        const selected = args.path === selectedPackage;
        if (args.pluginData === resolving || !generated.has(args.importer)
          || (!selected && !args.path.startsWith('@archimancy/'))) return undefined;
        const result = await build.resolve(args.path, {
          importer, resolveDir, namespace: args.namespace, kind: args.kind, with: args.with, pluginData: resolving,
        });
        if (selected && (result.external || !result.path || result.namespace !== 'file')) {
          return { errors: [{ text: 'LOCAL_MEMBER_SLOT_PROVIDER_PACKAGE_UNRESOLVED' }] };
        }
        return result;
      });
    },
  };
  return { nodePaths: [...generatedRuntimeNodePaths(resolveDir)], plugin };
}

/** Generated files live outside the authored source tree. Preserve the source
 * importer's ordinary nearest-first Node ancestry before compiler-owned roots;
 * looking only beside a nested entrypoint misses the project's dependencies. */
export function applicationNodeModulePaths(start: string): readonly string[] {
  const paths: string[] = [];
  let current = resolve(start);
  for (;;) {
    if (basename(current) !== 'node_modules') paths.push(join(current, 'node_modules'));
    const parent = dirname(current);
    if (parent === current) return paths;
    current = parent;
  }
}

/** Match the owning package's normal Node lookup boundary when it is installed. */
function containingNodeModules(packageRoot: string): readonly string[] {
  let current = packageRoot;
  while (true) {
    if (basename(current) === 'node_modules') return [current];
    const parent = dirname(current);
    if (parent === current) return [];
    current = parent;
  }
}

/**
 * Generated standalone Node artifacts bundle a vendor's declared ESM entry
 * before its legacy main entry, matching the generated handler resolver.
 * Browser fields are excluded. Authored discovery keeps installed Node resolution.
 */
export function generatedNodeRuntimeMainFields(): string[] { return ['module', 'main']; }

/** Standalone ESM has no CommonJS globals. Esbuild preserves lexically bound
 * CommonJS wrapper parameters; only free vendor feature probes are replaced. */
export function generatedEsmGlobalDefinitions(): Readonly<Record<string, string>> {
  return { module: 'undefined', exports: 'undefined' };
}
