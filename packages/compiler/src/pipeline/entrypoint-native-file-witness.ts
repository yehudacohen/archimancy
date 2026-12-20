import type { ArtifactWitnessSession } from '../bundling/artifact-build-witnesses.js';
import { nativeCompilerBuildFilePlugin } from '../bundling/native-build-file-witness.js';

/** @internal Retain the cold discovery observer and its original policy. */
export function nativeCompilerDiscoveryFilePlugin(witness: ArtifactWitnessSession) {
  return nativeCompilerBuildFilePlugin(witness, 'discovery');
}
