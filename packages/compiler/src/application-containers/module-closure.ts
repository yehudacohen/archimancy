import {createHash} from 'node:crypto';
import {realpath} from 'node:fs/promises';
import {basename,isAbsolute,join,relative,resolve,sep} from 'node:path';
import type {ApplicationRuntimeExecutionFile} from '@archimancy/deployment-contract';
import {captureGeneratedRuntimeModuleFiles,assertGeneratedRuntimeModuleFilesCurrent} from './execution-files.js';

/** Compiler-owned byte snapshot of one workload's program: its entry and the
 * modules it loads, under the family root its image is built from. */
export interface GeneratedRuntimeModuleClosure {
  readonly root:string; readonly entrypoint:string; readonly digest:string;
  readonly files:readonly ApplicationRuntimeExecutionFile[];
}
const snapshots=new WeakMap<GeneratedRuntimeModuleClosure,()=>Promise<void>>();
type ClosureCheck = 'root' | 'entrypoint' | 'duplicate-module' | 'outside-root' | 'module-path' | 'unissued';
/** Names the failed check and, where one is involved, the module by its path
 * inside the closure root, or by its file name when it lies outside. */
const fail=(check:ClosureCheck,module?:string)=>Object.assign(
  new Error(`GENERATED_RUNTIME_MODULE_CLOSURE_INVALID: check=${check}${module===undefined?'':` module=${module}`}`),
  {code:'GENERATED_RUNTIME_MODULE_CLOSURE_INVALID',check,...(module===undefined?{}:{module})});
const label=(root:string,path:string)=>{const value=relative(root,path);return !value||isAbsolute(value)||value==='..'||value.startsWith('..'+sep)?basename(path):value.split(sep).join('/');};
function member(root:string,path:string):string {
  if(!isAbsolute(path)||resolve(path)!==path)throw fail('module-path',basename(path));
  const value=relative(root,path);if(!value||isAbsolute(value)||value==='..'||value.startsWith('..'+sep))throw fail('outside-root',basename(path));return value.split(sep).join('/');
}
/** Canonical executable byte graph. */
export function generatedRuntimeModuleFilesDigest(files: readonly ApplicationRuntimeExecutionFile[]): string {
  const code = files.filter(file => file.kind === 'entrypoint' || file.kind === 'module')
    .map(file => ({ path: file.path, kind: file.kind, bytes: file.bytes, mode: file.mode, digest: file.digest }))
    .sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  return 'sha256:' + createHash('sha256').update(JSON.stringify(['archimancy.emittedModuleBytes/v1', code])).digest('hex');
}

/** Actual producer selects output paths from its esbuild result; this does not
 * close outside imports or replace the existing source/witness proof. */
export async function captureGeneratedRuntimeModuleClosure(root:string,entrypoint:string,modules:readonly string[]):Promise<GeneratedRuntimeModuleClosure> {
  // An output directory may be reached through an ancestor alias (/var or /tmp
  // on macOS). The file reader resolves the root once and refuses any link
  // inside it, so the closure keeps the caller's spelling of its paths.
  if(!isAbsolute(root)||resolve(root)!==root)throw fail('root');
  const canonical=await realpath(root).catch(()=>{throw fail('root');});
  const paths=[...modules];if(!paths.includes(entrypoint))throw fail('entrypoint',label(root,entrypoint));
  const duplicate=paths.find((path,index)=>paths.indexOf(path)!==index);if(duplicate!==undefined)throw fail('duplicate-module',label(root,duplicate));
  const relativePaths=paths.map(path=>member(root,path));
  for(const [index,path] of paths.entries()){
    const expected=join(canonical,relativePaths[index]??'');
    if(await realpath(path).catch(()=>undefined)!==expected)throw fail('module-path',relativePaths[index]);
  }
  const files=await captureGeneratedRuntimeModuleFiles(root,paths.map((path,index)=>({path:relativePaths[index]??'',kind:path===entrypoint?'entrypoint':'module'})));
  const result=Object.freeze({root,entrypoint,digest:generatedRuntimeModuleFilesDigest(files),files});
  const current=()=>assertGeneratedRuntimeModuleFilesCurrent(root,files);
  snapshots.set(result,current);return result;
}
export async function assertGeneratedRuntimeModuleClosureCurrent(value:GeneratedRuntimeModuleClosure):Promise<void> {
  const current=snapshots.get(value);if(!current)throw fail('unissued');await current();
}
