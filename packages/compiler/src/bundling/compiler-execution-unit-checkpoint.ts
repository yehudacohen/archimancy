import {build} from './compiler-esbuild-api.js';
import {compilerExecutionToolchainAssets} from './compiler-execution-toolchain-assets.js';
import {prepareCompilerExecutionUnitCheckpointCore,type CompilerExecutionUnitCheckpointObservation} from './compiler-execution-unit-checkpoint-core.js';
export type {CompilerExecutionUnitCheckpointObservation,CompilerExecutionUnitCheckpointBundleFailure} from './compiler-execution-unit-checkpoint-core.js';
export {compilerExecutionUnitCheckpointLayoutFailureObservation,compilerExecutionUnitCheckpointBundleFailureObservation} from './compiler-execution-unit-checkpoint-core.js';
/** Existing canonical workspace checkpoint. Installed v2 uses the sealed,
 * self-contained bootstrap instead of importing this executable dependency tree. */
export function prepareCompilerExecutionUnitCheckpoint(observe?:(row:CompilerExecutionUnitCheckpointObservation)=>void,options?:{readonly proofDeadlineMs?:number}){
 return prepareCompilerExecutionUnitCheckpointCore(build,compilerExecutionToolchainAssets,observe,undefined,options?.proofDeadlineMs);
}
