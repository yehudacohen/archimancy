import { localDevQueryRequestSteps, readLocalDevQueryRequestStep, type LocalDevQueryRequestStep } from './local-dev-query-request-step.js';
import type { CompilerFailureCause } from './compiler-failure-cause.js';
import { localDevWarmRequestProof, localDevWarmRequestSyncProof } from './local-dev-warm-request.js';
import { awaitLocalDevQueryDeadline, retainLocalRuntimeQueryCompilerExchangeFailure, retainLocalRuntimeQueryCompilerRequestTimeout, type LocalDevQueryExchangeFailureSite } from './local-query-compiler-request-failure.js';
import type {LocalDevDiscoveryWitnessBound} from '../bundling/artifact-witness-bound.js';
import { randomBytes } from 'node:crypto';
import { dirname, relative, sep } from 'node:path';
import { inspect } from 'node:util';
import type { ApplicationGraph } from '@archimancy/core';
import type { ArtifactOutputPublisherPolicy } from '../bundling/artifact-output-publisher.js';
import { type CompilationObservation, recordCompilerProcessObservation } from './compilation-observation.js';
import { createLocalDevQueryParent } from './local-dev-query-parent.js';
import { createLocalDevQueryParentBodyTracker, type LocalDevQueryParentBodyCandidate } from './local-dev-query-parent-body.js';
import { type LocalDevQueryProcessFailurePhase, type LocalDevQueryProcessSelection, localDevQueryProcessBoot, localDevQueryProcessControl, localDevQueryProcessSession, readLocalDevQueryProcessControl, readLocalDevQueryProcessRefusal, readLocalDevQueryProcessStartup, readLocalDevQueryProcessWatchdog } from './local-dev-query-process-protocol.js';
import { localDevQueryExchangeFailureSite, localDevQueryRequestFailure as failure, localDevQueryRequestCause, readLocalDevQueryBodyRequest } from './local-dev-query-protocol.js';
import { readLocalDevQueryRequestObservation } from './local-dev-query-request-observation.js';
import { createLocalDevQueryRootParentBodyTracker, type LocalDevQueryRootParentBodyCandidate } from './local-dev-query-root-parent-body.js';
import { localDevQueryMemberCallback } from './local-dev-query-body.js';
import { localDevQuerySessionBudgetMs } from './local-dev-query-session-policy.js';
import type { LocalDevRuntimeWatchdogNotice } from './local-dev-runtime-watchdog-notice.js';
import { type LocalRuntimeQueryCompilerInitializationDeadline, type LocalRuntimeQueryCompilerInitializationStep, snapshotLocalRuntimeQueryCompilerHostFailure } from './local-query-compiler-initialization-failure.js';
import { readLocalRuntimeCompilerMemoryDiagnostic, type LocalRuntimeCompilerMemoryDiagnostic } from './local-runtime-compiler-memory-diagnostic.js';
import { type LocalRuntimeCompilerEmissionDescriptor, type LocalRuntimeCompilerProcessPolicy, localRuntimeCompilerBinding, resolveLocalRuntimeCompilerProcessPolicy, snapshotLocalRuntimeCompilerEmissionDescriptor, snapshotLocalRuntimeCompilerJson, startOwnedLocalDevQueryCompiler } from './local-runtime-compiler-process.js';
import { captureLocalRuntimeValueComparison } from './local-runtime-value-digest.js';

type ParentRequestCandidate = Awaited<ReturnType<Awaited<ReturnType<typeof createLocalDevQueryParent>>['request']>>;
/** Parent-origin changed-byte candidate only. This is deliberately distinct from
 * a retired cold compiler's generation completion and grants no native launch. */
type ParentBody=LocalDevQueryParentBodyCandidate|LocalDevQueryRootParentBodyCandidate;
export type LocalDevQueryProcessCandidate = ParentRequestCandidate & { readonly parentBody:ParentBody };
type ServingArtifact = Readonly<{ nodeId: string; digest: string }>;
const candidates = new WeakMap<object, { readonly graph: ApplicationGraph; readonly binding: string;
  readonly callback?: ReturnType<typeof localDevQueryMemberCallback>;
  readonly previousServingArtifacts?: readonly ServingArtifact[];
  readonly reprove: () => Promise<LocalDevQueryProcessCandidate>;
  readonly captureBytes: () => Promise<LocalDevQueryPublicationByteReference> }>();

/** @internal Re-enter the actual parent owner before composing a complete output
 * set. A copy/decoded frame, another selected graph or compiler envelope cannot
 * stand in for the exact current request. Reproof joins the parent's own source
 * reads and publication pins; it does not supply closure/authority/current-claim
 * proof or a cold joined-writer receipt. No executable is evaluated or run here. */
export function reproveLocalDevQueryProcessCandidate(value: unknown, graph: ApplicationGraph,
  input: LocalRuntimeCompilerEmissionDescriptor): Promise<LocalDevQueryProcessCandidate> {
  const record = value && typeof value === 'object' ? candidates.get(value) : undefined;
  if (!record) return Promise.reject(failure('candidate'));
  try {
    const check = () => { if (record.graph !== graph || record.binding !== localRuntimeCompilerBinding(input)) throw failure('generation'); };
    check();
    // Local warm edit request: prove this candidate once before the request's
    // work and once after it; between, only the owner identity checks repeat.
    let first: Promise<LocalDevQueryProcessCandidate> | undefined;
    const full = () => { first ??= record.reprove(); return first; };
    return localDevWarmRequestProof(record, full, check, async () => {
      // The request's final proof must reach the same candidate it started with.
      const [before, after] = await Promise.all([full(), record.reprove()]);
      if (localDevQueryCandidateIdentity(before) !== localDevQueryCandidateIdentity(after)) throw failure('candidate');
    });
  } catch (cause) { return Promise.reject(localDevQueryRequestCause(cause)); }
}

/** @internal The committed entry digests captured for this exact request.
 * These are comparison data. Reprove the candidate before using them. */
export function previousLocalDevQueryServingArtifacts(candidate: LocalDevQueryProcessCandidate) {
  return candidates.get(candidate)?.previousServingArtifacts;
}

/** Use only inside the current request and publication proof corridor. */
export function localDevQueryProcessMemberCallback(candidate: LocalDevQueryProcessCandidate) {
  return candidates.get(candidate)?.callback;
}

function committedServingArtifacts(candidate: LocalDevQueryProcessCandidate): readonly ServingArtifact[] {
  const expected = new Set(candidate.parentBody.artifactNodeIds);
  const rows = candidate.publication.placements.map(({ nodeId, placement, files }) => {
    const entry = relative(placement.directory, placement.entrypoint).split(sep).join('/');
    const file = files.files.find(row => row.path === entry);
    if (!expected.delete(nodeId) || !file) throw failure('candidate');
    return Object.freeze({ nodeId, digest: file.digest });
  });
  if (!rows.length || expected.size || rows.length !== candidate.parentBody.artifactNodeIds.length) throw failure('candidate');
  return Object.freeze(rows);
}

/** Historical immutable publication bytes only. The handle does not carry a
 * current body/source proof, child liveness, native completion or Ready grant. */
export interface LocalDevQueryPublicationByteReference { readonly kind: 'retained-query-publication-bytes'; }
const byteReferences = new WeakMap<object, { readonly graph: ApplicationGraph; readonly binding: string;
  readonly reprove: () => Promise<Readonly<{ publication: LocalDevQueryProcessCandidate['publication'] }>>; readonly release: () => void }>();

/** @internal Capture only through the actual current request owner. This re-enters
 * current parent source/pins before retaining a separate historical byte handle. */
export function captureLocalDevQueryPublicationBytes(value: unknown, graph: ApplicationGraph,
  input: LocalRuntimeCompilerEmissionDescriptor): Promise<LocalDevQueryPublicationByteReference> {
  const record = value && typeof value === 'object' ? candidates.get(value) : undefined;
  if (!record) return Promise.reject(failure('candidate'));
  if (record.graph !== graph || record.binding !== localRuntimeCompilerBinding(input)) return Promise.reject(failure('generation'));
  return record.captureBytes();
}

/** @internal Reprove old published bytes after a later edit supersedes source
 * preparation. No authored module is read and no compiler liveness is inferred.
 * Accepted reads join owner close before publication storage can be released. */
export function reproveLocalDevQueryPublicationBytes(value: unknown, graph: ApplicationGraph,
  input: LocalRuntimeCompilerEmissionDescriptor) {
  const record = value && typeof value === 'object' ? byteReferences.get(value) : undefined;
  if (!record) return Promise.reject(failure('byte-reference'));
  if (record.graph !== graph || record.binding !== localRuntimeCompilerBinding(input)) return Promise.reject(failure('generation'));
  return record.reprove();
}

/** @internal Accounting release only; shared publisher pins stay owned by the
 * existing process/publication lifetime until its joined close. Idempotent. */
export function releaseLocalDevQueryPublicationBytes(value: unknown): void {
  const record = value && typeof value === 'object' ? byteReferences.get(value) : undefined;
  if (!record) throw failure('byte-reference');
  record.release();
}

function deferred<T>() {
  let resolve: (value: T) => void = () => {}, reject: (cause: Error) => void = () => {};
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; }); void promise.catch(() => {});
  return { promise, resolve, reject };
}
/** A deadline bounds waiting, never establishes writer/process quiescence. The
 * factory is not invoked when already expired; its accepted work must still join. */
async function bounded<T>(run: () => Promise<T>, deadline: number,
  timeout: (site: 'before-wait' | 'wait' | 'after-wait') => Error = () => failure('timeout')): Promise<T> {
  return awaitLocalDevQueryDeadline(run, deadline, timeout);
}

/** @internal Parent IPC adapter for the warm compiler. The synchronously retained handle
 * survives failed initialization and uncertain retirement. Publication is bytes
 * only: neither Ready nor validated-stage issues executable/effect authority.
 * Input outDir must be a fresh issuer-owned staging root, not a serving root. */
export function createIsolatedLocalDevQueryOwner(input: {
  readonly graph: ApplicationGraph; readonly input: LocalRuntimeCompilerEmissionDescriptor; readonly selection: LocalDevQueryProcessSelection;
  readonly publicationPolicy: ArtifactOutputPublisherPolicy; readonly compilerPolicy: LocalRuntimeCompilerProcessPolicy; readonly requestTimeoutMs: number;
}) {
  const graph = input.graph, policy = resolveLocalRuntimeCompilerProcessPolicy(input.compilerPolicy), requestTimeoutMs = input.requestTimeoutMs;
  if (!Number.isSafeInteger(requestTimeoutMs) || requestTimeoutMs < 1 || requestTimeoutMs > policy.timeoutMs) throw failure('policy');
  // Preserve original nominal parent input; the boot decoder deliberately copies DATA.
  const originalCompilerInput = snapshotLocalRuntimeCompilerEmissionDescriptor(input.input);
  const template = localDevQueryProcessBoot(originalCompilerInput, input.selection, randomBytes(32).toString('hex'),
    { timeBudgetMs: localDevQuerySessionBudgetMs(policy.timeoutMs), initializationBudgetMs: policy.timeoutMs,
      maximumGroupRssBytes: policy.maximumGroupRssMiB * 1024 * 1024, proofDeadlineMs: policy.proofDeadlineMs });
  // Snapshot the policy data before initialize() can yield; the real publisher
  // still owns exact policy shape/range checks before creating its storage.
  const publicationData = snapshotLocalRuntimeCompilerJson(input.publicationPolicy);
  if (!publicationData || typeof publicationData !== 'object' || Array.isArray(publicationData)) throw failure('policy');
  const maximumPlacements: unknown = Reflect.get(publicationData, 'maximumPlacements'), maximumStoredBytes: unknown = Reflect.get(publicationData, 'maximumStoredBytes');
  const maximumOutputBytes: unknown = Reflect.get(publicationData, 'maximumOutputBytes'), maximumOutputs: unknown = Reflect.get(publicationData, 'maximumOutputs');
  if (Object.keys(publicationData).length !== 4 || typeof maximumPlacements !== 'number' || typeof maximumStoredBytes !== 'number'
    || typeof maximumOutputBytes !== 'number' || typeof maximumOutputs !== 'number') throw failure('policy');
  const publicationPolicy = Object.freeze({ maximumPlacements, maximumStoredBytes, maximumOutputBytes, maximumOutputs });
  const session = localDevQueryProcessSession(template), controller = new AbortController();
  const graphMatches = captureLocalRuntimeValueComparison(graph, template.input.graphDigest);
  const graphProofKey = Object.freeze({});
  const assertGraphAnchor = () => {
    const query = graph.nodes.find(node => node.id === template.selection.queryNodeId && node.kind === 'query');
    if (!query || query.kind !== 'query' || query.handlerLocation?.file !== template.selection.modulePath) throw failure('generation');
  };
  const assertGraph = () => {
    assertGraphAnchor();
    localDevWarmRequestSyncProof(graphProofKey, () => {
      assertGraphAnchor();
      if (!graphMatches()) throw failure('generation');
    }, assertGraphAnchor);
  };
  assertGraph();
  const rootBodies=template.selection.rootModules?createLocalDevQueryRootParentBodyTracker({graph,modules:template.selection.rootModules}):undefined;
  const bodies=rootBodies?undefined:createLocalDevQueryParentBodyTracker({graph,...template.selection});
  const observeBody=async(body:ParentBody)=>{
    if(rootBodies&&body.kind==='parent-root-query-body-candidate')return rootBodies.observeCurrent(body);
    if(bodies&&body.kind==='parent-query-body-source-candidate')return Object.freeze([await bodies.observeCurrent(body)]);
    throw failure('candidate');
  };
  const sameSources=(a:Awaited<ReturnType<typeof observeBody>>,b:Awaited<ReturnType<typeof observeBody>>)=>a.length===b.length&&a.every((row,index)=>{const next=b[index];return !!next&&row.realPath===next.realPath&&row.device===next.device&&row.inode===next.inode;});
  type Host = Awaited<ReturnType<typeof startOwnedLocalDevQueryCompiler>>;
  type Parent = Awaited<ReturnType<typeof createLocalDevQueryParent>>;
  type Candidate = LocalDevQueryProcessCandidate;
  type Attempt = { readonly reply: ReturnType<typeof deferred<unknown>>; readonly expected: Readonly<{nonce:string;binding:string;revision:number;sourceDigest:string}>; staged: boolean; terminal: boolean; advanceJoined?: true; childStep?: LocalDevQueryRequestStep; advance?: Promise<void>; observation?: CompilationObservation; exchangeFailure?: Error };
  let phase: 'uninitialized' | 'initializing' | 'open' | 'checkpoint-required' | 'closing' | 'closed' = 'uninitialized';
  let host: Host | undefined, parent: Parent | undefined, active: Attempt | undefined;
  let initializing: Promise<void> | undefined, pending: Promise<Candidate> | undefined, closing: Promise<void> | undefined;
  let latest: Candidate | undefined, reproof: Promise<Candidate> | undefined,adopting:Promise<void>|undefined, retiringCompiler: Promise<void> | undefined;
  let servingArtifacts: readonly ServingArtifact[] | undefined;
  const byteHolds = new Set<{ released: boolean }>(), byteReads = new Set<Promise<unknown>>();
  let revision = 0, completed = 0, retired = false, lastCheck: 'none' | 'transport' | 'preparation' | 'close-incomplete' = 'none';
  let compilerFailurePhase: LocalDevQueryProcessFailurePhase | 'not-observed' = 'not-observed', compilerFailureCause: CompilerFailureCause | undefined;
  let compilerInitializationStep: LocalRuntimeQueryCompilerInitializationStep = 'not-started';
  let compilerInitializationDeadline: LocalRuntimeQueryCompilerInitializationDeadline | undefined;
  let compilerHostFailure: ReturnType<typeof snapshotLocalRuntimeQueryCompilerHostFailure>;
  let compilerMemoryFailure: Pick<LocalRuntimeCompilerMemoryDiagnostic, 'code' | 'maximumBytes' | 'observedBytes'> | undefined;
  let compilerWatchdog:LocalDevRuntimeWatchdogNotice|undefined;
  let compilerWitnessBound:LocalDevDiscoveryWitnessBound|undefined;
  let compilerStartupPhase: LocalDevQueryProcessFailurePhase | 'not-observed' = 'not-observed',compilerBootstrapWallImminent=false;
  const ready = deferred<void>(), closed = deferred<void>();
  const stopping = () => phase === 'closing' || phase === 'closed';
  const exchangeProgress = (attempt: Attempt) => {
    const childStep: LocalDevQueryRequestStep | 'not-observed' = attempt.childStep ?? 'not-observed';
    return { childStep, staged: attempt.staged, advanceJoined: attempt.advanceJoined === true, terminal: attempt.terminal };
  };
  const fail = (cause?: unknown, site?: LocalDevQueryExchangeFailureSite) => {
    if (stopping() || phase === 'checkpoint-required') return;
    const hostFailure = site === 'host-failure' ? snapshotLocalRuntimeQueryCompilerHostFailure(cause) : undefined;
    if (phase === 'initializing' && hostFailure) compilerHostFailure = hostFailure;
    const attempt = phase === 'open' ? active : undefined;
    phase = 'checkpoint-required'; lastCheck = 'transport';
    const parentSite = localDevQueryExchangeFailureSite(cause);
    const rejected = parentSite && cause instanceof Error ? cause : failure('exchange', cause === undefined ? undefined : { cause });
    const exchangeSite = parentSite ?? site;
    if (attempt && exchangeSite) {
      attempt.exchangeFailure = rejected;
      retainLocalRuntimeQueryCompilerExchangeFailure(rejected, {
        exchangeSite, exchange: exchangeProgress(attempt), ...(hostFailure ? { compilerHostFailure: hostFailure } : {}),
        ...(site === 'child-refused' && compilerFailurePhase !== 'not-observed' ? { childRefusalPhase: compilerFailurePhase } : {}),
      });
    }
    ready.reject(rejected); active?.reply.reject(rejected); controller.abort();
  };
  const assertOpen = () => { if (phase !== 'open' || !host?.alive()) throw failure('closed'); assertGraph(); };
  const receive = (value: unknown) => {
    // Apply the same bounded no-hooks corridor to every packet before looking at
    // kind. This is correlation; the parent independently reads actual files.
    const packet = snapshotLocalRuntimeCompilerJson(value);
    if (!packet || typeof packet !== 'object' || Array.isArray(packet)) { fail(undefined, 'invalid-packet'); return; }
    if (stopping()) { if (readLocalDevQueryProcessControl(packet, template, 'closed')) closed.resolve(); return; }
    const watchdog=readLocalDevQueryProcessWatchdog(packet,template);
    if (watchdog) {
      if (compilerWatchdog?.stage !== 'retiring') compilerWatchdog = watchdog.notice;
      if (watchdog.notice.stage === 'retiring') fail(undefined, 'watchdog-retiring');
      return;
    }
    const startup=readLocalDevQueryProcessStartup(packet,template);
    if(startup){compilerWitnessBound??=startup.witnessBound;if(phase!=='initializing'){fail(undefined,'startup-packet');return;}if(startup.phase==='footprint-boot-wall-imminent')compilerBootstrapWallImminent=true;else compilerStartupPhase=startup.phase;return;}
    const refused = readLocalDevQueryProcessRefusal(packet, template);
    if (refused) { compilerWitnessBound??=refused.witnessBound; compilerFailurePhase = refused.phase; compilerFailureCause = refused.cause; fail(undefined, 'child-refused'); return; }
    if (phase === 'initializing' && readLocalDevQueryProcessControl(packet, template, 'ready')) { phase = 'open'; ready.resolve(); return; }
    const attempt = active, currentParent = parent, currentHost = host;
    if (phase !== 'open' || !attempt || !currentParent || !currentHost || !currentHost.alive()) { fail(undefined, 'inactive-transport'); return; }
    if (Reflect.get(packet, 'kind') === 'request-step') {
      const step = readLocalDevQueryRequestStep(packet, attempt.expected);
      if (!step || attempt.terminal || attempt.childStep !== undefined
        && localDevQueryRequestSteps.indexOf(step) <= localDevQueryRequestSteps.indexOf(attempt.childStep)) { fail(undefined, 'invalid-step'); return; }
      attempt.childStep = step; return;
    }
    if (Reflect.get(packet,'kind') === 'request-observation') {
      const measured = readLocalDevQueryRequestObservation(packet,attempt.expected);
      if (!measured || !attempt.staged || attempt.terminal || attempt.observation) { fail(undefined, 'invalid-observation'); return; }
      attempt.observation = measured.observation; return;
    }
    if (Reflect.get(packet, 'kind') === 'staged' && !attempt.staged && !attempt.terminal) {
      attempt.staged = true;
      const advance = currentParent.staged(packet).then(async frame => { assertOpen(); await currentHost.send(frame); assertOpen(); });
      attempt.advance = advance; void advance.then(() => { attempt.advanceJoined = true; }, cause => fail(cause, 'advance')); return;
    }
    if (Reflect.get(packet, 'kind') === 'validated-stage' && attempt.staged && !attempt.terminal && attempt.advance) {
      attempt.terminal = true;
      // A fast reply can arrive before send's callback. Parent.request may only
      // inspect the terminal result once its accepted stage/advance has joined.
      void attempt.advance.then(() => { assertOpen(); attempt.reply.resolve(packet); }).catch(cause => fail(cause, 'validated-stage')); return;
    }
    fail(undefined, 'unexpected-packet');
  };
  const initialize = (): Promise<void> => {
    if (initializing) return initializing;
    if (phase !== 'uninitialized') return Promise.reject(failure('closed'));
    phase = 'initializing'; const deadline = performance.now() + policy.timeoutMs;
    const expired = (site: LocalRuntimeQueryCompilerInitializationDeadline) => {
      compilerInitializationDeadline = site;
      return failure('timeout');
    };
    initializing = (async () => {
      assertGraph(); compilerInitializationStep = 'parent-preparation';
      parent = await createLocalDevQueryParent({ graph, privateRoot: template.input.outDir, queryNodeId: template.selection.queryNodeId,...(template.selection.rootModules?{rootModules:template.selection.rootModules}:{}), session, publicationPolicy,
        onPublication: async frame => {
          assertOpen(); return Object.freeze({ apiVersion: frame.apiVersion, kind: 'advance', nonce: frame.nonce, binding: frame.binding,
            revision: frame.revision, outputDigest: frame.outputDigest });
        } });
      if (controller.signal.aborted || stopping()) throw failure('closed');
      const remaining = Math.floor(deadline - performance.now()); if (remaining < 1) throw expired('before-wait');
      compilerInitializationStep = 'host-start';
      host = await startOwnedLocalDevQueryCompiler({ ...policy, timeoutMs: remaining }, controller.signal, dirname(originalCompilerInput.entrypoint), originalCompilerInput);
      if (controller.signal.aborted || stopping()) throw failure('closed');
      host.listen(receive, cause => fail(cause, 'host-failure'));
      const currentHost = host;
      await bounded(async () => {
        compilerInitializationStep = 'boot-send';
        await currentHost.send(localDevQueryProcessBoot(template.input, template.selection, template.nonce,
          { timeBudgetMs: currentHost.remainingMs(), initializationBudgetMs: Math.max(1, Math.floor(deadline - performance.now())),
            maximumGroupRssBytes: currentHost.maximumGroupRssBytes, proofDeadlineMs: policy.proofDeadlineMs }));
        compilerInitializationStep = 'ready-wait';
        await ready.promise; assertOpen(); compilerInitializationStep = 'complete';
      }, deadline, expired);
    })().catch(async cause => {
      if (phase === 'initializing' && (compilerInitializationStep === 'host-start' || compilerInitializationStep === 'boot-send'))
        compilerHostFailure ??= snapshotLocalRuntimeQueryCompilerHostFailure(cause);
      fail();
      // A lost IPC notification cannot erase the existing exact watchdog
      // record. Only the fixed host's close observation enables this bounded
      // diagnostic read; it carries no child/lease retirement proof.
      const processId = host?.processId;
      if (compilerHostFailure?.code === 'LOCAL_RUNTIME_COMPILER_PROCESS_EXITED' && host && processId !== undefined) {
        const memory = await readLocalRuntimeCompilerMemoryDiagnostic(template.input.outDir, {
          nonce: template.nonce, binding: template.binding, processId, maximumBytes: host.maximumGroupRssBytes,
        }).catch(() => undefined);
        if (memory) compilerMemoryFailure = Object.freeze({ code: memory.code,
          maximumBytes: memory.maximumBytes, observedBytes: memory.observedBytes });
      }
      throw localDevQueryRequestCause(cause);
    });
    void initializing.catch(() => {}); return initializing;
  };
  // Writer retirement is distinct from publication-storage close. Claim loss
  // stops new prospective work and joins the SAME fixed compiler group while
  // previously retained historical bytes stay available to joined app users.
  const retirementFailure = (cause: unknown) => {
    lastCheck = 'close-incomplete';
    const error = failure('close-incomplete', { cause });
    Object.defineProperty(error, inspect.custom, { value: () => `Error: ${error.message}` });
    return error;
  };
  const retireCompiler = (): Promise<void> => {
    if (retiringCompiler) return retiringCompiler;
    if (closing) return closing;
    fail(); if (latest) candidates.delete(latest); latest = undefined;
    retiringCompiler = (async () => {
      await initializing?.catch(() => {});
      if (host) { await host.retire(); retired = true; }
      await pending?.catch(() => {});
    })().catch(cause => { throw retirementFailure(cause); });
    void retiringCompiler.catch(() => {}); return retiringCompiler;
  };
  const performRequest=(value:unknown,rootPreparation?:unknown):Promise<Candidate>=>{
      try { assertOpen(); } catch (cause) { return Promise.reject(localDevQueryRequestCause(cause)); }
      if (pending || reproof||adopting) return Promise.reject(failure('busy'));
      let request:ReturnType<typeof readLocalDevQueryBodyRequest>|ReturnType<NonNullable<typeof rootBodies>['requestFrame']>,body:ParentBody;
      try{
        if(rootBodies){body=rootBodies.candidate(rootPreparation);request=rootBodies.requestFrame(rootPreparation,session,revision+1);}
        else{request=readLocalDevQueryBodyRequest(value,session);if(!request)return Promise.reject(failure('request'));if(request.revision!==revision+1)return Promise.reject(failure('revision'));if(!bodies)throw failure('candidate');body=bodies.prepare(request.source);}
      }catch(cause){fail();return Promise.reject(localDevQueryRequestCause(cause));}
      if(request.revision!==revision+1)return Promise.reject(failure('revision'));
      const currentHost=host,currentParent=parent;if(!currentHost||!currentParent)return Promise.reject(failure('closed'));
      if (latest) candidates.delete(latest); latest = undefined;
      const attempt: Attempt = { reply: deferred<unknown>(), expected:Object.freeze({nonce:request.nonce,binding:request.binding,revision:request.revision,sourceDigest:request.sourceDigest}), staged: false, terminal: false }; active = attempt; revision = request.revision;
      const requestStarted = performance.now(), effectiveRequestTimeoutMs = Math.min(requestTimeoutMs, currentHost.remainingMs());
      const deadline = requestStarted + effectiveRequestTimeoutMs;
      let frontier: 'source-before-send' | 'send' | 'reply' | 'publication' | 'source-after-publication' = 'source-before-send';
      const timedOut = (timeoutSite: 'before-wait' | 'wait' | 'after-wait' | 'after-reproof') =>
        retainLocalRuntimeQueryCompilerRequestTimeout(failure('timeout'), { frontier, timeoutSite,
          configuredRequestTimeoutMs: requestTimeoutMs, effectiveRequestTimeoutMs,
          elapsedMs: Math.max(0, Math.round((performance.now() - requestStarted) * 1000) / 1000),
          exchange: exchangeProgress(attempt) });
      let before: Awaited<ReturnType<typeof observeBody>> | undefined;
      pending = currentParent.request(request, async packet => {
        // Join source observation outside the transport race. A timed-out or
        // closed owner must not abandon an accepted descriptor read or send
        // later when that read finally completes.
        before = await observeBody(body); assertOpen();
        return bounded(async () => {
          assertOpen(); frontier = 'send'; await currentHost.send(packet); frontier = 'reply';
          const reply = await attempt.reply.promise; assertOpen(); frontier = 'publication'; return reply;
        }, deadline, timedOut).catch(cause => { fail(); throw cause; });
      }).then(async result => {
        // This follows the parent's final publication pin/file reproof, rather
        // than trusting the child's earlier validated-stage source observation.
        frontier = 'source-after-publication'; const after = await observeBody(body); assertOpen();
        if(!before||!sameSources(before,after)) throw failure('module-currentness');
        if (performance.now() >= deadline) throw timedOut('after-reproof');
        // Enter the CURRENT request's promise context, not the IPC listener's
        // prime-time AsyncLocalStorage. Diagnostic DATA cannot issue a result.
        if (attempt.observation) recordCompilerProcessObservation({kind:'compilation',observation:attempt.observation});
        const candidate: Candidate = Object.freeze({ ...result, parentBody: body });
        candidates.set(candidate, { graph, binding: localRuntimeCompilerBinding(template.input),
          ...(rootBodies ? { callback: localDevQueryMemberCallback(rootBodies.selectedBody(rootPreparation)) } : {}),
          ...(servingArtifacts ? { previousServingArtifacts: servingArtifacts } : {}), reprove: () => {
          try {
            assertOpen(); if (latest !== candidate) throw failure('candidate');
            if (pending || reproof) throw failure('busy');
          } catch (cause) { return Promise.reject(localDevQueryRequestCause(cause)); }
          const run = (async () => {
            // Keep the source observations on both sides of the real byte-pin
            // read. A new revision cannot start while this accepted read joins.
            const before = await observeBody(body); assertOpen();
            await candidate.publication.assertCurrent(); assertOpen();
            const after = await observeBody(body); assertOpen();
            if(latest!==candidate||!sameSources(before,after)) throw failure('module-currentness');
            return candidate;
          })().catch(cause => { lastCheck = 'preparation'; fail(); throw localDevQueryRequestCause(cause); })
            .finally(() => { reproof = undefined; });
          reproof = run; return run;
        }, captureBytes: async () => {
          await reproveLocalDevQueryProcessCandidate(candidate, graph, template.input);
          assertOpen();
          if (latest !== candidate || pending || reproof) throw failure('candidate');
          if (byteHolds.size >= publicationPolicy.maximumPlacements) throw failure('byte-reference-capacity');
          const hold = { released: false, busy: false }, token: LocalDevQueryPublicationByteReference = Object.freeze({ kind: 'retained-query-publication-bytes' });
          const assertBytesOpen = () => { if (stopping() || hold.released) throw failure('byte-reference'); assertGraph(); };
          byteHolds.add(hold);
          byteReferences.set(token, { graph, binding: localRuntimeCompilerBinding(template.input), release: () => {
            if (hold.released) return; hold.released = true; byteHolds.delete(hold);
          }, reprove: () => {
            try {
              assertBytesOpen();
              if (hold.busy) throw failure('byte-reference-busy');
              if (byteReads.size >= publicationPolicy.maximumPlacements) throw failure('byte-reference-capacity');
            } catch (cause) { return Promise.reject(localDevQueryRequestCause(cause)); }
            hold.busy = true;
            const read = (async () => {
              assertBytesOpen(); await candidate.publication.assertCurrent(); assertBytesOpen();
              return Object.freeze({ publication: candidate.publication });
            })().catch(cause => { throw localDevQueryRequestCause(cause); }).finally(() => { hold.busy = false; byteReads.delete(read); });
            byteReads.add(read); return read;
          } });
          return token;
        } });
        latest = candidate; completed++; return candidate;
      }).catch(cause => {
        // The reply can already be settled while the accepted pin/source read
        // joins. Preserve the transport failure that triggered its refusal.
        if (attempt.exchangeFailure) throw attempt.exchangeFailure;
        const exchangeSite = localDevQueryExchangeFailureSite(cause);
        if (exchangeSite && cause instanceof Error) retainLocalRuntimeQueryCompilerExchangeFailure(cause, {
          exchangeSite, exchange: exchangeProgress(attempt),
        });
        lastCheck = 'preparation'; fail(); throw localDevQueryRequestCause(cause);
      }).finally(() => { active = undefined; pending = undefined; });
      return pending;
  };
  return Object.freeze({
    session, initialize,retireCompiler,
    observation() { return Object.freeze({ state: phase, revision, completed, busy:pending!==undefined||adopting!==undefined, processId: host?.processId,
      reproving: reproof !== undefined, activeByteReferences: byteHolds.size, activeByteReads: byteReads.size,
      maximumByteReferences: publicationPolicy.maximumPlacements, retirement: retired ? 'confirmed' : host ? 'unconfirmed' : 'not-started', check: lastCheck, compilerFailurePhase,compilerStartupPhase,compilerInitializationStep, ...(compilerFailureCause ? { compilerFailureCause } : {}), ...(compilerHostFailure ? { compilerHostFailure } : {}),
      ...(compilerInitializationDeadline ? { compilerInitializationDeadline } : {}),
      ...(compilerMemoryFailure ? { compilerMemoryFailure } : {}), ...(compilerWitnessBound?{compilerWitnessBound}:{}),...(compilerBootstrapWallImminent?{compilerBootstrapWallImminent:true}:{}),...(compilerWatchdog?{compilerWatchdog}:{}) }); },
    request(value:unknown):Promise<Candidate>{if(rootBodies)return Promise.reject(failure('request'));return performRequest(value);},
    prepareModule(modulePath:string){try{assertOpen();if(pending||reproof||adopting||!rootBodies)throw failure('busy');return rootBodies.prepare(modulePath);}catch(cause){return Promise.reject(localDevQueryRequestCause(cause));}},
    prepareNextModule(){try{assertOpen();if(pending||reproof||adopting||!rootBodies)throw failure('busy');return rootBodies.prepareNext();}catch(cause){return Promise.reject(localDevQueryRequestCause(cause));}},
    buildTargets(value: unknown) {
      assertOpen();
      if (pending || reproof || adopting || !rootBodies) throw failure('busy');
      return rootBodies.buildTargets(value);
    },
    requestPrepared(value:unknown):Promise<Candidate>{if(!rootBodies)return Promise.reject(failure('request'));return performRequest(undefined,value);},
    discardPrepared(value:unknown){if(!rootBodies)return Promise.reject(failure('candidate'));return rootBodies.discard(value);},
    /** Metadata adoption only; the existing API must invoke this after its real
     * durable Ready callback. This method does not issue or attest Ready. */
    adoptSourceAfterReady(value:unknown,assertCurrent:()=>Promise<void>):Promise<void>{
      try{assertOpen();if(pending||reproof||adopting||!rootBodies||latest!==value||typeof assertCurrent!=='function')throw failure('candidate');}catch(cause){return Promise.reject(localDevQueryRequestCause(cause));}
      const candidate=latest;if(!candidate||!rootBodies)return Promise.reject(failure('candidate'));
      const run = Promise.resolve().then(async () => {
        await assertCurrent(); assertOpen();
        if (latest !== candidate || pending || reproof) throw failure('candidate');
        const admitted = committedServingArtifacts(candidate);
        await rootBodies.adoptAfterReady(candidate.parentBody);
        await assertCurrent(); assertOpen();
        servingArtifacts = admitted;
      }).finally(() => { adopting = undefined; });
      adopting = run; return run;
    },
    close(): Promise<void> {
      if (closing) return closing;
      const idle=phase==='open'&&!pending&&!reproof&&!adopting; phase = 'closing';
      if (latest) candidates.delete(latest); latest = undefined;
      for (const hold of byteHolds) hold.released = true; byteHolds.clear();
      ready.reject(failure('closed')); active?.reply.reject(failure('closed'));
      // Graceful IPC is optional and bounded; even a matching closed frame is
      // never process absence. Actual own-group retirement must join first.
      if (!idle) controller.abort();
      closing = (async () => {
        await initializing?.catch(() => {});
        if (retiringCompiler) await retiringCompiler;
        else if (host) {
          if (idle && host.alive()) await bounded(async () => { await host?.send(localDevQueryProcessControl(template, 'close')); await closed.promise; },
            performance.now() + Math.min(250, host.remainingMs())).catch(() => {});
          controller.abort(); await host.retire(); retired = true;
        }
        await pending?.catch(() => {}); await reproof?.catch(() => {});await adopting?.catch(()=>{}); await Promise.allSettled([...byteReads]); await bodies?.close();await rootBodies?.close(); await parent?.join(); await parent?.close(); phase = 'closed';
      })().catch(cause => { throw retirementFailure(cause); });
      void closing.catch(() => {}); return closing;
    },
  });
}

function localDevQueryCandidateIdentity(candidate: LocalDevQueryProcessCandidate): string {
  return JSON.stringify([candidate.parentBody, candidate.publication]);
}
