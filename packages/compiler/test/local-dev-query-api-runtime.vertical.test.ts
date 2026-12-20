// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
// Inert integration: REAL cold native compilation, baseline registry, private
// registration, manifest/container readers, nominal lowering, immutable publisher
// and byte pins. Cold writer/completion, Ready, warm IPC origin and parser are
// explicit seams; private-file read hooks provide controlled race boundaries.
// Private configuration uses the normal selected proof and owned files.
// No authored application, child, provider or HTTP runs.

import { createHash } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, unlink, writeFile } from 'node:fs/promises';
import { Session } from 'node:inspector';
import { basename, dirname, isAbsolute, join } from 'node:path';
import type { ApplicationProviderPrivateRuntimeContract } from '@archimancy/core';
import { resolveApplicationLocalPrivateConfiguration } from '@archimancy/deployment-compiler/implementation-contributions';
import { isRetainedLocalRuntimeProcess } from '@archimancy/deployment-compiler/selected-local-alchemy-plan';
import { digestApplicationDeploymentValue } from '@archimancy/deployment-contract';
import { jsonSchemaCallableValidationProtocol } from '@archimancy/sdk/schema-runtime';
import { afterEach, expect, it, vi } from 'vitest';
import { inspect } from 'node:util';
import { tmpdir } from 'node:os';
import { localRuntimeQueryCompilerInitializationFailure } from '@archimancy/compiler';
import { localRuntimeWorkloadFixture } from '../../deployment-compiler/test/fixtures/local-runtime-workloads.js';
import { nativeWorkflowGatewayFixture } from '../../deployment-compiler/test/fixtures/native-workflow-gateway.js';
import { emitGeneratedApplicationContainer } from '../src/application-containers/index.js';
import { queryGatewayArtifactDirectory } from '../src/application-reactive/artifact-paths.js';
import { localRuntimeLaunchRestartIdentity } from '../src/local-runtime-launch-identity.js';
import { verifyRetainedRootQueryExecutionFiles } from '../src/pipeline/local-runtime-shared-query-layout.js';
import { captureGeneratedRuntimeModuleClosure } from '../src/application-containers/module-closure.js';
import { packRetainedDebugCapsule } from '../src/artifacts/retained-debug-capsule.js';
import { createCompilationObservation } from '../src/pipeline/compilation-observation.js';
import { runtimeArtifactPreflightInputs } from '../src/pipeline/runtime-artifact-preflight-inputs.js';
import { assertLocalRuntimeEntrypointInParser } from '../src/pipeline/local-runtime-preflight-core.js';
import { assertApiLocalApplicationRuntimeConfiguration, captureLocalRuntimeNativeBaseline, closeApiLocalQueryQualificationCandidate as closeApiCandidate, commitApiLocalQueryQualificationCandidate as commitApiCandidate, compileApiLocalApplicationRuntime, createApiLocalQueryCompilerLifetime, createLocalDevQueryApiRuntimeLifetime, localApplicationRuntimeSourceIdentity, prepareApiLocalQueryQualificationCandidate as prepareApiCandidate, releaseLocalRuntimeNativeBaseline, reproveApiLocalQueryQualificationCandidate as reproveApiCandidate, reproveLocalRuntimeNativeBaseline } from '../src/pipeline/local-application-runtime.js';
import type { LocalDevQueryBuildRunner, LocalRuntimeArtifactRefreshObservation } from '../src/pipeline/local-application-runtime.js';
import * as bodyModuleCurrentness from '../src/pipeline/local-dev-body-module-currentness.js';
import { prepareLocalDevQueryNativeRuntime } from '../src/pipeline/local-dev-query-native-runtime.js';
import { prepareLocalDevQueryRuntimeArtifactSet } from '../src/pipeline/local-dev-query-output-set.js';
import type { LocalDevQueryProcessCandidate } from '../src/pipeline/local-dev-query-process-owner.js';
import { createLocalDevQueryPublicationOwner } from '../src/pipeline/local-dev-query-publication.js';
import { createLocalDevQueryStagePlan, inspectLocalDevQueryStagePlan } from '../src/pipeline/local-dev-query-stage.js';
import { snapshotLocalDevRuntimeFootprint } from '../src/pipeline/local-dev-runtime-footprint-data.js';
import type { LocalRuntimeCompilerEmissionDescriptor, LocalRuntimeCompilerEmissionResult } from '../src/pipeline/local-runtime-compiler-process.js';
import { localRuntimeCompilerBinding, localRuntimeCompilerGenerationCompletion, snapshotLocalRuntimeCompilerEmissionDescriptor } from '../src/pipeline/local-runtime-compiler-process.js';
import { createLocalRuntimeOutputReuseLifetime } from '../src/pipeline/local-runtime-output-reuse.js';
import { nativePrivateConfigurationFileReference, nativePrivateConfigurationGenerationReferences, withNativePrivateConfigurationFiles, withRetainedNativePrivateConfigurationFiles } from '../src/pipeline/native-private-configuration-files.js';
import { generatedNativeQueryPrivateProviderFiles, nativeQueryPrivateProviderFilesImport, nativeQueryPrivateProviderFilesMember } from '../src/pipeline/generated-native-private-credential-reader.js';

type InertRootOwner=ReturnType<typeof import('../src/pipeline/local-dev-query-process-owner.js')['createIsolatedLocalDevQueryOwner']>;
const seam = vi.hoisted(() => ({
  rootPrepare:undefined as InertRootOwner['prepareNextModule']|undefined,rootRequest:undefined as InertRootOwner['requestPrepared']|undefined,rootAdopt:undefined as InertRootOwner['adoptSourceAfterReady']|undefined,rootDiscard:undefined as InertRootOwner['discardPrepared']|undefined,
  profileBindings:false, bindingCalls:0,
  produce: undefined as undefined | ((input: LocalRuntimeCompilerEmissionDescriptor) => Promise<LocalRuntimeCompilerEmissionResult>),
  origins: new WeakMap<object, { input: LocalRuntimeCompilerEmissionDescriptor; writer: Readonly<{ directory: string }> }>(),
  writers: new WeakMap<object, string>(), parseCalls: 0, parseBatch: vi.fn(), refuseParse: false,
  integritySources: [] as string[],
  boot: [] as { input: Parameters<typeof import('../src/pipeline/local-dev-query-process-owner.js')['createIsolatedLocalDevQueryOwner']>[0]; closes: number; retirements: number }[],
  duringBoot: undefined as undefined | (() => Promise<void>), duringRetirement:undefined as undefined|(()=>Promise<void>), failBootClose:false, bootstrapWallImminent:false,
  candidates: new WeakMap<object, LocalDevQueryProcessCandidate>(), historical: new WeakMap<object, LocalDevQueryProcessCandidate>(),
  previousServing: new WeakMap<object, readonly { readonly nodeId: string; readonly digest: string }[]>(),
  parsing: undefined as undefined | (() => Promise<void>), afterPrivateCheck: undefined as undefined | (() => Promise<void>),
  privateChecks: vi.fn(),
}));
vi.mock('../src/pipeline/local-runtime-compiler-process.js', async original => {
  const actual = await original<typeof import('../src/pipeline/local-runtime-compiler-process.js')>();
  return { ...actual,
    localRuntimeCompilerBinding: (...args: Parameters<typeof actual.localRuntimeCompilerBinding>) => { if(seam.profileBindings)seam.bindingCalls++;return actual.localRuntimeCompilerBinding(...args); },
    async runIsolatedLocalRuntimeCompiler(input: LocalRuntimeCompilerEmissionDescriptor) {
      // There is deliberately NO fallback to a real child.
      if (!seam.produce) throw Error('NEUTRAL_INERT_PRODUCER_REQUIRED');
      const snapshot = actual.snapshotLocalRuntimeCompilerEmissionDescriptor(input), result = await seam.produce(snapshot);
      const writer = Object.freeze({ directory: snapshot.outDir });
      seam.writers.set(writer, snapshot.outDir); seam.origins.set(result, { input: snapshot, writer }); return result;
    },
    isIssuedLocalRuntimeCompilerEmissionResult(value: object) { return seam.origins.has(value); },
    localRuntimeCompilerEmissionInput(value: object) { const origin = seam.origins.get(value); if (!origin) throw Error('NEUTRAL_UNISSUED'); return origin.input; },
    localRuntimeCompilerGenerationCompletion(value: object) { const origin = seam.origins.get(value); if (!origin) return Reflect.apply(actual.localRuntimeCompilerGenerationCompletion, undefined, [value]); return origin.writer; },
    assertLocalRuntimeCompilerGenerationCompletion(value: Parameters<typeof actual.assertLocalRuntimeCompilerGenerationCompletion>[0], directory: string) {
      if (seam.writers.get(value) !== directory) actual.assertLocalRuntimeCompilerGenerationCompletion(value, directory);
    },
  };
});
vi.mock('../src/pipeline/local-dev-query-process-owner.js', async original => {
  const actual = await original<typeof import('../src/pipeline/local-dev-query-process-owner.js')>();
  const candidate = async (token: object) => {
    const row = seam.candidates.get(token); if (!row) throw Error('NEUTRAL_WARM_SUPERSEDED');
    await row.publication.assertCurrent(); return row;
  };
  return { ...actual,
    createIsolatedLocalDevQueryOwner(input: Parameters<typeof actual.createIsolatedLocalDevQueryOwner>[0]) {
      const row={ input,closes:0,retirements:0 }; seam.boot.push(row);
      let lastPrepared: Awaited<ReturnType<InertRootOwner['prepareNextModule']>> | undefined;
      return { session:{ apiVersion:'archimancy.localDevQueryRequest/v1alpha1',nonce:'0'.repeat(64),binding:`sha256:${'0'.repeat(64)}` },
        // typecast: unchanged is a closed inert eligibility result; it supplies no origin or Ready.
        initialize:async () => { await seam.duringBoot?.(); },request:async () => { throw Error('NEUTRAL_BOOT_REQUEST_NOT_IMPLEMENTED'); },prepareNextModule: async () => lastPrepared = seam.rootPrepare ? await seam.rootPrepare() : { kind: 'unchanged' },requestPrepared:async(value:unknown)=>{if(!seam.rootRequest)throw Error('NEUTRAL_ROOT_REQUEST_NOT_IMPLEMENTED');return seam.rootRequest(value);},adoptSourceAfterReady:async(value:unknown,current:()=>Promise<void>)=>{if(!seam.rootAdopt)throw Error('NEUTRAL_ROOT_ADOPTION_NOT_IMPLEMENTED');await seam.rootAdopt(value,current);},discardPrepared:async(value:unknown)=>{await seam.rootDiscard?.(value);},
        buildTargets: (value: unknown) => {
          const prepared = lastPrepared;
          if (prepared?.kind !== 'parent-root-query-body-candidate' || value !== prepared) throw new Error('NEUTRAL_BUILD_INPUT_REQUIRED');
          return prepared.artifactNodeIds.map(artifactNodeId => ({ artifactNodeId,
            callbacks: [{ queryNodeId: prepared.queryNodeId, digest: prepared.nextSourceDigest }] }));
        },
        observation:() => ({ state:'open',check:'transport',compilerFailurePhase:'source-reproof',compilerStartupPhase:'warm-proof-resolver',...(seam.bootstrapWallImminent?{compilerBootstrapWallImminent:true}:{}),compilerWatchdog:{kind:'termination-notice',stage:'imminent',reason:'proof-deadline',index:7} }),retireCompiler:async () => { row.retirements++; await seam.duringRetirement?.(); },close:async () => { row.closes++; if(seam.failBootClose)throw Error('PRIVATE_UNCERTAIN_PROCESS'); } };
    }, reproveLocalDevQueryProcessCandidate: async (token:object, _graph:unknown, input:LocalRuntimeCompilerEmissionDescriptor) => {
      const row=await candidate(token);
      // The normal inert origin seam omits this production data comparison.
      // Restore its actual codec/hash work only for the explicit cost profile.
      if(seam.profileBindings)expect(localRuntimeCompilerBinding(input)).toBe(row.frame.binding);
      return row;
    },
    previousLocalDevQueryServingArtifacts: (token: object) => seam.previousServing.get(token),
    captureLocalDevQueryPublicationBytes: async (token: object) => {
      const row = await candidate(token), reference = Object.freeze({ kind: 'NEUTRAL_WARM_BYTE_ORIGIN' }); seam.historical.set(reference, row); return reference;
    }, reproveLocalDevQueryPublicationBytes: async (reference: object) => {
      const row = seam.historical.get(reference); if (!row) throw Error('NEUTRAL_WARM_BYTES_RELEASED');
      await row.publication.assertCurrent(); return { publication: row.publication };
    }, releaseLocalDevQueryPublicationBytes: (reference: object) => { seam.historical.delete(reference); },
  };
});
vi.mock('../src/pipeline/native-private-configuration-files.js', async original => {
  const actual = await original<typeof import('../src/pipeline/native-private-configuration-files.js')>();
  return { ...actual, assertNativePrivateConfigurationFiles: async (...args: Parameters<typeof actual.assertNativePrivateConfigurationFiles>) => {
    seam.privateChecks(...args);
    await actual.assertNativePrivateConfigurationFiles(...args);
    const hook = seam.afterPrivateCheck; seam.afterPrivateCheck = undefined; await hook?.();
  } };
});
vi.mock('../src/pipeline/local-runtime-entrypoint-validation.js', async original => {
  const actual = await original<typeof import('../src/pipeline/local-runtime-entrypoint-validation.js')>();
  const parse = async () => { seam.parseCalls++; const hook = seam.parsing; seam.parsing = undefined; await hook?.(); if (seam.refuseParse) throw Error('NEUTRAL_PARSER_REFUSAL'); };
  return { ...actual, withIsolatedNativeRuntimePreflight: async <T>(run: () => Promise<T>) => run(),
    async assertLocalRuntimeEntrypoint(input: Parameters<typeof actual.assertLocalRuntimeEntrypoint>[0]) {
      await parse();
      if (input.validation === 'bytes-only') {
        seam.integritySources.push(input.source);
        await assertLocalRuntimeEntrypointInParser(input);
      }
    },
    assertLocalRuntimeEntrypoints: async (inputs: readonly unknown[]) => { seam.parseBatch(inputs); for (const _input of inputs) await parse(); } };
});
afterEach(() => { seam.rootPrepare=undefined;seam.rootRequest=undefined;seam.rootAdopt=undefined;seam.rootDiscard=undefined;seam.profileBindings=false;seam.bindingCalls=0;seam.boot=[]; seam.duringBoot=undefined; seam.duringRetirement=undefined; seam.failBootClose=false;seam.bootstrapWallImminent=false; seam.produce = undefined; seam.parseCalls = 0; seam.refuseParse = false; seam.parsing = undefined; seam.afterPrivateCheck = undefined; });
afterEach(() => { seam.integritySources.length = 0; });
// Explicit inert host-selection observer; real server selection has its own nominal/file gate.
const selectedCurrent = (f: { readonly rootWorkloads: Awaited<ReturnType<typeof compileApiLocalApplicationRuntime>> }) => async () => f.rootWorkloads;
const digest = (text: string): `sha256:${string}` => `sha256:${createHash('sha256').update(text).digest('hex')}`;
async function fixture(retain = true, bootable = false, resolutionRows = 0, inventoryMaximumBytes = 65536, footprintKind:'complete'|'unavailable'|'legacy'|'missing'='complete', multipleBodyModules = false,
  privateIdentityRuntime?: ApplicationProviderPrivateRuntimeContract, privateModule = false, withWorkflow = false, moduleRefresh: boolean | 'inline-only' = false, baselineExtraSource = '') {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-native-baseline-')));
  const mixed = withWorkflow ? nativeWorkflowGatewayFixture() : undefined;
  const selected = mixed ?? localRuntimeWorkloadFixture(undefined, undefined, { httpServices: !privateIdentityRuntime, secondaryDatabase: multipleBodyModules,
    ...(privateIdentityRuntime ? { externalIdentity: true, externalIdentityRuntime: privateIdentityRuntime, externalIdentityEnvironment: false } : {}) });
  const queryArtifact = mixed?.queryArtifact ?? selected.artifact;
  const configurationEnvironment = { NEUTRAL_LABEL: 'before' };
  const identity = selected.plan.implementations.find(member => member.identity.provider.export === 'Identity.external');
  const privateConfiguration = identity && resolveApplicationLocalPrivateConfiguration(identity, configurationEnvironment);
  if (privateIdentityRuntime) {
    if (!identity || !privateConfiguration) throw Error('NEUTRAL_PRIVATE_CONFIGURATION_REQUIRED');
    const gateway = selected.graph.nodes.find(node => node.kind === 'gateway' && node.id === queryArtifact.nodeId);
    if (gateway?.kind !== 'gateway') throw Error('NEUTRAL_GATEWAY_REQUIRED');
    // Match the authenticated receiver metadata of the genuine selected plan.
    Object.assign(gateway, { authenticationOrigin: 'identity-provider' });
  }
  const owner = await createLocalRuntimeOutputReuseLifetime(join(root, 'placements'), 'eligible-http-and-query',
    { maximumGenerations: 4, maximumStoredBytes: 262144, maximumPins: 4, inventory: { maximumEntries: 64, maximumBytes: inventoryMaximumBytes, maximumDepth: 8 } });
  const entrypoint = join(root, 'app.ts'); await writeFile(entrypoint, '// Neutral descriptor only; never imported.');
  const helper = join(root, 'query-helper.ts');
  if (moduleRefresh) {
    await writeFile(join(root, 'package.json'), '{"type":"module"}');
    await writeFile(helper, 'before');
  }
  if (bootable) {
    // Explicit inert capture; fixed child/discovery/Ready remain mocked. The
    // cold native origin and allocation/descriptor/held-byte checks are REAL.
    const queries = selected.graph.nodes.filter(node => node.kind === 'query');
    if (!queries.length) throw Error('NEUTRAL_QUERY');
    const callback = 'async () => []', source = `export const run = ${callback};`;
    for (const [index, query] of queries.entries()) {
      const file = index === 0 ? entrypoint : join(root, `body-${index}.ts`);
      await writeFile(file, source);
      Object.assign(query, { handlerSource: callback, handlerLocation: { file, line: 1, column: 'export const run = '.length + 1 } });
      Reflect.deleteProperty(query, 'handlerDependencies'); Reflect.deleteProperty(query, 'handlerUnresolved');
    }
  }
  // Match the normal emission-result codec's owned immutable footprint DATA.
  // Cold child/origin stay inert; a raw shallow-frozen DTO here would force
  // repeated envelope copies that the real result codec does not return.
  // Synthetic reference DATA only; the fixed child/unit remain inert. A
  // complete-without-reference legacy cold result never qualifies for warm.
  const runtimeFootprint=snapshotLocalDevRuntimeFootprint({state:'complete' as const,sourceBundleDigest:digest('neutral'),
    ...(footprintKind==='legacy'?{}:{compilerUnit:{digest:digest('neutral-unit'),manifestDigest:digest('neutral-manifest'),layoutDigest:digest('neutral-layout'),tupleDigest:digest('neutral-tuple'),files:1}}),
    bundleURL:'file:///neutral/discovery.mjs',roots:[root],baseline:{tuple:'neutral',imports:[],files:[]},
    resolutions:Array.from({length:resolutionRows},(_,index)=>Object.freeze({query:JSON.stringify(['node-resolve',`file:///neutral/runtime-${index}.mjs`,'x'.repeat(240)]),outcome:JSON.stringify([`file:///neutral/vendor-${index}.mjs`,'module','x'.repeat(80)])})),hostEntrypoint:join(root,'host.mjs')}); // typecast: Closed complete-state fixture discriminator.
  if(runtimeFootprint.state!=='complete')throw Error('NEUTRAL_COMPLETE_FOOTPRINT_REQUIRED');
  const emittedFootprint=footprintKind==='unavailable'?snapshotLocalDevRuntimeFootprint({state:'unavailable',check:'unobserved'}):runtimeFootprint;
  const artifactDirectoryOptions = { recursive: Boolean(moduleRefresh), mode: 0o700 };
  let lastInput: LocalRuntimeCompilerEmissionDescriptor | undefined;
  seam.produce = async input => {
    lastInput = input;
    const http = []; const reactive = [];
    const caller = mixed?.artifacts.find(artifact => artifact.role === 'http');
    const output = join(input.outDir, 'typekro');
    for (const name of caller ? [caller.name] : privateIdentityRuntime ? [] : ['alpha', 'beta']) {
      if (moduleRefresh && input.artifactTargets && !input.artifactTargets.includes(`http:server.${name}`)) continue;
      const artifactDir = moduleRefresh ? join(output, 'http', name) : join(input.outDir, name);
      const source = join(artifactDir, 'runtime.mjs');
      const text = `export const neutral=${JSON.stringify(name)};`, hash = digest(text);
      await mkdir(artifactDir, artifactDirectoryOptions); await writeFile(source, text, { mode: 0o600 });
      if (moduleRefresh) await writeFile(join(artifactDir, 'runtime.esbuild-meta.json'), JSON.stringify({ inputs: {}, outputs: { [source]: {} } }));
      const container = await emitGeneratedApplicationContainer({ graphName: selected.graph.metadata.name, workloadName: name,
        role: 'http', artifactDir, sourcePath: source, sourceDigest: hash, entrypoint: '/app/runtime.mjs', baseImage: `node:22-alpine@sha256:${'b'.repeat(64)}` });
      http.push({ nodeId: `server.${name}`, name, executionNodeIds: [`server.${name}`], databaseConsumerNodeIds: [],
        readiness: { path: '/ready', port: 8080 }, ...caller, source, digest: hash, container });
    }
    const gateway = selected.graph.nodes.find(node => node.kind === 'gateway' && node.id === queryArtifact.nodeId);
    if (gateway?.kind !== 'gateway') throw Error('NEUTRAL_GATEWAY_REQUIRED');
    const directory = moduleRefresh ? join(output, 'reactive', 'query')
      : privateModule ? queryGatewayArtifactDirectory(input.outDir, selected.graph.metadata.name, gateway.name) : join(input.outDir, 'query');
    const source = join(directory, 'runtime.mjs');
    let label = 'before';
    if (moduleRefresh === 'inline-only' && input.artifactTargets) label = 'inline-edit';
    if (moduleRefresh === true) label = await readFile(helper, 'utf8');
    const text = (moduleRefresh ? "import './member.mjs';\n" : '') + neutralQueryOutput(label, privateModule) + baselineExtraSource;
    await mkdir(directory, artifactDirectoryOptions); await writeFile(source, text, { mode: 0o600 });
    let moduleClosure = privateModule ? await neutralPrivateQueryModule(input.outDir, source) : undefined;
    if (moduleRefresh) {
      const member = join(directory, 'member.mjs');
      await writeFile(member, 'export const neutral = true;', { mode: 0o600 });
      await writeFile(join(directory, 'runtime.esbuild-meta.json'), JSON.stringify({
        inputs: moduleRefresh === 'inline-only' ? {} : { [helper]: {} }, outputs: { [source]: {}, [member]: {} },
      }));
      moduleClosure = await captureGeneratedRuntimeModuleClosure(directory, source, [source, member]);
    }
    const container = await emitGeneratedApplicationContainer({ graphName: selected.graph.metadata.name, workloadName: queryArtifact.name,
      role: 'queryGateway', recordExecutionFiles: true, artifactDir: directory, sourcePath: source, sourceDigest: moduleClosure?.digest ?? digest(text),
      ...(moduleClosure ? { moduleClosure } : {}),
      entrypoint: '/app/runtime.mjs', baseImage: `node:22-alpine@sha256:${'b'.repeat(64)}` });
    reactive.push({ ...queryArtifact, source, digest: digest(text), container });
    const worker = mixed?.artifacts.find(artifact => artifact.role === 'workflow');
    let resourceAuthority: LocalRuntimeCompilerEmissionResult['resourceAuthority'];
    const workflows = [];
    if (worker) {
      const workerSource = join(input.outDir, 'workflow-worker.mjs'), workerText = 'export const worker = true;';
      await writeFile(workerSource, workerText, { mode: 0o600 });
      workflows.push({ ...worker, source: workerSource, digest: digest(workerText) });
      const authoritySource = join(input.outDir, 'local-resource-authority.mjs'), authorityText = 'export const authority = true;';
      await writeFile(authoritySource, authorityText, { mode: 0o600 });
      resourceAuthority = { source: authoritySource, digest: digest(authorityText) };
    }
    const manifest = JSON.stringify({ apiVersion: 'archimancy.com/v1alpha1', kind: 'TypeKroCompositionBundle',
      spec: { runtimeSchemaValidationProtocol: jsonSchemaCallableValidationProtocol, http, reactive, workflows, migrations: [] } });
    const manifestJsonPath = join(input.outDir, 'typekro/typekro-composition.json');
    await mkdir(dirname(manifestJsonPath), artifactDirectoryOptions); await writeFile(manifestJsonPath, manifest, { mode: 0o600 });
    if (moduleRefresh) await packRetainedDebugCapsule(output);
    const configurationFiles = privateConfiguration && privateIdentityRuntime && identity
      ? nativePrivateConfigurationGenerationReferences(await withNativePrivateConfigurationFiles(input.outDir, [privateConfiguration], async () => {
        nativePrivateConfigurationFileReference(identity.id, privateIdentityRuntime);
        return {};
      })) : [];
    return Object.freeze({ manifestJsonPath, manifestDigest: digest(manifest), consumedWeb: false,
      privateConfigurationFiles: configurationFiles, privateCredentialRegistrations: [], capturedHostMembers: [],
      ...(resourceAuthority ? { resourceAuthority } : {}),
      ...(input.captureRuntimeFootprint&&footprintKind!=='missing'?{runtimeFootprint:emittedFootprint}:{}) });
  };
  const input = { ...selected, entrypoint, compositionName: 'composition', profile: 'local', privateArtifactRoot: root,
    ...(retain ? { outputReuseLifetime: owner } : {}), configurationEnvironment,
    ...(mixed ? { localResourceAuthorityModule: join(root, 'inert-authority.mjs') } : {}),
    ...(privateConfiguration ? { privateConfiguration: [privateConfiguration] } : {}),
    sourceBundleDigest: digest('neutral'), sourceGraphDigest: digestApplicationDeploymentValue(selected.graph), sourcePlanDigest: digestApplicationDeploymentValue(selected.plan),
    expectedRuntimeSourceIdentity: await localApplicationRuntimeSourceIdentity(selected.graph, entrypoint) };
  return { root, owner, input, runtimeFootprint, graph: selected.graph, privateModule, helper, lastInput: () => lastInput,
    compile: () => compileApiLocalApplicationRuntime(input),
    close: async () => { await owner.close(); await rm(root, { recursive: true, force: true }); } };
}

it('selects ordinary artifact refresh when the complete inventory has only inline callbacks', async () => {
  const f = await fixture(true, false, 0, 65536, 'complete', false, undefined, false, false, 'inline-only');
  try {
    const initial = await compileApiLocalApplicationRuntime({ ...f.input, requireRootQueryBaseline: true });
    await f.owner.commitServingRoot(initial, async () => {});
    const target = initial.processes.find(process => process.artifact.role === 'reactive');
    if (!target) throw new Error('Missing fixture query worker');
    const graph = { ...f.graph, nodes: f.graph.nodes.map(node => node.kind === 'query'
      ? { ...node, handlerSource: 'async () => [{ id: "inline-edit" }]' } : node) };
    const selections: LocalRuntimeArtifactRefreshObservation[] = [];
    const next = await compileApiLocalApplicationRuntime({ ...f.input, graph, requireRootQueryBaseline: true,
      sourceBundleDigest: digest('edited'), sourceGraphDigest: digestApplicationDeploymentValue(graph),
      artifactRefresh: { previous: initial, build: async (_selected, emit, describe) => {
        const result = await emit();
        const described = describe(result);
        expect(described).toHaveLength(1);
        expect(described[0]?.reference).toMatch(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u);
        expect(described[0]?.digest).toMatch(/^sha256:[a-f0-9]{64}$/u);
        return result;
      }, observe: selection => { selections.push(selection); } } });
    expect(selections).toEqual([{ kind: 'artifact-only', count: 1 }]);
    expect(next.processes.find(process => process.nodeId === target.nodeId)?.artifact.digest).not.toBe(target.artifact.digest);
  } finally {
    await f.close();
  }
});

it('rebuilds the selected query worker for a module edit while pinning unchanged siblings', async () => {
  const f = await fixture(true, false, 0, 65536, 'complete', false, undefined, false, false, true);
  try {
    const initial = await compileApiLocalApplicationRuntime({ ...f.input, requireRootQueryBaseline: true });
    await f.owner.commitServingRoot(initial, async () => {});
    const target = initial.processes.find(process => process.artifact.role === 'reactive');
    if (!target) throw new Error('Missing fixture query worker');
    const targetId = `reactive:${target.artifact.nodeId}`;
    const selections: LocalRuntimeArtifactRefreshObservation[] = [];
    const build: LocalDevQueryBuildRunner = async (selected, emit, describe) => {
      expect(selections).toEqual([{ kind: 'artifact-only', count: 1 }]);
      expect(selected.targets).toEqual([{ id: targetId, inputs: [{ id: digestApplicationDeploymentValue(f.helper), digest: digest('after') }] }]);
      const result = await emit();
      const described = describe(result);
      expect(described.map(artifact => artifact.nodeId)).toEqual([targetId]);
      expect(described[0]?.reference).toMatch(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u);
      expect(described[0]?.digest).toMatch(/^sha256:[a-f0-9]{64}$/u);
      return result;
    };
    await writeFile(f.helper, 'after');
    const parsed = seam.parseBatch.mock.calls.length;
    const next = await compileApiLocalApplicationRuntime({ ...f.input, requireRootQueryBaseline: true,
      sourceBundleDigest: digest('edited'), artifactRefresh: { previous: initial, build, observe: selection => { selections.push(selection); } } });
    expect(f.lastInput()?.artifactTargets).toEqual([targetId]);
    const changed = next.processes.find(process => process.nodeId === target.nodeId);
    if (!changed) throw new Error('Missing changed fixture worker');
    expect(changed.artifact.digest).not.toBe(target.artifact.digest);
    const changedEntries = runtimeArtifactPreflightInputs(changed.artifact, f.input.entrypoint);
    expect(seam.parseBatch.mock.calls.slice(parsed)).toEqual([[changedEntries]]);
    for (const sibling of initial.processes.filter(process => process !== target))
      expect(next.processes.find(process => process.nodeId === sibling.nodeId)).toBe(sibling);
    await assertApiLocalApplicationRuntimeConfiguration(next, { mode: 'integrity-only' });
    expect(seam.integritySources).toEqual(changedEntries.map(entry => entry.source));
    expect(seam.integritySources).toHaveLength(2);
    await f.owner.commitServingRoot(next, async () => {});
  } finally { await f.close(); }
});


// These controls exercise the real parent cold-result boundary with the same
// explicitly inert child/parser/Ready seams as the rest of this fixture.
const requiredColdFootprintKinds:readonly('unavailable'|'legacy'|'missing')[]=['unavailable','legacy','missing'];
it.each(requiredColdFootprintKinds)('refuses required warm admission for an ineligible %s cold footprint before parent completion or parsing', {timeout:30000},async footprintKind=>{
  const f=await fixture(true,true,0,65536,footprintKind),progress=createCompilationObservation();
  try {
    await expect(progress.run(()=>compileApiLocalApplicationRuntime({...f.input,requireRootQueryBaseline:true})))
      .rejects.toThrow('LOCAL_DEV_QUERY_API_RUNTIME_CHECKPOINT_REQUIRED check=cold-baseline');
    expect(f.lastInput()?.captureRuntimeFootprint).toBe(true);
    expect(seam.parseCalls).toBe(0);expect(seam.boot).toHaveLength(0);
    // Neither output nor shared discovery capacity is refunded on refusal.
    expect(f.owner.retentionObservation()).toMatchObject({allocatedGenerations:2,completedGenerations:0,chargedBytes:131072,inventoryRefusals:0});
    expect(f.owner.baselineReferenceObservation().activeReferences).toBe(0);
    const observed=progress.snapshot().compilerProcess?.runtimeFootprint;
    if(footprintKind==='unavailable')expect(observed).toMatchObject({state:'unavailable',check:'unobserved'});
    else if(footprintKind==='legacy')expect(observed).toMatchObject({state:'complete',compilerUnit:'absent'});
    else expect(observed).toBeUndefined();
  } finally { await f.close(); }
});
it.each(requiredColdFootprintKinds)('preserves ordinary cold compilation for an ineligible %s warm footprint', {timeout:30000},async footprintKind=>{
  const f=await fixture(true,true,0,65536,footprintKind);
  try {
    const root=await f.compile(),beforeValidation=seam.parseCalls;
    await assertApiLocalApplicationRuntimeConfiguration(root);
    expect(root.processes).toHaveLength(3);expect(seam.parseCalls).toBeGreaterThan(beforeValidation);expect(seam.boot).toHaveLength(0);
    expect(f.owner.retentionObservation()).toMatchObject({allocatedGenerations:2,completedGenerations:1,inventoryRefusals:0});
  } finally { await f.close(); }
});
it('keeps full parent validation after a complete referenced footprint in required warm admission', {timeout:30000},async()=>{
  const f=await fixture(true,true);
  try {
    const root=await compileApiLocalApplicationRuntime({...f.input,requireRootQueryBaseline:true}),beforeValidation=seam.parseCalls;
    await assertApiLocalApplicationRuntimeConfiguration(root);
    expect(root.processes).toHaveLength(3);expect(seam.parseCalls).toBeGreaterThan(beforeValidation);expect(seam.boot).toHaveLength(0);
    expect(f.owner.retentionObservation()).toMatchObject({allocatedGenerations:2,completedGenerations:1,inventoryRefusals:0});
    expect(f.owner.baselineReferenceObservation().activeReferences).toBe(0);
  } finally { await f.close(); }
});
it('does not turn a complete referenced footprint into permission to bypass parent parser refusal', {timeout:30000},async()=>{
  const f=await fixture(true,true);
  try {
    const root=await compileApiLocalApplicationRuntime({...f.input,requireRootQueryBaseline:true}),beforeValidation=seam.parseCalls;
    // Artifact inventory already parsed these entries during compile. Arm the
    // negative only now to target the separate real configuration validator.
    seam.refuseParse=true;
    await expect(assertApiLocalApplicationRuntimeConfiguration(root)).rejects.toThrow('NEUTRAL_PARSER_REFUSAL');
    expect(seam.parseCalls).toBeGreaterThan(beforeValidation);expect(seam.boot).toHaveLength(0);
    expect(f.owner.retentionObservation()).toMatchObject({completedGenerations:1});
    expect(f.owner.baselineReferenceObservation().activeReferences).toBe(0);
  } finally { await f.close(); }
});

it('reuses parser results for verified closed artifacts on an exact Local generation hit', async () => {
  const f = await fixture();
  try {
    const root = await f.compile();
    const hosts = root.processes.filter(row => row.artifact.role === 'http');
    expect(hosts).toHaveLength(2);
    seam.parseBatch.mockClear();
    await assertApiLocalApplicationRuntimeConfiguration(root, { mode: 'retained' });
    const parsed = seam.parseBatch.mock.calls.flatMap(([entries]) => entries.map((entry: { source: string }) => entry.source));
    for (const { artifact } of hosts) expect(parsed).not.toContain(artifact.source);
  } finally { await f.close(); }
});

it('still parses an entry without a closed import proof on a Local generation hit', async () => {
  const f = await fixture(false);
  try {
    // Full compilation without the output placement owner does not issue a
    // query import-closure proof. Replaying it still checks resolution.
    const cold = await f.compile();
    seam.parseBatch.mockClear(); seam.refuseParse = true;
    const unchecked = cold.processes.find(row => row.artifact.role === 'reactive');
    if (!unchecked) throw Error('NEUTRAL_QUERY_REQUIRED');
    await expect(assertApiLocalApplicationRuntimeConfiguration(cold, { mode: 'retained' })).rejects.toThrow('NEUTRAL_PARSER_REFUSAL');
    expect(seam.parseBatch).toHaveBeenCalledWith([expect.objectContaining({ source: unchecked.artifact.source })]);
  } finally { await f.close(); }
});

it('refuses changed bytes before reusing an earlier parser result', async () => {
  const f = await fixture(false);
  try {
    const root = await f.compile();
    const entry = root.processes.find(row => row.artifact.role === 'http')?.artifact.source;
    if (!entry) throw Error('NEUTRAL_HTTP_REQUIRED');
    seam.afterPrivateCheck = async () => { await writeFile(entry, 'export const changed = true;'); };
    seam.parseBatch.mockClear();
    await expect(assertApiLocalApplicationRuntimeConfiguration(root, { mode: 'retained' })).rejects.toThrow('LOCAL_RUNTIME_LAUNCH_LAYOUT_CHANGED');
    expect(seam.parseBatch).not.toHaveBeenCalled();
  } finally { await f.close(); }
});


function neutralQueryOutput(revision: string, privateModule: boolean): string {
  return (privateModule ? `import ${JSON.stringify(nativeQueryPrivateProviderFilesImport)};\n` : '') + `export const result=${JSON.stringify(revision)};`;
}
async function neutralPrivateQueryModule(root: string, source: string) {
  const path = join(root, nativeQueryPrivateProviderFilesMember);
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await writeFile(path, generatedNativeQueryPrivateProviderFiles(), { mode: 0o600 });
  return captureGeneratedRuntimeModuleClosure(root, source, [source, path]);
}

async function inertPublishedQuery(f:Awaited<ReturnType<typeof fixture>>,query:{readonly id:string},warm:string,input:LocalRuntimeCompilerEmissionDescriptor,
  extraSource = '', revision = 'after') {
  const plan = createLocalDevQueryStagePlan(f.graph, query.id, warm), selected = inspectLocalDevQueryStagePlan(plan);
  const entries = [], text = neutralQueryOutput(revision, f.privateModule) + extraSource;
  for (const [index, member] of selected.members.entries()) {
    await mkdir(dirname(member.sourcePath), { recursive: true, mode: 0o700 });
    await writeFile(member.sourcePath, text, { mode: 0o600 });
    const moduleClosure = f.privateModule ? await neutralPrivateQueryModule(selected.sharedContextPath, member.sourcePath) : undefined;
    const { executionFiles } = await emitGeneratedApplicationContainer({ graphName: f.graph.metadata.name, workloadName: member.nodeId, role: 'queryGateway',
      recordExecutionFiles: true, artifactDir: member.contextPath, sourcePath: member.sourcePath, sourceDigest: moduleClosure?.digest ?? digest(text),
      ...(moduleClosure ? { moduleClosure } : {}),
      entrypoint: '/app/runtime.mjs', baseImage: `node:22-alpine@sha256:${'b'.repeat(64)}` });
    if (!executionFiles) throw Error('NEUTRAL_EXECUTION_FILES_REQUIRED');
    entries.push({ index, entryDigest: digest(text), ...(moduleClosure ? { layout: 'shared' } : {}), executionFiles });
  }
  const storage = await createLocalDevQueryPublicationOwner(warm,
    { maximumPlacements: 16, maximumStoredBytes: 262144, maximumOutputBytes: 65536, maximumOutputs: 8 });
  const request = { nonce: 'a'.repeat(64), binding: localRuntimeCompilerBinding(input), revision: 1, sourceDigest: digest('edited source') };
  const frame = { apiVersion: 'archimancy.localDevQueryStage/v1alpha1', kind: 'staged', ...request, planDigest: plan.digest, entries };
  const publication = await storage.publishStaged(plan, request, { ...frame, stageDigest: digest(JSON.stringify(frame)) });
  const candidate = Object.freeze<LocalDevQueryProcessCandidate>({ kind: 'query-request-byte-publication-candidate', publication,
    frame: { ...request, apiVersion: 'archimancy.localDevQueryRequest/v1alpha1', kind: 'quiescent-byte-publication', outputDigest: digest('output'), changedArtifactCount: entries.length },
    parentBody: { kind: 'parent-query-body-source-candidate', queryNodeId: query.id, baselineSourceDigest: digest('before'), nextSourceDigest: digest('after'),
      artifactNodeIds: selected.members.map(row => row.nodeId), remainingChecks: [] } });
  seam.candidates.set(candidate, candidate);
  return {storage,candidate};
}

async function readyFixture(resolutionRows = 0, withWorkflow = false) {
  const f = withWorkflow
    ? await fixture(true, false, resolutionRows, 65536, 'complete', false, undefined, false, true)
    : await fixture(true, false, resolutionRows);
  const root = await f.compile();
  await f.owner.commitServingRoot(root, async () => {}); // Explicit inert Ready fence: no application or claim runs.
  const baseline = await captureLocalRuntimeNativeBaseline(root, f.graph), warm = join(f.root, 'warm');
  await mkdir(warm, { mode: 0o700 });
  const coldInput = f.lastInput(); if (!coldInput) throw Error('NEUTRAL_COLD_INPUT_REQUIRED');
  const {captureRuntimeFootprint:coldCaptureOnly,...warmInput}=coldInput;void coldCaptureOnly;
  const input = snapshotLocalRuntimeCompilerEmissionDescriptor({ ...warmInput,outDir:warm,runtimeFootprintBaseline:f.runtimeFootprint });
  const query = f.graph.nodes.find(node => node.kind === 'query'); if (!query) throw Error('NEUTRAL_QUERY_REQUIRED');
  const {storage,candidate}=await inertPublishedQuery(f,query,warm,input);
  const native = async () => prepareLocalDevQueryNativeRuntime(await prepareLocalDevQueryRuntimeArtifactSet(baseline, candidate, f.graph, input));
  return { ...f, rootWorkloads: root, baseline, candidate, queryId: query.id, native,
    close: async () => { releaseLocalRuntimeNativeBaseline(baseline); await storage.close(); await f.close(); } };
}

it('adopts only real cold native private/validation custody into the current nominal query root', { timeout: 30000 }, async () => {
  const f = await readyFixture(), owner = await createLocalDevQueryApiRuntimeLifetime(f.baseline, f.queryId, 2, selectedCurrent(f));
  try {
    const native = await f.native(), prepared = await owner.prepare(native), workloads = await owner.workloads(prepared);
    expect(workloads.processes).toHaveLength(3);
    await assertApiLocalApplicationRuntimeConfiguration(workloads);
    expect(workloads.processes.filter(row => row.artifact.role === 'http')).toEqual(f.rootWorkloads.processes.filter(row => row.artifact.role === 'http'));
    await expect(captureLocalRuntimeNativeBaseline(workloads, f.graph)).rejects.toThrow('check=origin');
    expect(() => Reflect.apply(localRuntimeCompilerGenerationCompletion, undefined, [workloads])).toThrow('COMPLETION_UNISSUED');
    await owner.commitReady(prepared, async () => {}); seam.candidates.delete(f.candidate);
    // New unsubmitted source does not revoke the already-committed byte proof.
    await assertApiLocalApplicationRuntimeConfiguration(workloads);
    await expect(owner.discardPrepared(prepared)).rejects.toThrow('check=state');
    await owner.close(); await expect(assertApiLocalApplicationRuntimeConfiguration(workloads)).rejects.toThrow('VALIDATION_GENERATION_UNISSUED');
  } finally { await owner.close(); await f.close(); }
});
it('returns only the captured footprint from the re-entered actual native baseline owner', {timeout:30000},async()=>{
 const f=await readyFixture();
 try {
  const before=await reproveLocalRuntimeNativeBaseline(f.baseline,f.graph);
  expect(before.input.captureRuntimeFootprint).toBe(true);
  expect(before.runtimeFootprint).toBe(f.runtimeFootprint);
  expect(snapshotLocalDevRuntimeFootprint(before.runtimeFootprint)).toBe(before.runtimeFootprint);
  const clone=Object.freeze({...f.runtimeFootprint});
  expect(snapshotLocalDevRuntimeFootprint(clone)).not.toBe(clone);
  expect(snapshotLocalDevRuntimeFootprint(clone)).toEqual(f.runtimeFootprint);
  const {captureRuntimeFootprint:_capture,...warmInput}=before.input;void _capture;
  await expect(prepareLocalDevQueryRuntimeArtifactSet(f.baseline,f.candidate,f.graph,{
   ...warmInput,outDir:join(f.root,'warm'),runtimeFootprintBaseline:{...f.runtimeFootprint,baseline:{...f.runtimeFootprint.baseline,tuple:'foreign'}}})).rejects.toThrow('check=envelope');
 } finally { await f.close(); }
});
it('does not accept caller copies, equal baselines or candidate DTOs', { timeout: 30000 }, async () => {
  const f = await readyFixture(), owner = await createLocalDevQueryApiRuntimeLifetime(f.baseline, f.queryId, 2, selectedCurrent(f));
  try {
    await expect(createLocalDevQueryApiRuntimeLifetime({ ...f.baseline }, f.queryId, 2, selectedCurrent(f))).rejects.toThrow('check=origin');
    const native = await f.native(); await expect(owner.prepare({ ...native })).rejects.toThrow('check=origin');
    const prepared = await owner.prepare(native); let reads = 0;
    const proxy = new Proxy(prepared, { get() { reads++; throw Error('NEUTRAL_NO_TOKEN_READ'); } });
    await expect(owner.workloads(proxy)).rejects.toThrow('check=origin'); expect(reads).toBe(0);
    await expect(owner.workloads({ ...prepared })).rejects.toThrow('check=origin');
    await owner.discardPrepared(prepared); await owner.discardPrepared(prepared);
    expect(owner.observation().retainedRoots).toBe(0);
  } finally { await owner.close(); await f.close(); }
});
it('checks source again after full API validation and preserves the preceding serving root on denied Ready', { timeout: 30000 }, async () => {
  const f = await readyFixture(), owner = await createLocalDevQueryApiRuntimeLifetime(f.baseline, f.queryId, 2, selectedCurrent(f));
  try {
    const first = await owner.prepare(await f.native()), workloads = await owner.workloads(first);
    seam.parsing = async () => { seam.candidates.delete(f.candidate); };
    await expect(assertApiLocalApplicationRuntimeConfiguration(workloads)).rejects.toThrow('NEUTRAL_WARM_SUPERSEDED');
    seam.candidates.set(f.candidate, f.candidate); await owner.commitReady(first, async () => {});
    const second = await owner.prepare(await f.native()), next = await owner.workloads(second), denied = Error('NEUTRAL_CLAIM_LOST');
    await expect(owner.commitReady(second, async () => { throw denied; })).rejects.toBe(denied);
    await assertApiLocalApplicationRuntimeConfiguration(workloads); expect(owner.observation().retainedRoots).toBe(2);
    await owner.commitReady(second, async () => {});
    await expect(assertApiLocalApplicationRuntimeConfiguration(workloads)).rejects.toThrow('VALIDATION_GENERATION_UNISSUED');
    await assertApiLocalApplicationRuntimeConfiguration(next);
  } finally { await owner.close(); await f.close(); }
});
it('joins the entire accepted API preflight before closing warm byte custody', { timeout: 30000 }, async () => {
  const f = await readyFixture(), owner = await createLocalDevQueryApiRuntimeLifetime(f.baseline, f.queryId, 1, selectedCurrent(f));
  try {
    const prepared = await owner.prepare(await f.native()), workloads = await owner.workloads(prepared);
    let release: () => void = () => {}, entered: () => void = () => {};
    const held = new Promise<void>(resolve => { release = resolve; }), reached = new Promise<void>(resolve => { entered = resolve; });
    seam.parsing = async () => { entered(); await held; };
    const validating = assertApiLocalApplicationRuntimeConfiguration(workloads); void validating.catch(() => {}); await reached;
    try {
      expect(owner.observation().pendingApiOperations).toBe(1);
      await expect(owner.workloads(prepared)).rejects.toThrow('check=busy');
      let settled = false; const closing = owner.close().then(() => { settled = true; });
      expect(owner.close()).toBe(owner.close()); await new Promise<void>(resolve => setImmediate(resolve));
      expect(settled).toBe(false); await expect(owner.workloads(prepared)).rejects.toThrow('check=closed');
      release(); await expect(validating).rejects.toThrow('check=closed'); await closing;
      expect(owner.observation()).toMatchObject({ state: 'closed', retainedRoots: 0 });
    } finally { release(); await validating.catch(() => {}); }
  } finally { await owner.close(); await f.close(); }
});
it('refuses stale source and tampered published bytes after API adoption', { timeout: 30000 }, async () => {
  const f = await readyFixture(), owner = await createLocalDevQueryApiRuntimeLifetime(f.baseline, f.queryId, 2, selectedCurrent(f));
  try {
    const prepared = await owner.prepare(await f.native()), workloads = await owner.workloads(prepared);
    seam.candidates.delete(f.candidate);
    await expect(assertApiLocalApplicationRuntimeConfiguration(workloads)).rejects.toThrow('NEUTRAL_WARM_SUPERSEDED');
    seam.candidates.set(f.candidate, f.candidate);
    const source = workloads.processes.find(row => row.artifact.role === 'reactive')?.artifact.source;
    if (!source) throw Error('NEUTRAL_QUERY_SOURCE_REQUIRED'); await writeFile(source, 'changed');
    await expect(assertApiLocalApplicationRuntimeConfiguration(workloads)).rejects.toThrow();
  } finally { await owner.close(); await f.close(); }
});

it('unwinds failed private-input handoff without publishing validation or exhausting root capacity', { timeout: 30000 }, async () => {
  const f = await readyFixture(), owner = await createLocalDevQueryApiRuntimeLifetime(f.baseline, f.queryId, 1, selectedCurrent(f));
  try {
    const candidate = await f.native(), refusal = Error('NEUTRAL_PRIVATE_INPUT_RECHECK_REFUSED');
    seam.afterPrivateCheck = async () => { throw refusal; };
    await expect(owner.prepare(candidate)).rejects.toBe(refusal);
    expect(owner.observation()).toMatchObject({ retainedRoots: 0, preparedRoots: 0, retired: 1 });
    const retry = await owner.prepare(candidate), workloads = await owner.workloads(retry);
    await assertApiLocalApplicationRuntimeConfiguration(workloads);
    await owner.discardPrepared(retry);
    await expect(assertApiLocalApplicationRuntimeConfiguration(workloads)).rejects.toThrow('VALIDATION_GENERATION_UNISSUED');
  } finally { await owner.close(); await f.close(); }
});
it('close joins an accepted private-input handoff and prevents its late validation registration', { timeout: 30000 }, async () => {
  const f = await readyFixture(), owner = await createLocalDevQueryApiRuntimeLifetime(f.baseline, f.queryId, 1, selectedCurrent(f));
  try {
    const candidate = await f.native(); let release: () => void = () => {}, entered: () => void = () => {};
    const held = new Promise<void>(resolve => { release = resolve; }), reached = new Promise<void>(resolve => { entered = resolve; });
    seam.afterPrivateCheck = async () => { entered(); await held; };
    const preparing = owner.prepare(candidate); void preparing.catch(() => {}); await reached;
    let settled = false; const closing = owner.close().then(() => { settled = true; });
    await new Promise<void>(resolve => setImmediate(resolve)); try { expect(settled).toBe(false); } finally { release(); }
    await expect(preparing).rejects.toThrow('check=closed'); await closing;
    expect(owner.observation()).toMatchObject({ state: 'closed', retainedRoots: 0 });
  } finally { await owner.close(); await f.close(); }
});

it('refuses source supersession during the last private-input read before validation is published', { timeout: 30000 }, async () => {
  const f = await readyFixture(), owner = await createLocalDevQueryApiRuntimeLifetime(f.baseline, f.queryId, 1, selectedCurrent(f));
  try {
    const candidate = await f.native(); let checks = 0;
    const hook = async () => { if (++checks === 2) seam.candidates.delete(f.candidate); else seam.afterPrivateCheck = hook; };
    seam.afterPrivateCheck = hook;
    await expect(owner.prepare(candidate)).rejects.toThrow('NEUTRAL_WARM_SUPERSEDED');
    expect(checks).toBe(2); expect(owner.observation().retainedRoots).toBe(0);
  } finally { await owner.close(); await f.close(); }
});

it('requires an issuer-owned current-selection observer before creating the handoff', { timeout: 30000 }, async () => {
  const f = await readyFixture();
  try { await expect(Reflect.apply(createLocalDevQueryApiRuntimeLifetime, undefined, [f.baseline, f.queryId, 1])).rejects.toThrow('check=selection'); }
  finally { await f.close(); }
});
it('refuses changed current selection before acquiring any preparation byte hold', { timeout: 30000 }, async () => {
  const f = await readyFixture(), owner = await createLocalDevQueryApiRuntimeLifetime(f.baseline, f.queryId, 1,
    async () => { throw Error('NEUTRAL_CURRENT_SELECTION_REFUSED'); });
  try {
    await expect(owner.prepare(await f.native())).rejects.toThrow('check=selection');
    expect(owner.observation()).toMatchObject({ retainedRoots: 0, acceptedPreparations: 0 });
  } finally { await owner.close(); await f.close(); }
});
it('rechecks issuer selection after accepted API preflight but preserves committed historical configuration', { timeout: 30000 }, async () => {
  const f = await readyFixture(); let valid = true, calls = 0;
  const owner = await createLocalDevQueryApiRuntimeLifetime(f.baseline, f.queryId, 1, async () => { calls++; if (!valid) throw Error('NEUTRAL_HOST_SELECTION_CHANGED'); return f.rootWorkloads; });
  try {
    const prepared = await owner.prepare(await f.native()), workloads = await owner.workloads(prepared);
    seam.parsing = async () => { valid = false; };
    await expect(assertApiLocalApplicationRuntimeConfiguration(workloads)).rejects.toThrow('check=selection');
    valid = true; await owner.commitReady(prepared, async () => {}); valid = false;
    const before = calls; await assertApiLocalApplicationRuntimeConfiguration(workloads); expect(calls).toBe(before);
  } finally { await owner.close(); await f.close(); }
});
it('close joins an accepted issuer-selection observer before releasing the handoff', { timeout: 30000 }, async () => {
  const f = await readyFixture(); let release: () => void = () => {}, entered: () => void = () => {};
  const held = new Promise<void>(resolve => { release = resolve; }), reached = new Promise<void>(resolve => { entered = resolve; });
  const owner = await createLocalDevQueryApiRuntimeLifetime(f.baseline, f.queryId, 1, async () => { entered(); await held; return f.rootWorkloads; });
  try {
    const candidate = await f.native(), preparing = owner.prepare(candidate); void preparing.catch(() => {}); await reached;
    let closed = false; const closing = owner.close().then(() => { closed = true; });
    try {
      await new Promise<void>(resolve => setImmediate(resolve)); expect(closed).toBe(false);
    } finally { release(); }
    await expect(preparing).rejects.toThrow('check=closed'); await closing;
    expect(owner.observation()).toMatchObject({ state: 'closed', retainedRoots: 0, acceptedPreparations: 0 });
  } finally { release(); await owner.close(); await f.close(); }
});

it('refuses another genuine root selection and structural workload copies before byte preparation', { timeout: 30000 }, async () => {
  const f = await readyFixture(), other = await readyFixture();
  try {
    const candidate = await f.native(); expect(other.rootWorkloads).not.toBe(f.rootWorkloads);
    for (const value of [other.rootWorkloads, { ...f.rootWorkloads }]) {
      const owner = await createLocalDevQueryApiRuntimeLifetime(f.baseline, f.queryId, 1, async () => value);
      try {
        await expect(owner.prepare(candidate)).rejects.toThrow('check=selection');
        expect(owner.observation()).toMatchObject({ retainedRoots: 0, acceptedPreparations: 0 });
      } finally { await owner.close(); }
    }
  } finally { await other.close(); await f.close(); }
});


it('binds the focused preparation to genuine same-root adoption and an independent joined baseline hold', { timeout:30000 }, async () => {
  const f = await readyFixture(); let token: unknown;
  try {
    const before = f.owner.baselineReferenceObservation().activeReferences;
    token = await prepareApiCandidate(f.rootWorkloads,await f.native(),selectedCurrent(f),new AbortController().signal);
    expect(f.owner.baselineReferenceObservation().activeReferences).toBe(before+1);
    const next = await reproveApiCandidate(f.rootWorkloads,token);
    await assertApiLocalApplicationRuntimeConfiguration(next);
    expect(next.processes.filter(row => row.artifact.role === 'http')).toEqual(f.rootWorkloads.processes.filter(row => row.artifact.role === 'http'));
    await expect(captureLocalRuntimeNativeBaseline(next,f.graph)).rejects.toThrow('check=origin');
    const close = closeApiCandidate(f.rootWorkloads,token); expect(closeApiCandidate(f.rootWorkloads,token)).toBe(close); await close;
    expect(f.owner.baselineReferenceObservation().activeReferences).toBe(before);
    await expect(reproveApiCandidate(f.rootWorkloads,token)).rejects.toThrow('check=closed');
    await expect(assertApiLocalApplicationRuntimeConfiguration(next)).rejects.toThrow('VALIDATION_GENERATION_UNISSUED');
  } finally { if (token) await closeApiCandidate(f.rootWorkloads,token); await f.close(); }
});
it('joins validation to the actual process identity when the workflow authority is prepended', { timeout: 30000 }, async () => {
  const f = await readyFixture(0, true); let token: unknown;
  try {
    const authority = f.rootWorkloads.localResourceAuthority;
    expect(authority).toBeDefined();
    expect(f.rootWorkloads.processes[0]?.nodeId).toBe(authority?.workloadIdentity);
    expect(f.rootWorkloads.processes).toHaveLength(4);
    token = await prepareApiCandidate(f.rootWorkloads, await f.native(), selectedCurrent(f), new AbortController().signal);
    const next = await reproveApiCandidate(f.rootWorkloads, token);
    const before = f.rootWorkloads.processes;
    expect(next.processes.map(process => process.nodeId)).toEqual(before.map(process => process.nodeId));
    expect(next.processes.filter(process => process.artifact.role !== 'reactive')).toEqual(
      before.filter(process => process.artifact.role !== 'reactive'),
    );
    const oldQuery = before.find(process => process.artifact.role === 'reactive');
    const newQuery = next.processes.find(process => process.artifact.role === 'reactive');
    expect(newQuery?.artifact.digest).not.toBe(oldQuery?.artifact.digest);
    const parses = seam.parseCalls;
    await assertApiLocalApplicationRuntimeConfiguration(next);
    expect(seam.parseCalls - parses).toBe(next.processes.length);
  } finally { if (token) await closeApiCandidate(f.rootWorkloads, token); await f.close(); }
});
it('refuses copied roots and foreign candidate baselines without adopting or reading token fields', { timeout:30000 }, async () => {
  const f = await readyFixture(), other = await readyFixture(); let reads = 0; const observe = vi.fn(selectedCurrent(f));
  try {
    const trap = new Proxy({}, { get() { reads++; throw Error('PRIVATE_TOKEN'); } });
    await expect(prepareApiCandidate({ ...f.rootWorkloads },trap,observe,new AbortController().signal)).rejects.toThrow('check=origin');
    expect(observe).not.toHaveBeenCalled(); expect(reads).toBe(0);
    await expect(prepareApiCandidate(f.rootWorkloads,await other.native(),observe,new AbortController().signal)).rejects.toThrow('check=origin');
    expect(f.owner.baselineReferenceObservation().activeReferences).toBe(1);
  } finally { await other.close(); await f.close(); }
});
it('re-enters the actual captured selection on both prepared-root reproof and API validation', { timeout:30000 }, async () => {
  const f = await readyFixture(); let current = true; let token: unknown;
  try {
    token = await prepareApiCandidate(f.rootWorkloads,await f.native(),async () => {
      if (!current) throw Error('PRIVATE /credential/path'); return f.rootWorkloads;
    },new AbortController().signal);
    const root = await reproveApiCandidate(f.rootWorkloads,token); current = false;
    await expect(reproveApiCandidate(f.rootWorkloads,token)).rejects.toEqual(new Error('LOCAL_DEV_QUERY_API_RUNTIME_CHECKPOINT_REQUIRED check=selection'));
    await expect(assertApiLocalApplicationRuntimeConfiguration(root)).rejects.toThrow('check=selection');
  } finally { if (token) await closeApiCandidate(f.rootWorkloads,token); await f.close(); }
});
it('joins a blocked selection reproof before releasing its held bytes and refuses new or late work', { timeout:30000 }, async () => {
  const f = await readyFixture(); let blocked = false,entered = () => {},release = () => {},token: unknown;
  const reached = new Promise<void>(resolve => { entered = resolve; }),held = new Promise<void>(resolve => { release = resolve; });
  let work: Promise<unknown> | undefined,closing: Promise<void> | undefined;
  try {
    token = await prepareApiCandidate(f.rootWorkloads,await f.native(),async () => { if (blocked) { entered(); await held; } return f.rootWorkloads; },new AbortController().signal);
    const root = await reproveApiCandidate(f.rootWorkloads,token); blocked = true;
    work = reproveApiCandidate(f.rootWorkloads,token); void work.catch(() => {}); await reached;
    await expect(reproveApiCandidate(f.rootWorkloads,token)).rejects.toThrow('check=busy');
    let done = false; closing = closeApiCandidate(f.rootWorkloads,token).then(() => { done = true; });
    await new Promise<void>(resolve => setImmediate(resolve)); expect(done).toBe(false);
    expect(f.owner.baselineReferenceObservation().activeReferences).toBe(2);
    await expect(assertApiLocalApplicationRuntimeConfiguration(root)).rejects.toThrow('check=selection');
    release(); await expect(work).rejects.toThrow('check=closed'); await closing;
    expect(f.owner.baselineReferenceObservation().activeReferences).toBe(1);
  } finally { release(); await work?.catch(() => {}); await closing; if (token) await closeApiCandidate(f.rootWorkloads,token); await f.close(); }
});
it('unwinds cancellation during accepted private-input adoption without losing or leaking baseline holds', { timeout:30000 }, async () => {
  const f = await readyFixture(), cancellation = new AbortController();
  try {
    const candidate = await f.native(); seam.afterPrivateCheck = async () => { cancellation.abort(); };
    await expect(prepareApiCandidate(f.rootWorkloads,candidate,selectedCurrent(f),cancellation.signal)).rejects.toThrow('CANCELLED');
    expect(f.owner.baselineReferenceObservation().activeReferences).toBe(1);
    await assertApiLocalApplicationRuntimeConfiguration(f.rootWorkloads);
  } finally { await f.close(); }
});
it('refuses copied preparation tokens or foreign roots before reading their contents or selection', { timeout:30000 }, async () => {
  const f = await readyFixture(); let token: unknown,reads = 0;
  try {
    token = await prepareApiCandidate(f.rootWorkloads,await f.native(),selectedCurrent(f),new AbortController().signal);
    const proxy = new Proxy({}, { get() { reads++; throw Error('PRIVATE'); } });
    await expect(reproveApiCandidate(f.rootWorkloads,proxy)).rejects.toThrow('check=origin');
    await expect(closeApiCandidate(f.rootWorkloads,proxy)).rejects.toThrow('check=origin');
    await expect(reproveApiCandidate({ ...f.rootWorkloads },token)).rejects.toThrow('check=origin');
    expect(reads).toBe(0);
  } finally { if (token) await closeApiCandidate(f.rootWorkloads,token); await f.close(); }
});

it('keeps independent byte custody when the originating candidate baseline is released, without treating it as current', { timeout:30000 }, async () => {
  const f = await readyFixture(); let token: unknown;
  try {
    token = await prepareApiCandidate(f.rootWorkloads,await f.native(),selectedCurrent(f),new AbortController().signal);
    releaseLocalRuntimeNativeBaseline(f.baseline);
    expect(f.owner.baselineReferenceObservation().activeReferences).toBe(1);
    await expect(reproveApiCandidate(f.rootWorkloads,token)).rejects.toThrow('check=released');
    await closeApiCandidate(f.rootWorkloads,token); expect(f.owner.baselineReferenceObservation().activeReferences).toBe(0);
  } finally { if (token) await closeApiCandidate(f.rootWorkloads,token); await f.close(); }
});
it('refuses preparation at the real baseline reference cap without borrowing an unheld root', { timeout:30000 }, async () => {
  const f = await readyFixture(), holds = [];
  try {
    const maximum = f.owner.baselineReferenceObservation().maximumReferences;
    for (let i=1;i<maximum;i++) holds.push(await captureLocalRuntimeNativeBaseline(f.rootWorkloads,f.graph));
    await expect(prepareApiCandidate(f.rootWorkloads,await f.native(),selectedCurrent(f),new AbortController().signal)).rejects.toThrow('REFERENCE_BUDGET_EXCEEDED');
    expect(f.owner.baselineReferenceObservation().activeReferences).toBe(maximum);
  } finally { for (const hold of holds) releaseLocalRuntimeNativeBaseline(hold); await f.close(); }
});


async function bootFixture(footprintKind:'complete'|'unavailable'|'legacy'='complete', multipleBodyModules = false,
  privateIdentityRuntime?: ApplicationProviderPrivateRuntimeContract, privateModule = false, baselineExtraSource = '') {
  const f=await fixture(true,true,0,65536,footprintKind,multipleBodyModules,privateIdentityRuntime,privateModule,false,false,baselineExtraSource),root=await f.compile();await f.owner.commitServingRoot(root,async () => {});
  const query=f.graph.nodes.find(node => node.kind==='query');if(!query)throw Error('NEUTRAL_QUERY');
  return { ...f,rootWorkloads:root,queryId:query.id };
}
const ineligibleFootprintKinds:readonly('unavailable'|'legacy')[]=['unavailable','legacy'];
it.each(ineligibleFootprintKinds)('refuses an ineligible %s cold footprint before any warm baseline hold or owner', {timeout:30000},async footprintKind=>{
 const f=await bootFixture(footprintKind);let lifetime:Awaited<ReturnType<typeof createApiLocalQueryCompilerLifetime>>|undefined;
 try{
  const before=f.owner.baselineReferenceObservation().activeReferences;
  for(const queryId of [f.queryId,undefined]){
   let selections=0,failure:unknown;
   try{lifetime=await createApiLocalQueryCompilerLifetime(f.rootWorkloads,queryId,async()=>{selections++;return f.rootWorkloads;},new AbortController().signal);}catch(cause){failure=cause;}
   expect(failure).toMatchObject({message:'LOCAL_DEV_QUERY_API_RUNTIME_CHECKPOINT_REQUIRED check=cold-baseline'});
   expect(selections).toBe(1);expect(seam.boot).toEqual([]);
   expect(f.owner.baselineReferenceObservation().activeReferences).toBe(before);
  }
 }finally{await lifetime?.close();await f.close();}
});
it('derives the fixed query boot envelope and fresh allocation only from the exact native Ready origin', { timeout:30000 },async () => {
  const f=await bootFixture();let lifetime:Awaited<ReturnType<typeof createApiLocalQueryCompilerLifetime>>|undefined;
  try {
    lifetime=await createApiLocalQueryCompilerLifetime(f.rootWorkloads,f.queryId,selectedCurrent(f),new AbortController().signal,{heapMiB:1024,maximumGroupRssMiB:2048,timeoutMs:5000});
    expect(seam.boot).toHaveLength(1);const boot=seam.boot[0];if(!boot)throw Error('NEUTRAL_BOOT');
    const original=f.lastInput();if(!original)throw Error('NEUTRAL_COLD');
    expect(boot.input.graph).toBe(f.graph);expect(boot.input.input.outDir).not.toBe(original.outDir);
    // The cold-only observer switch must not leak into the warm boot envelope.
    const {captureRuntimeFootprint:coldCaptureOnly,...expectedBoot}=original;
    expect(coldCaptureOnly).toBe(true);expect(boot.input.input).not.toHaveProperty('captureRuntimeFootprint');
    expect({...boot.input.input,outDir:original.outDir}).toEqual({...expectedBoot,runtimeFootprintBaseline:f.runtimeFootprint});
    expect(boot.input.selection).toEqual({modulePath:f.input.entrypoint,baselineSource:'export const run = async () => [];',queryNodeId:f.queryId});
    expect(boot.input.compilerPolicy).toEqual({heapMiB:1024,maximumGroupRssMiB:2048,timeoutMs:5000,proofDeadlineMs:30000});
    // Execute the maintained publisher policy gate as well as the inert host.
    const publication = await createLocalDevQueryPublicationOwner(boot.input.input.outDir,boot.input.publicationPolicy); await publication.close();
    expect(boot.input.publicationPolicy.maximumOutputs).toBe(32);
    expect(boot.input.publicationPolicy.maximumOutputBytes).toBeLessThanOrEqual(256*1024*1024);
    expect(f.owner.baselineReferenceObservation().activeReferences).toBe(1);
    await lifetime.initialize();await lifetime.close();await lifetime.close();
    expect(boot.closes).toBe(1);expect(f.owner.baselineReferenceObservation().activeReferences).toBe(0);
    await expect(lifetime.initialize()).rejects.toThrow('check=closed');
  } finally { await lifetime?.close();await f.close(); }
});
it('starts the query compiler for an issued bound root before Ready only when asked, and never for a retired root', { timeout:30000 },async () => {
  const f=await fixture(true,true);let early:Awaited<ReturnType<typeof createApiLocalQueryCompilerLifetime>>|undefined;
  try {
    const root=await f.compile(),query=f.graph.nodes.find(node=>node.kind==='query');if(!query)throw Error('NEUTRAL_QUERY');
    const selected=async()=>root;
    // Before its Ready commit the issued root is bound but not serving: the default serving baseline refuses it.
    await expect(createApiLocalQueryCompilerLifetime(root,query.id,selected,new AbortController().signal)).rejects.toThrow('LOCAL_RUNTIME_OUTPUT_REUSE_UNISSUED');
    expect(seam.boot).toHaveLength(0);expect(f.owner.baselineReferenceObservation().activeReferences).toBe(0);
    // A bound baseline starts the same compiler now, so its cold compile can run alongside apply.
    early=await createApiLocalQueryCompilerLifetime(root,query.id,selected,new AbortController().signal,undefined,undefined,'bound');
    expect(seam.boot).toHaveLength(1);expect(f.owner.baselineReferenceObservation().activeReferences).toBe(1);
    await early.initialize();
    // Ready of that root keeps the early compiler's hold valid.
    await f.owner.commitServingRoot(root,async () => {});
    await early.close();expect(f.owner.baselineReferenceObservation().activeReferences).toBe(0);
    // Once another root serves, the first is retired and no bound baseline can be taken on it.
    const next=await f.compile();await f.owner.commitServingRoot(next,async () => {});
    await expect(createApiLocalQueryCompilerLifetime(root,query.id,selected,new AbortController().signal,undefined,undefined,'bound')).rejects.toThrow('LOCAL_RUNTIME_OUTPUT_REUSE_UNISSUED');
    expect(seam.boot).toHaveLength(1);
  } finally { await early?.close();await f.close(); }
});
it('refuses foreign native roots and missing query captures before observers or boot construction',async () => {
  let reads=0;const proxy=new Proxy({},{get(){reads++;throw Error('PRIVATE');}});
  await expect(createApiLocalQueryCompilerLifetime(proxy,'query',async()=>{reads++;throw Error('PRIVATE');},new AbortController().signal)).rejects.toThrow('check=origin');
  expect(reads).toBe(0);expect(seam.boot).toHaveLength(0);
});
it('refuses oversize selected source before allocation/boot and releases its native hold', { timeout:30000 },async () => {
  const f=await bootFixture();
  try {
    const before=f.owner.retentionObservation()?.allocatedGenerations;
    await writeFile(f.input.entrypoint,'x'.repeat(4*1024*1024+1));
    await expect(createApiLocalQueryCompilerLifetime(f.rootWorkloads,f.queryId,selectedCurrent(f),new AbortController().signal)).rejects.toThrow('check=file-size');
    expect(seam.boot).toHaveLength(0);expect(f.owner.baselineReferenceObservation().activeReferences).toBe(0);
    expect(f.owner.retentionObservation()?.allocatedGenerations).toBe(before);
  } finally {await f.close();}
});
it('joins accepted initialization and its currentness observer before releasing the native hold', { timeout:30000 },async () => {
  const f=await bootFixture();let release=()=>{},entered=()=>{};
  const held=new Promise<void>(resolve=>{release=resolve;}),reached=new Promise<void>(resolve=>{entered=resolve;});
  let lifetime:Awaited<ReturnType<typeof createApiLocalQueryCompilerLifetime>>|undefined,initializing:Promise<void>|undefined,closing:Promise<void>|undefined;
  try {
    lifetime=await createApiLocalQueryCompilerLifetime(f.rootWorkloads,f.queryId,selectedCurrent(f),new AbortController().signal);
    seam.duringBoot=async()=>{entered();await held;};initializing=lifetime.initialize();void initializing.catch(()=>{});await reached;
    await expect(lifetime.initialize()).rejects.toThrow('check=busy');
    let done=false;closing=lifetime.close().then(()=>{done=true;});await new Promise<void>(resolve=>setImmediate(resolve));
    expect(done).toBe(false);expect(seam.boot[0]?.closes).toBe(1);expect(f.owner.baselineReferenceObservation().activeReferences).toBe(1);
    release();await expect(initializing).rejects.toThrow('check=closed');await closing;
    expect(f.owner.baselineReferenceObservation().activeReferences).toBe(0);
  } finally {release();await initializing?.catch(()=>{});await closing;await lifetime?.close();await f.close();}
});
it('retains the native hold and a sticky closed diagnostic if fixed-host retirement is uncertain', { timeout:30000 },async () => {
  const f=await bootFixture();let lifetime:Awaited<ReturnType<typeof createApiLocalQueryCompilerLifetime>>|undefined;
  try {
    lifetime=await createApiLocalQueryCompilerLifetime(f.rootWorkloads,f.queryId,selectedCurrent(f),new AbortController().signal);
    seam.failBootClose=true;const first=lifetime.close();await expect(first).rejects.toMatchObject({code:'LOCAL_DEV_QUERY_API_RUNTIME_RETIREMENT_UNCONFIRMED'});
    expect(lifetime.close()).toBe(first);expect(f.owner.baselineReferenceObservation().activeReferences).toBe(1);
    await expect(first).rejects.not.toThrow('PRIVATE_UNCERTAIN_PROCESS');
  } finally {await lifetime?.close().catch(()=>{});await f.close();}
});

it('aborts the existing fixed owner and joins initialization before releasing the native baseline', { timeout:30000 },async () => {
  const f=await bootFixture(),signal=new AbortController();let release=()=>{},entered=()=>{};
  const original = new Error('NEUTRAL_ORIGINAL_INITIALIZATION_ERROR');
  const held=new Promise<void>(resolve=>{release=resolve;}),reached=new Promise<void>(resolve=>{entered=resolve;});
  let lifetime:Awaited<ReturnType<typeof createApiLocalQueryCompilerLifetime>>|undefined,initializing:Promise<void>|undefined;
  try {
    lifetime=await createApiLocalQueryCompilerLifetime(f.rootWorkloads,f.queryId,selectedCurrent(f),signal.signal);
    seam.duringBoot=async()=>{entered();await held;throw original;};initializing=lifetime.initialize();void initializing.catch(()=>{});await reached;
    signal.abort();await new Promise<void>(resolve=>setImmediate(resolve));expect(seam.boot[0]?.retirements).toBe(1);expect(seam.boot[0]?.closes).toBe(0);
    expect(f.owner.baselineReferenceObservation().activeReferences).toBe(1);
    release();
    const failure = await initializing.catch((cause: unknown) => cause);
    expect(failure).toMatchObject({
      code: 'LOCAL_DEV_QUERY_API_RUNTIME_CHECKPOINT_REQUIRED',
      message: 'LOCAL_DEV_QUERY_API_RUNTIME_CHECKPOINT_REQUIRED check=closed',
      cause: original,
    });
    expect(inspect(failure)).not.toContain(original.message);
    expect(localRuntimeQueryCompilerInitializationFailure(failure)).toMatchObject({
      check: 'closed', compilerCheck: 'transport', compilerPhase: 'source-reproof',
      compilerStartupPhase: 'warm-proof-resolver',
    });
    expect(localRuntimeQueryCompilerInitializationFailure({ ...Object(failure) })).toBeUndefined();
    await lifetime.close();
    expect(seam.boot[0]?.closes).toBe(1);expect(f.owner.baselineReferenceObservation().activeReferences).toBe(0);
  } finally {release();await initializing?.catch(()=>{});await lifetime?.close();await f.close();}
});

it('commits exact query preparation only at the supplied current Ready boundary', {timeout:30000},async()=>{
 const f=await readyFixture();let token:unknown;
 try{token=await prepareApiCandidate(f.rootWorkloads,await f.native(),selectedCurrent(f),new AbortController().signal);
  const root=await reproveApiCandidate(f.rootWorkloads,token),denied=Error('NEUTRAL_CLAIM_LOST');
  await expect(commitApiCandidate(f.rootWorkloads,token,async()=>{throw denied;})).rejects.toBe(denied);
  await commitApiCandidate(f.rootWorkloads,token,async()=>{});
  expect(await reproveApiCandidate(f.rootWorkloads,token)).toBe(root);await assertApiLocalApplicationRuntimeConfiguration(root);
  await expect(commitApiCandidate({...f.rootWorkloads},token,async()=>{})).rejects.toThrow('check=origin');
 }finally{if(token)await closeApiCandidate(f.rootWorkloads,token);await f.close();}
});
it('joins a held query Ready callback before final preparation close', {timeout:30000},async()=>{
 const f=await readyFixture();let token:unknown,release=()=>{},entered=()=>{},commit:Promise<void>|undefined,closing:Promise<void>|undefined;
 const held=new Promise<void>(r=>{release=r;}),reached=new Promise<void>(r=>{entered=r;});
 try{token=await prepareApiCandidate(f.rootWorkloads,await f.native(),selectedCurrent(f),new AbortController().signal);
  commit=commitApiCandidate(f.rootWorkloads,token,async()=>{entered();await held;});void commit.catch(()=>{});await reached;
  let done=false;closing=closeApiCandidate(f.rootWorkloads,token).then(()=>{done=true;});await new Promise<void>(r=>setImmediate(r));expect(done).toBe(false);
  expect(f.owner.baselineReferenceObservation().activeReferences).toBe(2);
  release();await expect(commit).rejects.toThrow('check=closed');await closing;expect(f.owner.baselineReferenceObservation().activeReferences).toBe(1);
 }finally{release();await commit?.catch(()=>{});await closing;if(token)await closeApiCandidate(f.rootWorkloads,token);await f.close();}
});

it('retains only closed initialization frontier and joins the original owner after a bootstrap refusal', { timeout:30000 },async()=>{
  const f=await bootFixture();let lifetime:Awaited<ReturnType<typeof createApiLocalQueryCompilerLifetime>>|undefined;
  try {
    lifetime=await createApiLocalQueryCompilerLifetime(f.rootWorkloads,f.queryId,selectedCurrent(f),new AbortController().signal);
    const original = new Error('PRIVATE_RAW_CAUSE_AND_PATH');
    seam.duringBoot=async()=>{throw original;};
    await expect(lifetime.initialize()).rejects.toMatchObject({message:'LOCAL_DEV_QUERY_API_RUNTIME_CHECKPOINT_REQUIRED check=initialize',queryCompilerDiagnostic:{check:'transport',compilerPhase:'source-reproof',compilerStartupPhase:'warm-proof-resolver',compilerWatchdog:{kind:'termination-notice',stage:'imminent',reason:'proof-deadline',index:7}}});
    const failure = await lifetime.initialize().catch((cause: unknown) => cause);
    expect(failure).toMatchObject({cause:original});
    expect(inspect(failure)).not.toContain(original.message);
    expect(localRuntimeQueryCompilerInitializationFailure(failure)).toEqual({
      code: 'LOCAL_DEV_QUERY_API_RUNTIME_CHECKPOINT_REQUIRED', check: 'initialize',
      compilerCheck: 'transport', compilerPhase: 'source-reproof', compilerStartupPhase: 'warm-proof-resolver',
      compilerInitializationStep: 'not-observed',
      compilerWatchdog: {kind:'termination-notice',stage:'imminent',reason:'proof-deadline',index:7},
    });
    expect(JSON.stringify(localRuntimeQueryCompilerInitializationFailure(failure))).not.toContain('PRIVATE_RAW_CAUSE_AND_PATH');
    await expect(lifetime.initialize()).rejects.not.toThrow('PRIVATE_RAW_CAUSE_AND_PATH');
    expect(f.owner.baselineReferenceObservation().activeReferences).toBe(1);
    await lifetime.close();expect(seam.boot[0]?.closes).toBe(1);expect(f.owner.baselineReferenceObservation().activeReferences).toBe(0);
  }finally{await lifetime?.close();await f.close();}
});

// Test-only profile ownership. The outer source harness owns and monitors the
// same canonical claim; this check never supplies runtime or process authority.
function assertParentProfileClaim(state: unknown, owner: string | undefined, claimId: string | undefined, now = Date.now()): void {
  const active = state && typeof state === 'object' ? Reflect.get(state, 'active') : undefined;
  if (!owner || !claimId || !active || typeof active !== 'object'
    || Reflect.get(active, 'owner') !== owner || Reflect.get(active, 'claimId') !== claimId) throw Error('PARENT_PROFILE_CLAIM_REQUIRED');
  const claimedAt = Reflect.get(active, 'claimedAt'), expiresAt = Reflect.get(active, 'expiresAt');
  const began = typeof claimedAt === 'string' ? Date.parse(claimedAt) : NaN, age = now - began;
  if (!Number.isFinite(now) || !Number.isFinite(age) || age < -60000 || age > 300000
    || expiresAt !== undefined && (typeof expiresAt !== 'string' || !(Date.parse(expiresAt) > now))) throw Error('PARENT_PROFILE_CLAIM_FRESHNESS');
}

it('the source-only parent profile requires its actual matching canonical claim', () => {
  const now = Date.parse('2026-01-01T00:01:00Z'), owner = 'neutral-owner', claimId = 'neutral-claim';
  const active = {owner, claimId, claimedAt: '2026-01-01T00:00:00Z'};
  expect(() => assertParentProfileClaim({active}, owner, claimId, now)).not.toThrow();
  // The previous free-host-only predicate rejects the same real owned claim.
  expect(({active}).active === null).toBe(false);
  for (const state of [null, {}, {active: null}, {active: {...active, owner: 'other'}}, {active: {...active, claimId: 'other'}}]) {
    expect(() => assertParentProfileClaim(state, owner, claimId, now)).toThrow('PARENT_PROFILE_CLAIM_REQUIRED');
  }
  expect(() => assertParentProfileClaim({active}, undefined, claimId, now)).toThrow('PARENT_PROFILE_CLAIM_REQUIRED');
  expect(() => assertParentProfileClaim({active}, owner, undefined, now)).toThrow('PARENT_PROFILE_CLAIM_REQUIRED');
});

it('the source-only parent profile refuses stale, future, expired and unreadable claim times', () => {
  const now = Date.parse('2026-01-01T00:10:00Z'), owner = 'neutral-owner', claimId = 'neutral-claim';
  for (const timing of [
    {claimedAt: '2026-01-01T00:00:00Z'}, {claimedAt: '2026-01-01T00:12:00Z'}, {claimedAt: 'invalid'},
    {claimedAt: '2026-01-01T00:09:00Z', expiresAt: '2026-01-01T00:10:00Z'},
    {claimedAt: '2026-01-01T00:09:00Z', expiresAt: 'invalid'}, {claimedAt: 123},
  ]) expect(() => assertParentProfileClaim({active: {owner, claimId, ...timing}}, owner, claimId, now)).toThrow('PARENT_PROFILE_CLAIM_FRESHNESS');
  expect(() => assertParentProfileClaim({active: {owner, claimId, claimedAt: '2026-01-01T00:09:00Z'}}, owner, claimId, NaN)).toThrow('PARENT_PROFILE_CLAIM_FRESHNESS');
});

// Inert, opt-in CPU measurement of the real parent preparation algorithms.
// No child/provider/HTTP/application is started: cold writer, warm origin,
// parser and selection remain the explicit seams documented at this file's top.
it.skipIf(process.env.ARCHIMANCY_M2_PARENT_COST_PROFILE !== '1')('profiles one large-footprint parent preparation without native providers', {timeout:240000}, async () => {
  const output = process.env.ARCHIMANCY_M2_PARENT_PROFILE_OUTPUT, state = process.env.ARCHIMANCY_M2_PARENT_PROFILE_STATE;
  if(!output||!state||!isAbsolute(output)||!isAbsolute(state)||!basename(output).startsWith('neutral-m2-parent-profile-'))throw Error('PARENT_PROFILE_INPUT_INVALID');
  const info=await lstat(output);
  if(!info.isDirectory()||info.isSymbolicLink()||info.uid!==process.geteuid?.()||(info.mode&0o777)!==0o700||await realpath(output)!==output)throw Error('PARENT_PROFILE_OUTPUT_INVALID');
  const guard=async()=>assertParentProfileClaim(JSON.parse(await readFile(state,'utf8')), process.env.ARCHIMANCY_M2_PARENT_PROFILE_OWNER, process.env.ARCHIMANCY_M2_PARENT_PROFILE_CLAIM);
  await guard();
  const profiling=process.env.ARCHIMANCY_M2_PARENT_PROFILE_DISABLE!=='1';
  const session=profiling?new Session():undefined;session?.connect();
  const post=(method:'Profiler.enable'|'Profiler.start'|'Profiler.stop')=>new Promise<unknown>((resolve,reject)=>{if(!session){reject(Error('PARENT_PROFILE_NOT_ACTIVE'));return;}session.post(method,(error,result)=>error?reject(error):resolve(result));});
  const observation=createCompilationObservation(), steps:{phase:string;wallMs:number;userMs:number;systemMs:number;bindingCalls:number}[]=[];
  const step=async<T>(phase:string,use:()=>Promise<T>):Promise<T>=>{await guard();const at=performance.now(),cpu=process.cpuUsage(),calls=seam.bindingCalls;try{return await use();}finally{const used=process.cpuUsage(cpu);steps.push({phase,wallMs:performance.now()-at,userMs:used.user/1000,systemMs:used.system/1000,bindingCalls:seam.bindingCalls-calls});}};
  const held:{fixture?:Awaited<ReturnType<typeof readyFixture>>;token?:unknown}={};let outcome='refused',joined=false,profileCaptured=false;
  const captureProfile=async()=>{if(profiling){const profile=await post('Profiler.stop'),bytes=JSON.stringify(profile);if(Buffer.byteLength(bytes)>64*1024*1024)throw Error('PARENT_PROFILE_OUTPUT_BOUND');await writeFile(join(output,'cpu-profile.json'),`${bytes}\n`,{mode:0o600,flag:'wx'});profileCaptured=true;}};
  seam.profileBindings=true;seam.bindingCalls=0;if(profiling){await post('Profiler.enable');await post('Profiler.start');}
  try {
    await observation.run(async()=>{
      const current=await step('fixture',()=>readyFixture(4249));held.fixture=current;
      const native=await step('native-compose',()=>current.native());
      const token=await step('api-prepare',()=>prepareApiCandidate(current.rootWorkloads,native,selectedCurrent(current),new AbortController().signal));held.token=token;
      const workloads=await step('api-reprove',()=>reproveApiCandidate(current.rootWorkloads,token));
      await step('api-validate',()=>assertApiLocalApplicationRuntimeConfiguration(workloads));
      await step('api-commit',()=>commitApiCandidate(current.rootWorkloads,token,async()=>{}));
      expect(workloads.processes.filter(row=>row.artifact.role==='http')).toEqual(current.rootWorkloads.processes.filter(row=>row.artifact.role==='http'));
    });outcome='complete';
  } finally {
    try {await captureProfile();}
    finally {
      session?.disconnect();const f=held.fixture;
      try {if(f&&held.token)await closeApiCandidate(f.rootWorkloads,held.token);await f?.close();joined=true;}
      finally {await writeFile(join(output,'result.json'),`${JSON.stringify({outcome,joined,profileCaptured,profilingRequested:profiling,steps,observation:observation.snapshot(),resolutionRows:4249,footprintBytes:f?Buffer.byteLength(JSON.stringify(f.runtimeFootprint)):0,bindingCalls:seam.bindingCalls,processId:process.pid,parentId:process.ppid,nativeProviders:false,childCompiler:false,scope:'real parent runtime preparation; synthetic footprint; inert cold/warm-origin/parser/selection seams; not a native refresh or speed qualification'})}\n`,{mode:0o600,flag:'wx'});}
    }
  }
});

it('root boot derives all eligible fixed modules from its own Ready graph and accepts no caller query/source for requestNext', {timeout:30000},async()=>{const f=await bootFixture();let lifetime:Awaited<ReturnType<typeof createApiLocalQueryCompilerLifetime>>|undefined;try{lifetime=await createApiLocalQueryCompilerLifetime(f.rootWorkloads,undefined,selectedCurrent(f),new AbortController().signal);const boot=seam.boot[0];if(!boot)throw Error('NEUTRAL_BOOT');expect(boot.input.selection.rootModules).toEqual([{modulePath:f.input.entrypoint,baselineSource:'export const run = async () => [];'}]);expect(boot.input.selection.queryNodeId).toBe(f.queryId);await lifetime.initialize();expect(await lifetime.requestNext((_input, emit) => emit())).toEqual({kind:'unchanged'});await expect(lifetime.request('UNSELECTED_SOURCE')).rejects.toThrow('check=selection');await expect(lifetime.adoptSourceAfterReady({},async()=>{})).rejects.toThrow('check=origin');}finally{await lifetime?.close();await f.close();}});

it('fences the complete root body capture with fresh selection before creating a writer', { timeout: 30000 }, async () => {
  const f = await bootFixture('complete', true);
  const events: string[] = [];
  let captures = 0;
  const original = bodyModuleCurrentness.captureLocalDevBodyModuleBaseline;
  const capture = vi.spyOn(bodyModuleCurrentness, 'captureLocalDevBodyModuleBaseline').mockImplementation(async path => {
    const result = await original(path);
    events.push('capture');
    captures += 1;
    return result;
  });
  try {
    const before = f.owner.retentionObservation()?.allocatedGenerations;
    expect(before).toBeDefined();
    const selected = async () => {
      events.push('selection');
      if (captures === 2) throw new Error('NEUTRAL_SELECTION_REVOKED');
      return f.rootWorkloads;
    };
    await expect(createApiLocalQueryCompilerLifetime(f.rootWorkloads, undefined, selected, new AbortController().signal))
      .rejects.toThrow('check=selection');
    expect(events.slice(-4)).toEqual(['selection', 'capture', 'capture', 'selection']);
    expect(seam.boot).toHaveLength(0);
    expect(f.owner.retentionObservation()?.allocatedGenerations).toBe(before);
    expect(f.owner.baselineReferenceObservation().activeReferences).toBe(0);
  } finally { capture.mockRestore(); await f.close(); }
});

// Production requestNext and post-Ready source adoption run for real. Only the
// process/parent origin and Ready callback are inert seams, as above. The next
// proposal intentionally names another artifact; it must never reach exchange.
it('takes the cold path before warm dispatch when a later root proposal changes the serving artifact set', {timeout:30000},async()=>{
 const f=await bootFixture();let lifetime:Awaited<ReturnType<typeof createApiLocalQueryCompilerLifetime>>|undefined,publication:Awaited<ReturnType<typeof inertPublishedQuery>>|undefined;
 try{
  lifetime=await createApiLocalQueryCompilerLifetime(f.rootWorkloads,undefined,selectedCurrent(f),new AbortController().signal);
  const boot=seam.boot[0];if(!boot)throw Error('NEUTRAL_BOOT');
  publication=await inertPublishedQuery(f,{id:f.queryId},boot.input.input.outDir,boot.input.input);
  const candidate=publication.candidate;
  const proposal={...candidate.parentBody,kind:'parent-root-query-body-candidate' as const}; // typecast: inert parent origin supplies closed metadata only, never real source/Ready proof.
  const request=vi.fn(async()=>candidate),discard=vi.fn(async()=>{}),adopt=vi.fn(async(_value:unknown,current:()=>Promise<void>)=>{await current();});
  seam.rootPrepare=async()=>proposal;seam.rootRequest=request;seam.rootDiscard=discard;seam.rootAdopt=adopt;
  await lifetime.initialize();
  const buildFailed = new Error('NEUTRAL_BUILD_PLAN_FAILED');
  await expect(lifetime.requestNext(async () => { throw buildFailed; })).rejects.toBe(buildFailed);
  expect(discard).toHaveBeenCalledExactlyOnceWith(proposal);
  expect(request).not.toHaveBeenCalled();
  discard.mockClear();
  const first = await lifetime.requestNext((_input, emit) => emit());
  expect(first.kind).toBe('root-query-native-candidate');if(first.kind!=='root-query-native-candidate')throw Error('NEUTRAL_CANDIDATE');
  // A DTO cannot seed the serving-artifact gate.
  await expect(lifetime.adoptSourceAfterReady({...first.candidate},async()=>{})).rejects.toThrow('check=origin');
  await lifetime.adoptSourceAfterReady(first.candidate,async()=>{});expect(adopt).toHaveBeenCalledTimes(1);
  const other={...proposal,artifactNodeIds:['reactive:gateway.other']};seam.rootPrepare=async()=>other;
  request.mockImplementation(async()=>{throw Error('NEUTRAL_SECOND_EXCHANGE_MUST_NOT_RUN');});
  expect(await lifetime.requestNext((_input, emit) => emit())).toEqual({ kind: 'checkpoint-required', reason: 'artifact-set',
    artifactSetDetail: { kind: 'serving-set' } });
  expect(discard).toHaveBeenCalledExactlyOnceWith(other);expect(request).toHaveBeenCalledTimes(1);
 }finally{await lifetime?.close();await publication?.storage.close();await f.close();}
});


const privateQueryIdentityRuntime: ApplicationProviderPrivateRuntimeContract = {
    apiVersion: 'archimancy.providerRuntime/v1alpha1', implementation: 'inert-external-identity',
    construct: { source: '() => { throw new Error("Inert constructor"); }' },
    validate: { source: '() => { throw new Error("Inert validator"); }' },
    credentials: [], postgres: [],
    configuration: [{ alias: 'label', reference: 'NEUTRAL_LABEL', valueType: 'string', required: true }],
    isolation: { secretDelivery: 'readOnlyVolume', construction: 'selectedWorkloadOnly', publicContractExposure: 'none' },
};

it('binds warm emission to checked original private-file references and keeps unsupported gateway updates on the full path', { timeout: 30000 }, async () => {
  const f = await bootFixture('complete', false, privateQueryIdentityRuntime);
  let lifetime: Awaited<ReturnType<typeof createApiLocalQueryCompilerLifetime>> | undefined;
  try {
    const gateway = f.rootWorkloads.processes.find(process => process.artifact.role === 'reactive');
    if (!gateway) throw Error('NEUTRAL_GATEWAY_REQUIRED');
    expect(gateway.configuration).toEqual([expect.objectContaining({ environmentName: 'NEUTRAL_LABEL', delivery: 'privateFile' })]);
    expect(gateway.privateCredentials).toBeUndefined();
    const originalFiles = nativePrivateConfigurationGenerationReferences(f.rootWorkloads);
    expect(originalFiles).toHaveLength(1);
    const proposal = { kind: 'parent-root-query-body-candidate' as const, queryNodeId: f.queryId,
      artifactNodeIds: [gateway.artifact.nodeId], nextSourceDigest: digest('edit') }; // typecast: Inert source-tracker seam supplies fixed candidate metadata.
    seam.rootPrepare = async () => proposal;
    seam.rootRequest = vi.fn(async () => { throw Error('NEUTRAL_WARM_EXCHANGE_MUST_NOT_RUN'); });
    seam.rootDiscard = vi.fn(async () => {});
    lifetime = await createApiLocalQueryCompilerLifetime(f.rootWorkloads, undefined, selectedCurrent(f), new AbortController().signal);
    const input = seam.boot[0]?.input.input;
    const retained = input?.retainedPrivateConfiguration;
    const configuration = f.input.privateConfiguration;
    const originalFile = originalFiles[0];
    if (!input || !retained || !configuration || !originalFile) throw Error('NEUTRAL_RETAINED_CONFIGURATION_REQUIRED');
    expect(retained).toEqual({ root: f.lastInput()?.outDir, files: originalFiles });
    const emit = async () => nativePrivateConfigurationFileReference(configuration[0]?.implementationId, privateQueryIdentityRuntime);
    const original = await lstat(originalFile.path, { bigint: true });
    await expect(withRetainedNativePrivateConfigurationFiles(retained.root, configuration, retained.files, emit))
      .resolves.toEqual(originalFile);
    const current = await lstat(originalFile.path, { bigint: true });
    expect(current.ino).toBe(original.ino);
    expect(current.mtimeNs).toBe(original.mtimeNs);
    await expect(lstat(join(input.outDir, 'private-configuration'))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(withRetainedNativePrivateConfigurationFiles(retained.root, configuration, [], emit))
      .rejects.toThrow('NATIVE_PRIVATE_CONFIGURATION_EMISSION_MEMBERSHIP_MISMATCH');
    await lifetime.initialize();
    await expect(lifetime.requestNext((_input, emit) => emit())).resolves.toEqual({ kind: 'checkpoint-required', reason: 'artifact-set',
      artifactSetDetail: { kind: 'private-input' } });
    expect(seam.rootRequest).not.toHaveBeenCalled();
    expect(seam.rootDiscard).toHaveBeenCalledExactlyOnceWith(proposal);
    expect(seam.boot[0]?.retirements).toBe(1);
    expect(seam.boot[0]?.closes).toBe(0);
    expect(nativePrivateConfigurationGenerationReferences(f.rootWorkloads)).toBe(originalFiles);
    await expect(assertApiLocalApplicationRuntimeConfiguration(f.rootWorkloads)).resolves.toBeUndefined();
    await unlink(originalFile.path);
    await expect(withRetainedNativePrivateConfigurationFiles(retained.root, configuration, retained.files, emit))
      .rejects.toThrow('NATIVE_PRIVATE_CONFIGURATION_FILE_CHANGED');
    await expect(lstat(originalFile.path)).rejects.toMatchObject({ code: 'ENOENT' });
  } finally { await lifetime?.close(); await f.close(); }
});

it.each([false, true])('fences private query restart without relaxing its generated module proof; unsupported import=%s',
  { timeout: 30000 }, async unsupportedImport => {
    const f = await bootFixture('complete', false, privateQueryIdentityRuntime, true);
    let lifetime: Awaited<ReturnType<typeof createApiLocalQueryCompilerLifetime>> | undefined;
    let published: Awaited<ReturnType<typeof inertPublishedQuery>> | undefined;
    let preparation: unknown;
    try {
      lifetime = await createApiLocalQueryCompilerLifetime(f.rootWorkloads, undefined, selectedCurrent(f), new AbortController().signal);
      const input = seam.boot[0]?.input.input;
      if (!input?.retainedPrivateConfiguration) throw Error('NEUTRAL_ORIGINAL_CONFIGURATION_REQUIRED');
      const originalFiles = nativePrivateConfigurationGenerationReferences(f.rootWorkloads);
      published = await inertPublishedQuery(f, { id: f.queryId }, input.outDir, input,
        unsupportedImport ? "\nimport 'node:fs/promises';\n" : '');
      const candidate = published.candidate;
      seam.rootPrepare = async () => ({ ...candidate.parentBody, kind: 'parent-root-query-body-candidate' });
      seam.rootRequest = vi.fn(async () => candidate);
      await lifetime.initialize();
      const progress = createCompilationObservation();
      const parseCalls = seam.parseCalls;
      seam.parseBatch.mockClear();
      const runtime = lifetime;
      const { update, workloads } = await progress.run(async () => {
        const update = await runtime.requestNext((_input, emit) => emit());
        if (update.kind !== 'root-query-native-candidate') return { update };
        const preparationProof = createCompilationObservation();
        seam.privateChecks.mockClear();
        const token = await preparationProof.run(() =>
          prepareApiCandidate(f.rootWorkloads, update.candidate, selectedCurrent(f), new AbortController().signal));
        preparation = token;
        expect(preparationProof.snapshot().phases).toContainEqual(expect.objectContaining({
          phase: 'query-output-candidate-proof', calls: 8, failures: 0,
        }));
        const changed = f.rootWorkloads.processes.find(process => process.artifact.nodeId === candidate.parentBody.artifactNodeIds[0]);
        expect(seam.privateChecks).toHaveBeenCalledExactlyOnceWith(f.rootWorkloads,
          new Set(changed?.configuration?.filter(row => row.delivery === 'privateFile').map(row => row.implementationId)));
        return { update, workloads: await reproveApiCandidate(f.rootWorkloads, token) };
      });
      expect(seam.rootRequest).toHaveBeenCalledTimes(1);
      if (unsupportedImport) {
        expect(update).toEqual({ kind: 'checkpoint-required', reason: 'artifact-set',
          artifactSetDetail: { kind: 'private-restart', location: {
            member: 'entrypoint', reason: 'location-builtin', line: expect.any(Number), column: 1,
          } } });
        expect(seam.boot[0]?.retirements).toBe(1);
        return;
      }
      if (update.kind !== 'root-query-native-candidate' || !workloads) throw Error('NEUTRAL_PRIVATE_QUERY_UPDATE_REQUIRED');
      expect(progress.snapshot().phases).toContainEqual(expect.objectContaining({ phase: 'query-native-workload-lowering', calls: 1 }));
      const changed = workloads.processes.find(process => process.artifact.nodeId === candidate.parentBody.artifactNodeIds[0]);
      expect(changed).toBeDefined();
      if (!changed) throw Error('NEUTRAL_CHANGED_PROCESS_REQUIRED');
      const entries = runtimeArtifactPreflightInputs(changed.artifact, f.input.entrypoint);
      expect(seam.parseBatch).toHaveBeenCalledExactlyOnceWith(entries);
      expect(entries.every(entry => entry.nativePackageOwner === f.input.entrypoint)).toBe(true);
      expect(seam.parseCalls - parseCalls).toBe(entries.length);
      expect(isRetainedLocalRuntimeProcess(workloads, changed.props)).toBe(false);
      for (const [index, process] of workloads.processes.entries()) {
        if (process === changed) continue;
        expect(process).toBe(f.rootWorkloads.processes[index]);
        expect(isRetainedLocalRuntimeProcess(workloads, process.props)).toBe(true);
        const altered = { ...process.props, cwd: '/neutral-wrong-cwd' };
        expect(isRetainedLocalRuntimeProcess(workloads, altered)).toBe(false);
      }
      expect(workloads.processes.map(row => row.configuration)).toEqual(f.rootWorkloads.processes.map(row => row.configuration));
      expect(workloads.processes.map(row => row.privateCredentials)).toEqual(f.rootWorkloads.processes.map(row => row.privateCredentials));
      expect(nativePrivateConfigurationGenerationReferences(workloads)).toBe(originalFiles);
      await commitApiCandidate(f.rootWorkloads, preparation, async () => {});
      await lifetime.retireCompiler();
      await expect(assertApiLocalApplicationRuntimeConfiguration(workloads)).resolves.toBeUndefined();
    } finally {
      if (preparation) await closeApiCandidate(f.rootWorkloads, preparation);
      await lifetime?.close();
      await published?.storage.close();
      await f.close();
    }
  });

it('verifies v2alpha1 execution files for retained root edits on an already non-location-independent gateway without minting launch identity', { timeout: 30000 }, async () => {
  const nonLocationIndependent = "\nimport 'node:fs/promises';\n";
  const f = await bootFixture('complete', false, privateQueryIdentityRuntime, true, nonLocationIndependent);
  let lifetime: Awaited<ReturnType<typeof createApiLocalQueryCompilerLifetime>> | undefined;
  let published: Awaited<ReturnType<typeof inertPublishedQuery>> | undefined;
  let preparation: unknown;
  try {
    lifetime = await createApiLocalQueryCompilerLifetime(f.rootWorkloads, undefined, selectedCurrent(f), new AbortController().signal);
    const input = seam.boot[0]?.input.input;
    if (!input?.retainedPrivateConfiguration) throw Error('NEUTRAL_ORIGINAL_CONFIGURATION_REQUIRED');
    published = await inertPublishedQuery(f, { id: f.queryId }, input.outDir, input, nonLocationIndependent);
    const candidate = published.candidate;
    seam.rootPrepare = async () => ({ ...candidate.parentBody, kind: 'parent-root-query-body-candidate' });
    seam.rootRequest = vi.fn(async () => candidate);
    await lifetime.initialize();
    const update = await lifetime.requestNext((_input, emit) => emit());
    if (update.kind !== 'root-query-native-candidate') throw Error('NEUTRAL_RETAINED_ROOT_CANDIDATE_REQUIRED');
    preparation = await prepareApiCandidate(f.rootWorkloads, update.candidate, selectedCurrent(f), new AbortController().signal);
    const workloads = await reproveApiCandidate(f.rootWorkloads, preparation);
    const baselineProcess = f.rootWorkloads.processes.find(process => process.artifact.nodeId === candidate.parentBody.artifactNodeIds[0]);
    const changed = workloads.processes.find(process => process.artifact.nodeId === candidate.parentBody.artifactNodeIds[0]);
    if (!baselineProcess || !changed) throw Error('NEUTRAL_CHANGED_PROCESS_REQUIRED');
    expect(changed.props.cwd).toBe(baselineProcess.props.cwd);
    expect(await localRuntimeLaunchRestartIdentity(workloads, changed.props, 'compare')).toBeUndefined();
    const verify = await verifyRetainedRootQueryExecutionFiles(changed.artifact, true);
    expect(verify).toBeTypeOf('function');
    await expect(verify?.()).resolves.toBeUndefined();
    const withoutPrivateModule = {
      ...changed.artifact,
      ...(changed.artifact.container
        ? {
            container: {
              ...changed.artifact.container,
              ...(changed.artifact.container.executionFiles
                ? {
                    executionFiles: {
                      ...changed.artifact.container.executionFiles,
                      files: changed.artifact.container.executionFiles.files.filter(file => file.path !== nativeQueryPrivateProviderFilesMember),
                    },
                  }
                : {}),
            },
          }
        : {}),
    };
    await expect(verifyRetainedRootQueryExecutionFiles(withoutPrivateModule, true)).resolves.toBeUndefined();
    const originalBytes = await readFile(changed.artifact.source);
    await writeFile(changed.artifact.source, `${originalBytes.toString('utf8')}\n// tampered`);
    try {
      await expect(reproveApiCandidate(f.rootWorkloads, preparation)).rejects.toThrow();
    } finally {
      await writeFile(changed.artifact.source, originalBytes);
    }
    await commitApiCandidate(f.rootWorkloads, preparation, async () => {});
    await lifetime.retireCompiler();
    await expect(assertApiLocalApplicationRuntimeConfiguration(workloads)).resolves.toBeUndefined();
  } finally {
    if (preparation) await closeApiCandidate(f.rootWorkloads, preparation);
    await lifetime?.close();
    await published?.storage.close();
    await f.close();
  }
});

it('refuses retained root edit on an already non-location-independent gateway when cwd changes', { timeout: 30000 }, async () => {
  const nonLocationIndependent = "\nimport 'node:fs/promises';\n";
  const f = await bootFixture('complete', false, undefined, true, nonLocationIndependent);
  let lifetime: Awaited<ReturnType<typeof createApiLocalQueryCompilerLifetime>> | undefined;
  let published: Awaited<ReturnType<typeof inertPublishedQuery>> | undefined;
  try {
    lifetime = await createApiLocalQueryCompilerLifetime(f.rootWorkloads, undefined, selectedCurrent(f), new AbortController().signal);
    const input = seam.boot[0]?.input.input;
    if (!input) throw Error('NEUTRAL_WARM_INPUT_REQUIRED');
    published = await inertPublishedQuery(f, { id: f.queryId }, input.outDir, input, nonLocationIndependent);
    const candidate = published.candidate;
    seam.rootPrepare = async () => ({ ...candidate.parentBody, kind: 'parent-root-query-body-candidate' });
    seam.rootRequest = vi.fn(async () => candidate);
    await lifetime.initialize();
    await expect(lifetime.requestNext((_input, emit) => emit())).rejects.toThrow('LOCAL_DEV_QUERY_NATIVE_RUNTIME_CHECKPOINT_REQUIRED check=resolver');
  } finally {
    await lifetime?.close();
    await published?.storage.close();
    await f.close();
  }
});

it('restores the cold bytes using their new publication and preserves the sibling declarations', { timeout: 30000 }, async () => {
  const f = await bootFixture();
  let lifetime: Awaited<ReturnType<typeof createApiLocalQueryCompilerLifetime>> | undefined;
  let published: Awaited<ReturnType<typeof inertPublishedQuery>> | undefined;
  let preparation: unknown;
  try {
    lifetime = await createApiLocalQueryCompilerLifetime(f.rootWorkloads, undefined, selectedCurrent(f), new AbortController().signal);
    const input = seam.boot[0]?.input.input;
    if (!input) throw Error('NEUTRAL_WARM_INPUT_REQUIRED');
    published = await inertPublishedQuery(f, { id: f.queryId }, input.outDir, input, '', 'before');
    const { candidate } = published;
    const [nodeId] = candidate.parentBody.artifactNodeIds;
    const original = f.rootWorkloads.processes.find(process => process.artifact.nodeId === nodeId);
    if (!original) throw Error('NEUTRAL_RESTORE_PROCESS_REQUIRED');
    seam.previousServing.set(candidate, [{ nodeId: original.artifact.nodeId, digest: digest(neutralQueryOutput('after', false)) }]);
    seam.rootPrepare = async () => ({ ...candidate.parentBody, kind: 'parent-root-query-body-candidate' });
    seam.rootRequest = async () => candidate;
    await lifetime.initialize();
    const update = await lifetime.requestNext((_input, emit) => emit());
    if (update.kind !== 'root-query-native-candidate') throw Error('NEUTRAL_RESTORE_REQUIRED');
    preparation = await prepareApiCandidate(f.rootWorkloads, update.candidate, selectedCurrent(f), new AbortController().signal);
    const workloads = await reproveApiCandidate(f.rootWorkloads, preparation);
    const restored = workloads.processes.find(process => process.nodeId === original.nodeId);
    expect(restored?.artifact.digest).toBe(original.artifact.digest);
    expect(restored?.props.configurationDigest).toBe(original.props.configurationDigest);
    expect(restored?.artifact.source).not.toBe(original.artifact.source);
    expect(workloads.processes.filter(process => process !== restored).every(process => f.rootWorkloads.processes.includes(process))).toBe(true);
    const sibling = workloads.processes.find(process => process.artifact.role === 'http');
    if (!sibling) throw Error('NEUTRAL_SIBLING_REQUIRED');
    const siblingIdentity = await localRuntimeLaunchRestartIdentity(workloads, sibling.props, 'compare');
    expect(siblingIdentity).toMatch(/^sha256:/u);
    const siblingBytes = await readFile(sibling.artifact.source);
    try {
      await writeFile(sibling.artifact.source, 'export const altered = true;');
      expect(await localRuntimeLaunchRestartIdentity(workloads, sibling.props, 'compare')).toBe(siblingIdentity);
      await expect(localRuntimeLaunchRestartIdentity(workloads, sibling.props, 'launch')).rejects.toThrow();
    } finally {
      await writeFile(sibling.artifact.source, siblingBytes);
    }
  } finally {
    if (preparation) await closeApiCandidate(f.rootWorkloads, preparation);
    await lifetime?.close();
    await published?.storage.close();
    await f.close();
  }
});

it('root cold decision joins its writer before return while historical baseline bytes remain held', {timeout:30000},async()=>{
 const f=await bootFixture();let lifetime:Awaited<ReturnType<typeof createApiLocalQueryCompilerLifetime>>|undefined,hold:Awaited<ReturnType<typeof captureLocalRuntimeNativeBaseline>>|undefined,release=()=>{},entered=()=>{},request:Promise<unknown>|undefined;
 const waiting=new Promise<void>(resolve=>{release=resolve;}),reached=new Promise<void>(resolve=>{entered=resolve;});
 try{
  lifetime=await createApiLocalQueryCompilerLifetime(f.rootWorkloads,undefined,selectedCurrent(f),new AbortController().signal);await lifetime.initialize();
  hold=await captureLocalRuntimeNativeBaseline(f.rootWorkloads,f.graph);
  seam.rootPrepare=async()=>Object.freeze({kind:'checkpoint-required',reason:'source'});seam.duringRetirement=async()=>{entered();await waiting;};
  let returned=false;request=lifetime.requestNext((_input, emit) => emit()).then(value=>{returned=true;return value;});await reached;await Promise.resolve();
  expect(returned).toBe(false);expect(seam.boot[0]?.closes).toBe(0);expect((await reproveLocalRuntimeNativeBaseline(hold,f.graph)).workloads).toBe(f.rootWorkloads);
  release();expect(await request).toEqual({kind:'checkpoint-required',reason:'source'});expect(seam.boot[0]?.retirements).toBe(1);expect(seam.boot[0]?.closes).toBe(0);
  seam.rootPrepare=async()=>{throw Error('RETIRED_WRITER_MUST_NOT_PREPARE');};expect(await lifetime.requestNext((_input, emit) => emit())).toEqual({kind:'checkpoint-required',reason:'source'});expect(seam.boot[0]?.retirements).toBe(1);
  await expect(lifetime.initialize()).rejects.toThrow('check=closed');
 }finally{release();await request?.catch(()=>{});if(hold)releaseLocalRuntimeNativeBaseline(hold);await lifetime?.close();await f.close();}
});
it('preserves the selection failure without dispatching or retiring the warm writer', { timeout: 30000 }, async () => {
  const f = await bootFixture();
  const original = new Error('NEUTRAL_CURRENT_SELECTION_FAILED');
  let refuse = false;
  let lifetime: Awaited<ReturnType<typeof createApiLocalQueryCompilerLifetime>> | undefined;
  try {
    lifetime = await createApiLocalQueryCompilerLifetime(f.rootWorkloads, undefined, async () => {
      if (refuse) throw original;
      return f.rootWorkloads;
    }, new AbortController().signal);
    await lifetime.initialize();
    const prepare = vi.fn(async () => Object.freeze({ kind: 'unchanged' as const }));
    seam.rootPrepare = prepare;
    refuse = true;
    const failure = await lifetime.requestNext((_input, emit) => emit()).catch((cause: unknown) => cause);
    expect(failure).toMatchObject({ message: 'LOCAL_DEV_QUERY_API_RUNTIME_CHECKPOINT_REQUIRED check=selection' });
    expect(failure).toHaveProperty('cause', original);
    expect(inspect(failure)).not.toContain(original.message);
    expect(prepare).not.toHaveBeenCalled();
    expect(seam.boot[0]?.retirements).toBe(0);
  } finally { await lifetime?.close(); await f.close(); }
});

it('keeps the original warm writer error when its retirement blocks the cold update', { timeout: 30000 }, async () => {
  const f = await bootFixture();
  let lifetime: Awaited<ReturnType<typeof createApiLocalQueryCompilerLifetime>> | undefined;
  try {
    const original = new Error('NEUTRAL_WRITER_RETIREMENT_FAILED');
    seam.rootPrepare = async () => Object.freeze({ kind: 'checkpoint-required', reason: 'source' });
    seam.duringRetirement = async () => { throw original; };
    lifetime = await createApiLocalQueryCompilerLifetime(f.rootWorkloads, undefined, selectedCurrent(f), new AbortController().signal);
    await lifetime.initialize();
    const failure = await lifetime.requestNext((_input, emit) => emit()).catch((cause: unknown) => cause);
    expect(failure).toMatchObject({ code: 'LOCAL_DEV_QUERY_API_RUNTIME_RETIREMENT_UNCONFIRMED' });
    expect(failure).toHaveProperty('cause', original);
    expect(inspect(failure)).not.toContain(original.message);
    await expect(lifetime.requestNext((_input, emit) => emit())).rejects.toBe(failure);
    expect(seam.boot[0]?.retirements).toBe(1);
    expect(seam.boot[0]?.closes).toBe(0);
  } finally { await lifetime?.close(); await f.close(); }
});

it('a pending root decision does not retire a still-usable compiler writer', {timeout:30000},async()=>{
 const f=await bootFixture();let lifetime:Awaited<ReturnType<typeof createApiLocalQueryCompilerLifetime>>|undefined;
 try{lifetime=await createApiLocalQueryCompilerLifetime(f.rootWorkloads,undefined,selectedCurrent(f),new AbortController().signal);await lifetime.initialize();seam.rootPrepare=async()=>Object.freeze({kind:'checkpoint-required',reason:'pending'});expect(await lifetime.requestNext((_input, emit) => emit())).toEqual({kind:'checkpoint-required',reason:'pending'});expect(seam.boot[0]?.retirements).toBe(0);}finally{await lifetime?.close();await f.close();}
});


it('retains only a true bootstrap advisory through actual API initialization failure and original close',async()=>{
 const f=await bootFixture();let lifetime:Awaited<ReturnType<typeof createApiLocalQueryCompilerLifetime>>|undefined;
 try{seam.bootstrapWallImminent=true;lifetime=await createApiLocalQueryCompilerLifetime(f.rootWorkloads,f.queryId,selectedCurrent(f),new AbortController().signal);
 seam.duringBoot=async()=>{throw Error('PRIVATE_RAW_CAUSE');};
 await expect(lifetime.initialize()).rejects.toMatchObject({message:'LOCAL_DEV_QUERY_API_RUNTIME_CHECKPOINT_REQUIRED check=initialize',queryCompilerDiagnostic:{compilerStartupPhase:'warm-proof-resolver',compilerBootstrapWallImminent:true}});
 await lifetime.close();expect(seam.boot[0]?.closes).toBe(1);expect(f.owner.baselineReferenceObservation().activeReferences).toBe(0);
 }finally{await lifetime?.close();await f.close();}
});

it('preserves successful clean cold lowering but refuses required warm startup with a source-issued capacity reason before creating a compiler', { timeout: 30000 }, async () => {
  const f = await fixture(true, true, 0, 1), progress = createCompilationObservation();
  try {
    expect(f.owner.retentionObservation()).toMatchObject({ allocatedGenerations: 0, completedGenerations: 0, chargedBytes: 0, inventoryRefusals: 0 });
    const root = await progress.run(() => f.compile());
    // The original issuer reserves both the cold output and its shared
    // discovery directory against the SAME generation/byte budget. Neither is
    // completed or refunded when the one-byte output inventory refuses.
    expect(f.owner.retentionObservation()).toMatchObject({ allocatedGenerations: 2, completedGenerations: 0, chargedBytes: 2, inventoryRefusals: 1 });
    const discovery = f.lastInput()?.discoveryRoot;
    expect(discovery).toBeDefined();
    expect(progress.snapshot().generationRetention?.lastInventoryBudgetRefusal?.limit).toBe('bytes');
    await f.owner.commitServingRoot(root, async () => {}); // Inert Ready fence; no application starts here.
    const signal = new AbortController().signal;
    await expect(createApiLocalQueryCompilerLifetime(root, undefined, async () => root, signal))
      .rejects.toMatchObject({ message: 'LOCAL_DEV_QUERY_RETENTION_BASELINE_REQUIRED', code: 'LOCAL_DEV_QUERY_RETENTION_BASELINE_REQUIRED' });
    expect(seam.boot).toHaveLength(0);
    // Neither a structural copy nor a forged counter can inherit the closed
    // source diagnosis, much less the missing nominal warm-origin capability.
    await expect(createApiLocalQueryCompilerLifetime({ ...root }, undefined, async () => root, signal)).rejects.toThrow('check=origin');
    await expect(createApiLocalQueryCompilerLifetime({ inventoryRefusals: 1 }, undefined, async () => root, signal)).rejects.toThrow('check=origin');
    expect(seam.boot).toHaveLength(0);
    await expect(captureLocalRuntimeNativeBaseline(root, f.graph)).rejects.toThrow('check=origin');
    expect(root.processes).toHaveLength(3);
    expect(f.owner.retentionObservation()).toMatchObject({ allocatedGenerations: 2, completedGenerations: 0, chargedBytes: 2, inventoryRefusals: 1 });
    // A later clean cold compile allocates only its own output. It cannot
    // escape the original inventory bound or reserve another discovery root.
    const next = await f.compile();
    expect(f.lastInput()?.discoveryRoot).toEqual(discovery);
    expect(f.owner.retentionObservation()).toMatchObject({ allocatedGenerations: 3, completedGenerations: 0, chargedBytes: 3, inventoryRefusals: 2 });
    await f.owner.commitServingRoot(next, async () => {});
    await expect(createApiLocalQueryCompilerLifetime(next, undefined, async () => next, signal))
      .rejects.toThrow('LOCAL_DEV_QUERY_RETENTION_BASELINE_REQUIRED');
    expect(seam.boot).toHaveLength(0);
  } finally { await f.close(); }
});


it('removes both cold-only flags from the actual required-root warm-owner handoff', {timeout:30000},async()=>{
 const f=await fixture(true,true);let lifetime:Awaited<ReturnType<typeof createApiLocalQueryCompilerLifetime>>|undefined;
 try{
  const root=await compileApiLocalApplicationRuntime({...f.input,requireRootQueryBaseline:true});
  expect(f.lastInput()?.requireRootQueryBaseline).toBe(true);
  await f.owner.commitServingRoot(root,async()=>{}); // Explicit inert Ready fence only.
  lifetime=await createApiLocalQueryCompilerLifetime(root,undefined,async()=>root,new AbortController().signal);
  const boot=seam.boot[0];if(!boot)throw Error('NEUTRAL_BOOT');
  expect(Object.hasOwn(boot.input.input,'captureRuntimeFootprint')).toBe(false);
  expect(Object.hasOwn(boot.input.input,'requireRootQueryBaseline')).toBe(false);
  expect(boot.input.input.runtimeFootprintBaseline?.state).toBe('complete');
 }finally{await lifetime?.close();await f.close();}
});
