import type {CompilerModuleRootFamily,CompilerModuleRootRole} from '../bundling/compiler-module-root-refusal.js';
import { fixedCompilerExecutionUnitLocation } from '../bundling/compiler-execution-unit-location.js';
import { isAbsolute,join,resolve } from 'node:path';
import { realpath } from 'node:fs/promises';
import { type RuntimeDiscoveryRootReader, currentRuntimeDiscoveryRootReader } from './local-runtime-discovery-root.js';
const fail=()=>new Error('LOCAL_DEV_RUNTIME_FOOTPRINT_CHECKPOINT_REQUIRED check=root');
const families=new WeakMap<readonly string[],readonly CompilerModuleRootFamily[]>();
/** Diagnostic labels for this exact producer-selected vector; never read roots. */
export function localDevRuntimeFootprintRootFamilies(roots:readonly string[]){return families.get(roots)??Object.freeze([]);}
/** Fixed compiler installation, its actual dependency store, and the selected
 * source directory. No caller can add filesystem root or a runtime read grant. */
export async function localDevRuntimeFootprintRoots(sourceRoot:string,discoveryReader?:RuntimeDiscoveryRootReader){
  const location=fixedCompilerExecutionUnitLocation();
  const compilerRoot=location.compilerPackageRoot;
  // An isolated installed package's ../.. is its PEER node_modules, not the
  // installation's dependency store. Reuse the maintained own-location proof;
  // never grant the whole installed consumer directory or a caller root list.
  const dependencyRoot=location.shape==='installed'?join(location.installationRoot,'node_modules'):location.installationRoot;
  const hints:readonly(readonly[CompilerModuleRootRole,string])[]=[['compiler',compilerRoot],['dependencies',dependencyRoot],['source',sourceRoot]];
  const roots:string[]=[],selected:CompilerModuleRootFamily[]=[];
  for(const [role,hint] of hints){if(!isAbsolute(hint)||resolve(hint)!==hint||hint==='/')throw fail();const root=await realpath(hint);if(root==='/')throw fail();roots.push(root);selected.push(Object.freeze({role,root}));}
  const optionalStores:[CompilerModuleRootRole,string][]=[['source-dependencies',join(sourceRoot,'node_modules')]];
  if(location.shape==='workspace')optionalStores.unshift(['workspace-dependencies',join(location.installationRoot,'node_modules')]);
  for(const [role,store] of optionalStores){
    let root:string;try{root=await realpath(store);}catch{continue;} // A missing store is not another read root.
    if(root==='/')throw fail(); // Optional aliases must preserve the same non-root invariant.
    roots.push(root);selected.push(Object.freeze({role,root}));
  }
  // The token is from the fully decoded fixed child, never an arbitrary root
  // list. Re-enter original directory correspondence before app/module load.
  if(discoveryReader){const root=await currentRuntimeDiscoveryRootReader(discoveryReader);roots.push(root);selected.push(Object.freeze({role:'discovery',root}));}
  const result=Object.freeze([...new Set(roots)].sort());families.set(result,Object.freeze(selected));return result;
}
