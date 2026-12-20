import type { BuildOptions } from 'esbuild';
import type { ArtifactWitnessSession } from '../bundling/artifact-build-witnesses.js';
import { compilerBuildConfigurationPlugin } from '../bundling/compiler-build-configuration-witness.js';

export function compilerDiscoveryConfigurationPlugin(witness: ArtifactWitnessSession, canonical: BuildOptions) {
  return compilerBuildConfigurationPlugin(witness, canonical, 'discovery');
}
