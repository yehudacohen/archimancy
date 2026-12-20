import type { LocalDevRuntimeWarmFailureCheck } from './local-dev-query-failure-phases.js';
import {assertLocalDevCompilerUnitCurrent,localDevCompilerUnitRequestPhase} from './local-dev-runtime-footprint-scope.js';
import {observeCompilationPhase} from './compilation-observation.js';
import {assertCompilerExecutionUnitCurrent,compilerExecutionUnitContains,compilerExecutionUnitReference} from '../bundling/compiler-execution-unit.js';
import {compilerModuleMissingResolution} from '../bundling/compiler-module-load-witness-core.js';
import {localDevRequireEdgeCheckable,localDevResolutionParentOwned} from './local-dev-runtime-require-edges.js';
import { isBuiltin } from 'node:module';
import { extname, isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { revalidateArtifactFileWitnesses } from '../bundling/artifact-build-witnesses.js';
import { captureLocalDevExternalFootprint, openLocalDevExternalFootprint, type LocalDevExternalImport } from './local-dev-external-footprint.js';
import { snapshotLocalDevFootprintDiagnostics, snapshotLocalDevRuntimeFootprint, type LocalDevFootprintSubphase, type LocalDevFootprintDiagnostics, type LocalDevRuntimeFootprint, type LocalDevRuntimeFootprintComplete } from './local-dev-runtime-footprint-data.js';
import { localDevFootprintObservationChecks } from './local-dev-runtime-footprint-diagnostics.js';
import { localDevRuntimeFootprintScope, reportLocalDevRuntimeRootRefusal, recordLocalDevRuntimeWarmFailure, withLocalDevRuntimeFootprintBudget } from './local-dev-runtime-footprint-scope.js';
import { checkLocalDevRuntimeResolutions } from './local-dev-runtime-resolver.js';

const fail=(check:string)=>new Error(`LOCAL_DEV_RUNTIME_FOOTPRINT_CHECKPOINT_REQUIRED check=${check}`);
const inside=(path:string,roots:readonly string[])=>roots.some(root=>{const p=relative(root,path);return p!=='..'&&!p.startsWith('../')&&!isAbsolute(p);});
// `.node`: a required native addon, witnessed by its bytes (see the module-load witness).
const supported=(path:string)=>['.js','.mjs','.cjs','.json','.node'].includes(extname(path));
// Published execution assets are literal: the installed checkpoint must prove
// this exact emitted entry. Source-only tests keep their existing .ts peer;
// the emitted Node runtime always uses the sealed .js member.
const emittedHostEntrypoint=fileURLToPath(new URL('./local-dev-query-process-entry.js',import.meta.url));
const hostEntrypoint=import.meta.url.endsWith('.ts')?emittedHostEntrypoint.slice(0,-3)+'.ts':emittedHostEntrypoint;
function target(value:string){if(isBuiltin(value))return;if(isAbsolute(value)&&resolve(value)===value)return value;try{const url=new URL(value);if(url.protocol==='file:')return fileURLToPath(url);}catch{/* unknown is ineligible */}throw fail('unsupported');}
function missingResolutionRows(rows:readonly Readonly<{query:string;outcome:string}>[]){
  return rows.filter(row=>{const q:unknown=JSON.parse(row.query);return Array.isArray(q)&&q[0]==='node-resolve'&&compilerModuleMissingResolution(JSON.parse(row.outcome))!==undefined;});
}
function resolutionRows(rows:readonly Readonly<{query:string;outcome:string}>[]){
  return rows.filter(row=>{const q:unknown=JSON.parse(row.query),o:unknown=JSON.parse(row.outcome);return Array.isArray(q)&&q[0]==='node-resolve'&&Array.isArray(o)&&typeof o[0]==='string'&&!isBuiltin(o[0]);});
}
/** Called exactly once from COLD discovery, after observed Node evaluation.
 * The imported bundle's bytes are independently bound to the original cold
 * source digest; only that one ephemeral file is replaced by the byte reproof.
 * Incomplete/cached/opaque/native targets OMIT warm eligibility, not cold Ready. */
export async function recordColdLocalDevRuntimeFootprint(bundle:string,sourceBundleDigest:string,imports:readonly LocalDevExternalImport[]){
  const scope=localDevRuntimeFootprintScope();if(scope?.mode!=='cold')return;
  if(scope.discovery)throw fail('baseline-replaced');
  scope.discovery=Object.freeze({bundle,sourceBundleDigest,imports:Object.freeze(imports.map(row=>Object.freeze({...row})))});
  // Report the exact first hook rejection after discovery evaluation, before
  // the much longer artifact emission. This is not a final footprint result.
  const rootRefusal=reportLocalDevRuntimeRootRefusal();
  // Only the fixed decoded issuer requirement may end this cold job early.
  // Progress was sent first; this throws through existing discovery/emission
  // failure and joined retirement, never issuing a partial successful result.
  if(scope.requireRootQueryBaseline&&rootRefusal)throw new Error('LOCAL_RUNTIME_COMPILER_REQUIRED_WARM_ROOT_UNAVAILABLE');
}
export async function finalizeColdLocalDevRuntimeFootprint():Promise<LocalDevRuntimeFootprint>{
  const scope=localDevRuntimeFootprintScope();
  let metadataBytes=0,witnessCount=0,observedReadBytes=0;
  let subphase:LocalDevFootprintSubphase='scope',files=0,resolutions=0,unobserved=0,missingDirect=0,unsupportedMembers=0;
  let rootRefusal:LocalDevFootprintDiagnostics['rootRefusal'];
  let checks:LocalDevFootprintDiagnostics['checks']=[],misses:LocalDevFootprintDiagnostics['misses']=[],targets:LocalDevFootprintDiagnostics['targets']=[];
  const count=(n:number)=>Math.min(65535,n);
  const unavailable=(check:'unobserved'|'unsupported'|'currentness'):LocalDevRuntimeFootprint=>Object.freeze({state:'unavailable',check,
    diagnostics:snapshotLocalDevFootprintDiagnostics({metadataBytes,witnessCount,observedReadBytes,subphase,files:count(files),resolutions:count(resolutions),unobserved:count(unobserved),missingDirect:count(missingDirect),unsupportedMembers:count(unsupportedMembers),checks,misses,targets,...(rootRefusal?{rootRefusal}:{})})});
  if(scope?.mode!=='cold')return unavailable('unobserved');
  if(scope.compilerUnitRequired&&!scope.compilerUnit){
    subphase='compiler-unit';
    const code=localDevFootprintObservationChecks.find(code=>code===`compiler-unit-${scope.compilerUnitOpenCheck}`)??'compiler-unit-unavailable';
    checks=[{code,count:1}];return unavailable('unsupported');
  }
  subphase='discovery';if(!scope.discovery)return unavailable('unobserved');
  if(scope.footprint)throw fail('baseline-replaced');
  const {bundle,sourceBundleDigest,imports}=scope.discovery;
  subphase='budget-arm';scope.footprint=unavailable('unobserved');
  // A unit reproof can take ~12s in the observed child. Never charge two
  // unit proofs plus descriptor work to one 30s window. Every bounded stage
  // still ARM/JOINs the SAME independent watchdog; the compiler wall remains.
  const proof=<T>(use:()=>Promise<T>)=>withLocalDevRuntimeFootprintBudget(async()=>{
    const value=await use();subphase='budget-join';return value;
  });
  await observeCompilationPhase('runtime-footprint-finalize',async()=>{
    const snapshot=await observeCompilationPhase('runtime-footprint-observer',()=>proof(async()=>{
      subphase='observer';const snapshot=scope.view.snapshot(),observation=scope.view.observation(),witness=observation.witness;
      metadataBytes=Math.min(4*1024*1024,observation.metadataBytes);witnessCount=Math.min(16384,witness.files+witness.probes+witness.links+witness.virtual+witness.resolutions);observedReadBytes=Math.min(256*1024*1024,witness.observedBytes);
      files=snapshot.fileWitnesses.files.length;resolutions=snapshot.fileWitnesses.resolutions.length;unobserved=snapshot.unobservedFileTargets;
      rootRefusal=snapshot.diagnostics?.rootRefusal;checks=snapshot.diagnostics?.checks??[];misses=snapshot.diagnostics?.misses??snapshot.fileWitnesses.ineligible.map(code=>({code,count:1}));targets=snapshot.diagnostics?.targets??[];
      if(unobserved||snapshot.fileWitnesses.ineligible.length){scope.footprint=unavailable('unobserved');return;}
      subphase='require-resolution';
      // CommonJS rows are checked by the maintained metadata-only resolver
      // (Node's own require resolution, no target evaluation): unit edges, and
      // application edges whose parent and target both lie inside the owned
      // read roots. Negative rows (an optional dependency probe) need an owned
      // parent too. Anything else keeps the cold-only path.
      if(resolutionRows(snapshot.fileWitnesses.resolutions).some(row=>{const query=JSON.parse(row.query),context=JSON.parse(query[2]),target=JSON.parse(row.outcome)[0];return context[0].includes('require')&&!localDevRequireEdgeCheckable(scope.compilerUnit,scope.roots,context[2],target);})
        ||missingResolutionRows(snapshot.fileWitnesses.resolutions).some(row=>!localDevResolutionParentOwned(scope.compilerUnit,scope.roots,JSON.parse(JSON.parse(row.query)[2])[2]))){scope.footprint=unavailable('unsupported');return;}
      subphase='bundle-member';const bundleFile=snapshot.fileWitnesses.files.find(row=>row.path===bundle);
      if(!bundleFile){scope.footprint=unavailable('unobserved');return;}
      subphase='bundle-digest';if(`sha256:${bundleFile.digest}`!==sourceBundleDigest){scope.footprint=unavailable('unobserved');return;}
      return snapshot;
    }));
    if(!snapshot)return;
    if(scope.compilerUnit){const unit=scope.compilerUnit;subphase='initial-currentness';await proof(()=>assertCompilerExecutionUnitCurrent(unit));}
    const observed=await observeCompilationPhase('runtime-footprint-members',()=>proof(async()=>{
      subphase='initial-currentness';const initialMiss=await revalidateArtifactFileWitnesses(snapshot.fileWitnesses);
      if(initialMiss){misses=[...misses.filter(row=>row.code!==initialMiss),{code:initialMiss,count:1}];scope.footprint=unavailable('unobserved');return;}
      subphase='transitive-members';const transitive=snapshot.fileWitnesses.files.filter(row=>row.path!==bundle);
      unsupportedMembers=transitive.filter(row=>!supported(row.path)||!inside(row.path,scope.roots)||!inside(row.realPath,scope.roots)).length;
      if(unsupportedMembers){scope.footprint=unavailable('unsupported');return;}
      subphase='direct-members';const observed=new Map(transitive.map(row=>[row.path,row]));
      for(const row of imports){if(!row.external||isBuiltin(row.path))continue;const path=target(row.path);if(!path||(!observed.has(path)&&!compilerExecutionUnitContains(scope.compilerUnit,pathToFileURL(path).href)))missingDirect++;}
      if(missingDirect){scope.footprint=unavailable('unobserved');return;}
      return observed;
    }));
    if(!observed)return;
    subphase='descriptor-capture';const owner=await observeCompilationPhase('runtime-footprint-capture',()=>proof(()=>captureLocalDevExternalFootprint(imports,{allowedRoots:scope.roots,timeoutMs:scope.proofDeadlineMs},[...observed.keys(),hostEntrypoint])));
    try{
      const baseline=await observeCompilationPhase('runtime-footprint-compare',()=>proof(async()=>{
        subphase='descriptor-compare';const baseline=owner.coldSnapshot();
        for(const row of baseline.files){if(row.path===hostEntrypoint||compilerExecutionUnitContains(scope.compilerUnit,pathToFileURL(row.path).href))continue;if(observed.get(row.path)?.digest!==row.digest)throw fail('load-bytes');}
        return baseline;
      }));
      if(scope.compilerUnit){const unit=scope.compilerUnit;subphase='final-currentness';await proof(()=>assertCompilerExecutionUnitCurrent(unit));}
      await observeCompilationPhase('runtime-footprint-encode',()=>proof(async()=>{
        subphase='final-currentness';const finalMiss=await revalidateArtifactFileWitnesses(snapshot.fileWitnesses);
        if(finalMiss){misses=[...misses.filter(row=>row.code!==finalMiss),{code:finalMiss,count:1}];throw fail('currentness');}
        subphase='encode';scope.footprint=snapshotLocalDevRuntimeFootprint({...(scope.compilerUnit?{compilerUnit:compilerExecutionUnitReference(scope.compilerUnit)}:{}),state:'complete',sourceBundleDigest,bundleURL:pathToFileURL(bundle).href,roots:scope.roots,baseline,
          resolutions:snapshot.fileWitnesses.resolutions.filter(row=>{const q=JSON.parse(row.query),o=JSON.parse(row.outcome);return q[0]==='node-load'?typeof q[1]==='string'&&q[1].startsWith('file:'):q[0]==='node-resolve'&&(compilerModuleMissingResolution(o)!==undefined||typeof o[0]==='string'&&!isBuiltin(o[0])&&fileURLToPath(o[0])!==bundle);}).map(row=>({query:normalized(row.query,pathToFileURL(bundle).href,'$owned-discovery-bundle'),outcome:normalized(row.outcome,pathToFileURL(bundle).href,'$owned-discovery-bundle')})),hostEntrypoint});
      }));
    }finally{const previous=subphase;subphase='descriptor-close';await observeCompilationPhase('runtime-footprint-close',()=>proof(()=>owner.close()));subphase=previous;}
  }).catch(()=>{scope.footprint=unavailable('currentness');});
  return scope.footprint;
}
export function capturedColdLocalDevRuntimeFootprint():LocalDevRuntimeFootprint{return localDevRuntimeFootprintScope()?.footprint??Object.freeze({state:'unavailable',check:'unobserved'});}

export interface LocalDevRuntimeFootprintOwner{readonly kind:'cold-runtime-footprint-owner';}
const owners=new WeakMap<object,{readonly data:LocalDevRuntimeFootprintComplete;readonly files:Awaited<ReturnType<typeof openLocalDevExternalFootprint>>;state:'open'|'closing';pending?:Promise<void>;failure?:Error;closing?:Promise<void>}>();
/** Private warm boot only; the descriptor carries the genuine joined cold
 * result, never fresh warm-build hashes. Reopening cannot change its rows. */
export async function openColdLocalDevRuntimeFootprint(value:LocalDevRuntimeFootprint|undefined,sourceBundleDigest:string):Promise<LocalDevRuntimeFootprintOwner>{
  const scope=localDevRuntimeFootprintScope();const data=value&&snapshotLocalDevRuntimeFootprint(value);
  if(scope?.mode!=='warm'||!data||data.state!=='complete'||data.sourceBundleDigest!==sourceBundleDigest||data.hostEntrypoint!==hostEntrypoint
    ||JSON.stringify(data.roots)!==JSON.stringify(scope.roots)
    ||Boolean(data.compilerUnit)!==Boolean(scope.compilerUnit)
    ||(scope.compilerUnit&&JSON.stringify(data.compilerUnit)!==JSON.stringify(compilerExecutionUnitReference(scope.compilerUnit))))throw fail('cold-baseline');
  const files=await withLocalDevRuntimeFootprintBudget(()=>openLocalDevExternalFootprint(data.baseline,{allowedRoots:scope.roots,timeoutMs:scope.proofDeadlineMs}),'external-open');
  const token=Object.freeze({kind:'cold-runtime-footprint-owner' as const});owners.set(token,{data,files,state:'open'});scope.warmOwner=token;
  try{await assertColdLocalDevRuntimeFootprintCurrent(token,sourceBundleDigest,data.baseline.imports);return token;}
  catch(cause){await closeColdLocalDevRuntimeFootprint(token);delete scope.warmOwner;throw cause;}
}
export async function assertColdLocalDevRuntimeFootprintCurrent(token:LocalDevRuntimeFootprintOwner,sourceBundleDigest:string,
  imports:readonly LocalDevExternalImport[],editedImports?:readonly LocalDevExternalImport[]){
  const record=token&&owners.get(token);if(!record||record.data.sourceBundleDigest!==sourceBundleDigest)throw fail('cold-baseline');
  if(record.state!=='open')throw fail('closed');if(record.failure)throw record.failure;if(record.pending)throw fail('busy');
  const accepted=(async()=>{
    const currentUnit=localDevRuntimeFootprintScope()?.compilerUnit;
    if(currentUnit)await assertLocalDevCompilerUnitCurrent();
    const requestPhase=localDevCompilerUnitRequestPhase();
    await withLocalDevRuntimeFootprintBudget(async()=>{
      await record.files.assertCurrent(imports, editedImports);
      // Inside a single warm producer request, run the opening external-file
      // proof before emission and the full metadata-only resolver replay plus
      // closing external-file proof after publication (before validated-stage).
      if(requestPhase!=='before'){
        await checkLocalDevRuntimeResolutions(record.data);
        // Preserve descriptor hashes around the fresh metadata-only resolver.
        await record.files.assertCurrent(imports, editedImports);
      }
    },'resolver');
    if(currentUnit)await assertLocalDevCompilerUnitCurrent();
    const scope=localDevRuntimeFootprintScope();if(scope?.warmBundle)await verifyWarmLocalDevRuntimeLoads(scope.warmBundle,sourceBundleDigest);
    if(record.state!=='open')throw fail('closed');
  })().catch(()=>{record.failure??=fail('currentness');throw record.failure;}).finally(()=>{delete record.pending;});
  record.pending=accepted;await accepted;
}
export function isColdLocalDevRuntimeFootprintOwner(value:unknown,sourceBundleDigest:string):value is LocalDevRuntimeFootprintOwner{
  return !!value&&typeof value==='object'&&owners.get(value)?.data.sourceBundleDigest===sourceBundleDigest;
}
export function closeColdLocalDevRuntimeFootprint(token:LocalDevRuntimeFootprintOwner):Promise<void>{
  const record=owners.get(token);if(!record)return Promise.resolve();if(record.closing)return record.closing;
  record.state='closing';record.closing=(async()=>{await record.pending?.catch(()=>{});await record.files.close();owners.delete(token);})();return record.closing;
}

function normalized(value:string,from:string,to:string){
  const visit=(value:unknown):unknown=>typeof value==='string'?(value===from||value.startsWith(`${from}?`)?to:value.startsWith('[')?(()=>{try{return JSON.stringify(visit(JSON.parse(value)));}catch{return value;}})():value):Array.isArray(value)?value.map(visit):value;
  return JSON.stringify(visit(JSON.parse(value)));
}
const warmLoadVerificationCache = new WeakMap<object, {
  readonly expected: ReadonlyMap<string, LocalDevRuntimeFootprintComplete['baseline']['files'][number]>;
  readonly baseline: ReadonlyMap<string, string>;
  readonly signatures: ReadonlySet<string>;
  readonly fixedParents: ReadonlySet<string>;
  readonly verifiedFiles: Set<string>;
  readonly verifiedResolutions: Set<string>;
}>();

/** Actual warm startup/load bytes must match the COLD observations, including
 * files loaded before warm discovery. Unknown formats/conditions force cold. */
export async function verifyWarmLocalDevRuntimeLoads(bundle:string,sourceBundleDigest:string){
  const scope=localDevRuntimeFootprintScope();if(scope?.mode!=='warm')return;
  function refuse(check:LocalDevRuntimeWarmFailureCheck):never{recordLocalDevRuntimeWarmFailure(check);throw fail(check);}
  scope.warmBundle??=bundle;if(scope.warmBundle!==bundle)refuse('baseline-replaced');
  const token=scope.warmOwner,record=token&&owners.get(token);if(!record||record.data.sourceBundleDigest!==sourceBundleDigest)refuse('cold-baseline');
  await withLocalDevRuntimeFootprintBudget(async()=>{
    const snap=scope.view.snapshot();if(snap.unobservedFileTargets||snap.fileWitnesses.ineligible.length)refuse('unobserved');
    let cached=warmLoadVerificationCache.get(record);
    if(!cached){
      const expected=new Map(record.data.baseline.files.map(row=>[row.path,row]));
      const baseline=new Map(record.data.resolutions.map(row=>[row.query,row.outcome]));
      const signatures=new Set(record.data.resolutions.map(row=>{const q=JSON.parse(row.query);const context=JSON.parse(q[2]);return q[0]==='node-resolve'?JSON.stringify(context.slice(0,2)):'';}));
      const fixedParents=new Set([pathToFileURL(hostEntrypoint).href,new URL('./local-dev-query-footprint-entry.js',import.meta.url).href]);
      cached={expected,baseline,signatures,fixedParents,verifiedFiles:new Set(),verifiedResolutions:new Set()};
      warmLoadVerificationCache.set(record,cached);
    }
    const {expected,baseline,signatures,fixedParents,verifiedFiles,verifiedResolutions}=cached;
    for(const row of snap.fileWitnesses.files){
      const fileKey=`${row.path}\0${row.digest}`;
      if(verifiedFiles.has(fileKey))continue;
      if(row.path===bundle){if(`sha256:${row.digest}`!==sourceBundleDigest)refuse('load-bytes');verifiedFiles.add(fileKey);continue;}
      if(expected.get(row.path)?.digest!==row.digest)refuse('new-load');
      verifiedFiles.add(fileKey);
    }
    const from=pathToFileURL(bundle).href,to='$owned-discovery-bundle';
    const pendingResolutions: typeof snap.fileWitnesses.resolutions[number][] = [];
    for(const row of snap.fileWitnesses.resolutions){
      const rowKey=`${row.query}\0${row.outcome}`;
      if(verifiedResolutions.has(rowKey))continue;
      pendingResolutions.push(row);
    }
    for(const row of pendingResolutions){
      const query=JSON.parse(row.query);if(query[0]!=='node-load'||typeof query[1]!=='string'||!query[1].startsWith('file:'))continue;
      const q=normalized(row.query,from,to),outcome=normalized(row.outcome,from,to);
      if(baseline.get(q)===outcome)continue;
      // The one fixed warm entry was data-hashed, not executed, in cold mode.
      // Its installed source must still load as ESM; no opaque/CJS source case.
      const loaded=JSON.parse(row.outcome);
      if(fileURLToPath(query[1])!==hostEntrypoint||JSON.stringify(loaded[0])!==JSON.stringify(['value','module']))refuse('load-format');
    }
    for(const row of resolutionRows(pendingResolutions)){
      if(fileURLToPath(JSON.parse(row.outcome)[0])===bundle)continue;
      const q=normalized(row.query,from,to),outcome=normalized(row.outcome,from,to);
      if(baseline.get(q)===outcome)continue;
      const query=JSON.parse(row.query),context=JSON.parse(query[2]),resolved=JSON.parse(row.outcome);
      // Fixed warm host edges were source-hashed by the cold owner. Their
      // targets and conditions are still closed to the original cold set.
      if(!fixedParents.has(context[2])||!signatures.has(JSON.stringify(context.slice(0,2)))||!expected.has(fileURLToPath(resolved[0])))refuse('resolution');
    }
    for(const row of pendingResolutions)verifiedResolutions.add(`${row.query}\0${row.outcome}`);
    if(await revalidateArtifactFileWitnesses(snap.fileWitnesses))refuse('currentness');
  },'verify-warm');
}
