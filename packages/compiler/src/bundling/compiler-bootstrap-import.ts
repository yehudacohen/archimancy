import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {fixedCompilerExecutionUnitLocation} from './compiler-execution-unit-location.js';
/** Fixed private import bridge. Tests may replace only this execution seam;
 * the owner must validate the actual fixed bytes and loader before calling it. */
export function fixedCompilerCheckpointBootstrapFile(){return join(fixedCompilerExecutionUnitLocation().compilerPackageRoot,'dist/bootstrap/compiler-execution-checkpoint.mjs');}
// static-import-exception: loads the installed compiler file selected at runtime.
export async function importFixedCompilerCheckpointBootstrap():Promise<unknown>{return import(pathToFileURL(fixedCompilerCheckpointBootstrapFile()).href);}
// static-import-exception: loads the installed compiler file selected at runtime.
export async function importFixedCompilerCheckpointApi():Promise<unknown>{return import('esbuild');}
