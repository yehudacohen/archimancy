import { prepareApplicationProcessRestartHandle, type ApplicationProcessRestartOwner } from './application-process-restart-owner.js';
import type { PreparedApplicationProcessListener } from './application-process-rollout.js';
import { orderApplicationRevisionNodes } from './application-revision.js';
import { ownApplicationProcessQualificationSetup } from './application-process-qualification-continuation.js';
import type { ApplicationProcessReadinessObservation } from './application-process-readiness-observation.js';
import { bindApplicationProcessQualificationPipe } from './application-process-qualification-pipe.js';
import { admitLocalMemberUpdate, bindApplicationProcessMemberUpdates, localMemberUpdateIneligibility, type ApplicationProcessMemberChannel,
  type LocalDevelopmentMemberProcess } from './application-process-member-update.js';
import { inspectApplicationProcessQualificationSelection, type ApplicationProcessQualificationSelection } from './application-process-qualification-selection.js';
import { waitForApplicationProcessGroupExit } from './application-process-group-exit.js';
import { observeApplicationProcessCustody } from './application-process-custody-observation.js';
import { registerApplicationFailureDiagnostic, updateApplicationFailureStartupObservation, applicationReaggregateFailure } from './application-failure-diagnostics.js';
import { type ApplicationProcessStartupHostPolicy, resolveApplicationProcessStartupHostPolicy, applicationProcessStartupBounds } from './application-process-startup-policy.js';
import { allocateApplicationProcessHttpPort, listenerCheckEnvironmentName, listenerCheckHeaderName, openApplicationProcessHttpListener } from './application-process-http-listener.js';
import * as Semaphore from 'effect/Semaphore';
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { digestApplicationDeploymentValue, isApplicationPostgresRoleName, type ApplicationLocalRuntimeWorkloadContract } from '@archimancy/deployment-contract';
import { lstat, readFile } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { isNativeError } from 'node:util/types';
import { isIssuedLocalRuntimeWorkloadContributions } from '@archimancy/deployment-compiler/selected-local-alchemy-plan';
import { makeCommandRedactor } from 'alchemy/Command/Redaction';
import type { Input } from 'alchemy/Input';
import type { Output } from 'alchemy/Output';
import * as LocalProvider from 'alchemy/Local/LocalProvider';
import { Resource } from 'alchemy/Resource';
import * as Effect from 'effect/Effect';
import * as Cause from 'effect/Cause';
import * as Exit from 'effect/Exit';
import * as Scope from 'effect/Scope';
import * as Redacted from 'effect/Redacted';
import * as Stream from 'effect/Stream';
import { applicationProcessDiagnosticFrames, applicationProcessPrivateDiagnosticMessage, applicationProcessPrivateDiagnosticTail, maximumApplicationProcessDiagnosticMessageBytes } from './application-process-diagnostic-decoder.js';

/** @internal Compiler-owned declaration; no environment values enter Alchemy props/state. */
export interface ApplicationProcessProps {
  readonly executable: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly configurationDigest: string;
  readonly environmentNames: readonly string[];
  /** The declared secret slots (connections, credentials, tokens). Only their values are redacted from output. */
  readonly sensitiveEnvironmentNames: readonly string[];
  readonly healthUrl: string;
  readonly startupTimeoutMs: number;
  readonly shutdownTimeoutMs?: number;
  readonly readinessChecks?: readonly { readonly url: string; readonly bearerEnvironmentName: string;
    readonly tokenFormat: 'literal' | 'workflow-callers' }[];
  /** Public dependency outputs force Alchemy ordering; never connection/Secret values. */
  readonly dependencyValues?: readonly (string | number)[];
  readonly sourceArtifact?: { readonly path: string; readonly digest: string };
  readonly listenerHandoff?: 'loopback-http';
}

interface ApplicationProcess extends Resource<'Archimancy.Local.ApplicationProcess', ApplicationProcessProps,
  { readonly pid: number; readonly healthUrl: string; readonly configurationDigest: string }> {}

/** @internal Not exported from a public package entrypoint. */
export const ApplicationProcess = Resource<ApplicationProcess>('Archimancy.Local.ApplicationProcess');

/** @internal Declares workloads inside the same complete program as their providers. */
export function applicationProcessesFromCompiledRuntime(
  compiled: ApplicationLocalRuntimeWorkloadContract,
  providerOutputs: Readonly<Record<string, Input<string | number>>>,
  reconciliationGeneration?: number,
  /** Running processes stopped for a scoped database replacement. They are not
   * declared, and their dependents keep the stable endpoint they already use. */
  fenced: ReadonlySet<string> = new Set(),
) {
  // Refuse foreign input before constructing a provider-requiring Effect. No
  // Alchemy layer, dependency read or environment resolver is needed to reject
  // a cloned/lookalike receipt.
  if (!isIssuedLocalRuntimeWorkloadContributions(compiled)) throw new Error('APPLICATION_PROCESS_COMPILER_AUTHORITY_INVALID');
  if (reconciliationGeneration !== undefined && (!Number.isSafeInteger(reconciliationGeneration) || reconciliationGeneration < 0)) {
    throw new Error('APPLICATION_PROCESS_RECONCILIATION_GENERATION_INVALID');
  }
  return Effect.gen(function* () {
    const dependencies = new Map(Object.entries(providerOutputs));
    const processes: Record<string, { readonly pid: Output<number>; readonly healthUrl: Output<string>;
      readonly configurationDigest: Output<string> }> = {};
    const ordered = orderApplicationRevisionNodes(compiled.processes.map(declaration => ({
      id: declaration.nodeId, prerequisites: declaration.dependencyNodeIds, declaration,
    })));
    for (const { declaration } of ordered) {
      const dependencyValues = declaration.dependencyNodeIds.map(id => {
        const value = dependencies.get(id);
        if (value === undefined) throw new Error('APPLICATION_PROCESS_DEPENDENCY_UNMATERIALIZED');
        return value;
      });
      if (reconciliationGeneration !== undefined) dependencyValues.push('reconciliation:' + reconciliationGeneration);
      if (fenced.has(declaration.nodeId)) { dependencies.set(declaration.nodeId, declaration.props.healthUrl); continue; }
      const process = yield* ApplicationProcess(declaration.nodeId, { ...declaration.props, dependencyValues });
      processes[declaration.nodeId] = process;
      // Resolving the readiness output preserves ordering. A replacement PID
      // is not a changed endpoint/configuration for its callers. Recovery
      // still has the explicit reconciliation-generation dependency above.
      dependencies.set(declaration.nodeId, process.healthUrl);
    }
    return processes;
  });
}

/**
 * API-owned layer: Alchemy supplies the instance registry, configuration diff,
 * dependency ordering and restart/delete scopes. The API supplies currentness
 * and resolves only the declaration's exact ephemeral environment slots.
 */
/** @internal Called only from actual spawn/retirement paths; records alone grant no custody. */
export interface ApplicationProcessStartCustody {
  begin(nodeId: string, configurationDigest: string): Promise<{
    spawned(pid: number): Promise<void>;
    ready?(): void;
    joinedClose(pid: number): Promise<void>;
    noSpawn(): Promise<void>;
  } | undefined>;
}

export function applicationProcessProvider(options: {
  readonly assertCurrent: () => Promise<void>;
  /** Trusted lease/custody currentness for joined retirement. Attempt cancellation
   * may stop new execution while this still-valid lease authorizes cleanup.
   * Omission preserves the same guard for both paths. Never use this to bypass
   * actual lease loss. */
  readonly assertRetirementCurrent?: () => Promise<void>;
  /** Source-owned native claim loss; probe cancellation is still awaited. */
  readonly authorityLost?: AbortSignal;
  readonly initialStartCustody?: ApplicationProcessStartCustody;
  /** Private same-lifetime handle index; Alchemy retains process and restart ownership. */
  readonly restartOwner?: ApplicationProcessRestartOwner;
  /** Private component-only source selection; no native/admission caller sets it. */
  readonly qualificationChannels?: ReadonlyMap<string, ApplicationProcessQualificationSelection>;
  /** Nominal compiler and Local dev selection for this resource's fixed launch. */
  readonly selectMemberChannel?: (id: string, props: ApplicationProcessProps) => LocalDevelopmentMemberProcess | undefined;
  readonly startupHostPolicy?: ApplicationProcessStartupHostPolicy;
  /** Native caller derives this only from the currently admitted workload contract. */
  readonly workloadCount?: () => number;
  /** A recovery restart's own startup budget (the host's load-scaled policy), when one is running; otherwise the
   * batch-scaled startup bounds apply. */
  readonly recoveryStartupTimeoutMs?: () => number | undefined;
  /** Source-owned compiler proof lookup; absent/unproved commands keep full launch-path identity. */
  readonly restartIdentity?: (props: ApplicationProcessProps, phase: 'compare' | 'launch') => Promise<string | undefined>;
  readonly reuseReadyArtifact?: (props: ApplicationProcessProps) => boolean;
  /** Native Local supplies the admitted application identity to every process. */
  readonly applicationName?: string;
  readonly environment: (props: ApplicationProcessProps) => Promise<Readonly<Record<string, string>>>;
  /** Private non-environment values used only by the existing streaming log redactor. */
  readonly redactedValues?: (props: ApplicationProcessProps) => Readonly<Record<string, string>>;
  /** Source-owned failure observer runs before the child scope closes; cannot replace its cause. */
  readonly startupFailure?: (cause: unknown) => Promise<void>;
  /** A verified process-only plan can keep this Ready listener private until
   * the rest of its successors finish starting. */
  readonly stageListenerHandoff?: (nodeId: string, listener: PreparedApplicationProcessListener) => boolean;
  readonly listenerReplacement?: (nodeId: string, reason: 'listener-port-changed') => void;
  readonly diagnostic?: (record: { readonly pid: number; readonly channel: 'stdout' | 'stderr'; readonly message: string }) => void;
}) {
  const qualificationChannels = new Map(options.qualificationChannels);
  for (const value of qualificationChannels.values()) inspectApplicationProcessQualificationSelection(value);
  const restartOwner = options.restartOwner;
  const startupHostPolicy = resolveApplicationProcessStartupHostPolicy(options.startupHostPolicy);
  const startupSlots = Semaphore.makeUnsafe(startupHostPolicy.maximumConcurrentStarts);
  const workloadCount = options.workloadCount ?? (() => 1);
  const assertCurrent = options.assertCurrent;
  const assertRetirementCurrent = options.assertRetirementCurrent ?? assertCurrent;
  const authorityLost = options.authorityLost;
  const applicationName = options.applicationName;
  const environment = async (props: ApplicationProcessProps): Promise<Readonly<Record<string, string>>> => {
    const values = await options.environment(props);
    assertEnvironment(props, values);
    if (applicationName === undefined) return values;
    if (Object.hasOwn(values, 'ARCHIMANCY_APPLICATION_NAME') && values.ARCHIMANCY_APPLICATION_NAME !== applicationName) {
      throw new Error('APPLICATION_PROCESS_APPLICATION_NAME_CONFLICT');
    }
    return { ...values, ARCHIMANCY_APPLICATION_NAME: applicationName };
  };
  const diagnostic = options.diagnostic;
  const startupFailure = options.startupFailure;
  const environmentKey = randomBytes(32);
  // A completion barrier only, not a resource/identity registry. Alchemy still
  // owns instances; its diff must not observe a crashed instance mid-drain.
  let retirement: Promise<void> = Promise.resolve();
  type RollingGeneration = {
    readonly scope: Scope.Closeable;
    readonly port: number;
    readonly configHash: string;
    readonly attributes: ApplicationProcess['Attributes'];
    alive(): boolean;
    attachInvalidation(invalidation: Effect.Effect<void>): void;
  };
  type RollingListener = {
    readonly port: number;
    readonly listener: Awaited<ReturnType<typeof openApplicationProcessHttpListener>>;
    readonly scope: Scope.Closeable;
    generation?: RollingGeneration;
  };
  const rolling = new Map<string, RollingListener>();
  const retireRollingGeneration = (entry: RollingListener, previous: RollingGeneration, timeoutMs: number) =>
    Effect.promise(() => entry.listener.drain(previous.port, Date.now() + timeoutMs)).pipe(
      Effect.andThen(Scope.close(previous.scope, Exit.void)));
  const configurationCheck = async <T>(id: string,
    reason: 'process-source-artifact' | 'process-environment' | 'process-retirement-join' | 'claim-currentness', action: () => Promise<T>): Promise<T> => {
    const began = performance.now();
    try { return await action(); }
    catch (cause) {
      try { registerApplicationFailureDiagnostic(cause, { class: 'Error', code: 'APPLICATION_PROCESS_CONFIGURATION_FAILED',
        phase: 'configuration', resourceId: id.slice(0, 256).replace(/[^A-Za-z0-9._:/-]/gu, '?'), reason,
        requestElapsedMs: Math.max(0, Math.floor(performance.now() - began)) }); }
      catch { /* Observation cannot replace a configuration or ownership failure. */ }
      throw cause;
    }
  };
  return LocalProvider.make(ApplicationProcess, import.meta.url, Effect.gen(function* () {
    const providerScope = yield* Effect.scope;
    const closeRollingListener = (fqn: string, entry: RollingListener) => Effect.gen(function* () {
      if (entry.generation) yield* Scope.close(entry.generation.scope, Exit.void);
      yield* Scope.close(entry.scope, Exit.void);
      if (rolling.get(fqn) === entry) rolling.delete(fqn);
    });
    const newRollingListener = (port: number) => Effect.gen(function* () {
      const scope = yield* Scope.fork(providerScope);
      const listener = yield* Effect.acquireRelease(
        Effect.promise(() => openApplicationProcessHttpListener(port)),
        listener => Effect.promise(() => listener.close()),
      ).pipe(Scope.provide(scope), Effect.onExit(exit =>
        Exit.isFailure(exit) ? Scope.close(scope, exit) : Effect.void));
      return { port, scope, listener };
    });
    return {
    stop: ({ fqn }: LocalProvider.StopContext) => Effect.suspend(() => {
      const entry = rolling.get(fqn);
      return entry ? closeRollingListener(fqn, entry) : Effect.void;
    }),
    resolveConfig: (input: LocalProvider.LocalProviderInput<ApplicationProcess>) => Effect.gen(function* () {
      validateDeclaration(input.news);
      const entry = rolling.get(input.fqn);
      if (entry) {
        if (input.news.listenerHandoff !== 'loopback-http') {
          throw Object.assign(new Error('LOCAL_APPLICATION_PROCESS_LISTENER_REPLACEMENT_REQUIRED reason=listener-mode-changed'),
            { code: 'LOCAL_APPLICATION_PROCESS_LISTENER_REPLACEMENT_REQUIRED', replacementOnly: true, reason: 'listener-mode-changed' });
        }
        if (Number(new URL(input.news.healthUrl).port) !== entry.port) options.listenerReplacement?.(input.id, 'listener-port-changed');
      }
      yield* Effect.promise(() => configurationCheck(input.id, 'process-retirement-join', () => retirement));
      yield* Effect.promise(() => configurationCheck(input.id, 'claim-currentness', assertCurrent));
      if (!options.reuseReadyArtifact?.(input.news)) {
        yield* Effect.promise(() => configurationCheck(input.id, 'process-source-artifact', () => assertProcessSourceArtifact(input.news)));
      }
      yield* Effect.promise(() => configurationCheck(input.id, 'claim-currentness', assertCurrent));
      const values = yield* Effect.promise(() => configurationCheck(input.id, 'process-environment', () => environment(input.news)));
      yield* Effect.promise(() => configurationCheck(input.id, 'claim-currentness', assertCurrent));
      // Values stay private to the provider. A per-lifetime keyed digest lets
      // Alchemy notice rotation even when the compiled declaration is unchanged,
      // without placing connection strings or guessable hashes in props/state.
      const restartIdentity = yield* Effect.promise(() => configurationCheck(input.id, 'process-source-artifact', async () => options.restartIdentity?.(input.news, 'compare')));
      yield* Effect.promise(() => configurationCheck(input.id, 'claim-currentness', assertCurrent));
      return { news: applicationProcessRestartConfiguration(input.news, restartIdentity), bindings: input.bindings,
        environmentDigest: createHmac('sha256', environmentKey)
          .update('archimancy.local-application-environment/v1\0')
          .update(digestApplicationDeploymentValue(values)).digest('hex') };
    }).pipe(Effect.catchCause(cause => {
      registerProcessBoundaryFailure(cause, input.id, 'configuration');
      return Effect.failCause(cause);
    })),
    start: ({ id, fqn, news, config, invalidate }: LocalProvider.StartContext<ApplicationProcess, unknown>) =>
      Effect.suspend(() => {
        validateDeclaration(news);
        const scaled = applicationProcessStartupBounds(news.startupTimeoutMs, workloadCount(), startupHostPolicy);
        const recoveryBudget = options.recoveryStartupTimeoutMs?.();
        const bounds = recoveryBudget === undefined ? scaled : Object.freeze({ ...scaled, startupTimeoutMs: recoveryBudget });
        const queuedAt = Date.now();
        let entered = false;
        const launch = (handoff?: { readonly listener: RollingListener; readonly incumbent: RollingListener;
          readonly configHash: string; readonly scope: Scope.Closeable }) => Effect.gen(function* () {
          const listener = handoff?.listener;
          let invalidateInstance = invalidate;
          const invalidateCurrent = Effect.suspend(() => invalidateInstance);
          entered = true;
          const enteredAt = Date.now();
          yield* Effect.promise(assertCurrent);
          // A retained declaration skips byte reads during comparison. Any real
          // launch still verifies the complete compiler-owned executable closure.
          if (options.reuseReadyArtifact?.(news)) {
            yield* Effect.promise(() => configurationCheck(id, 'process-source-artifact', async () => { await options.restartIdentity?.(news, 'launch'); }));
          }
          const values = { ...yield* Effect.promise(() => environment(news)) };
          const privatePort = listener ? yield* Effect.promise(allocateApplicationProcessHttpPort) : undefined;
          const listenerCheck = privatePort === undefined ? undefined : randomBytes(32).toString('hex');
          let launchProps = news;
          if (privatePort !== undefined) {
            const url = new URL(news.healthUrl);
            url.port = String(privatePort);
            launchProps = { ...news, healthUrl: url.toString() };
            for (const key of ['PORT', 'ARCHIMANCY_HTTP_PORT', 'ARCHIMANCY_HEALTH_PORT']) {
              if (Object.hasOwn(values, key)) values[key] = String(privatePort);
            }
          }
          // Reuse Alchemy's streaming redactor, including split-chunk protection.
          const sensitive = new Set(news.sensitiveEnvironmentNames);
          if (listenerCheck) {
            values[listenerCheckEnvironmentName] = listenerCheck;
            sensitive.add(listenerCheckEnvironmentName);
          }
          const redactor = makeCommandRedactor({
            ...applicationProcessSecretValues(values, sensitive),
            ...Object.fromEntries(Object.entries(options.redactedValues?.(news) ?? {})
              .map(([name, value]) => ['private:' + name, Redacted.make(value)])),
          });
          let releaseRestartHandle: (() => void) | undefined;
          const retireProcess = async (process: Awaited<ReturnType<typeof startProcess>>) => {
            await process.stop().catch(async cause => {
              await registerProcessRetirementFailure(cause, id.slice(0, 256).replace(/[^A-Za-z0-9._:/-]/gu, '?'), process.pid, process.exited);
              throw cause;
            });
            await startCustody.attempt?.joinedClose(process.pid);
            releaseRestartHandle?.();
          };
          // The acquire callback registers the attempt before spawn. Keep it in
          // a shared slot for the acquired process's ready and retirement steps.
          const startCustody: { attempt?: Awaited<ReturnType<ApplicationProcessStartCustody['begin']>> } = {};
          const localMemberUpdate = admitLocalMemberUpdate(options.selectMemberChannel?.(id, news), id, news, qualificationChannels.has(id));
          const owned = yield* Effect.acquireRelease(
            Effect.promise(() => startProcess(launchProps, values, assertCurrent, async () => {
              const attempt = await options.initialStartCustody?.begin(id, news.configurationDigest);
              startCustody.attempt = attempt;
              return attempt;
            }, assertRetirementCurrent, qualificationChannels.get(id), authorityLost, localMemberUpdate)),
            process => Effect.promise(() => retireProcess(process)),
          );
          const retireOwned = () => retireProcess(owned);
          yield* Effect.promise(async () => { await startCustody.attempt?.spawned(owned.pid); });
          if (qualificationChannels.has(id)) yield* Effect.promise(() => owned.installQualification());
          const memberChannel = localMemberUpdate ? yield* Effect.sync(() => owned.installMemberUpdates(id)) : undefined;
          yield* Effect.promise(assertCurrent);
          const startupDiagnostic: StartupDiagnostic = { workloadId: id.slice(0, 256).replace(/[^A-Za-z0-9._:/-]/gu, '?'),
            privateMessage: message => applicationProcessPrivateDiagnosticMessage(message, redactor.redact), spawnedAt: owned.spawnedAt,
            diagnosticTransport: owned.diagnosticToken ? 'node-preload' : 'direct-runtime',
            startupAdmission: { ...bounds, startupQueuedAtUnixMs: queuedAt, startupAdmittedAtUnixMs: enteredAt,
              startupQueueElapsedMs: Math.max(0, enteredAt - queuedAt) } };
          const observeFrame = (packet: string, exceptionStartupPhase?: string) => {
            // Retain only validated rendered frames; never ordinary stderr/source.
            // Re-redact the whole header/body just as final streaming delivery does.
            const scrubbed = redactor.redact(packet);
            const bounded = Buffer.byteLength(scrubbed) <= 16 * maximumApplicationProcessDiagnosticMessageBytes
              ? scrubbed : 'APPLICATION_PROCESS_STARTUP_DIAGNOSTIC_OVERSIZE';
            startupDiagnostic.lastFramedStderr = bounded;
            // Header only: class/SQLSTATE/numeric coordinates, never the decoded
            // message or ordinary stderr/source. Full-value Secret redaction also
            // applies to the header; a masked field is withheld, not reconstructed.
            const header = /^\[APPLICATION_PROCESS_UNCAUGHT_EXCEPTION kind=(Unknown|Error|TypeError|RangeError|SyntaxError|ReferenceError|URIError|EvalError|AggregateError|PostgresError)(?: sqlState=([0-9A-Z]{5}))?(?: runtimeCode=(ARCHIMANCY_DUCKDB_LAKEHOUSE_LEASE_HELD|ARCHIMANCY_PROVIDER_RUNTIME_SELECTION|ARCHIMANCY_PRIVATE_PROVIDER_CONSTRUCTION_FAILED|ARCHIMANCY_PRIVATE_PROVIDER_VALIDATION_REJECTED|ARCHIMANCY_PRIVATE_PROVIDER_VARIANT_UNAVAILABLE))?(?: line=([1-9]\d{0,9}) column=([1-9]\d{0,9}))?\]\n/u.exec(scrubbed);
            startupDiagnostic.framedStderrSummary = Object.freeze({ status: 'observed',
              // The decoder validated this fixed label in the same fatal
              // envelope. Preserve it separately from asynchronously delivered
              // stdout phases, and withhold even a fixed label if redacted.
              ...(exceptionStartupPhase && redactor.redact(exceptionStartupPhase) === exceptionStartupPhase
                ? { phase: exceptionStartupPhase } : {}),
              ...(header ? { kind: header[1], ...(header[2] ? { sqlState: header[2] } : {}),
                ...(header[3] ? { runtimeCode: header[3] } : {}),
                ...(header[4] ? { line: Number(header[4]), column: Number(header[5]) } : {}) } : {}) });
            refreshStartupObservation(startupDiagnostic);
            if (startupDiagnostic.failure) attachStartupFrame(startupDiagnostic.failure, bounded, 'after-failure-created');
          };
          const streams: readonly { channel: 'stdout' | 'stderr'; readable: ChildProcess['stdout'] }[] = [
            { channel: 'stdout', readable: owned.child.stdout }, { channel: 'stderr', readable: owned.child.stderr },
          ];
          let stderrComplete = false;
          let settleStderr!: () => void;
          const stderrSettled = new Promise<void>(resolve => { settleStderr = resolve; });
          for (const { channel, readable } of streams) {
            if (!readable) throw new Error('APPLICATION_PROCESS_DIAGNOSTICS_UNAVAILABLE');
            readable.setEncoding('utf8');
            const chunks = Stream.fromAsyncIterable(readable, () => new Error('APPLICATION_PROCESS_DIAGNOSTIC_READ_FAILED'))
              .pipe(Stream.map(chunk => {
                const text = String(chunk);
                if (text.length > 0) {
                  if (channel === 'stdout') startupDiagnostic.firstStdoutAt ??= Date.now();
                  else startupDiagnostic.firstStderrAt ??= Date.now();
                }
                refreshStartupObservation(startupDiagnostic);
                return text;
            }));
          // Decode the private transport before full-value Secret redaction;
          // partial/malformed encoded payloads must never become log text.
          const decoded = owned.diagnosticToken ? applicationProcessDiagnosticFrames(chunks, owned.diagnosticToken, redactor.redact,
            channel === 'stderr' ? observeFrame : undefined, phase => { startupDiagnostic.startupPhase = phase; startupDiagnostic.startupPhaseAt = Date.now();
              if (phase === 'listener-bound') startupDiagnostic.reportedListenerAt ??= Date.now(); refreshStartupObservation(startupDiagnostic); }) : chunks;
          const delivery = decoded.pipe(redactor.stream, Stream.tap(message => Effect.sync(() => {
            if (channel !== 'stderr') return;
            try {
              startupDiagnostic.privateStderrTail = applicationProcessPrivateDiagnosticTail(startupDiagnostic.privateStderrTail, message);
              if (startupDiagnostic.failure) attachStartupStderrTail(startupDiagnostic.failure, startupDiagnostic.privateStderrTail);
            } catch { /* Private diagnostic retention cannot replace execution or delivery. */ }
          })), Stream.runForEach(message => diagnostic
              ? Effect.sync(() => diagnostic({ pid: owned.pid, channel, message }))
              : Effect.logInfo(message).pipe(Effect.annotateLogs({ applicationProcess: owned.pid, channel })))).pipe(
                Effect.tap(() => Effect.sync(() => {
                  if (channel !== 'stderr') return;
                  stderrComplete = true;
                  if (startupDiagnostic.failure && startupDiagnostic.privateStderrTail !== undefined) {
                    attachStartupStderrTail(startupDiagnostic.failure, startupDiagnostic.privateStderrTail, true);
                  }
                })),
                Effect.ensuring(Effect.sync(() => { if (channel === 'stderr') settleStderr(); })),
              );
          yield* Effect.forkScoped(delivery);
        }
        const retire = retireOwned;
        let stderrDrain: Promise<void> | undefined;
        const joinExitedStartupStderr = () => {
          if (!owned.exited) return Promise.resolve();
          if (stderrDrain) return stderrDrain;
          const deadline = startupDiagnostic.readinessDeadlineAt ?? owned.spawnedAt + bounds.startupTimeoutMs;
          const remaining = Math.min(1_000, Math.max(0, deadline - Date.now()));
          stderrDrain = (async () => {
            if (remaining === 0) return;
            let timer: ReturnType<typeof setTimeout> | undefined;
            try { await Promise.race([stderrSettled, new Promise<void>(resolve => { timer = setTimeout(resolve, remaining); })]); }
            finally { if (timer !== undefined) clearTimeout(timer); }
          })();
          return stderrDrain;
        };
        const ended = owned.qualificationFailure ? Promise.race([owned.terminated, owned.qualificationFailure]) : owned.terminated;
        const terminated = ended.then(async () => {
          // Do not invalidate the instance (and interrupt its decoder fibers)
          // before the same bounded post-exit drain used by startup failure.
          await joinExitedStartupStderr();
          retirement = joinRetirement(retirement, retire());
          // The scoped observer can be interrupted while stdio is closing.
          // Handle the barrier immediately without changing its rejected state:
          // all future configuration/start callers still await this same failure.
          void retirement.catch(() => {});
        });
        // Retire the registered identity before a planner can reuse its old
        // attributes. resolveConfig already awaits the joined drain barrier,
        // so a successor still cannot start before cleanup settles.
        yield* Effect.forkScoped(Effect.promise(() => terminated).pipe(
          Effect.andThen(invalidateCurrent),
          Effect.andThen(Effect.promise(() => retirement)),
          Effect.ensuring(invalidateCurrent),
        ));
        // Scoped stream interruption may await EOF. Register the joined stop
        // after those fibers so scope closure terminates the child first.
        yield* Effect.addFinalizer(() => Effect.promise(retire));
        yield* Effect.promise(async () => {
          try {
            const readyCurrent = qualificationChannels.has(id) ? async () => { await assertCurrent(); owned.assertQualification(); } : assertCurrent;
            await waitForReady(owned, { ...launchProps, startupTimeoutMs: bounds.startupTimeoutMs }, values, readyCurrent,
              startupDiagnostic, authorityLost, listenerCheck);
          }
          catch (cause) {
            // Child exit/stdio-close is not completion of the Effect decoder
            // and redactor. Keep their scope alive briefly for native fatal
            // output already in flight. A descendant-held pipe or failed
            // observer cannot delay failure forever or replace the cause.
            if (startupDiagnostic.failure) await joinExitedStartupStderr();
            if (startupDiagnostic.failure && startupDiagnostic.privateStderrTail !== undefined) {
              attachStartupStderrTail(startupDiagnostic.failure, startupDiagnostic.privateStderrTail, stderrComplete);
            }
            try { await startupFailure?.(cause); } catch { /* Preserve the exact startup failure. */ }
            throw cause;
          }
        });
        const published = { pid: owned.pid, healthUrl: news.healthUrl, configurationDigest: news.configurationDigest };
        const prepareRestartHandle = () => restartOwner
          ? prepareApplicationProcessRestartHandle(restartOwner,
            { nodeId: id, pid: owned.pid, configurationDigest: news.configurationDigest },
            { retire: retireOwned, invalidate: () => Effect.runPromise(invalidateCurrent), ...(memberChannel ? { memberChannel } : {}) },
            handoff?.incumbent.generation?.attributes)
          : undefined;
        if (handoff && privatePort !== undefined) {
          const { listener, incumbent, configHash, scope } = handoff;
          const previous = incumbent.generation;
          const replacement = incumbent !== listener;
          const generation: RollingGeneration = { scope, port: privatePort, configHash, attributes: published, alive: () => !owned.exited,
            attachInvalidation: next => { invalidateInstance = next; } };
          yield* Effect.addFinalizer(() => Effect.sync(() => {
            if (listener.generation !== generation) return;
            delete listener.generation;
            listener.listener.detach(privatePort);
          }));
          const prepareCutover = () => {
            if (rolling.get(fqn) !== incumbent || incumbent.generation !== previous || !generation.alive()) {
              throw new Error('LOCAL_APPLICATION_PROCESS_ROLLOUT_UNREADY');
            }
            const register = prepareRestartHandle();
            return () => {
              releaseRestartHandle = register?.();
              listener.generation = generation;
              listener.listener.routeTo(privatePort);
              if (replacement) {
                if (previous) incumbent.listener.detach(previous.port);
                rolling.set(fqn, listener);
              }
            };
          };
          const retirePrevious = previous ? retireRollingGeneration(incumbent, previous, news.shutdownTimeoutMs ?? 5_000) : Effect.void;
          const retire = retirePrevious.pipe(Effect.andThen(replacement ? closeRollingListener(fqn, incumbent) : Effect.void));
          const deferred = previous?.alive() && options.stageListenerHandoff?.(id, {
            prepareCutover() {
              if (!previous.alive()) throw new Error('LOCAL_APPLICATION_PROCESS_ROLLOUT_INCUMBENT_LOST');
              return prepareCutover();
            },
            discard: () => Effect.runPromise(Scope.close(scope, Exit.void)
              .pipe(Effect.ensuring(replacement ? closeRollingListener(fqn, listener) : Effect.void))),
            retirePrevious: () => Effect.runPromise(retire),
          });
          if (!deferred) {
            prepareCutover()();
            yield* retire;
          }
        } else releaseRestartHandle = prepareRestartHandle()?.();
        startCustody.attempt?.ready?.();
        return published;
      });
        const begin = Semaphore.withPermits(startupSlots, 1)(Effect.gen(function* () {
          // Alchemy retains its instance scope for the provider lifetime if
          // start fails. Join this launch before returning its failure so a
          // failed child cannot keep its listener or credentials active.
          if (news.listenerHandoff === 'loopback-http') {
            entered = true;
            yield* Effect.promise(assertCurrent);
            const port = Number(new URL(news.healthUrl).port);
            const existing = rolling.get(fqn);
            const samePort = existing?.port === port ? existing : undefined;
            const entry: RollingListener = samePort ?? (yield* newRollingListener(port));
            if (!existing) rolling.set(fqn, entry);
            const previous = entry.generation;
            const configHash = yield* LocalProvider.canonicalHash(config);
            if (previous?.alive() && previous.configHash === configHash) {
              previous.attachInvalidation(invalidate);
              return previous.attributes;
            }
            const scope = yield* Scope.fork(providerScope);
            const next = yield* Effect.exit(launch({ listener: entry, incumbent: existing ?? entry, configHash, scope }).pipe(Scope.provide(scope)));
            if (Exit.isFailure(next)) {
              // A first launch owns the public socket even before it has a
              // generation. Returning the refusal must release that socket.
              yield* Scope.close(scope, next).pipe(Effect.ensuring(samePort ? Effect.void : closeRollingListener(fqn, entry)));
              return yield* Effect.failCause(next.cause);
            }
            return next.value;
          }
          const scope = yield* Scope.fork(yield* Effect.scope);
          return yield* launch().pipe(Scope.provide(scope), Effect.onExit(exit =>
            exit._tag === 'Failure' ? Scope.close(scope, exit) : Effect.void));
        }));
        // Queue timeout is disabled synchronously upon permit entry. It cannot
        // expire an active startup. withPermits owns cancellation/release; the
        // existing child instance scope is retained after Ready.
        const queueDeadline = Effect.sleep(bounds.startupQueueTimeoutMs).pipe(Effect.flatMap(() => entered ? Effect.never
          : Effect.die(Object.assign(new Error('APPLICATION_PROCESS_STARTUP_QUEUE_TIMEOUT'), {
            code: 'APPLICATION_PROCESS_STARTUP_QUEUE_TIMEOUT', phase: 'startup-queue',
            workloadId: id.slice(0, 256).replace(/[^A-Za-z0-9._:/-]/gu, '?'), ...bounds,
            startupQueuedAtUnixMs: queuedAt, startupQueueElapsedMs: Math.max(0, Date.now() - queuedAt),
          }))));
        return Effect.raceFirst(begin, queueDeadline);
      }).pipe(Effect.catchCause(cause => {
        registerProcessBoundaryFailure(cause, id, 'startup');
        return Effect.failCause(cause);
      })),
  }; }));
}

/** @internal The values the output redactor hides: only those of declared secret
 * slots. A secret URL whose only credential is the password of a framework-issued
 * role hides that password (as written, decoded and as the URL parser writes it),
 * so its scheme, role, host, port and path stay readable. Any other declared
 * secret, including a URL whose username is not a framework role, is hidden whole. */
export function applicationProcessSecretValues(values: Readonly<Record<string, string>>,
  sensitive: ReadonlySet<string>): Readonly<Record<string, Redacted.Redacted<string>>> {
  const secrets: Record<string, Redacted.Redacted<string>> = {};
  for (const [name, value] of Object.entries(values)) {
    if (!sensitive.has(name)) continue;
    const password = urlUserinfoPassword(value);
    if (password === undefined) { secrets[name] = Redacted.make(value); continue; }
    secrets[name + ':password'] = Redacted.make(password);
    const decoded = decodedUrlComponent(password);
    if (decoded !== password) secrets[name + ':password:decoded'] = Redacted.make(decoded);
    const serialized = new URL(value).password;
    if (serialized !== password && serialized !== decoded) secrets[name + ':password:serialized'] = Redacted.make(serialized);
  }
  return secrets;
}

function decodedUrlComponent(value: string): string {
  try { return decodeURIComponent(value); } catch { return value; }
}

/** The password exactly as written in a URL's userinfo, when it is the URL's only credential-bearing part. */
function urlUserinfoPassword(value: string): string | undefined {
  let parsed: URL;
  try { parsed = new URL(value); } catch { return undefined; }
  // Query and fragment can carry credentials whose shape is unknown, and a username that is not a
  // framework-issued role may itself be the credential: then the whole value stays secret.
  if (!parsed.password || parsed.search || parsed.hash || value.includes('?') || value.includes('#')
    || !isApplicationPostgresRoleName(decodedUrlComponent(parsed.username))) return undefined;
  const scheme = value.indexOf('://');
  if (scheme < 0) return undefined;
  const rest = value.slice(scheme + 3);
  const authority = rest.slice(0, rest.includes('/') ? rest.indexOf('/') : rest.length);
  const at = authority.lastIndexOf('@');
  const userinfo = at < 0 ? '' : authority.slice(0, at);
  const colon = userinfo.indexOf(':');
  const password = colon < 0 ? '' : userinfo.slice(colon + 1);
  // The written password must be the one the URL parser reads; otherwise hide the whole value.
  return password.length > 0 && decodedUrlComponent(password) === decodedUrlComponent(parsed.password) ? password : undefined;
}

function assertEnvironment(props: ApplicationProcessProps, values: Readonly<Record<string, string>>): void {
  if (Object.keys(values).length !== props.environmentNames.length
    || props.environmentNames.some(name => { const value = values[name]; return typeof value !== 'string' || value.includes('\0'); })
    || Object.keys(values).some(name => !props.environmentNames.includes(name))) {
    throw new Error('APPLICATION_PROCESS_ENVIRONMENT_MISMATCH');
  }
}


const custodyObservations = new WeakMap<object, Map<number, ReturnType<typeof observeApplicationProcessCustody>>>();
async function registerProcessRetirementFailure(cause: unknown, resourceId: string, pid: number, childExited: boolean): Promise<void> {
  let observedCode: unknown, errno: unknown, check: unknown, step: unknown, waitElapsed: unknown, deniedCount: unknown, terminalProbe: unknown, terminalProbeResult: unknown;
  try { if (cause instanceof Error) {
    observedCode = Object.getOwnPropertyDescriptor(cause, 'code')?.value;
    step = Object.getOwnPropertyDescriptor(cause, 'applicationProcessRetirementStep')?.value;
    waitElapsed = Object.getOwnPropertyDescriptor(cause, 'applicationProcessRetirementWaitElapsedMs')?.value;
    deniedCount = Object.getOwnPropertyDescriptor(cause, 'applicationProcessRetirementDeniedProbeCount')?.value;
    terminalProbe = Object.getOwnPropertyDescriptor(cause, 'applicationProcessRetirementTerminalProbe')?.value;
    terminalProbeResult = Object.getOwnPropertyDescriptor(cause, 'applicationProcessRetirementTerminalProbeResult')?.value;
    const nested: unknown = Object.getOwnPropertyDescriptor(cause, 'cause')?.value;
    check = Object.getOwnPropertyDescriptor(cause, 'applicationProcessRetirementCheck')?.value
      ?? (nested instanceof Error ? Object.getOwnPropertyDescriptor(nested, 'applicationProcessRetirementCheck')?.value : undefined);
    errno = observedCode === 'EPERM' || observedCode === 'ESRCH' ? observedCode
      : nested instanceof Error ? Object.getOwnPropertyDescriptor(nested, 'code')?.value : undefined;
  } } catch { /* Preserve hostile/frozen causes. */ }
  const code = observedCode === 'APPLICATION_PROCESS_CUSTODY_UNAVAILABLE' || observedCode === 'APPLICATION_PROCESS_SHUTDOWN_TIMEOUT'
    ? observedCode : 'APPLICATION_PROCESS_RETIREMENT_FAILED';
  let custody: Awaited<ReturnType<typeof observeApplicationProcessCustody>> | undefined;
  if (errno === 'EPERM' && cause instanceof Error) {
    try {
      let observations = custodyObservations.get(cause);
      if (!observations) { observations = new Map(); custodyObservations.set(cause, observations); }
      let observation = observations.get(pid);
      if (!observation) { observation = observeApplicationProcessCustody(pid); observations.set(pid, observation); }
      custody = await observation;
    } catch { /* Diagnostic probe failure cannot replace retirement failure. */ }
  }
  registerApplicationFailureDiagnostic(cause, { class: 'Error', code,
    ...(custody ? { custody } : {}),
    phase: 'retirement', resourceId, pid, childExited,
    ...(check === 'group-probe' || check === 'signal-send' ? { retirementCheck: check } : {}),
    ...(step === 'post-sigterm-wait' || step === 'post-sigkill-wait' ? { retirementStep: step } : {}),
    ...(typeof waitElapsed === 'number' && Number.isFinite(waitElapsed) && waitElapsed >= 0 ? { retirementWaitElapsedMs: waitElapsed } : {}),
    ...(typeof deniedCount === 'number' && Number.isSafeInteger(deniedCount) && deniedCount >= 0 ? { retirementDeniedProbeCount: deniedCount } : {}),
    ...(terminalProbe === true ? { retirementTerminalProbe: true } : {}),
    ...(terminalProbeResult === 'present' || terminalProbeResult === 'denied' ? { retirementTerminalProbeResult: terminalProbeResult } : {}),
    ...(errno === 'EPERM' || errno === 'ESRCH' ? { errno } : {}) });
}

function registerProcessBoundaryFailure(cause: Cause.Cause<unknown>, id: string, phase: 'configuration' | 'startup'): void {
  const resourceId = id.slice(0, 256).replace(/[^A-Za-z0-9._:/-]/gu, '?');
  for (const reason of cause.reasons) {
    const failure = Cause.isFailReason(reason) ? reason.error : Cause.isDieReason(reason) ? reason.defect : undefined;
    if (failure === undefined) continue;
    let queue = false;
    try { queue = failure instanceof Error && Object.getOwnPropertyDescriptor(failure, 'code')?.value === 'APPLICATION_PROCESS_STARTUP_QUEUE_TIMEOUT'; } catch { /* Preserve original defects. */ }
    registerApplicationFailureDiagnostic(failure, { class: 'Error', resourceId, phase: queue ? 'startup-queue' : phase,
      code: queue ? 'APPLICATION_PROCESS_STARTUP_QUEUE_TIMEOUT' : phase === 'configuration' ? 'APPLICATION_PROCESS_CONFIGURATION_FAILED' : 'APPLICATION_PROCESS_STARTUP_FAILED' });
  }
}

interface ProcessIdentity {
  readonly child: ChildProcess;
  readonly pid: number;
  readonly closed: Promise<void>;
  readonly terminated: Promise<void>;
  readonly exited: boolean;
}

interface OwnedProcess extends ProcessIdentity {
  readonly diagnosticToken: string | undefined; readonly spawnedAt: number;
  readonly qualificationFailure: Promise<void> | undefined;
  installQualification(): Promise<void>; assertQualification(): void; stop(): Promise<void>;
  installMemberUpdates(id: string): ApplicationProcessMemberChannel | undefined;
}

/** Generation paths are launch locations, not executable identity. Keep every
 * other process setting and argument. Commands without a source artifact retain
 * their complete launch configuration. */
function applicationProcessRestartConfiguration(props: ApplicationProcessProps, identity?: string) {
  if (!props.sourceArtifact || identity === undefined) return props;
  if (!/^sha256:[a-f0-9]{64}$/u.test(identity)) throw new Error('APPLICATION_PROCESS_RESTART_IDENTITY_INVALID');
  return { ...props, args: [identity, ...props.args.slice(1)],
    sourceArtifact: { digest: props.sourceArtifact.digest } };
}

async function assertProcessSourceArtifact(props: ApplicationProcessProps): Promise<void> {
  if (!props.sourceArtifact) return;
  const metadata = await lstat(props.sourceArtifact.path);
  if (!metadata.isFile() || metadata.isSymbolicLink() || metadata.size > 64 * 1024 * 1024
    || `sha256:${createHash('sha256').update(await readFile(props.sourceArtifact.path)).digest('hex')}` !== props.sourceArtifact.digest) {
    throw new Error('APPLICATION_PROCESS_SOURCE_ARTIFACT_CHANGED');
  }
}

async function startProcess(props: ApplicationProcessProps, env: Readonly<Record<string, string>>, current: () => Promise<void>,
  beforeSpawn?: () => ReturnType<ApplicationProcessStartCustody['begin']>, retirementCurrent: () => Promise<void> = current,
  qualification?: ApplicationProcessQualificationSelection, authorityLost?: AbortSignal, localMemberUpdate?: LocalDevelopmentMemberProcess): Promise<OwnedProcess> {
  const qualificationData = qualification ? inspectApplicationProcessQualificationSelection(qualification,props) : undefined;
  await current();
  await assertProcessSourceArtifact(props);
  await current();
  // The native compiler uses its actual executable identity. Never infer
  // Node capability from a filename/basename or replace another host runtime.
  const monitoredNodeModule = props.sourceArtifact?.path.endsWith('.mjs')
    && process.platform !== 'win32' && props.executable === process.execPath && process.release.name === 'node'
    && typeof process.versions.node === 'string' && process.versions.bun === undefined;
  const diagnosticToken = monitoredNodeModule ? randomBytes(16).toString('hex') : undefined;
  const monitorUrl = new URL(new URL(import.meta.url).pathname.endsWith('.ts')
    ? './application-process-diagnostic-monitor.ts' : './application-process-diagnostic-monitor.js', import.meta.url);
  if (diagnosticToken) monitorUrl.searchParams.set('diagnosticToken', diagnosticToken);
  if (localMemberUpdate && (!monitoredNodeModule || localMemberUpdateIneligibility(props, Boolean(qualificationData)))) {
    throw new Error('LOCAL_DEV_MEMBER_PROCESS_SELECTION_INVALID');
  }
  // A selected worker also preloads the host-side update receiver.
  const memberUpdateHost = new URL(new URL(import.meta.url).pathname.endsWith('.ts')
    ? './application-process-member-update-host.ts' : './application-process-member-update-host.js', import.meta.url);
  if (localMemberUpdate) {
    memberUpdateHost.searchParams.set('provider', localMemberUpdate.slotProvider.specifier);
    memberUpdateHost.searchParams.set('export', localMemberUpdate.slotProvider.export);
  }
  const args = monitoredNodeModule ? ['--import', monitorUrl.href, ...(localMemberUpdate ? ['--import', memberUpdateHost.href] : []),
    '--', ...props.args] : [...props.args];
  const custody = await beforeSpawn?.();
  if (custody) await current();
  const child = spawn(props.executable, args, { cwd: props.cwd, env: { ...env }, shell: false,
    stdio: qualificationData || localMemberUpdate ? ['ignore', 'pipe', 'pipe', 'pipe'] : ['ignore', 'pipe', 'pipe'],
    detached: process.platform !== 'win32' });
  let exited = false;
  const terminated = new Promise<void>(resolve => child.once('exit', () => { exited = true; resolve(); }));
  const closed = new Promise<void>(resolve => child.once('close', () => resolve()));
  let spawnedAt = 0;
  try { await new Promise<void>((resolve, reject) => {
    child.once('spawn', () => { spawnedAt = Date.now(); resolve(); });
    child.once('error', () => reject(new Error('APPLICATION_PROCESS_START_FAILED')));
  }); } catch (cause) {
    if (custody && child.pid === undefined) {
      try { await closed; await retirementCurrent(); await custody.noSpawn(); }
      catch (recordFailure) { throw applicationReaggregateFailure([cause], [recordFailure], 'Process spawn and custody observation failed.'); }
    }
    throw cause;
  }
  const pid = child.pid;
  if (!pid) throw new Error('APPLICATION_PROCESS_START_FAILED');
  const identity: ProcessIdentity = { child, pid, closed, terminated, get exited() { return exited; } };
  let stopping: Promise<void> | undefined, qualificationSetup: Promise<void> | undefined;
  let channel: ReturnType<typeof bindApplicationProcessQualificationPipe> | undefined;
  let memberChannel: ApplicationProcessMemberChannel | undefined;
  let setupOwner: ReturnType<typeof ownApplicationProcessQualificationSetup> | undefined;
  return { ...identity, diagnosticToken, spawnedAt, get exited() { return exited; },
    get qualificationFailure() { return channel?.failed; },
    installQualification() {
      if (!qualificationData) return Promise.resolve();
      if (qualificationSetup) return Promise.reject(new Error('APPLICATION_PROCESS_QUALIFICATION_ALREADY_INSTALLED'));
      // Called only AFTER acquireRelease and spawned custody registration. A
      // failed setup therefore retains the same process/pipe cleanup owner.
      const pipe = child.stdio[3];
      if (!pipe || !('readable' in pipe) || !('writable' in pipe)) return Promise.reject(new Error('APPLICATION_PROCESS_QUALIFICATION_CHANNEL_MISSING'));
      channel = bindApplicationProcessQualificationPipe(pipe,current,authorityLost);
      const attached = channel;
      setupOwner = ownApplicationProcessQualificationSetup(attached.port,qualificationData.bind,attached.refuse);
      const acceptedSetup = setupOwner;
      qualificationSetup = Promise.resolve().then(async () => {
        attached.assertHealthy(); await acceptedSetup.start(); attached.assertBound();
      }).catch(() => {
        attached.refuse(); throw new Error('APPLICATION_PROCESS_QUALIFICATION_BIND_FAILED');
      });
      return Promise.race([qualificationSetup,attached.failed.then(() => { throw new Error('APPLICATION_PROCESS_QUALIFICATION_CHANNEL_UNCONFIRMED'); })]);
    },
    assertQualification() { channel?.assertHealthy(); setupOwner?.assertHealthy(); },
    installMemberUpdates(id) {
      if (!localMemberUpdate || stopping || exited || memberChannel) return undefined;
      const pipe = child.stdio[3];
      if (!pipe || !('readable' in pipe) || !('writable' in pipe)) return undefined;
      memberChannel = bindApplicationProcessMemberUpdates(pipe, pid, id, localMemberUpdate, current, authorityLost);
      return memberChannel;
    },
    stop() {
      // Closing the source-owned pipe aborts new effects first; actual process
      // retirement and accepted channel/setup work join in parallel. Neither a
      // pipe EOF nor its deadline can establish process/group absence.
      if (!stopping && !qualificationData) {
        const channelClose = memberChannel?.close();
        const stopped = stopProcess(identity, retirementCurrent, props.shutdownTimeoutMs ?? 5_000);
        stopping = channelClose ? joinRetirement(stopped, channelClose) : stopped;
      }
      if (!stopping) {
        const channelClose = channel?.close() ?? Promise.resolve();
        const continuationClose = setupOwner?.close() ?? Promise.resolve();
        const joinedChannel = Promise.allSettled([channelClose,continuationClose,qualificationSetup]).then(outcomes => {
          const closeFailure = outcomes[0];
          if (closeFailure?.status === 'rejected') throw closeFailure.reason;
          const continuationFailure = outcomes[1];
          if (continuationFailure?.status === 'rejected') throw continuationFailure.reason;
          // A joined binding refusal is an operation failure, not lost custody.
        });
        stopping = joinRetirement(stopProcess(identity, retirementCurrent, props.shutdownTimeoutMs ?? 5_000),joinedChannel);
      }
      return stopping;
    } };

}

async function joinRetirement(previous: Promise<void>, current: Promise<void>): Promise<void> {
  const outcomes = await Promise.allSettled([previous, current]);
  const errors: unknown[] = [];
  for (const outcome of outcomes) if (outcome.status === 'rejected'
    && !errors.some(error => Object.is(error, outcome.reason))) errors.push(outcome.reason);
  if (errors.length === 1) throw errors[0];
  if (errors.length > 1) throw new AggregateError(errors, 'Application process retirements failed.', { cause: errors[0] });
}

async function stopProcess(owned: ProcessIdentity, current: () => Promise<void>, timeoutMs = 5_000): Promise<void> {
  // A launcher may exit before its children. Its detached POSIX process group
  // remains the cleanup identity until the last member exits; the root's close
  // event alone is not proof that the workload has stopped.
  await current();
  const initialProbeDeadline = performance.now() + Math.min(timeoutMs, 1_000);
  if (!await boundedProcessExists(owned, current, initialProbeDeadline)) {
    // Natural/group-already-gone retirement still joins the original child's
    // stdio-close event before the enclosing Root may attest completion.
    await owned.closed;
    await current();
    return;
  }
  await signalProcess(owned, 'SIGTERM', current, initialProbeDeadline);
  if (!await waitForExit(owned, timeoutMs, current, 'post-sigterm-wait')) {
    await signalProcess(owned, 'SIGKILL', current, initialProbeDeadline);
    if (!await waitForExit(owned, 5_000, current, 'post-sigkill-wait')) {
      throw Object.assign(new Error(`APPLICATION_PROCESS_SHUTDOWN_TIMEOUT: ${owned.pid}`), { code: 'APPLICATION_PROCESS_SHUTDOWN_TIMEOUT' });
    }
  }
  await owned.closed;
  await current();
}

function processExists(owned: ProcessIdentity): boolean {
  if (process.platform === 'win32') return !owned.exited;
  try { process.kill(-owned.pid, 0); return true; }
  catch (error) {
    if (isAbsentProcess(error)) return false;
    try { if (error instanceof Error) Object.defineProperty(error, 'applicationProcessRetirementCheck', { value: 'group-probe', configurable: true }); } catch { /* Preserve exact custody failure. */ }
    throw error;
  }
}

async function boundedProcessExists(owned: ProcessIdentity, current: () => Promise<void>, deadline: number): Promise<boolean> {
  let lastDenied: unknown;
  for (;;) {
    await current();
    try { return processExists(owned); }
    catch (cause) {
      if (!(cause instanceof Error) || Object.getOwnPropertyDescriptor(cause, 'code')?.value !== 'EPERM') throw cause;
      lastDenied = cause;
    }
    if (performance.now() >= deadline) throw Object.assign(new Error(`APPLICATION_PROCESS_CUSTODY_UNAVAILABLE: ${owned.pid}`, { cause: lastDenied }),
      { code: 'APPLICATION_PROCESS_CUSTODY_UNAVAILABLE', applicationProcessRetirementCheck: 'group-probe' });
    // Shared, at-most-one-second initial/pre-signal grace. A table observation
    // never ends it: only a successful kernel group probe or ESRCH does.
    await new Promise<void>(resolve => setTimeout(resolve, 25));
  }
}

async function signalProcess(owned: ProcessIdentity, signal: NodeJS.Signals, current: () => Promise<void>, probeDeadline: number): Promise<void> {
  await current();
  if (!await boundedProcessExists(owned, current, probeDeadline)) return;
  await current();
  try {
    if (process.platform === 'win32') owned.child.kill(signal);
    else process.kill(-owned.pid, signal);
  } catch (error) {
    if (!isAbsentProcess(error)) {
      try { if (error instanceof Error) Object.defineProperty(error, 'applicationProcessRetirementCheck', { value: 'signal-send', configurable: true }); } catch { /* Preserve exact signal failure. */ }
      throw error;
    }
  }
  await current();
}

async function waitForExit(owned: ProcessIdentity, timeoutMs: number, current: () => Promise<void>, step: 'post-sigterm-wait' | 'post-sigkill-wait'): Promise<boolean> {
  return waitForApplicationProcessGroupExit({ probe: () => processExists(owned), current, pid: owned.pid, timeoutMs, step });
}

function isAbsentProcess(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ESRCH';
}

export type RemoteProbeFailureClass = 'refused' | 'timeout' | 'dns' | 'tls' | 'reset' | 'unreachable' | 'invalid-target' | 'request-aborted' | 'unknown' | 'status';
export interface RemoteReadinessDiagnostic {
  readonly index: number; readonly name: string; readonly ready: boolean;
  readonly targetNodeId?: string; readonly targetWorkloadId?: string;
  readonly probeFailureClass?: RemoteProbeFailureClass; readonly endpointSource?: 'issued-environment' | 'declared';
  readonly probePort?: number; readonly probePath?: '/ready' | '/readyz'; readonly probeHostClass?: 'loopback' | 'service-dns' | 'other';
  readonly lastHttpStatus?: number; readonly observationAgeMs?: number; readonly probeOutcome?: 'http-response' | 'unavailable';
}
export type StartupReadinessValue = boolean | number | string | readonly RemoteReadinessDiagnostic[];
interface StartupDiagnostic {
  readonly workloadId: string;
  readonly privateMessage: (message: string) => string;
  lastFramedStderr?: string;
  privateStderrTail?: string;
  readinessDeadlineAt?: number;
  diagnosticTransport?: 'node-preload' | 'direct-runtime';
  framedStderrSummary?: Readonly<object>;
  startupPhase?: string;
  startupPhaseAt?: number;
  spawnedAt?: number;
  firstStdoutAt?: number;
  firstStderrAt?: number;
  reportedListenerAt?: number;
  failure?: Error;
  startupAdmission?: Readonly<Record<string, number>>;
  readinessBody?: Readonly<Record<string, StartupReadinessValue>>;
  privateReadinessError?: string;
}
function refreshStartupObservation(diagnostic: StartupDiagnostic): void {
  try {
    if (!diagnostic.failure) return;
    updateApplicationFailureStartupObservation(diagnostic.failure, {
      phase: diagnostic.startupPhase ?? Object.getOwnPropertyDescriptor(diagnostic.failure, 'startupPhase')?.value ?? (diagnostic.firstStdoutAt !== undefined || diagnostic.firstStderrAt !== undefined
        ? 'child-output-observed' : 'child-spawned'), transport: diagnostic.diagnosticTransport,
      phaseObservedAtUnixMs: diagnostic.startupPhaseAt,
      firstStdoutAtUnixMs: diagnostic.firstStdoutAt, firstStderrAtUnixMs: diagnostic.firstStderrAt,
      listenerBoundAtUnixMs: diagnostic.reportedListenerAt,
      framedStderr: diagnostic.framedStderrSummary ?? { status: diagnostic.diagnosticTransport === 'direct-runtime' ? 'unavailable' : 'not-observed' },
    });
  } catch { /* Best-effort observation must never replace the failure or stop output delivery. */ }
}
async function observeStartupReadinessBody(response: Response, diagnostic: StartupDiagnostic): Promise<void> {
  diagnostic.readinessBody = Object.freeze({ state: 'not-json' });
  delete diagnostic.privateReadinessError;
  if (!response.headers.get('content-type')?.toLowerCase().includes('application/json') || !response.body) return;
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  let primaryFailure: { readonly cause: unknown } | undefined;
  let cleanupFailure: { readonly cause: unknown } | undefined;
  diagnostic.readinessBody = Object.freeze({ state: 'reading' });
  const observe = async () => {
    while (true) {
      const result = await reader.read();
      if (result.done) break;
      bytes += result.value.byteLength;
      if (bytes > 65_536) {
        diagnostic.readinessBody = Object.freeze({ state: 'oversize' });
        return;
      }
      chunks.push(result.value);
    }
    let parsed: unknown;
    try { parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
    catch { diagnostic.readinessBody = Object.freeze({ state: 'invalid-json' }); return; }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      diagnostic.readinessBody = Object.freeze({ state: 'unrecognized' }); return;
    }
    const observed: Record<string, StartupReadinessValue> = { state: 'parsed' };
    for (const key of ['ready', 'degraded', 'fresh', 'stopping', 'localReady', 'objectStorageReady']) {
      const value: unknown = Object.getOwnPropertyDescriptor(parsed, key)?.value;
      if (typeof value === 'boolean') observed[key] = value;
    }
    for (const key of ['checkpoint', 'processed', 'deadLettered', 'lastSuccessfulCycleAt', 'startupAttempt', 'operationAuthorityWaitSinceUnixMs', 'remoteDependencyCount', 'pendingRemoteDependencyCount', 'firstPendingDependencyIndex']) {
      const value: unknown = Object.getOwnPropertyDescriptor(parsed, key)?.value;
      if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) observed[key] = value;
    }
    const dependency: unknown = Object.getOwnPropertyDescriptor(parsed, 'startupDependency')?.value;
    if (typeof dependency === 'string' && ['initializing', 'ready', 'PostgreSQL operation authority', 'PostgreSQL',
      'nats event log', 'nats command consumer', 'kinesis event log', 'kinesis command consumer',
      'operation-authority', 'attempt-store', 'conversation-store', 'workflow-gateways', 'job-controller'].includes(dependency)) {
      observed.startupDependency = dependency;
    }
    const phase: unknown = Object.getOwnPropertyDescriptor(parsed, 'operationAuthorityPhase')?.value;
    if (typeof phase === 'string' && ['idle', 'authority-schema', 'catalog-stage', 'predecessor-authority',
      'catalog-activate', 'static-authority', 'observation-schema', 'observation-write', 'ready'].includes(phase)) observed.operationAuthorityPhase = phase;
    const waitPoint: unknown = Object.getOwnPropertyDescriptor(parsed, 'operationAuthorityWaitPoint')?.value;
    if (typeof waitPoint === 'string' && ['connection-acquisition', 'advisory-lock', 'advisory-try-lock', 'preparation-poll', 'transaction-work', 'catalog-read-existing',
      'catalog-read-list', 'catalog-write', 'commit', 'complete'].includes(waitPoint)) observed.operationAuthorityWaitPoint = waitPoint;
    const pending: unknown = Object.getOwnPropertyDescriptor(parsed, 'pendingDependencies')?.value;
    if (Array.isArray(pending) && pending.length <= 128) {
      const families = new Set<string>();
      for (const value of pending) {
        if (typeof value !== 'string') continue;
        const family = value.split(':', 1)[0];
        if (family && ['operation-authority', 'database', 'signal-store', 'command-gateway', 'kubernetes-gateway',
          'identity', 'authorization', 'search'].includes(family)) families.add(family);
      }
      if (families.size > 0) observed.pendingDependencies = [...families].sort().join(',');
    }
    const remote: unknown = Object.getOwnPropertyDescriptor(parsed, 'dependencies')?.value;
    if (Array.isArray(remote) && remote.length <= 128) {
      const dependencies: RemoteReadinessDiagnostic[] = [];
      for (const [index, value] of remote.entries()) {
        if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
        const field = (name: string): unknown => Object.getOwnPropertyDescriptor(value, name)?.value;
        const rawName = field('name'), ready = field('ready');
        if (typeof rawName !== 'string' || rawName.length > 256 || typeof ready !== 'boolean') continue;
        const name = diagnostic.privateMessage(rawName).replace(/[^A-Za-z0-9._:/@ +\[\]-]/gu, '?').slice(0, 256);
        const dependency: { -readonly [Key in keyof RemoteReadinessDiagnostic]: RemoteReadinessDiagnostic[Key] } = { index, name, ready };
        for (const key of ['targetNodeId', 'targetWorkloadId'] as const) { // typecast: closed diagnostic identity field names.
          const identity = field(key);
          if (typeof identity === 'string' && identity.length <= 256 && /^[A-Za-z0-9._:-]+$/u.test(identity)) dependency[key] = diagnostic.privateMessage(identity);
        }
        const status = field('lastHttpStatus'), age = field('observationAgeMs');
        if (typeof status === 'number' && Number.isSafeInteger(status) && status >= 100 && status <= 599) dependency.lastHttpStatus = status;
        if (typeof age === 'number' && Number.isSafeInteger(age) && age >= 0) dependency.observationAgeMs = age;
        const error = field('error');
        if (dependency.lastHttpStatus !== undefined) dependency.probeOutcome = 'http-response';
        else if (field('outcome') === 'unavailable' || (typeof error === 'string' && error.length > 0)) dependency.probeOutcome = 'unavailable';
        const failureClass = field('probeFailureClass');
        if (failureClass === 'refused' || failureClass === 'timeout' || failureClass === 'dns' || failureClass === 'tls'
          || failureClass === 'reset' || failureClass === 'unreachable' || failureClass === 'invalid-target'
          || failureClass === 'request-aborted' || failureClass === 'unknown' || failureClass === 'status') dependency.probeFailureClass = failureClass;
        const endpointSource = field('endpointSource'), hostClass = field('probeHostClass'), path = field('probePath'), port = field('probePort');
        if (endpointSource === 'issued-environment' || endpointSource === 'declared') dependency.endpointSource = endpointSource;
        if (hostClass === 'loopback' || hostClass === 'service-dns' || hostClass === 'other') dependency.probeHostClass = hostClass;
        if (path === '/ready' || path === '/readyz') dependency.probePath = path;
        if (typeof port === 'number' && Number.isSafeInteger(port) && port > 0 && port <= 65535) dependency.probePort = port;
        dependencies.push(Object.freeze(dependency));
      }
      if (dependencies.length) {
        observed.remoteDependencies = Object.freeze(dependencies);
        observed.pendingRemoteDependencyCount ??= dependencies.filter(dependency => !dependency.ready).length;
        observed.remoteDependencyCount ??= remote.length;
        const firstPending = dependencies.find(dependency => !dependency.ready);
        if (firstPending) observed.firstPendingDependencyIndex ??= firstPending.index;
      }
    }
    const error: unknown = ['lastError', 'initializationError', 'lastDependencyError']
      .map(key => Object.getOwnPropertyDescriptor(parsed, key)?.value).find(value => typeof value === 'string' && value.length > 0);
    observed.hasError = typeof error === 'string' && error.length > 0;
    if (typeof error === 'string' && error.length > 0) diagnostic.privateReadinessError = diagnostic.privateMessage(error);
    observed.classification = observed.stopping === true ? 'reported-stopping' : observed.hasError === true ? observed.startupDependency ? 'reported-startup-error' : 'reported-cycle-error'
      : observed.ready === false && observed.objectStorageReady === false ? 'object-storage-pending'
      : observed.ready === false && observed.localReady === false ? 'local-gateway-pending'
      : observed.ready === false && typeof observed.pendingRemoteDependencyCount === 'number' && observed.pendingRemoteDependencyCount > 0 ? 'remote-dependency-pending'
      : observed.ready === false && (observed.startupDependency || observed.pendingDependencies) ? 'startup-dependency-pending'
        : observed.ready === false && observed.lastSuccessfulCycleAt === 0 ? 'first-cycle-pending'
        : observed.ready === false && typeof observed.lastSuccessfulCycleAt === 'number' && observed.lastSuccessfulCycleAt > 0 ? 'not-ready-after-success'
          : 'reported-not-ready';
    diagnostic.readinessBody = Object.freeze(observed);
  };
  try { await observe(); }
  catch (cause) {
    primaryFailure = { cause };
    diagnostic.readinessBody = Object.freeze({ state: 'unavailable' });
  }
  try { await reader.cancel(); }
  catch (cause) { cleanupFailure = { cause }; }
  try { reader.releaseLock(); }
  catch (cause) { cleanupFailure ??= { cause }; }
  if (primaryFailure) {
    // Retirement cannot replace the exact read failure, including falsy causes.
    if (cleanupFailure) diagnostic.readinessBody = Object.freeze({ state: 'unavailable', cleanupFailed: true });
    throw primaryFailure.cause;
  }
  if (cleanupFailure) throw cleanupFailure.cause;
}
function attachStartupFrame(error: Error, frame: string, timing: 'before-failure-created' | 'after-failure-created'): void {
  try {
    // Data descriptors are readable by a private passive harness without any
    // getter execution, but omitted by ordinary enumerable JSON/state dumps.
    Object.defineProperties(error, {
      lastFramedStderr: { value: frame, enumerable: false, configurable: true },
      lastFramedStderrTiming: { value: timing, enumerable: false, configurable: true },
    });
  } catch { /* A caller freezing its error cannot change stream delivery. */ }
}
function attachStartupStderrTail(error: Error, tail: string, complete?: boolean): void {
  try {
    Object.defineProperties(error, {
      lastPrivateStderrTail: { value: tail, enumerable: false, configurable: true },
      ...(complete === undefined ? {} : { lastPrivateStderrTailStatus: {
        value: complete ? 'complete' : 'incomplete', enumerable: false, configurable: true,
      } }),
    });
  } catch { /* Preserve a caller's frozen error and original failure identity. */ }
}
async function waitForReady(owned: OwnedProcess, props: ApplicationProcessProps, values: Readonly<Record<string, string>>,
  current: () => Promise<void>, startupDiagnostic: StartupDiagnostic, authorityLost?: AbortSignal, listenerCheck?: string): Promise<void> {
  const readinessStartedAt = Date.now();
  const deadline = readinessStartedAt + props.startupTimeoutMs;
  startupDiagnostic.readinessDeadlineAt = deadline;
  let authorityFailure: { readonly cause: unknown } | undefined;
  let firstSelfConnectFailure: Error | undefined;
  let readinessAttempts = 0;
  let lastHttpStatus: number | undefined;
  let lastHttpStatusAt: number | undefined;
  let firstPrimaryHttpResponseAt: number | undefined;
  let lastProbeOutcome = 'not-started';
  let lastAttemptedCheck: { readonly index: number; readonly url: string; readonly usesBearer: boolean } | undefined;
  let lastStatusCheck: typeof lastAttemptedCheck;
  const diagnosticBodyReset = () => { delete startupDiagnostic.readinessBody; delete startupDiagnostic.privateReadinessError; };
  const observedFetch = async (input: string, init?: RequestInit): Promise<Response> => {
    readinessAttempts++;
    lastProbeOutcome = 'pending';
    let response: Response;
    try {
      if (listenerCheck && input === props.healthUrl) {
        const headers = new Headers(init?.headers);
        headers.set(listenerCheckHeaderName, listenerCheck);
        response = await fetch(input, { ...init, headers });
        if (response.headers.get(listenerCheckHeaderName) !== listenerCheck) {
          await response.body?.cancel();
          response = new Response(null, { status: 503 });
        }
      } else response = await fetch(input, init);
    }
    catch (cause) { lastProbeOutcome = 'no-response'; throw cause; }
    lastProbeOutcome = 'http-response';
    const status = response.status;
    if (Number.isInteger(status) && status >= 100 && status <= 599) { lastHttpStatus = status; lastHttpStatusAt = Date.now(); lastStatusCheck = lastAttemptedCheck; }
    // Only the failed primary owned health probe has this framework shape.
    // The body never decides readiness; the existing status/fences still do.
    if (input === props.healthUrl) {
      firstPrimaryHttpResponseAt ??= Date.now();
      diagnosticBodyReset();
      if (!response.ok) await observeStartupReadinessBody(response, startupDiagnostic);
    }
    return response;
  };
  const checkCurrent = async () => {
    try { await current(); }
    catch (cause) {
      authorityFailure ??= { cause };
      try {
        if (cause instanceof Error) Object.defineProperties(cause, {
          startupFailurePhase: { value: 'currentness', enumerable: false, configurable: true },
          startupWorkloadId: { value: startupDiagnostic.workloadId, enumerable: false, configurable: true },
          startupPid: { value: owned.pid, enumerable: false, configurable: true },
        });
      } catch { /* Preserve the exact cause even when frozen or prototype inspection throws. */ }
      throw cause;
    }
  };
  while (!owned.exited && Date.now() < deadline) {
    await checkCurrent();
    let ready = false;
    try {
      ready = await applicationProcessReadiness(props, values, deadline, checkCurrent, observedFetch, (index, url, usesBearer) => {
        lastAttemptedCheck = Object.freeze({ index, url, usesBearer });
      }, undefined, authorityLost, cause => { firstSelfConnectFailure ??= cause; });
    } catch (cause) {
      // A loss from any nested fence stays
      // authoritative even if a later currentness probe would succeed.
      if (authorityFailure) throw authorityFailure.cause;
      try {
        if (cause instanceof Error) Object.defineProperties(cause, {
          startupFailurePhase: { value: 'probe', enumerable: false, configurable: true },
          startupWorkloadId: { value: startupDiagnostic.workloadId, enumerable: false, configurable: true },
          startupPid: { value: owned.pid, enumerable: false, configurable: true },
        });
      } catch { /* Observation cannot replace the original cause. */ }
      // Known probe outages now return false. Preserve every remaining cause,
      // including falsy rejections, instead of manufacturing a startup timeout.
      throw cause;
    }
    await checkCurrent();
    if (ready && !owned.exited && Date.now() < deadline) return;
    await Promise.race([owned.closed, new Promise<void>(resolve => setTimeout(resolve, 25))]);
  }
  const code = owned.exited ? 'APPLICATION_PROCESS_EXITED_BEFORE_READY' : 'APPLICATION_PROCESS_READINESS_TIMEOUT';
  // Fixed source-owned metadata lets callers classify startup without reading
  // arbitrary exception text, child output, URLs, environment or credentials.
  const reason = owned.exited ? 'child-exit' : readinessAttempts === 0 ? 'probe-not-started'
    : lastProbeOutcome === 'no-response' || lastHttpStatus === undefined ? 'probe-unavailable' : lastHttpStatus >= 200 && lastHttpStatus < 300 ? 'probe-incomplete' : 'http-not-ready';
  const exitCode = owned.child.exitCode;
  const signal = owned.child.signalCode;
  const failure = Object.assign(new Error(code), { code, phase: 'readiness', reason, startupTimeoutMs: props.startupTimeoutMs, workloadId: startupDiagnostic.workloadId, pid: owned.pid, readinessAttempts, lastProbeOutcome,
    ...(startupDiagnostic.startupAdmission ?? {}),
    readinessStartedAtUnixMs: readinessStartedAt, readinessDeadlineAtUnixMs: deadline,
    readinessElapsedMs: Math.max(0, Date.now() - readinessStartedAt),
    startupPhase: startupDiagnostic.startupPhase ?? (firstPrimaryHttpResponseAt !== undefined ? 'health-probe-responded'
      : startupDiagnostic.firstStdoutAt !== undefined || startupDiagnostic.firstStderrAt !== undefined ? 'child-output-observed' : 'child-spawned'),
    exitCode: exitCode === null || Number.isSafeInteger(exitCode) ? exitCode : null,
    signal: typeof signal === 'string' && /^SIG[A-Z0-9]{1,24}$/u.test(signal) ? signal : null,
    ...(lastAttemptedCheck ? { lastReadinessCheckIndex: lastAttemptedCheck.index,
      lastReadinessCheckKind: lastAttemptedCheck.url === props.healthUrl ? 'primary' : 'additional',
      lastReadinessCheckUsesBearer: lastAttemptedCheck.usesBearer } : {}),
    ...(lastStatusCheck ? { lastHttpStatusCheckIndex: lastStatusCheck.index,
      lastHttpStatusCheckKind: lastStatusCheck.url === props.healthUrl ? 'primary' : 'additional',
      lastHttpStatusCheckUsesBearer: lastStatusCheck.usesBearer } : {}),
    ...(lastHttpStatus === undefined ? {} : { lastHttpStatus, lastHttpStatusAgeMs: Math.max(0, Date.now() - (lastHttpStatusAt ?? Date.now())) }),
    ...(startupDiagnostic.spawnedAt === undefined ? {} : { childSpawnedAtUnixMs: startupDiagnostic.spawnedAt }),
    ...(startupDiagnostic.firstStdoutAt === undefined ? {} : { firstStdoutObservedAtUnixMs: startupDiagnostic.firstStdoutAt }),
    ...(startupDiagnostic.firstStderrAt === undefined ? {} : { firstStderrObservedAtUnixMs: startupDiagnostic.firstStderrAt }),
    ...(startupDiagnostic.reportedListenerAt === undefined ? {} : { reportedListenerAtUnixMs: startupDiagnostic.reportedListenerAt }),
    ...(firstPrimaryHttpResponseAt === undefined ? {} : { firstPrimaryHttpResponseAtUnixMs: firstPrimaryHttpResponseAt }),
    ...(startupDiagnostic.startupPhase ? { startupPhaseAgeMs: Math.max(0, Date.now() - (startupDiagnostic.startupPhaseAt ?? Date.now())) } : {}),
    ...(startupDiagnostic.readinessBody ? { readiness: startupDiagnostic.readinessBody } : {}) });
  registerApplicationFailureDiagnostic(failure, { class: 'Error', code, phase: 'readiness', reason,
    resourceId: startupDiagnostic.workloadId, pid: owned.pid, exitCode: failure.exitCode, signal: failure.signal,
    readinessDeadlineAtUnixMs: deadline, ...(lastHttpStatus === undefined ? {} : { lastHttpStatus }),
    ...(startupDiagnostic.readinessBody ? { readiness: startupDiagnostic.readinessBody } : {}) });
  startupDiagnostic.failure = failure;
  refreshStartupObservation(startupDiagnostic);
  try {
    if (lastAttemptedCheck) Object.defineProperty(failure, 'privateReadinessCheckUrl', {
      value: startupDiagnostic.privateMessage(lastAttemptedCheck.url), enumerable: false });
    if (lastStatusCheck) Object.defineProperty(failure, 'privateLastHttpStatusCheckUrl', {
      value: startupDiagnostic.privateMessage(lastStatusCheck.url), enumerable: false });
  } catch { /* URL formatting cannot replace the classified startup failure. */ }
  // Keep the original Error graph available at the owner boundary without
  // adding raw transport messages or stacks to public diagnostics or ordinary
  // Error.cause inspection. A prior retry is context, not the cause of a child exit.
  if (!owned.exited && firstSelfConnectFailure) Object.defineProperty(failure, 'privateReadinessTransportCause', {
    value: firstSelfConnectFailure, enumerable: false });
  if (startupDiagnostic.privateReadinessError !== undefined) Object.defineProperty(failure, 'privateReadinessError', {
    value: startupDiagnostic.privateReadinessError, enumerable: false });
  if (startupDiagnostic.lastFramedStderr !== undefined) attachStartupFrame(failure, startupDiagnostic.lastFramedStderr, 'before-failure-created');
  if (startupDiagnostic.privateStderrTail !== undefined) attachStartupStderrTail(failure, startupDiagnostic.privateStderrTail);
  throw failure;
}

/** @internal No listener/effect ownership; suitable for mock-fetch controls. */
export async function applicationProcessReadiness(props: ApplicationProcessProps, values: Readonly<Record<string, string>>,
  deadline: number, current: () => Promise<void>, fetchImplementation: (input: string, init?: RequestInit) => Promise<Response> = fetch,
  onCheck?: (index: number, url: string, usesBearer: boolean) => void,
  onObservation?: (value: ApplicationProcessReadinessObservation) => void,
  authorityLost?: AbortSignal, onStartupSelfConnect?: (cause: Error) => void): Promise<boolean> {
  const checks = [...(props.readinessChecks?.some(check => check.url === props.healthUrl) ? [] : [{ url: props.healthUrl }]), ...(props.readinessChecks ?? [])];
  const began = onObservation ? Date.now() : 0;
  let observedIndex = -1, stepStartedAt = began;
  let previousStep: ApplicationProcessReadinessObservation['step'] | undefined;
  let durations: Pick<ApplicationProcessReadinessObservation, 'currentnessBeforeMs' | 'requestMs' | 'bodyRetirementMs' | 'currentnessAfterMs'> = {};
  const observe = (checkIndex: number, step: ApplicationProcessReadinessObservation['step'], outcome: ApplicationProcessReadinessObservation['outcome'], httpStatus?: number, probeSignalAborted?: boolean) => {
    if (!onObservation) return;
    try {
      const now = Date.now();
      if (observedIndex !== checkIndex) { observedIndex = checkIndex; previousStep = undefined; durations = {}; }
      if (previousStep !== undefined && previousStep !== step) {
        const elapsed = Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, now - stepStartedAt));
        if (previousStep === 'currentness-before') durations = { ...durations, currentnessBeforeMs: elapsed };
        else if (previousStep === 'request') durations = { ...durations, requestMs: elapsed };
        else if (previousStep === 'body-retirement') durations = { ...durations, bodyRetirementMs: elapsed };
        else if (previousStep === 'currentness-after') durations = { ...durations, currentnessAfterMs: elapsed };
      }
      if (previousStep !== step) stepStartedAt = now;
      previousStep = step;
      onObservation(Object.freeze({ checkIndex, step, outcome, ...durations, elapsedMs: Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, now - began)),
        deadlineAtUnixMs: deadline, deadlineRemainingMs: Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, deadline - now)),
        ...(httpStatus === undefined ? {} : { httpStatus }), ...(probeSignalAborted === undefined ? {} : { probeSignalAborted }) }));
    } catch { /* A passive observer cannot change readiness or its error. */ }
  };
  for (const [index, check] of checks.entries()) {
    observe(index, 'currentness-before', 'pending');
    authorityLost?.throwIfAborted();
    await current();
    authorityLost?.throwIfAborted();
    if (Date.now() >= deadline) { observe(index, 'completed', 'deadline-before-probe'); return false; }
    let token: string | undefined;
    if ('bearerEnvironmentName' in check) {
      token = values[check.bearerEnvironmentName];
      if (check.tokenFormat === 'workflow-callers') {
        const callers: unknown = JSON.parse(token ?? 'null');
        if (!Array.isArray(callers) || !callers.length || !callers[0] || typeof callers[0] !== 'object'
          || typeof Reflect.get(callers[0], 'token') !== 'string') throw new Error('APPLICATION_PROCESS_READINESS_CREDENTIAL_INVALID');
        token = Reflect.get(callers[0], 'token');
      }
      if (!token || /[\0\r\n]/u.test(token)) throw new Error('APPLICATION_PROCESS_READINESS_CREDENTIAL_INVALID');
    }
    try { onCheck?.(index, check.url, token !== undefined); } catch { /* Observations cannot change the probe. */ }
    // A generated host's remote readiness frontier is bounded at 1000 ms.
    // Leave time to return its classified body; the aggregate startup deadline
    // remains authoritative for every probe and is never extended here.
    authorityLost?.throwIfAborted();
    const timeout = AbortSignal.timeout(Math.max(1, Math.min(1500, deadline - Date.now())));
    const signal = authorityLost ? AbortSignal.any([timeout, authorityLost]) : timeout;
    let response: Response | undefined;
    observe(index, 'request', 'pending');
    try {
      response = await fetchImplementation(check.url, {
        ...(token ? { headers: { authorization: `Bearer ${token}` } } : {}), signal, redirect: 'error',
      });
      observe(index, 'body-retirement', 'pending', response.status);
      // A socket can close after headers arrive, so body retirement belongs to
      // the same narrowly classified probe IO boundary.
      await response.body?.cancel();
    } catch (cause) {
      // Currentness is outside transport normalization and wins even for a
      // one-shot/falsy fence rejection. Unknown probe failures remain fatal.
      observe(index, 'currentness-after', 'pending', undefined, signal.aborted);
      authorityLost?.throwIfAborted();
      await current();
      authorityLost?.throwIfAborted();
      if (onStartupSelfConnect && response === undefined && !signal.aborted && darwinLoopbackReadinessSelfConnect(cause, check.url)) {
        try { onStartupSelfConnect(cause); } catch { /* Private retention cannot change probe behavior. */ }
      } else if (!applicationProcessReadinessUnavailable(cause, signal)) {
        throw cause;
      }
      observe(index, 'completed', 'transport-unavailable', undefined, signal.aborted);
      return false;
    }
    observe(index, 'currentness-after', 'pending', response.status, signal.aborted);
    authorityLost?.throwIfAborted();
    await current();
    authorityLost?.throwIfAborted();
    if (Date.now() >= deadline) { observe(index, 'completed', 'deadline-after-probe', response.status, signal.aborted); return false; }
    if (!response.ok) { observe(index, 'completed', 'http-not-ready', response.status, signal.aborted); return false; }
    observe(index, 'completed', 'ready', response.status, signal.aborted);
  }
  return true;
}

/** Most probes one readiness confirmation sends; the deadline bounds them too. */
export const applicationProcessRecoveryReadinessAttempts = 5;
const recoveryReadinessRetryDelayMs = 250;

/** @internal One running process's readiness confirmation (after apply, update or
 * restart, and each passive monitor sample). It repeats the existing readiness
 * probe until the process answers ready, for at most a bounded number of probes
 * within the host policy's deadline, so one late answer from a loaded host is
 * not a failure. A failed primary answer's closed classified body is reported
 * through onReadinessBody (private diagnostic data; it never decides readiness).
 * Currentness and authority loss stay fatal exactly as in a single probe. */
export async function applicationProcessRecoveryReadiness(props: ApplicationProcessProps, values: Readonly<Record<string, string>>,
  input: { readonly timeoutMs: number; readonly current: () => Promise<void>; readonly authorityLost?: AbortSignal;
    readonly fetchImplementation?: (input: string, init?: RequestInit) => Promise<Response>;
    readonly onObservation?: (value: ApplicationProcessReadinessObservation) => void;
    readonly onReadinessBody?: (value: Readonly<Record<string, StartupReadinessValue>>) => void }): Promise<boolean> {
  if (!Number.isSafeInteger(input.timeoutMs) || input.timeoutMs < 1) throw new Error('LOCAL_APPLICATION_STARTUP_HOST_POLICY_INVALID');
  // The same declaration check as the start path: a malformed declaration fails closed.
  validateDeclaration(props);
  const fetchImplementation = input.fetchImplementation ?? fetch;
  const deadline = Date.now() + input.timeoutMs;
  const redactor = makeCommandRedactor(applicationProcessSecretValues(values, new Set(props.sensitiveEnvironmentNames)));
  const diagnostic: StartupDiagnostic = { workloadId: 'recovery',
    privateMessage: message => applicationProcessPrivateDiagnosticMessage(message, redactor.redact) };
  const observedFetch = async (url: string, init?: RequestInit): Promise<Response> => {
    const response = await fetchImplementation(url, init);
    if (url === props.healthUrl && !response.ok && input.onReadinessBody) {
      try {
        await observeStartupReadinessBody(response, diagnostic);
        if (diagnostic.readinessBody) input.onReadinessBody(diagnostic.readinessBody);
      } catch { /* A diagnostic body read never changes the probe's classified outcome. */ }
    }
    return response;
  };
  for (let attempt = 1; ; attempt++) {
    input.authorityLost?.throwIfAborted();
    if (await applicationProcessReadiness(props, values, deadline, input.current, observedFetch, undefined, input.onObservation, input.authorityLost)) return true;
    if (attempt >= applicationProcessRecoveryReadinessAttempts || Date.now() + recoveryReadinessRetryDelayMs >= deadline) return false;
    await new Promise<void>(resolve => {
      const timer = setTimeout(done, recoveryReadinessRetryDelayMs);
      function done() { clearTimeout(timer); input.authorityLost?.removeEventListener('abort', done); resolve(); }
      input.authorityLost?.addEventListener('abort', done, { once: true });
    });
  }
}

/** Darwin refuses an IPv4 TCP connection to the same local address and port.
 * Node reports the wildcard socket address and its OS-assigned port in the
 * synchronous connect error's message, without a separate localPort field. */
function darwinLoopbackReadinessSelfConnect(cause: unknown, url: string): cause is Error {
  if (process.platform !== 'darwin' || !isNativeError(cause)) return false;
  const descriptor = (error: Error, key: string): unknown => Object.getOwnPropertyDescriptor(error, key)?.value;
  const error: unknown = descriptor(cause, 'cause');
  if (!isNativeError(error) || descriptor(error, 'code') !== 'EINVAL'
    || descriptor(error, 'syscall') !== 'connect' || descriptor(error, 'address') !== '127.0.0.1') return false;
  const target = URL.parse(url);
  if (!target) return false;
  const port = Number(target.port || '80');
  return target.protocol === 'http:' && target.hostname === '127.0.0.1'
    && descriptor(error, 'port') === port
    && descriptor(error, 'message') === `connect EINVAL 127.0.0.1:${port} - Local (0.0.0.0:${port})`;
}

/** Only actual connection/socket errors and this probe's own timeout are outages. */
function applicationProcessReadinessUnavailable(cause: unknown, signal: AbortSignal): boolean {
  if (signal.aborted && cause === signal.reason) return true;
  if (!(cause instanceof Error)) return false;
  const nested = Object.getOwnPropertyDescriptor(cause, 'cause')?.value;
  for (const failure of [cause, nested]) {
    if (!(failure instanceof Error)) continue;
    if (signal.aborted && failure === signal.reason) return true;
    const code = Object.getOwnPropertyDescriptor(failure, 'code')?.value;
    // Bun's fetch reports the own-data code ConnectionRefused for an unbound
    // listener. Keep this a closed transport-code list, never an error/message rule.
    if (typeof code === 'string' && ['ConnectionRefused', 'ECONNREFUSED', 'ECONNRESET', 'EPIPE', 'ETIMEDOUT',
      'EHOSTUNREACH', 'ENETUNREACH', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET',
      'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT'].includes(code)) return true;
  }
  return false;
}

function validateDeclaration(props: ApplicationProcessProps): void {
  const url = new URL(props.healthUrl);
  if (!isAbsolute(props.executable) || !isAbsolute(props.cwd)
    || [props.executable, props.cwd].some(value => /[\0\r\n]/u.test(value))
    || props.args.some(value => value.includes('\0'))
    || (props.sourceArtifact !== undefined && (props.args[0] !== props.sourceArtifact.path
      || !isAbsolute(props.sourceArtifact.path) || !/\.(mjs|cjs|js)$/u.test(props.sourceArtifact.path)
      || !/^sha256:[a-f0-9]{64}$/u.test(props.sourceArtifact.digest)))
    || !/^sha256:[a-f0-9]{64}$/u.test(props.configurationDigest)
    || (props.shutdownTimeoutMs !== undefined && (!Number.isSafeInteger(props.shutdownTimeoutMs) || props.shutdownTimeoutMs < 1 || props.shutdownTimeoutMs > 120_000))
    || !Number.isSafeInteger(props.startupTimeoutMs) || props.startupTimeoutMs < 1 || props.startupTimeoutMs > 120_000
    || url.protocol !== 'http:' || !['127.0.0.1', '[::1]'].includes(url.hostname)
    || url.username || url.password || url.hash || url.search
    || (props.listenerHandoff !== undefined && (props.listenerHandoff !== 'loopback-http'
      || url.hostname !== '127.0.0.1' || !url.port || !['/ready', '/readyz', '/__archimancy/v1/readyz'].includes(url.pathname)
      || props.environmentNames.includes(listenerCheckEnvironmentName) || Boolean(props.readinessChecks?.length)))
    || props.readinessChecks?.some(check => {
      const endpoint = new URL(check.url);
      return endpoint.protocol !== 'http:' || endpoint.hostname !== '127.0.0.1' || !endpoint.port
        || endpoint.username || endpoint.password || endpoint.hash || endpoint.search
        || !props.environmentNames.includes(check.bearerEnvironmentName)
        || !props.sensitiveEnvironmentNames.includes(check.bearerEnvironmentName)
        || !['literal', 'workflow-callers'].includes(check.tokenFormat);
    })
    || new Set(props.environmentNames).size !== props.environmentNames.length
    || !Array.isArray(props.sensitiveEnvironmentNames)
    || new Set(props.sensitiveEnvironmentNames).size !== props.sensitiveEnvironmentNames.length
    || props.sensitiveEnvironmentNames.some(name => !props.environmentNames.includes(name))
    || props.environmentNames.some(name => !/^[A-Za-z_][A-Za-z0-9_]*$/u.test(name))) {
    throw new Error('APPLICATION_PROCESS_DECLARATION_INVALID');
  }
}
