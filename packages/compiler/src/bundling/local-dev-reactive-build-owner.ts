import { localDevReactiveBuildFailure, type LocalDevReactiveBuildFailureCheck } from './local-dev-reactive-build-failure.js';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { constants, type BigIntStats } from 'node:fs';
import { lstat, open, writeFile } from 'node:fs/promises';
import type { ApplicationGraph } from '@archimancy/core';
import { type BuildOptions, type BuildResult, context } from './compiler-esbuild-api.js';
import { observeCompilationPhase } from '../pipeline/compilation-observation.js';
import { markLocalDevQueryEmission } from '../pipeline/local-dev-query-emission-progress.js';
import { build } from './observed-esbuild.js';
import { recordGeneratedBuildInput } from './generated-build-input.js';
import {isLocalDevQueryRootEmission} from '../pipeline/local-dev-query-root-emission.js';
import { captureLocalRuntimeValueComparison } from '../pipeline/local-runtime-value-digest.js';
import { localDevWarmRequestSyncProof } from '../pipeline/local-dev-warm-request.js';

type Options = BuildOptions & { metafile: true };
type Result = BuildResult<{ metafile: true }>;
interface LiveContext { rebuild(): Promise<Result>; dispose(): Promise<void>; }
interface Scope {
  readonly identity: object;
  build(options: Options, graph: ApplicationGraph, entrypoint: string, witnessed?: boolean): Promise<Result>;
  queryEmission(graph: ApplicationGraph, queryNodeId: string | undefined): void;
  recordInput(path: string, digest: string, unchanged: boolean, verifiedStat?: BigIntStats): void;
  knownInput(path: string): Readonly<{ digest: string; stat: BigIntStats }> | undefined;
  assertWritable(): void;
  assertQuiescent(): void;
  quiesce<T>(use: () => Promise<T>): Promise<T>;
}
const active = new AsyncLocalStorage<Scope>();
// @environment runtime ARCHIMANCY_WORKSPACE_ROOT: set by the CLI's Node build runner.
const environment = () => JSON.stringify([process.cwd(), process.env.ARCHIMANCY_WORKSPACE_ROOT]);
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const fail = (check: LocalDevReactiveBuildFailureCheck): never => { throw localDevReactiveBuildFailure(check); };

function signature(options: Options): string {
  // Only the two maintained reactive option shapes enter this private seam.
  // Plugin factories are recreated on each emission. Their captured graph and
  // application entrypoint are separately bound below; never generalize this
  // to arbitrary plugins/cross-process or persisted cache keys.
  const { plugins, ...plain } = options;
  const text = JSON.stringify(plain, (_key, value: unknown) => {
    if (typeof value === 'function' || typeof value === 'symbol' || typeof value === 'bigint') fail('option-shape');
    return value;
  });
  if (text.length > 1024 * 1024) fail('option-size');
  return hash(text + JSON.stringify(plugins?.map(plugin => [plugin.name, String(plugin.setup)])));
}

function supportedReactiveEntries(options: Options): boolean {
  const entries = options.entryPoints;
  return Array.isArray(entries) && entries.length === 1 && !options.splitting;
}

/** @internal Body updates rebuild their selected gateway through one owned
 * esbuild context per entry. The original compiler plan and parent still own
 * source currentness, publication, process replacement and readiness. */
export function createLocalDevReactiveBuildOwner(input: {
  readonly graph: ApplicationGraph; readonly applicationEntrypoint: string;
  readonly maximumContexts?: number; readonly maximumBuilds?: number; readonly maximumAgeMs?: number;
}) {
  const maximumContexts = input.maximumContexts ?? 64, maximumBuilds = input.maximumBuilds ?? 1024, maximumAgeMs = input.maximumAgeMs ?? 60 * 60 * 1000;
  if (!Number.isSafeInteger(maximumContexts) || maximumContexts < 1 || maximumContexts > 64
    || !Number.isSafeInteger(maximumBuilds) || maximumBuilds < 1 || maximumBuilds > 1024
    || !Number.isSafeInteger(maximumAgeMs) || maximumAgeMs < 1 || maximumAgeMs > 8 * 60 * 60 * 1000) fail('policy');
  const graph = input.graph, entrypoint = input.applicationEntrypoint, graphMatches = captureLocalRuntimeValueComparison(graph);
  const graphProofKey = Object.freeze({});
  const assertGraphCurrent = (selectedGraph: ApplicationGraph) => {
    if (selectedGraph !== graph) fail('generation');
    localDevWarmRequestSyncProof(graphProofKey, () => {
      if (!graphMatches()) fail('generation');
    }, () => {
      if (selectedGraph !== graph) fail('generation');
    });
  };
  // Logical option identities remain bounded at64. Keep at most four LIVE
  // SDK contexts, below the owned API's unchanged eight-context ceiling and
  // leaving headroom for discovery/closure work. Eviction joins only this
  // owner's idle SDK context; generated/published bytes and pins are untouched.
  const maximumLiveContexts = Math.min(maximumContexts, 4);
  const liveContexts = new Map<string, LiveContext>();
  const completedBuilds = new Map<string, {
    readonly optionSignature: string;
    readonly inputsDigest: string;
    readonly outfile: string;
    readonly outfileStat: BigIntStats;
    readonly result: Result;
  }>();
  const sameStat = (a: BigIntStats, b: BigIntStats) => a.isFile() && b.isFile()
    && a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
  const writtenInputs = new Map<string, Readonly<{ digest: string; stat: BigIntStats }>>();
  const rememberWrittenInput = (path: string, digest: string, stat: BigIntStats) => {
    if (!stat.isFile() || stat.nlink !== 1n || (stat.mode & 0o022n) !== 0n) {
      writtenInputs.delete(path);
      return;
    }
    writtenInputs.delete(path);
    writtenInputs.set(path, Object.freeze({ digest, stat }));
    while (writtenInputs.size > 4096) {
      const oldest = writtenInputs.keys().next().value;
      if (oldest === undefined) break;
      writtenInputs.delete(oldest);
    }
  };
  const unjoinedWitnesses = new Set<LiveContext>();
  let currentPreparationInputs: { readonly files: Map<string, string>; changed: boolean } | undefined;
  const contexts = new Map<string, string>(), started = performance.now(), capturedEnvironment = environment();
  let state: 'open' | 'closing' | 'closed' = 'open', accepted = 0, builds = 0, rebuilds = 0;
  let acceptedPreparations = 0, queuedPreparations = 0, activePreparations = 0;
  let contextCreations = 0, contextEvictions = 0, contextRetirementUnconfirmed = false;
  let bodyTarget: string | undefined;
  let preparations: Promise<void> = Promise.resolve();
  let queue: Promise<void> = Promise.resolve(), closing: Promise<void> | undefined;
  const scope: Pick<Scope, 'identity' | 'queryEmission' | 'build'> = { identity: Object.freeze({}), queryEmission(selectedGraph, queryNodeId) {
    if (state === 'closed') fail('owner-closed');
    assertGraphCurrent(selectedGraph);
    if (environment() !== capturedEnvironment) fail('environment');
    if (performance.now() - started >= maximumAgeMs) fail('lifetime');
    if (queryNodeId === undefined) { if (bodyTarget !== undefined) fail('body-baseline'); return; }
    if (!graph.nodes.some(node => node.kind === 'query' && node.id === queryNodeId)) fail('body-member');
    if (bodyTarget !== undefined && bodyTarget !== queryNodeId && !isLocalDevQueryRootEmission(graph,queryNodeId)) fail('body-target');
    // Legacy scopes remain bound to the first query. Only an independently
    // prepared complete cold-table scope may switch targets; its body scope
    // reproves all source descriptors and requires every relevant writer.
    bodyTarget = queryNodeId;
  }, build(options, selectedGraph, selectedEntrypoint, witnessed = false) {
    // Only an already-admitted, still-open preparation scope reaches this
    // private method. Closing joins that work; it does not revoke it midway.
    if (state === 'closed') return Promise.reject(new Error('LOCAL_DEV_REACTIVE_BUILD_OWNER_CLOSED'));
    if (accepted >= maximumBuilds) return Promise.reject(new Error('LOCAL_DEV_REACTIVE_BUILD_CHECKPOINT_REQUIRED check=lifetime'));
    accepted++;
    const pending = queue.then(async () => {
      await markLocalDevQueryEmission('emission-build-entered');
      if (contextRetirementUnconfirmed) fail('context-retirement');
      if (performance.now() - started >= maximumAgeMs || builds >= maximumBuilds) fail('lifetime');
      if (environment() !== capturedEnvironment) fail('environment');
      if (selectedEntrypoint !== entrypoint) fail('generation');
      assertGraphCurrent(selectedGraph);
      if ((options.write === false) !== witnessed || options.metafile !== true || !supportedReactiveEntries(options)) fail('option-shape');
      if (witnessed) {
        // Witness callbacks belong to a single actual SDK pass. Use this
        // owner's queue and disposal boundary with a fresh callback scope.
        await markLocalDevQueryEmission('emission-context-creating');
        const selected = await context(options);
        builds++; contextCreations++;
        const retire = async () => {
          try { await selected.dispose(); }
          catch (cause) { contextRetirementUnconfirmed = true; unjoinedWitnesses.add(selected); throw cause; }
        };
        let result: Result;
        try {
          await markLocalDevQueryEmission('emission-context-recreated-rebuild');
          result = await observeCompilationPhase('bundling', () => selected.rebuild());
        } catch (cause) {
          await retire().catch(retirement => { throw new AggregateError([cause, retirement], 'Reactive build and retirement failed', { cause }); });
          throw cause;
        }
        await retire();
        return result;
      }
      const key = JSON.stringify([options.entryPoints, options.outfile, options.outdir]);
      const known = contexts.get(key), optionSignature = signature(options);
      if (known && known !== optionSignature) fail('options-changed');
      if (!known) {
        if (contexts.size >= maximumContexts) fail('capacity');
        contexts.set(key, optionSignature);
      }
      let live = liveContexts.get(key);
      const retainedContext = live !== undefined;
      if (!live) {
        if (liveContexts.size >= maximumLiveContexts) {
          const oldest = liveContexts.entries().next().value;
          if (!oldest) return fail('context-retirement');
          await markLocalDevQueryEmission('emission-context-retiring');
          try { await oldest[1].dispose(); }
          catch (cause) { contextRetirementUnconfirmed = true; throw cause; }
          liveContexts.delete(oldest[0]); completedBuilds.delete(oldest[0]); contextEvictions++;
        }
        await markLocalDevQueryEmission('emission-context-creating');
        const created = await context(options);
        live = { rebuild: () => created.rebuild(), dispose: () => created.dispose() };
        liveContexts.set(key, live); contextCreations++;
      } else {
        // Reuse hot contexts; revisiting a cold key recreates only its context
        // from freshly signature-checked original producer options/plugins.
        liveContexts.delete(key); liveContexts.set(key, live); rebuilds++;
      }
      builds++;
      // Failed rebuilds remain owned until joined eviction or owner close.
      const currentContext = live;
      const preparedInputs = currentPreparationInputs;
      const inputsDigest = preparedInputs && preparedInputs.files.size > 0
        ? hash(JSON.stringify([...preparedInputs.files.entries()].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)))
        : undefined;
      const prior = completedBuilds.get(key);
      if (retainedContext && prior && bodyTarget !== undefined && isLocalDevQueryRootEmission(graph, bodyTarget)
        && inputsDigest !== undefined && !preparedInputs?.changed
        && prior.optionSignature === optionSignature && prior.inputsDigest === inputsDigest
        && typeof options.outfile === 'string' && prior.outfile === options.outfile) {
        const currentStat = await lstat(options.outfile, { bigint: true }).catch(() => undefined);
        if (currentStat && sameStat(prior.outfileStat, currentStat)) {
          await markLocalDevQueryEmission('emission-context-retained-rebuild');
          return prior.result;
        }
      }
      completedBuilds.delete(key);
      await markLocalDevQueryEmission(retainedContext ? 'emission-context-retained-rebuild' : 'emission-context-recreated-rebuild');
      const rebuilt = await observeCompilationPhase('bundling', () => currentContext.rebuild());
      if (inputsDigest !== undefined && typeof options.outfile === 'string' && !rebuilt.outputFiles?.length) {
        const outStat = await lstat(options.outfile, { bigint: true }).catch(() => undefined);
        if (outStat?.isFile()) {
          while (completedBuilds.size >= maximumLiveContexts) {
            const oldestCompleted = completedBuilds.keys().next().value;
            if (oldestCompleted === undefined) break;
            completedBuilds.delete(oldestCompleted);
          }
          completedBuilds.set(key, { optionSignature, inputsDigest, outfile: options.outfile, outfileStat: outStat, result: rebuilt });
        }
      }
      return rebuilt;
    });
    queue = pending.then(() => undefined, () => undefined);
    return pending;
  } };
  return Object.freeze({
    run<T>(use: () => Promise<T>): Promise<T> {
      if (state !== 'open') return Promise.reject(new Error('LOCAL_DEV_REACTIVE_BUILD_OWNER_CLOSED'));
      if (active.getStore()) return Promise.reject(new Error('LOCAL_DEV_REACTIVE_BUILD_OWNER_NESTED'));
      if (acceptedPreparations >= maximumBuilds) return Promise.reject(new Error('LOCAL_DEV_REACTIVE_BUILD_CHECKPOINT_REQUIRED check=lifetime'));
      acceptedPreparations++; queuedPreparations++;
      const pending = preparations.then(async () => {
        queuedPreparations--; activePreparations++;
        let open = true, paused = false, failedBuild = false;
        const preparationInputs = { files: new Map<string, string>(), changed: false };
        currentPreparationInputs = preparationInputs;
        const writable = () => { if (!open) fail('scope-closed'); if (paused) fail('writer-quiescent'); };
        const preparation: Scope = { identity: scope.identity, queryEmission(graph, queryNodeId) {
          if (!open) fail('scope-closed');
          scope.queryEmission(graph, queryNodeId);
        }, recordInput(path, fileDigest, unchanged, verifiedStat) {
          if (!open) fail('scope-closed');
          preparationInputs.files.set(path, fileDigest);
          if (!unchanged) preparationInputs.changed = true;
          if (verifiedStat) rememberWrittenInput(path, fileDigest, verifiedStat);
          else if (!unchanged) writtenInputs.delete(path);
        }, knownInput(path) {
          if (!open) fail('scope-closed');
          return writtenInputs.get(path);
        }, assertWritable: writable, assertQuiescent() {
          if (!open) fail('scope-closed'); if (!paused) fail('writer-active');
        }, async quiesce(use) {
          // Pause synchronously before joining every accepted build. The owner
          // queue still holds this entire producer, so later producers cannot
          // write while a parent-side reader snapshots this staging revision.
          writable(); paused = true;
          try {
            await queue;
            if (!open) fail('scope-closed');
            if (failedBuild) fail('writer-failed');
            return await use();
          } finally { paused = false; }
        }, build(options, graph, entrypoint, witnessed) {
          if (!open) return Promise.reject(new Error('LOCAL_DEV_REACTIVE_BUILD_SCOPE_CLOSED'));
          try { writable(); } catch (cause) { return Promise.reject(cause); }
          return scope.build(options, graph, entrypoint, witnessed).catch(cause => { failedBuild = true; throw cause; });
        } };
        try { return await active.run(preparation, use); }
        finally { open = false; currentPreparationInputs = undefined; activePreparations--; }
      });
      preparations = pending.then(() => undefined, () => undefined);
      return pending;
    },
    observation() { return Object.freeze({ state, contexts: contexts.size, accepted, builds, rebuilds, bodyTargetBound: bodyTarget !== undefined, acceptedPreparations, queuedPreparations, activePreparations, maximumContexts, maximumBuilds, maximumAgeMs,
      liveContexts: liveContexts.size, maximumLiveContexts, contextCreations, contextEvictions, contextRetirementUnconfirmed }); },
    close(): Promise<void> {
      if (closing) return closing;
      state = 'closing';
      // Capture the build queue only after all accepted producers have had
      // their turn, including preparation before their first build request.
      closing = preparations.then(() => queue).then(async () => {
        const results = await Promise.allSettled([...liveContexts].map(async ([record, value]) => {
          await value.dispose(); liveContexts.delete(record);
        }).concat([...unjoinedWitnesses].map(async value => { await value.dispose(); unjoinedWitnesses.delete(value); })));
        const failures = results.flatMap(value => value.status === 'rejected' ? [value.reason] : []);
        if (failures.length) throw new AggregateError(failures, 'LOCAL_DEV_REACTIVE_BUILD_DISPOSAL_INCOMPLETE');
        completedBuilds.clear(); writtenInputs.clear(); contexts.clear(); state = 'closed';
      });
      return closing;
    },
  });
}

/** @internal Actual reactive producer seam. Normal emission stays unchanged. */
export function buildReactive(options: Options, graph: ApplicationGraph, entrypoint: string, local: boolean,
  witnessed = false): Promise<Result> {
  const owner = active.getStore();
  if (witnessed && (!local || !owner)) return Promise.reject(localDevReactiveBuildFailure('owner'));
  return local && owner ? owner.build(options, graph, entrypoint, witnessed) : build(options);
}

/** Private warm baselines partition per artifact so an affected-only rebuild
 * selects the same context/options as its initial emission. Cold admission
 * retains its existing bounded batch policy. This is not DEV eligibility. */
export function localDevReactiveBuildBatchSize(local: boolean): 1 | 2 {
  return local && active.getStore() ? 1 : 2;
}

/** Closed private producer entry gate. Partial body emission requires an owned
 * warm preparation; normal cold/full emission without a body scope is unchanged.
 * No query id or callback source enters diagnostics/observation. */
export function assertLocalDevReactiveQueryEmission(graph: ApplicationGraph, queryNodeId: string | undefined): void {
  const owner = active.getStore();
  if (!owner) { if (queryNodeId !== undefined) fail('owner'); return; }
  owner.queryEmission(graph, queryNodeId);
}

/** Private in-process producer identity only; not a joined compiler writer,
 * generation, source-currentness or execution receipt. */
export function localDevReactiveBuildOwnerIdentity(): object | undefined {
  return active.getStore()?.identity;
}

/** Private source-writer barrier only. It joins accepted builds and blocks new
 * producer entry/builds for the duration of the reader. This is cooperative
 * in-process quiescence, not child/group retirement or file custody. */
export function withLocalDevReactiveWriterQuiescence<T>(use: () => Promise<T>): Promise<T> {
  const owner = active.getStore();
  if (!owner) return Promise.reject(new Error('LOCAL_DEV_REACTIVE_BUILD_CHECKPOINT_REQUIRED check=owner'));
  return owner.quiesce(use);
}

/** Called at the real producer's entry, before any generated source write. */
export function assertLocalDevReactiveWriterWritable(): void {
  active.getStore()?.assertWritable();
}

const sameExactBigIntStat = (a: BigIntStats, b: BigIntStats) => a.isFile() && b.isFile()
  && a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.nlink === b.nlink
  && a.mode === b.mode && a.uid === b.uid && a.gid === b.gid
  && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs && a.birthtimeNs === b.birthtimeNs;

/** Only a body edit in the owned reactive staging scope uses this path.
 * Compare the generated bytes to the current named file before avoiding a
 * write. No cached source, resolution result or output proof is reused. */
export async function writeLocalDevReactiveGeneratedInput(path: string, text: string, preserve: boolean): Promise<void> {
  assertLocalDevReactiveWriterWritable();
  const owner = active.getStore();
  if (!preserve || !owner) {
    await writeFile(path, text);
    owner?.recordInput(path, hash(text), false);
    recordGeneratedBuildInput(path, text);
    return;
  }
  const digest = hash(text);
  const known = owner.knownInput(path);
  if (known && known.digest === digest) {
    const named = await lstat(path, { bigint: true }).catch(() => undefined);
    if (named && !named.isSymbolicLink() && named.nlink === 1n && (named.mode & 0o022n) === 0n
      && sameExactBigIntStat(known.stat, named)) {
      assertLocalDevReactiveWriterWritable();
      owner.recordInput(path, digest, true, named);
      recordGeneratedBuildInput(path, text);
      return;
    }
  }
  const flags = constants.O_RDWR | constants.O_NOFOLLOW | constants.O_NONBLOCK;
  const contents = Buffer.from(text);
  const handle = await open(path, flags).catch((cause: unknown) => {
    if (!(cause instanceof Error) || Object.getOwnPropertyDescriptor(cause, 'code')?.value !== 'ENOENT') throw cause;
    assertLocalDevReactiveWriterWritable();
    return open(path, flags | constants.O_CREAT | constants.O_EXCL);
  });
  let fileUnchanged = false;
  let verifiedStat: BigIntStats | undefined;
  try {
    const before = await handle.stat({ bigint: true });
    if (!before.isFile() || before.nlink !== 1n) fail('writer-failed');
    let unchanged = false;
    if (before.size === BigInt(contents.length)) {
      const buffer = Buffer.alloc(Math.min(64 * 1024, contents.length + 1));
      let offset = 0;
      while (offset <= contents.length) {
        const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, contents.length - offset + 1), offset);
        if (!bytesRead) { unchanged = offset === contents.length; break; }
        if (bytesRead + offset > contents.length || !contents.subarray(offset, offset + bytesRead).equals(buffer.subarray(0, bytesRead))) break;
        offset += bytesRead;
      }
    }
    if (!sameExactBigIntStat(before, await lstat(path, { bigint: true })) || !sameExactBigIntStat(before, await handle.stat({ bigint: true }))) fail('writer-failed');
    assertLocalDevReactiveWriterWritable();
    fileUnchanged = unchanged;
    if (!unchanged) {
      await handle.truncate(0);
      await handle.writeFile(contents);
      const after = await handle.stat({ bigint: true });
      const namedAfter = await lstat(path, { bigint: true });
      if (sameExactBigIntStat(after, namedAfter)) verifiedStat = after;
    } else {
      verifiedStat = before;
    }
  } finally { await handle.close(); }
  owner.recordInput(path, digest, fileUnchanged, verifiedStat);
  recordGeneratedBuildInput(path, text);
}

/** Source-only stage-frame gate. It cannot prove quiescence to another process;
 * the parent must retain its actual correlated request/child state. */
export function assertLocalDevReactiveWriterQuiescent(): void {
  const owner = active.getStore();
  if (owner) owner.assertQuiescent(); else fail('owner');
}
