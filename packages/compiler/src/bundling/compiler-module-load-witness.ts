import { ArtifactWitnessSession } from './artifact-build-witnesses.js';
import { createCompilerModuleLoadWitnessWithSession } from './compiler-module-load-witness-core.js';
export type { CompilerModuleLoadObservation } from './compiler-module-load-witness-core.js';

/** @internal Existing component factory; full process startup uses the same
 * observer core with its bounded deferred session before supplier imports. */
export function createCompilerModuleLoadWitness(): ReturnType<typeof createCompilerModuleLoadWitnessWithSession> {
  return createCompilerModuleLoadWitnessWithSession(new ArtifactWitnessSession());
}
