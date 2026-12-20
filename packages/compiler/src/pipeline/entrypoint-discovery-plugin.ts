import { dirname } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

import type { Plugin } from 'esbuild';

/** Keeps compiler-owned dependencies anchored to the compiler during discovery. */
export function compilerOwnedDiscoveryDependenciesPlugin(): Plugin {
  const compilerDirectory = dirname(fileURLToPath(import.meta.url));
  const resolvingCompilerDependency = Object.freeze({ compilerOwnedDiscoveryDependency: true });
  return {
    name: 'archimancy-compiler-owned-discovery-dependencies',
    setup(buildContext) {
      buildContext.onResolve(
        { filter: /^(?:@archimancy\/compiler(?:\/.*)?|esbuild|typekro(?:\/.*)?)$/ },
        async (args) => {
          // Compiler-owned externals execute under Node, outside the discovery
          // bundle. Resolve the self export with Node before a workspace source
          // alias can turn the installed helper into an uncompiled TS external.
          if (args.path === '@archimancy/compiler' || args.path.startsWith('@archimancy/compiler/')) {
            try {
              return { path: createRequire(import.meta.url).resolve(args.path), external: true };
            } catch {
              return { errors: [{ text: 'COMPILER_OWNED_DISCOVERY_DEPENDENCY_UNRESOLVED' }] };
            }
          }
          // Other resolvers preserve and extend pluginData while resolving
          // vendor packages. The marker must survive that copy; object
          // identity would let the two resolvers recursively invoke each other.
          if (args.pluginData && typeof args.pluginData === 'object'
            && Reflect.get(args.pluginData, 'compilerOwnedDiscoveryDependency') === true) return undefined;
          const resolved = await buildContext.resolve(args.path, {
            kind: args.kind,
            resolveDir: compilerDirectory,
            pluginData: resolvingCompilerDependency,
          });
          if (resolved.errors.length > 0) return { errors: resolved.errors };
          return {
            // The discovery bundle executes below the application directory.
            // Anchor compiler implementation externals to this compiler module.
            path: resolved.path,
            external: true,
          };
        },
      );
    },
  };
}
