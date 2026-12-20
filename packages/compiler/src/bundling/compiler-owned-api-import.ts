import {pathToFileURL} from 'node:url';
import {reproveCompilerOwnedToolchain,type CompilerOwnedToolchainUse} from './compiler-owned-toolchain-artifact.js';
/** Private exact-use import bridge. A path or DTO never selects executable code.
 * The caller must already hold its exact registered observer and joined owner.
 * Tests replace only this seam with a non-executing module adapter. */
export async function importCompilerOwnedApi(use:CompilerOwnedToolchainUse):Promise<unknown>{
 const original=await reproveCompilerOwnedToolchain(use);
 // static-import-exception: loads the installed compiler file selected at runtime.
 return import(pathToFileURL(original.apiEntrypoint).href);
}
