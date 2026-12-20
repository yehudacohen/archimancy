import { withM2ParentCpuProfile,type M2ParentCpuObservation } from './fixtures/m2-parent-cpu-profile.js';
import { localNatsJetStreamImage } from '@archimancy/deployment-contract';
import { writeSync } from 'node:fs';
import { readM2TracerFailure, readM2TracerUpdateBoundary } from './fixtures/m2-query-tracer-diagnostic.js';
import { publicDiagnosticRecords } from '../../compiler/src/diagnostics/public-diagnostic-registry.js';
// Opt-in first served M2 tracer. No collection-time provider/process effects.
// A matching clean canonical build, current heavy claim and focused selection
// review are required BEFORE enabling this Local-only gate. No workflow faults.
import { execFile } from 'node:child_process';
import { cp, lstat, mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import { expect, it } from 'vitest';
import { observeOwnedDarwinProcessBirth } from '../../deployment-alchemy/test/fixtures/observe-process-birth.js';
import { openLocalNativeAtomicOperationStore } from '../src/local-native-atomic-operation-store.js';
import { withLocalNativeGenerationQualification } from '../src/local-native-compiler-issuer.js';
import { openApiLocalNativeOperationController } from '../src/local-native-operation-api.js';
import { primeLocalNativeQueryDevController, updateLocalNativeQueryDevController } from '../src/local-native-query-dev-controller.js';
import { createM2ReadyIncarnationObserver } from './fixtures/m2-query-incarnation-observation.js';
import { m2QueryFixturePrefix,renderM2QueryFixtureSource } from './fixtures/m2-query-fixture-source.js';
import { readNativeSourceEvidence, sameNativeSourceEvidence } from './fixtures/local-native-source-evidence.js';

const execute=promisify(execFile), enabled=process.env.ARCHIMANCY_M2_QUERY_TRACER_LIVE==='1' && process.env.ARCHIMANCY_M2_QUERY_REPEATED_TRACER_LIVE==='1';
const diagnosticCodes=new Set<string>(publicDiagnosticRecords.map(row=>row.code));

const object=(value:unknown):value is Record<string,unknown> => Boolean(value)&&typeof value==='object'&&!Array.isArray(value);
const required=(name:string) => { const value=process.env[name];if(!value)throw Error('M2_TRACER_HOST_INPUT_MISSING');return value; };
async function boundedJson(path:string) {
  if(!isAbsolute(path) || await realpath(path)!==path)throw Error('M2_TRACER_HOST_INPUT_INVALID');
  const metadata=await lstat(path);
  if(!metadata.isFile() || metadata.isSymbolicLink() || metadata.size>65536)throw Error('M2_TRACER_HOST_INPUT_INVALID');
  const value:unknown=JSON.parse(await readFile(path,'utf8'));if(!object(value))throw Error('M2_TRACER_HOST_INPUT_INVALID');return value;
}
async function assertClaim() {
  const state=await boundedJson(required('ARCHIMANCY_M2_HEAVY_CLAIM_FILE'));
  if(!object(state.active) || state.active.claimId!==required('ARCHIMANCY_M2_HEAVY_CLAIM_ID')
    || state.active.owner!==required('ARCHIMANCY_M2_HEAVY_CLAIM_OWNER'))throw Error('M2_TRACER_HEAVY_CLAIM_NOT_CURRENT');
}
const closedEnvironment=()=>{const path=required('ARCHIMANCY_M2_TOOLCHAIN_PATH');
  if(path.length>4096 || /[\r\n\0]/u.test(path) || path.split(':').some(part=>!isAbsolute(part)))throw Error('M2_TRACER_TOOLCHAIN_UNQUALIFIED');
  return {PATH:path,TMPDIR:tmpdir(),LANG:'C',TZ:'UTC'};};
async function freePorts() {
  const listeners:ReturnType<typeof createServer>[]=[],ports:number[]=[];
  try{for(let i=0;i<4;i++){const listener=createServer();listeners.push(listener);
    await new Promise<void>((yes,no)=>{listener.once('error',no);listener.listen(0,'127.0.0.1',yes);});
    const address=listener.address();if(!address || typeof address==='string')throw Error('M2_TRACER_PORT_UNAVAILABLE');ports.push(address.port);
  }return ports;}finally{await Promise.all(listeners.map(listener=>new Promise<void>((yes,no)=>listener.close(cause=>cause?no(cause):yes()))));}
}
async function absent(id:number,group=false) {
  const until=performance.now()+10000;
  while(performance.now()<until){try{process.kill(group?-id:id,0);}catch(cause){
    const code=object(cause)?Object.getOwnPropertyDescriptor(cause,'code')?.value:undefined;
    if(code==='ESRCH')return;if(code!=='EPERM')throw Error('M2_TRACER_RETIREMENT_PROBE_INVALID');
  }await new Promise<void>(yes=>setTimeout(yes,50));}
  throw Error('M2_TRACER_RETIREMENT_UNCONFIRMED');
}

it.runIf(enabled)('serves two same-query warm body edits with an unchanged sibling incarnation and a cold update baseline',async()=>{
  if(process.env.ARCHIMANCY_M2_PARENT_NATIVE_CPU_PROFILE==='1')throw Error('M2_TRACER_PROFILE_OFF_REQUIRED');
  if(process.platform!=='darwin' || !/^v22\./u.test(process.version))throw Error('M2_TRACER_TOOLCHAIN_UNQUALIFIED');
  await assertClaim();const repository=await realpath(fileURLToPath(new URL('../../../',import.meta.url)));
  const sourceEvidence=await readNativeSourceEvidence(repository),build=await boundedJson(required('ARCHIMANCY_M2_QUERY_TRACER_BUILD_RECEIPT'));
  if(sourceEvidence.dirty || build.head!==sourceEvidence.head || build.owner!==required('ARCHIMANCY_M2_HEAVY_CLAIM_OWNER')
    || build.claimId!==required('ARCHIMANCY_M2_HEAVY_CLAIM_ID') || build.name!=='build' || build.exitCode!==0
    || build.timedOut!==false || build.pidAbsent!==true || build.groupAbsent!==true)throw Error('M2_TRACER_MATCHING_BUILD_REQUIRED');
  const previousUmask=process.umask(0o077),root=await realpath(await mkdtemp(join(tmpdir(), 'neutral-m2-query-tracer-')));
  const sourceParent=resolve('.archimancy-tmp');await mkdir(sourceParent,{recursive:true});
  const sourceRoot=await realpath(await mkdtemp(join(sourceParent,'neutral-m2-query-tracer-'))),entrypoint=join(sourceRoot,'application.ts');
  // Preserve source/storage and provider volumes even after success. No root or
  // volume cleanup by prefix; only the original API owns provider retirement.
  const receipt=join(root,'receipt.json'),phases:unknown[]=[],knownPids=new Set<number>();
  const started=performance.now();let phase='preparation',terminal=false,closeJoined=false,knownAbsent=false,sourceCurrent=false,deadlineReached=false,activationRequested=false,readyReached=false;
  let controller:Awaited<ReturnType<typeof openApiLocalNativeOperationController>>|undefined;
  let inspector:Awaited<ReturnType<typeof openLocalNativeAtomicOperationStore>>|undefined;
  let editAction:'none'|'source-save'|'controller-update'|'http-readback'='none';
  const parentProfiles:M2ParentCpuObservation[]=[];const profileParent=<T>(label:'warm'|'cold',run:()=>Promise<T>)=>withM2ParentCpuProfile({enabled:process.env.ARCHIMANCY_M2_PARENT_NATIVE_CPU_PROFILE==='1',directory:root,label,run,record:row=>{parentProfiles.push(row);}});
  const timings:Record<string,number>={};let failure:unknown;let firstFailurePhase:string|undefined;let closeAtDeadline:Promise<unknown>|undefined;let deadlineTimer:ReturnType<typeof setTimeout>|undefined;
  const record=async()=>writeFile(receipt,`${JSON.stringify({head:sourceEvidence.head,tree:sourceEvidence.headTree,phase,firstFailurePhase,failureCode:failure instanceof Error?failure.message:undefined,terminal,succeeded:terminal&&!failure,closeJoined,knownAbsent,deadlineReached,activationRequested,readyReached,timings,phases,parentProfiles,
    knownPids:[...knownPids],root,sourceRoot,scope:'Two manual same-query private updates after file save; prime/startup/watcher excluded, application qualification outside this fixture. No workflow drain/version/ingress or recovery fault. Early failed activation retains non-terminal custody.'},null,2)}\n`,{mode:0o600});
  const step=async<T>(name:string,run:()=>Promise<T>):Promise<T>=>{phase=name;await record();await assertClaim();
    if(deadlineReached || performance.now()-started>12*60*1000)throw Error('M2_TRACER_CAMPAIGN_DEADLINE');
    const at=performance.now();try{const value=await run();timings[name]=performance.now()-at;await assertClaim();return value;}
    catch(cause){timings[name]=performance.now()-at;throw cause;}};
  const assertSourceCurrent=async()=>{await assertClaim();
    if(!sameNativeSourceEvidence(sourceEvidence,await readNativeSourceEvidence(repository)))throw Error('M2_TRACER_SOURCE_CHANGED');
  };
  // JSON-only Vitest reporters suppress console.info. A fixed fd1 pointer is
  // independent of reporter policy; it carries only these owned neutral paths.
  writeSync(1,`${JSON.stringify({fixture:'m2-query-native-tracer',root,sourceRoot,receipt})}\n`);
  try{
    const docker=async(...args:string[])=>{await assertClaim();return (await execute('docker',['--context','orbstack',...args],{env:closedEnvironment(),timeout:10000,maxBuffer:65536})).stdout.trim();};
    const images:unknown=JSON.parse(await docker('image','inspect','postgres:17-alpine','--format','{{json .RepoDigests}}'));
    const image=Array.isArray(images)?images.find((v):v is string=>typeof v==='string'&&/postgres@sha256:[a-f0-9]{64}$/u.test(v)):undefined;
    if(!image)throw Error('M2_TRACER_QUALIFIED_POSTGRES_IMAGE_MISSING');
    await docker('image','inspect',localNatsJetStreamImage,'--format','{{.Id}}');
    const ports=await freePorts(),[hostPort,alphaPort,betaPort,postgresPort]=ports;
    if(!hostPort||!alphaPort||!betaPort||!postgresPort)throw Error('M2_TRACER_PORT_UNAVAILABLE');
    phases.push({preActivationPorts:[...ports],verifiedUnboundByLoopbackBind:true,continuousReservation:false});await record();
    const prefix=m2QueryFixturePrefix(required('ARCHIMANCY_M2_HEAVY_CLAIM_ID')),template=await readFile(resolve('packages/server/test/fixtures/m2-authenticated-query-application.ts'),'utf8');
    const authored=renderM2QueryFixtureSource(template,{application:prefix,namespace:`${prefix}-system`,eventLogName:`${prefix}-events`,hostName:`${prefix}-host`,cursorPrefix:prefix,
      hostPort,alphaPort,betaPort,postgres:{context:'orbstack',image:image.includes('/')?image:`docker.io/library/${image}`,port:postgresPort,containerName:`${prefix}-postgres`,volumeName:`${prefix}-data`}});
    await writeFile(entrypoint,authored,{mode:0o600,flag:'wx'});
    await cp(resolve('packages/compiler/test/fixtures/query-reader-migrations'),join(sourceRoot,'query-reader-migrations'),{recursive:true,errorOnExist:true,force:false});
    const operationId='development',stateRoot=join(root,'authority'),configuration={operationId,application:prefix,entrypoint,compositionName:'composition',profile:'local',stateRoot,
      privateArtifactRoot:join(root,'artifacts'),releasedSnapshotRoot:join(root,'released'),configurationEnvironment:{},environment:'fresh' as const,
      genericSupervisorRecordPaths:[join(root,'legacy.json')],apiOwner:`fixture:${prefix}`,localRuntimeOutputReuse:'eligible-http-and-query' as const,
      localRuntimeCompilerHostPolicy:{heapMiB:4096,maximumGroupRssMiB:8192,timeoutMs:180000},localRuntimePreflightHostPolicy:{heapMiB:1024,timeoutMs:10000}}; // typecast: exact maintained Local host discriminants.
    controller=await step('open',()=>withLocalNativeGenerationQualification({maximumGenerations:8,maximumStoredBytes:1024*1024*1024,maximumPins:16,
      inventory:{maximumEntries:10000,maximumBytes:256*1024*1024,maximumDepth:16}},()=>openApiLocalNativeOperationController(configuration)));
    const owning=controller;deadlineTimer=setTimeout(()=>{deadlineReached=true;closeAtDeadline=owning.closeWithin(15000).catch(()=>undefined);},12*60*1000);deadlineTimer.unref();
    await step('cold-admission',()=>owning.admit());activationRequested=true;await step('cold-start-ready',()=>owning.startApplication());readyReached=true;
    inspector=await openLocalNativeAtomicOperationStore(stateRoot,{operationId,application:prefix,apiOwner:`fixture-reader:${prefix}`});const reader=inspector;
    const assertCurrent=async()=>{await assertClaim();if((await owning.status())?.applicationState!=='ready')throw Error('M2_TRACER_READY_REQUIRED');};
    const state=await reader.read(operationId);if(state?.applicationExecution?.state!=='ready')throw Error('M2_TRACER_READY_REQUIRED');
    const nodeAt=(port:number)=>{const rows=state.applicationExecution?.processes.filter(p=>Number(new URL(p.healthUrl).port)===port)??[];
      if(rows.length!==1||!rows[0])throw Error('M2_TRACER_QUERY_PAIR_MISSING');return rows[0].nodeId;};
    const nodes=[nodeAt(alphaPort),nodeAt(betaPort)] as const;
    const captureInventory=async()=>{const current=await reader.read(operationId);for(const p of current?.applicationExecution?.processes??[])knownPids.add(p.pid);};
    const observer=createM2ReadyIncarnationObserver({readState:()=>reader.read(operationId),assertCurrent,observeBirth:async pid=>{await assertClaim();return observeOwnedDarwinProcessBirth(pid);}});
    const query=async(port:number,name:string,expected:string,identity=true)=>{
      const signal=AbortSignal.timeout(10000);let response:Response;
      try{response=await fetch(`http://127.0.0.1:${port}/__archimancy/v1/queries/${encodeURIComponent(name)}/snapshot`,{
        method:'POST',headers:{'content-type':'application/json',...(identity?{'x-native-test-identity':'neutral-user'}:{})},body:'{"input":{}}',redirect:'error',signal});}
      catch{throw Error(signal.aborted?'M2_TRACER_QUERY_DEADLINE':'M2_TRACER_QUERY_TRANSPORT_UNAVAILABLE');}
      if(!identity){expect([401,403]).toContain(response.status);await response.body?.cancel();return;}
      if(response.status!==200){await response.body?.cancel();throw Error('M2_TRACER_QUERY_READ_FAILED');}
      if(!response.body)throw Error('M2_TRACER_QUERY_RESULT_INVALID');
      const stream=response.body.getReader(),chunks:Uint8Array[]=[];let bytes=0;
      try{while(true){const chunk=await stream.read();if(chunk.done)break;bytes+=chunk.value.length;if(bytes>65536)throw Error('M2_TRACER_QUERY_BODY_OVERSIZE');chunks.push(chunk.value);}}
      finally{await stream.cancel().catch(()=>{});stream.releaseLock();}
      const body=Buffer.concat(chunks).toString('utf8');
      let data:unknown;try{data=JSON.parse(body);}catch{throw Error('M2_TRACER_QUERY_RESULT_INVALID');}if(!object(data)||data.kind!=='snapshot'||!Array.isArray(data.value)||data.value.length!==1||!object(data.value[0])||data.value[0].id!==expected)throw Error('M2_TRACER_QUERY_RESULT_INVALID');
    };
    await captureInventory();const before=await step('before-incarnations',()=>observer.capture(nodes));
    await step('cold-readback',async()=>{await query(alphaPort,'records.alpha.v1','alpha-initial');await query(betaPort,'records.beta.v1','beta-unchanged');await query(alphaPort,'records.alpha.v1','',false);});
    const compiler=await step('prime-fixed-query-compiler',()=>primeLocalNativeQueryDevController(owning,'query.records.alpha.v1'));knownPids.add(compiler.processId);
    const changed=authored.replace("'alpha-initial'","'alpha-warm'");if(changed===authored)throw Error('M2_TRACER_EDIT_SEAM_MISSING');
    const warmAt=performance.now();await step('warm-edit-apply-readback',async()=>{editAction='source-save';await writeFile(entrypoint,changed,{mode:0o600});
      editAction='controller-update';await profileParent('warm',()=>updateLocalNativeQueryDevController(owning,'query.records.alpha.v1',changed));editAction='http-readback';await query(alphaPort,'records.alpha.v1','alpha-warm');});
    timings.warmSaveToResponseMs=performance.now()-warmAt;
    const firstChild=owning.updateObservation()?.compilation.compilerProcess?.observation;
    if(!firstChild||firstChild.state!=='complete'||!firstChild.phases.some(row=>row.phase==='compiler-unit-proof'))throw Error('M2_TRACER_CHILD_TIMING_UNOBSERVED');
    phases.push({firstChildRequestObservation:firstChild});
    await captureInventory();const after=await step('after-incarnations',()=>observer.capture(nodes));observer.assertUpdate(before,after,...nodes);
    await query(betaPort,'records.beta.v1','beta-unchanged');const oldAlpha=before.processes.find(p=>p.nodeId===nodes[0]);if(!oldAlpha)throw Error('M2_TRACER_QUERY_PAIR_MISSING');
    await absent(oldAlpha.pid);await absent(oldAlpha.pid,true);phases.push({warmChangedResponse:true,siblingIncarnationUnchanged:true,oldAlphaJoined:true,incarnations:{before,after}});
    const repeated=changed.replace("'alpha-warm'","'alpha-warm-second'");if(repeated===changed)throw Error('M2_TRACER_EDIT_SEAM_MISSING');
    const repeatAt=performance.now();await step('warm-repeat-apply-readback',async()=>{editAction='source-save';await writeFile(entrypoint,repeated,{mode:0o600});
      editAction='controller-update';await updateLocalNativeQueryDevController(owning,'query.records.alpha.v1',repeated);editAction='http-readback';await query(alphaPort,'records.alpha.v1','alpha-warm-second');});
    timings.secondWarmSaveToResponseMs=performance.now()-repeatAt;
    await captureInventory();const secondAfter=await step('after-second-incarnations',()=>observer.capture(nodes));observer.assertUpdate(after,secondAfter,...nodes);
    await query(betaPort,'records.beta.v1','beta-unchanged');const precedingAlpha=after.processes.find(p=>p.nodeId===nodes[0]);if(!precedingAlpha)throw Error('M2_TRACER_QUERY_PAIR_MISSING');
    await absent(precedingAlpha.pid);await absent(precedingAlpha.pid,true);
    const continuedCompiler=await step('continued-compiler-identity',()=>primeLocalNativeQueryDevController(owning,'query.records.alpha.v1'));
    knownPids.add(continuedCompiler.processId);if(continuedCompiler.processId!==compiler.processId)throw Error('M2_TRACER_COMPILER_RESTARTED');
    phases.push({secondWarmChangedResponse:true,secondSiblingIncarnationUnchanged:true,precedingAlphaJoined:true,sameCompilerProcess:true,incarnations:{before:after,after:secondAfter}});
    const child=owning.updateObservation()?.compilation.compilerProcess?.observation;
    if(!child||child.state!=='complete'||!child.phases.some(row=>row.phase==='compiler-unit-proof'))throw Error('M2_TRACER_CHILD_TIMING_UNOBSERVED');
    phases.push({childRequestObservation:child});
    const cold=repeated.replace("'alpha-warm-second'","'alpha-cold'"),coldAt=performance.now();
    await step('cold-edit-apply-readback',async()=>{editAction='source-save';await writeFile(entrypoint,cold,{mode:0o600});editAction='controller-update';await profileParent('cold',()=>owning.updateApplication());editAction='http-readback';await query(alphaPort,'records.alpha.v1','alpha-cold');});
    timings.coldSaveToResponseMs=performance.now()-coldAt;await captureInventory();await query(betaPort,'records.beta.v1','beta-unchanged');
    phases.push({coldBaseline:'same-controller public cold compile path; existing output byte reuse remains allowed',coldChangedResponse:true});
  }catch(cause){firstFailurePhase=phase;const diagnostic=readM2TracerFailure(cause,diagnosticCodes);
    let updateBoundary:ReturnType<typeof readM2TracerUpdateBoundary>|undefined;
    try{updateBoundary=readM2TracerUpdateBoundary(controller?.updateObservation());}catch{ /* Observations cannot replace the failure. */ }
    phases.push({failedStep:diagnostic,editAction,...(updateBoundary?{updateBoundary}:{})});failure=Error(diagnostic.code);}
  finally{
    if(deadlineTimer)clearTimeout(deadlineTimer);phase='owning-close';await record();
    try{if(controller){const outcome=await controller.closeWithin(15000);if(outcome.outcome==='close-incomplete'){phases.push({closeIncomplete:true,progress:controller.closeObservation()});await record();await controller.close();}closeJoined=true;}else closeJoined=true;await closeAtDeadline;}
    catch{firstFailurePhase??='owning-close';failure??=Error('M2_TRACER_CLOSE_UNCONFIRMED');}
    inspector?.close();
    if(closeJoined){try{for(const pid of knownPids){await absent(pid);await absent(pid,true);}knownAbsent=true;phases.push({knownPidsAndGroupsAbsent:true});}
      catch{firstFailurePhase??='retirement';failure??=Error('M2_TRACER_RETIREMENT_UNCONFIRMED');}}
    try{await assertSourceCurrent();sourceCurrent=true;}
    catch{firstFailurePhase??='source-currentness';failure??=Error('M2_TRACER_CURRENTNESS_UNCONFIRMED');}
    terminal=closeJoined&&knownAbsent&&sourceCurrent&&(!activationRequested||readyReached);phase=terminal&&!failure?'complete':'refused';await record();process.umask(previousUmask);
  }
  if(failure)throw failure;expect(terminal).toBe(true);
},20*60*1000);
