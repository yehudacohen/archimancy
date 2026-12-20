import {writeNewPublicPackageFile} from './publishable-package-modes.mjs';
// Canonical derived toolchain artifact only. No application/source graph input,
// consumer write, package script, loader hook or default build selection.
import {createHash} from 'node:crypto';
import {constants} from 'node:fs';
import {lstat,mkdir,open,readdir,realpath} from 'node:fs/promises';
import {createRequire,isBuiltin} from 'node:module';
import {join,isAbsolute,relative,resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
const fail=check=>new Error(`COMPILER_CHECKPOINT_BOOTSTRAP_PUBLICATION_UNAVAILABLE check=${check}`);
const bundleFailureObservations=new WeakMap();
/** Nominal diagnostic DATA for this producer's own rejected bundle only. */
export function compilerCheckpointBootstrapBundleFailureObservation(cause){return cause!==null&&typeof cause==='object'?bundleFailureObservations.get(cause):undefined;}
const sha=bytes=>`sha256:${createHash('sha256').update(bytes).digest('hex')}`;
/** Pure refusal guard used verbatim by the generated bootstrap. A nonbuiltin
 * must never reach native require, including its preloaded CommonJS cache. */
export function compilerCheckpointBuiltinRequire(specifier,nativeRequire,builtin,onRefusal){
 if(typeof specifier!=='string'||!builtin(specifier)){onRefusal();throw new Error('COMPILER_CHECKPOINT_BOOTSTRAP_UNAVAILABLE check=external');}return nativeRequire(specifier);
}
/** Fixed bootstrap CommonJS compatibility DATA, using its OWN module URL.
 * It neither selects an external file nor exposes a runtime relocation grant. */
export function compilerCheckpointCommonJsLocation(url,convert,parent){const filename=convert(url);return Object.freeze({filename,dirname:parent(filename)});}
const banner=`import {createRequire as __checkpointCreateRequire,isBuiltin as __checkpointIsBuiltin} from 'node:module';
import {fileURLToPath as __checkpointFileURLToPath} from 'node:url';
import {dirname as __checkpointDirname} from 'node:path';
var __checkpointLocation=(${compilerCheckpointCommonJsLocation.toString()})(import.meta.url,__checkpointFileURLToPath,__checkpointDirname);
var __filename=__checkpointLocation.filename,__dirname=__checkpointLocation.dirname;
var __checkpointNativeRequire=__checkpointCreateRequire(import.meta.url),__checkpointRequireRefused=false;
var __checkpointBuiltinRequire=(${compilerCheckpointBuiltinRequire.toString()});
var require=function(specifier){return __checkpointBuiltinRequire(specifier,__checkpointNativeRequire,__checkpointIsBuiltin,function(){__checkpointRequireRefused=true;});};
`;
const footer=`export function assertCompilerCheckpointBootstrapClosed(){if(__checkpointRequireRefused)throw new Error('COMPILER_CHECKPOINT_BOOTSTRAP_UNAVAILABLE check=external');}`;
export const compilerCheckpointBootstrapGuard=Object.freeze({banner,footer});
/** Read-only closure checks for actual builder output, not source regex claims. */
export function inspectCompilerCheckpointBootstrapOutput(result,file){
 if(!result?.metafile||!Array.isArray(result.outputFiles)||result.outputFiles.length!==1)throw fail('output');const output=result.outputFiles[0];
 if(output.path!==file||!(output.contents instanceof Uint8Array)||output.contents.byteLength<1||output.contents.byteLength>32*1024*1024)throw fail('capacity');
 const bytes=Buffer.from(output.contents),head=Buffer.from(banner),tail=Buffer.from(footer+'\n');if(!bytes.subarray(0,head.length).equals(head)||!bytes.subarray(-tail.length).equals(tail))throw fail('guard');
 let optionalRequires=0;for(const row of Object.values(result.metafile.outputs))for(const item of row.imports){
  if(!item.external)throw fail('output');if(!isBuiltin(item.path)){if(item.kind!=='require-call')throw fail('external');optionalRequires++;}
 }
 if(Object.keys(result.metafile.inputs).length<1||Object.keys(result.metafile.inputs).length>16384)throw fail('capacity');
 return Object.freeze({bytes:output.contents.byteLength,sha256:sha(output.contents),inputs:Object.keys(result.metafile.inputs).length,guardedOptionalRequires:optionalRequires});
}
export async function publishCompilerCheckpointBootstrap({beforeCommand,proofDeadlineMs}){
 if(typeof beforeCommand!=='function')throw fail('guard');
 // Each installation proof uses the caller's validated host proof deadline; this step's 90 s bound still applies.
 if(proofDeadlineMs!==undefined&&!(Number.isSafeInteger(proofDeadlineMs)&&proofDeadlineMs>=1&&proofDeadlineMs<=120000))throw fail('guard');const started=performance.now(),root=fileURLToPath(new URL('../',import.meta.url)).replace(/\/$/u,''),until=started+90000;
 const guard=async()=>{if(performance.now()>=until)throw fail('timeout');await beforeCommand();if(performance.now()>=until)throw fail('timeout');};await guard();
 // static-import-exception: loads built package modules or sibling scripts only when this step runs.
 const compiler=join(root,'packages/compiler'),dist=join(compiler,'dist'),locationModule=await import(pathToFileURL(join(dist,'bundling/compiler-execution-unit-location.js')).href),location=locationModule.fixedCompilerExecutionUnitLocation();
 if(location.shape!=='workspace'||location.installationRoot!==root||location.compilerPackageRoot!==compiler)throw fail('root');
 // static-import-exception: loads built package modules or sibling scripts only when this step runs.
 const {observeCompilerInstallationLayout}=await import(pathToFileURL(join(dist,'bundling/compiler-installation-layout.js')).href),{compilerExecutionToolchainAssets}=await import(pathToFileURL(join(dist,'bundling/compiler-execution-toolchain-assets.js')).href);
 const layout=await observeCompilerInstallationLayout({...location,applicationEntrypoint:join(root,'.archimancy-tmp/checkpoint-never-evaluated.mjs'),...(proofDeadlineMs===undefined?{}:{timeoutMs:proofDeadlineMs})});compilerExecutionToolchainAssets(layout);await guard();
 // static-import-exception: loads built package modules or sibling scripts only when this step runs.
 const api=await import(pathToFileURL(join(dist,'bundling/compiler-esbuild-api.js')).href);if(typeof api.build!=='function')throw fail('toolchain');
 // static-import-exception: loads built package modules or sibling scripts only when this step runs.
 const {projectCompilerBundleFailure}=await import(pathToFileURL(join(dist,'bundling/compiler-bundle-failure-observation.js')).href);if(typeof projectCompilerBundleFailure!=='function')throw fail('toolchain');
 const directory=join(dist,'bootstrap'),file=join(directory,'compiler-execution-checkpoint.mjs'),entry=join(dist,'bundling/compiler-execution-unit-checkpoint-core.js');
 let aliasDenied=false;let result;
 try{result=await api.build({absWorkingDir:root,entryPoints:[entry],outfile:file,bundle:true,platform:'node',format:'esm',conditions:[],mainFields:['main'],tsconfigRaw:{compilerOptions:{}},write:false,metafile:true,logLevel:'silent',sourcemap:false,banner:{js:banner},footer:{js:footer},plugins:[{name:'checkpoint-bootstrap-no-undeclared-alias',setup(owner){owner.onResolve({filter:/(?:^|\/)node_modules\/node_modules(?:\/|$)|^node_modules(?:\/|$)/},()=>{aliasDenied=true;return {errors:[{text:'COMPILER_CHECKPOINT_BOOTSTRAP_PUBLICATION_UNAVAILABLE check=member'}]};});}}]});}
 catch(cause){const error=fail(aliasDenied?'member':'bundle');try{bundleFailureObservations.set(error,projectCompilerBundleFailure(cause));}catch{/* Diagnostics never replace the original refusal. */}throw error;}
 const summary=inspectCompilerCheckpointBootstrapOutput(result,file);for(const input of Object.keys(result.metafile.inputs)){const selected=resolve(root,input),rel=relative(root,selected);if(isAbsolute(rel)||rel==='..'||rel.startsWith('../'))throw fail('member');}
 await guard();const after=await observeCompilerInstallationLayout({...location,applicationEntrypoint:join(root,'.archimancy-tmp/checkpoint-never-evaluated.mjs'),...(proofDeadlineMs===undefined?{}:{timeoutMs:proofDeadlineMs})});if(after.digest!==layout.digest)throw fail('changed');
 const parent=await lstat(dist);if(!parent.isDirectory()||parent.isSymbolicLink()||parent.uid!==process.geteuid()||(parent.mode&0o022)!==0||await realpath(dist)!==dist)throw fail('ownership');
 await mkdir(directory,{mode:0o700});
 await writeNewPublicPackageFile(file,result.outputFiles[0].contents);
 const members=await readdir(directory);if(members.length!==1||members[0]!=='compiler-execution-checkpoint.mjs')throw fail('ownership');
 const dir=await open(directory,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);try{await dir.sync();}finally{await dir.close();}await guard();
 return Object.freeze({...summary,elapsedMs:performance.now()-started,executionClosureQualified:false});
}
