import { join } from 'node:path';
import type { BuildOptions } from 'esbuild';
import { compilerDiscoveryConfigurationPlugin } from './entrypoint-configuration-witness.js';
import type { ArtifactWitnessSession } from '../bundling/artifact-build-witnesses.js';
import { nativeCompilerDiscoveryFilePlugin } from './entrypoint-native-file-witness.js';
import { nativeCompilerDiscoveryResolutionPlugin } from './entrypoint-native-resolution-witness.js';
import { requireCompilerDiscoveryWitnessCapacity, witnessCompilerDiscoveryPlugin } from './entrypoint-discovery-witnesses.js';
import { archimancyWorkspaceSourcePlugin } from '../bundling/index.js';
import { compilerOwnedDiscoveryDependenciesPlugin } from './entrypoint-discovery-plugin.js';
import { handlerSourceMetadataPlugin } from './entrypoint-handler-instrumentation.js';
import { absoluteExternalPackagePlugin } from './runtime-entrypoint.js';
import type {CompilerDiscoveryBaselines} from './entrypoint-discovery-baselines.js';

/** @internal Canonical discovery resolver/instrumentation, shared by cold
 * evaluation and byte-only reproof. The reuse owner keeps one esbuild context
 * over these plugins, so any plugin cache must be cleared in its onStart. The optional fixed baseline is never
 * evaluated and cannot choose a resolver, plugin or filesystem capability. */
export function compilerDiscoveryBuildOptions(entrypoint: string, discoveryBundle: string,
  baseline?: CompilerDiscoveryBaselines, witness?: ArtifactWitnessSession): BuildOptions {
  const workingDirectory = process.cwd();
  const options: BuildOptions = {
      absWorkingDir: workingDirectory,
      entryPoints: [entrypoint],
      bundle: true,
      platform: 'node',
      format: 'esm',
      target: 'node22',
      nodePaths: [join(workingDirectory, 'node_modules')],
      tsconfigRaw: { compilerOptions: {} },
      outfile: discoveryBundle,
      banner: {
        js: "import { createRequire as __archimancyCreateRequire } from 'node:module'; const require = __archimancyCreateRequire(import.meta.url);",
      },
      external: ['archimancy:handler/capabilities', 'archimancy:handler/kubernetes', '@napi-rs/lzma-*', '@oxc-parser/binding-*'],
      plugins: [
        compilerOwnedDiscoveryDependenciesPlugin(),
        absoluteExternalPackagePlugin(),
        handlerSourceMetadataPlugin(entrypoint, { preserveAuthoringToolOrigin: true, ...(baseline ? { discoveryBaseline: baseline } : {}) }),
        archimancyWorkspaceSourcePlugin(),
      ].map((plugin,index) => witness ? witnessCompilerDiscoveryPlugin(plugin,witness,index) : plugin)
        .concat(witness ? [nativeCompilerDiscoveryResolutionPlugin(witness), nativeCompilerDiscoveryFilePlugin(witness)] : [])
        .map(plugin => witness ? requireCompilerDiscoveryWitnessCapacity(plugin, witness) : plugin),
    };
  if (witness) options.plugins = [...options.plugins ?? [], compilerDiscoveryConfigurationPlugin(witness, options)];
  return options;
}
