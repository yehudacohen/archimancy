import type { M2ParentCpuObservation } from './fixtures/m2-parent-cpu-profile.js';
import { localNatsJetStreamImage } from '@archimancy/deployment-contract';
import { writeSync } from 'node:fs';
import { readM2TracerFailure, readM2TracerUpdateBoundary, readM2TracerCloseBoundary } from './fixtures/m2-query-tracer-diagnostic.js';
import { publicDiagnosticRecords } from '../../compiler/src/diagnostics/public-diagnostic-registry.js';
// Opt-in first served M2 tracer. No collection-time provider/process effects.
// A matching clean canonical build, current heavy claim and focused selection
// review are required BEFORE enabling this Local-only gate. No workflow faults.
import { execFile } from 'node:child_process';
import { cp, lstat, mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import { expect, it } from 'vitest';
import { observeOwnedDarwinProcessBirth } from '../../deployment-alchemy/test/fixtures/observe-process-birth.js';
import type { openLocalNativeAtomicOperationStore as OpenStore } from '../src/local-native-atomic-operation-store.js';
import type { openApiLocalNativeOperationController as OpenController } from '../src/local-native-operation-api.js';
import type { startLocalDevelopmentWatcher as StartWatcher } from '../../cli/src/local-development-command.js';
import { createM2ReadyIncarnationObserver } from './fixtures/m2-query-incarnation-observation.js';
import { m2QueryFixturePrefix,renderM2QueryFixtureSource } from './fixtures/m2-query-fixture-source.js';
import { readNativeSourceEvidence, sameNativeSourceEvidence } from './fixtures/local-native-source-evidence.js';

const execute=promisify(execFile), enabled=process.env.ARCHIMANCY_M2_QUERY_TRACER_LIVE==='1' && process.env.ARCHIMANCY_M2_QUERY_ROOT_REFRESH_LIVE==='1';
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
  const claims: unknown[] = Array.isArray(state.actives) ? state.actives : [state.active];
  if (!claims.some(claim => object(claim) && claim.claimId === required('ARCHIMANCY_M2_HEAVY_CLAIM_ID')
    && claim.owner === required('ARCHIMANCY_M2_HEAVY_CLAIM_OWNER'))) throw Error('M2_TRACER_HEAVY_CLAIM_NOT_CURRENT');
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

it.runIf(enabled)('serves watched query, command and shared-module edits without interrupting the neutral application',async()=>{
  if(process.env.ARCHIMANCY_M2_PARENT_NATIVE_CPU_PROFILE==='1')throw Error('M2_TRACER_PROFILE_OFF_REQUIRED');
  if(process.platform!=='darwin' || !/^v22\./u.test(process.version))throw Error('M2_TRACER_TOOLCHAIN_UNQUALIFIED');
  await assertClaim();const repository=await realpath(fileURLToPath(new URL('../../../',import.meta.url)));
  const sourceEvidence=await readNativeSourceEvidence(repository),build=await boundedJson(required('ARCHIMANCY_M2_QUERY_TRACER_BUILD_RECEIPT'));
  if(sourceEvidence.dirty || build.head!==sourceEvidence.head || build.owner!==required('ARCHIMANCY_M2_HEAVY_CLAIM_OWNER')
    || build.claimId!==required('ARCHIMANCY_M2_HEAVY_CLAIM_ID') || build.name!=='build' || build.exitCode!==0
    || build.timedOut!==false || build.pidAbsent!==true || build.groupAbsent!==true
    || typeof build.consumerRoot !== 'string' || !isAbsolute(build.consumerRoot)
    || await realpath(build.consumerRoot) !== build.consumerRoot) throw Error('M2_TRACER_MATCHING_BUILD_REQUIRED');
  const consumerRoot = build.consumerRoot;
  const consumerRequire = createRequire(join(consumerRoot, 'package.json'));
  const serverEntry = consumerRequire.resolve('@archimancy/server/local-native-operation-api');
  const importConsumer = async <T>(path: string): Promise<T> => {
    const canonical = await realpath(path);
    if (!canonical.startsWith(join(consumerRoot, 'node_modules') + '/')) throw Error('M2_TRACER_MATCHING_BUILD_REQUIRED');
    // typecast: These are the declared exports from the exact packed build. static-import-exception: that consumer exists only after install.
    return await import(/* @vite-ignore */ pathToFileURL(canonical).href) as T;
  };
  const [{ openApiLocalNativeOperationController }, { openLocalNativeAtomicOperationStore }, { startLocalDevelopmentWatcher }] = await Promise.all([
    importConsumer<{ openApiLocalNativeOperationController: typeof OpenController }>(serverEntry),
    importConsumer<{ openLocalNativeAtomicOperationStore: typeof OpenStore }>(join(dirname(serverEntry), 'local-native-atomic-operation-store.js')),
    importConsumer<{ startLocalDevelopmentWatcher: typeof StartWatcher }>(consumerRequire.resolve('@archimancy/cli/local-development-watcher')),
  ]);
  const previousUmask=process.umask(0o077),root=await realpath(await mkdtemp(join(tmpdir(), 'neutral-m2-query-tracer-')));
  const sourceParent=join(consumerRoot,'.archimancy-tmp');await mkdir(sourceParent,{recursive:true});
  const sourceRoot=await realpath(await mkdtemp(join(sourceParent,'neutral-m2-query-tracer-'))),entrypoint=join(sourceRoot,'application.ts');
  // Preserve source/storage and provider volumes even after success. No root or
  // volume cleanup by prefix; only the original API owns provider retirement.
  const receipt=join(root,'receipt.json'),phases:unknown[]=[],knownPids=new Set<number>();
  const started=performance.now();let phase='preparation',terminal=false,closeJoined=false,knownAbsent=false,sourceCurrent=false,deadlineReached=false,activationRequested=false,readyReached=false;
  let controller:Awaited<ReturnType<typeof openApiLocalNativeOperationController>>|undefined;
  let watcher:ReturnType<typeof startLocalDevelopmentWatcher>|undefined;const watchAbort=new AbortController();let abortWatcherWait:((cause:Error)=>void)|undefined;let watcherReadyTimer:ReturnType<typeof setTimeout>|undefined;
  let inspector:Awaited<ReturnType<typeof openLocalNativeAtomicOperationStore>>|undefined;
  let editAction:'none'|'source-save'|'controller-update'|'http-readback'='none';
  const parentProfiles:M2ParentCpuObservation[]=[];
  const timings:Record<string,number>={};let failure:unknown;let firstFailurePhase:string|undefined;let closeAtDeadline:Promise<unknown>|undefined;let deadlineTimer:ReturnType<typeof setTimeout>|undefined;
  const record=async()=>writeFile(receipt,`${JSON.stringify({head:sourceEvidence.head,tree:sourceEvidence.headTree,phase,firstFailurePhase,failureCode:failure instanceof Error?failure.message:undefined,terminal,succeeded:terminal&&!failure,closeJoined,knownAbsent,deadlineReached,activationRequested,readyReached,timings,phases,parentProfiles,
    knownPids:[...knownPids],root,sourceRoot,scope:'Query, command and shared-module edits through the polling watcher and public updateApplication. Traffic and process identities cover one neutral lifetime. A query input change exercises structural fallback.'},null,2)}\n`,{mode:0o600});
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
    const baseSource=renderM2QueryFixtureSource(template,{application:prefix,namespace:`${prefix}-system`,eventLogName:`${prefix}-events`,hostName:`${prefix}-host`,cursorPrefix:prefix,
      hostPort,alphaPort,betaPort,postgres:{context:'orbstack',image:image.includes('/')?image:`docker.io/library/${image}`,port:postgresPort,containerName:`${prefix}-postgres`,volumeName:`${prefix}-data`}});
    const shared = join(sourceRoot, 'src', 'shared-label.ts');
    await mkdir(join(sourceRoot, 'src'));
    // Use the named JetStream volume so the fixture needs no host disk image.
    // The alpha gateway holds both a closed member and a member that imports the helper.
    const authored = `import { label } from './src/shared-label.js';\n${baseSource.replace(", storageSize: '1Gi'", '')
        .replace('const Beta =', `const Shared = application.query('records.shared.v1', {
  input: type({}), output: Record.schema.select.array(), database, reads: [Record],
  authorize: ({ principal }) => principal.identity?.subject === 'neutral-user',
  run: async () => [{ id: label('shared-initial') }],
}).public();
const Beta =`)
        .replace('queries: [Alpha]', 'queries: [Alpha, Shared]')
        .replace('export const composition = application.composition;', `
Record.create.beforeCommit({}, async record => {
  if (label(record.identity) === 'denied-command-initial') throw new Error('Neutral command declined');
});
export const composition = application.composition;
`)}`;
    await writeFile(shared, 'export const label = (value: string) => value;\n', { mode: 0o600, flag: 'wx' });
    await writeFile(entrypoint,authored,{mode:0o600,flag:'wx'});
    await cp(resolve('packages/compiler/test/fixtures/query-reader-migrations'),join(sourceRoot,'query-reader-migrations'),{recursive:true,errorOnExist:true,force:false});
    // Match the development host's supported proof deadline during shared runs.
    const operationId='development',stateRoot=join(root,'authority'),configuration={operationId,application:prefix,entrypoint,compositionName:'composition',profile:'local',stateRoot,
      privateArtifactRoot:join(root,'artifacts'),releasedSnapshotRoot:join(root,'released'),configurationEnvironment:{},environment:'fresh' as const,
      genericSupervisorRecordPaths:[join(root,'legacy.json')],apiOwner:`fixture:${prefix}`,localRuntimeOutputReuse:'eligible-http-and-query' as const,localDevQueryRefresh:'root-query-body' as const,
      localRuntimeGenerationRetentionHostPolicy: { maximumGenerations: 8, maximumStoredBytes: 1024 * 1024 * 1024, maximumPins: 16,
        inventory: { maximumEntries: 10000, maximumBytes: 256 * 1024 * 1024, maximumDepth: 16 } },
      localRuntimeCompilerHostPolicy:{heapMiB:4096,maximumGroupRssMiB:8192,timeoutMs:180000,proofDeadlineMs:60000},localRuntimePreflightHostPolicy:{heapMiB:1024,timeoutMs:10000}}; // typecast: exact maintained Local host discriminants.
    controller=await step('open',()=>openApiLocalNativeOperationController(configuration));
    const owning=controller;deadlineTimer=setTimeout(()=>{deadlineReached=true;abortWatcherWait?.(Error('M2_TRACER_CAMPAIGN_DEADLINE'));closeAtDeadline=owning.closeWithin(15000).catch(()=>undefined);},12*60*1000);deadlineTimer.unref();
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
    const readback = async (alpha: string, sharedLabel: string) => {
      await query(alphaPort, 'records.alpha.v1', alpha);
      await query(alphaPort, 'records.shared.v1', sharedLabel);
      await query(betaPort, 'records.beta.v1', 'beta-unchanged');
    };
    await step('cold-readback', async () => {
      await readback('alpha-initial', 'shared-initial');
      await query(alphaPort, 'records.alpha.v1', '', false);
    });
    let completed=0,watchFailure:Error|undefined;
    let awaiting:{resolve:()=>void;reject:(cause:Error)=>void}|undefined;
    abortWatcherWait=cause=>{const pending=awaiting;awaiting=undefined;pending?.reject(cause);};
    watcher=startLocalDevelopmentWatcher({projectRoot:sourceRoot,applicationEntrypoint:entrypoint,outDir:configuration.privateArtifactRoot,signal:watchAbort.signal,
      async rebuild(){await assertClaim();editAction='controller-update';const result=await owning.updateApplication();
        if(result.phase!=='ready'||result.applicationState!=='ready')throw Error('M2_TRACER_READY_REQUIRED');
        completed++;const pending=awaiting;awaiting=undefined;pending?.resolve();},
      onError(cause){watchFailure=cause;const pending=awaiting;awaiting=undefined;pending?.reject(cause);}});
    // Subscribe synchronously: phase receipt/claim I/O below may yield after
    // chokidar has already emitted ready. Ready is a one-shot event, not replay.
    const watcherReady=new Promise<void>((yes,no)=>{
      watcherReadyTimer=setTimeout(()=>no(Error('M2_TRACER_WATCHER_READY_DEADLINE')),10000);
      watcher?.once('ready',()=>{clearTimeout(watcherReadyTimer);yes();});watcher?.once('error',cause=>{clearTimeout(watcherReadyTimer);no(cause);});});
    void watcherReady.catch(()=>{});
    await step('polling-watcher-ready',()=>watcherReady);
    const saveAndObserve=async(path:string,source:string,sharedLabel:string)=>{
      if(watchFailure||awaiting)throw watchFailure??Error('M2_TRACER_WATCHER_BUSY');
      const done=new Promise<void>((yes,no)=>{awaiting={resolve:yes,reject:no};});void done.catch(()=>{});
      editAction='source-save';await writeFile(path,source,{mode:0o600});await done;
      editAction='http-readback';await readback('alpha-edited', sharedLabel);
    };
    const processor = state.applicationExecution.processes.filter(row => row.nodeId.startsWith('runtime:processor:'));
    const command = processor[0]?.nodeId;
    if (processor.length !== 1 || !command) throw Error('M2_PROCESS_MEMBERSHIP_INVALID');
    let current = new Map(state.applicationExecution.processes.map(row => [row.nodeId, row]));
    const queryEdit = authored.replace("'alpha-initial'", "'alpha-edited'");
    const commandEdit = queryEdit.replace("'denied-command-initial'", "'denied-command-edited'");
    const edits = [
      { name: 'query', source: entrypoint, bytes: queryEdit, changed: [nodes[0]], sharedLabel: 'shared-initial' },
      { name: 'command', source: entrypoint, bytes: commandEdit, changed: [command], sharedLabel: 'shared-initial' },
      { name: 'module', source: shared, bytes: "export const label = (value: string) => value + '-shared';\n",
        changed: [nodes[0], command], sharedLabel: 'shared-initial-shared' },
    ];
    for (const edit of edits) {
      await step(`warm-${edit.name}-edit`, async () => {
        const snapshots = [[alphaPort, 'records.alpha.v1'], [alphaPort, 'records.shared.v1'], [betaPort, 'records.beta.v1']] as const;
        let polling = true, requests = 0, failures = 0;
        function probe() {
          return Promise.all(snapshots.map(async ([port, name]) => {
            ++requests;
            try {
              const response = await fetch(`http://127.0.0.1:${port}/__archimancy/v1/queries/${name}/snapshot`, {
                method: 'POST', headers: { 'content-type': 'application/json', 'x-native-test-identity': 'neutral-user' },
                body: '{"input":{}}', redirect: 'error', signal: AbortSignal.timeout(5000),
              });
              if (response.status !== 200) ++failures;
              await response.body?.cancel();
            } catch { ++failures; }
          }));
        }
        await probe();
        const traffic = (async () => {
          while (polling) {
            await probe();
            await new Promise<void>(resolve => setTimeout(resolve, 50));
          }
        })();
        try {
          await saveAndObserve(edit.source, edit.bytes, edit.sharedLabel);
          await captureInventory();
        } finally {
          polling = false;
          await traffic;
          const update = owning.updateObservation();
          const compiler = update?.compilation?.compilerProcess?.observation;
          phases.push({ edit: edit.name, requests, failures, selection: update?.refreshSelection,
            discoveryMs: update?.compilation?.phases.find(row => row.phase === 'discovery')?.inclusiveMs,
            compilerDiscoveryMs: compiler?.phases.find(row => row.phase === 'discovery')?.inclusiveMs });
        }
        const selection = owning.updateObservation()?.refreshSelection;
        if (requests <= snapshots.length || failures) throw Error('M2_TRACER_REFRESH_TRAFFIC_FAILED');
        if (selection?.kind !== 'artifact-only' || selection.count !== edit.changed.length)
          throw Error('M2_TRACER_AUTOMATIC_WARM_PATH_UNOBSERVED');
        const next = (await reader.read(operationId))?.applicationExecution;
        if (next?.state !== 'ready') throw Error('M2_TRACER_READY_REQUIRED');
        expect(next.processes.map(row => row.nodeId).sort()).toEqual([...current.keys()].sort());
        for (const row of next.processes) {
          const previous = current.get(row.nodeId);
          if (!previous) throw Error('M2_PROCESS_MEMBERSHIP_INVALID');
          if (edit.changed.includes(row.nodeId)) {
            expect(row.configurationDigest).not.toEqual(previous.configurationDigest);
            if (edit.name !== 'query') expect(row.pid).not.toEqual(previous.pid);
            if (row.pid !== previous.pid) {
              await absent(previous.pid);
              await absent(previous.pid, true);
            }
          } else {
            expect(row.configurationDigest).toEqual(previous.configurationDigest);
            expect(row.pid).toEqual(previous.pid);
          }
        }
        current = new Map(next.processes.map(row => [row.nodeId, row]));
        const after = await observer.capture(nodes);
        if (edit.name === 'query') {
          expect(after.processes.find(row => row.nodeId === nodes[0])?.birth)
            .toEqual(before.processes.find(row => row.nodeId === nodes[0])?.birth);
        }
        expect(after.processes.find(row => row.nodeId === nodes[1]))
          .toEqual(before.processes.find(row => row.nodeId === nodes[1]));
        expect(after.activationId).toBe(before.activationId);
        expect(after.epoch).toBe(before.epoch);
      });
    }
    if (completed !== edits.length) throw Error('M2_TRACER_UNEXPECTED_UPDATE_COUNT');
    const structural = commandEdit.replace("input: type({}), output:", "input: type({ 'hint?': 'string' }), output:");
    if (structural === commandEdit) throw Error('M2_TRACER_EDIT_SEAM_MISSING');
    await step('structural-edit-readback', () => saveAndObserve(entrypoint, structural, 'shared-initial-shared'));
    await captureInventory();
    const cold = owning.updateObservation();
    if (cold?.refreshSelection?.kind !== 'structural' || !cold.compilation?.phases.some(row => row.phase === 'compile-emit'))
      throw Error('M2_TRACER_COLD_FALLBACK_UNOBSERVED');
    phases.push({ structuralSelection: cold.refreshSelection });
  }catch(cause){firstFailurePhase=phase;const diagnostic=readM2TracerFailure(cause,diagnosticCodes);
    let updateBoundary:ReturnType<typeof readM2TracerUpdateBoundary>|undefined;
    try{updateBoundary=readM2TracerUpdateBoundary(controller?.updateObservation());}catch{ /* Observations cannot replace the failure. */ }
    phases.push({failedStep:diagnostic,editAction,...(updateBoundary?{updateBoundary}:{})});failure=Error(diagnostic.code);}
  finally{
    if(deadlineTimer)clearTimeout(deadlineTimer);phase='owning-close';await record();
    if(watcherReadyTimer)clearTimeout(watcherReadyTimer);watchAbort.abort();try{await watcher?.close();}catch{failure??=Error('M2_TRACER_WATCHER_CLOSE_UNCONFIRMED');}
    try{if(controller){const outcome=await controller.closeWithin(15000);if(outcome.outcome==='close-incomplete'){phases.push({closeIncomplete:true,progress:controller.closeObservation()});await record();await controller.close();}closeJoined=true;}else closeJoined=true;await closeAtDeadline;}
    catch{firstFailurePhase??='owning-close';failure??=Error('M2_TRACER_CLOSE_UNCONFIRMED');
      try{phases.push({owningCloseRejected:true,closeObservation:readM2TracerCloseBoundary(controller?.closeObservation())});}catch{/* Passive diagnostics cannot replace the failure. */}}
    inspector?.close();
    if(closeJoined){try{for(const pid of knownPids){await absent(pid);await absent(pid,true);}knownAbsent=true;phases.push({knownPidsAndGroupsAbsent:true});}
      catch{firstFailurePhase??='retirement';failure??=Error('M2_TRACER_RETIREMENT_UNCONFIRMED');}}
    try{await assertSourceCurrent();sourceCurrent=true;}
    catch{firstFailurePhase??='source-currentness';failure??=Error('M2_TRACER_CURRENTNESS_UNCONFIRMED');}
    terminal=closeJoined&&knownAbsent&&sourceCurrent&&(!activationRequested||readyReached);phase=terminal&&!failure?'complete':'refused';await record();process.umask(previousUmask);
  }
  if(failure)throw failure;expect(terminal).toBe(true);
},20*60*1000);
