// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
import { generatedNativeQueryPrivateProviderFiles, nativeQueryPrivateProviderFilesImport, nativeQueryPrivateProviderFilesMember } from '../src/pipeline/generated-native-private-credential-reader.js';
import type { LocalDevQueryRequestStep } from '../src/pipeline/local-dev-query-request-step-data.js';
import { localRuntimeQueryCompilerRequestFailure } from '../src/pipeline/local-query-compiler-request-failure.js';
import { issuedLocalDevReactiveBuildFailure } from '../src/bundling/local-dev-reactive-build-failure.js';
import { artifactWitnessMisses } from '../src/bundling/artifact-witness-miss.js';
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { cp, lstat, mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { tmpdir } from 'node:os';
import { app, applicationGraphFor } from '@archimancy/archimancy';
import { createApplicationRuntimeExecutionFiles, digestApplicationDeploymentValue } from '@archimancy/deployment-contract';
import * as deploymentCompiler from '@archimancy/deployment-compiler';
import { localRuntimeWorkloadFixture } from '../../deployment-compiler/test/fixtures/local-runtime-workloads.js';
import { captureDiscoveredApplicationProfileAuthority, inheritSelectedApplicationAssemblyProfileAuthority } from '../src/application-profile-authority.js';
import { type } from 'arktype';
import { pgTable, text } from 'drizzle-orm/pg-core';
import type { BuildOptions, Metafile } from 'esbuild';
import { beforeEach, expect, it, vi } from 'vitest';
import { emitGeneratedApplicationReactive } from '../src/application-reactive/index.js';
import { localQueryMemberOutput, localQueryMemberStartup, withLocalQueryMemberEmission } from '../src/application-reactive/local-query-members.js';
import { buildReactive, createLocalDevReactiveBuildOwner, withLocalDevReactiveWriterQuiescence, writeLocalDevReactiveGeneratedInput } from '../src/bundling/local-dev-reactive-build-owner.js';
import { createCompilationObservation, type CompilationObservation } from '../src/pipeline/compilation-observation.js';
import { createLocalDevModuleBodyTracker } from '../src/pipeline/local-dev-body-source-tracker.js';
import { composeLocalDevQueryArtifacts, prepareLocalDevQueryBodyCandidate, withPreparedLocalDevQueryBody } from '../src/pipeline/local-dev-query-body.js';
import { createLocalDevQueryChildChannel } from '../src/pipeline/local-dev-query-child-channel.js';
import { withLocalDevQueryCompilerProducer } from '../src/pipeline/local-dev-query-compiler-boot.js';
import { localDevQueryStartupPacket } from '../src/pipeline/local-dev-query-failure-phases.js';
import { createLocalDevQueryParent } from '../src/pipeline/local-dev-query-parent.js';
import { captureLocalDevQueryPublicationBytes, createIsolatedLocalDevQueryOwner, previousLocalDevQueryServingArtifacts, releaseLocalDevQueryPublicationBytes, reproveLocalDevQueryProcessCandidate, reproveLocalDevQueryPublicationBytes } from '../src/pipeline/local-dev-query-process-owner.js';
import { type LocalDevQueryProcessFailurePhase, localDevQueryProcessControl, localDevQueryProcessFailurePhases, localDevQueryProcessRefusal, localDevQueryProcessSession, localDevQueryProcessWatchdog, readLocalDevQueryProcessBoot } from '../src/pipeline/local-dev-query-process-protocol.js';
import { withNativePrivateConfigurationFiles } from '../src/pipeline/native-private-configuration-files.js';
import { createLocalDevQueryProducer, createLocalDevRootQueryProducer } from '../src/pipeline/local-dev-query-producer.js';
import { type LocalDevQueryPublicationFrame, type LocalDevQuerySession, localDevQueryBodyRequest, localDevQueryExchangeFailureSite, localDevQueryRequestFailure, localDevQueryRequestVersion, localDevQueryRootBodyRequest, localDevQueryStageExchange, readLocalDevQueryStageExchange } from '../src/pipeline/local-dev-query-protocol.js';
import { createLocalDevQueryPublicationOwner } from '../src/pipeline/local-dev-query-publication.js';
import { createLocalDevQueryStagePlan, inspectLocalDevQueryStagePlan, localDevQueryStageDirectory, type LocalDevQueryStageFrame, localDevQueryStagedFrame, readLocalDevQueryStagedFrame } from '../src/pipeline/local-dev-query-stage.js';
import * as runtimeFootprintScope from '../src/pipeline/local-dev-runtime-footprint-scope.js';
import { withReprovedLocalRuntimeCompilerSource } from '../src/pipeline/local-runtime-compiler-emission.js';
import { LOCAL_RUNTIME_COMPILER_MEMORY_DIAGNOSTIC_API_VERSION, writeLocalRuntimeCompilerMemoryDiagnostic } from '../src/pipeline/local-runtime-compiler-memory-diagnostic.js';
import { snapshotLocalRuntimeCompilerJson, type LocalRuntimeCompilerEmissionDescriptor } from '../src/pipeline/local-runtime-compiler-process.js';
import { assertCompletedLocalRuntimeGenerationInventoryCurrent } from '../src/pipeline/local-runtime-generation-inventory.js';
import { localDevQueryBodyFixture } from './fixtures/local-dev-query-body.js';
import { reactiveProcessorGraphFixture } from './fixtures/reactive-processor-graph.js';

// Real reactive preparation/finish, inert esbuild context. No helper, parser,
// application execution, watcher or provider effect. Actual context gate is CP1.

// IPC adapter tests replace ONLY the host factory with an in-process channel.
// Never fall back to real spawn, even if a test forgot to install its bridge.
const ipc = vi.hoisted(() => ({ publicationReadback: undefined as undefined | ((checks: number) => void | Promise<void>), launch: undefined as undefined | typeof import('../src/pipeline/local-runtime-compiler-process.js')['startOwnedLocalDevQueryCompiler'] }));
vi.mock('../src/pipeline/local-runtime-compiler-process.js', async original => {
  const actual = await original<typeof import('../src/pipeline/local-runtime-compiler-process.js')>();
  return { ...actual, startOwnedLocalDevQueryCompiler: (...args: Parameters<typeof actual.startOwnedLocalDevQueryCompiler>) => {
    if (!ipc.launch) throw new Error('NEUTRAL_NO_PROCESS_BRIDGE'); return ipc.launch(...args);
  } };
});

// Observe ENTRY to the real publisher reproof, then always join its I/O before
// reporting a deliberate test refusal. A held advance callback must prevent the
// final reproof from starting; timing-based absence cannot prove that ordering.
vi.mock('../src/pipeline/local-dev-query-publication.js', async original => {
  const actual = await original<typeof import('../src/pipeline/local-dev-query-publication.js')>();
  return { ...actual, createLocalDevQueryPublicationOwner: async (...args: Parameters<typeof actual.createLocalDevQueryPublicationOwner>) => {
    const storage = await actual.createLocalDevQueryPublicationOwner(...args);
    return Object.freeze({ ...storage, publishStaged: async (...stage: Parameters<typeof storage.publishStaged>) => {
      const publication = await storage.publishStaged(...stage); let checks = 0;
      return Object.freeze({ ...publication, assertCurrent: async () => {
        let refused = false; try { await ipc.publicationReadback?.(++checks); } catch { refused = true; }
        await publication.assertCurrent(); if (refused) throw new Error('NEUTRAL_REPROOF_BEFORE_ADVANCE_CALLBACK');
      } });
    } });
  } };
});

// These boot tests control discovery/inventory data and the final source-hash
// observation; they exercise the real comparison/scoping/producer code, NOT a
// genuine module discovery, isolated child or full source-closure proof.
const boot = vi.hoisted(() => ({ discovery: undefined as unknown, snapshot: undefined as unknown,
  finalFailure: false, finalChecks: 0, closureChecks: 0, closureInitializations: 0, closureCloses: 0,
  closureFailureAt: 0, closureInitializationFailure: false, closureCloseFailure: undefined as unknown, footprintCloseFailure: undefined as unknown,
  // typecast: inert optional diagnostic fixture; the actual closed classifier still validates it.
  closureWitnessMiss: undefined as string | undefined,
  closureDuring: undefined as undefined | (() => Promise<void>) }));
vi.mock('../src/pipeline/local-dev-runtime-footprint.js',async original=>{
  const actual=await original<typeof import('../src/pipeline/local-dev-runtime-footprint.js')>();
  return {...actual,openColdLocalDevRuntimeFootprint:async (...args:Parameters<typeof actual.openColdLocalDevRuntimeFootprint>)=>
    boot.discovery===undefined?actual.openColdLocalDevRuntimeFootprint(...args):Object.freeze({kind:'cold-runtime-footprint-owner' as const}),
    closeColdLocalDevRuntimeFootprint:async (...args:Parameters<typeof actual.closeColdLocalDevRuntimeFootprint>)=>{
      if(boot.discovery===undefined)await actual.closeColdLocalDevRuntimeFootprint(...args);
      else if(boot.footprintCloseFailure!==undefined)throw boot.footprintCloseFailure;
    }};
});
vi.mock('../src/pipeline/index.js', async original => {
  const actual = await original<typeof import('../src/pipeline/index.js')>();
  // typecast: Labelled inert discovery result, not source/graph origin evidence.
  return { ...actual, discoverApplicationGraphWithExports: async (...args: Parameters<typeof actual.discoverApplicationGraphWithExports>) =>
    boot.discovery ?? actual.discoverApplicationGraphWithExports(...args) };
});
vi.mock('../src/pipeline/local-application-runtime.js', async original => {
  const actual = await original<typeof import('../src/pipeline/local-application-runtime.js')>();
  return { ...actual, localApplicationRuntimeSourceSnapshot: async (...args: Parameters<typeof actual.localApplicationRuntimeSourceSnapshot>) =>
    boot.snapshot ?? actual.localApplicationRuntimeSourceSnapshot(...args) };
});
vi.mock('../src/pipeline/entrypoint-discovery.js', async original => {
  const actual = await original<typeof import('../src/pipeline/entrypoint-discovery.js')>();
  return { ...actual, assertOwnedCompilerDiscoverySourceCurrent: async (...args: Parameters<typeof actual.assertOwnedCompilerDiscoverySourceCurrent>) => {
    if (boot.discovery === undefined) return actual.assertOwnedCompilerDiscoverySourceCurrent(...args);
    boot.finalChecks++;
    if (boot.finalFailure) throw new Error('LOCAL_RUNTIME_SOURCE_REPROOF_FINAL_BUNDLE_MISMATCH');
  } };
});

// Explicit inert closure observer for boot-wiring cases; the separate closure
// suite executes its real file/digest/metadata checks over an inert context.
vi.mock('../src/pipeline/local-dev-discovery-closure.js', async original => {
  const actual = await original<typeof import('../src/pipeline/local-dev-discovery-closure.js')>();
  return { ...actual, createLocalDevDiscoveryClosure: (...args: Parameters<typeof actual.createLocalDevDiscoveryClosure>) => {
    if (boot.discovery === undefined) return actual.createLocalDevDiscoveryClosure(...args);
    let closing: Promise<void> | undefined;
    return { initialize: async () => { boot.closureInitializations++; if (boot.closureWitnessMiss) throw Error('LOCAL_DEV_DISCOVERY_CLOSURE_CHECKPOINT_REQUIRED check=witness'); if (boot.closureInitializationFailure) throw Error('LOCAL_DEV_DISCOVERY_CLOSURE_CHECKPOINT_REQUIRED check=external'); },
      assertCurrent: async () => { boot.closureChecks++; await boot.closureDuring?.();
        if (boot.closureFailureAt === boot.closureChecks) throw Error('LOCAL_DEV_DISCOVERY_CLOSURE_CHECKPOINT_REQUIRED check=digest'); },
      close: () => { closing ??= Promise.resolve().then(() => { boot.closureCloses++; if (boot.closureCloseFailure !== undefined) throw boot.closureCloseFailure; }); return closing; },
      observation: () => ({ failureCheck: boot.closureWitnessMiss ? 'witness' : boot.closureInitializationFailure ? 'external' : undefined, witnessFailure: boot.closureWitnessMiss }) };
  } };
});

const observedBuilds = vi.hoisted(() => {
  const rows: { shared: boolean; entries: number; plugins: readonly string[] }[] = [];
  return { rows };
});
const calls = vi.hoisted(() => ({ created: 0, rebuilt: 0, disposed: 0, cold: 0,
  active: 0, peak: 0,  includeGeneratedCallbacks: false, sharedOutputValue: undefined as number | undefined, failBuild: false, failDispose: false, lastBuildFailure: undefined as Error | undefined, beforePublishedInventory: undefined as undefined | ((context: string) => Promise<void>), beforeDescriptorRead: undefined as undefined | (() => Promise<void>), afterSnapshotRead: undefined as undefined | ((bytes: Buffer) => Promise<void>), release: undefined as undefined | (() => Promise<void>) })); // typecast: inert deferred test hook, never a production compiler seam.
async function output(options: BuildOptions) {
  const metafile: Metafile = { inputs: {}, outputs: {} };
  if (!Array.isArray(options.entryPoints)) throw new Error('NEUTRAL_ENTRIES');
  observedBuilds.rows.push({ shared: options.splitting === true, entries: options.entryPoints.length, plugins: options.plugins?.map(plugin => plugin.name) ?? [] });
  for (const entry of options.entryPoints) {
    const input = typeof entry === 'string' ? entry : entry.in;
    const destination = options.outfile ?? (typeof entry === 'string' ? undefined : join(options.outdir ?? '', entry.out + '.mjs'));
    if (!destination) throw new Error('NEUTRAL_OUTPUT');
    const source = await readFile(input, 'utf8');
    const isMemberProgram = destination.endsWith('/' + localQueryMemberOutput);
    const callbacks = calls.includeGeneratedCallbacks || isMemberProgram
      ? await Promise.all((await readdir(dirname(input))).filter(name => name.endsWith('.generated.ts')).sort()
        .map(name => readFile(join(dirname(input), name), 'utf8')))
      : [];
    await mkdir(dirname(destination), { recursive: true });
    const shared = calls.sharedOutputValue === undefined
      ? undefined
      : join(
          options.outdir ?? dirname(destination),
          options.chunkNames
            ? `${options.chunkNames.replace('[hash]', 'COMMON01')}.mjs`
            : join('shared', 'common.mjs'),
        );
    const importText = shared ? `import { common } from ${JSON.stringify(relative(dirname(destination), shared))};\n` : '';
    await writeFile(destination, importText + 'export const value=' + JSON.stringify([source, ...callbacks].join('\n')) + ';', { mode: 0o600 });
    if (shared) {
      await mkdir(dirname(shared), { recursive: true, mode: 0o700 });
      const contents = 'export const common=' + calls.sharedOutputValue + ';';
      await writeFile(shared, contents, { mode: 0o600 }); await writeFile(shared + '.map', '{}', { mode: 0o600 });
      metafile.inputs['neutral-shared-runtime'] = { bytes: Buffer.byteLength(contents), imports: [] };
      metafile.outputs[shared] = { bytes: Buffer.byteLength(contents), inputs: { 'neutral-shared-runtime': { bytesInOutput: contents.length } }, imports: [], exports: ['common'] };
      metafile.outputs[shared + '.map'] = { bytes: 2, inputs: {}, imports: [], exports: [] };
    }
    await writeFile(destination + '.map', '{}', { mode: 0o600 });
    metafile.inputs[input] = { bytes: Buffer.byteLength(source), imports: [] };
    metafile.outputs[destination] = { bytes: 1, entryPoint: input, inputs: { [input]: { bytesInOutput: 1 } }, imports: [
      ...(shared ? [{ path: shared, kind: 'import-statement' as const }] : []),
      ...(source.includes(nativeQueryPrivateProviderFilesImport)
        ? [{ path: nativeQueryPrivateProviderFilesImport, kind: 'import-statement' as const, external: true }] : []),
    ], exports: isMemberProgram
      ? [localQueryMemberStartup, ...new Set(Array.from(callbacks.join('\n').matchAll(/ as (member_[a-f0-9]{12}(?:ArtifactId|Bindings)?)\b/gu), ([, name]) => name ?? ''))]
      : ['value'] };
    metafile.outputs[destination + '.map'] = { bytes: 2, inputs: {}, imports: [], exports: [] };
  }
  return { metafile, errors: [], warnings: [] };
}
vi.mock('../src/bundling/compiler-esbuild-api.js', async original => {
  const actual = await original<typeof import('../src/bundling/compiler-esbuild-api.js')>();
  return { ...actual, context: async (options: BuildOptions) => {
    calls.created++;
    return { rebuild: async () => {
      calls.rebuilt++; calls.active++; calls.peak = Math.max(calls.peak, calls.active);
      try { await calls.release?.(); if (calls.failBuild) { calls.lastBuildFailure = new Error('NEUTRAL_BUILD_FAILURE'); throw calls.lastBuildFailure; } return await output(options); }
      finally { calls.active--; }
    }, dispose: async () => { calls.disposed++; if (calls.failDispose) throw new Error('NEUTRAL_DISPOSAL_FAILURE'); } };
  }, build: async (options: BuildOptions) => { calls.cold++; return output(options); } };
});
vi.mock('../src/bundling/artifact-cache-wire.js', async original => {
  const actual = await original<typeof import('../src/bundling/artifact-cache-wire.js')>();
  return { ...actual, visitArtifactCacheWire: async (...args: Parameters<typeof actual.visitArtifactCacheWire>) => {
    const hook = calls.beforeDescriptorRead; calls.beforeDescriptorRead = undefined; await hook?.(); return actual.visitArtifactCacheWire(...args);
  }, readArtifactCacheWire: async (...args: Parameters<typeof actual.readArtifactCacheWire>) => {
    const bytes = await actual.readArtifactCacheWire(...args), hook = calls.afterSnapshotRead;
    calls.afterSnapshotRead = undefined; await hook?.(bytes); return bytes;
  } };
});
// Observe real publication files after the actual atomic copy, without
// replacing any inventory/ownership/hash result or redirecting the file path.
vi.mock('../src/pipeline/local-runtime-generation-inventory.js', async original => {
  const actual = await original<typeof import('../src/pipeline/local-runtime-generation-inventory.js')>();
  return { ...actual, observeLocalRuntimeStagedArtifactFiles: async (...args: Parameters<typeof actual.observeLocalRuntimeStagedArtifactFiles>) => {
    if (args[1].includes('/dev-query-publications/object-')) {
      const hook = calls.beforePublishedInventory; calls.beforePublishedInventory = undefined; await hook?.(args[1]);
    }
    return actual.observeLocalRuntimeStagedArtifactFiles(...args);
  } };
});
beforeEach(() => { observedBuilds.rows.length = 0; ipc.launch = undefined; ipc.publicationReadback = undefined; Object.assign(boot, { discovery: undefined, snapshot: undefined, finalFailure: false, finalChecks: 0, closureChecks: 0, closureInitializations: 0, closureCloses: 0, closureFailureAt: 0, closureInitializationFailure: false, closureCloseFailure: undefined, footprintCloseFailure: undefined, closureWitnessMiss: undefined, closureDuring: undefined }); Object.assign(calls, { created: 0, rebuilt: 0, disposed: 0, cold: 0, active: 0, peak: 0,
  includeGeneratedCallbacks: false, sharedOutputValue: undefined, failBuild: false, failDispose: false, lastBuildFailure: undefined, beforePublishedInventory: undefined, beforeDescriptorRead: undefined, afterSnapshotRead: undefined, release: undefined }); });
async function fixture(policy: { maximumContexts?: number; maximumBuilds?: number; maximumAgeMs?: number } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'neutral-dev-reactive-owner-')), input = join(root, 'input.ts');
  await writeFile(input, 'export const value=1;');
  const graph = reactiveProcessorGraphFixture('event', 2, 8), entrypoint = import.meta.filename;
  const owner = createLocalDevReactiveBuildOwner({ graph, applicationEntrypoint: entrypoint, ...policy });
  const options = { entryPoints: [input], outfile: join(root, 'runtime.mjs'), metafile: true } satisfies BuildOptions;
  return { root, graph, entrypoint, owner, options, build: () => owner.run(() => buildReactive(options, graph, entrypoint, true)),
    close: async () => { try { await owner.close(); } finally { await rm(root, { recursive: true, force: true }); } } };
}
it('reuses one context for the REAL reactive batch producer and keeps unselected emission cold', async () => {
  const f = await fixture();
  try {
    const options = { graph: f.graph, entrypoint: f.entrypoint, outDir: join(f.root, 'reactive'), executionTarget: 'local' as const }; // typecast: maintained closed Local target.
    const first = await f.owner.run(() => emitGeneratedApplicationReactive(options));
    const second = await f.owner.run(() => emitGeneratedApplicationReactive(options));
    expect(first).toHaveLength(1); expect(second).toEqual(first);
    expect(calls).toMatchObject({ created: 1, rebuilt: 2, cold: 0 });
    await emitGeneratedApplicationReactive(options);
    expect(calls.cold).toBe(1); expect(calls.created).toBe(1);
    expect(f.owner.observation()).toMatchObject({ contexts: 1, builds: 2, rebuilds: 1 });
  } finally { await f.close(); }
  expect(calls.disposed).toBe(1);
});
it.each(['current', 'missing', 'revoked'] as const)('projects one selected connection table for a multi-query gateway (%s)', async mode => {
  const input = localRuntimeWorkloadFixture(undefined, undefined, { additionalQuery: true });
  const memberReplacement = { specifier: '@neutral/worker/member-slot', export: 'memberSlotProvider' };
  const plan = { ...input.plan, profile: { ...input.plan.profile, memberReplacement } };
  const selected = deploymentCompiler.applicationImplementationGraphSelection(input.authoredGraph, input.plan,
    { materializeRuntimeConnections: true });
  const graph = selected.graph;
  const queries = graph.nodes.filter(node => node.kind === 'query');
  for (const query of queries) {
    Object.assign(query, { handlerSource: 'async () => []' });
    Reflect.deleteProperty(query, 'handlerDependencies');
    Reflect.deleteProperty(query, 'handlerUnresolved');
  }
  captureDiscoveredApplicationProfileAuthority(input.authoredGraph);
  const bindings = selected.bindings.map(binding => {
    const implementation = input.plan.implementations.find(value => value.id === binding.implementationId);
    if (!implementation) throw new Error('NEUTRAL_IMPLEMENTATION_REQUIRED');
    return { ...binding, profileDigest: input.plan.profile.digest, configurationDigest: implementation.identity.configurationDigest };
  });
  expect(inheritSelectedApplicationAssemblyProfileAuthority(input.authoredGraph, graph, 'local', ['local'], bindings, plan)).toBe(true);
  expect(queries).toHaveLength(2);
  expect(queries.every(query => query.database?.connectionKind === 'provider')).toBe(true);
  expect(new Set(queries.map(query => query.database?.providerNodeId)).size).toBe(1);
  const root = await mkdtemp(join(tmpdir(), 'neutral-gateway-connections-'));
  const project = deploymentCompiler.applicationImplementationRuntimeConnections;
  const connectionReads = vi.spyOn(deploymentCompiler, 'applicationImplementationRuntimeConnections').mockImplementation((current, plan) => {
    const rows = project(current, plan);
    if (mode === 'revoked') Object.assign(current, { metadata: { ...current.metadata, name: 'neutral-revoked-graph' } });
    return mode === 'missing' ? rows.filter(row => row.consumerNodeId !== queries[1]?.id) : rows;
  });
  try {
    const options = { graph, entrypoint: import.meta.filename, outDir: root, executionTarget: 'local' } as const;
    if (mode !== 'current') {
      await expect(emitGeneratedApplicationReactive(options)).rejects.toThrow(
        mode === 'revoked' ? 'lost its selected Local database plan' : 'has no exact selected PostgreSQL runtime connection');
      expect(await readdir(root)).toEqual([]);
      expect(calls.cold).toBe(0);
    } else {
      const artifacts = await withLocalQueryMemberEmission(() => emitGeneratedApplicationReactive(options));
      expect(artifacts).toHaveLength(1);
      const artifact = artifacts[0];
      if (!artifact) throw new Error('NEUTRAL_GATEWAY_REQUIRED');
      const entry = await readFile(join(dirname(artifact.sourcePath), 'gateway.generated.ts'), 'utf8');
      // The program registers member definitions only: neither the selected
      // provider nor the host-side receiver is imported into it.
      expect(entry).not.toContain('@neutral/worker/member-slot');
      expect(entry).not.toContain('memberSlotProvider');
      expect(entry.match(/localMemberSlots\?\.get\("[^"]+"\) \?\? createApplicationMemberSlot\(/gu)).toHaveLength(2);
      expect(entry).toContain('globalThis[Symbol.for("archimancy.local-member-update/v1")]');
      expect(entry).not.toContain('bindApplicationLocalMemberUpdateWorker');
      const readers = new Set(queries.flatMap(query => [query.id, ...query.reads.map(read => read.model.nodeId)]));
      expect(artifacts[0]?.databaseConsumerNodeIds).toEqual([...readers].sort());
    }
    expect(connectionReads).toHaveBeenCalledOnce();
  } finally { connectionReads.mockRestore(); await rm(root, { recursive: true, force: true }); }
});

it('retains the real query producer context only on the Local target', async () => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-dev-query-owner-'));
  const application = app('dev-query', { namespace: 'dev-query' });
  const records = pgTable('dev_query_records', { id: text('id').primaryKey() });
  const database = application.database.postgres('records', { schema: { records } });
  const Record = application.model(records, { name: 'Record', database });
  const query = application.query('records.read.v1', { input: type({}), output: type({ ok: 'boolean' }),
    database, reads: [Record], authorize: () => false, run: async () => ({ ok: true }) });
  application.gateway('reads', { queries: [query], deployment: { namespace: 'dev-query', cursorSecret: { name: 'read-cursor', key: 'secret' },
    authenticate: async () => { throw new Error('Neutral denies authentication'); } } });
  const graph = applicationGraphFor(application.composition); if (!graph) throw new Error('NEUTRAL_GRAPH');
  const owner = createLocalDevReactiveBuildOwner({ graph, applicationEntrypoint: import.meta.filename });
  try {
    for (const executionTarget of ['local', 'local', 'kubernetes', 'aws-local', 'aws'] as const) { // typecast: exact maintained target vocabulary.
      const artifacts = await owner.run(() => emitGeneratedApplicationReactive({ graph, entrypoint: import.meta.filename,
        outDir: join(root, executionTarget), executionTarget }));
      expect(artifacts).toHaveLength(1); expect(artifacts[0]?.kind).toBe('queryGateway');
    }
    expect(calls).toMatchObject({ created: 1, rebuilt: 2, cold: 3 });
  } finally { await owner.close(); await rm(root, { recursive: true, force: true }); }
});
it('rebuilds current input bytes, serializes overlapping requests and joins close', async () => {
  const f = await fixture();
  try {
    await f.build(); await writeFile(join(f.root, 'input.ts'), 'export const value=2;');
    let release: () => void = () => {}; const blocked = new Promise<void>(resolve => { release = resolve; });
    calls.release = () => blocked;
    const first = f.build(), second = f.build();
    await vi.waitFor(() => expect(calls.rebuilt).toBe(2));
    const close = f.owner.close(); expect(f.owner.close()).toBe(close);
    expect(calls.disposed).toBe(0); expect(f.owner.observation().state).toBe('closing');
    await expect(f.build()).rejects.toThrow('OWNER_CLOSED'); release();
    await Promise.all([first, second, close]);
    expect(await readFile(f.options.outfile, 'utf8')).toContain('value=2');
    expect(calls).toMatchObject({ created: 1, rebuilt: 3, disposed: 1, peak: 1 });
    expect(f.owner.observation()).toMatchObject({ state: 'closed', contexts: 0 });
  } finally { await f.close(); }
});
it('refuses different graph identity, graph mutation, entrypoint and fixed-option changes', async () => {
  const f = await fixture();
  try {
    await f.build();
    await expect(f.owner.run(() => buildReactive(f.options, { ...f.graph }, f.entrypoint, true))).rejects.toThrow('check=generation');
    await expect(f.owner.run(() => buildReactive(f.options, f.graph, f.entrypoint + '.other', true))).rejects.toThrow('check=generation');
    await expect(f.owner.run(() => buildReactive({ ...f.options, minify: true }, f.graph, f.entrypoint, true))).rejects.toThrow('check=options-changed');
    const name = f.graph.metadata.name; Object.assign(f.graph.metadata, { name: name + '-changed' });
    await expect(f.build()).rejects.toThrow('check=generation'); Object.assign(f.graph.metadata, { name });
    expect(calls.created).toBe(1); expect(calls.rebuilt).toBe(1);
  } finally { await f.close(); }
});
it('bounds contexts and total accepted queue work without eviction or silent cold fallback', async () => {
  const f = await fixture({ maximumContexts: 1, maximumBuilds: 3 });
  try {
    await f.build();
    const capacity = await f.owner.run(() => buildReactive({ ...f.options, outfile: join(f.root, 'other.mjs') }, f.graph, f.entrypoint, true)).then(() => undefined, cause => cause);
    expect(capacity).toBeInstanceOf(Error); expect(capacity.message).toContain('check=capacity');
    expect(issuedLocalDevReactiveBuildFailure(capacity)).toBe('capacity');
    let reads = 0;
    for (const copy of [new Error(capacity.message), { ...capacity }, new Proxy(capacity, { get() { reads++; throw Error('PRIVATE'); } })]) {
      expect(issuedLocalDevReactiveBuildFailure(copy)).toBeUndefined();
    }
    expect(reads).toBe(0);
    await f.build(); await expect(f.build()).rejects.toThrow('check=lifetime');
    expect(calls).toMatchObject({ created: 1, rebuilt: 2, cold: 0 });
    expect(f.owner.observation().accepted).toBe(3);
  } finally { await f.close(); }
});
it('keeps build failures intact and can rebuild corrected input in the same context', async () => {
  const f = await fixture();
  try {
    calls.failBuild = true; await expect(f.build()).rejects.toThrow('NEUTRAL_BUILD_FAILURE');
    calls.failBuild = false; await f.build();
    expect(calls).toMatchObject({ created: 1, rebuilt: 2 });
  } finally { await f.close(); }
});
it('reports disposal uncertainty and does not claim closed or forget the context', async () => {
  const f = await fixture();
  try {
    await f.build(); calls.failDispose = true;
    await expect(f.owner.close()).rejects.toThrow('DISPOSAL_INCOMPLETE');
    expect(f.owner.observation()).toMatchObject({ state: 'closing', contexts: 1 });
    await expect(f.build()).rejects.toThrow('OWNER_CLOSED');
  } finally { await rm(f.root, { recursive: true, force: true }); }
});
it('rejects nesting and invalid limits before acquiring a context', async () => {
  const f = await fixture();
  try {
    await expect(f.owner.run(() => f.owner.run(() => Promise.resolve()))).rejects.toThrow('OWNER_NESTED');
    for (const maximumContexts of [0, 65, NaN, 1.5]) expect(() => createLocalDevReactiveBuildOwner({ graph: f.graph,
      applicationEntrypoint: f.entrypoint, maximumContexts })).toThrow('check=policy');
    expect(calls.created).toBe(0);
  } finally { await f.close(); }
});
it('checks the finite age before context creation and refuses expired queued work', async () => {
  const f = await fixture({ maximumAgeMs: 1 });
  try {
    await new Promise(resolve => setTimeout(resolve, 10));
    await expect(f.build()).rejects.toThrow('check=lifetime'); expect(calls.created).toBe(0);
  } finally { await f.close(); }
});

it('refuses a changed workspace alias root before reusing captured plugin closures', async () => {
  const f = await fixture();
  try {
    await f.build(); vi.stubEnv('ARCHIMANCY_WORKSPACE_ROOT', '/neutral-changed-root');
    await expect(f.build()).rejects.toThrow('check=environment');
    expect(calls).toMatchObject({ created: 1, rebuilt: 1 });
  } finally { vi.unstubAllEnvs(); await f.close(); }
});

it('feeds a prepared body into the REAL Local query writer and retained-context path without changing the evaluated graph', async () => {
  const f = await localDevQueryBodyFixture();
  const owner = createLocalDevReactiveBuildOwner({ graph: f.graph, applicationEntrypoint: f.file });
  const outDir = join(f.root, 'reactive'), before = JSON.stringify(f.graph);
  const emit = () => emitGeneratedApplicationReactive({ graph: f.graph, entrypoint: f.file, outDir, executionTarget: 'local' });
  const callbacks = async () => (await Promise.all((await readdir(outDir, { recursive: true }))
    .filter(path => path.endsWith('.generated.ts')).map(path => readFile(join(outDir, path), 'utf8')))).join('\n');
  try {
    for (const executionTarget of ['kubernetes', 'aws-local', 'aws'] as const) { // typecast: exact maintained target vocabulary.
      await expect(withPreparedLocalDevQueryBody(f.prepared, () => emitGeneratedApplicationReactive({
        graph: f.graph, entrypoint: f.file, outDir, executionTarget }))).rejects.toThrow('check=target');
    }
    await expect(readdir(outDir)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(calls.created).toBe(0);
    await owner.run(emit); expect(await callbacks()).toContain('input.value + 1');
    await expect(owner.run(() => withPreparedLocalDevQueryBody(f.prepared, emit))).resolves.toHaveLength(1);
    const changed = await callbacks();
    expect(changed).toContain('input.value + 2'); expect(changed).not.toContain('input.value + 1');
    expect(changed).toContain('ok: true'); expect(changed).toContain('() => false');
    expect(JSON.stringify(f.graph)).toBe(before);
    expect(owner.observation()).toMatchObject({ contexts: 1, builds: 2, rebuilds: 1 });
    expect(calls).toMatchObject({ created: 1, rebuilt: 2, cold: 0 });
    await expect(owner.run(emit)).rejects.toThrow('check=body-baseline');
    expect(await callbacks()).toContain('input.value + 2');
  } finally { await owner.close(); await f.close(); }
});

it('serializes complete producers and joins accepted pre-build preparation before close/disposal', async () => {
  const f = await fixture();
  try {
    let release: () => void = () => {}; const waiting = new Promise<void>(resolve => { release = resolve; });
    const entered: string[] = [];
    const first = f.owner.run(async () => { entered.push('first'); await waiting; return buildReactive(f.options, f.graph, f.entrypoint, true); });
    const second = f.owner.run(async () => { entered.push('second'); return buildReactive(f.options, f.graph, f.entrypoint, true); });
    await vi.waitFor(() => expect(entered).toEqual(['first']));
    const close = f.owner.close(); expect(f.owner.close()).toBe(close);
    try {
      await expect(f.owner.run(async () => {})).rejects.toThrow('OWNER_CLOSED');
      await Promise.resolve(); expect(calls.disposed).toBe(0);
      expect(f.owner.observation()).toMatchObject({ state: 'closing', acceptedPreparations: 2, queuedPreparations: 1, activePreparations: 1 });
    } finally { release(); await Promise.allSettled([first, second, close]); }
    await Promise.all([first, second, close]);
    expect(entered).toEqual(['first', 'second']);
    expect(calls).toMatchObject({ created: 1, rebuilt: 2, disposed: 1, peak: 1 });
    expect(f.owner.observation()).toMatchObject({ state: 'closed', queuedPreparations: 0, activePreparations: 0, contexts: 0 });
  } finally { await f.close(); }
});

it('rejects escaped async builds after their producer settled and bounds accepted preparations independently of builds', async () => {
  const f = await fixture({ maximumBuilds: 2 });
  try {
    let release: () => void = () => {}, escaped: Promise<unknown> | undefined;
    const waiting = new Promise<void>(resolve => { release = resolve; });
    await f.owner.run(async () => { escaped = waiting.then(() => buildReactive(f.options, f.graph, f.entrypoint, true)); });
    release(); await expect(escaped).rejects.toThrow('SCOPE_CLOSED');
    await f.owner.run(async () => {});
    await expect(f.owner.run(async () => {})).rejects.toThrow('check=lifetime');
    expect(calls).toMatchObject({ created: 0, rebuilt: 0, cold: 0 });
    expect(f.owner.observation()).toMatchObject({ acceptedPreparations: 2, accepted: 0 });
  } finally { await f.close(); }
});

it('rebuilds only the affected gateway with its original context and preserves sibling bytes and inode', async () => {
  const f = await localDevQueryBodyFixture({ splitSiblings: true });
  const owner = createLocalDevReactiveBuildOwner({ graph: f.graph, applicationEntrypoint: f.file });
  const outDir = join(f.root, 'reactive');
  const emit = () => emitGeneratedApplicationReactive({ graph: f.graph, entrypoint: f.file, outDir, executionTarget: 'local' });
  const snapshot = async (directory: string, generatedOnly = false) => {
    const files = (await readdir(directory, { recursive: true })).sort(), rows = [];
    for (const file of files) {
      const path = join(directory, file), stat = await lstat(path, { bigint: true });
      if (!stat.isFile() || generatedOnly && !file.endsWith('.generated.ts')) continue;
      // A full retained cohort may rewrite identical staging bytes. File-clock
      // stability is not a serving/publication identity; preserve bytes/inode.
      rows.push([file, String(stat.ino), createHash('sha256').update(await readFile(path)).digest('hex')]);
    }
    return rows;
  };
  try {
    const baseline = await owner.run(emit); expect(baseline).toHaveLength(2);
    const sibling = baseline.find(artifact => !f.prepared.artifactNodeIds.includes(artifact.nodeId));
    if (!sibling) throw new Error('NEUTRAL_SIBLING');
    const before = await snapshot(dirname(sibling.sourcePath));
    const affected = baseline.find(artifact => f.prepared.artifactNodeIds.includes(artifact.nodeId));
    if (!affected) throw new Error('NEUTRAL_AFFECTED_GATEWAY');
    const directory = dirname(affected.sourcePath);
    const generated = (await readdir(directory)).filter(path => path.endsWith('.generated.ts')).sort();
    const clock = new Date('2020-01-01T00:00:00Z');
    for (const file of generated) await utimes(join(directory, file), clock, clock);
    const inputsBefore = await snapshot(directory, true);
    expect(owner.observation()).toMatchObject({ contexts: 2, builds: 2, rebuilds: 0 });
    const changed = await owner.run(() => withPreparedLocalDevQueryBody(f.prepared, emit));
    expect(changed.map(artifact => artifact.nodeId)).toEqual(f.prepared.artifactNodeIds);
    expect(await snapshot(dirname(sibling.sourcePath))).toEqual(before);
    const inputsAfter = await snapshot(directory, true);
    expect(inputsAfter.map(row => row[0])).toEqual(inputsBefore.map(row => row[0]));
    const changedInputs = inputsAfter.filter((row, index) => row[2] !== inputsBefore[index]?.[2]);
    expect(changedInputs).toHaveLength(1);
    expect(changedInputs[0]?.[0]).toMatch(/^run-[a-f0-9]+\.generated\.ts$/u);
    expect((await lstat(join(directory, 'gateway.generated.ts'))).mtimeMs).toBe(clock.getTime());
    expect(generated).toContain('authentication.generated.ts');
    for (const [file] of inputsAfter.filter(row => row[0] !== changedInputs[0]?.[0])) {
      if (file === undefined) throw new Error('NEUTRAL_GENERATED_INPUT');
      expect((await lstat(join(directory, file))).mtimeMs).toBe(clock.getTime());
    }
    expect(owner.observation()).toMatchObject({ contexts: 2, builds: 3, rebuilds: 1 });
    expect(calls).toMatchObject({ created: 2, rebuilt: 3, cold: 0 });
    // The full compiler owns a new generation, with its own control files.
    const cold = await emitGeneratedApplicationReactive({ graph: f.graph, entrypoint: f.file,
      outDir: join(f.root, 'cold'), executionTarget: 'local' });
    expect(cold).toHaveLength(2); expect(calls.cold).toBe(2);
  } finally { await owner.close(); await f.close(); }
});

it('keeps entry byte digests separate from shared image closure in the real reactive finisher', async () => {
  const f = await localDevQueryBodyFixture({ splitSiblings: true });
  try {
    calls.sharedOutputValue = 1;
    const artifacts = await emitGeneratedApplicationReactive({ graph: f.graph, entrypoint: f.file,
      outDir: join(f.root, 'shared-reactive'), executionTarget: 'kubernetes' });
    expect(artifacts).toHaveLength(2); expect(calls.cold).toBe(1);
    const commonPaths = new Set<string>();
    for (const artifact of artifacts) {
      const source = await readFile(artifact.sourcePath);
      expect(artifact.digest).toBe('sha256:' + createHash('sha256').update(source).digest('hex'));
      const files = artifact.container.executionFiles;
      expect(files?.apiVersion).toBe('archimancy.runtimeExecutionFiles/v2alpha1');
      const entry = files?.files.find(row => row.kind === 'entrypoint');
      expect(entry?.digest).toBe(artifact.digest);
      const module = files?.files.find(row => row.kind === 'module');
      if (!module || !files) throw new Error('NEUTRAL_SHARED_MODULE');
      commonPaths.add(join(artifact.container.contextPath, module.path));
      // Whole shared bytes are bound separately by container image identity.
      expect(artifact.container.sourceDigest).not.toBe(artifact.digest);
      expect(files.files).toHaveLength(4);
    }
    expect(commonPaths.size).toBe(1);
    const common = [...commonPaths][0]; if (!common) throw new Error('NEUTRAL_SHARED_MODULE');
    expect((await lstat(common)).nlink).toBe(1);
    // A dependency-only byte change keeps entry bytes stable but MUST change
    // image identity; hashing only the entry in the container would fail this.
    calls.sharedOutputValue = 2;
    const next = await emitGeneratedApplicationReactive({ graph: f.graph, entrypoint: f.file,
      outDir: join(f.root, 'shared-reactive-next'), executionTarget: 'kubernetes' });
    for (const previous of artifacts) {
      const changed = next.find(row => row.nodeId === previous.nodeId);
      if (!changed) throw new Error('NEUTRAL_SHARED_ARTIFACT');
      expect(changed.digest).toBe(previous.digest);
      expect(changed.container.image).not.toBe(previous.container.image);
      expect(changed.container.sourceDigest).not.toBe(previous.container.sourceDigest);
    }
  } finally { await f.close(); }
});

it('updates all generated copies of a query and refuses scoped output collisions before creating a directory', async () => {
  const f = await localDevQueryBodyFixture({ splitSiblings: true, duplicatePublication: true });
  const owner = createLocalDevReactiveBuildOwner({ graph: f.graph, applicationEntrypoint: f.file });
  const outDir = join(f.root, 'reactive');
  const emit = () => emitGeneratedApplicationReactive({ graph: f.graph, entrypoint: f.file, outDir, executionTarget: 'local' });
  try {
    expect(await owner.run(emit)).toHaveLength(3);
    const changed = await owner.run(() => withPreparedLocalDevQueryBody(f.prepared, emit));
    expect(changed.map(artifact => artifact.nodeId).sort()).toEqual(f.prepared.artifactNodeIds);
    expect(owner.observation()).toMatchObject({ contexts: 3, builds: 5, rebuilds: 2 });
  } finally { await owner.close(); await f.close(); }
  const collision = await localDevQueryBodyFixture({ splitSiblings: true });
  try {
    const sibling = collision.graph.nodes.find(node => node.kind === 'gateway' && !collision.prepared.artifactNodeIds.includes(node.id));
    if (!sibling) throw new Error('NEUTRAL_COLLISION');
    Object.assign(sibling, { name: collision.gateway.name });
    const prepared = prepareLocalDevQueryBodyCandidate(collision.graph, collision.node.id, collision.candidate);
    if (prepared.kind !== 'query-body-candidate') throw new Error('NEUTRAL_PREPARATION');
    const destination = join(collision.root, 'must-not-exist');
    const collisionOwner = createLocalDevReactiveBuildOwner({ graph: collision.graph, applicationEntrypoint: collision.file });
    try { await expect(collisionOwner.run(() => withPreparedLocalDevQueryBody(prepared, () => emitGeneratedApplicationReactive({ graph: collision.graph,
      entrypoint: collision.file, outDir: destination, executionTarget: 'local' })))).rejects.toThrow('REACTIVE_RUNTIME_BATCH_OUTPUT_COLLISION'); }
    finally { await collisionOwner.close(); }
    await expect(readdir(destination)).rejects.toMatchObject({ code: 'ENOENT' });
  } finally { await collision.close(); }
});

it('allows repeated edits to its one bound query but refuses another target before silently reverting an earlier edited body', async () => {
  const f = await localDevQueryBodyFixture({ captureSibling: true });
  const owner = createLocalDevReactiveBuildOwner({ graph: f.graph, applicationEntrypoint: f.file });
  const outDir = join(f.root, 'reactive'), sibling = f.siblingCapture;
  const emit = () => emitGeneratedApplicationReactive({ graph: f.graph, entrypoint: f.file, outDir, executionTarget: 'local' });
  const generated = async () => (await Promise.all((await readdir(outDir, { recursive: true }))
    .filter(path => path.endsWith('.generated.ts')).map(path => readFile(join(outDir, path), 'utf8')))).join('\n');
  try {
    if (!sibling) throw new Error('NEUTRAL_SIBLING_CAPTURE');
    await writeFile(f.file, f.source); expect(await owner.run(emit)).toHaveLength(1);
    await writeFile(f.file, f.source.replace('+ 1', '+ 2'));
    await owner.run(() => withPreparedLocalDevQueryBody(f.prepared, emit));
    expect(await generated()).toContain('input.value + 2');
    const tracker = createLocalDevModuleBodyTracker({ sourceName: f.file, source: f.source, callbacks: [f.candidate.position] });
    if (tracker.kind !== 'captured') throw new Error('NEUTRAL_TRACKER');
    const third = f.source.replace('+ 1', '+ 3'); await writeFile(f.file, third);
    const candidate = tracker.inspect(third); if (candidate.kind !== 'body-candidate') throw new Error('NEUTRAL_BODY');
    const prepared = prepareLocalDevQueryBodyCandidate(f.graph, f.node.id, candidate);
    if (prepared.kind !== 'query-body-candidate') throw new Error('NEUTRAL_PREPARATION');
    await owner.run(() => withPreparedLocalDevQueryBody(prepared, emit));
    const before = await generated(); expect(before).toContain('input.value + 3'); expect(before).toContain('ok: true');
    const otherTracker = createLocalDevModuleBodyTracker({ sourceName: sibling.file, source: sibling.source, callbacks: [sibling.position] });
    if (otherTracker.kind !== 'captured') throw new Error('NEUTRAL_OTHER_TRACKER');
    const otherSource = sibling.source.replace('true', 'false'); await writeFile(sibling.file, otherSource);
    const otherCandidate = otherTracker.inspect(otherSource); if (otherCandidate.kind !== 'body-candidate') throw new Error('NEUTRAL_OTHER_BODY');
    const otherPrepared = prepareLocalDevQueryBodyCandidate(f.graph, f.other.id, otherCandidate);
    if (otherPrepared.kind !== 'query-body-candidate') throw new Error('NEUTRAL_OTHER_PREPARATION');
    const refusal = await owner.run(() => withPreparedLocalDevQueryBody(otherPrepared, emit)).then(() => undefined, cause => cause);
    // Both bodies share this one physical artifact. Without the target gate,
    // rebuilding B from the baseline graph writes A's old '+ 1' source.
    expect(await generated()).toBe(before);
    expect(refusal).toBeInstanceOf(Error); expect(refusal.message).toContain('check=body-target');
    expect(owner.observation()).toMatchObject({ contexts: 1, builds: 3, rebuilds: 2, bodyTargetBound: true });
    expect(JSON.stringify(owner.observation())).not.toContain(f.node.id);
    await expect(owner.run(emit)).rejects.toThrow('check=body-baseline');
  } finally { await owner.close(); await f.close(); }
});


it('stages exactly the changed query copies without rebuilding a baseline', async () => {
  const f = await localDevQueryBodyFixture({ splitSiblings: true, duplicatePublication: true });
  const owner = createLocalDevReactiveBuildOwner({ graph: f.graph, applicationEntrypoint: f.file });
  const emit = () => emitGeneratedApplicationReactive({ graph: f.graph, entrypoint: f.file, outDir: join(f.root, 'reactive'), executionTarget: 'local' });
  try {
    const changed = await owner.run(() => withPreparedLocalDevQueryBody(f.prepared, emit));
    expect(changed).toHaveLength(2);
    expect(owner.observation()).toMatchObject({ builds: 2, contexts: 2, rebuilds: 0 });
    const result = await owner.run(async () => composeLocalDevQueryArtifacts(f.graph, changed));
    expect(result.artifacts).toEqual(changed);
    expect(result.changedArtifactCount).toBe(2);
    expect(() => composeLocalDevQueryArtifacts(f.graph, changed)).toThrow('check=output-owner');
    await expect(owner.run(async () => composeLocalDevQueryArtifacts(f.graph, [...changed]))).rejects.toThrow('check=output');
    const selected = changed[0]; if (!selected) throw new Error('NEUTRAL_CHANGED');
    Object.assign(selected, { digest: 'sha256:' + 'e'.repeat(64) });
    await expect(owner.run(async () => composeLocalDevQueryArtifacts(f.graph, changed))).rejects.toThrow('check=output-changed');
  } finally { await owner.close(); await f.close(); }
});

it('does not complete a produced subset until edited-module postchecks succeed, and never accepts cold or another owner outputs', async () => {
  const f = await localDevQueryBodyFixture({ splitSiblings: true });
  const owner = createLocalDevReactiveBuildOwner({ graph: f.graph, applicationEntrypoint: f.file });
  const foreign = createLocalDevReactiveBuildOwner({ graph: f.graph, applicationEntrypoint: f.file });
  const emit = (directory: string) => emitGeneratedApplicationReactive({ graph: f.graph, entrypoint: f.file, outDir: join(f.root, directory), executionTarget: 'local' });
  try {
    const cold = await emit('cold');
    let failed: typeof cold | undefined;
    await expect(owner.run(() => withPreparedLocalDevQueryBody(f.prepared, async () => {
      const produced = await emit('reactive'); failed = produced;
      expect(() => composeLocalDevQueryArtifacts(f.graph, produced)).toThrow('check=output-incomplete');
      await writeFile(f.file, f.source.replace('+ 1', '+ 3'));
    }))).rejects.toThrow('check=file-digest');
    if (!failed) throw new Error('NEUTRAL_FAILED_OUTPUT');
    const incomplete = failed;
    await expect(owner.run(async () => composeLocalDevQueryArtifacts(f.graph, incomplete))).rejects.toThrow('check=output-incomplete');
    await writeFile(f.file, f.source.replace('+ 1', '+ 2'));
    const changed = await owner.run(() => withPreparedLocalDevQueryBody(f.prepared, () => emit('reactive')));
    const foreignChanged = await foreign.run(() => withPreparedLocalDevQueryBody(f.prepared, () => emit('foreign')));
    await expect(owner.run(async () => composeLocalDevQueryArtifacts(f.graph, foreignChanged))).rejects.toThrow('check=output-owner');
    await expect(owner.run(async () => composeLocalDevQueryArtifacts(f.graph, cold))).rejects.toThrow('check=output');
    await expect(owner.run(async () => composeLocalDevQueryArtifacts({ ...f.graph }, changed))).rejects.toThrow('check=generation');
    const result = await owner.run(async () => composeLocalDevQueryArtifacts(f.graph, changed));
    expect(result.artifacts).toEqual(changed);
  } finally { await Promise.all([owner.close(), foreign.close()]); await f.close(); }
});


it('invalidates an earlier successful staging subset BEFORE a later rebuild fails, then admits only the corrected latest subset', async () => {
  const f = await localDevQueryBodyFixture({ splitSiblings: true });
  const owner = createLocalDevReactiveBuildOwner({ graph: f.graph, applicationEntrypoint: f.file });
  const emit = () => emitGeneratedApplicationReactive({ graph: f.graph, entrypoint: f.file, outDir: join(f.root, 'reactive'), executionTarget: 'local' });
  try {
    const baseline = await owner.run(emit);
    const first = await owner.run(() => withPreparedLocalDevQueryBody(f.prepared, emit));
    expect((await owner.run(async () => composeLocalDevQueryArtifacts(f.graph, first))).artifacts).toHaveLength(1);
    const tracker = createLocalDevModuleBodyTracker({ sourceName: f.file, source: f.source, callbacks: [f.candidate.position] });
    if (tracker.kind !== 'captured') throw new Error('NEUTRAL_TRACKER');
    const source = f.source.replace('+ 1', '+ 3'); await writeFile(f.file, source);
    const candidate = tracker.inspect(source); if (candidate.kind !== 'body-candidate') throw new Error('NEUTRAL_BODY');
    const prepared = prepareLocalDevQueryBodyCandidate(f.graph, f.node.id, candidate);
    if (prepared.kind !== 'query-body-candidate') throw new Error('NEUTRAL_PREPARATION');
    calls.failBuild = true;
    await expect(owner.run(() => withPreparedLocalDevQueryBody(prepared, emit))).rejects.toThrow('NEUTRAL_BUILD_FAILURE');
    calls.failBuild = false;
    await expect(owner.run(async () => composeLocalDevQueryArtifacts(f.graph, first))).rejects.toThrow('check=output-stale');
    const latest = await owner.run(() => withPreparedLocalDevQueryBody(prepared, emit));
    const joined = await owner.run(async () => composeLocalDevQueryArtifacts(f.graph, latest));
    expect(joined.artifacts).toHaveLength(1);
    await expect(owner.run(async () => composeLocalDevQueryArtifacts(f.graph, first))).rejects.toThrow('check=output-stale');
  } finally { calls.failBuild = false; await owner.close(); await f.close(); }
});

it('permits only one actual producer per body preparation so a completion cannot cover overlapping emission attempts', async () => {
  const f = await localDevQueryBodyFixture({ splitSiblings: true });
  const owner = createLocalDevReactiveBuildOwner({ graph: f.graph, applicationEntrypoint: f.file });
  const emit = () => emitGeneratedApplicationReactive({ graph: f.graph, entrypoint: f.file, outDir: join(f.root, 'reactive'), executionTarget: 'local' });
  try {
    const subset = await owner.run(() => withPreparedLocalDevQueryBody(f.prepared, async () => {
      const accepted = emit();
      await expect(emit()).rejects.toThrow('check=production');
      return accepted;
    }));
    const joined = await owner.run(async () => composeLocalDevQueryArtifacts(f.graph, subset));
    expect(joined.artifacts).toHaveLength(1);
    expect(calls).toMatchObject({ created: 1, rebuilt: 1 });
  } finally { await owner.close(); await f.close(); }
});


const publicationPolicy = { maximumPlacements: 8, maximumStoredBytes: 64 * 1024 * 1024, maximumOutputBytes: 16 * 1024 * 1024, maximumOutputs: 32 };
async function publicationFixture(duplicatePublication = false, policy = publicationPolicy) {
  const f = await localDevQueryBodyFixture({ splitSiblings: true, duplicatePublication });
  const owner = createLocalDevReactiveBuildOwner({ graph: f.graph, applicationEntrypoint: f.file });
  const emit = () => emitGeneratedApplicationReactive({ graph: f.graph, entrypoint: f.file, outDir: localDevQueryStageDirectory(f.root), executionTarget: 'local' });
  const baseline = await owner.run(emit), changed = await owner.run(() => withPreparedLocalDevQueryBody(f.prepared, emit));
  const candidate = await owner.run(async () => composeLocalDevQueryArtifacts(f.graph, changed));
  const storage = await createLocalDevQueryPublicationOwner(f.root, policy);
  const plan = createLocalDevQueryStagePlan(f.graph, f.node.id, f.root);
  const request = stageRequest(`sha256:${'c'.repeat(64)}`);
  return { ...f, sourceCandidate: f.candidate, owner, emit, baseline, changed, candidate, storage,
    publishFrame: (frame: LocalDevQueryStageFrame) => storage.publishStaged(plan, request, frame),
    stage: () => owner.run(() => withLocalDevReactiveWriterQuiescence(async () => localDevQueryStagedFrame(plan, request, candidate))),
    publish: (composition = candidate) => owner.run(() => withLocalDevReactiveWriterQuiescence(() =>
      storage.publishStaged(plan, request, localDevQueryStagedFrame(plan, request, composition)))),
    close: async () => { try { await Promise.allSettled([storage.close(), owner.close()]); } finally { await f.close(); } } };
}

it('publishes every changed real-producer query context with the actual atomic publisher and real pins, leaving siblings at their original staging paths', async () => {
  const f = await publicationFixture(true);
  try {
    const expected = await Promise.all(f.changed.map(async artifact => ({ nodeId: artifact.nodeId, bytes: await readFile(artifact.sourcePath) })));
    const sibling = f.baseline.find(artifact => !f.prepared.artifactNodeIds.includes(artifact.nodeId));
    if (!sibling) throw new Error('NEUTRAL_SIBLING');
    const siblingBytes = await readFile(sibling.sourcePath), siblingStat = await lstat(sibling.sourcePath, { bigint: true });
    const published = await f.publish(); expect(published.kind).toBe('query-output-publication-candidate');
    expect(published.placements).toHaveLength(2); expect(published).not.toHaveProperty('authority'); expect(published).not.toHaveProperty('workloads');
    for (const { nodeId, placement } of published.placements) {
      expect(await readFile(placement.entrypoint)).toEqual(expected.find(row => row.nodeId === nodeId)?.bytes);
      expect(placement.entrypoint).not.toBe(f.changed.find(artifact => artifact.nodeId === nodeId)?.sourcePath);
    }
    await published.assertCurrent(); expect(f.storage.observation()).toMatchObject({ completedPublications: 1, activePins: 2 });
    expect(f.candidate.artifacts.some(artifact => artifact.nodeId === sibling.nodeId)).toBe(false);
    expect(await readFile(sibling.sourcePath)).toEqual(siblingBytes);
    const after = await lstat(sibling.sourcePath, { bigint: true });
    expect([after.ino, after.mtimeNs, after.ctimeNs]).toEqual([siblingStat.ino, siblingStat.mtimeNs, siblingStat.ctimeNs]);
    const staged = f.changed[0]; if (!staged) throw new Error('NEUTRAL_STAGED');
    await writeFile(staged.sourcePath, 'NEUTRAL_CHANGED_STAGING');
    await published.assertCurrent();
    expect(await readFile(published.placements[0]?.placement.entrypoint ?? '')).toEqual(expected[0]?.bytes);
    await expect(f.publish()).rejects.toThrow('check=source');
    expect(f.storage.observation()).toMatchObject({ completedPublications: 1, activePins: 2 });
    published.release(); expect(f.storage.observation().activePins).toBe(0);
    await expect(published.assertCurrent()).rejects.toThrow('check=released');
  } finally { await f.close(); }
});

it('pins the same verified staging content without copying it again', async () => {
  const f = await publicationFixture();
  try {
    const first = await f.publish();
    const prior = first.placements[0];
    if (!prior) throw new Error('NEUTRAL_PLACEMENT');
    let copies = 0;
    calls.afterSnapshotRead = async bytes => {
      // A stored pointer is still read and authenticated. This first read
      // must be the pointer rather than a staging-member Buffer.
      expect(JSON.parse(bytes.toString('utf8'))).toHaveProperty('directory');
      copies++;
    };
    const second = await f.publish();
    expect(copies).toBe(1);
    expect(second.placements[0]?.placement).toBe(prior.placement);
    first.release();
    await second.assertCurrent();
    await writeFile(prior.placement.entrypoint, 'NEUTRAL_TAMPER');
    await expect(f.publish()).rejects.toThrow('check=storage');
  } finally { await f.close(); }
});

it('rejects copied/stale compositions and preserves local failure causes with a closed message', async () => {
  const f = await publicationFixture();
  try {
    await expect(f.publish({ ...f.candidate })).rejects.toThrow('check=output');
    expect(f.storage.observation().completedPublications).toBe(0);
    expect(await readdir(join(f.root, 'dev-query-publications'))).toEqual(['.publisher-lock']);
    const selected = f.changed[0]; if (!selected) throw new Error('NEUTRAL_SELECTED');
    const readFailure = Error('NEUTRAL_DESCRIPTOR_READ_FAILED');
    calls.afterSnapshotRead = () => { throw readFailure; };
    const error = await f.publish().then(() => undefined, cause => cause);
    expect(error).toBeInstanceOf(Error); expect(error.message).toBe('LOCAL_DEV_QUERY_PUBLICATION_CHECKPOINT_REQUIRED check=source');
    expect(error.cause).toBe(readFailure); expect(String(error)).not.toContain(f.root);
    expect(JSON.stringify(error)).not.toContain(f.root);
    expect(f.storage.observation()).toMatchObject({ completedPublications: 0, activePins: 0 });
  } finally { await f.close(); }
});

it('refuses a deterministic staged-byte change during real descriptor copying before any object is published', async () => {
  const f = await publicationFixture();
  try {
    const selected = f.changed[0]; if (!selected) throw new Error('NEUTRAL_SELECTED');
    calls.afterSnapshotRead = async () => { await writeFile(selected.sourcePath, 'NEUTRAL_TORN_SOURCE'); };
    await expect(f.publish()).rejects.toThrow('check=source');
    expect(calls.afterSnapshotRead).toBeUndefined();
    expect(await readdir(join(f.root, 'dev-query-publications'))).toEqual(['.publisher-lock']);
    expect(f.storage.observation()).toMatchObject({ completedPublications: 0, activePins: 0 });
  } finally { await f.close(); }
});

it('snapshots the private publication policy before awaiting and rejects accessors/extra keys without opening storage', async () => {
  const f = await localDevQueryBodyFixture(); let reads = 0;
  try {
    await expect(createLocalDevQueryPublicationOwner(f.root, { ...publicationPolicy, get maximumOutputs() { reads++; return 32; } })).rejects.toThrow('check=policy');
    expect(reads).toBe(0);
    const extra = { ...publicationPolicy, extra: true };
    await expect(createLocalDevQueryPublicationOwner(f.root, extra)).rejects.toThrow('check=policy');
    await expect(readdir(join(f.root, 'dev-query-publications'))).rejects.toMatchObject({ code: 'ENOENT' });
    const supplied = { ...publicationPolicy }, opening = createLocalDevQueryPublicationOwner(f.root, supplied); supplied.maximumOutputs = 0;
    const storage = await opening; await storage.close();
    expect(storage.observation().state).toBe('closed');
  } finally { await f.close(); }
});


it('keeps earlier immutable publication pins valid across a corrected next body and releases shared owner records independently', async () => {
  calls.includeGeneratedCallbacks = true;
  const f = await publicationFixture();
  try {
    const first = await f.publish(), firstPlacement = first.placements[0]?.placement;
    if (!firstPlacement) throw new Error('NEUTRAL_FIRST_PLACEMENT');
    const firstProgram = join(dirname(firstPlacement.entrypoint), localQueryMemberOutput);
    const firstSources = await readFile(firstProgram, 'utf8');
    expect(firstSources).toContain('input.value + 2');
    const tracker = createLocalDevModuleBodyTracker({ sourceName: f.file, source: f.source, callbacks: [f.sourceCandidate.position] });
    if (tracker.kind !== 'captured') throw new Error('NEUTRAL_TRACKER');
    const source = f.source.replace('+ 1', '+ 3'); await writeFile(f.file, source);
    const next = tracker.inspect(source); if (next.kind !== 'body-candidate') throw new Error('NEUTRAL_BODY');
    const prepared = prepareLocalDevQueryBodyCandidate(f.graph, f.node.id, next);
    if (prepared.kind !== 'query-body-candidate') throw new Error('NEUTRAL_PREPARATION');
    const changed = await f.owner.run(() => withPreparedLocalDevQueryBody(prepared, f.emit));
    const nextComposition = await f.owner.run(async () => composeLocalDevQueryArtifacts(f.graph, changed));
    const second = await f.publish(nextComposition);
    const secondPlacement = second.placements[0]?.placement; if (!secondPlacement) throw new Error('NEUTRAL_SECOND_PLACEMENT');
    expect(secondPlacement.digest).not.toBe(firstPlacement.digest);
    await first.assertCurrent(); await second.assertCurrent();
    const secondSources = await readFile(join(dirname(secondPlacement.entrypoint), localQueryMemberOutput), 'utf8');
    expect(secondSources).toContain('input.value + 3');
    expect(await readFile(firstProgram, 'utf8')).toBe(firstSources);
    expect(f.storage.observation()).toMatchObject({ completedPublications: 2, activePins: 2 });
    first.release(); first.release(); expect(f.storage.observation().activePins).toBe(1);
    await expect(first.assertCurrent()).rejects.toThrow('check=released'); await second.assertCurrent();
  } finally { await f.close(); }
});

it('joins an accepted actual file-copy operation on close, rejects new work and keeps published bytes after pins close', async () => {
  const f = await publicationFixture(); let resume: () => void = () => {}, entered: () => void = () => {};
  const blocked = new Promise<void>(resolve => { resume = resolve; }), started = new Promise<void>(resolve => { entered = resolve; });
  try {
    const frame = await f.stage();
    calls.afterSnapshotRead = async () => { entered(); await blocked; };
    const pending = f.publishFrame(frame); const outcome = pending.catch(cause => cause); await started;
    let joined = false; const closing = f.storage.close(); expect(f.storage.close()).toBe(closing);
    const completion = closing.then(() => { joined = true; });
    await new Promise<void>(resolve => setImmediate(resolve)); expect(joined).toBe(false);
    expect(f.storage.observation().state).toBe('closing');
    await expect(f.publishFrame(frame)).rejects.toThrow('check=closed');
    resume(); const result = await outcome; expect(result).not.toBeInstanceOf(Error);
    const published = await pending; await completion;
    expect(f.storage.observation()).toMatchObject({ state: 'closed', completedPublications: 1, activePins: 0 });
    await expect(published.assertCurrent()).rejects.toThrow('check=closed');
    const placement = published.placements[0]?.placement; if (!placement) throw new Error('NEUTRAL_PLACEMENT');
    expect((await readFile(placement.entrypoint)).length).toBeGreaterThan(0);
    expect(await readdir(join(f.root, 'dev-query-publications'))).not.toContain('.publisher-lock');
  } finally { resume(); await f.close(); }
});

it('refuses a selected file table beyond the publisher limit before atomic publication', async () => {
  const f = await publicationFixture(false, { ...publicationPolicy, maximumOutputs: 2 });
  try {
    await expect(f.publish()).rejects.toThrow('check=capacity');
    expect(await readdir(join(f.root, 'dev-query-publications'))).toEqual(['.publisher-lock']);
    expect(f.storage.observation()).toMatchObject({ completedPublications: 0, activePins: 0 });
  } finally { await f.close(); }
});

it('keeps tampered publication/foreign lock outcomes closed and refuses to claim storage closed or unlink the replacement', async () => {
  const f = await publicationFixture();
  try {
    const published = await f.publish(), placement = published.placements[0]?.placement; if (!placement) throw new Error('NEUTRAL_PLACEMENT');
    await writeFile(placement.entrypoint, 'NEUTRAL_TAMPERED');
    const failed = await published.assertCurrent().then(() => undefined, cause => cause);
    expect(failed).toBeInstanceOf(Error); expect(failed.message).toBe('LOCAL_DEV_QUERY_PUBLICATION_CHECKPOINT_REQUIRED check=storage');
    expect(failed.cause).toBeUndefined(); expect(String(failed)).not.toContain(f.root);
    const lock = join(f.root, 'dev-query-publications', '.publisher-lock');
    await rm(lock); await writeFile(lock, 'NEUTRAL_FOREIGN_LOCK', { mode: 0o600 });
    const closing = f.storage.close(); expect(f.storage.close()).toBe(closing);
    await expect(closing).rejects.toThrow(/^LOCAL_DEV_QUERY_PUBLICATION_CHECKPOINT_REQUIRED check=storage$/u);
    expect(f.storage.observation().state).toBe('closing');
    expect(await readFile(lock, 'utf8')).toBe('NEUTRAL_FOREIGN_LOCK');
  } finally { await f.close(); }
});


it('deduplicates equal published bytes while keeping two independently releasable real pins', async () => {
  const f = await publicationFixture();
  try {
    const first = await f.publish(), second = await f.publish();
    expect(first.placements[0]?.placement.entrypoint).toBe(second.placements[0]?.placement.entrypoint);
    expect(f.storage.observation()).toMatchObject({ completedPublications: 2, activePins: 2 });
    first.release(); expect(f.storage.observation().activePins).toBe(1);
    await expect(first.assertCurrent()).rejects.toThrow('check=released'); await second.assertCurrent();
    second.release(); expect(f.storage.observation().activePins).toBe(0);
  } finally { await f.close(); }
});


it('leaves a late unselected context member outside the published execution files', async () => {
  const f = await publicationFixture();
  try {
    const selected = f.changed[0]; if (!selected) throw new Error('NEUTRAL_SELECTED');
    calls.afterSnapshotRead = () => writeFile(join(selected.container.contextPath, 'late-asset'), 'NEUTRAL_LATE_ASSET', { mode: 0o600 });
    const published = await f.publish();
    expect(calls.afterSnapshotRead).toBeUndefined();
    expect(published.placements[0]?.files.files.map(file => file.path)).not.toContain('late-asset');
    await published.assertCurrent();
  } finally { await f.close(); }
});

it('independently hashes the buffer returned from the maintained descriptor reader before publication', async () => {
  const f = await publicationFixture();
  try {
    // Labelled reader-result fault: the actual owned descriptor read still runs;
    // mutate only the returned copy, not the file, so a later directory hash
    // alone cannot detect this corrupted publication input.
    calls.afterSnapshotRead = async bytes => { bytes.fill(63); };
    await expect(f.publish()).rejects.toThrow('check=source');
    expect(calls.afterSnapshotRead).toBeUndefined();
    expect(await readdir(join(f.root, 'dev-query-publications'))).toEqual(['.publisher-lock']);
    expect(f.storage.observation()).toMatchObject({ completedPublications: 0, activePins: 0 });
  } finally { await f.close(); }
});


it('holds the REAL producer writer quiescent throughout actual publication, before any source write', async () => {
  const f = await publicationFixture();
  try {
    const before = await Promise.all(f.changed.map(async artifact => ({ path: artifact.sourcePath, bytes: await readFile(artifact.sourcePath) })));
    let checked = false;
    calls.afterSnapshotRead = async () => {
      await expect(f.emit()).rejects.toThrow('check=writer-quiescent');
      await expect(buildReactive({ entryPoints: [f.file], outfile: join(f.root, 'forbidden.mjs'), metafile: true }, f.graph, f.file, true)).rejects.toThrow('check=writer-quiescent');
      checked = true;
    };
    const publishing = f.publish();
    await expect(publishing).resolves.toMatchObject({ kind: 'query-output-publication-candidate' });
    const published = await publishing;
    expect(checked).toBe(true); expect(calls.afterSnapshotRead).toBeUndefined();
    for (const { path, bytes } of before) expect(await readFile(path)).toEqual(bytes);
    await published.assertCurrent();
  } finally { await f.close(); }
});

it('joins already accepted builds before entering the quiescent reader and joins that reader on owner close', async () => {
  const f = await fixture();
  let releaseBuild: () => void = () => {}, releaseReader: () => void = () => {};
  const heldBuild = new Promise<void>(resolve => { releaseBuild = resolve; });
  const heldReader = new Promise<void>(resolve => { releaseReader = resolve; });
  let reading = false;
  calls.release = () => heldBuild;
  try {
    const pending = f.owner.run(async () => {
      const build = buildReactive(f.options, f.graph, f.entrypoint, true);
      await withLocalDevReactiveWriterQuiescence(async () => {
        reading = true; expect(calls.active).toBe(0);
        await expect(buildReactive(f.options, f.graph, f.entrypoint, true)).rejects.toThrow('check=writer-quiescent');
        await expect(withLocalDevReactiveWriterQuiescence(async () => {})).rejects.toThrow('check=writer-quiescent');
        await heldReader;
      });
      await build;
    });
    await vi.waitFor(() => expect(calls.rebuilt).toBe(1)); expect(reading).toBe(false);
    const closing = f.owner.close(); releaseBuild();
    await vi.waitFor(() => expect(reading).toBe(true));
    expect(f.owner.observation().state).toBe('closing'); expect(calls.disposed).toBe(0);
    releaseReader(); await Promise.all([pending, closing]); expect(calls.disposed).toBe(1);
  } finally { releaseBuild(); releaseReader(); await f.close(); }
});

it('refuses a failed producer build or escaped/absent preparation rather than issuing a quiescent reader', async () => {
  const f = await fixture();
  let escaped: (() => Promise<void>) | undefined;
  try {
    await expect(withLocalDevReactiveWriterQuiescence(async () => {})).rejects.toThrow('check=owner');
    await f.owner.run(async () => {
      calls.failBuild = true;
      await expect(buildReactive(f.options, f.graph, f.entrypoint, true)).rejects.toThrow('NEUTRAL_BUILD_FAILURE');
      let read = false;
      await expect(withLocalDevReactiveWriterQuiescence(async () => { read = true; })).rejects.toThrow('check=writer-failed');
      expect(read).toBe(false);
    });
    calls.failBuild = false;
    await f.owner.run(async () => {
      escaped = () => withLocalDevReactiveWriterQuiescence(async () => {});
      // static-import-exception: loaded inside this test's isolated scope.
      const { AsyncResource } = await import('node:async_hooks'); escaped = AsyncResource.bind(escaped);
    });
    await expect(escaped?.()).rejects.toThrow('check=scope-closed');
  } finally { calls.failBuild = false; await f.close(); }
});


const advanceQueryRequest = (frame: LocalDevQueryPublicationFrame) => ({ apiVersion: frame.apiVersion, nonce: frame.nonce,
  binding: frame.binding, revision: frame.revision, outputDigest: frame.outputDigest, kind: 'advance' });
async function requestFixture(onPublication: (frame: LocalDevQueryPublicationFrame) => Promise<unknown> = async frame => advanceQueryRequest(frame)) {
  const f = await localDevQueryBodyFixture({ splitSiblings: true });
  const identity: LocalDevQuerySession = { apiVersion: localDevQueryRequestVersion, nonce: 'a'.repeat(64), binding: `sha256:${'b'.repeat(64)}` };
  const parent = await createLocalDevQueryParent({ graph: f.graph, privateRoot: f.root, queryNodeId: f.node.id,
    session: identity, publicationPolicy, onPublication });
  const producer = createLocalDevQueryProducer({ graph: f.graph, applicationEntrypoint: f.file, privateRoot: f.root,
    modulePath: f.file, baselineSource: f.source, queryNodeId: f.node.id, session: identity, onStaged: parent.staged });
  await producer.initialize();
  let closing: Promise<void> | undefined;
  const session = {
    session: identity,
    observation() {
      const observed = parent.observation();
      return { ...observed, state: closing && observed.state !== 'closed' ? 'closing' : observed.state,
        waitingForAdvance: producer.observation().waitingForAdvance };
    },
    request(value: unknown) {
      if (closing) return Promise.reject(localDevQueryRequestFailure('closed'));
      return parent.request(value, request => producer.request(request));
    },
    close() {
      // biome-ignore lint/suspicious/noAssignInExpressions: memoizes the shared value on first use.
      return closing ??= (async () => {
        await parent.join();
        await producer.close().catch(() => { throw localDevQueryRequestFailure('close-incomplete'); });
        await parent.close();
      })();
    },
  };
  return { ...f, session, request: (revision: number, source: string) => session.request(localDevQueryBodyRequest(session.session, revision, source)),
    close: async () => { await session.close(); await f.close(); } };
}

it('connects round-tripped revision requests to the real producer and atomic publication without re-evaluating the graph or exposing source in replies', async () => {
  const frames: LocalDevQueryPublicationFrame[] = [];
  calls.includeGeneratedCallbacks = true;
  const f = await requestFixture(async frame => { frames.push(frame); return JSON.parse(JSON.stringify(advanceQueryRequest(frame))); });
  try {
    const graph = JSON.stringify(f.graph), firstSource = f.source.replace('+ 1', '+ 2');
    const first = await f.session.request(JSON.parse(JSON.stringify(localDevQueryBodyRequest(f.session.session, 1, firstSource))));
    expect(first.kind).toBe('query-request-byte-publication-candidate'); expect(first).not.toHaveProperty('authority');
    expect(first.publication.placements).toHaveLength(1);
    const firstPlacement = first.publication.placements[0];
    if (!firstPlacement?.executionFiles) throw new Error('NEUTRAL_MEMBER_PUBLICATION_REQUIRED');
    const module = firstPlacement.executionFiles.files.find(file => file.kind === 'module' && file.path.endsWith('/' + localQueryMemberOutput));
    if (!module) throw new Error('NEUTRAL_MEMBER_MODULE_REQUIRED');
    const firstProgram = join(firstPlacement.placement.directory, module.path);
    expect(await readFile(firstProgram, 'utf8')).toContain('input.value + 2');
    const nextSource = f.source.replace('+ 1', '+ 3'); await writeFile(f.file, nextSource);
    const second = await f.request(2, nextSource);
    expect(await readFile(firstProgram, 'utf8')).toContain('input.value + 2');
    expect(await readFile(join(second.publication.placements[0]?.placement.directory ?? '', module.path), 'utf8')).toContain('input.value + 3');
    await first.publication.assertCurrent(); await second.publication.assertCurrent();
    expect(first.frame.outputDigest).not.toBe(second.frame.outputDigest);
    expect(frames.map(frame => [frame.revision, frame.changedArtifactCount])).toEqual([[1, 1], [2, 1]]);
    expect(JSON.stringify(frames)).not.toContain(f.root); expect(JSON.stringify(frames)).not.toContain(f.source);
    expect(JSON.stringify(f.graph)).toBe(graph);
    expect(calls).toMatchObject({ created: 1, rebuilt: 2, cold: 0 });
    expect(f.session.observation()).toEqual({ state: 'open', revision: 2, completed: 2, waitingForAdvance: false, busy: false, maximumRequests: 1024 });
  } finally { await f.close(); }
});

it('rejects wrong-session, stale/future revisions, accessor and malformed request data before any changed producer runs', async () => {
  const f = await requestFixture();
  try {
    const request = localDevQueryBodyRequest(f.session.session, 1, f.source.replace('+ 1', '+ 2'));
    let getterReads = 0;
    for (const invalid of [{ ...request, nonce: '0'.repeat(64) }, { ...request, binding: `sha256:${'f'.repeat(64)}` },
      { ...request, revision: 0 }, { ...request, revision: 1025 }, { ...request, revision: 1.5 }, { ...request, revision: 2 },
      { ...request, sourceDigest: `sha256:${'0'.repeat(64)}` }, { ...request, source: 'x'.repeat(4 * 1024 * 1024 + 1) },
      { ...request, extra: true }, { ...request, get source() { getterReads++; return request.source; } },
      new Proxy(request, { ownKeys() { getterReads++; throw new Error('NEUTRAL_PROXY'); } })]) {
      await expect(f.session.request(invalid)).rejects.toThrow('LOCAL_DEV_QUERY_REQUEST_CHECKPOINT_REQUIRED');
    }
    expect(getterReads).toBe(0); expect(calls.rebuilt).toBe(0); expect(f.session.observation().revision).toBe(0);
    await f.session.request(request);
    await expect(f.session.request(request)).rejects.toThrow('check=revision'); expect(calls.rebuilt).toBe(1);
  } finally { await f.close(); }
});

it('holds publication and the producer scope until the exact advance, refuses overlap and joins close without dropping pins early', async () => {
  let release: () => void = () => {}, observed = false;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  const f = await requestFixture(async frame => { observed = true; await waiting; return advanceQueryRequest(frame); });
  try {
    const request = localDevQueryBodyRequest(f.session.session, 1, f.source.replace('+ 1', '+ 2'));
    const pending = f.session.request(request);
    await vi.waitFor(() => expect(observed).toBe(true));
    expect(f.session.observation()).toMatchObject({ busy: true, completed: 0, waitingForAdvance: true });
    await expect(f.session.request({ ...request, revision: 2 })).rejects.toThrow('check=busy');
    const closing = f.session.close(); expect(f.session.close()).toBe(closing);
    await expect(f.session.request({ ...request, revision: 2 })).rejects.toThrow('check=closed');
    await Promise.resolve(); expect(calls.disposed).toBe(0);
    release(); const result = await pending; await closing;
    expect(f.session.observation()).toMatchObject({ state: 'closed', completed: 1, waitingForAdvance: false, busy: false });
    expect(calls.disposed).toBe(1);
    await expect(result.publication.assertCurrent()).rejects.toThrow('check=closed');
    expect(await readdir(join(f.root, 'dev-query-publications'))).not.toContain('.publisher-lock');
  } finally { release(); await f.close(); }
});

it('poisons a session on wrong acknowledgement revision, nonce, binding or byte digest instead of allowing a later writer', async () => {
  for (const field of ['revision', 'nonce', 'binding', 'outputDigest', 'kind', 'extra', 'accessor']) {
    let getterReads = 0;
    const f = await requestFixture(async frame => {
      const ack = advanceQueryRequest(frame);
      if (field === 'accessor') return { ...ack, get kind() { getterReads++; return 'advance'; } };
      return { ...ack, [field]: field === 'revision' ? frame.revision + 1 : 'NEUTRAL_BAD_ACK' };
    });
    try {
      await expect(f.request(1, f.source.replace('+ 1', '+ 2'))).rejects.toThrow('check=acknowledgement');
      expect(getterReads).toBe(0); expect(f.session.observation()).toMatchObject({ state: 'checkpoint-required', completed: 0 });
      await expect(f.request(2, f.source.replace('+ 1', '+ 2'))).rejects.toThrow('check=closed');
      expect(calls.rebuilt).toBeGreaterThan(0);
    } finally { await f.close(); }
  }
});

it('keeps callback failures and stale module bytes value-free and refuses automatic retry after an uncertain request', async () => {
  const f = await requestFixture(async () => { throw new Error('NEUTRAL_PRIVATE_VALUE /neutral/private/path'); });
  try {
    const failed = f.request(1, f.source.replace('+ 1', '+ 2'));
    await expect(failed).rejects.toThrow('check=exchange');
    await failed.catch(cause => { expect(Object.keys(cause)).toEqual([]); expect(Object.getOwnPropertyDescriptor(cause, 'cause')?.enumerable).toBe(false); expect(cause.message).not.toContain('NEUTRAL_PRIVATE_VALUE'); });
    await expect(f.request(2, f.source.replace('+ 1', '+ 2'))).rejects.toThrow('check=closed');
  } finally { await f.close(); }
  let frames = 0;
  const stale = await requestFixture(async frame => { frames++; return advanceQueryRequest(frame); });
  try {
    await writeFile(stale.file, stale.source.replace('+ 1', '+ 9'));
    await expect(stale.request(1, stale.source.replace('+ 1', '+ 2'))).rejects.toThrow('check=file-digest');
    expect(frames).toBe(0); expect(stale.session.observation()).toMatchObject({ completed: 0, state: 'checkpoint-required' });
  } finally { await stale.close(); }
});


it('reproves authored bytes and selected graph after the publication acknowledgement before completing a request', async () => {
  let mutate: () => Promise<void> = async () => {};
  const source = await requestFixture(async frame => { await mutate(); return advanceQueryRequest(frame); });
  try {
    mutate = () => writeFile(source.file, source.source.replace('+ 1', '+ 7'));
    await expect(source.request(1, source.source.replace('+ 1', '+ 2'))).rejects.toThrow('check=file-digest');
    expect(source.session.observation()).toMatchObject({ state: 'checkpoint-required', completed: 0 });
  } finally { await source.close(); }
  const graph = await requestFixture(async frame => { Object.assign(graph.graph.metadata, { name: graph.graph.metadata.name + '-changed' }); return advanceQueryRequest(frame); });
  try {
    await expect(graph.request(1, graph.source.replace('+ 1', '+ 2'))).rejects.toThrow('check=generation');
    expect(graph.session.observation()).toMatchObject({ state: 'checkpoint-required', completed: 0 });
  } finally { await graph.close(); }
});


it('reproves the actual published bytes after advance and keeps failed context disposal incomplete', async () => {
  const f = await requestFixture(async frame => {
    const root = join(f.root, 'dev-query-publications'), objects = (await readdir(root)).filter(name => name.startsWith('object-'));
    expect(objects).toHaveLength(1);
    await writeFile(join(root, objects[0] ?? '', 'runtime.mjs'), 'NEUTRAL_TAMPER', { mode: 0o600 });
    return advanceQueryRequest(frame);
  });
  try {
    await expect(f.request(1, f.source.replace('+ 1', '+ 2'))).rejects.toThrow('check=storage');
    expect(f.session.observation()).toMatchObject({ completed: 0, state: 'checkpoint-required' });
  } finally { await f.close(); }
  const incomplete = await requestFixture();
  try {
    await incomplete.request(1, incomplete.source.replace('+ 1', '+ 2'));
    calls.failDispose = true;
    await expect(incomplete.session.close()).rejects.toThrow('check=close-incomplete');
    expect(incomplete.session.observation().state).toBe('closing');
    expect(await readdir(join(incomplete.root, 'dev-query-publications'))).toContain('.publisher-lock');
  } finally {
    // The disposal failure is fully inert (no process/native service). Real
    // uncertain retirement must keep its fixtures and claim custody instead.
    calls.failDispose = false; await incomplete.close().catch(() => {});
    await rm(incomplete.root, { recursive: true, force: true });
  }
});


const stageRequest = (sourceDigest: string) => ({ nonce: 'a'.repeat(64), binding: `sha256:${'b'.repeat(64)}`, revision: 1, sourceDigest });
const resignStage = (frame: LocalDevQueryStageFrame) => {
  const { stageDigest: _ignored, ...content } = frame;
  return { ...content, stageDigest: `sha256:${createHash('sha256').update(JSON.stringify(content)).digest('hex')}` };
};

it('carries the consumed input fingerprint through the bound compiler stage', async () => {
  const f = await publicationFixture();
  try {
    const frame = await f.stage(), inputFingerprint = `sha256:${'d'.repeat(64)}`;
    const entries = frame.entries.map(entry => ({ ...entry, inputFingerprint }));
    await expect(f.publishFrame({ ...frame, entries })).rejects.toThrow('check=digest');
    const published = await f.publishFrame(resignStage({ ...frame, entries }));
    try { expect(published.placements.map(row => row.inputFingerprint)).toEqual([inputFingerprint]); }
    finally { published.release(); }
  } finally { await f.close(); }
});

it('publishes path-free child staging data using a separate parent plan and the actual shared producer paths, without transferring nominal composition', async () => {
  const f = await publicationFixture(true);
  try {
    const childPlan = createLocalDevQueryStagePlan(f.graph, f.node.id, f.root);
    // Labelled serialized parent graph: a file-selection fixture only, never
    // an application graph-origin/selected authority receipt.
    const parentPlan = createLocalDevQueryStagePlan(JSON.parse(JSON.stringify(f.graph)), f.node.id, f.root);
    expect(childPlan).not.toBe(parentPlan); expect(childPlan.digest).toBe(parentPlan.digest);
    const request = stageRequest(f.sourceCandidate.nextSourceDigest);
    for (const member of inspectLocalDevQueryStagePlan(parentPlan).members) {
      for (let index = 0; index < 33; index++) {
        await writeFile(join(member.contextPath, `neutral-${index}.generated.ts`), 'throw Error("STAGING_ONLY");', { mode: 0o600 });
      }
    }
    const sibling = f.baseline.find(artifact => !f.prepared.artifactNodeIds.includes(artifact.nodeId));
    if (!sibling) throw new Error('NEUTRAL_SIBLING');
    const bytes = await readFile(sibling.sourcePath), stat = await lstat(sibling.sourcePath, { bigint: true });
    const published = await f.owner.run(() => withLocalDevReactiveWriterQuiescence(async () => {
      const frame = localDevQueryStagedFrame(childPlan, request, f.candidate);
      expect(frame.entries.map(entry => entry.index)).toEqual([0, 1]);
      expect(JSON.stringify(frame)).not.toContain(f.root); expect(JSON.stringify(frame)).not.toContain(f.node.id);
      const wire: unknown = JSON.parse(JSON.stringify(frame));
      const received = readLocalDevQueryStagedFrame(parentPlan, request, wire);
      expect(received).toEqual(frame); expect(Object.isFrozen(received.entries)).toBe(true);
      const copied = await f.storage.publishStaged(parentPlan, request, wire);
      await copied.assertCurrent(); return copied;
    }));
    expect(published.placements).toHaveLength(2); expect(published).not.toHaveProperty('authority');
    for (const { nodeId, placement, files } of published.placements) {
      const original = f.changed.find(artifact => artifact.nodeId === nodeId); if (!original) throw new Error('NEUTRAL_MEMBER');
      const scope = relative(original.container.contextPath, dirname(original.sourcePath));
      expect(files.files.map(file => file.path)).toEqual([`${scope}/Dockerfile`, `${scope}/Dockerfile.dockerignore`, `${scope}/${localQueryMemberOutput}`, `${scope}/runtime.mjs`]);
      expect(await readFile(join(placement.directory, scope, localQueryMemberOutput), 'utf8')).toContain(localQueryMemberStartup);
      expect(await readFile(placement.entrypoint)).toEqual(await readFile(original.sourcePath));
    }
    expect(await readFile(sibling.sourcePath)).toEqual(bytes);
    const after = await lstat(sibling.sourcePath, { bigint: true });
    expect([after.ino, after.mtimeNs, after.ctimeNs]).toEqual([stat.ino, stat.mtimeNs, stat.ctimeNs]);
  } finally { await f.close(); }
});

it('accepts the exact generated private-provider reader module in shared staged frames and refuses altered or unhashed sibling paths', async () => {
  const f = await publicationFixture(true);
  try {
    const plan = createLocalDevQueryStagePlan(f.graph, f.node.id, f.root);
    const request = stageRequest(f.sourceCandidate.nextSourceDigest);
    const frame = await f.owner.run(() => withLocalDevReactiveWriterQuiescence(async () => localDevQueryStagedFrame(plan, request, f.candidate)));
    const privateSource = generatedNativeQueryPrivateProviderFiles();
    const privatePath = join(localDevQueryStageDirectory(f.root), nativeQueryPrivateProviderFilesMember);
    await mkdir(dirname(privatePath), { recursive: true, mode: 0o700 });
    await writeFile(privatePath, privateSource, { mode: 0o600 });
    const privateDigest = `sha256:${createHash('sha256').update(privateSource).digest('hex')}` as const;
    const privateBytes = Buffer.byteLength(privateSource);
    const withModule = (moduleFile: { readonly path: string; readonly kind: 'module'; readonly digest: `sha256:${string}`; readonly bytes: number; readonly mode: number }) =>
      resignStage({
        ...frame,
        entries: frame.entries.map(entry => ({
          ...entry,
          executionFiles: createApplicationRuntimeExecutionFiles([...entry.executionFiles.files, moduleFile]),
        })),
      });
    const valid = withModule({ path: nativeQueryPrivateProviderFilesMember, kind: 'module', digest: privateDigest, bytes: privateBytes, mode: 0o600 });
    const received = readLocalDevQueryStagedFrame(plan, request, JSON.parse(JSON.stringify(valid)));
    expect(received).toEqual(valid);
    const published = await f.storage.publishStaged(plan, request, JSON.parse(JSON.stringify(valid)));
    try {
      await published.assertCurrent();
      for (const { placement, files, executionFiles } of published.placements) {
        expect(files.files.some(file => file.path === nativeQueryPrivateProviderFilesMember && file.digest === privateDigest)).toBe(true);
        expect(executionFiles?.files.some(file => file.kind === 'module' && file.path === nativeQueryPrivateProviderFilesMember && file.digest === privateDigest)).toBe(true);
        expect(await readFile(join(placement.directory, nativeQueryPrivateProviderFilesMember), 'utf8')).toBe(privateSource);
      }
    } finally { published.release(); }
    for (const invalid of [
      withModule({ path: nativeQueryPrivateProviderFilesMember, kind: 'module', digest: `sha256:${'f'.repeat(64)}`, bytes: privateBytes, mode: 0o600 }),
      withModule({ path: nativeQueryPrivateProviderFilesMember, kind: 'module', digest: privateDigest, bytes: privateBytes + 1, mode: 0o600 }),
      withModule({ path: 'shared/chunk-UNHASHED.mjs', kind: 'module', digest: privateDigest, bytes: privateBytes, mode: 0o600 }),
      withModule({ path: 'shared/deadbeef1234/not-a-chunk.mjs', kind: 'module', digest: privateDigest, bytes: privateBytes, mode: 0o600 }),
    ]) {
      expect(() => readLocalDevQueryStagedFrame(plan, request, JSON.parse(JSON.stringify(invalid)))).toThrow('LOCAL_DEV_QUERY_STAGE_CHECKPOINT_REQUIRED check=member');
    }
  } finally { await f.close(); }
});

it('rejects copied plans, foreign sessions, malformed ordinals and path-bearing frames before parent file observation', async () => {
  const f = await publicationFixture(true);
  try {
    const plan = createLocalDevQueryStagePlan(f.graph, f.node.id, f.root), request = stageRequest(f.sourceCandidate.nextSourceDigest);
    const frame = await f.owner.run(() => withLocalDevReactiveWriterQuiescence(async () => localDevQueryStagedFrame(plan, request, f.candidate)));
    let getters = 0;
    const sparse = new Array(2);
    for (const invalid of [{ ...frame, nonce: 'c'.repeat(64) }, { ...frame, binding: `sha256:${'d'.repeat(64)}` },
      { ...frame, revision: 2 }, { ...frame, sourceDigest: `sha256:${'d'.repeat(64)}` }, { ...frame, contextPath: '/neutral/foreign' },
      { ...frame, entries: sparse }, { ...frame, entries: [] }, { ...frame, entries: [...frame.entries, frame.entries[0]] },
      { ...frame, entries: [frame.entries[1], frame.entries[0]] }, { ...frame, entries: frame.entries.map(entry => ({ ...entry, index: entry.index + 1 })) }, { ...frame, entries: frame.entries.map(entry => ({ ...entry, sourcePath: '/neutral/foreign' })) },
      { ...frame, entries: [{ index: 0, get entryDigest() { getters++; return frame.entries[0]?.entryDigest; } }, frame.entries[1]] },
      { ...frame, get sourceDigest() { getters++; return request.sourceDigest; } }, new Proxy(frame, { ownKeys() { getters++; throw new Error('NEUTRAL_PROXY'); } })]) {
      await expect(f.storage.publishStaged(plan, request, invalid)).rejects.toThrow('LOCAL_DEV_QUERY_STAGE_CHECKPOINT_REQUIRED');
    }
    await expect(f.storage.publishStaged({ ...plan }, request, frame)).rejects.toThrow('check=plan');
    expect(getters).toBe(0); expect(f.storage.observation().completedPublications).toBe(0);
    expect(await readdir(join(f.root, 'dev-query-publications'))).toEqual(['.publisher-lock']);
  } finally { await f.close(); }
});

it('independently checks staged-frame integrity and the actual entry bytes, even when a child signs internally consistent false data', async () => {
  const f = await publicationFixture();
  try {
    const plan = createLocalDevQueryStagePlan(f.graph, f.node.id, f.root), request = stageRequest(f.sourceCandidate.nextSourceDigest);
    const frame = await f.owner.run(() => withLocalDevReactiveWriterQuiescence(async () => localDevQueryStagedFrame(plan, request, f.candidate)));
    const first = frame.entries[0]; if (!first) throw Error('NEUTRAL_ENTRY_REQUIRED');
    const forged = { ...frame, entries: [{ ...first, entryDigest: `sha256:${'e'.repeat(64)}` }] };
    await expect(f.storage.publishStaged(plan, request, forged)).rejects.toThrow('check=member');
    const missing = { ...frame, entries: frame.entries.map(({ index, entryDigest }) => ({ index, entryDigest })) };
    await expect(f.storage.publishStaged(plan, request, missing)).rejects.toThrow('check=member');
    const stale = { ...frame, stageDigest: `sha256:${'e'.repeat(64)}` };
    expect(() => readLocalDevQueryStagedFrame(plan, request, stale)).toThrow('check=digest');
    await expect(f.storage.publishStaged(plan, request, stale)).rejects.toThrow('check=digest');
    await writeFile(inspectLocalDevQueryStagePlan(plan).members[0]?.sourcePath ?? '', 'NEUTRAL_TAMPER');
    await expect(f.storage.publishStaged(plan, request, frame)).rejects.toThrow('check=source');
    const limitedRoot = join(f.root, 'bounded-root'); await mkdir(limitedRoot, { mode: 0o700 });
    await cp(localDevQueryStageDirectory(f.root), localDevQueryStageDirectory(limitedRoot), { recursive: true });
    const limited = await createLocalDevQueryPublicationOwner(limitedRoot, { ...publicationPolicy, maximumOutputBytes: 1 });
    try {
      const limitedPlan = createLocalDevQueryStagePlan(f.graph, f.node.id, limitedRoot);
      const limitedFrame = resignStage({ ...frame, planDigest: limitedPlan.digest });
      await expect(limited.publishStaged(limitedPlan, request, limitedFrame)).rejects.toMatchObject({
        message: 'LOCAL_DEV_QUERY_PUBLICATION_CHECKPOINT_REQUIRED check=capacity',
        cause: { message: expect.stringMatching(/^LOCAL_DEV_QUERY_PUBLICATION_CAPACITY limit=inventory-bytes observed=\d+ maximum=1$/u) },
      });
      expect(limited.observation()).toMatchObject({ completedPublications: 0, activePins: 0 });
    } finally { await limited.close(); }
    expect(await readdir(join(f.root, 'dev-query-publications'))).toEqual(['.publisher-lock']);
    Object.assign(f.graph.metadata, { name: f.graph.metadata.name + '-changed' });
    await expect(f.storage.publishStaged(plan, request, frame)).rejects.toThrow('check=generation');
  } finally { await f.close(); }
});

it('binds the parent private root and all gateway physical-path collisions without trusting a child-supplied file name', async () => {
  const f = await publicationFixture();
  try {
    const plan = createLocalDevQueryStagePlan(f.graph, f.node.id, f.root), request = stageRequest(f.sourceCandidate.nextSourceDigest);
    const frame = await f.owner.run(() => withLocalDevReactiveWriterQuiescence(async () => localDevQueryStagedFrame(plan, request, f.candidate)));
    const foreignRoot = join(f.root, 'other-root'); await mkdir(foreignRoot, { mode: 0o700 });
    await cp(localDevQueryStageDirectory(f.root), localDevQueryStageDirectory(foreignRoot), { recursive: true });
    const foreign = createLocalDevQueryStagePlan(f.graph, f.node.id, foreignRoot);
    await expect(f.storage.publishStaged(foreign, request, resignStage({ ...frame, planDigest: foreign.digest }))).rejects.toThrow('check=context');
    const expected = inspectLocalDevQueryStagePlan(plan);
    expect(Object.isFrozen(expected)).toBe(true); expect(Object.isFrozen(expected.members)).toBe(true);
    expect(expected.members.every(member => Object.isFrozen(member))).toBe(true);
    expect(expected.members.map(member => member.sourcePath).sort()).toEqual(f.changed.map(artifact => artifact.sourcePath).sort());
    const generated = f.graph.nodes.filter(node => node.kind === 'gateway');
    if (generated.length !== 2) throw new Error('NEUTRAL_GATEWAYS');
    Object.assign(generated[0] ?? {}, { name: 'Shared_Name' });
    Object.assign(generated[1] ?? {}, { name: 'Shared--Name' });
    expect(() => createLocalDevQueryStagePlan(f.graph, f.node.id, f.root)).toThrow('check=collision');
  } finally { await f.close(); }
});


it('keeps the request writer paused through the data-only parent copy and advance, then permits only the next revision', async () => {
  let f: Awaited<ReturnType<typeof requestFixture>>;
  let checked = false;
  f = await requestFixture(async frame => {
    await expect(emitGeneratedApplicationReactive({ graph: f.graph, entrypoint: f.file,
      outDir: localDevQueryStageDirectory(f.root), executionTarget: 'local' })).rejects.toThrow('check=writer-quiescent');
    checked = true; return advanceQueryRequest(frame);
  });
  try {
    calls.afterSnapshotRead = async () => {
      await expect(emitGeneratedApplicationReactive({ graph: f.graph, entrypoint: f.file,
        outDir: localDevQueryStageDirectory(f.root), executionTarget: 'local' })).rejects.toThrow('check=writer-quiescent');
    };
    const first = f.request(1, f.source.replace('+ 1', '+ 2'));
    await expect(first).resolves.toMatchObject({ kind: 'query-request-byte-publication-candidate' });
    expect(checked).toBe(true); expect(calls.afterSnapshotRead).toBeUndefined();
    const next = f.source.replace('+ 1', '+ 4'); await writeFile(f.file, next);
    const second = await f.request(2, next); await second.publication.assertCurrent();
    expect(f.session.observation()).toMatchObject({ completed: 2, state: 'open' });
  } finally { await f.close(); }
});


it('requires the actual owned writer-quiescent scope before constructing any child staging frame', async () => {
  const f = await publicationFixture();
  try {
    const plan = createLocalDevQueryStagePlan(f.graph, f.node.id, f.root), request = stageRequest(f.sourceCandidate.nextSourceDigest);
    await expect(f.owner.run(async () => localDevQueryStagedFrame(plan, request, f.candidate))).rejects.toThrow('check=writer-active');
    expect(() => localDevQueryStagedFrame(plan, request, f.candidate)).toThrow('check=owner');
    const framed = await f.owner.run(() => withLocalDevReactiveWriterQuiescence(async () => localDevQueryStagedFrame(plan, request, f.candidate)));
    expect(framed.kind).toBe('staged');
    expect(f.storage.observation().completedPublications).toBe(0);
  } finally { await f.close(); }
});


async function stagingProducerFixture(onStaged: (frame: LocalDevQueryStageFrame) => Promise<unknown>) {
  const f = await localDevQueryBodyFixture({ splitSiblings: true });
  const session = Object.freeze({ apiVersion: localDevQueryRequestVersion, nonce: 'a'.repeat(64), binding: `sha256:${'b'.repeat(64)}` });
  const producer = createLocalDevQueryProducer({ graph: f.graph, applicationEntrypoint: f.file, privateRoot: f.root, modulePath: f.file,
    baselineSource: f.source, queryNodeId: f.node.id, session, onStaged });
  return { ...f, producer, session, request: () => producer.request(localDevQueryBodyRequest(session, 1, f.source.replace('+ 1', '+ 2'))),
    close: async () => { await producer.close(); await f.close(); } };
}

it('retains a synchronous producer handle across the first edit failure and joins its real context disposal without creating parent storage', async () => {
  const f = await stagingProducerFixture(async () => { throw new Error('NEUTRAL_UNEXPECTED_STAGE'); });
  try {
    expect(f.producer.observation()).toMatchObject({ state: 'uninitialized', busy: false });
    expect(calls.created).toBe(0); await expect(f.request()).rejects.toThrow('check=closed');
    calls.failBuild = true;
    const initializing = f.producer.initialize(); expect(f.producer.initialize()).toBe(initializing);
    await initializing;
    expect(calls.created).toBe(0);
    await expect(f.request()).rejects.toThrow('check=preparation');
    expect(f.producer.observation()).toMatchObject({ state: 'checkpoint-required', completed: 0, busy: false });
    expect(calls.created).toBeGreaterThan(0); expect(calls.disposed).toBe(0);
    await f.producer.close(); expect(calls.disposed).toBe(calls.created);
    expect(await readdir(f.root)).not.toContain('dev-query-publications');
  } finally { calls.failBuild = false; await f.close(); }
});

it('joins close during the first request and never reopens the producer after that join starts', async () => {
  let unblock: () => void = () => {};
  const hold = new Promise<void>(resolve => { unblock = resolve; });
  const f = await stagingProducerFixture(async () => { throw new Error('NEUTRAL_UNEXPECTED_STAGE'); });
  try {
    calls.release = () => hold;
    await f.producer.initialize();
    const requesting = f.request(); void requesting.catch(() => {}); await vi.waitFor(() => expect(calls.active).toBe(1));
    const closing = f.producer.close(); expect(f.producer.close()).toBe(closing);
    await expect(f.request()).rejects.toThrow('check=closed');
    expect(f.producer.observation()).toMatchObject({ state: 'closing', busy: true }); expect(calls.disposed).toBe(0);
    unblock(); await expect(requesting).rejects.toThrow('check=preparation'); await closing;
    expect(f.producer.observation()).toMatchObject({ state: 'closed', busy: false });
    expect(calls.disposed).toBe(calls.created); await expect(f.request()).rejects.toThrow('check=closed');
  } finally { unblock(); calls.release = undefined; await f.close(); }
});

it('uses only round-tripped stage/advance/validated data between a standalone producer and an independent parent byte publisher', async () => {
  let parent: Awaited<ReturnType<typeof createLocalDevQueryPublicationOwner>> | undefined;
  let publication: Awaited<ReturnType<NonNullable<typeof parent>['publishStaged']>> | undefined;
  let plan: ReturnType<typeof createLocalDevQueryStagePlan> | undefined, staged: LocalDevQueryStageFrame | undefined;
  const outputDigest = `sha256:${'c'.repeat(64)}`;
  const f = await stagingProducerFixture(async value => {
    if (!parent || !plan) throw new Error('NEUTRAL_PARENT_MISSING');
    // Parent file selection is independently rebuilt from data in this fixture;
    // that is NOT a selected-graph origin proof for a real isolated boot.
    staged = readLocalDevQueryStagedFrame(plan, { nonce: f.session.nonce, binding: f.session.binding,
      revision: 1, sourceDigest: localDevQueryBodyRequest(f.session, 1, f.source.replace('+ 1', '+ 2')).sourceDigest }, JSON.parse(JSON.stringify(value)));
    expect(Object.keys(staged).sort()).toEqual(['apiVersion', 'binding', 'entries', 'kind', 'nonce', 'planDigest', 'revision', 'sourceDigest', 'stageDigest']);
    expect(JSON.stringify(staged)).not.toContain(f.root);
    expect(f.producer.observation()).toMatchObject({ waitingForAdvance: true, busy: true, completed: 0 });
    publication = await parent.publishStaged(plan, { nonce: staged.nonce, binding: staged.binding, revision: staged.revision, sourceDigest: staged.sourceDigest }, staged); await publication.assertCurrent();
    return JSON.parse(JSON.stringify(localDevQueryStageExchange('advance-stage', staged, outputDigest)));
  });
  try {
    parent = await createLocalDevQueryPublicationOwner(f.root, publicationPolicy);
    plan = createLocalDevQueryStagePlan(JSON.parse(JSON.stringify(f.graph)), f.node.id, f.root);
    await f.producer.initialize();
    // The fixture has a second standalone gateway for a different query.
    // This producer can never edit it, so it needs no warm staging copy.
    expect(await readdir(f.root)).not.toContain('typekro');
    expect(calls.created).toBe(0);
    const result = JSON.parse(JSON.stringify(await f.request()));
    expect(await readdir(localDevQueryStageDirectory(f.root))).toHaveLength(1);
    expect(calls.created).toBe(1);
    if (!staged || !publication) throw new Error('NEUTRAL_STAGE_MISSING');
    expect(readLocalDevQueryStageExchange(result, { ...staged, kind: 'validated-stage' }, outputDigest)).toEqual(result);
    expect(result).not.toHaveProperty('publication'); expect(result).not.toHaveProperty('authority');
    expect(result).not.toHaveProperty('directory'); expect(result).not.toHaveProperty('source');
    expect(f.producer.observation()).toMatchObject({ state: 'open', completed: 1, waitingForAdvance: false });
    await publication.assertCurrent();
  } finally { await f.producer.close(); await parent?.close(); await f.close(); }
});

it('refuses mismatched or hook-bearing stage advances before source validation completes, and keeps raw transport failures value-free', async () => {
  for (const field of ['revision', 'nonce', 'binding', 'sourceDigest', 'stageDigest', 'outputDigest', 'kind', 'extra', 'accessor', 'proxy', 'throw']) {
    let reads = 0;
    const f = await stagingProducerFixture(async staged => {
      const advance = localDevQueryStageExchange('advance-stage', staged, `sha256:${'d'.repeat(64)}`);
      if (field === 'throw') throw new Error('NEUTRAL_SECRET /private/neutral/source');
      if (field === 'accessor') return { ...advance, get outputDigest() { reads++; return advance.outputDigest; } };
      if (field === 'proxy') return new Proxy(advance, { ownKeys() { reads++; throw new Error('NEUTRAL_PROXY'); } });
      return { ...advance, [field]: field === 'revision' ? 2 : 'NEUTRAL_MISMATCH' };
    });
    try {
      await f.producer.initialize(); const result = f.request();
      await expect(result).rejects.toThrow(field === 'throw' ? 'check=preparation' : 'check=acknowledgement');
      await result.catch(cause => { expect(Object.getOwnPropertyDescriptor(cause, 'cause')?.enumerable).not.toBe(true); expect(cause.message).not.toContain('NEUTRAL_SECRET'); });
      expect(reads).toBe(0); expect(f.producer.observation()).toMatchObject({ state: 'checkpoint-required', completed: 0 });
      await expect(f.request()).rejects.toThrow('check=closed');
    } finally { await f.close(); }
  }
});


async function separatedRequestFixture(onPublication: (frame: LocalDevQueryPublicationFrame) => Promise<unknown> = async frame => advanceQueryRequest(frame)) {
  let parent: Awaited<ReturnType<typeof createLocalDevQueryParent>> | undefined;
  let onStaged: ((frame: LocalDevQueryStageFrame) => Promise<unknown>) | undefined;
  const f = await stagingProducerFixture(frame => {
    if (onStaged) return onStaged(frame);
    if (!parent) throw new Error('NEUTRAL_PARENT_MISSING');
    return parent.staged(JSON.parse(JSON.stringify(frame))).then(value => JSON.parse(JSON.stringify(value)));
  });
  try {
    parent = await createLocalDevQueryParent({ graph: JSON.parse(JSON.stringify(f.graph)), privateRoot: f.root, queryNodeId: f.node.id,
      session: f.session, publicationPolicy, onPublication });
    await f.producer.initialize();
  } catch (cause) { await f.producer.close(); await parent?.close(); await f.close(); throw cause; }
  const receiver = parent;
  return { ...f, parent: receiver, setStage: (callback: (frame: LocalDevQueryStageFrame) => Promise<unknown>) => { onStaged = callback; },
    body: () => localDevQueryBodyRequest(f.session, 1, f.source.replace('+ 1', '+ 2')),
    close: async () => { await f.producer.close(); await receiver.close(); await f.close(); } };
}

it('completes the independent parent receiver only after the round-tripped validated reply and its own pinned-byte reproof', async () => {
  const f = await separatedRequestFixture();
  try {
    const result = await f.parent.request(JSON.parse(JSON.stringify(f.body())), request => f.producer.request(JSON.parse(JSON.stringify(request)))
      .then(reply => JSON.parse(JSON.stringify(reply))));
    expect(result.kind).toBe('query-request-byte-publication-candidate'); await result.publication.assertCurrent();
    expect(f.parent.observation()).toEqual({ state: 'open', revision: 1, completed: 1, waitingForAdvance: false, busy: false, maximumRequests: 1024 });
    expect(f.producer.observation()).toMatchObject({ completed: 1 });
  } finally { await f.close(); }
});

it('preserves the original parent publication failure and identifies its exchange site', async () => {
  const original = new Error('NEUTRAL_PUBLICATION_CALLBACK');
  const f = await separatedRequestFixture(async () => { throw original; });
  let parentFailure: unknown;
  f.setStage(async frame => {
    try { return await f.parent.staged(frame); }
    catch (cause) { parentFailure = cause; throw cause; }
  });
  try {
    const pending = f.parent.request(f.body(), request => f.producer.request(request));
    await expect(pending).rejects.toThrow('check=exchange');
    await pending.catch((cause: unknown) => {
      if (!(cause instanceof Error)) throw cause;
      expect(cause).toBe(parentFailure);
      expect(cause.cause).toBe(original);
      expect(localDevQueryExchangeFailureSite(cause)).toBe('parent-publication-callback');
    });
    expect(f.parent.observation()).toMatchObject({ state: 'checkpoint-required', completed: 0 });
  } finally { await f.close(); }
});

it('rejects each mismatched post-advance reply against the parent retained stage and output digests', async () => {
  for (const field of ['stageDigest', 'outputDigest', 'sourceDigest', 'revision', 'nonce', 'binding', 'kind', 'extra', 'accessor']) {
    let reads = 0;
    const f = await separatedRequestFixture();
    try {
      await expect(f.parent.request(f.body(), async request => {
        const reply = await f.producer.request(request);
        if (field === 'accessor') return { ...reply, get outputDigest() { reads++; return reply.outputDigest; } };
        return { ...reply, [field]: field === 'revision' ? 2 : `sha256:${'f'.repeat(64)}` };
      })).rejects.toThrow('check=acknowledgement');
      expect(reads).toBe(0); expect(f.parent.observation()).toMatchObject({ state: 'checkpoint-required', completed: 0 });
      await expect(f.parent.request(f.body(), request => f.producer.request(request))).rejects.toThrow('check=closed');
    } finally { await f.close(); }
  }
});

it('poisons overlapping stage messages even when the transport ignores the second rejection', async () => {
  let unblock: () => void = () => {}, arrived = false;
  const hold = new Promise<void>(resolve => { unblock = resolve; });
  const f = await separatedRequestFixture(async frame => { arrived = true; await hold; return advanceQueryRequest(frame); });
  let duplicate: Promise<unknown> | undefined;
  f.setStage(frame => {
    const first = f.parent.staged(frame);
    duplicate = f.parent.staged(JSON.parse(JSON.stringify(frame))); void duplicate.catch(() => {});
    return first;
  });
  try {
    // The duplicate reaches the receiver before the first copy finishes; no
    // operator publication callback may grant a successful advance afterward.
    const result = f.parent.request(f.body(), request => f.producer.request(request));
    await expect(result).rejects.toThrow('check=exchange'); await expect(duplicate).rejects.toThrow('check=exchange');
    expect(arrived).toBe(false); expect(f.parent.observation()).toMatchObject({ state: 'checkpoint-required', completed: 0 });
  } finally { unblock(); await f.close(); }
});

it('joins an in-flight parent byte copy after an early transport reply before finishing rejection or closing storage', async () => {
  let unblock: () => void = () => {}, copyEntered = false, sendReturned = false, settled = false;
  const hold = new Promise<void>(resolve => { unblock = resolve; });
  const f = await separatedRequestFixture();
  let actual: Promise<unknown> | undefined;
  try {
    calls.afterSnapshotRead = async () => { copyEntered = true; await hold; };
    const result = f.parent.request(f.body(), async request => {
      actual = f.producer.request(request); void actual.catch(() => {});
      await vi.waitFor(() => expect(copyEntered).toBe(true));
      sendReturned = true; return {}; // Invalid terminal reply while the real stage copy is held.
    });
    void result.then(() => { settled = true; }, () => { settled = true; });
    await vi.waitFor(() => expect(copyEntered).toBe(true));
    await vi.waitFor(() => expect(sendReturned).toBe(true));
    const closing = f.parent.close(); expect(f.parent.close()).toBe(closing);
    await new Promise<void>(resolve => { setTimeout(resolve, 10); });
    expect(settled).toBe(false); expect(await readdir(join(f.root, 'dev-query-publications'))).toContain('.publisher-lock');
    unblock(); await expect(result).rejects.toThrow('check=exchange'); await actual?.catch(() => {}); await closing;
    expect(f.parent.observation()).toMatchObject({ state: 'closed', completed: 0, busy: false });
    expect(await readdir(join(f.root, 'dev-query-publications'))).not.toContain('.publisher-lock');
  } finally { unblock(); await actual?.catch(() => {}); await f.close(); }
});


it('joins a parent-accepted request when close starts before its deferred producer send runs', async () => {
  const f = await requestFixture();
  try {
    const result = f.request(1, f.source.replace('+ 1', '+ 2'));
    const closing = f.session.close();
    await expect(result).resolves.toMatchObject({ kind: 'query-request-byte-publication-candidate' }); await closing;
    expect(f.session.observation()).toMatchObject({ state: 'closed', completed: 1, busy: false });
    expect(calls.disposed).toBe(calls.created);
  } finally { await f.close(); }
});


async function compilerBootFixture(captureSibling=false,privateIdentity=false) {
  const f = await localDevQueryBodyFixture({ splitSiblings: true,captureSibling,privateIdentity }); await writeFile(f.file, f.source);
  const digest = `sha256:${'e'.repeat(64)}`, plan = { apiVersion: 'neutral-selected-plan' };
  const input: LocalRuntimeCompilerEmissionDescriptor = { entrypoint: f.file, compositionName: 'composition', profile: 'local', outDir: f.root,
    sourceBundleDigest: digest, graphDigest: digestApplicationDeploymentValue(f.graph), sourcePlanDigest: digestApplicationDeploymentValue(plan),
    requirementsDigest: digest, expectedRuntimeSourceIdentity: digest, retainedOutputBudgetBytes: 1024 * 1024,
    configurationEnvironment: {}, privateConfiguration: f.privateConfiguration ? [snapshotLocalRuntimeCompilerJson(f.privateConfiguration)] : [], privateCredentialMetadata: [] };
  boot.discovery = { ok: true, value: { graph: f.graph, selectedImplementationPlan: plan, sourceBundleDigest: digest } };
  boot.snapshot = { identity: digest, migrations: undefined, web: undefined };
  const session: LocalDevQuerySession = Object.freeze({ apiVersion: localDevQueryRequestVersion, nonce: 'a'.repeat(64), binding: digest });
  return { ...f, input, plan, digest, session };
}

it.each(['discovery', 'selection', 'bundle', 'graph', 'plan', 'runtime-source'])('keeps the maintained %s comparison before any warm boot producer or callback', async check => {
  const f = await compilerBootFixture(); let entered = false;
  try {
    const value = { graph: f.graph, selectedImplementationPlan: f.plan, sourceBundleDigest: f.digest };
    if (check === 'discovery') boot.discovery = { ok: false };
    if (check === 'selection') boot.discovery = { ok: true, value: { ...value, selectedImplementationPlan: undefined } };
    if (check === 'bundle') boot.discovery = { ok: true, value: { ...value, sourceBundleDigest: `sha256:${'f'.repeat(64)}` } };
    if (check === 'graph') boot.discovery = { ok: true, value: { ...value, graph: { ...f.graph, metadata: { ...f.graph.metadata, name: 'different-neutral-app' } } } };
    if (check === 'plan') boot.discovery = { ok: true, value: { ...value, selectedImplementationPlan: { apiVersion: 'different-neutral-plan' } } };
    if (check === 'runtime-source') boot.snapshot = { identity: `sha256:${'f'.repeat(64)}`, migrations: undefined, web: undefined };
    const codes: Record<string, string> = { discovery: 'DISCOVERY_REFUSED', selection: 'SELECTED_PLAN_MISSING', bundle: 'BUNDLE_MISMATCH', graph: 'GRAPH_MISMATCH',
      plan: 'PLAN_MISMATCH', 'runtime-source': 'RUNTIME_SNAPSHOT_MISMATCH' };
    await expect(withReprovedLocalRuntimeCompilerSource(f.input, async () => { entered = true; })).rejects.toThrow(`LOCAL_RUNTIME_SOURCE_REPROOF_CHILD_${codes[check]}`);
    expect(entered).toBe(false); expect(calls.created).toBe(0);
  } finally { await f.close(); }
});

it('boots the real warm producer behind the maintained source corridor, retains before work and rejoins its contexts after a changed request', async () => {
  const f = await compilerBootFixture();
  let retained: Parameters<Parameters<typeof withLocalDevQueryCompilerProducer>[1]['retain']>[0] | undefined;
  const events: string[] = [];
  try {
    const result = await withLocalDevQueryCompilerProducer(f.input, { modulePath: f.file, baselineSource: f.source, queryNodeId: f.node.id, session: f.session,
      retain: owner => { expect(calls.created).toBe(0); retained = owner; events.push('retained'); },
      onStaged: async frame => { events.push('staged'); return localDevQueryStageExchange('advance-stage', frame, f.digest); } }, async owner => {
      expect(owner).toBe(retained); expect(boot.finalChecks).toBe(1); events.push('used');
      await writeFile(f.file, f.source.replace('+ 1', '+ 2'));
      return owner.request(localDevQueryBodyRequest(f.session, 1, f.source.replace('+ 1', '+ 2')));
    });
    expect(result.kind).toBe('validated-stage'); expect(events).toEqual(['retained', 'used', 'staged']);
    expect(calls.created).toBe(1); expect(calls.disposed).toBe(1); expect(retained?.observation().state).toBe('closed');
    expect(boot.closureInitializations).toBe(1); expect(boot.closureChecks).toBe(2); expect(boot.closureCloses).toBe(1);
    await expect(retained?.request(localDevQueryBodyRequest(f.session, 2, f.source.replace('+ 1', '+ 3')))).rejects.toThrow('check=closed');
    expect(await readdir(f.root)).not.toContain('dev-query-publications');
  } finally { await retained?.close(); await f.close(); }
});

it('does not expose a warm producer when baseline bytes or final closure changed, and keeps its retained handle joinable on failure', async () => {
  for (const mode of ['baseline-bytes', 'final-closure']) {
    const f = await compilerBootFixture();
    let retained: Parameters<Parameters<typeof withLocalDevQueryCompilerProducer>[1]['retain']>[0] | undefined, used = false;
    try {
      if (mode === 'baseline-bytes') await writeFile(f.file, f.source.replace('+ 1', '+ 9'));
      if (mode === 'final-closure') boot.finalFailure = true;
      await expect(withLocalDevQueryCompilerProducer(f.input, { modulePath: f.file, baselineSource: f.source, queryNodeId: f.node.id, session: f.session,
        retain: owner => { retained = owner; }, onStaged: async () => { throw new Error('NEUTRAL_UNEXPECTED_STAGE'); } }, async () => { used = true; }))
        .rejects.toThrow(mode === 'baseline-bytes' ? 'check=file-digest' : 'LOCAL_RUNTIME_SOURCE_REPROOF_FINAL_BUNDLE_MISMATCH');
      expect(used).toBe(false); expect(calls.disposed).toBe(calls.created);
      if (mode === 'baseline-bytes') expect(retained).toBeUndefined();
      else expect(retained?.observation().state).toBe('closed');
    } finally { calls.failBuild = false; await retained?.close(); await f.close(); }
  }
});


it.each([
  { operationFailed: false, closureFailed: false },
  { operationFailed: true, closureFailed: false },
  { operationFailed: true, closureFailed: true },
])('preserves local operation and retirement causes while keeping an uncertain boot closing (%j)', async ({ operationFailed, closureFailed }) => {
  const f = await compilerBootFixture();
  let retained: Parameters<Parameters<typeof withLocalDevQueryCompilerProducer>[1]['retain']>[0] | undefined;
  let reads = 0;
  const operationFailure = new Proxy(new Error('NEUTRAL_OPERATION_FAILURE'), { get() { reads++; throw new Error('NEUTRAL_CAUSE_READ_FORBIDDEN'); } });
  const closureFailure = new Proxy(new Error('NEUTRAL_CLOSURE_FAILURE'), { get() { reads++; throw new Error('NEUTRAL_CAUSE_READ_FORBIDDEN'); } });
  try {
    let observed: unknown;
    try {
      await withLocalDevQueryCompilerProducer(f.input, { modulePath: f.file, baselineSource: f.source, queryNodeId: f.node.id, session: f.session,
        retain: owner => { retained = owner; }, onStaged: async frame => localDevQueryStageExchange('advance-stage', frame, f.digest) }, async owner => {
        const source = f.source.replace('+ 1', '+ 2');
        await writeFile(f.file, source);
        await owner.request(localDevQueryBodyRequest(f.session, 1, source));
        calls.failDispose = true;
        if (closureFailed) boot.closureCloseFailure = closureFailure;
        if (operationFailed) throw operationFailure;
        return 'not-a-joined-result';
      });
    } catch (cause) { observed = cause; }
    expect(observed instanceof Error && observed.message === 'LOCAL_DEV_QUERY_REQUEST_CHECKPOINT_REQUIRED check=close-incomplete').toBe(true);
    if (!(observed instanceof Error)) throw new Error('NEUTRAL_CLOSE_FAILURE_REQUIRED');
    expect(retained?.observation().state).toBe('closing');
    let retirementFailure: unknown;
    try { await retained?.close(); } catch (cause) { retirementFailure = cause; }
    const descriptor = Object.getOwnPropertyDescriptor(observed, 'cause');
    expect(descriptor?.enumerable).toBe(false);
    const cause: unknown = descriptor?.value;
    if (operationFailed) {
      expect(cause instanceof AggregateError).toBe(true);
      if (!(cause instanceof AggregateError)) throw new Error('NEUTRAL_BOTH_CAUSES_REQUIRED');
      const errors: unknown = Object.getOwnPropertyDescriptor(cause, 'errors')?.value;
      expect(Array.isArray(errors) && errors.length === 2 && errors[0] === operationFailure && errors[1] === retirementFailure).toBe(true);
      expect(Object.getOwnPropertyDescriptor(cause, 'cause')?.value === operationFailure).toBe(true);
    } else expect(cause === retirementFailure).toBe(true);
    // The retained failure keeps the producer's original disposal failure too,
    // rather than replacing every level with a message-only close wrapper.
    if (!(retirementFailure instanceof Error)) throw new Error('NEUTRAL_RETIREMENT_FAILURE_REQUIRED');
    let producerFailure: unknown = Object.getOwnPropertyDescriptor(retirementFailure, 'cause')?.value;
    if (closureFailed) {
      if (!(producerFailure instanceof AggregateError)) throw new Error('NEUTRAL_BOTH_RETIREMENT_CAUSES_REQUIRED');
      const errors: unknown = Object.getOwnPropertyDescriptor(producerFailure, 'errors')?.value;
      expect(Array.isArray(errors) && errors.length === 2 && errors[1] === closureFailure).toBe(true);
      if (!Array.isArray(errors)) throw new Error('NEUTRAL_RETIREMENT_CAUSES_REQUIRED');
      producerFailure = errors[0];
    }
    if (!(producerFailure instanceof Error)) throw new Error('NEUTRAL_PRODUCER_FAILURE_REQUIRED');
    const disposalFailure: unknown = Object.getOwnPropertyDescriptor(producerFailure, 'cause')?.value;
    expect(disposalFailure instanceof AggregateError).toBe(true);
    expect(boot.closureCloses).toBe(1); expect(reads).toBe(0);
  } finally {
    // Inert dispose seam only: no helper/process/resource exists. Real uncertain
    // retirement retains its fixture/root and requires the owning lifecycle.
    calls.failDispose = false; await retained?.close().catch(() => {}); await f.close();
  }
});

it.each([false, true])('preserves runtime footprint retirement failure and any earlier operation cause (operation failed: %s)', async operationFailed => {
  const f = await compilerBootFixture();
  let retained: Parameters<Parameters<typeof withLocalDevQueryCompilerProducer>[1]['retain']>[0] | undefined;
  let reads = 0;
  const operationFailure = new Proxy(new Error('NEUTRAL_OPERATION_FAILURE'), { get() { reads++; throw new Error('NEUTRAL_CAUSE_READ_FORBIDDEN'); } });
  const footprintFailure = new Proxy(new Error('NEUTRAL_FOOTPRINT_CLOSE_FAILURE'), { get() { reads++; throw new Error('NEUTRAL_CAUSE_READ_FORBIDDEN'); } });
  try {
    let observed: unknown;
    try {
      await withLocalDevQueryCompilerProducer(f.input, { modulePath: f.file, baselineSource: f.source, queryNodeId: f.node.id, session: f.session,
        retain: owner => { retained = owner; }, onStaged: async frame => localDevQueryStageExchange('advance-stage', frame, f.digest) }, async () => {
        boot.footprintCloseFailure = footprintFailure;
        if (operationFailed) throw operationFailure;
        return 'completed-operation';
      });
    } catch (cause) { observed = cause; }
    if (operationFailed) {
      expect(observed instanceof Error && observed.message === 'LOCAL_DEV_QUERY_REQUEST_CHECKPOINT_REQUIRED check=close-incomplete').toBe(true);
      if (!(observed instanceof Error)) throw new Error('NEUTRAL_CLOSE_FAILURE_REQUIRED');
      const cause: unknown = Object.getOwnPropertyDescriptor(observed, 'cause')?.value;
      if (!(cause instanceof AggregateError)) throw new Error('NEUTRAL_BOTH_CAUSES_REQUIRED');
      const errors: unknown = Object.getOwnPropertyDescriptor(cause, 'errors')?.value;
      expect(Array.isArray(errors) && errors.length === 2 && errors[0] === operationFailure && errors[1] === footprintFailure).toBe(true);
      expect(Object.getOwnPropertyDescriptor(cause, 'cause')?.value === operationFailure).toBe(true);
    } else expect(observed === footprintFailure).toBe(true);
    expect(retained?.observation().state).toBe('closed');
    expect(boot.closureCloses).toBe(1); expect(calls.disposed).toBe(calls.created); expect(reads).toBe(0);
  } finally { boot.footprintCloseFailure = undefined; await retained?.close(); await f.close(); }
});

it('rejects malformed boot session data before discovery/producer work without invoking accessors', async () => {
  const f = await compilerBootFixture(); let reads = 0;
  try {
    for (const session of [{ ...f.session, nonce: 'bad' }, { ...f.session, binding: 'bad' }, { ...f.session, extra: true },
      { ...f.session, get binding() { reads++; return f.session.binding; } }, new Proxy(f.session, { ownKeys() { reads++; throw new Error('NEUTRAL_PROXY'); } })]) {
      await expect(withLocalDevQueryCompilerProducer(f.input, { modulePath: f.file, baselineSource: f.source, queryNodeId: f.node.id, session,
        retain: () => {}, onStaged: async () => { throw new Error('NEUTRAL_UNEXPECTED_STAGE'); } }, async () => {})).rejects.toThrow('check=input');
    }
    expect(reads).toBe(0); expect(calls.created).toBe(0); expect(boot.finalChecks).toBe(0);
  } finally { await f.close(); }
});


async function triggerRequestDeadlineWhen(
  run: () => Promise<unknown>,
  ready: () => boolean,
  timeoutMs = 10_000,
): Promise<unknown> {
  const realSetTimeout = globalThis.setTimeout;
  const realClearTimeout = globalThis.clearTimeout;
  let expireDeadline: (() => void) | undefined;
  let settled = false;
  const spy = vi.spyOn(globalThis, 'setTimeout').mockImplementation((...args) => {
    const [callback, delay] = args;
    if (expireDeadline === undefined && typeof callback === 'function' && typeof delay === 'number' && delay >= 4_000) {
      expireDeadline = () => { callback(); };
      const placeholder = realSetTimeout(() => {}, 0);
      realClearTimeout(placeholder);
      return placeholder;
    }
    return realSetTimeout(...args);
  });
  try {
    const outcome = run().then(() => undefined, cause => cause).finally(() => { settled = true; });
    const deadline = Date.now() + timeoutMs;
    while (!settled && (!ready() || expireDeadline === undefined)) {
      if (Date.now() >= deadline) {
        throw new Error(`Timed out waiting for deterministic deadline state (captured=${expireDeadline !== undefined})`);
      }
      await new Promise<void>(resolve => { realSetTimeout(resolve, 10); });
    }
    if (!settled && expireDeadline !== undefined) expireDeadline();
    return await outcome;
  } finally {
    spy.mockRestore();
  }
}

async function processOwnerFixture(options: { initializationRefusal?: 'host-start' | 'boot-send'; root?:boolean; startupPhase?: LocalDevQueryProcessFailurePhase; refusalPhase?: LocalDevQueryProcessFailurePhase; badReady?: boolean; holdReady?: boolean; holdAdvance?: boolean; uncertainRetirement?: boolean; earlyTerminal?: boolean; observationMode?: 'drop'|'duplicate'|'wrong-session'|'unencodable'; stepMode?: 'drop'|'duplicate'|'wrong-session'; holdStep?: boolean; holdStepAt?: LocalDevQueryRequestStep; requestTimeoutMs?: number } = {}) {
  const f = await compilerBootFixture(options.root);
  const steps: unknown[] = []; let releaseStep: () => void = () => {};
  const heldStep = new Promise<void>(resolve => { releaseStep = resolve; });
  let messages: (value: unknown) => void = () => {}, failed: (cause: Error) => void = () => {};
  let producer: ReturnType<typeof createLocalDevQueryProducer> | undefined, channel: ReturnType<typeof createLocalDevQueryChildChannel> | undefined;
  let alive = true, launches = 0, retirements = 0, terminalPackets = 0, advanceSends = 0, bodySends = 0, initialization: Promise<unknown> | undefined;
  let advanceReleased = !options.holdAdvance, releaseAdvance: () => void = () => {};
  const heldAdvance = new Promise<void>(resolve => { releaseAdvance = () => { advanceReleased = true; resolve(); }; });
  ipc.publicationReadback = checks => { if (checks > 1 && !advanceReleased) throw new Error('NEUTRAL_REPROOF_BEFORE_ADVANCE_CALLBACK'); };
  const stop = () => { if (!alive) return; alive = false; channel?.refuse(); failed(new Error('NEUTRAL_STOPPED')); };
  ipc.launch = async (_policy, signal) => {
    launches++; if (options.initializationRefusal === 'host-start') throw Error('NEUTRAL_HOST_START_REFUSAL');
    signal?.addEventListener('abort', stop, { once: true });
    return Object.freeze({ processId: 999_999, maximumGroupRssBytes: 128 * 1024 * 1024, remainingMs: () => 5000, alive: () => alive,
      listen: (receive: (value: unknown) => void, refuse: (cause: Error) => void) => { messages = receive; failed = refuse; },
      send: async (packet: unknown) => {
        const bootRequest = readLocalDevQueryProcessBoot(packet);
        if (bootRequest) {
          if (options.initializationRefusal === 'boot-send') throw Error('NEUTRAL_BOOT_SEND_REFUSAL');
          if(options.startupPhase)messages(localDevQueryStartupPacket(bootRequest,options.startupPhase));
          if (options.refusalPhase) { messages(localDevQueryProcessRefusal(bootRequest, options.refusalPhase)); return; }
          const shared={graph:f.graph,applicationEntrypoint:f.file,privateRoot:f.root,session:localDevQueryProcessSession(bootRequest),onStaged:(frame:LocalDevQueryStageFrame)=>{if(!channel)throw Error('NEUTRAL_CHANNEL');return channel.staged(frame);}};
          const owner=bootRequest.selection.rootModules?createLocalDevRootQueryProducer({...shared,modules:bootRequest.selection.rootModules}):createLocalDevQueryProducer({...shared,modulePath:f.file,baselineSource:f.source,queryNodeId:f.node.id});
          producer = owner;
          const channelOwner = options.observationMode === 'unencodable' ? {
            ...owner,
            observation() {
              const actual = owner.observation();
              const timing = actual.requestObservation;
              const state: CompilationObservation['state'] = 'failed';
              return timing ? { ...actual, requestObservation: { ...timing, state } } : actual;
            },
          } : owner;
          channel = createLocalDevQueryChildChannel({ boot: bootRequest, owner: channelOwner, send: async value => {
            if (value && typeof value === 'object' && Reflect.get(value, 'kind') === 'request-step') {
              steps.push(Reflect.get(value, 'step'));
              if (options.holdStep) await heldStep;
              if (options.holdStepAt === Reflect.get(value, 'step')) { messages(value); await heldStep; return; }
              if (options.stepMode === 'drop') return;
              if (options.stepMode === 'wrong-session') { messages({ ...value, nonce: 'f'.repeat(64) }); return; }
              messages(value); if (options.stepMode === 'duplicate') messages(value); return;
            }
            if (value && typeof value === 'object' && Reflect.get(value, 'kind') === 'validated-stage') terminalPackets++;
            if (value && typeof value === 'object' && Reflect.get(value,'kind') === 'request-observation') {
              if (options.observationMode === 'drop') return;
              if (options.observationMode === 'wrong-session') { messages({...value,nonce:'f'.repeat(64)}); return; }
              messages(value); if (options.observationMode === 'duplicate') messages(value); return;
            }
            messages(value);
          }, retire: stop });
          initialization = owner.initialize(); await initialization;
          if (options.earlyTerminal) messages({ kind: 'validated-stage' });
          else if (!options.holdReady) messages({ ...localDevQueryProcessControl(bootRequest, 'ready'), ...(options.badReady ? { nonce: 'b'.repeat(64) } : {}) });
          return;
        }
        if (packet && typeof packet === 'object' && Reflect.get(packet, 'apiVersion') === localDevQueryRequestVersion) bodySends++;
        channel?.receive(packet);
        // Model a child returning validated before the IPC send callback joins.
        if (packet && typeof packet === 'object' && Reflect.get(packet, 'kind') === 'advance-stage') { advanceSends++; if (options.holdAdvance) await heldAdvance; }
      },
      retire: async () => {
        retirements++; stop();
        if (options.uncertainRetirement) throw Error('NEUTRAL_RETIREMENT_UNCONFIRMED');
        await initialization?.catch(() => {}); await producer?.close();
      },
    });
  };
  const owner = createIsolatedLocalDevQueryOwner({ graph: f.graph, input: f.input,
    selection: { modulePath: f.file, baselineSource: f.source, queryNodeId: f.node.id,...(options.root?{rootModules:[{modulePath:f.file,baselineSource:f.source},...(f.siblingCapture?[{modulePath:f.siblingCapture.file,baselineSource:f.siblingCapture.source}]:[])]}:{}) }, publicationPolicy,
    compilerPolicy: { heapMiB: 128, maximumGroupRssMiB: 128, timeoutMs: 5000 }, requestTimeoutMs: options.requestTimeoutMs ?? (options.root?2000:500) });
  return { ...f, owner, options, releaseAdvance, releaseStep, steps: () => [...steps], send: (value: unknown) => messages(value), stop,
    failHost(cause: Error) {
      alive = false;
      channel?.refuse(cause);
      failed(cause);
    },
    stats: () => ({ launches, retirements, alive, terminalPackets, advanceSends, bodySends }),
    close: async () => { releaseAdvance(); releaseStep(); options.uncertainRetirement = false; await owner.close().catch(() => {}); await producer?.close().catch(() => {}); await f.close(); } };
}

it('routes two revisions across the private IPC adapter through the real producer, channel, parent inventory and byte pins', async () => {
  const f = await processOwnerFixture();
  try {
    await f.owner.initialize(); expect(f.owner.observation()).toMatchObject({ state: 'open', completed: 0, retirement: 'unconfirmed' });
    for (const revision of [1, 2]) {
      const source = f.source.replace('+ 1', `+ ${revision + 1}`); await writeFile(f.file, source);
      const result = await f.owner.request(localDevQueryBodyRequest(f.owner.session, revision, source));
      expect(result.kind).toBe('query-request-byte-publication-candidate');
      expect(result.parentBody).toMatchObject({ kind: 'parent-query-body-source-candidate', queryNodeId: f.node.id, nextSourceDigest: result.frame.sourceDigest });
      await result.publication.assertCurrent();
      expect(result.publication.placements).toHaveLength(1);
    }
    expect(f.owner.observation()).toMatchObject({ revision: 2, completed: 2, busy: false });
    await f.owner.close(); expect(f.owner.observation()).toMatchObject({ state: 'closed', retirement: 'confirmed' });
    expect(await readdir(join(f.root, 'dev-query-publications'))).not.toContain('.publisher-lock');
    expect(f.stats()).toEqual({ launches: 1, retirements: 1, alive: false, terminalPackets: 2, advanceSends: 2, bodySends: 2 });
    expect(f.steps()).toEqual(Array.from({ length: 2 }, (_, index) => ['unit-before', 'source-before-emit', 'emission', 'emission-planning', 'emission-preparation', 'emission-preparation-identity', 'emission-preparation-callbacks', 'emission-preparation-queries', 'emission-preparation-entry', 'emission-preparation-resources', 'emission-bundling', 'emission-build-entered', ...(index === 0 ? ['emission-context-creating', 'emission-context-recreated-rebuild'] : ['emission-context-retained-rebuild']), 'emission-artifacts', 'composition', 'source-before-publication', 'writer-quiescence', 'stage-preparation', 'publication', 'source-after-publication', 'unit-after']).flat());
  } finally { await f.close(); }
});

it('waits for the actual advance-send callback even if the child has already supplied its terminal packet', async () => {
  const f = await processOwnerFixture({ holdAdvance: true, requestTimeoutMs: 5000 });
  try {
    await f.owner.initialize(); const source = f.source.replace('+ 1', '+ 2'); await writeFile(f.file, source);
    let completed = false; const result = f.owner.request(localDevQueryBodyRequest(f.owner.session, 1, source)).then(value => { completed = true; return value; }); void result.catch(() => {});
    await vi.waitFor(() => expect(f.stats()).toMatchObject({ terminalPackets: 1, advanceSends: 1 }));
    expect(completed).toBe(false); expect(f.owner.observation()).toMatchObject({ busy: true, completed: 0 });
    f.releaseAdvance(); await expect(result).resolves.toMatchObject({ kind: 'query-request-byte-publication-candidate' });
  } finally { await f.close(); }
});

it.each([{ badReady: true }, { earlyTerminal: true }])('rejects a foreign Ready or premature result and retains storage until actual retirement joins: %j', async options => {
  const f = await processOwnerFixture(options);
  try {
    await expect(f.owner.initialize()).rejects.toThrow('CHECKPOINT_REQUIRED');
    expect(f.owner.observation()).toMatchObject({ state: 'checkpoint-required', retirement: 'unconfirmed' });
    expect(await readdir(join(f.root, 'dev-query-publications'))).toContain('.publisher-lock');
    await f.owner.close(); expect(f.owner.observation()).toMatchObject({ state: 'closed', retirement: 'confirmed' });
  } finally { await f.close(); }
});

it('rejects invalid and out-of-sequence requests before consuming a healthy session revision', async () => {
  const f = await processOwnerFixture();
  try {
    await f.owner.initialize();
    await expect(f.owner.request(localDevQueryBodyRequest(f.owner.session, 2, f.source))).rejects.toThrow('check=revision');
    await expect(f.owner.request({ ...localDevQueryBodyRequest(f.owner.session, 1, f.source), nonce: 'b'.repeat(64) })).rejects.toThrow('check=request');
    expect(f.owner.observation()).toMatchObject({ state: 'open', revision: 0, completed: 0 });
    const source = f.source.replace('+ 1', '+ 2'); await writeFile(f.file, source);
    await f.owner.request(localDevQueryBodyRequest(f.owner.session, 1, source));
  } finally { await f.close(); }
});

it('close interrupts initialization with no Ready and still joins producer context disposal and actual retirement', async () => {
  const f = await processOwnerFixture({ holdReady: true });
  try {
    const initialize = f.owner.initialize();
    await vi.waitFor(() => expect(f.stats().launches).toBe(1));
    expect(calls.rebuilt).toBe(0);
    const closing = f.owner.close(); await expect(initialize).rejects.toThrow('CHECKPOINT_REQUIRED'); await closing;
    expect(f.owner.observation()).toMatchObject({ state: 'closed', retirement: 'confirmed' }); expect(calls.disposed).toBe(calls.created);
  } finally { await f.close(); }
});

it('a closed IPC acknowledgement never releases the publisher lock when actual child retirement is uncertain', async () => {
  const f = await processOwnerFixture({ uncertainRetirement: true });
  try {
    await f.owner.initialize(); await expect(f.owner.close()).rejects.toThrow('check=close-incomplete');
    expect(f.owner.observation()).toMatchObject({ state: 'closing', retirement: 'unconfirmed', check: 'close-incomplete' });
    expect(await readdir(join(f.root, 'dev-query-publications'))).toContain('.publisher-lock');
  } finally { await f.close(); }
});


it('close joins an accepted parent file read after retiring the child, before releasing any storage lock', async () => {
  const f = await processOwnerFixture();
  let unblock: () => void = () => {}, entered: () => void = () => {};
  const held = new Promise<void>(resolve => { unblock = resolve; }), reading = new Promise<void>(resolve => { entered = resolve; });
  let request: ReturnType<typeof f.owner.request> | undefined;
  try {
    await f.owner.initialize(); const source = f.source.replace('+ 1', '+ 2'); await writeFile(f.file, source);
    calls.afterSnapshotRead = async () => { entered(); await held; };
    request = f.owner.request(localDevQueryBodyRequest(f.owner.session, 1, source)); void request.catch(() => {}); await reading;
    let joined = false; const closing = f.owner.close().then(() => { joined = true; });
    await vi.waitFor(() => expect(f.stats().alive).toBe(false));
    expect(joined).toBe(false); expect(await readdir(join(f.root, 'dev-query-publications'))).toContain('.publisher-lock');
    unblock(); await expect(request).rejects.toThrow('CHECKPOINT_REQUIRED'); await closing;
    expect(f.owner.observation()).toMatchObject({ state: 'closed', completed: 0, retirement: 'confirmed' });
    expect(await readdir(join(f.root, 'dev-query-publications'))).not.toContain('.publisher-lock');
  } finally { unblock(); await request?.catch(() => {}); await f.close(); }
});

it('a request deadline retires the compiler and requires a checkpoint rather than accepting a delayed advance', async () => {
  const f = await processOwnerFixture({ holdAdvance: true, requestTimeoutMs: 5000 });
  try {
    await f.owner.initialize(); const source = f.source.replace('+ 1', '+ 2'); await writeFile(f.file, source);
    const cause = await triggerRequestDeadlineWhen(
      () => f.owner.request(localDevQueryBodyRequest(f.owner.session, 1, source)),
      () => f.stats().terminalPackets === 1 && f.stats().advanceSends === 1,
    );
    expect(cause).toBeInstanceOf(Error);
    if (cause instanceof Error) expect(cause.message).toContain('check=timeout');
    expect(localRuntimeQueryCompilerRequestFailure(cause)?.exchange).toEqual({ childStep: 'unit-after', staged: true, advanceJoined: false, terminal: true });
    expect(f.owner.observation()).toMatchObject({ state: 'checkpoint-required', completed: 0, busy: false });
    expect(f.stats().alive).toBe(false); f.releaseAdvance();
    await f.owner.close(); expect(f.owner.observation()).toMatchObject({ state: 'closed', retirement: 'confirmed' });
  } finally { await f.close(); }
});

it('requires graph/selected-module correspondence before storage or host initialization', async () => {
  const f = await compilerBootFixture();
  try {
    let launches = 0; ipc.launch = async () => { launches++; throw Error('NEUTRAL_MUST_NOT_LAUNCH'); };
    for (const selection of [{ modulePath: f.file, baselineSource: f.source, queryNodeId: 'missing' },
      { modulePath: join(f.root, 'other.ts'), baselineSource: f.source, queryNodeId: f.node.id }]) {
      expect(() => createIsolatedLocalDevQueryOwner({ graph: f.graph, input: f.input, selection, publicationPolicy,
        compilerPolicy: { heapMiB: 128, maximumGroupRssMiB: 128, timeoutMs: 5000 }, requestTimeoutMs: 500 })).toThrow('check=generation');
    }
    expect(launches).toBe(0); expect(await readdir(f.root)).not.toContain('dev-query-publications');
  } finally { await f.close(); }
});

it('rechecks the retained parent graph before every request, without accepting a changed capture', async () => {
  const f = await processOwnerFixture();
  try {
    await f.owner.initialize(); Object.assign(f.graph.metadata, { name: 'changed-neutral-graph' });
    await expect(f.owner.request(localDevQueryBodyRequest(f.owner.session, 1, f.source))).rejects.toThrow('check=generation');
    expect(f.owner.observation()).toMatchObject({ revision: 0, completed: 0 });
  } finally { await f.close(); }
});

it('close cancels a host still waiting for its reservation and releases parent storage without a delayed launch', async () => {
  const f = await compilerBootFixture(); let entered: () => void = () => {}, launched = false;
  const reserving = new Promise<void>(resolve => { entered = resolve; });
  ipc.launch = async (_policy, signal) => new Promise<never>((_, reject) => {
    entered();
    const cancel = () => reject(new Error('NEUTRAL_RESERVATION_CANCELLED'));
    if (signal?.aborted) cancel(); else signal?.addEventListener('abort', cancel, { once: true });
    // No completion continuation: this fixture cannot spawn now or later.
  }).then(() => { launched = true; throw new Error('NEUTRAL_UNREACHABLE'); });
  const owner = createIsolatedLocalDevQueryOwner({ graph: f.graph, input: f.input,
    selection: { modulePath: f.file, baselineSource: f.source, queryNodeId: f.node.id }, publicationPolicy,
    compilerPolicy: { heapMiB: 128, timeoutMs: 5000 }, requestTimeoutMs: 500 });
  try {
    const initialization = owner.initialize(); await reserving; await owner.close();
    await expect(initialization).rejects.toThrow('CHECKPOINT_REQUIRED'); expect(launched).toBe(false);
    expect(owner.observation()).toMatchObject({ state: 'closed', retirement: 'not-started' });
    expect(await readdir(join(f.root, 'dev-query-publications'))).not.toContain('.publisher-lock');
  } finally { await owner.close(); await f.close(); }
});


it.each(localDevQueryProcessFailurePhases)('retains the bound %s refusal phase without treating diagnostic data as retirement', async phase => {
  const f = await processOwnerFixture({ refusalPhase: phase });
  try {
    await expect(f.owner.initialize()).rejects.toThrow('CHECKPOINT_REQUIRED');
    expect(f.owner.observation()).toMatchObject({ state: 'checkpoint-required', compilerFailurePhase: phase, retirement: 'unconfirmed' });
    expect(await readdir(join(f.root, 'dev-query-publications'))).toContain('.publisher-lock');
    await f.owner.close(); expect(f.owner.observation()).toMatchObject({ state: 'closed', compilerFailurePhase: phase, retirement: 'confirmed' });
  } finally { await f.close(); }
});


it('checks actual parent source bytes before sending a body request to the compiler', async () => {
  const f = await processOwnerFixture();
  try {
    await f.owner.initialize(); const requested = f.source.replace('+ 1', '+ 2'); await writeFile(f.file, f.source.replace('+ 1', '+ 3'));
    await expect(f.owner.request(localDevQueryBodyRequest(f.owner.session, 1, requested))).rejects.toThrow('check=file-digest');
    expect(f.stats()).toMatchObject({ bodySends: 0, terminalPackets: 0 });
    expect(f.owner.observation()).toMatchObject({ state: 'checkpoint-required', completed: 0 });
  } finally { await f.close(); }
});
it('independently rejects the authored file changing after child validation but during the final parent publication reproof', async () => {
  const f = await processOwnerFixture();
  try {
    await f.owner.initialize(); const source = f.source.replace('+ 1', '+ 2'); await writeFile(f.file, source);
    ipc.publicationReadback = checks => { if (checks === 2) writeFileSync(f.file, source + '\n// changed after child validation'); };
    await expect(f.owner.request(localDevQueryBodyRequest(f.owner.session, 1, source))).rejects.toThrow('check=file-digest');
    expect(f.stats()).toMatchObject({ bodySends: 1, terminalPackets: 1 });
    expect(f.owner.observation()).toMatchObject({ state: 'checkpoint-required', completed: 0 });
    expect(await readdir(join(f.root, 'dev-query-publications'))).toContain('.publisher-lock');
  } finally { await f.close(); }
});
it('refuses an unsupported parent body before any child body IPC or changed artifact write', async () => {
  const f = await processOwnerFixture();
  try {
    await f.owner.initialize(); const before = calls.rebuilt, source = f.source.replace('MUST_NOT_EVALUATE', 'OUTSIDE_BODY_CHANGED');
    await writeFile(f.file, source);
    await expect(f.owner.request(localDevQueryBodyRequest(f.owner.session, 1, source))).rejects.toThrow('check=parent-body');
    expect(f.stats()).toMatchObject({ bodySends: 0 }); expect(calls.rebuilt).toBe(before);
    expect(f.owner.observation()).toMatchObject({ state: 'checkpoint-required', completed: 0, revision: 0 });
  } finally { await f.close(); }
});


it('reproves only the exact parent-issued publication with the same graph and compiler envelope', async () => {
  const f = await processOwnerFixture();
  try {
    await f.owner.initialize(); const source = f.source.replace('+ 1', '+ 2'); await writeFile(f.file, source);
    const candidate = await f.owner.request(localDevQueryBodyRequest(f.owner.session, 1, source));
    await expect(reproveLocalDevQueryProcessCandidate(candidate, f.graph, { ...f.input })).resolves.toBe(candidate);
    let reads = 0;
    const proxy = new Proxy(candidate, { get() { reads++; throw Error('NEUTRAL_MUST_NOT_READ'); } });
    for (const foreign of [{ ...candidate }, JSON.parse(JSON.stringify(candidate)), proxy, null]) {
      await expect(reproveLocalDevQueryProcessCandidate(foreign, f.graph, f.input)).rejects.toThrow('check=candidate');
    }
    expect(reads).toBe(0);
    await expect(reproveLocalDevQueryProcessCandidate(candidate, { ...f.graph }, f.input)).rejects.toThrow('check=generation');
    await expect(reproveLocalDevQueryProcessCandidate(candidate, f.graph, { ...f.input, requirementsDigest: 'sha256:' + 'a'.repeat(64) })).rejects.toThrow('check=generation');
    await expect(reproveLocalDevQueryProcessCandidate(candidate, f.graph, f.input)).resolves.toBe(candidate);
  } finally { await f.close(); }
});
it('retires the previous publication token before a later accepted revision and refuses after owner close', async () => {
  const f = await processOwnerFixture();
  try {
    await f.owner.initialize(); const source = f.source.replace('+ 1', '+ 2'); await writeFile(f.file, source);
    const first = await f.owner.request(localDevQueryBodyRequest(f.owner.session, 1, source));
    const nextSource = f.source.replace('+ 1', '+ 3'); await writeFile(f.file, nextSource);
    const second = await f.owner.request(localDevQueryBodyRequest(f.owner.session, 2, nextSource));
    await expect(reproveLocalDevQueryProcessCandidate(first, f.graph, f.input)).rejects.toThrow('check=candidate');
    await expect(reproveLocalDevQueryProcessCandidate(second, f.graph, f.input)).resolves.toBe(second);
    await f.owner.close();
    await expect(reproveLocalDevQueryProcessCandidate(second, f.graph, f.input)).rejects.toThrow('check=candidate');
  } finally { await f.close(); }
});
it.each(['before-pins', 'after-pins'] as const)('checks current authored bytes %s when a completed candidate is consumed later', async point => { // typecast: closed neutral test cases.
  const f = await processOwnerFixture();
  try {
    await f.owner.initialize(); const source = f.source.replace('+ 1', '+ 2'); await writeFile(f.file, source);
    const candidate = await f.owner.request(localDevQueryBodyRequest(f.owner.session, 1, source));
    let pinReads = 0;
    ipc.publicationReadback = () => { pinReads++; if (point === 'after-pins') writeFileSync(f.file, source + '\n// source changed during pin reproof'); };
    if (point === 'before-pins') await writeFile(f.file, source + '\n// source changed');
    await expect(reproveLocalDevQueryProcessCandidate(candidate, f.graph, f.input)).rejects.toThrow('check=file-digest');
    expect(f.owner.observation()).toMatchObject({ state: 'checkpoint-required', completed: 1 });
    expect(pinReads).toBe(point === 'before-pins' ? 0 : 1);
  } finally { await f.close(); }
});
it('reproves the actual published byte pins before accepting a prior candidate', async () => {
  const f = await processOwnerFixture();
  try {
    await f.owner.initialize(); const source = f.source.replace('+ 1', '+ 2'); await writeFile(f.file, source);
    const candidate = await f.owner.request(localDevQueryBodyRequest(f.owner.session, 1, source));
    const placement = candidate.publication.placements[0]?.placement; if (!placement) throw Error('NEUTRAL_PLACEMENT');
    await writeFile(placement.entrypoint, 'export const tampered = true;');
    await expect(reproveLocalDevQueryProcessCandidate(candidate, f.graph, f.input)).rejects.toThrow('CHECKPOINT_REQUIRED');
    expect(f.owner.observation()).toMatchObject({ state: 'checkpoint-required', completed: 1 });
  } finally { await f.close(); }
});
it.each(['source', 'publication'] as const)('serializes candidate reproof with revisions and joins accepted %s reads during close', async point => { // typecast: closed neutral read locations.
  const f = await processOwnerFixture(); let release: () => void = () => {};
  const held = new Promise<void>(resolve => { release = resolve; });
  try {
    await f.owner.initialize(); const source = f.source.replace('+ 1', '+ 2'); await writeFile(f.file, source);
    const candidate = await f.owner.request(localDevQueryBodyRequest(f.owner.session, 1, source));
    let entered = false, joined = false;
    const hold = async () => { entered = true; await held; };
    if (point === 'source') calls.beforeDescriptorRead = hold; else calls.afterSnapshotRead = hold;
    const checking = reproveLocalDevQueryProcessCandidate(candidate, f.graph, f.input); void checking.catch(() => {});
    await vi.waitFor(() => expect(entered).toBe(true));
    await expect(reproveLocalDevQueryProcessCandidate(candidate, f.graph, f.input)).rejects.toThrow('check=busy');
    await expect(f.owner.request(localDevQueryBodyRequest(f.owner.session, 2, source))).rejects.toThrow('check=busy');
    const closing = f.owner.close().then(() => { joined = true; });
    await vi.waitFor(() => expect(f.stats().retirements).toBe(1));
    expect(joined).toBe(false); expect(await readdir(join(f.root, 'dev-query-publications'))).toContain('.publisher-lock');
    release(); await expect(checking).rejects.toThrow('check=closed'); await closing;
    expect(joined).toBe(true); expect(f.owner.observation()).toMatchObject({ state: 'closed', reproving: false });
  } finally { release(); await f.close(); }
});


it('retains the complete destination execution file table and leaves undeclared assets in staging', async () => {
  const f = await publicationFixture();
  try {
    const changed = f.changed[0]; if (!changed) throw Error('NEUTRAL_CHANGED_ARTIFACT');
    await mkdir(join(changed.container.contextPath, 'assets'), { mode: 0o755 });
    await writeFile(join(changed.container.contextPath, 'assets', 'lookup.json'), '{"ordinary":true}', { mode: 0o644 });
    const published = await f.publish();
    const row = published.placements[0]; if (!row) throw Error('NEUTRAL_PUBLICATION');
    const scope = relative(changed.container.contextPath, dirname(changed.sourcePath));
    const memberPath = `${scope}/${localQueryMemberOutput}`;
    expect(row.files.files.map(file => file.path)).toEqual([`${scope}/Dockerfile`, `${scope}/Dockerfile.dockerignore`, memberPath, `${scope}/runtime.mjs`]);
    expect(row.files.directories).toEqual([{ path: '', mode: 0o700 }, { path: scope, mode: 0o700 }]);
    expect(Object.isFrozen(row.files)).toBe(true); expect(Object.isFrozen(row.files.files)).toBe(true);
    expect(Object.isFrozen(row.files.directories)).toBe(true);
    let bytes = 0;
    for (const file of row.files.files) {
      const path = join(row.placement.directory, file.path), contents = await readFile(path), info = await lstat(path);
      expect(file).toEqual({ path: file.path, mode: info.mode & 0o777, bytes: contents.length,
        digest: 'sha256:' + createHash('sha256').update(contents).digest('hex') });
      bytes += contents.length;
    }
    expect(row.files.logicalBytes).toBe(bytes);
    // A true destination observation is still not a joined cold generation.
    await expect(assertCompletedLocalRuntimeGenerationInventoryCurrent(row.files)).rejects.toThrow('LOCAL_RUNTIME_GENERATION_INVENTORY_UNISSUED');
    await published.assertCurrent();
    await writeFile(row.placement.entrypoint, 'export const tampered = true;');
    await expect(published.assertCurrent()).rejects.toThrow('check=storage');
  } finally { await f.close(); }
});
it('retains a current full file table through the private parent IPC path without a cold completion grant', async () => {
  const f = await processOwnerFixture();
  try {
    await f.owner.initialize(); const source = f.source.replace('+ 1', '+ 2'); await writeFile(f.file, source);
    const candidate = await f.owner.request(localDevQueryBodyRequest(f.owner.session, 1, source));
    const current = await reproveLocalDevQueryProcessCandidate(candidate, f.graph, f.input);
    expect(current).toBe(candidate);
    for (const { placement, files } of current.publication.placements) {
      const entry = files.files.find(file => join(placement.directory, file.path) === placement.entrypoint);
      expect(entry?.digest).toBe('sha256:' + createHash('sha256').update(await readFile(placement.entrypoint)).digest('hex'));
      expect(entry?.bytes).toBeGreaterThan(0);
      await expect(assertCompletedLocalRuntimeGenerationInventoryCurrent(files)).rejects.toThrow('LOCAL_RUNTIME_GENERATION_INVENTORY_UNISSUED');
    }
  } finally { await f.close(); }
});

it('refuses nested graph drift during an accepted warm candidate pin reproof', async () => {
  const f = await processOwnerFixture({ root: true });
  try {
    await f.owner.initialize();
    await writeFile(f.file, f.source.replace('+ 1', '+ 2'));
    const candidate = await f.owner.requestPrepared(await f.owner.prepareModule(f.file));
    await expect(reproveLocalDevQueryProcessCandidate(candidate, f.graph, f.input)).resolves.toBe(candidate);

    let reached = false;
    ipc.publicationReadback = () => {
      reached = true;
      Object.assign(f.graph.metadata, { name: 'changed-during-pin-reproof' });
    };
    await expect(reproveLocalDevQueryProcessCandidate(candidate, f.graph, f.input)).rejects.toThrow('check=generation');
    expect(reached).toBe(true);
    expect(f.owner.observation().state).toBe('checkpoint-required');
  } finally { await f.close(); }
});


it('refuses destination drift between the actual publisher pin and its retained file table', async () => {
  const f = await publicationFixture();
  try {
    let observed = false;
    const changed = f.changed[0];
    if (!changed) throw new Error('NEUTRAL_CHANGED_ARTIFACT');
    const file = relative(changed.container.contextPath, changed.sourcePath);
    calls.beforePublishedInventory = async context => { observed = true; await writeFile(join(context, file), 'export const changedAfterPin = true;'); };
    await expect(f.publish()).rejects.toThrow('check=storage');
    expect(observed).toBe(true);
    expect(f.storage.observation()).toMatchObject({ completedPublications: 0, activePins: 0 });
  } finally { await f.close(); }
});


async function historicalBytesFixture() {
  const f = await processOwnerFixture({ requestTimeoutMs: 5_000 });
  await f.owner.initialize(); const source = f.source.replace('+ 1', '+ 2'); await writeFile(f.file, source);
  const candidate = await f.owner.request(localDevQueryBodyRequest(f.owner.session, 1, source));
  return { ...f, candidate };
}
it('retains historical publication bytes after a new source revision supersedes its preparation token', async () => {
  const f = await historicalBytesFixture();
  try {
    const reference = await captureLocalDevQueryPublicationBytes(f.candidate, f.graph, f.input);
    const source = f.source.replace('+ 1', '+ 3'); await writeFile(f.file, source);
    const next = await f.owner.request(localDevQueryBodyRequest(f.owner.session, 2, source));
    await expect(reproveLocalDevQueryProcessCandidate(f.candidate, f.graph, f.input)).rejects.toThrow('check=candidate');
    const old = await reproveLocalDevQueryPublicationBytes(reference, f.graph, f.input);
    expect(old).toEqual({ publication: f.candidate.publication }); expect(Object.keys(old)).toEqual(['publication']);
    expect(old.publication).not.toBe(next.publication);
    // Historical bytes must not claim to re-read current authored source.
    await rm(f.file);
    await expect(reproveLocalDevQueryPublicationBytes(reference, f.graph, f.input)).resolves.toEqual(old);
    await expect(reproveLocalDevQueryProcessCandidate(next, f.graph, f.input)).rejects.toThrow('check=file-absent');
    releaseLocalDevQueryPublicationBytes(reference); releaseLocalDevQueryPublicationBytes(reference);
    await expect(reproveLocalDevQueryPublicationBytes(reference, f.graph, f.input)).rejects.toThrow('check=byte-reference');
    expect(f.owner.observation().activeByteReferences).toBe(0);
  } finally { calls.beforeDescriptorRead = undefined; await f.close(); }
});
it('refuses copied historical handles and different graph/envelope before token field reads', async () => {
  const f = await historicalBytesFixture();
  try {
    const reference = await captureLocalDevQueryPublicationBytes(f.candidate, f.graph, f.input); let reads = 0;
    const proxy = new Proxy(reference, { get() { reads++; throw Error('NEUTRAL_NO_READ'); } });
    for (const value of [{ ...reference }, proxy, undefined]) {
      await expect(reproveLocalDevQueryPublicationBytes(value, f.graph, f.input)).rejects.toThrow('check=byte-reference');
      expect(() => releaseLocalDevQueryPublicationBytes(value)).toThrow('check=byte-reference');
    }
    await expect(captureLocalDevQueryPublicationBytes({ ...f.candidate }, f.graph, f.input)).rejects.toThrow('check=candidate');
    await expect(reproveLocalDevQueryPublicationBytes(reference, { ...f.graph }, f.input)).rejects.toThrow('check=generation');
    await expect(reproveLocalDevQueryPublicationBytes(reference, f.graph, { ...f.input, profile: 'foreign' })).rejects.toThrow('check=generation');
    expect(reads).toBe(0); await f.owner.close();
    await expect(reproveLocalDevQueryPublicationBytes(reference, f.graph, f.input)).rejects.toThrow('check=byte-reference');
  } finally { await f.close(); }
});
it('requires actual current parent source before capturing a historical byte reference', async () => {
  const f = await historicalBytesFixture();
  try {
    await writeFile(f.file, `${f.source}\n// no current source match`);
    await expect(captureLocalDevQueryPublicationBytes(f.candidate, f.graph, f.input)).rejects.toThrow('check=file-digest');
    expect(f.owner.observation().activeByteReferences).toBe(0);
  } finally { await f.close(); }
});
it('rechecks historical actual file pins instead of treating the handle as immutable custody', async () => {
  const f = await historicalBytesFixture();
  try {
    const reference = await captureLocalDevQueryPublicationBytes(f.candidate, f.graph, f.input);
    const entry = f.candidate.publication.placements[0]?.placement.entrypoint; if (!entry) throw Error('NEUTRAL_ENTRY_REQUIRED');
    await writeFile(entry, 'export const tampered=true;');
    await expect(reproveLocalDevQueryPublicationBytes(reference, f.graph, f.input)).rejects.toThrow('CHECKPOINT_REQUIRED check=storage');
  } finally { await f.close(); }
});
it('bounds historical byte references by the host publication capacity and reuses released accounting', async () => {
  const f = await historicalBytesFixture();
  try {
    const references = [];
    for (let i = 0; i < publicationPolicy.maximumPlacements; i++) references.push(await captureLocalDevQueryPublicationBytes(f.candidate, f.graph, f.input));
    await expect(captureLocalDevQueryPublicationBytes(f.candidate, f.graph, f.input)).rejects.toThrow('check=byte-reference-capacity');
    expect(f.owner.observation()).toMatchObject({ activeByteReferences: publicationPolicy.maximumPlacements, maximumByteReferences: publicationPolicy.maximumPlacements });
    releaseLocalDevQueryPublicationBytes(references[0]); releaseLocalDevQueryPublicationBytes(references[0]);
    references.push(await captureLocalDevQueryPublicationBytes(f.candidate, f.graph, f.input));
    expect(f.owner.observation().activeByteReferences).toBe(publicationPolicy.maximumPlacements);
    for (const reference of references) releaseLocalDevQueryPublicationBytes(reference);
    expect(f.owner.observation().activeByteReferences).toBe(0);
  } finally { await f.close(); }
});
it.each(['close', 'release'] as const)('joins an accepted historical byte read across %s before releasing publisher storage', async action => { // typecast: Closed neutral action matrix.
  const f = await historicalBytesFixture(); let release: () => void = () => {}, entered: () => void = () => {};
  const held = new Promise<void>(resolve => { release = resolve; }), reading = new Promise<void>(resolve => { entered = resolve; });
  let checking: Promise<unknown> | undefined;
  try {
    const reference = await captureLocalDevQueryPublicationBytes(f.candidate, f.graph, f.input);
    ipc.publicationReadback = async () => { entered(); await held; };
    checking = reproveLocalDevQueryPublicationBytes(reference, f.graph, f.input); void checking.catch(() => {}); await reading;
    expect(f.owner.observation().activeByteReads).toBe(1);
    await expect(reproveLocalDevQueryPublicationBytes(reference, f.graph, f.input)).rejects.toThrow('check=byte-reference-busy');
    if (action === 'release') releaseLocalDevQueryPublicationBytes(reference);
    let joined = false; const closing = f.owner.close().then(() => { joined = true; });
    await vi.waitFor(() => expect(f.stats().retirements).toBe(1));
    expect(joined).toBe(false); expect(await readdir(join(f.root, 'dev-query-publications'))).toContain('.publisher-lock');
    release(); await expect(checking).rejects.toThrow('check=byte-reference'); await closing;
    expect(f.owner.observation()).toMatchObject({ state: 'closed', activeByteReferences: 0, activeByteReads: 0 });
    expect(await readdir(join(f.root, 'dev-query-publications'))).not.toContain('.publisher-lock');
  } finally { release(); await checking?.catch(() => {}); await f.close(); }
});
it('a historical byte reference proves no compiler liveness or current request after a transport failure', async () => {
  const f = await historicalBytesFixture();
  try {
    const reference = await captureLocalDevQueryPublicationBytes(f.candidate, f.graph, f.input); f.stop();
    expect(f.owner.observation().state).toBe('checkpoint-required'); expect(f.stats().alive).toBe(false);
    await expect(reproveLocalDevQueryProcessCandidate(f.candidate, f.graph, f.input)).rejects.toThrow('check=closed');
    await expect(reproveLocalDevQueryPublicationBytes(reference, f.graph, f.input)).resolves.toEqual({ publication: f.candidate.publication });
    await f.owner.close();
    await expect(reproveLocalDevQueryPublicationBytes(reference, f.graph, f.input)).rejects.toThrow('check=byte-reference');
  } finally { await f.close(); }
});

it('read-only publication integrity checks do not consume another publication reservation', async () => {
  const f = await publicationFixture();
  try {
    const published = await f.publish(); expect(f.storage.observation().accepted).toBe(1);
    for (let i = 0; i < 3; i++) await published.assertCurrent();
    expect(f.storage.observation()).toMatchObject({ accepted: 1, pending: 0, completedPublications: 1 });
    const next = await f.publish();
    expect(f.storage.observation()).toMatchObject({ accepted: 2, completedPublications: 2 });
    await next.assertCurrent(); expect(f.storage.observation().accepted).toBe(2);
  } finally { await f.close(); }
});

it('bounds the outstanding read-only publication queue and joins it without another publication', async () => {
  const f = await publicationFixture(); let release: () => void = () => {}, entered: () => void = () => {};
  const held = new Promise<void>(resolve => { release = resolve; }), reading = new Promise<void>(resolve => { entered = resolve; });
  const reads: Promise<void>[] = [];
  try {
    const published = await f.publish();
    const placement = published.placements[0]?.placement;
    if (!placement) throw new Error('Missing published query');
    // Force a content read while preserving the published bytes.
    await utimes(placement.entrypoint, 1, 1);
    calls.beforeDescriptorRead = async () => { entered(); await held; };
    for (let i = 0; i < f.storage.observation().maximumRequests; i++) {
      const read = published.assertCurrent(); void read.catch(() => {}); reads.push(read);
    }
    await reading;
    expect(f.storage.observation()).toMatchObject({ accepted: 1, pending: f.storage.observation().maximumRequests });
    await expect(published.assertCurrent()).rejects.toThrow('check=capacity');
    // Account-release makes queued checks refuse before I/O. Only the first
    // actual file read is held; the test does not hash the files 1024 times.
    published.release(); let joined = false; const closing = f.storage.close().then(() => { joined = true; });
    await Promise.resolve(); expect(joined).toBe(false);
    release(); expect((await Promise.allSettled(reads)).every(row => row.status === 'rejected')).toBe(true); await closing;
    expect(f.storage.observation()).toMatchObject({ state: 'closed', accepted: 1, pending: 0 });
  } finally { release(); await Promise.allSettled(reads); await f.close(); }
});

it.each([1, 2])('joins the fixed boot closure guard at request proof %i and withholds validated-stage on loss', async failureAt => {
  const f = await compilerBootFixture(); let staged = 0;
  let retained: Parameters<Parameters<typeof withLocalDevQueryCompilerProducer>[1]['retain']>[0] | undefined;
  try {
    await withLocalDevQueryCompilerProducer(f.input, { modulePath: f.file, baselineSource: f.source, queryNodeId: f.node.id, session: f.session,
      retain: owner => { retained = owner; }, onStaged: async frame => { staged++; return localDevQueryStageExchange('advance-stage', frame, f.digest); } }, async owner => {
      const builds = calls.rebuilt; boot.closureFailureAt = failureAt; await writeFile(f.file, f.source.replace('+ 1','+ 2'));
      await expect(owner.request(localDevQueryBodyRequest(f.session,1,f.source.replace('+ 1','+ 2')))).rejects.toThrow('LOCAL_DEV_DISCOVERY_CLOSURE_CHECKPOINT_REQUIRED check=digest');
      if (failureAt === 1) expect(calls.rebuilt).toBe(builds); // Fail before emitting changed bytes.
      expect(staged).toBe(failureAt === 1 ? 0 : 1);
    });
    expect(boot.closureChecks).toBe(failureAt); expect(boot.closureCloses).toBe(1);
    expect(retained?.observation().state).toBe('closed'); expect(calls.disposed).toBe(calls.created);
  } finally { await retained?.close(); await f.close(); }
});
it('keeps closure observation alive until accepted producer work joins during boot close', async () => {
  const f = await compilerBootFixture(); let release = () => {}, entered = () => {};
  const held = new Promise<void>(resolve => { release = resolve; }), reached = new Promise<void>(resolve => { entered = resolve; });
  let retained: Parameters<Parameters<typeof withLocalDevQueryCompilerProducer>[1]['retain']>[0] | undefined;
  try {
    await withLocalDevQueryCompilerProducer(f.input, { modulePath: f.file, baselineSource: f.source, queryNodeId: f.node.id, session: f.session,
      retain: owner => { retained = owner; }, onStaged: async frame => localDevQueryStageExchange('advance-stage',frame,f.digest) }, async owner => {
      await writeFile(f.file,f.source.replace('+ 1','+ 2'));
      boot.closureDuring = async () => { if (boot.closureChecks === 1) { entered(); await held; } };
      const request = owner.request(localDevQueryBodyRequest(f.session,1,f.source.replace('+ 1','+ 2'))); await reached;
      let closed = false; const closing = owner.close().then(() => { closed = true; });
      expect(boot.closureCloses).toBe(0); expect(closed).toBe(false);
      release(); await expect(request).resolves.toMatchObject({ kind: 'validated-stage' }); await closing;
      expect(boot.closureChecks).toBe(2); expect(boot.closureCloses).toBe(1);
    });
  } finally { release(); await retained?.close(); await f.close(); }
});

it('retains before baseline closure initialization and rejoins its handle when the closure refuses', async () => {
  const f = await compilerBootFixture(); let used = false;
  let retained: Parameters<Parameters<typeof withLocalDevQueryCompilerProducer>[1]['retain']>[0] | undefined;
  try {
    boot.closureInitializationFailure = true;
    await expect(withLocalDevQueryCompilerProducer(f.input, { modulePath: f.file, baselineSource: f.source, queryNodeId: f.node.id, session: f.session,
      retain: owner => { expect(boot.closureInitializations).toBe(0); retained = owner; },
      onStaged: async () => { throw Error('NEUTRAL_UNEXPECTED_STAGE'); } }, async () => { used = true; })).rejects.toThrow('check=external');
    expect(used).toBe(false); expect(calls.created).toBe(0); expect(boot.closureCloses).toBe(1);
    expect(retained?.observation().state).toBe('closed');
  } finally { await retained?.close(); await f.close(); }
});


it('retires the fixed query writer without releasing historical bytes or publication storage before app users join',async () => {
  const f=await historicalBytesFixture();
  try {
    const reference=await captureLocalDevQueryPublicationBytes(f.candidate,f.graph,f.input);
    const retiring=f.owner.retireCompiler();expect(f.owner.retireCompiler()).toBe(retiring);await retiring;
    expect(f.stats()).toMatchObject({retirements:1,alive:false});
    expect(f.owner.observation()).toMatchObject({state:'checkpoint-required',retirement:'confirmed',activeByteReferences:1});
    await expect(reproveLocalDevQueryProcessCandidate(f.candidate,f.graph,f.input)).rejects.toThrow('CHECKPOINT_REQUIRED');
    await expect(reproveLocalDevQueryPublicationBytes(reference,f.graph,f.input)).resolves.toEqual({publication:f.candidate.publication});
    expect(await readdir(join(f.root,'dev-query-publications'))).toContain('.publisher-lock');
    await expect(f.owner.request(localDevQueryBodyRequest(f.owner.session,2,f.source.replace('+ 1','+ 3')))).rejects.toThrow('check=closed');
    releaseLocalDevQueryPublicationBytes(reference);await f.owner.close();
    expect(await readdir(join(f.root,'dev-query-publications'))).not.toContain('.publisher-lock');
    expect(f.stats().retirements).toBe(1);
  } finally {await f.close();}
});
it('keeps the publisher on uncertain writer retirement and does not claim storage close',async () => {
  const f=await historicalBytesFixture();
  try {
    const reference=await captureLocalDevQueryPublicationBytes(f.candidate,f.graph,f.input);f.options.uncertainRetirement=true;
    const retiring = f.owner.retireCompiler();
    const error = await retiring.catch((cause: unknown) => cause);
    expect(error).toMatchObject({ message: 'LOCAL_DEV_QUERY_REQUEST_CHECKPOINT_REQUIRED check=close-incomplete',
      cause: { message: 'NEUTRAL_RETIREMENT_UNCONFIRMED', stack: expect.stringContaining('NEUTRAL_RETIREMENT_UNCONFIRMED') } });
    expect(f.owner.retireCompiler()).toBe(retiring);
    expect(f.owner.observation()).toMatchObject({state:'checkpoint-required',retirement:'unconfirmed',activeByteReferences:1});
    expect(await readdir(join(f.root,'dev-query-publications'))).toContain('.publisher-lock');
    releaseLocalDevQueryPublicationBytes(reference);
    await expect(f.owner.close()).rejects.toMatchObject({ message: 'LOCAL_DEV_QUERY_REQUEST_CHECKPOINT_REQUIRED check=close-incomplete', cause: error });
    expect(await readdir(join(f.root,'dev-query-publications'))).toContain('.publisher-lock');
  } finally {await f.close();}
});
it('joins a held query initialization through writer retirement without freeing publication storage',async () => {
  const f=await processOwnerFixture({holdReady:true});
  try {
    const starting=f.owner.initialize();void starting.catch(()=>{});await vi.waitFor(()=>expect(f.stats().launches).toBe(1));
    await f.owner.retireCompiler();await expect(starting).rejects.toThrow('CHECKPOINT_REQUIRED');
    expect(f.owner.observation()).toMatchObject({state:'checkpoint-required',retirement:'confirmed'});
    expect(await readdir(join(f.root,'dev-query-publications'))).toContain('.publisher-lock');
    await f.owner.close();expect(await readdir(join(f.root,'dev-query-publications'))).not.toContain('.publisher-lock');
  } finally {await f.close();}
});

it.each(artifactWitnessMisses)('forwards each closed witness miss %s from actual boot catch and still joins the refused producer', async miss => {
  const f = await compilerBootFixture(), phases: string[] = [];
  let used = false;
  try {
    boot.closureWitnessMiss = miss;
    await expect(withLocalDevQueryCompilerProducer(f.input, { modulePath: f.file, baselineSource: f.source,
      queryNodeId: f.node.id, session: f.session, retain: () => {}, onPhase: value => { phases.push(value); },
      onStaged: async () => { throw Error('NEUTRAL_UNEXPECTED_STAGE'); } }, async () => { used = true; }))
      .rejects.toThrow('LOCAL_DEV_DISCOVERY_CLOSURE_CHECKPOINT_REQUIRED check=witness');
    expect(phases).toEqual(['source-reproof', 'source-module-baseline', 'source-closure', `source-closure-witness-${miss}`]);
    expect(used).toBe(false); expect(calls.created).toBe(0); expect(boot.closureCloses).toBe(1);
  } finally { await f.close(); }
});

it('reports closed boot phases through genuine producer initialization and stops at a refused closure',async()=>{
  const f=await compilerBootFixture(),phases:string[]=[];
  try {
    await withLocalDevQueryCompilerProducer(f.input,{modulePath:f.file,baselineSource:f.source,queryNodeId:f.node.id,session:f.session,
      retain:()=>{},onPhase:value=>{phases.push(value);},onStaged:async()=>{throw Error('NEUTRAL_UNEXPECTED_STAGE');}},async()=>{});
    expect(phases).toEqual(['source-reproof','source-module-baseline','source-closure','source-currentness']);
    phases.length=0;boot.closureInitializationFailure=true;
    await expect(withLocalDevQueryCompilerProducer(f.input,{modulePath:f.file,baselineSource:f.source,queryNodeId:f.node.id,session:f.session,
      retain:()=>{},onPhase:value=>{phases.push(value);},onStaged:async()=>{throw Error('NEUTRAL_UNEXPECTED_STAGE');}},async()=>{})).rejects.toThrow('check=external');
    expect(phases).toEqual(['source-reproof','source-module-baseline','source-closure','source-closure-external']);
  }finally{await f.close();}
});

// The compiler-only gate must allocate the issuer-style root before the
// parent publisher. Reproduces a pre-spawn failure without any host bridge.
it('requires a preallocated private warm root before parent publication setup', async () => {
  const root=await mkdtemp(join(tmpdir(), 'neutral-warm-root-contract-')),warm=join(root,'warm');
  const policy={maximumPlacements:4,maximumOutputs:32,maximumOutputBytes:16*1024*1024,maximumStoredBytes:64*1024*1024};
  let owner:Awaited<ReturnType<typeof createLocalDevQueryPublicationOwner>>|undefined;
  try{
    await expect(createLocalDevQueryPublicationOwner(warm,policy)).rejects.toThrow('LOCAL_DEV_QUERY_PUBLICATION_CHECKPOINT_REQUIRED check=private-root');
    await expect(lstat(warm)).rejects.toMatchObject({code:'ENOENT'});
    await mkdir(warm,{mode:0o700});
    expect((await lstat(warm)).mode&0o777).toBe(0o700);
    owner=await createLocalDevQueryPublicationOwner(warm,policy);
    expect(owner.observation()).toMatchObject({state:'open',activePins:0,completedPublications:0});
    await owner.close();expect(owner.observation().state).toBe('closed');
    expect(ipc.launch).toBeUndefined();
  }finally{await owner?.close();await rm(root,{recursive:true,force:true});}
});

it('retains a bound startup observation without granting Ready, consuming a revision or releasing custody',async()=>{
  const f=await processOwnerFixture({startupPhase:'warm-watchdog-handoff',holdReady:true});
  try{
    const pending=f.owner.initialize();void pending.catch(()=>{});
    await vi.waitFor(()=>expect(f.owner.observation()).toMatchObject({state:'initializing',compilerStartupPhase:'warm-watchdog-handoff',revision:0,completed:0,retirement:'unconfirmed'}));
    await expect(f.owner.request(localDevQueryBodyRequest(f.owner.session,1,f.source))).rejects.toThrow('check=closed');
    await f.owner.close();await expect(pending).rejects.toThrow('CHECKPOINT_REQUIRED');
    expect(f.owner.observation()).toMatchObject({state:'closed',compilerStartupPhase:'warm-watchdog-handoff',retirement:'confirmed'});
  }finally{await f.close();}
});
it('a wrong-session startup packet fails closed and cannot move initialization to Ready',async()=>{
  const f=await processOwnerFixture({holdReady:true});
  try{
    const pending=f.owner.initialize();void pending.catch(()=>{});await vi.waitFor(()=>expect(f.stats().launches).toBe(1));
    f.send(localDevQueryStartupPacket({...f.owner.session,nonce:'b'.repeat(64)},'compiler-unit-open'));
    await expect(pending).rejects.toThrow('check=exchange');expect(f.owner.observation()).toMatchObject({state:'checkpoint-required',compilerStartupPhase:'not-observed'});
  }finally{await f.close();}
});
it('startup data after Ready is not accepted as continued startup or a request result',async()=>{
  const f=await processOwnerFixture();
  try{await f.owner.initialize();f.send(localDevQueryStartupPacket(f.owner.session,'compiler-unit-open'));expect(f.owner.observation()).toMatchObject({state:'checkpoint-required',completed:0,compilerStartupPhase:'not-observed'});}finally{await f.close();}
});

it('a correlated deadline-imminent advisory never fails or grants Ready, but retiring is terminal',async()=>{
 const f=await processOwnerFixture();try{await f.owner.initialize();const notice={kind:'termination-notice',stage:'imminent',reason:'proof-deadline',index:6} as const;
 f.send(localDevQueryProcessWatchdog(f.owner.session,notice));expect(f.owner.observation()).toMatchObject({state:'open',completed:0,compilerWatchdog:notice});
 f.send(localDevQueryProcessWatchdog(f.owner.session,{...notice,stage:'retiring'}));expect(f.owner.observation()).toMatchObject({state:'checkpoint-required',compilerWatchdog:{stage:'retiring',reason:'proof-deadline',index:6},retirement:'unconfirmed'});
 await f.owner.close();expect(f.owner.observation()).toMatchObject({state:'closed',retirement:'confirmed'});
 }finally{await f.close();}
});


it('retains a startup watchdog gap while the same owner joins retirement', async () => {
  const fixture = await processOwnerFixture({ holdReady: true });
  try {
    const pending = fixture.owner.initialize();
    void pending.catch(() => {});
    await vi.waitFor(() => expect(fixture.owner.observation().compilerInitializationStep).toBe('ready-wait'));
    const notice = { kind: 'termination-notice', stage: 'retiring', reason: 'observation-gap', index: 0,
      observationGap: { firstCheck: 'probe-timeout', check: 'probe-age-bound' } } as const;
    fixture.send(localDevQueryProcessWatchdog(fixture.owner.session, notice));
    fixture.send(localDevQueryProcessWatchdog(fixture.owner.session, {
      kind: 'termination-notice', stage: 'retiring', reason: 'observation-gap', index: 0,
    }));
    await expect(pending).rejects.toThrow('check=exchange');
    expect(fixture.owner.observation()).toMatchObject({
      state: 'checkpoint-required', compilerWatchdog: notice, retirement: 'unconfirmed',
    });
    await fixture.owner.close();
    expect(fixture.owner.observation()).toMatchObject({
      state: 'closed', compilerWatchdog: notice, retirement: 'confirmed',
    });
  } finally { await fixture.close(); }
});

// Producer WIRING/ordering only: inert esbuild and an explicitly held final
// boundary. The execution-unit suite separately rehashes real owned files.
it.each([false,true])('producer joins the request boundary before reply/completed accounting (final refusal=%s)', async refuses => {
  let release=()=>{},atFinal=()=>{};
  const held=new Promise<void>(resolve=>{release=resolve;}),finalStarted=new Promise<void>(resolve=>{atFinal=resolve;});
  const boundary=vi.spyOn(runtimeFootprintScope,'withLocalDevCompilerUnitRequestBoundary').mockImplementation(async use=>{
    const value=await use();atFinal();await held;
    if(refuses)throw new Error('NEUTRAL_FINAL_UNIT_PROOF_REFUSAL');
    return value;
  });
  const f=await stagingProducerFixture(async staged=>localDevQueryStageExchange('advance-stage',staged,`sha256:${'d'.repeat(64)}`));
  try{
    await f.producer.initialize();expect(boundary).not.toHaveBeenCalled();
    await writeFile(f.file,f.source.replace('+ 1','+ 2'));
    let escaped=false;
    const pending=f.request().then(reply=>{escaped=true;return reply;});
    // Attach rejection handling before releasing the deliberately held boundary.
    const outcome=refuses?expect(pending).rejects.toThrow('check=preparation'):expect(pending).resolves.toMatchObject({kind:'validated-stage'});
    await vi.waitFor(()=>expect(boundary).toHaveBeenCalledTimes(1));await finalStarted;
    expect(escaped).toBe(false);
    expect(f.producer.observation()).toMatchObject({completed:0,busy:true});
    release();await outcome;
    expect(escaped).toBe(!refuses);
    expect(f.producer.observation()).toMatchObject({completed:refuses?0:1,busy:false,state:refuses?'checkpoint-required':'open'});
  }finally{release();boundary.mockRestore();await f.close();}
});

it('records completed child numeric phases in the active request observation rather than the completed prime scope',async()=>{
 const f=await processOwnerFixture(),prime=createCompilationObservation(),update=createCompilationObservation();
 try {
  await prime.run(()=>f.owner.initialize());const before=prime.snapshot();const source=f.source.replace('+ 1','+ 2');await writeFile(f.file,source);
  await update.run(()=>f.owner.request(localDevQueryBodyRequest(f.owner.session,1,source)));
  const child=update.snapshot().compilerProcess?.observation;expect(child?.state).toBe('complete');expect(child?.phases.length).toBeGreaterThan(0);expect(child?.phases.every(row=>row.active===0&&row.failures===0)).toBe(true);
  expect(prime.snapshot().compilerProcess).toEqual(before.compilerProcess);expect(f.owner.observation()).toMatchObject({completed:1});
 }finally{await f.close();}
});
it.each(['duplicate','wrong-session'] as const)('refuses %s timing packets without producing a candidate',async mode=>{
 const f=await processOwnerFixture({observationMode:mode});
 try {
  await f.owner.initialize();const source=f.source.replace('+ 1','+ 2');await writeFile(f.file,source);
  const request = f.owner.request(localDevQueryBodyRequest(f.owner.session,1,source));
  await expect(request).rejects.toThrow('check=exchange');
  const cause = await request.catch(error => error);
  expect(localRuntimeQueryCompilerRequestFailure(cause)).toMatchObject({ check: 'exchange', exchangeSite: 'invalid-observation',
    exchange: { childStep: 'unit-after', staged: true, terminal: false } });
  expect(f.owner.observation()).toMatchObject({completed:0,state:'checkpoint-required'});
 }finally{await f.close();}
});
it('retains the first owning warm host failure and its original cause while the request is active', async () => {
  const f = await processOwnerFixture({ holdStepAt: 'unit-before' });
  try {
    await f.owner.initialize();
    const source = f.source.replace('+ 1', '+ 2'); await writeFile(f.file, source);
    const request = f.owner.request(localDevQueryBodyRequest(f.owner.session, 1, source));
    const failure = request.catch(cause => cause);
    await vi.waitFor(() => expect(f.steps()).toContain('unit-before'));
    const original = Object.assign(new Error('NEUTRAL_HOST_FAILURE'), {
      code: 'LOCAL_RUNTIME_COMPILER_PROCESS_EXITED', exitCode: 1, signal: null,
    });
    f.failHost(original);
    f.failHost(Object.assign(new Error('NEUTRAL_LATE_FAILURE'), { code: 'LOCAL_RUNTIME_COMPILER_PROCESS_CANCELLED' }));
    await expect(request).rejects.toThrow('check=exchange');
    const cause = await failure;
    expect(cause.cause).toBe(original);
    const diagnostic = localRuntimeQueryCompilerRequestFailure(cause);
    expect(diagnostic).toEqual({ code: 'LOCAL_DEV_QUERY_REQUEST_CHECKPOINT_REQUIRED', check: 'exchange',
      exchangeSite: 'host-failure', exchange: { childStep: 'unit-before', staged: false, advanceJoined: false, terminal: false },
      compilerHostFailure: { code: 'LOCAL_RUNTIME_COMPILER_PROCESS_EXITED', exitCode: 1, signal: null } });
    expect(localRuntimeQueryCompilerRequestFailure({ ...diagnostic })).toBeUndefined();
    expect(f.owner.observation()).toMatchObject({ state: 'checkpoint-required', completed: 0 });
  } finally { await f.close(); }
});
it('retains the warm host failure that interrupts the parent final output check', async () => {
  const f = await processOwnerFixture();
  const original = Object.assign(new Error('NEUTRAL_HOST_FAILURE_DURING_READBACK'), {
    code: 'LOCAL_RUNTIME_COMPILER_PROCESS_EXITED', exitCode: 1, signal: null,
  });
  try {
    await f.owner.initialize();
    ipc.publicationReadback = checks => { if (checks === 2) f.failHost(original); };
    const source = f.source.replace('+ 1', '+ 2'); await writeFile(f.file, source);
    const request = f.owner.request(localDevQueryBodyRequest(f.owner.session, 1, source));
    await expect(request).rejects.toThrow('check=exchange');
    await request.catch((cause: unknown) => {
      if (!(cause instanceof Error)) throw cause;
      expect(cause.cause).toBe(original);
      expect(localRuntimeQueryCompilerRequestFailure(cause)).toMatchObject({
        check: 'exchange', exchangeSite: 'host-failure',
        exchange: { staged: true, advanceJoined: true, terminal: true },
      });
    });
    expect(f.owner.observation()).toMatchObject({ state: 'checkpoint-required', completed: 0 });
  } finally { await f.close(); }
});

it('retains the correlated warm child refusal before the host reports retirement', async () => {
  const f = await processOwnerFixture({ holdStepAt: 'unit-before' });
  try {
    await f.owner.initialize();
    const source = f.source.replace('+ 1', '+ 2'); await writeFile(f.file, source);
    const request = f.owner.request(localDevQueryBodyRequest(f.owner.session, 1, source));
    const failure = request.catch(cause => cause);
    await vi.waitFor(() => expect(f.steps()).toContain('unit-before'));
    f.send(localDevQueryProcessRefusal(f.owner.session, 'request-loop'));
    await expect(request).rejects.toThrow('check=exchange');
    expect(localRuntimeQueryCompilerRequestFailure(await failure)).toEqual({
      code: 'LOCAL_DEV_QUERY_REQUEST_CHECKPOINT_REQUIRED', check: 'exchange', exchangeSite: 'child-refused', childRefusalPhase: 'request-loop',
      exchange: { childStep: 'unit-before', staged: false, advanceJoined: false, terminal: false },
    });
    expect(f.owner.observation()).toMatchObject({ state: 'checkpoint-required', completed: 0 });
  } finally { await f.close(); }
});
it.each(['drop','unencodable'] as const)('does not block validated output or issue timing when optional observation is %s',async observationMode=>{
 const f=await processOwnerFixture({observationMode}),update=createCompilationObservation();
 try {
  await f.owner.initialize();const source=f.source.replace('+ 1','+ 2');await writeFile(f.file,source);
  await update.run(()=>f.owner.request(localDevQueryBodyRequest(f.owner.session,1,source)));
  expect(f.owner.observation()).toMatchObject({completed:1});expect(update.snapshot().compilerProcess).toBeUndefined();
 }finally{await f.close();}
});

// Root producer transport below is in-process and esbuild remains the inert
// owned context above. No compiler child, authored module evaluation or native
// application is selected. Synthetic captures are not graph-origin evidence.
it('root producer preserves A while switching to B and while restoring A through the shared quiescent stage lifecycle',async()=>{
 const f=await localDevQueryBodyFixture({captureSibling:true}),sibling=f.siblingCapture;if(!sibling){await f.close();throw Error('NEUTRAL_CAPTURE');}
 const session:LocalDevQuerySession={apiVersion:localDevQueryRequestVersion,nonce:'a'.repeat(64),binding:'sha256:'+'b'.repeat(64)};
 const digest=(source:string)=>'sha256:'+createHash('sha256').update(source).digest('hex'),sources=(a:string,b:string)=>[{index:0,source:a,sourceDigest:digest(a)},{index:1,source:b,sourceDigest:digest(b)}];
 const text=async()=>(await Promise.all((await readdir(localDevQueryStageDirectory(f.root),{recursive:true})).filter(file=>file.endsWith('.generated.ts')).map(file=>readFile(join(localDevQueryStageDirectory(f.root),file),'utf8')))).join('\n');
 const frames:LocalDevQueryStageFrame[]=[],proofs:string[][]=[];let expectedA='+ 2',expectedB='ok: true';
 const producer=createLocalDevRootQueryProducer({graph:f.graph,applicationEntrypoint:f.file,privateRoot:f.root,modules:[{modulePath:f.file,baselineSource:f.source},{modulePath:sibling.file,baselineSource:sibling.source}],session,
 assertSourceClosure:async bodies=>{proofs.push(bodies.map(body=>body.sourceName).sort());},
 onStaged:async frame=>{frames.push(frame);const generated=await text();expect(generated).toContain(expectedA);expect(generated).toContain(expectedB);return localDevQueryStageExchange('advance-stage',frame,'sha256:'+'c'.repeat(64));}});
 try{await writeFile(f.file,f.source);await producer.initialize();const a=f.source.replace('+ 1','+ 2'),b=sibling.source.replace('ok: true','ok: false');await writeFile(f.file,a);
 await producer.request(localDevQueryRootBodyRequest(session,1,f.node.id,sources(a,sibling.source)));
 expectedB='ok: false';await writeFile(sibling.file,b);await producer.request(localDevQueryRootBodyRequest(session,2,f.other.id,sources(a,b)));
 expectedA='+ 1';await writeFile(f.file,f.source);await producer.request(localDevQueryRootBodyRequest(session,3,f.node.id,sources(f.source,b)));
 expect(frames.map(frame=>frame.revision)).toEqual([1,2,3]);expect(proofs).toHaveLength(6);for(const proof of proofs)expect(proof).toEqual([f.file,sibling.file].sort());expect(producer.observation()).toMatchObject({state:'open',completed:3});
 }finally{await producer.close();await f.close();}expect(calls.disposed).toBe(calls.created);
});
it('root producer withholds validated/completed after an unchanged module changes during its paused exchange',async()=>{
 const f=await localDevQueryBodyFixture({captureSibling:true}),sibling=f.siblingCapture;if(!sibling){await f.close();throw Error('NEUTRAL_CAPTURE');}
 const session:LocalDevQuerySession={apiVersion:localDevQueryRequestVersion,nonce:'a'.repeat(64),binding:'sha256:'+'b'.repeat(64)},row=(index:number,source:string)=>({index,source,sourceDigest:'sha256:'+createHash('sha256').update(source).digest('hex')});
 const producer=createLocalDevRootQueryProducer({graph:f.graph,applicationEntrypoint:f.file,privateRoot:f.root,modules:[{modulePath:f.file,baselineSource:f.source},{modulePath:sibling.file,baselineSource:sibling.source}],session,onStaged:async frame=>{await writeFile(sibling.file,sibling.source+'\n');return localDevQueryStageExchange('advance-stage',frame,'sha256:'+'c'.repeat(64));}});
 try{await writeFile(f.file,f.source);await producer.initialize();const a=f.source.replace('+ 1','+ 2');await writeFile(f.file,a);await expect(producer.request(localDevQueryRootBodyRequest(session,1,f.node.id,[row(0,a),row(1,sibling.source)]))).rejects.toThrow('check=file-digest');expect(producer.observation()).toMatchObject({state:'checkpoint-required',completed:0});await expect(producer.request(localDevQueryRootBodyRequest(session,2,f.node.id,[row(0,a),row(1,sibling.source)]))).rejects.toThrow('check=closed');}finally{await producer.close();await f.close();}
});

it('root parent independently selects B staging without republishing or releasing the earlier A bytes',async()=>{
 const f=await localDevQueryBodyFixture({splitSiblings:true,captureSibling:true}),sibling=f.siblingCapture;if(!sibling){await f.close();throw Error('NEUTRAL_CAPTURE');}
 const session:LocalDevQuerySession={apiVersion:localDevQueryRequestVersion,nonce:'a'.repeat(64),binding:'sha256:'+'b'.repeat(64)},modules=[{modulePath:f.file,baselineSource:f.source},{modulePath:sibling.file,baselineSource:sibling.source}],row=(index:number,source:string)=>({index,source,sourceDigest:'sha256:'+createHash('sha256').update(source).digest('hex')});
 let parent:Awaited<ReturnType<typeof createLocalDevQueryParent>>|undefined;
 const producer=createLocalDevRootQueryProducer({graph:f.graph,applicationEntrypoint:f.file,privateRoot:f.root,modules,session,onStaged:frame=>{if(!parent)throw Error('NEUTRAL_PARENT');return parent.staged(frame);}});
 calls.includeGeneratedCallbacks=true;
 const callbacks=(entrypoint:string)=>readFile(join(dirname(entrypoint),localQueryMemberOutput),'utf8');
 try{await writeFile(f.file,f.source);parent=await createLocalDevQueryParent({graph:f.graph,privateRoot:f.root,queryNodeId:f.node.id,rootModules:modules,session,publicationPolicy,onPublication:async frame=>({...session,kind:'advance',revision:frame.revision,outputDigest:frame.outputDigest})});await producer.initialize();
 expect(await readdir(f.root)).not.toContain('typekro');
 const a=f.source.replace('+ 1','+ 2'),b=sibling.source.replace('ok: true','ok: false');await writeFile(f.file,a);const first=await parent.request(localDevQueryRootBodyRequest(session,1,f.node.id,[row(0,a),row(1,sibling.source)]),request=>producer.request(request));const firstPlacement=first.publication.placements[0];if(!firstPlacement)throw Error('NEUTRAL_PLACEMENT');expect(firstPlacement.nodeId).toBe(f.gateway.id);expect(await callbacks(firstPlacement.placement.entrypoint)).toContain('input.value + 2');
 await writeFile(sibling.file,b);const second=await parent.request(localDevQueryRootBodyRequest(session,2,f.other.id,[row(0,a),row(1,b)]),request=>producer.request(request));const secondPlacement=second.publication.placements[0];if(!secondPlacement)throw Error('NEUTRAL_PLACEMENT');expect(secondPlacement.nodeId).not.toBe(firstPlacement.nodeId);expect(await callbacks(secondPlacement.placement.entrypoint)).toContain('ok: false');await first.publication.assertCurrent();await second.publication.assertCurrent();expect(await callbacks(firstPlacement.placement.entrypoint)).toContain('input.value + 2');expect(parent.observation().completed).toBe(2);
 }finally{await producer.close();await parent?.close();await f.close();}
});

it('root private adapter reads its own source, withholds the next proposal until metadata adoption and keeps historical A bytes across B',async()=>{
 const f=await processOwnerFixture({root:true}),sibling=f.siblingCapture;if(!sibling){await f.close();throw Error('NEUTRAL_CAPTURE');}let reference:Awaited<ReturnType<typeof captureLocalDevQueryPublicationBytes>>|undefined;
 try{await f.owner.initialize();await expect(f.owner.request(localDevQueryBodyRequest(f.owner.session,1,f.source))).rejects.toThrow('check=request');await writeFile(f.file,f.source.replace('+ 1','+ 2'));
 const prepared=await f.owner.prepareModule(f.file);expect(prepared.kind).toBe('parent-root-query-body-candidate');const first=await f.owner.requestPrepared(prepared);expect(first.parentBody.queryNodeId).toBe(f.node.id);expect(await f.owner.prepareModule(f.file)).toEqual({kind:'checkpoint-required',reason:'pending'});
 // Explicitly simulated post-Ready bookkeeping, not an API/Ready attestation.
 let fences=0;await f.owner.adoptSourceAfterReady(first,async()=>{fences++;});expect(fences).toBe(2);reference=await captureLocalDevQueryPublicationBytes(first,f.graph,f.input);
 await writeFile(sibling.file,sibling.source.replace('ok: true','ok: false'));const next=await f.owner.prepareModule(sibling.file);const second=await f.owner.requestPrepared(next);expect(second.parentBody.queryNodeId).toBe(f.other.id);expect(f.stats()).toMatchObject({launches:1,bodySends:2});await f.owner.adoptSourceAfterReady(second,async()=>{});expect(f.owner.observation().completed).toBe(2);await reproveLocalDevQueryPublicationBytes(reference,f.graph,f.input);await expect(reproveLocalDevQueryProcessCandidate(first,f.graph,f.input)).rejects.toThrow('check=candidate');
 }finally{if(reference)releaseLocalDevQueryPublicationBytes(reference);await f.close();}
});
it('attaches only the adopted entry digests to the next exact root request, including a restore', async () => {
  const f = await processOwnerFixture({ root: true });
  calls.includeGeneratedCallbacks = true;
  try {
    await f.owner.initialize();
    await writeFile(f.file, f.source.replace('+ 1', '+ 2'));
    const edited = await f.owner.requestPrepared(await f.owner.prepareModule(f.file));
    const [placement] = edited.publication.placements;
    if (!placement) throw Error('NEUTRAL_PLACEMENT');
    const digest = 'sha256:' + createHash('sha256').update(await readFile(placement.placement.entrypoint)).digest('hex');
    expect(previousLocalDevQueryServingArtifacts(edited)).toBeUndefined();
    await expect(f.owner.adoptSourceAfterReady({ ...edited }, async () => {})).rejects.toThrow('check=candidate');
    await f.owner.adoptSourceAfterReady(edited, async () => {});
    expect(previousLocalDevQueryServingArtifacts(edited)).toBeUndefined();

    await writeFile(f.file, f.source);
    const restored = await f.owner.requestPrepared(await f.owner.prepareModule(f.file));
    const [restoredPlacement] = restored.publication.placements;
    if (!restoredPlacement) throw Error('NEUTRAL_PLACEMENT');
    const restoredBytes = await readFile(restoredPlacement.placement.entrypoint);
    const restoredProgram = join(dirname(restoredPlacement.placement.entrypoint), localQueryMemberOutput);
    expect(await readFile(restoredProgram, 'utf8')).toContain('input.value + 1');
    expect('sha256:' + createHash('sha256').update(restoredBytes).digest('hex')).not.toBe(digest);
    const prior = previousLocalDevQueryServingArtifacts(restored);
    expect(prior).toEqual([{ nodeId: placement.nodeId, digest }]);
    expect(Object.isFrozen(prior)).toBe(true);
    expect(Object.isFrozen(prior?.[0])).toBe(true);
    expect(previousLocalDevQueryServingArtifacts({ ...restored })).toBeUndefined();
    expect(previousLocalDevQueryServingArtifacts(edited)).toBeUndefined();
    await f.owner.adoptSourceAfterReady(restored, async () => {});
  } finally { await f.close(); }
});

it('root private adapter joins a held source-adoption fence on close instead of dropping the accepted work',async()=>{
 const f=await processOwnerFixture({root:true});let release=()=>{},entered=()=>{};const gate=new Promise<void>(yes=>{release=yes;}),started=new Promise<void>(yes=>{entered=yes;});
 try{await f.owner.initialize();await writeFile(f.file,f.source.replace('+ 1','+ 2'));const prepared=await f.owner.prepareModule(f.file),candidate=await f.owner.requestPrepared(prepared);const adoption=f.owner.adoptSourceAfterReady(candidate,async()=>{entered();await gate;});void adoption.catch(()=>{});await started;let joined=false;const closing=f.owner.close().then(()=>{joined=true;});await Promise.resolve();expect(joined).toBe(false);release();await expect(adoption).rejects.toThrow('check=closed');await closing;expect(f.owner.observation().state).toBe('closed');}finally{release();await f.close();}
});


it('keeps the bootstrap wall advisory separate from warm startup phase without granting Ready',async()=>{
 const f=await processOwnerFixture({startupPhase:'warm-watchdog-handoff',holdReady:true});
 try{const pending=f.owner.initialize();void pending.catch(()=>{});
 await vi.waitFor(()=>expect(f.owner.observation().compilerStartupPhase).toBe('warm-watchdog-handoff'));
 f.send(localDevQueryStartupPacket(f.owner.session,'footprint-boot-wall-imminent'));
 expect(f.owner.observation()).toMatchObject({state:'initializing',compilerStartupPhase:'warm-watchdog-handoff',compilerBootstrapWallImminent:true,completed:0,retirement:'unconfirmed'});
 await f.owner.close();await expect(pending).rejects.toThrow('CHECKPOINT_REQUIRED');
 expect(f.owner.observation()).toMatchObject({state:'closed',compilerStartupPhase:'warm-watchdog-handoff',compilerBootstrapWallImminent:true,retirement:'confirmed'});
 }finally{await f.close();}
});


it.each(['parent-preparation','host-start','boot-send','ready-wait','complete'] as const)(
  'retains the parent initialization frontier %s through the real owner and joined inert close', async step => {
    const f = await processOwnerFixture({
      ...(step==='host-start'||step==='boot-send'?{initializationRefusal:step}:{}),
      ...(step==='ready-wait'?{holdReady:true}:{}),
    });
    let initializing: Promise<void> | undefined;
    try {
      expect(f.owner.observation().compilerInitializationStep).toBe('not-started');
      if (step==='parent-preparation') await writeFile(join(f.root,'dev-query-publications'),'neutral collision',{mode:0o600});
      initializing=f.owner.initialize(); void initializing.catch(()=>{});
      if (step==='ready-wait') {
        await vi.waitFor(()=>expect(f.owner.observation().compilerInitializationStep).toBe('ready-wait'));
        await f.owner.close(); await expect(initializing).rejects.toThrow('CHECKPOINT_REQUIRED');
      } else if (step==='complete') await initializing;
      else await expect(initializing).rejects.toThrow('CHECKPOINT_REQUIRED');
      expect(f.owner.observation().compilerInitializationStep).toBe(step);
      if (step==='parent-preparation') expect(f.stats().launches).toBe(0);
      else expect(f.stats().launches).toBe(1);
      await f.owner.close();
      expect(f.owner.observation()).toMatchObject({state:'closed',compilerInitializationStep:step});
    } finally { await f.close(); await initializing?.catch(()=>{}); }
  },
);

it.each([false, true])('keeps the first warm host exit and only its matching watchdog record (%s)', async matching => {
  const f = await processOwnerFixture({ startupPhase: 'baseline-emission', holdReady: true });
  const cause = Object.assign(new Error('NEUTRAL_HOST_EXIT'), {
    code: 'LOCAL_RUNTIME_COMPILER_PROCESS_EXITED', signal: 'SIGKILL',
  });
  const stack = cause.stack;
  try {
    const initializing = f.owner.initialize().catch((error: unknown) => error);
    await vi.waitFor(() => expect(f.owner.observation()).toMatchObject({
      compilerStartupPhase: 'baseline-emission', compilerInitializationStep: 'ready-wait',
    }));
    const maximumBytes = 128 * 1024 * 1024;
    expect(await writeLocalRuntimeCompilerMemoryDiagnostic(f.input.outDir, {
      apiVersion: LOCAL_RUNTIME_COMPILER_MEMORY_DIAGNOSTIC_API_VERSION, code: 'LOCAL_RUNTIME_COMPILER_GROUP_MEMORY_EXCEEDED',
      nonce: f.owner.session.nonce, binding: f.owner.session.binding, processId: matching ? 999_999 : 999_998,
      maximumBytes, observedBytes: maximumBytes + 1,
    })).toBe(true);
    f.failHost(cause);
    const failure = await initializing;
    expect(failure).toBeInstanceOf(Error);
    if (!(failure instanceof Error) || !(failure.cause instanceof Error)) throw new Error('NEUTRAL_HOST_CAUSE_MISSING');
    expect(failure.cause.cause).toBe(cause);
    expect(cause.stack).toBe(stack);
    await f.owner.close();
    const observed = f.owner.observation();
    expect(observed).toMatchObject({ state: 'closed', completed: 0, retirement: 'confirmed',
      compilerHostFailure: { code: 'LOCAL_RUNTIME_COMPILER_PROCESS_EXITED', signal: 'SIGKILL' } });
    expect(observed.compilerMemoryFailure).toEqual(matching
      ? { code: 'LOCAL_RUNTIME_COMPILER_GROUP_MEMORY_EXCEEDED', maximumBytes, observedBytes: maximumBytes + 1 }
      : undefined);
  } finally { await f.close(); }
});

// Actual reactive emitter and private-config coverage/file registration, inert
// bundler/discovery only. No identity constructor, application or provider runs.
it('forwards selected Local private configuration through warm boot instead of requiring a Kubernetes projection', async () => {
  const f = await compilerBootFixture(false, true);
  let retained: Parameters<Parameters<typeof withLocalDevQueryCompilerProducer>[1]['retain']>[0] | undefined;
  try {
    if (!f.privateConfiguration) throw Error('NEUTRAL_PRIVATE_CONFIGURATION');
    // The existing hydration scope alone cannot replace the emitter option.
    await expect(withNativePrivateConfigurationFiles(f.root, [f.privateConfiguration], () => emitGeneratedApplicationReactive({
      graph: f.graph, entrypoint: f.file, outDir: join(f.root, 'omitted-option'), executionTarget: 'local',
    }))).rejects.toThrow('requires an explicit Kubernetes projection');
    const state = await withLocalDevQueryCompilerProducer(f.input, {
      modulePath: f.file, baselineSource: f.source, queryNodeId: f.node.id, session: f.session,
      retain: owner => { retained = owner; }, onStaged: async frame => localDevQueryStageExchange('advance-stage', frame, f.digest),
    }, async owner => {
      const source = f.source.replace('+ 1', '+ 2');
      await writeFile(f.file, source);
      await owner.request(localDevQueryBodyRequest(f.session, 1, source));
      return owner.observation().state;
    });
    expect(state).toBe('open'); expect(retained?.observation().state).toBe('closed');
    expect(calls.created).toBeGreaterThan(0); expect(calls.disposed).toBe(calls.created);
    expect(boot.closureCloses).toBe(1);
  } finally { await retained?.close(); await f.close(); }
});

it.each(['missing', 'wrong-runtime'])('keeps actual Local private configuration coverage closed for %s input', async mode => {
  const f = await localDevQueryBodyFixture({ privateIdentity: true });
  try {
    const proof = f.privateConfiguration;
    if (!proof) throw Error('NEUTRAL_PRIVATE_CONFIGURATION');
    const privateConfiguration = mode === 'missing' ? [] : [{ ...proof, runtimeDigest: 'sha256:' + '0'.repeat(64) }];
    await expect(withNativePrivateConfigurationFiles(f.root, [proof], () => emitGeneratedApplicationReactive({
      graph: f.graph, entrypoint: f.file, outDir: join(f.root, 'invalid-coverage'), executionTarget: 'local', privateConfiguration,
    }))).rejects.toThrow(mode === 'missing' ? 'LOCAL_PRIVATE_CONFIGURATION_PROOF_MISSING' : 'LOCAL_PRIVATE_CONFIGURATION_RUNTIME_MISMATCH');
  } finally { await f.close(); }
});


const sharedColdTargets: readonly ('kubernetes' | 'aws')[] = ['kubernetes', 'aws'];
it.each(sharedColdTargets)('selects a bounded shared query pair on %s through the original producer', async executionTarget => {
  const f = await localDevQueryBodyFixture({ splitSiblings: true });
  try {
    calls.sharedOutputValue = 1; // Explicit inert SDK chunk fixture, never a real SDK call.
    const artifacts = await emitGeneratedApplicationReactive({ graph: f.graph, entrypoint: f.file,
      outDir: join(f.root, 'shared-' + executionTarget), executionTarget });
    expect(artifacts).toHaveLength(2);
    expect(observedBuilds.rows.map(row => ({ shared: row.shared, entries: row.entries }))).toEqual([{ shared: true, entries: 2 }]);
    expect(observedBuilds.rows[0]?.plugins).toContain('archimancy-handler-source-metadata');
    const sharedPaths = artifacts.map(artifact => {
      const module = artifact.container.executionFiles?.files.find(row => row.kind === 'module');
      if (!module) throw new Error('NEUTRAL_SHARED_MODULE');
      expect(artifact.container.executionFiles?.apiVersion).toBe('archimancy.runtimeExecutionFiles/v2alpha1');
      return join(artifact.container.contextPath, module.path);
    });
    expect(new Set(sharedPaths).size).toBe(1);
    const shared = sharedPaths[0]; if (!shared) throw new Error('NEUTRAL_SHARED_MODULE');
    expect((await lstat(shared)).nlink).toBe(1);
    expect(calls).toMatchObject({ cold: 1, created: 0 });
  } finally { await f.close(); }
});

const standaloneNativeTargets: readonly ('local' | 'aws-local')[] = ['local', 'aws-local'];
it.each(standaloneNativeTargets)('keeps each %s gateway in one build with a callback module for eligible Local gateways', async executionTarget => {
  const f = await localDevQueryBodyFixture({ splitSiblings: true });
  try {
    const artifacts = await withLocalQueryMemberEmission(() => emitGeneratedApplicationReactive({
      graph: f.graph, entrypoint: f.file, outDir: join(f.root, 'native-' + executionTarget), executionTarget,
    }));
    expect(artifacts).toHaveLength(2); expect(observedBuilds.rows.length).toBeGreaterThan(0);
    expect(observedBuilds.rows.every(row => row.entries === 1 && !row.shared)).toBe(true);
    expect(artifacts.some(artifact => artifact.container.executionFiles?.files.some(row =>
      row.kind === 'module' && row.path.endsWith('/' + localQueryMemberOutput)))).toBe(executionTarget === 'local');
  } finally { await f.close(); }
});

it('bundles retained OCI query gateways in one shared pass instead of packed single-file payloads', async () => {
  const f = await localDevQueryBodyFixture({ splitSiblings: true });
  try {
    const artifacts = await emitGeneratedApplicationReactive({ graph: f.graph, entrypoint: f.file,
      outDir: join(f.root, 'retained-oci'), executionTarget: 'kubernetes', packRetainedRuntime: true });
    expect(artifacts).toHaveLength(2);
    expect(observedBuilds.rows.map(row => ({ shared: row.shared, entries: row.entries }))).toEqual([{ shared: true, entries: 2 }]);
  } finally { await f.close(); }
});


it('selects shared outputs through the actual cold OCI stream processor batch', async () => {
  const original = reactiveProcessorGraphFixture('event', 2, 8);
  const processor = original.nodes.find(node => node.kind === 'streamProcessor');
  if (!processor || processor.kind !== 'streamProcessor') throw new Error('NEUTRAL_PROCESSOR');
  const graph = { ...original, nodes: [...original.nodes, { ...processor, id: 'streamProcessor.neutral-other', name: 'neutral-other', deployment: { ...processor.deployment, replicas: 2 } }] };
  const root = await mkdtemp(join(tmpdir(), 'neutral-oci-stream-pair-'));
  try {
    calls.sharedOutputValue = 1;
    const artifacts = await emitGeneratedApplicationReactive({ graph, entrypoint: import.meta.filename,
      outDir: join(root, 'reactive'), executionTarget: 'kubernetes' });
    expect(artifacts).toHaveLength(2);
    expect(observedBuilds.rows.map(row => ({ shared: row.shared, entries: row.entries }))).toEqual([{ shared: true, entries: 2 }]);
    expect(artifacts.every(artifact => artifact.kind === 'streamProcessorWorker'
      && artifact.container.executionFiles?.apiVersion === 'archimancy.runtimeExecutionFiles/v2alpha1')).toBe(true);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('keeps a single cold OCI gateway on the existing standalone output contract', async () => {
  const f = await localDevQueryBodyFixture();
  try {
    const artifacts = await emitGeneratedApplicationReactive({ graph: f.graph, entrypoint: f.file,
      outDir: join(f.root, 'single-oci'), executionTarget: 'kubernetes' });
    expect(artifacts).toHaveLength(1);
    expect(observedBuilds.rows.map(row => ({ shared: row.shared, entries: row.entries }))).toEqual([{ shared: false, entries: 1 }]);
    expect(artifacts[0]?.container.executionFiles?.apiVersion).toBe('archimancy.runtimeExecutionFiles/v1alpha1');
  } finally { await f.close(); }
});


it.each(['drop', 'duplicate', 'wrong-session'])('keeps child step DATA passive and exact-session bound: %s', async mode => {
  const stepMode = mode === 'drop' ? 'drop' : mode === 'duplicate' ? 'duplicate' : 'wrong-session';
  const f = await processOwnerFixture({ stepMode });
  try {
    await f.owner.initialize(); const source = f.source.replace('+ 1', '+ 2'); await writeFile(f.file, source);
    const result = f.owner.request(localDevQueryBodyRequest(f.owner.session, 1, source));
    if (mode === 'drop') await expect(result).resolves.toMatchObject({ kind: 'query-request-byte-publication-candidate' });
    else { await expect(result).rejects.toThrow('CHECKPOINT_REQUIRED'); expect(f.owner.observation().completed).toBe(0); }
    await f.owner.close(); expect(f.owner.observation()).toMatchObject({ state: 'closed', retirement: 'confirmed' });
    expect(calls.disposed).toBe(calls.created);
  } finally { await f.close(); }
});

it('joins a blocked child step write on close and never emits changed bytes after that close', async () => {
  const f = await processOwnerFixture({ holdStep: true }); let request: ReturnType<typeof f.owner.request> | undefined;
  try {
    await f.owner.initialize(); const baseline = calls.rebuilt, source = f.source.replace('+ 1', '+ 2'); await writeFile(f.file, source);
    request = f.owner.request(localDevQueryBodyRequest(f.owner.session, 1, source)); void request.catch(() => {});
    await vi.waitFor(() => expect(f.steps()).toEqual(['unit-before']));
    let joined = false; const closing = f.owner.close().then(() => { joined = true; });
    await vi.waitFor(() => expect(f.stats().alive).toBe(false));
    expect(joined).toBe(false); expect(calls.rebuilt).toBe(baseline);
    f.releaseStep(); await expect(request).rejects.toThrow('CHECKPOINT_REQUIRED'); await closing;
    expect(calls.rebuilt).toBe(baseline); expect(f.owner.observation()).toMatchObject({ state: 'closed', retirement: 'confirmed' });
  } finally { f.releaseStep(); await request?.catch(() => {}); await f.close(); }
});


it('identifies a retained-context rebuild at the actual parent deadline while the emitter awaits its inert build', async () => {
  const f = await processOwnerFixture({ requestTimeoutMs: 5000 }); let release: () => void = () => {};
  const held = new Promise<void>(resolve => { release = resolve; });
  let request: ReturnType<typeof f.owner.request> | undefined;
  try {
    await f.owner.initialize(); const source = f.source.replace('+ 1', '+ 2'); await writeFile(f.file, source);
    await f.owner.request(localDevQueryBodyRequest(f.owner.session, 1, source));
    const next = f.source.replace('+ 1', '+ 3');
    await writeFile(f.file, next);
    const previousSteps = f.steps().length;
    calls.release = () => held;
    const cause = await triggerRequestDeadlineWhen(
      () => {
        request = f.owner.request(localDevQueryBodyRequest(f.owner.session, 2, next));
        return request;
      },
      () => f.steps().slice(previousSteps).includes('emission-context-retained-rebuild'),
    );
    expect(localRuntimeQueryCompilerRequestFailure(cause)).toMatchObject({ check: 'timeout', frontier: 'reply',
      exchange: { childStep: 'emission-context-retained-rebuild', staged: false, advanceJoined: false, terminal: false } });
    expect(f.owner.observation().completed).toBe(1);
    expect(f.steps().slice(previousSteps)).not.toContain('emission-artifacts');
    release(); await f.owner.close();
    expect(f.owner.observation()).toMatchObject({ state: 'closed', retirement: 'confirmed' });
    expect(calls.disposed).toBe(calls.created);
  } finally { release(); await request?.catch(() => {}); await f.close(); }
});


it.each(['emission-preparation-identity', 'emission-preparation-callbacks', 'emission-preparation-queries', 'emission-preparation-entry', 'emission-preparation-resources', 'composition', 'source-before-publication', 'writer-quiescence', 'stage-preparation'] as const)(
  'retains the fixed %s checkpoint and joins its pending transport before close', async step => {
    const f = await processOwnerFixture({ holdStepAt: step, requestTimeoutMs: 5000 }); let request: ReturnType<typeof f.owner.request> | undefined;
    try {
      await f.owner.initialize(); const source = f.source.replace('+ 1', '+ 2'); await writeFile(f.file, source);
      const cause = await triggerRequestDeadlineWhen(
        () => {
          request = f.owner.request(localDevQueryBodyRequest(f.owner.session, 1, source));
          return request;
        },
        () => f.steps().includes(step),
      );
      expect(localRuntimeQueryCompilerRequestFailure(cause)).toMatchObject({ check: 'timeout', frontier: 'reply',
        exchange: { childStep: step, staged: false, advanceJoined: false, terminal: false } });
      expect(f.owner.observation().completed).toBe(0);
      let joined = false; const closing = f.owner.close().then(() => { joined = true; });
      await new Promise(resolve => setTimeout(resolve, 0)); expect(joined).toBe(false);
      f.releaseStep(); await closing;
      expect(f.owner.observation()).toMatchObject({ state: 'closed', retirement: 'confirmed' });
    } finally { f.releaseStep(); await request?.catch(() => {}); await f.close(); }
  });

it('emits the local-runtime operation catalog without source locations in the warm query producer', async () => {
  const f = await localDevQueryBodyFixture();
  const session: LocalDevQuerySession = { apiVersion: localDevQueryRequestVersion, nonce: 'a'.repeat(64), binding: 'sha256:' + 'b'.repeat(64) };
  const graphWithLocations = {
    ...f.graph,
    nodes: f.graph.nodes.map(node => node.kind === 'query'
      ? { ...node, sourceLocation: { file: f.file, line: 1, column: 1 } }
      : node),
  };
  let stagedGatewaySource: string | undefined;
  const producer = createLocalDevQueryProducer({
    graph: graphWithLocations,
    applicationEntrypoint: f.file,
    privateRoot: f.root,
    modulePath: f.file,
    baselineSource: f.source,
    queryNodeId: f.node.id,
    session,
    onStaged: async frame => {
      const stageDir = localDevQueryStageDirectory(f.root);
      const [gatewayDir] = (await readdir(stageDir)).filter(name => name !== 'shared');
      if (!gatewayDir) throw Error('NEUTRAL_STAGE_DIR');
      stagedGatewaySource = await readFile(join(stageDir, gatewayDir, 'gateway.generated.ts'), 'utf8');
      return localDevQueryStageExchange('advance-stage', frame, 'sha256:' + 'c'.repeat(64));
    },
  });
  try {
    await writeFile(f.file, f.source);
    await producer.initialize();
    const edited = f.source.replace('+ 1', '+ 2');
    await writeFile(f.file, edited);
    await producer.request(localDevQueryBodyRequest(session, 1, edited));
    expect(stagedGatewaySource).toBeDefined();
    // Cold local emission strips operation sourceLocation via applicationOperationCatalogForLocalRuntime;
    // the warm producer must emit the same catalog so cold and warm gateway bundles share identical bytes.
    expect(stagedGatewaySource).not.toContain('"sourceLocation"');
  } finally {
    await producer.close();
    await f.close();
  }
});

it('reuses stat-verified unchanged generated inputs and rewrites when disk bytes change', async () => {
  const f = await localDevQueryBodyFixture();
  const owner = createLocalDevReactiveBuildOwner({ graph: f.graph, applicationEntrypoint: f.file });
  const target = join(f.root, 'generated-input.ts');
  try {
    await owner.run(async () => {
      await writeLocalDevReactiveGeneratedInput(target, 'export const v = 1;\n', true);
    });
    const firstStat = await lstat(target, { bigint: true });
    await owner.run(async () => {
      await writeLocalDevReactiveGeneratedInput(target, 'export const v = 1;\n', true);
    });
    const secondStat = await lstat(target, { bigint: true });
    expect(secondStat.mtimeNs).toBe(firstStat.mtimeNs);
    expect(secondStat.ino).toBe(firstStat.ino);
    // External disk tampering must still be detected and overwritten.
    await writeFile(target, 'export const v = 999;\n');
    await owner.run(async () => {
      await writeLocalDevReactiveGeneratedInput(target, 'export const v = 1;\n', true);
    });
    expect(await readFile(target, 'utf8')).toBe('export const v = 1;\n');
  } finally {
    await owner.close();
    await f.close();
  }
});

it('prewarms the primary gateway in root query mode without advancing revision or completed counts', async () => {
  const f = await localDevQueryBodyFixture();
  const session: LocalDevQuerySession = { apiVersion: localDevQueryRequestVersion, nonce: 'a'.repeat(64), binding: 'sha256:' + 'b'.repeat(64) };
  let stagedCount = 0;
  const producer = createLocalDevRootQueryProducer({
    graph: f.graph,
    applicationEntrypoint: f.file,
    privateRoot: f.root,
    modules: [{ modulePath: f.file, baselineSource: f.source }],
    session,
    onStaged: async frame => {
      stagedCount++;
      return localDevQueryStageExchange('advance-stage', frame, 'sha256:' + 'c'.repeat(64));
    },
  });
  try {
    await writeFile(f.file, f.source);
    await producer.initialize();
    const createdBefore = calls.created;
    await producer.prewarm();
    expect(calls.created).toBeGreaterThan(createdBefore);
    expect(stagedCount).toBe(0);
    expect(producer.observation()).toMatchObject({ state: 'open', revision: 0, completed: 0, waitingForAdvance: false });
    const createdAfterPrewarm = calls.created;
    const edited = f.source.replace('+ 1', '+ 2');
    await writeFile(f.file, edited);
    await producer.request(localDevQueryRootBodyRequest(session, 1, f.node.id, [
      { index: 0, source: edited, sourceDigest: 'sha256:' + createHash('sha256').update(edited).digest('hex') },
    ]));
    expect(calls.created).toBe(createdAfterPrewarm);
    expect(producer.observation()).toMatchObject({ state: 'open', revision: 1, completed: 1 });
  } finally {
    await producer.close();
    await f.close();
  }
});
