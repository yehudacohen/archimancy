import type {LocalDevDiscoveryWitnessBound} from '../bundling/artifact-witness-bound.js';
import { openColdLocalDevRuntimeFootprint,closeColdLocalDevRuntimeFootprint } from './local-dev-runtime-footprint.js';
import { localDevDiscoveryClosureFailurePhase, type LocalDevQueryProcessFailurePhase } from './local-dev-query-failure-phases.js';
import { AsyncResource } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { withCompilerEmissionConcurrency } from '../emission-settlement.js';
import { withCapturedLocalApplicationWebArtifact } from '../application-host/local-web-artifact.js';
import { assertOwnedCompilerDiscoverySourceCurrent } from './entrypoint-discovery.js';
import { maximumLocalDevModuleBytes } from './local-dev-body-source-tracker.js';
import { observeLocalDevBodyModuleBaseline } from './local-dev-body-module-currentness.js';
import { createLocalDevDiscoveryClosure } from './local-dev-discovery-closure.js';
import {createLocalDevRootQueryProducer,createLocalDevQueryProducer } from './local-dev-query-producer.js';
import { withReprovedLocalRuntimeCompilerSource } from './local-runtime-compiler-emission.js';
import { snapshotLocalRuntimeCompilerEmissionDescriptor, type LocalRuntimeCompilerEmissionDescriptor } from './local-runtime-compiler-process.js';
import { snapshotNativePrivateConfigurationEmissionMetadata, withNativePrivateConfigurationFiles, withRetainedNativePrivateConfigurationFiles } from './native-private-configuration-files.js';
import { snapshotNativePrivateCredentialEmissionMetadataInput, withNativePrivateCredentialEmissionMetadata } from './native-private-credential-references.js';
import { localDevQueryRequestFailure as failure, readLocalDevQuerySession, type LocalDevQuerySession } from './local-dev-query-protocol.js';
import type { LocalDevQueryStageFrame } from './local-dev-query-stage.js';

type Producer = ReturnType<typeof createLocalDevQueryProducer>;
export type LocalDevQueryCompilerProducer = Pick<Producer, 'request' | 'observation' | 'close'> & Readonly<{ prewarm?: Producer['prewarm'] }>;

/** @internal Fixed warm compiler-host bootstrap. Reuses the
 * cold compiler's genuine discovery/snapshot comparisons, never a graph sent
 * over IPC. Boot is valid only while the selected baseline closure is current;
 * starting it after the authored edit requires a clean checkpoint instead.
 *
 * retain() must keep the handle before initialization. If close is uncertain,
 * the future child entry must retain custody until confirmed process retirement.
 * This function does not spawn, supervise or issue cold completion. */
export async function withLocalDevQueryCompilerProducer<T>(supplied: LocalRuntimeCompilerEmissionDescriptor, selection: {
  readonly modulePath: string; readonly baselineSource: string; readonly queryNodeId: string; readonly rootModules?:readonly Readonly<{modulePath:string;baselineSource:string}>[]; readonly session: LocalDevQuerySession;
  readonly onStaged: (frame: LocalDevQueryStageFrame) => Promise<unknown>;
  readonly retain: (owner: LocalDevQueryCompilerProducer) => void;
  readonly onPhase?: (phase: LocalDevQueryProcessFailurePhase, bound?: LocalDevDiscoveryWitnessBound) => void;
}, use: (owner: LocalDevQueryCompilerProducer) => Promise<T>): Promise<T> {
  // Snapshot the maintained bounded emission envelope before discovery/await.
  // It contains metadata, not protected-source read/effect/credential authority.
  const input = snapshotLocalRuntimeCompilerEmissionDescriptor(supplied);
  const { modulePath, baselineSource, queryNodeId, onStaged, retain } = selection;
  const session = readLocalDevQuerySession(selection.session);
  if (!session || typeof modulePath !== 'string' || typeof baselineSource !== 'string' || Buffer.byteLength(baselineSource) > maximumLocalDevModuleBytes
    || typeof retain !== 'function' || typeof use !== 'function' || (selection.onPhase !== undefined && typeof selection.onPhase !== 'function')) throw failure('input');
  const rootModules=selection.rootModules?.map(row=>Object.freeze({modulePath:row.modulePath,baselineSource:row.baselineSource}));
  const modules=rootModules??[{modulePath,baselineSource}],moduleDigests=modules.map(row=>({path:row.modulePath,digest:`sha256:${createHash('sha256').update(row.baselineSource).digest('hex')}`}));
  const observeModules=async()=>{const result=[];for(const row of moduleDigests)result.push(await observeLocalDevBodyModuleBaseline(row.path,row.digest));return result;};
  selection.onPhase?.('source-reproof');
  return withCompilerEmissionConcurrency(1, async () => {
    const runtimeFootprint=await openColdLocalDevRuntimeFootprint(input.runtimeFootprintBaseline,input.sourceBundleDigest);
    const operation = withReprovedLocalRuntimeCompilerSource(input, async ({ graph, snapshot }) => {
    selection.onPhase?.('source-module-baseline');
    const before=await observeModules();
    const privateConfiguration = snapshotNativePrivateConfigurationEmissionMetadata(input.privateConfiguration);
    const credentials = snapshotNativePrivateCredentialEmissionMetadataInput(input.privateCredentialMetadata);
    const retained = input.retainedPrivateConfiguration;
    const withConfiguration = <R>(run: () => Promise<R>) => retained
      ? withRetainedNativePrivateConfigurationFiles(retained.root, privateConfiguration, retained.files, run)
      : withNativePrivateConfigurationFiles(input.outDir, privateConfiguration, run);
    const emissionScope = <R>(run: () => Promise<R>) => withNativePrivateCredentialEmissionMetadata(credentials, () =>
      withConfiguration(() =>
        withCapturedLocalApplicationWebArtifact(input.entrypoint, snapshot.web, run).then(captured => captured.result)));
    const closure=createLocalDevDiscoveryClosure({entrypoint:input.entrypoint,privateRoot:input.outDir,...(rootModules?{modules:rootModules}:{modulePath,baselineSource}),sourceBundleDigest:input.sourceBundleDigest,runtimeFootprint});
    const shared={graph,applicationEntrypoint:input.entrypoint,privateRoot:input.outDir,session,onStaged,privateConfiguration,withEmissionScope:emissionScope,assertSourceClosure:closure.assertCurrent};
    const producer=rootModules?createLocalDevRootQueryProducer({...shared,modules:rootModules}):createLocalDevQueryProducer({...shared,modulePath,baselineSource,queryNodeId});
    let active = true, closing: Promise<void> | undefined;
    const close = () => {
      closing ??= (async () => {
        // Keep closure proof available to already-accepted producer work.
        const failures: unknown[] = [];
        try { await producer.close(); } catch (cause) { failures.push(cause); }
        try { await closure.close(); } catch (cause) { failures.push(cause); }
        if (failures.length) throw failure('close-incomplete', { cause: failures.length === 1
          ? failures[0] : new AggregateError(failures, 'Query producer and discovery closure retirement failed.', { cause: failures[0] }) });
      })();
      return closing;
    };
    // Bind under the live discovery/capture scopes: process message callbacks
    // registered later do not automatically inherit these AsyncLocalStorages.
    const owner: LocalDevQueryCompilerProducer = Object.freeze({ observation: producer.observation,
      request: AsyncResource.bind((value: unknown, onStep?: Parameters<Producer['request']>[1]) => active ? producer.request(value, onStep) : Promise.reject(failure('closed'))),
      ...(rootModules ? { prewarm: AsyncResource.bind(() => active ? producer.prewarm() : Promise.resolve()) } : {}),
      close: AsyncResource.bind(close) });
    let result: { readonly ok: true; readonly value: T } | { readonly ok: false; readonly cause: unknown };
    try {
      retain(owner); // Before baseline/context work; no async factory lost handle.
      selection.onPhase?.('source-closure');
      try { await closure.initialize(); }
      catch (cause) {
        // Read only the supplier owner's closed latch. Do not inspect the
        // exception, its message/stack/cause, or caller-selected payloads.
        const observation = closure.observation();
        const phase = localDevDiscoveryClosureFailurePhase(observation.failureCheck, observation.witnessFailure);
        if (phase) selection.onPhase?.(phase, observation.witnessBound);
        throw cause;
      }
      await producer.initialize();
      selection.onPhase?.('source-currentness');
      const after=await observeModules();
      if(before.some((row,index)=>{const next=after[index];return !next||row.realPath!==next.realPath||row.device!==next.device||row.inode!==next.inode;}))throw failure('module-currentness');
      await assertOwnedCompilerDiscoverySourceCurrent(input.entrypoint, input.sourceBundleDigest);
      result = { ok: true, value: await use(owner) };
    } catch (cause) { result = { ok: false, cause }; }
    finally { active = false; }
    // Join before returning either outcome. An incomplete join keeps the
    // retained handle and never authorizes a root/claim release.
    try { await owner.close(); } catch (cause) {
      // Retirement remains authoritative: never report a joined result. Keep
      // both original local failures without reading or transporting their
      // messages, stacks, getters or values across the child protocol.
      throw failure('close-incomplete', { cause: result.ok ? cause
        : new AggregateError([result.cause, cause], 'Query compilation and retirement failed.', { cause: result.cause }) });
    }
    if (!result.ok) throw result.cause;
    return result.value;
    });
    let outcome: { readonly ok: true; readonly value: T } | { readonly ok: false; readonly cause: unknown };
    try { outcome = { ok: true, value: await operation }; }
    catch (cause) { outcome = { ok: false, cause }; }
    try { await closeColdLocalDevRuntimeFootprint(runtimeFootprint); }
    catch (cause) {
      if (outcome.ok) throw cause;
      throw failure('close-incomplete', { cause: new AggregateError([outcome.cause, cause],
        'Query compilation and runtime footprint retirement failed.', { cause: outcome.cause }) });
    }
    if (!outcome.ok) throw outcome.cause;
    return outcome.value;
  });
}
