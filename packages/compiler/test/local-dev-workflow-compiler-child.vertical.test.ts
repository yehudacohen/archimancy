// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
// Opt-in genuine cold compiler child + joined inventory only. No generated
// worker/module import, SDK init, fd3, engine/native pool or provider effect.
import type { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { mkdtemp, realpath, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { assertInjectedCompilerGateClaim, prepareNeutralCompilerClaim } from './fixtures/local-dev-compiler-neutral-claim.js';
import { digestApplicationDeploymentValue } from '@archimancy/deployment-contract';
import { compileApplicationOperationCatalog, compileApplicationWorkloadAuthority, applicationStaticAuthorityManifest } from '../src/application-operations/index.js';
import { workflowContract } from '../src/application-workflows/contracts.js';
import { discoverApplicationGraphWithExports } from '../src/pipeline/index.js';
import { localApplicationRuntimeSourceIdentity } from '../src/pipeline/local-application-runtime.js';
import { runIsolatedLocalRuntimeCompiler, isLocalRuntimeCompilerRefusalCode, localRuntimeCompilerGenerationCompletion, localRuntimeCompilerEmissionInput } from '../src/pipeline/local-runtime-compiler-process.js';
import { inspectCurrentJoinedLocalDevWorkflowEmissionFiles } from '../src/pipeline/local-dev-workflow-joined-emission.js';
import { allocateLocalRuntimeGeneration, completeAllocatedLocalRuntimeGeneration } from '../src/pipeline/local-runtime-generation-directory.js';
import { captureCompletedLocalRuntimeGenerationInventory } from '../src/pipeline/local-runtime-generation-inventory.js';
const owned=vi.hoisted(() => ({ report:undefined as string | undefined,root:undefined as string | undefined,claim:undefined as (() => void) | undefined,
  children:[] as { pid:number; pgid:number; closed:boolean }[] }));
vi.mock('node:child_process',async original => {
  const actual=await original<typeof import('node:child_process')>();
  return { ...actual,spawn:(...args:Parameters<typeof spawn>) => {
    const [executable,argv,options]=args;
    if (Array.isArray(argv) && typeof argv[1]==='string' && argv[1].endsWith('/pipeline/local-runtime-compiler-entry.js')) {
      // Neutral fixture correlation before the existing detached spawn. The
      // EXTERNAL gate runner must separately own the real canonical host claim;
      // no coordination repository, owner identifier or host claim lives here.
      if (!owned.claim || !owned.report || executable!==process.execPath || options?.detached!==true) throw new Error('NEUTRAL_CLAIM_REQUIRED');
      owned.claim();
      assertInjectedCompilerGateClaim(process.env.ARCHIMANCY_LOCAL_DEV_WORKFLOW_COMPILER_CLAIM,
        process.env.ARCHIMANCY_LOCAL_DEV_WORKFLOW_COMPILER_CLAIM_STATE);
      const child=actual.spawn(...args);
      if (child.pid!==undefined) {
        const row={ pid:child.pid,pgid:child.pid,closed:false }; owned.children.push(row);
        writeFileSync(owned.report,`${JSON.stringify({ state:'running',root:owned.root,children:owned.children })}\n`);
        child.once('close',() => { row.closed=true; });
      }
      return child;
    }
    return actual.spawn(...args);
  } };
});
const enabled=process.env.ARCHIMANCY_LOCAL_DEV_WORKFLOW_COMPILER_CHILD_GATE==='1';
function absent(pid:number) { try { process.kill(pid,0); return false; } catch (cause) { return !!cause && typeof cause==='object' && Reflect.get(cause,'code')==='ESRCH'; } }
it.skipIf(!enabled)('binds actual selected child emission to its real joined writer and complete original bytes',async () => {
  const report=process.env.ARCHIMANCY_LOCAL_DEV_WORKFLOW_COMPILER_REPORT;
  if (!report) throw new Error('NEUTRAL_REPORT_REQUIRED');
  const root=await realpath(await mkdtemp(join(tmpdir(), 'archimancy-neutral-qualified-compiler-')));
  owned.report=report; owned.root=root; owned.children=[]; owned.claim=prepareNeutralCompilerClaim(root);
  await writeFile(report,`${JSON.stringify({ state:'running',root,children:[] })}\n`);
  const entrypoint=fileURLToPath(new URL('./fixtures/local-dev-qualified-workflow.ts',import.meta.url));
  const began=performance.now(); let phase:'source-discovery' | 'compiler-emission' | 'complete-inventory' | 'byte-correspondence'='source-discovery';
  let observations=0,lastCompilation:unknown,bundlingCount=0,bundlingMs=0,compilerMs:number | undefined;
  let completeInventory:{ files:number; logicalBytes:number; digest:string } | undefined;
  try {
  const found=await discoverApplicationGraphWithExports(entrypoint,'composition',{ profile:'local' });
  if (!found.ok || !found.value.sourceBundleDigest || !found.value.selectedImplementationPlan) throw new Error('NEUTRAL_DISCOVERY_REQUIRED');
  const graph=found.value.graph,workers=graph.nodes.filter(node => node.kind==='workflowWorker'),worker=workers[0];
  expect(workers).toHaveLength(1); if (!worker) throw new Error('NEUTRAL_WORKER_REQUIRED');
  const catalog=compileApplicationOperationCatalog(graph);
  const contract=workflowContract(graph,worker,catalog,compileApplicationWorkloadAuthority(graph,catalog),[],applicationStaticAuthorityManifest(graph),'local');
  const allocation=await allocateLocalRuntimeGeneration(root,'a'.repeat(64));
  phase='compiler-emission';
  const started=performance.now();
  const result=await runIsolatedLocalRuntimeCompiler({ entrypoint,compositionName:'composition',profile:'local',outDir:allocation.directory,
    sourceBundleDigest:found.value.sourceBundleDigest,graphDigest:digestApplicationDeploymentValue(graph),sourcePlanDigest:digestApplicationDeploymentValue(found.value.selectedImplementationPlan),
    requirementsDigest:`sha256:${'a'.repeat(64)}`,expectedRuntimeSourceIdentity:await localApplicationRuntimeSourceIdentity(graph,entrypoint),retainedOutputBudgetBytes:128*1024*1024,
    configurationEnvironment:{},privateConfiguration:[],privateCredentialMetadata:[],workflowQualificationWorkerId:worker.id,
  },{ heapMiB:1024,maximumGroupRssMiB:4096,timeoutMs:60000 },observation => {
    observations++; if (observation.kind==='compilation') lastCompilation=observation.observation;
    else if (observation.kind==='bundling') { bundlingCount++; bundlingMs+=observation.durationMs; }
    // Root-refusal progress is diagnostic DATA, never a bundling duration.
  });
  compilerMs=performance.now()-started;
  expect(owned.children).toHaveLength(1);
  for (const child of owned.children) { expect(child.closed).toBe(true); expect(absent(child.pid)).toBe(true); expect(absent(-child.pgid)).toBe(true); }
  phase='complete-inventory';
  const completed=await completeAllocatedLocalRuntimeGeneration(allocation,localRuntimeCompilerGenerationCompletion(result));
  const inventory=await captureCompletedLocalRuntimeGenerationInventory(completed,{ maximumEntries:512,maximumBytes:128*1024*1024,maximumDepth:16 });
  completeInventory={ files:inventory.files.length,logicalBytes:inventory.logicalBytes,digest:inventory.digest };
  phase='byte-correspondence';
  const description=await inspectCurrentJoinedLocalDevWorkflowEmissionFiles(result,contract,inventory);
  expect(description.input).toBe(localRuntimeCompilerEmissionInput(result)); expect(description.candidate).toBe(result.workflowQualification);
  await expect(inspectCurrentJoinedLocalDevWorkflowEmissionFiles({ ...result },contract,inventory)).rejects.toThrow('COMPLETION_UNISSUED');
  await expect(inspectCurrentJoinedLocalDevWorkflowEmissionFiles(result,contract,{ ...inventory })).rejects.toThrow('INVENTORY_UNISSUED');
  await writeFile(report,`${JSON.stringify({ state:'passed',root,children:owned.children,candidate:description.candidate,compilerMs,
    completeInventory:{ files:inventory.files.length,logicalBytes:inventory.logicalBytes,digest:inventory.digest },observations,bundlingCount,bundlingMs,lastCompilation,
    emittedModuleExecuted:false,nativeAuthorityIssued:false,fixtureRetained:true },null,2)}\n`);
  } catch (cause) {
    const candidate=cause instanceof Error ? Object.getOwnPropertyDescriptor(cause,'code')?.value : undefined;
    const code=isLocalRuntimeCompilerRefusalCode(candidate) ? candidate : 'NEUTRAL_COMPONENT_REFUSED';
    await writeFile(report,`${JSON.stringify({ state:'refused',root,children:owned.children,phase,code,elapsedMs:performance.now()-began,compilerMs,completeInventory,observations,bundlingCount,bundlingMs,lastCompilation,emittedModuleExecuted:false,fixtureRetained:true },null,2)}\n`);
    throw cause;
  }
},100000);
