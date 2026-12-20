import {retainCompilerBootstrapFailurePhase,type CompilerCheckpointTimeoutStep} from './compiler-bootstrap-failure-phase.js';
import {createHash} from 'node:crypto';
import {constants,type Stats} from 'node:fs';
import {lstat,open,opendir,realpath} from 'node:fs/promises';
import {isBuiltin,createRequire} from 'node:module';
import {fileURLToPath,pathToFileURL,URL as NodeURL} from 'node:url';
import {isNativeError,isProxy} from 'node:util/types';
import {dirname,join,relative,resolve,isAbsolute} from 'node:path';
import type {build as esbuildBuild,PluginBuild,OnLoadArgs} from 'esbuild';
import {projectCompilerBundleFailure,createCompilerCheckpointReadWitness,type CompilerBundleFailureObservation,type CompilerCheckpointReadBoundary,type CompilerCheckpointReadErrorCorrelation} from './compiler-bundle-failure-observation.js';
type Build=typeof esbuildBuild;
import ts from 'typescript';
import {fixedCompilerExecutionUnitLocation} from './compiler-execution-unit-location.js';
import {observeCompilerInstallationLayout,compilerInstallationLayoutFailureObservation,compilerInstallationPackageMetadata,type CompilerInstallationLayout,type CompilerInstallationLayoutFailureObservation} from './compiler-installation-layout.js';
import {decodeCompilerExecutionFileManifest,type CompilerExecutionFile} from './compiler-execution-file-seal.js';
import {joinCompilerExecutionFileProofs} from './compiler-execution-file-proof-pool.js';
import { defaultCompilerProofDeadlineMs, isCompilerProofDeadlineMs } from './compiler-proof-deadline.js';
const failures=new WeakSet<Error>();
const layoutFailureObservations=new WeakMap<object,CompilerInstallationLayoutFailureObservation>();
export interface CompilerExecutionUnitCheckpointBundleFailure extends CompilerBundleFailureObservation {readonly readBoundary:CompilerCheckpointReadBoundary|null;readonly readErrorCorrelation:CompilerCheckpointReadErrorCorrelation|null;}
const bundleFailureObservations=new WeakMap<object,CompilerExecutionUnitCheckpointBundleFailure>();
/** Nominal failure DATA issued only at the real bundle rejection; not a DTO grant. */
export function compilerExecutionUnitCheckpointBundleFailureObservation(cause:unknown):CompilerExecutionUnitCheckpointBundleFailure|undefined{
 return cause!==null&&typeof cause==='object'?bundleFailureObservations.get(cause):undefined;
}
/** Private source-issued failure DATA; never an execution/currentness grant. */
export function compilerExecutionUnitCheckpointLayoutFailureObservation(cause:unknown):CompilerInstallationLayoutFailureObservation|undefined{
 return cause!==null&&typeof cause==='object'?layoutFailureObservations.get(cause):undefined;
}
const fail=(check:'capacity'|'timeout'|'bundle'|'external'|'member'|'link'|'ownership'|'changed'|'asset',options?:ErrorOptions)=>{const error=new Error(`COMPILER_EXECUTION_UNIT_CHECKPOINT_UNAVAILABLE check=${check}`,options);failures.add(error);return error;};
// Fixed negative site labels only; the original check=asset failure and every
// eligibility predicate remain unchanged. No operand/path/exception is copied.
type AssetUrlLiteralFailureSite = 'url-literal-empty' | 'url-literal-file' | 'url-literal-rooted'
 | 'url-literal-other-scheme' | 'url-literal-relative-form'
 | 'url-literal-relative-query' | 'url-literal-relative-fragment' | 'url-literal-relative-encoding'
 | 'url-literal-relative-control' | 'url-literal-relative-whitespace' | 'url-literal-relative-backslash'
 | 'url-literal-relative-directory';
const failAsset=(site:'toolchain'|'url-literal'|'input'|AssetUrlLiteralFailureSite,options?:ErrorOptions)=>{
 const error=fail('asset',options);
 Object.defineProperty(error,'compilerBootstrapFailurePhase',{value:`checkpoint-asset-${site}`,enumerable:false,configurable:false,writable:false});
 return error;
};
// Fixed lexical classes ONLY, computed at the already-refusing literal branch.
// Do not store/return the literal, scheme, path, module or parser node. These
// labels neither diagnose URI validity nor admit any additional asset form.
const hasUrlLiteralControl=(value:string)=>{
 for(let index=0;index<value.length;index++){const code=value.charCodeAt(index);if(code<32||code===127)return true;}
 return false;
};
const failAssetUrlLiteral=(literal:string)=>{
 const site:AssetUrlLiteralFailureSite=literal.length>32768?'url-literal-relative-form'
  :literal===''?'url-literal-empty'
  :/^file:/iu.test(literal)?'url-literal-file'
  :/^[\\/]/u.test(literal)?'url-literal-rooted'
  :/^[a-z][a-z0-9+.-]*:/iu.test(literal)?'url-literal-other-scheme'
  :hasUrlLiteralControl(literal)?'url-literal-relative-control'
  :/\s/u.test(literal)?'url-literal-relative-whitespace'
  :literal.includes('\\')?'url-literal-relative-backslash'
  :literal.includes('%')?'url-literal-relative-encoding'
  :literal.includes('?')?'url-literal-relative-query'
  :literal.includes('#')?'url-literal-relative-fragment'
  :literal.endsWith('/')?'url-literal-relative-directory'
  :'url-literal-relative-form';
 return failAsset(site);
};
const ordinaryRelativeFileLiteral=(value:string)=>value.length<=32768
 &&/^[A-Za-z0-9_@-][A-Za-z0-9._@-]*(?:\/[A-Za-z0-9_@-][A-Za-z0-9._@-]*)*$/u.test(value);
// Only plain relative file segments are newly supported. URL resolution is
// actual file-URL semantics, never a guessed "./" prefix or a search path.
// The caller still adds the exact result through existing membership/ownership,
// no-link, byte, module/dependency, budget and final layout/seal reproof guards.
const ordinaryRelativeFileTarget=(value:string,modulePath:string)=>{
 try{
  const url=new NodeURL(value,pathToFileURL(modulePath));
  if(url.protocol!=='file:'||url.host!==''||url.search!==''||url.hash!=='')throw Error();
  return fileURLToPath(url);
 }catch{throw failAssetUrlLiteral(value);}
};
const inside=(root:string,path:string)=>{const p=relative(root,path);return p!=='..'&&!p.startsWith('../')&&!isAbsolute(p);};
const same=(a:Stats,b:Stats)=>a.dev===b.dev&&a.ino===b.ino&&a.mode===b.mode&&a.uid===b.uid&&a.gid===b.gid&&a.nlink===b.nlink&&a.size===b.size&&a.mtimeMs===b.mtimeMs&&a.ctimeMs===b.ctimeMs;
/** Private CHECKPOINT operation, never the edit path. Fixed compiler entries,
 * maintained esbuild with denial-only guards/no application evaluation, exact published workspace
 * runtime files and explicit literal runtime assets. Produces data only; caller
 * owes a claimed, bounded build and reviewed manifest publication. Unknown
 * externals/assets refuse rather than broadening a supplier root exemption. */
export interface CompilerExecutionUnitCheckpointObservation {readonly phase:'layout'|'static-bundle'|'runtime-assets'|'module-assets'|'seal'|'reproof'|'complete';readonly elapsedMs:number;readonly modules:number;readonly files:number;readonly parsed:number;readonly sourceClass:'none'|'workspace'|'vendor';}
async function prepare(build:Build,assets:(layout:CompilerInstallationLayout)=>readonly string[],observe: ((row:CompilerExecutionUnitCheckpointObservation)=>void) | undefined,applicationEntry:string | undefined, proofDeadlineMs: number){
 const started=performance.now();let parsed=0;let sourceClass:CompilerExecutionUnitCheckpointObservation['sourceClass']='none';
 let deadlineStep:CompilerCheckpointTimeoutStep='layout';
 let paths:Set<string>|undefined,modules:Set<string>|undefined;
 const report=(phase:CompilerExecutionUnitCheckpointObservation['phase'])=>{try{observe?.(Object.freeze({phase,elapsedMs:performance.now()-started,modules:modules?.size??0,files:paths?.size??0,parsed,sourceClass}));}catch{/* Observation cannot affect proof. */}};
 const location=fixedCompilerExecutionUnitLocation(),until=performance.now()+proofDeadlineMs;
 // Exact compiler build DATA only. Sealing generated publication/provenance
 // inside itself is circular. A static import of these names still REFUSES;
 // the owner independently binds manifest bytes and the pack binds provenance.
 const publicationData=new Set([location.manifestFile,join(location.compilerPackageRoot,'dist/compiler-execution-unit-portable.json'),join(location.compilerPackageRoot,'dist/.archimancy-build-provenance.json')]);
 const budget=()=>{
  const remaining=Math.floor(until-performance.now());if(remaining>=1)return remaining;
  const error=fail('timeout');
  Object.defineProperty(error,'compilerBootstrapFailurePhase',{value:`checkpoint-timeout-${deadlineStep}`});
  throw error;
 };
 let unresolvedRequireCount=0,unqualifiedAssetModules=0;
 const applicationParseMembers=new Map<string,Stats>();let applicationParseBytes=0;
 const entryPoints=['pipeline/local-runtime-compiler-footprint-entry.js','pipeline/local-dev-query-footprint-entry.js','bundling/compiler-discovery-dependencies-entry.js'];
 const fixedEntries=entryPoints.map(file=>join(location.compilerPackageRoot,'dist',file));let bundleInvocation=0;
 // Installed owners supply the SAME decoded application entrypoint, never a
 // dependency/root list. Parse its static graph without evaluating or emitting
 // it. Only already-published package members may enter the unit below; the
 // editable application files remain outside this immutable compiler seal.
 if(applicationEntry!==undefined){
  if(typeof applicationEntry!=='string'||applicationEntry.length>32768||/[\0\r\n]/u.test(applicationEntry)||!isAbsolute(applicationEntry)||resolve(applicationEntry)!==applicationEntry||inside(location.compilerPackageRoot,applicationEntry))throw fail('member');
  const info=await lstat(applicationEntry);if(info.size>256*1024*1024)throw fail('capacity');if(!info.isFile()||info.isSymbolicLink()||info.uid!==process.geteuid?.()||(info.mode&0o022)!==0||await realpath(applicationEntry)!==applicationEntry)throw fail('ownership');

 }
 const applicationEntrypoint=applicationEntry??join(location.installationRoot,'.archimancy-tmp','checkpoint-never-evaluated.mjs');
 report('layout');const layout=await observeCompilerInstallationLayout({...location,applicationEntrypoint,timeoutMs:budget()});
 // Denial only: never let esbuild follow the known undeclared namespace alias,
 // including an explicit bare import. No replacement resolver/loader or reads.
 // Disable ambient workspace tsconfig path aliases: Node loads installed dist.
 const inputsFor=async(entries:readonly string[],pass:'initial'|'literal-asset')=>{
  // The static checkpoint itself invokes the native helper. Refuse unsafe
  // ownership/modes BEFORE its first build as well as later seal checks.
  try{assets(layout);}catch(cause){throw failAsset('toolchain',{cause});}
  let aliasDenied=false;let applicationInputFailure:Error|undefined;let result:Awaited<ReturnType<typeof build>>;let reads:ReturnType<typeof createCompilerCheckpointReadWitness>|undefined;
  try{reads=createCompilerCheckpointReadWitness(fixedEntries,entries,pass,++bundleInvocation,(path)=>{
   const key=resolve(location.installationRoot,path),base={key,packageMetadataSha256:null};
   if(!inside(location.installationRoot,key)){
    // Lexical DATA only, never a listing, type proof or permission grant.
    let parent=dirname(location.installationRoot);
    for(let depth=0;depth<32;depth++){
     if(key===parent)return {...base,role:'installation-ancestor'};
     const next=dirname(parent);if(next===parent)break;parent=next;
    }
    return {...base,role:'outside'};
   }
   if(key.split('/').some(part=>/^\.env(?:\.|$)/iu.test(part))||key===join(location.installationRoot,'packages/start-agentic/src/account.tsx'))return {...base,role:'protected'};
   const pkg=[...layout.packages].filter(row=>key===row.root||key.startsWith(row.root+'/')).sort((a,b)=>b.root.length-a.root.length)[0];
   if(!pkg)return {...base,role:'other'};
   const packageMetadataSha256=compilerInstallationPackageMetadata(layout).find(row=>row.root===pkg.root)?.sha256??null;
   const fixedRole=key===fixedEntries[0]?'cold-entry':key===fixedEntries[1]?'warm-entry':key===fixedEntries[2]?'discovery-entry':pass==='literal-asset'&&entries.includes(key)?'literal-asset':null;
   const role=fixedRole??(key===join(pkg.root,'package.json')?'package-metadata':layout.metadataFiles.includes(key)||pkg.contentRoots.some(row=>key===row.root||key.startsWith(row.root+'/'))?'package-content':'package-other');
   return {key,role,packageMetadataSha256};
  },applicationEntry!==undefined);}catch{/* Optional metadata cannot replace the actual bundle/refusal. */}
  try{result=await build({absWorkingDir:location.installationRoot,entryPoints:[...entries],outdir:join(location.compilerPackageRoot,'dist','.compiler-unit-checkpoint-unused'),bundle:true,platform:'node',tsconfigRaw:{compilerOptions:{}},conditions:[],mainFields:['main'],format:'esm',write:false,metafile:true,logLevel:'silent',loader:{'.node':'file'},plugins:[{name:'compiler-unit-no-undeclared-alias',setup(owner:PluginBuild){owner.onResolve({filter:/(?:^|\/)node_modules\/node_modules(?:\/|$)|^node_modules(?:\/|$)/},()=>{aliasDenied=true;return {errors:[{text:'COMPILER_EXECUTION_UNIT_CHECKPOINT_UNAVAILABLE check=member'}]};});}},...(applicationEntry===undefined?[]:[{name:'compiler-unit-no-private-application-input',setup(owner:PluginBuild){owner.onLoad({filter:/.*/},async(args:OnLoadArgs)=>{
   try{budget();const path=args.path;
   if(path.split('/').some(part=>/^\.env(?:\.|$)/iu.test(part))||/\/packages\/start-agentic\/src\/account\.tsx$/iu.test(path)){applicationInputFailure??=fail('member');return {errors:[{text:applicationInputFailure.message}]};}
   // Charge native parse inputs, including editable Source that is intentionally
   // excluded from the unit seal, to the unchanged finite member/byte bounds.
   // This is metadata admission, not a file lock; later exact seals and source
   // reproof remain mandatory. Supply no loader bytes or resolver substitution.
   const info=await lstat(path);budget();
   if(!info.isFile()||info.isSymbolicLink()||info.uid!==process.geteuid?.())throw fail('ownership');
   const prior=applicationParseMembers.get(path);
   if(prior!==undefined){if(!same(prior,info))throw fail('changed');}
   else{
    if(applicationParseMembers.size>=16384||info.size>256*1024*1024-applicationParseBytes)throw fail('capacity');
    applicationParseMembers.set(path,info);applicationParseBytes+=info.size;
   }
   return undefined;
   }catch(cause){if(!isProxy(cause)&&isNativeError(cause)&&failures.has(cause))applicationInputFailure??=cause;throw cause;}
  });}}]),...(reads?[reads.plugin]:[])]});}
  catch(cause){const error=applicationInputFailure??fail(aliasDenied?'member':'bundle',{cause});try{bundleFailureObservations.set(error,Object.freeze({...projectCompilerBundleFailure(cause),readBoundary:reads?.snapshot()??null,readErrorCorrelation:reads?.readErrorSnapshot()??null}));}catch{/* Diagnostics never replace the original refusal. */}throw error;}
  if(applicationInputFailure)throw applicationInputFailure;
  budget();if(!result.metafile)throw fail('changed');
  for(const output of Object.values(result.metafile.outputs))for(const row of output.imports)if(row.external&&!isBuiltin(row.path)){
   // esbuild leaves unresolved optional require calls in catchable branches.
   // No module/file grant is issued for them. If Node attempts one, the real
   // cold observer records the thrown resolution and withholds warm eligibility.
   if(row.kind!=='require-call')throw fail('external');unresolvedRequireCount++;
  }
  return Object.keys(result.metafile.inputs);
 };
 budget();deadlineStep='static-bundle';report('static-bundle');
 const initialInputs=await inputsFor(applicationEntry===undefined?fixedEntries:[...fixedEntries,applicationEntry],'initial');
 const metadata=new Set(layout.metadataFiles);paths=new Set<string>();modules=new Set<string>();
 const members=paths,qualified=modules;
 // Layout roots and candidates are canonical absolute paths. Prefix checking
 // is only the existing DATA membership rule, never a module-load exemption.
 const contentRoots=layout.packages.flatMap(pkg=>pkg.contentRoots.map(member=>member.root));
 const allowed=(path:string)=>resolve(path)===path&&(metadata.has(path)||contentRoots.some(root=>path===root||path.startsWith(`${root}/`)));
 const add=(path:string)=>{budget();if(publicationData.has(path))throw fail('member');if(!inside(location.installationRoot,path)||!allowed(path))throw fail('member');if(!members.has(path)&&members.size>=16384)throw fail('capacity');members.add(path);};
 for(const input of initialInputs){const path=resolve(location.installationRoot,input);
  if(applicationEntry!==undefined&&!allowed(path)){
   // Application Source is parsed only. An unlisted file INSIDE a known
   // supplier package is not application Source and must still refuse.
   if(publicationData.has(path)||path.split('/').some(part=>/^\.env(?:\.|$)/iu.test(part))||layout.packages.some(pkg=>inside(pkg.root,path))||! /\.(?:[cm]?[jt]sx?|json)$/u.test(path))throw fail('member');
   continue;
  }
  add(path);if(/\.(?:[cm]?js|json)$/u.test(path))qualified.add(path);
 }
 // Complete published workspace runtime/asset inventory catches fixed watchdog
 // scripts and template-selected siblings without a path-prefix load exemption.
 const walk=async(path:string):Promise<void>=>{budget();if(publicationData.has(path))return;const s=await lstat(path);if(s.isSymbolicLink())throw fail('link');if(s.uid!==process.geteuid?.()||(s.isDirectory()&&(s.mode&0o022)!==0))throw fail('ownership');if(s.isFile()){if(!/(?:\.map|\.d\.[cm]?ts|\.tsbuildinfo)$/u.test(path))add(path);return;}if(!s.isDirectory())throw fail('member');const d=await opendir(path);try{for(;;){budget();const row=await d.read();if(!row)break;if(/^\.env(?:\.|$)/iu.test(row.name))throw fail('member');await walk(join(path,row.name));}}finally{await d.close();}};
 // Hash sibling runtime assets only for workspace packages that actually
 // contribute a statically qualified module, including newly discovered workers.
 // Merely occurring in the installed dependency layout grants no asset reach.
 const walkedPackages=new Set<string>();
 const includeWorkspaceAssets=async(path:string)=>{if(!inside(join(location.installationRoot,'packages'),path))return;for(const pkg of layout.packages){
  if(walkedPackages.has(pkg.root)||!inside(join(location.installationRoot,'packages'),pkg.root)||!pkg.name.startsWith('@archimancy/')||!pkg.contentRoots.some(member=>inside(member.root,path)))continue;
  walkedPackages.add(pkg.root);for(const member of pkg.contentRoots)await walk(member.root);
 }};
 deadlineStep='runtime-assets';report('runtime-assets');for(const input of initialInputs)await includeWorkspaceAssets(resolve(location.installationRoot,input));
 // Layout binds complete namespace/package metadata and member identities;
 // it does not grant a load or content proof for unrelated root assets.
 // Actual static modules/assets, JSON metadata and the selected helper remain
 // full-byte members of the bounded execution seal. Unknown loads stay cold.
 for(const path of layout.metadataFiles)if(path.endsWith('.json')){add(path);qualified.add(path);}
 for(const asset of assets(layout))add(asset);
 // Native files are static file-loader inputs only, never module-qualified.
 // An actual native load remains unsupported/cold in the runtime witness.
 // First close the static module/worker-asset graph. All other published
 // workspace files are only assets: their byte hash never grants a module skip.
 const expanded=new Set<string>(),digests=new Map<string,string>();let discoveryBytes=0;
 const readMember=async(path:string,wantText:boolean,before:Stats)=>{
  budget();if(before.isSymbolicLink()||await realpath(path)!==path)throw fail('link');if(!before.isFile()||before.uid!==process.geteuid?.())throw fail('ownership');
  if(before.size>256*1024*1024)throw fail('capacity');const fd=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{const opened=await fd.stat();if(!same(before,opened))throw fail('changed');const hash=createHash('sha256'),buffer=Buffer.allocUnsafe(65536),chunks:Buffer[]=[];let count=0;
   while(count<opened.size){budget();const row=await fd.read(buffer,0,Math.min(buffer.length,opened.size-count),count);if(!row.bytesRead)throw fail('changed');count+=row.bytesRead;hash.update(buffer.subarray(0,row.bytesRead));if(wantText)chunks.push(Buffer.from(buffer.subarray(0,row.bytesRead)));}
   if(!same(opened,await fd.stat())||!same(opened,await lstat(path))||await realpath(path)!==path)throw fail('changed');
   return {row:{path:relative(location.installationRoot,path),bytes:count,sha256:`sha256:${hash.digest('hex')}`,module:qualified.has(path)},text:wantText?Buffer.concat(chunks).toString('utf8'):undefined};
  }finally{await fd.close();}
 };
 deadlineStep='module-assets';
 const queue=[...qualified].filter(path=>/\.[cm]?js$/u.test(path)).sort();
 for(let index=0;index<queue.length;index++){
  const path=queue[index];if(!path||expanded.has(path))continue;parsed=index;sourceClass=inside(join(location.installationRoot,'packages'),path)?'workspace':'vendor';report('module-assets');await includeWorkspaceAssets(path);expanded.add(path);budget();const before=await lstat(path);if(before.size>256*1024*1024-discoveryBytes)throw fail('capacity');discoveryBytes+=before.size;
  const data=await readMember(path,true,before);digests.set(path,data.row.sha256);const text=data.text;if(text===undefined)throw fail('changed');
  let opaqueAsset=false;const assets=new Set<string>(),requires=new Set<string>(),source=ts.createSourceFile(path,text,ts.ScriptTarget.Latest,false,ts.ScriptKind.JS),workspace=inside(join(location.installationRoot,'packages'),path);
  let visitedNodes=0;
  const visit=(node:ts.Node):void=>{
   // This synchronous walk cannot grant anything until it returns. Sample
   // the unchanged absolute deadline in bounded batches and again at exit.
   if((++visitedNodes&1023)===0)budget();
   // esbuild deliberately leaves shadowed UMD require parameters untouched.
   // Resolve literal calls as metadata only; extra candidates grant nothing
   // unless exact bytes, package membership and actual load policy also pass.
   if(ts.isCallExpression(node)&&ts.isIdentifier(node.expression)&&node.expression.text==='require'&&node.arguments.length===1){const value=node.arguments[0];if(value&&(ts.isStringLiteral(value)||ts.isNoSubstitutionTemplateLiteral(value)))requires.add(value.text);}
   if(ts.isNewExpression(node)&&ts.isIdentifier(node.expression)&&node.expression.text==='URL'&&node.arguments?.length===2){const [value,base]=node.arguments;if(base?.getText(source)==='import.meta.url'){
   if(value&&(ts.isStringLiteral(value)||ts.isNoSubstitutionTemplateLiteral(value))){if(value.text.startsWith('.')){
    // Directory-valued URLs compute locations, not executable asset members.
    // This grants no directory membership: every actual load still needs an
    // exact qualified module and currentness proof. File targets stay strict.
    const locationOnly=value.text.endsWith('/')||value.text.split('/').every(part=>part==='.'||part==='..');
    if(!locationOnly)assets.add(resolve(dirname(path),value.text));
   }else if(!/^(?:node:|https?:|data:)/u.test(value.text)){
    if(!ordinaryRelativeFileLiteral(value.text))throw failAssetUrlLiteral(value.text);
    assets.add(ordinaryRelativeFileTarget(value.text,path));
   }}
   else if(!workspace)opaqueAsset=true;
  }}ts.forEachChild(node,visit);};visit(source);budget();
  if(opaqueAsset){qualified.delete(path);unqualifiedAssetModules++;continue;}
  const resolver=createRequire(pathToFileURL(path));
  for(const specifier of requires){
   budget();if(isBuiltin(specifier))continue;
   if(/(?:^|\/)node_modules\/node_modules(?:\/|$)|^node_modules(?:\/|$)/u.test(specifier))throw fail('member');
   let selected:string;try{selected=resolver.resolve(specifier);}catch(cause){
    const code=!isProxy(cause)&&isNativeError(cause)?Object.getOwnPropertyDescriptor(cause,'code')?.value:undefined;
    if(code==='MODULE_NOT_FOUND'||code==='ERR_PACKAGE_PATH_NOT_EXPORTED'){unresolvedRequireCount++;continue;}throw fail('external');
   }
   add(selected);if(/\.(?:[cm]?js|json)$/u.test(selected)&&!qualified.has(selected)){qualified.add(selected);if(/\.[cm]?js$/u.test(selected))queue.push(selected);}
  }
  for(const asset of assets){
   add(asset);if(!/\.[cm]?js$/u.test(asset)||qualified.has(asset))continue;
   qualified.add(asset);queue.push(asset);
   deadlineStep='literal-asset-bundle';
   const literalInputs=await inputsFor([asset],'literal-asset');
   for(const input of literalInputs){const path=resolve(location.installationRoot,input);add(path);if(/\.(?:[cm]?js|json)$/u.test(path)&&!qualified.has(path)){qualified.add(path);if(/\.[cm]?js$/u.test(path))queue.push(path);}}
   deadlineStep='module-assets';
  }
 }
 deadlineStep='seal';sourceClass='none';report('seal');
 const orderedMembers=[...members].sort();let bytes=0;
 const rows=await joinCompilerExecutionFileProofs<CompilerExecutionFile>(orderedMembers.length,async index=>{
  budget();
  const path=orderedMembers[index];if(!path)throw fail('member');
  const before=await lstat(path);
  // Charge each accepted descriptor before its first body read. The proof
  // compares that same stat against the descriptor, including its size.
  if(before.size>256*1024*1024-bytes)throw fail('capacity');
  bytes+=before.size;
  const {row}=await readMember(path,false,before);
  if(digests.has(path)&&digests.get(path)!==row.sha256)throw fail('changed');
  return row;
 });
 deadlineStep='reproof';report('reproof');
 const after=await observeCompilerInstallationLayout({...location,applicationEntrypoint,timeoutMs:budget()});if(after.digest!==layout.digest)throw fail('changed');
 budget();const manifest=decodeCompilerExecutionFileManifest({schema:'compiler-execution-files/v1',layoutDigest:layout.digest,files:rows});
 const executionClosureQualified:false=false;report('complete');return Object.freeze({manifest,executionClosureQualified,bytes,files:rows.length,unresolvedRequireCount,unqualifiedAssetModules});
}

export async function prepareCompilerExecutionUnitCheckpointCore(build:Build,assets:(layout:CompilerInstallationLayout)=>readonly string[],observe?:(row:CompilerExecutionUnitCheckpointObservation)=>void,applicationEntry?:string,proofDeadlineMs=defaultCompilerProofDeadlineMs){try{
 if(typeof build!=='function'||typeof assets!=='function'||!isCompilerProofDeadlineMs(proofDeadlineMs))throw failAsset('input');
 return await prepare(build,assets,observe,applicationEntry,proofDeadlineMs);
}catch(cause){
 if(!isProxy(cause)&&isNativeError(cause)&&failures.has(cause))throw cause;
 const error=retainCompilerBootstrapFailurePhase(fail('changed',{cause}),cause),layout=compilerInstallationLayoutFailureObservation(cause);
 if(layout)layoutFailureObservations.set(error,layout);
 throw error;
}}
