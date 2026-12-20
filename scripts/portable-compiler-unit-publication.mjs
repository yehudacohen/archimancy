import {writeNewPublicPackageFile} from './publishable-package-modes.mjs';
import {publishCompilerCheckpointBootstrap,compilerCheckpointBootstrapBundleFailureObservation} from './compiler-checkpoint-bootstrap-publication.mjs';
// Private canonical-build publication. This module is not an application API or
// installed-consumer bootstrap. Its owner must hold the build claim and bind the
// preliminary archives/source/build before calling it. Not selected by default.
import {createHash} from 'node:crypto';
import {constants} from 'node:fs';
import {lstat,open,realpath} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {types} from 'node:util';
import {writePublishablePackageProvenance,verifiedPublishablePackageSourceClosure,publishablePackageProvenanceFile} from './publishable-package-provenance.mjs';
import {publishablePackageNames} from './publishable-packages.mjs';
import {runFixedTar,fixedTarFailureObservation} from './fixed-tar-courier.mjs';
import {projectPortableArchiveFailure} from './portable-archive-failure-observation.mjs';
import {isChildJournal} from './child-journal.mjs';
const failureChecks=new WeakMap();
const packageCount=publishablePackageNames.length;
const fail=check=>{const error=new Error(`COMPILER_PORTABLE_PUBLICATION_UNAVAILABLE check=${check}`);failureChecks.set(error,check);return error;};
const sha=bytes=>`sha256:${createHash('sha256').update(bytes).digest('hex')}`;
const mixedPending=new WeakMap();
const bundleFailureObservations=new WeakMap();
const checkpointFailureObservations=new WeakMap();
const archiveFailureObservations=new WeakMap();
/** Nominal catch-issued DATA; expired clock alone is not a causal proof. */
export function compilerPortablePublicationArchiveFailureObservation(cause){return cause!==null&&typeof cause==='object'?archiveFailureObservations.get(cause):undefined;}
/** Closed nominal DATA retained across the canonical retirement aggregate. */
export function compilerPortablePublicationBundleFailureObservation(cause){return cause!==null&&typeof cause==='object'?bundleFailureObservations.get(cause):undefined;}
/** Last source-issued closed progress row on the actual outer refusal only.
 * It identifies the latest sampled phase, never an exclusive causal cost, file
 * or eligibility proof. Original error identity and all budgets stay intact. */
export function compilerPortablePublicationCheckpointFailureObservation(cause){return cause!==null&&typeof cause==='object'?checkpointFailureObservations.get(cause):undefined;}
const same=(a,b)=>a.dev===b.dev&&a.ino===b.ino&&a.mode===b.mode&&a.uid===b.uid&&a.gid===b.gid&&a.size===b.size&&a.nlink===b.nlink&&a.mtimeMs===b.mtimeMs&&a.ctimeMs===b.ctimeMs;
/** Exact archive member bytes, never a guessed workspace dependency rewrite.
 * Pure DATA decoding only; callers must separately prove the archive read. */
export function packedCompilerPackageMetadata(bytes,expected){
 if(!Buffer.isBuffer(bytes)||bytes.length<1||bytes.length>1024*1024)throw fail('metadata');
 let value;try{value=JSON.parse(bytes.toString('utf8'));}catch{throw fail('metadata');}
 if(!value||typeof value!=='object'||Array.isArray(value)||value.name!==expected.name||value.version!==expected.version||typeof value.name!=='string'||typeof value.version!=='string')throw fail('metadata');
 return Object.freeze({name:value.name,version:value.version,bytes:bytes.length,sha256:sha(bytes)});
}
/** Pure packed compiler policy, read from the exact descriptor-bound archive
 * bytes. No consumer lock, workspace range or guessed dependency rewrite. */
export function packedCompilerToolchainVersion(bytes){
 if(!Buffer.isBuffer(bytes)||bytes.length<1||bytes.length>1024*1024)throw fail('metadata');
 let value;try{value=JSON.parse(bytes.toString('utf8'));}catch{throw fail('metadata');}
 const own=(object,key)=>object&&typeof object==='object'&&!Array.isArray(object)?Object.getOwnPropertyDescriptor(object,key)?.value:undefined,dependencies=own(value,'dependencies'),version=own(dependencies,'esbuild');
 if(own(value,'name')!=='@archimancy/compiler'||typeof version!=='string'||!/^\d+\.\d+\.\d+$/u.test(version))throw fail('metadata');
 return version;
}
async function ownedBuildData(path){
 const before=await lstat(path);if(!before.isFile()||before.isSymbolicLink()||before.uid!==process.geteuid()||(before.mode&0o022)!==0||before.size>4*1024*1024||await realpath(path)!==path)throw fail('provenance');
 const fd=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);try{const opened=await fd.stat();if(!same(before,opened))throw fail('provenance');const bytes=Buffer.alloc(opened.size);let count=0;while(count<bytes.length){const row=await fd.read(bytes,count,bytes.length-count,count);if(!row.bytesRead)throw fail('provenance');count+=row.bytesRead;}if(count!==opened.size||!same(opened,await fd.stat())||!same(opened,await lstat(path))||await realpath(path)!==path)throw fail('provenance');return bytes;}finally{await fd.close();}
}
function selectedProcessOwner(value,guard){
 if(!value||typeof value!=='object'||types.isProxy(value)||![Object.prototype,null].includes(Object.getPrototypeOf(value))||Reflect.ownKeys(value).length!==3)throw fail('guard');
 const j=Object.getOwnPropertyDescriptor(value,'journal'),r=Object.getOwnPropertyDescriptor(value,'requestRetirement'),c=Object.getOwnPropertyDescriptor(value,'channel');
 if(!j?.enumerable||!r?.enumerable||!c?.enumerable||!Object.hasOwn(j,'value')||!Object.hasOwn(r,'value')||!Object.hasOwn(c,'value')||!Array.isArray(j.value)||types.isProxy(j.value)||typeof r.value!=='function'||types.isProxy(r.value)||!isChildJournal(c.value))throw fail('guard');
 return {journal:j.value,guard,requestRetirement:r.value,channel:c.value};
}
async function packedMetadata(archive,expected,beforeCommand,processOwner,deadline,observations){
 if(!(observations instanceof WeakMap))throw fail('guard');
 // Capture data descriptors before any await. A mutable caller object cannot
 // relabel a proof after its full bytes were read. The WeakMap key is identity,
 // never an authority-bearing DTO.
 const archiveKey=archive;
 const field=(value,key)=>{
  if(!value||typeof value!=='object'||types.isProxy(value))throw fail('guard');
  const d=Object.getOwnPropertyDescriptor(value,key);
  if(!d||!Object.hasOwn(d,'value'))throw fail('guard');return d.value;
 };
 archive=Object.freeze({path:field(archiveKey,'path'),bytes:field(archiveKey,'bytes'),sha256:field(archiveKey,'sha256')});
 expected=Object.freeze({name:field(expected,'name'),version:field(expected,'version')});
 let result,issuedRecord;
 const before=await lstat(archive.path);if(!before.isFile()||before.isSymbolicLink()||before.uid!==process.geteuid()||(before.mode&0o022)!==0||before.size<1||before.size>256*1024*1024||await realpath(archive.path)!==archive.path)throw fail('archive');
 let archivePhase='before-names';
 const fd=await open(archive.path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
 try{
  const opened=await fd.stat();if(!same(before,opened))throw fail('archive');
  const digest=createHash('sha256'),buffer=Buffer.allocUnsafe(65536);let count=0;
  while(count<opened.size){const row=await fd.read(buffer,0,Math.min(buffer.length,opened.size-count),count);if(!row.bytesRead)throw fail('archive');digest.update(buffer.subarray(0,row.bytesRead));count+=row.bytesRead;}
  if(count!==archive.bytes||digest.digest('hex')!==archive.sha256)throw fail('archive');
  // Operation-local parsed DATA can be reused only after the complete archive
  // has AGAIN been read/hashed above and its exact descriptor identity matches.
  // No source guard, archive hash/currentness, member proof or module grant is
  // cached or skipped. No caller can supply this per-publication WeakMap.
  const prior=observations.get(archiveKey);
  if(prior!==undefined){
   if(prior.bytes!==archive.bytes||prior.sha256!==archive.sha256||prior.path!==archive.path||!same(prior.identity,opened))throw fail('archive');
   await beforeCommand();
   if(!same(opened,await fd.stat())||!same(opened,await lstat(archive.path))||await realpath(archive.path)!==archive.path)throw fail('archive');
   if(prior.result.name!==expected.name||prior.result.version!==expected.version)throw fail('metadata');
   result=prior.result;
  }else{
  // The hash descriptor is never inherited. Each tar child gets a freshly
  // opened descriptor and its own initial position, bound to the same hashed
  // archive identity before and after the child. /dev/fd is not an offset reset.
  const read=async mode=>{
   archivePhase='before-'+mode;await beforeCommand();archivePhase='open-'+mode;
   const input=await open(archive.path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
   try{
    archivePhase='identity-'+mode;const identity=await input.stat();
    if(!same(before,identity)||!same(identity,await lstat(archive.path))||await realpath(archive.path)!==archive.path)throw fail('archive');
    archivePhase='command-'+mode;const bytes=processOwner===undefined
     ?execFileSync('/usr/bin/tar',['-xOzf','/dev/fd/3','package/package.json'],{stdio:['ignore','pipe','pipe',input.fd],env:{PATH:'/usr/bin:/bin',LANG:'C',TZ:'UTC'},timeout:5000,maxBuffer:1024*1024})
     :(await runFixedTar({archiveFd:input.fd,mode,members:['package/package.json'],stdoutLimit:1024*1024,stderrLimit:1024*1024,owner:processOwner,deadline})).bytes;
    archivePhase='identity-after-'+mode;if(!same(identity,await input.stat())||!same(identity,await lstat(archive.path))||await realpath(archive.path)!==archive.path)throw fail('archive');
    archivePhase='after-'+mode;await beforeCommand();return bytes;
   }finally{await input.close();}
  };
  await beforeCommand();let bytes;
  try{
   if(processOwner===undefined){
    bytes=await read('metadata');
   }else{
    // static-import-exception: loads built package modules or sibling scripts only when this step runs.
    const {validateMixedTarListings}=await import('./mixed-portable-archive-reader.mjs');
    const names=await read('names'),verbose=await read('verbose');
    archivePhase='listings';validateMixedTarListings([{member:'package.json'}],names,verbose);
    bytes=await read('metadata');
   }
  }catch(cause){
   const error=fail('archive');
   try{archiveFailureObservations.set(error,projectPortableArchiveFailure({phase:archivePhase,deadlineExpired:performance.now()>=deadline,portableCheck:failureChecks.get(cause)??null,tarFailure:fixedTarFailureObservation(cause)??null}));}catch{/* Diagnostics cannot replace the original archive refusal. */}
   throw error;
  }
  await beforeCommand();if(!same(opened,await fd.stat())||!same(opened,await lstat(archive.path))||await realpath(archive.path)!==archive.path)throw fail('archive');
  const metadata=packedCompilerPackageMetadata(bytes,expected);
  result=expected.name==='@archimancy/compiler'?Object.freeze({...metadata,toolchainVersion:packedCompilerToolchainVersion(bytes)}):metadata;
  issuedRecord=Object.freeze({path:archive.path,bytes:archive.bytes,sha256:archive.sha256,identity:Object.freeze({...opened}),result});
  }
 }finally{await fd.close();}
 // A complete write/read result cannot be committed if descriptor close failed.
 if(issuedRecord!==undefined)observations.set(archiveKey,issuedRecord);
 return result;
}
/** Planned canonical pack hook. Caller supplies its exact preliminary archive
 * identities and the SAME before-command guard used for the complete build.
 * All executable/data accesses below remain fixed to the maintained compiler.
 * No supplied execution files, roots, environment, credentials or app graph. */
// Cold artifact publication includes full proofs and final compiler verification.
// This fixed finite bound is independent of application edit-to-visible SLIs;
// callers still owe a longer independent own-group/parent fence and exact custody.
export async function publishPortableCompilerUnit({archives,beforeCommand,processOwner,proofDeadlineMs}){
 // One host proof deadline (the Local compiler host policy's 1..120000 ms, default 30000) bounds every
 // installation, checkpoint and seal proof below; the publication's 480 s bound still applies.
 if(proofDeadlineMs!==undefined&&!(Number.isSafeInteger(proofDeadlineMs)&&proofDeadlineMs>=1&&proofDeadlineMs<=120000))throw fail('guard');
 const proofTimeout=proofDeadlineMs===undefined?{}:{timeoutMs:proofDeadlineMs};
 if(typeof beforeCommand!=='function'||types.isProxy(beforeCommand)||!Array.isArray(archives)||types.isProxy(archives)||Object.getPrototypeOf(archives)!==Array.prototype||archives.length!==packageCount||Reflect.ownKeys(archives).length!==packageCount+1)throw fail('guard');
 for(let i=0;i<archives.length;i++){const d=Object.getOwnPropertyDescriptor(archives,String(i));if(!d||!Object.hasOwn(d,'value'))throw fail('guard');}
 const root=fileURLToPath(new URL('../',import.meta.url)).replace(/\/$/u,''),until=performance.now()+480000;
 const guard=async()=>{if(performance.now()>=until)throw fail('timeout');await beforeCommand();if(performance.now()>=until)throw fail('timeout');};await guard();
 const compiler=join(root,'packages/compiler'),dist=join(compiler,'dist');
 const packedMetadataObservations=new WeakMap();
 // A focused producer's closure is recomputed and verified against the
 // still-unmodified dist before bootstrap writes any derived artifacts.
 const priorBytes=await ownedBuildData(join(dist,publishablePackageProvenanceFile));
 const prior=JSON.parse(priorBytes.toString('utf8'));
 let focusedClosure,mixedPlan,mixedCatalog,boundArchives=archives,mixedOwner;
 if(prior.sourceClosure!==undefined){
  mixedOwner=selectedProcessOwner(processOwner,guard);
  await guard();focusedClosure=await verifiedPublishablePackageSourceClosure(root,compiler);await guard();
  if(!Array.isArray(focusedClosure))throw fail('provenance');
  const catalog=[];
  for(const name of publishablePackageNames){
   await guard();const value=JSON.parse((await ownedBuildData(join(root,'packages',name,'package.json'))).toString('utf8'));
   if(typeof value?.name!=='string'||typeof value?.version!=='string')throw fail('metadata');catalog.push({name:value.name,version:value.version});
  }
  // static-import-exception: loads built package modules or sibling scripts only when this step runs.
  const {validateMixedArchiveFamily}=await import('./mixed-portable-member-proof.mjs');boundArchives=validateMixedArchiveFamily(catalog,archives);
  // Actual descriptor bytes and package metadata refuse before the owned API
  // or bootstrap can be opened. This does not prove archive member contents.
  for(const archive of boundArchives)await packedMetadata(archive,{name:archive.packageName,version:archive.version},guard,mixedOwner,until,packedMetadataObservations);
  mixedCatalog=catalog;
 }
 // static-import-exception: loads built package modules or sibling scripts only when this step runs.
 const fixed=await import(pathToFileURL(join(dist,'bundling/compiler-execution-unit-location.js')).href);
 const location=fixed.fixedCompilerExecutionUnitLocation();if(location.installationRoot!==root||location.compilerPackageRoot!==compiler||location.shape!=='workspace')throw fail('root');
 // static-import-exception: loads built package modules or sibling scripts only when this step runs.
 const {prepareCompilerExecutionUnitCheckpoint,compilerExecutionUnitCheckpointBundleFailureObservation}=await import(pathToFileURL(join(dist,'bundling/compiler-execution-unit-checkpoint.js')).href);
 // static-import-exception: loads built package modules or sibling scripts only when this step runs.
 const {observeCompilerInstallationLayout,compilerInstallationPackageMetadata}=await import(pathToFileURL(join(dist,'bundling/compiler-installation-layout.js')).href);
 // static-import-exception: loads built package modules or sibling scripts only when this step runs.
 const {publishCompilerPortableExecutionFiles}=await import(pathToFileURL(join(dist,'bundling/compiler-portable-execution-publication.js')).href);
 // static-import-exception: loads built package modules or sibling scripts only when this step runs.
 const {publishInstalledCompilerExecutionPublication}=await import(pathToFileURL(join(dist,'bundling/compiler-installed-execution-publication.js')).href);
 // static-import-exception: loads built package modules or sibling scripts only when this step runs.
 const {captureCompilerExecutionFileSeal}=await import(pathToFileURL(join(dist,'bundling/compiler-execution-file-seal.js')).href);
 const applicationEntrypoint=join(root,'.archimancy-tmp/checkpoint-never-evaluated.mjs');
 // static-import-exception: loads built package modules or sibling scripts only when this step runs.
 const {withCanonicalCompilerOwnedApi}=await import(pathToFileURL(join(dist,'bundling/compiler-canonical-owned-api.js')).href);
 // BUNDLE-ORIGIN-CLOSED-DATA-BEGIN: preserve actual callback order and thrown identity.
 let completed,failedBundle,failedBundleStage,lastCheckpointObservation;
 try{
  completed=await withCanonicalCompilerOwnedApi(guard,async()=>{
   let bootstrap,checkpoint;
   try{bootstrap=await publishCompilerCheckpointBootstrap({beforeCommand:guard,proofDeadlineMs});}
   catch(cause){failedBundleStage='bootstrap';failedBundle=compilerCheckpointBootstrapBundleFailureObservation(cause);throw cause;}
   try{checkpoint=await prepareCompilerExecutionUnitCheckpoint(row=>{lastCheckpointObservation=row;},{proofDeadlineMs});}
   catch(cause){failedBundleStage='checkpoint';failedBundle=compilerExecutionUnitCheckpointBundleFailureObservation(cause);throw cause;}
   return {bootstrap,checkpoint};
  },mixedOwner?.channel);
 }catch(cause){
  try{if(lastCheckpointObservation&&cause!==null&&typeof cause==='object')checkpointFailureObservations.set(cause,lastCheckpointObservation);}catch{/* Passive progress cannot replace the original refusal. */}
  try{if(failedBundle&&cause!==null&&typeof cause==='object')bundleFailureObservations.set(cause,Object.freeze({stage:failedBundleStage,bundle:failedBundle,diagnosticOnly:true,classificationAuthoritative:false}));}catch{/* Observation cannot replace the original operation/retirement error. */}
  throw cause;
 }
 const {bootstrap,checkpoint}=completed;
 // BUNDLE-ORIGIN-CLOSED-DATA-END
 const layout=await observeCompilerInstallationLayout({...location,applicationEntrypoint,...proofTimeout});
 if(checkpoint.manifest.layoutDigest!==layout.digest)throw fail('layout');
 const sources=compilerInstallationPackageMetadata(layout),packed=[];
 const identities=new Map();for(const pkg of layout.packages)if(pkg.name.startsWith('@archimancy/'))identities.set(pkg.name+'\0'+pkg.version,pkg);
 for(const pkg of identities.values()){
  const matches=boundArchives.filter(row=>row.packageName===pkg.name&&row.version===pkg.version);if(matches.length!==1)throw fail('archive');packed.push(await packedMetadata(matches[0],pkg,guard,mixedOwner,until,packedMetadataObservations));
 }
 const completePublication=publishCompilerPortableExecutionFiles(checkpoint.manifest,root,layout,sources,packed,{version:process.versions.node,modules:process.versions.modules,v8:process.versions.v8,platform:process.platform,arch:process.arch});
 if(focusedClosure!==undefined){
  // All identities originate in the maintained package catalog. Archive
  // metadata, descriptor bytes and every portable member must match before a
  // mixed publication is written; there is no caller-selected provenance list.
  // static-import-exception: loads built package modules or sibling scripts only when this step runs.
  const {planMixedPortableMembers}=await import('./mixed-portable-member-proof.mjs');
  // static-import-exception: loads built package modules or sibling scripts only when this step runs.
  const {attestMixedPortableRetainedMembers}=await import('./mixed-portable-archive-reader.mjs');
  const plan=planMixedPortableMembers(completePublication,mixedCatalog,boundArchives);
  const evidence=await attestMixedPortableRetainedMembers(plan,guard,processOwner);
  if(evidence.archivesChecked!==plan.archiveCount||evidence.archiveBytesMatched!==true||evidence.memberBytesMatched!==true||evidence.archiveMetadataSeparatelyRequired!==true||evidence.executionClosureQualified!==false)throw fail('archive');
  mixedPlan=plan;
 }
 const toolchains=packed.filter(row=>row.name==='@archimancy/compiler');if(toolchains.length!==1||typeof toolchains[0].toolchainVersion!=='string')throw fail('metadata');
 const publication=publishInstalledCompilerExecutionPublication(completePublication,toolchains[0].toolchainVersion);
 const bytes=Buffer.from(JSON.stringify(publication)+'\n');if(bytes.length>4*1024*1024)throw fail('capacity');
 const seal=await captureCompilerExecutionFileSeal(root,checkpoint.manifest,proofDeadlineMs);
 try{
  await guard();await seal.assertCurrent();const before=await observeCompilerInstallationLayout({...location,applicationEntrypoint,...proofTimeout});if(before.digest!==layout.digest)throw fail('layout');
  // Reproof before the write prevents an intervening provenance replacement.
  if(sha(await ownedBuildData(join(dist,publishablePackageProvenanceFile)))!==sha(priorBytes))throw fail('provenance');
  // This is the maintained producer's fixed derived artifact, never a manual
  // dist patch. Existence refuses rather than replacing an earlier baseline.
  await writeNewPublicPackageFile(location.portableManifestFile,bytes);
  await writePublishablePackageProvenance(root,compiler,focusedClosure===undefined?{}:{sourceClosureFiles:focusedClosure});
  if(focusedClosure!==undefined){await guard();const afterClosure=await verifiedPublishablePackageSourceClosure(root,compiler);if(JSON.stringify(afterClosure)!==JSON.stringify(focusedClosure))throw fail('provenance');}
  if(sha(await ownedBuildData(location.portableManifestFile))!==sha(bytes))throw fail('changed');
  await seal.assertCurrent();const after=await observeCompilerInstallationLayout({...location,applicationEntrypoint,...proofTimeout});if(after.digest!==layout.digest)throw fail('layout');await guard();
  const result=Object.freeze({bootstrap,files:checkpoint.files,packages:publication.packages.length,bytes:bytes.length,sha256:sha(bytes),executionClosureQualified:false,...(focusedClosure===undefined?{}:{mixedFinalCompilerRequired:true,processCustodyQualified:false})});
  if(focusedClosure!==undefined)mixedPending.set(result,{plan:mixedPlan,catalog:mixedCatalog,publication:completePublication,closure:focusedClosure,compiler,guard,processOwner,mixedOwner,until,manifestPath:location.portableManifestFile,manifestBytes:bytes.length,manifestSha:sha(bytes)});
  return result;
 }finally{await seal.close();}
}

/** Same-process finalization: the final compiler archive must be physically
 * checked, and every retained descriptor must remain exactly unchanged. */
export async function finishMixedPortablePublication(result,finalArchives){
 const state=mixedPending.get(result);if(!state)throw fail('guard');
 // A failed or uncertain finalization is sticky and cannot be retried with the
 // same issued object. No artifact or execution token is returned on failure.
 mixedPending.delete(result);await state.guard();
 // static-import-exception: loads built package modules or sibling scripts only when this step runs.
 const {planMixedPortableMembers,verifyMixedPortableFamilyTransition}=await import('./mixed-portable-member-proof.mjs');
 // static-import-exception: loads built package modules or sibling scripts only when this step runs.
 const {attestMixedPortableFinalCompilerMembers}=await import('./mixed-portable-archive-reader.mjs');
 const finalPlan=planMixedPortableMembers(state.publication,state.catalog,finalArchives);
 const {retainedArchives}=verifyMixedPortableFamilyTransition(state.plan,finalPlan);
 const compiler=finalPlan.archives.filter(row=>row.packageName==='@archimancy/compiler');if(compiler.length!==1)throw fail('archive');
 await packedMetadata(compiler[0],{name:compiler[0].packageName,version:compiler[0].version},state.guard,state.mixedOwner,state.until,new WeakMap());
 const evidence=await attestMixedPortableFinalCompilerMembers(finalPlan,state.guard,{bytes:state.manifestBytes,sha256:state.manifestSha},state.processOwner);
 if(evidence.archivesChecked!==finalPlan.archiveCount||evidence.matchedMembers<1||evidence.archiveBytesMatched!==true||evidence.memberBytesMatched!==true||evidence.portableManifestMatched!==true||evidence.executionClosureQualified!==false)throw fail('archive');
 await state.guard();if(sha(await ownedBuildData(state.manifestPath))!==state.manifestSha)throw fail('changed');
 const closure=await verifiedPublishablePackageSourceClosure(fileURLToPath(new URL('../',import.meta.url)).replace(/\/$/u,''),state.compiler);
 if(JSON.stringify(closure)!==JSON.stringify(state.closure))throw fail('provenance');await state.guard();
 return Object.freeze({retainedArchives,compilerArchiveMatched:true,mixedFinalCompilerRequired:false,processCustodyQualified:false,executionClosureQualified:false});
}
