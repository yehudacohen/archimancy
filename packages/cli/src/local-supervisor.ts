// typecast-file-boundary: Persisted supervisor records and driver output are validated at this process boundary.
import { runLocalCommand as runCommand } from './local-command.js';
import { startLocalDockerContainer } from './local-docker-start.js';
import { LocalPortReservations } from './local-port-reservations.js';

import { applicationLocalFailedStartDiscardCommand, applicationLocalRetainedDiscardFlag } from '@archimancy/deployment-alchemy/local-postgres';
import { spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { Stats } from 'node:fs';
import { access, chmod, lstat, mkdir, open, readFile, rename, rm, rmdir, writeFile } from 'node:fs/promises';
import { Socket } from 'node:net';
import { join, resolve } from 'node:path';
import {
  digestLocalSupervisorPlan,
  type LocalSupervisorBinding,
  type LocalSupervisorContainer,
  type LocalSupervisorEnvironment,
  type LocalSupervisorPlan,
  type LocalSupervisorProcess,
  type LocalSupervisorResource,
  validateLocalSupervisorPlan,
} from '@archimancy/deployment-contract';

export interface LocalSupervisorIo {
  readonly cwd: string;
  stdout(message: string): void;
  stderr(message: string): void;
}

export interface LocalSupervisorDriverResource {
  readonly resourceId: string;
  readonly runtimeId: string;
  readonly kind: 'process' | 'container';
  readonly pid?: number;
  readonly volumes?: readonly { readonly id: string; readonly retained: boolean }[];
}

export interface LocalSupervisorDriver {
  startProcess(resource: LocalSupervisorProcess, environment: Readonly<Record<string, string>>): Promise<LocalSupervisorDriverResource>;
  startContainer(resource: LocalSupervisorContainer, environment: Readonly<Record<string, string>>, ports: Readonly<Record<string, number>>, identity: string): Promise<LocalSupervisorDriverResource>;
  stop(resource: LocalSupervisorDriverResource): Promise<void>;
  remove(resource: LocalSupervisorDriverResource, options?: { readonly removeRetainedVolumes?: boolean }): Promise<void>;
  waitHealthy(resource: LocalSupervisorResource, bindings: Readonly<Record<string, string | number>>): Promise<void>;
  /** Resolves declared post-readiness outputs without exposing them through logs. */
  resolveBindings?(resource: LocalSupervisorContainer, runtime: LocalSupervisorDriverResource, bindings?: Readonly<Record<string, string | number>>): Promise<Readonly<Record<string, string | number>>>;
  /** Resolves when a supervised runtime exits for any reason. */
  waitForExit?(resource: LocalSupervisorDriverResource): Promise<void>;
}

export interface LocalSupervisorOptions {
  readonly stateRoot?: string;
  readonly driver?: LocalSupervisorDriver;
  readonly signal?: AbortSignal;
  readonly stopOnAbort?: boolean;
  readonly allocatePort?: () => Promise<number>;
  readonly lifecycle?: LocalSupervisorLifecycle;
  /**
   * Operation-host environment used only to resolve explicitly declared
   * hostEnvironment bindings and the minimal child toolchain environment.
   * Defaults to process.env; undeclared names are never forwarded.
   */
  readonly hostEnvironment?: Readonly<Record<string, string | undefined>>;
}

export interface LocalSupervisorLifecycleContext {
  readonly stateDirectory: string;
  readonly bindings: Readonly<Record<string, string | number>>;
}

export interface LocalSupervisorLifecycle {
  resourceReady?(
    resource: LocalSupervisorResource,
    context: LocalSupervisorLifecycleContext,
  ): Promise<Readonly<Record<string, string | number>> | void>;
  beforeReset?(context: LocalSupervisorLifecycleContext): Promise<void>;
}

export interface LocalSupervisorSession {
  readonly stateDirectory: string;
  readonly state: LocalSupervisorState;
  /** Resolves only when bounded automatic recovery is exhausted. */
  readonly failed: Promise<Error>;
  /** Restarts process resources in the selected reload groups without churning providers. */
  reload(reloadGroups?: readonly string[]): Promise<LocalSupervisorState>;
  /** Reconciles a newly compiled plan under the existing lease and retained bindings. */
  reconcile(plan: LocalSupervisorPlan, retainOnly?: LocalRetainOnlyTransitionRequest): Promise<LocalSupervisorState>;
  stop(): Promise<void>;
  reset(): Promise<void>;
}

export interface LocalSupervisorState {
  readonly apiVersion: 'archimancy.localSupervisorState/v1alpha1';
  readonly application: string;
  readonly target: string;
  readonly profile: string;
  readonly projectDigest: string;
  readonly planDigest: string;
  readonly leaseId: string;
  readonly startedAt: string;
  readonly bindings: Readonly<Record<string, string | number>>;
  readonly resources: readonly LocalSupervisorDriverResource[];
  readonly retainedInventory?: readonly LocalDetachedRetainedVolume[];
}

export interface LocalRetainOnlyTransitionResource {
  readonly resourceId: string;
  readonly runtimeId: string;
  readonly kind: 'process' | 'container';
  readonly volumes: readonly { readonly id: string; readonly retained: true }[];
}

export interface LocalRetainOnlyTransitionRequest {
  readonly apiVersion: 'archimancy.localRetainOnlyTransitionRequest/v1alpha1';
  readonly transitionId: string;
  readonly application: string;
  readonly target: string;
  readonly profile: string;
  readonly projectDigest: string;
  readonly leaseId: string;
  readonly sourcePlanDigest: string;
  readonly targetPlanDigest: string;
  readonly removedResources: readonly LocalRetainOnlyTransitionResource[];
  readonly preservedResources: readonly LocalRetainOnlyTransitionResource[];
}

export interface LocalDetachedRetainedVolume {
  readonly volumeId: string;
  readonly resourceId: string;
  readonly sourceRuntimeId: string;
  readonly sourcePlanDigest: string;
  readonly lastLifecycleOwner: 'application';
  readonly detachedAt: string;
}

interface LocalRetainOnlyTransitionRecord extends Omit<LocalRetainOnlyTransitionRequest, 'apiVersion'> {
  readonly apiVersion: 'archimancy.localRetainOnlyTransition/v1alpha1';
  readonly status: 'prepared' | 'removing' | 'target-ready' | 'target-failed' | 'committed';
  readonly recoveryLeaseIds: readonly string[];
  readonly completedRemovedResourceIds: readonly string[];
  readonly preparedAt: string;
  readonly committedAt?: string;
}

interface LocalRetainedInventoryRecord {
  readonly apiVersion: 'archimancy.localRetainedInventory/v1alpha1';
  readonly volumes: readonly LocalDetachedRetainedVolume[];
}

interface LocalSupervisorLease {
  readonly apiVersion: 'archimancy.localSupervisorLease/v1alpha1';
  readonly pid: number;
  readonly leaseId: string;
  readonly acquiredAt: string;
}

export async function startLocalSupervisor(
  plan: LocalSupervisorPlan,
  io: LocalSupervisorIo,
  options: LocalSupervisorOptions = {},
): Promise<LocalSupervisorSession> {
  const validation = validateLocalSupervisorPlan(plan);
  if (!validation.valid) {
    throw new Error(validation.diagnostics.map(({ code, message }) => `${code}: ${message}`).join('\n'));
  }
  // A caller may retain and mutate its input graph. A live lease must never
  // derive later provider ownership from that externally held object.
  let activePlan = structuredClone(plan);
  const hostEnvironment = options.hostEnvironment ?? process.env;
  const hostEnvironmentValues = resolveHostEnvironmentBindings(activePlan, hostEnvironment);
  const stateDirectory = options.stateRoot
    ?? resolve(io.cwd, '.archimancy', 'local', plan.target, safePathSegment(plan.projectDigest));
  await mkdir(stateDirectory, { recursive: true });
  const lease = await acquireLocalSupervisorLease(stateDirectory);
  const portBroker = new LocalPortReservations();
  const reservations = options.allocatePort ? undefined : portBroker;
  let publicBindings: Record<string, string | number>;
  const releaseForResource = async (resource: LocalSupervisorResource): Promise<void> => {
    await reservations?.release(localResourcePorts(resource, activePlan, publicBindings));
  };
  const driver = options.driver ?? nodeLocalSupervisorDriver(io, hostEnvironment, releaseForResource);
  const retiredResources = new WeakSet<LocalSupervisorDriverResource>();
  const statePath = join(stateDirectory, 'state.json');
  const secretsPath = join(stateDirectory, 'credentials.json');
  const retainedInventoryPath = join(stateDirectory, 'retained-inventory.json');
  const retainOnlyTransitionPath = join(stateDirectory, 'retain-only-transition.json');
  const allocatePort = options.allocatePort ?? (() => portBroker.allocate());
  let secretValues: Record<string, string>;
  let retainedInventory: LocalDetachedRetainedVolume[] = [];
  let recoveredTransition: LocalRetainOnlyTransitionRecord | undefined;
  try {
    retainedInventory = await readRetainedInventory(retainedInventoryPath);
    const prior = await readSupervisorState(statePath);
    recoveredTransition = await readRetainOnlyTransition(retainOnlyTransitionPath);
    if (recoveredTransition && recoveredTransition.status !== 'committed') {
      if (!prior) throw new Error('Retain-only recovery requires the exact persisted source supervisor state.');
      validateRetainOnlyRecovery(recoveredTransition, prior, activePlan);
      recoveredTransition = {
        ...recoveredTransition,
        recoveryLeaseIds: [...new Set([...recoveredTransition.recoveryLeaseIds, lease.leaseId])],
      };
      await writeRetainOnlyTransition(retainOnlyTransitionPath, recoveredTransition);
    }
    if (prior) await stopRecordedResources(prior.resources, driver, io, { retired: retiredResources });
    if (recoveredTransition && recoveredTransition.status !== 'committed') {
      for (const resource of recoveredTransition.removedResources) {
        if (recoveredTransition.completedRemovedResourceIds.includes(resource.resourceId)) continue;
        await driver.remove(resource, { removeRetainedVolumes: false });
        retainedInventory = mergeRetainedInventory(
          retainedInventory,
          detachedVolumes(resource, recoveredTransition.sourcePlanDigest),
        );
        recoveredTransition = transitionProgress(recoveredTransition, resource.resourceId, 'removing');
        await writeRetainedInventory(retainedInventoryPath, retainedInventory);
        await writeRetainOnlyTransition(retainOnlyTransitionPath, recoveredTransition);
      }
    }
    secretValues = await resolveSecretBindings(activePlan.bindings, secretsPath);
    publicBindings = await resolvePublicBindings(activePlan, allocatePort, prior?.bindings);
    for (const resource of activePlan.resources) {
      await reservations?.reserve(localResourcePorts(resource, activePlan, publicBindings));
    }
  } catch (cause) {
    await reservations?.close();
    // A stale supervisor PID does not prove every recorded resource retired.
    if (!(cause instanceof LocalIncompleteRetirementError)) {
      await releaseLocalSupervisorLease(stateDirectory, lease.leaseId);
    }
    throw cause;
  }
  const allBindings: Record<string, string | number> = { ...publicBindings, ...secretValues, ...hostEnvironmentValues };
  const runtimeByResourceId = new Map<string, LocalSupervisorDriverResource>();
  const generationByResourceId = new Map<string, number>();
  const recoveryAttemptsByResourceId = new Map<string, number>();
  const startedAt = new Date().toISOString();
  // stopped closes admission/recovery as soon as stopping is requested.
  // Completion is separate: a rejected stop never makes a later call succeed.
  let stopped = false;
  let stopCompleted = false;
  let stopInProgress: Promise<void> | undefined;
  let resetting = false;
  let operation = Promise.resolve();
  let resolveFailed!: (error: Error) => void;
  let sessionFailure: Error | undefined;
  const failed = new Promise<Error>((resolveFailure) => { resolveFailed = resolveFailure; });
  const failSession = (error: Error): void => {
    if (sessionFailure) return;
    sessionFailure = error;
    resolveFailed(error);
  };

  const currentRecords = (): LocalSupervisorDriverResource[] => topologicalLocalResources(activePlan.resources)
    .flatMap((resource) => {
      const runtime = runtimeByResourceId.get(resource.id);
      return runtime ? [runtime] : [];
    });
  const writeCurrentState = async (): Promise<LocalSupervisorState> => {
    const next = supervisorState(activePlan, lease, startedAt, publicBindings, currentRecords(), retainedInventory);
    await writeSupervisorState(statePath, next);
    return next;
  };
  const startResource = async (resource: LocalSupervisorResource): Promise<LocalSupervisorDriverResource | undefined> => {
    if (resource.kind === 'external') return undefined;
    const unresolved = runtimeByResourceId.get(resource.id);
    if (unresolved) throw new LocalIncompleteRetirementError([unresolved]);
    const environment = {
      ...Object.fromEntries(resource.environment.map((entry) => [entry.name,
        resolveEnvironment(entry, allBindings, resource.kind)])),
      ...(resource.kind === 'process' ? {
        ARCHIMANCY_APPLICATION_NAME: activePlan.application,
        ARCHIMANCY_DEPLOYMENT_TARGET: activePlan.target,
        ARCHIMANCY_ENVIRONMENT_ID: `${activePlan.target}:${activePlan.profile}`,
        ARCHIMANCY_LOCAL_STATE_DIRECTORY: stateDirectory,
        ARCHIMANCY_SCHEDULE_STATE_PATH: join(stateDirectory, 'schedules.json'),
      } : {}),
    };
    await reservations?.reserve(localResourcePorts(resource, activePlan, publicBindings));
    // The native driver releases immediately before spawn/docker run, after any
    // image/migration preparation. Custom drivers receive the same numeric ports.
    if (options.driver) await releaseForResource(resource);
    const record = resource.kind === 'process'
      ? await driver.startProcess(resource, environment)
      : await driver.startContainer(resource, environment, containerPorts(resource, publicBindings), localRuntimeIdentity(activePlan, resource.id));
    runtimeByResourceId.set(resource.id, record);
    try {
      // Record ownership before readiness hooks can fail.
      await writeCurrentState();
      await driver.waitHealthy(resource, publicBindings);
      const driverBindings = resource.kind === 'container'
        ? await driver.resolveBindings?.(resource, record, { ...allBindings })
        : undefined;
      if (driverBindings) mergeResolvedBindings(activePlan, resource, driverBindings, allBindings, publicBindings);
      const resolved = await options.lifecycle?.resourceReady?.(resource, {
        stateDirectory,
        bindings: { ...allBindings },
      });
      if (resolved) mergeResolvedBindings(activePlan, resource, resolved, allBindings, publicBindings);
      await writeCredentialBindings(secretsPath, activePlan, allBindings);
      await writeCurrentState();
      io.stdout(`Local ${resource.kind} ready: ${resource.id}`);
      return record;
    } catch (cause) {
      try {
        await stopLocalSupervisorResource(record, driver, retiredResources);
      } catch (stopCause) {
        // The incomplete-retirement error retains the physical identities even
        // if persistence also fails. Ownership and the lease remain held.
        await writeCurrentState().catch(() => reportLocalRetirementWarning(io, 'Local unresolved ownership could not be persisted; lease remains held.'));
        throw stopCause;
      }
      runtimeByResourceId.delete(resource.id);
      throw cause;
    }
  };
  const monitor = (resource: LocalSupervisorResource, record: LocalSupervisorDriverResource): void => {
    if (!driver.waitForExit) return;
    const generation = generationByResourceId.get(resource.id) ?? 0;
    const healthySince = Date.now();
    void driver.waitForExit(record).then(() => {
      retiredResources.add(record); // Retain this exact proved exit even during stopping.
      const exitedAt = Date.now();
      operation = operation.then(async () => {
        if (stopped || generationByResourceId.get(resource.id) !== generation) return;
        if (runtimeByResourceId.get(resource.id)?.runtimeId !== record.runtimeId) return;
        runtimeByResourceId.delete(resource.id);
        await writeCurrentState();
        // A process-only health check can succeed just before startup crashes.
        // Keep the budget across such exits, resetting only after sustained health.
        if (exitedAt - healthySince >= 60_000) recoveryAttemptsByResourceId.delete(resource.id);
        let last: unknown = new Error('Runtime repeatedly exited before sustaining 60 seconds of health.');
        for (let attempt = (recoveryAttemptsByResourceId.get(resource.id) ?? 0) + 1; attempt <= 5 && !stopped; attempt += 1) {
          recoveryAttemptsByResourceId.set(resource.id, attempt);
          try {
            if (attempt > 1) await new Promise((resolveWait) => setTimeout(resolveWait, Math.min(2_000, 100 * (2 ** (attempt - 2)))));
            const restarted = await startResource(resource);
            if (restarted) {
              state = await writeCurrentState();
              io.stderr(`Local ${resource.kind} ${resource.id} exited unexpectedly and recovered on attempt ${attempt}.`);
              monitor(resource, restarted);
            }
            return;
          } catch (cause) {
            if (cause instanceof LocalIncompleteRetirementError) {
              stopped = true;
              failSession(cause);
              return; // Never replace a writer whose retirement is unknown.
            }
            last = cause;
            io.stderr(`Local recovery attempt ${attempt}/5 failed for ${resource.id}: ${errorMessage(cause)}`);
          }
        }
        if (!stopped) failSession(new Error(`Local resource ${resource.id} exhausted automatic recovery: ${errorMessage(last)}`));
      }).catch((cause) => {
        if (!stopped) failSession(cause instanceof Error ? cause : new Error(String(cause)));
      }).finally(() => reservations?.close());
    }).catch((cause) => {
      if (!stopped) failSession(new Error(`Local runtime monitor failed for ${resource.id}: ${errorMessage(cause)}`));
    });
  };
  try {
    for (const resource of topologicalLocalResources(activePlan.resources)) {
      generationByResourceId.set(resource.id, 0);
      await startResource(resource);
    }
  } catch (cause) {
    try {
      await stopRecordedResources(currentRecords(), driver, io, {
        retired: retiredResources,
        unresolved: cause instanceof LocalIncompleteRetirementError ? cause.resources : [],
      });
    } catch (cleanupCause) {
      await writeCurrentState().catch(() => reportLocalRetirementWarning(io, 'Local unresolved ownership could not be persisted; lease remains held.'));
      throw cleanupCause;
    }
    await releaseLocalSupervisorLease(stateDirectory, lease.leaseId);
    throw cause;
  } finally {
    await reservations?.close();
  }

  if (recoveredTransition && recoveredTransition.status !== 'committed') {
    recoveredTransition = { ...recoveredTransition, status: 'target-ready' };
    await writeRetainOnlyTransition(retainOnlyTransitionPath, recoveredTransition);
  }
  let state = await writeCurrentState();
  if (recoveredTransition && recoveredTransition.status !== 'committed') {
    recoveredTransition = { ...recoveredTransition, status: 'committed', committedAt: new Date().toISOString() };
    await writeRetainOnlyTransition(retainOnlyTransitionPath, recoveredTransition);
  }
  for (const resource of topologicalLocalResources(activePlan.resources)) {
    const record = runtimeByResourceId.get(resource.id);
    if (record) monitor(resource, record);
  }
  const reload = async (reloadGroups?: readonly string[]): Promise<LocalSupervisorState> => {
    if (stopped || resetting) throw new Error('Cannot reload a stopped or resetting local supervisor.');
    const selected = topologicalLocalResources(activePlan.resources).filter((resource): resource is LocalSupervisorProcess =>
      resource.kind === 'process' && (!reloadGroups || reloadGroups.includes(resource.reloadGroup)));
    if (selected.length === 0) return structuredClone(state);
    operation = operation.then(async () => {
      for (const resource of [...selected].reverse()) {
        generationByResourceId.set(resource.id, (generationByResourceId.get(resource.id) ?? 0) + 1);
        recoveryAttemptsByResourceId.delete(resource.id);
        const current = runtimeByResourceId.get(resource.id);
        if (current) await stopLocalSupervisorResource(current, driver, retiredResources);
        runtimeByResourceId.delete(resource.id);
      }
      for (const resource of selected) {
        await reservations?.reserve(localResourcePorts(resource, activePlan, publicBindings));
      }
      for (const resource of selected) {
        const record = await startResource(resource);
        if (record) monitor(resource, record);
      }
      state = await writeCurrentState();
      io.stdout(`Reloaded local groups: ${[...new Set(selected.map(({ reloadGroup }) => reloadGroup))].join(', ')}`);
    }).finally(() => reservations?.close());
    try {
      await operation;
    } catch (cause) {
      operation = Promise.resolve();
      throw cause;
    }
    return structuredClone(state);
  };
  const reconcile = async (nextPlan: LocalSupervisorPlan, retainOnly?: LocalRetainOnlyTransitionRequest): Promise<LocalSupervisorState> => {
    if (stopped || resetting) throw new Error('Cannot reconcile a stopped or resetting local supervisor.');
    const nextValidation = validateLocalSupervisorPlan(nextPlan);
    if (!nextValidation.valid) {
      throw new Error(nextValidation.diagnostics.map(({ code, message }) => `${code}: ${message}`).join('\n'));
    }
    nextPlan = structuredClone(nextPlan);
    if (nextPlan.application !== activePlan.application
      || nextPlan.target !== activePlan.target
      || nextPlan.profile !== activePlan.profile
      || nextPlan.projectDigest !== activePlan.projectDigest) {
      throw new Error('Local supervisor reconciliation cannot change application, target, profile, or project identity under an active lease.');
    }
    operation = operation.then(async () => {
      const previousPlan = activePlan;
      const previousBindings = { ...allBindings };
      const previousPublicBindings = { ...publicBindings };
      const previousResources = new Map(previousPlan.resources.map((resource) => [resource.id, resource]));
      const nextResources = new Map(nextPlan.resources.map((resource) => [resource.id, resource]));
      const removedRetained = currentRecords().filter((resource) =>
        !nextResources.has(resource.resourceId) && resource.volumes?.some(({ retained }) => retained));
      let transition = validateRetainOnlyTransition(
        retainOnly,
        previousPlan,
        nextPlan,
        lease,
        currentRecords(),
        nextResources,
      );
      if (removedRetained.length > 0 && !transition) {
        throw new Error('Local supervisor reconciliation removes retained volumes and requires an exact retain-only transition request.');
      }
      const nextSecrets = await resolveSecretBindings(nextPlan.bindings, secretsPath);
      const nextPublicBindings = await resolvePublicBindings(nextPlan, allocatePort, publicBindings);
      const nextHostEnvironment = resolveHostEnvironmentBindings(nextPlan, hostEnvironment);
      const nextBindings: Record<string, string | number> = {
        ...nextPublicBindings,
        ...nextSecrets,
        ...nextHostEnvironment,
      };
      for (const binding of nextPlan.bindings.filter(({ kind }) => kind === 'targetOutput')) {
        const retained = allBindings[binding.id];
        if (retained !== undefined) nextBindings[binding.id] = retained;
      }
      const affected = affectedLocalResources(previousPlan, nextPlan, previousBindings, nextBindings);
      if (transition) {
        await writeRetainOnlyTransition(retainOnlyTransitionPath, transition);
      }
      const stopAffected = async (planToStop: LocalSupervisorPlan, unresolved: readonly LocalSupervisorDriverResource[] = []): Promise<void> => {
        const held = new Set(unresolved);
        for (const resource of [...topologicalLocalResources(planToStop.resources)].reverse()) {
          if (!affected.has(resource.id)) continue;
          generationByResourceId.set(resource.id, (generationByResourceId.get(resource.id) ?? 0) + 1);
          recoveryAttemptsByResourceId.delete(resource.id);
          const runtime = runtimeByResourceId.get(resource.id);
          if (!runtime || held.has(runtime)) continue;
          await stopLocalSupervisorResource(runtime, driver, retiredResources);
          const removed = !nextResources.has(resource.id);
          await driver.remove(runtime, { removeRetainedVolumes: removed ? !transition : false });
          if (removed && transition) {
            retainedInventory = mergeRetainedInventory(
              retainedInventory,
              detachedVolumes(runtime, transition.sourcePlanDigest),
            );
            transition = transitionProgress(transition, resource.id, 'removing');
            await writeRetainedInventory(retainedInventoryPath, retainedInventory);
            await writeRetainOnlyTransition(retainOnlyTransitionPath, transition);
          }
          runtimeByResourceId.delete(resource.id);
        }
        if (held.size > 0) throw new LocalIncompleteRetirementError([...held]);
      };
      const startAffected = async (planToStart: LocalSupervisorPlan): Promise<void> => {
        for (const resource of planToStart.resources) {
          if (affected.has(resource.id)) await reservations?.reserve(localResourcePorts(resource, planToStart, publicBindings));
        }
        for (const resource of topologicalLocalResources(planToStart.resources)) {
          if (!affected.has(resource.id) || resource.kind === 'external') continue;
          const record = await startResource(resource);
          if (record) monitor(resource, record);
        }
      };
      await stopAffected(previousPlan);
      activePlan = nextPlan;
      replaceBindingValues(allBindings, nextBindings);
      replaceBindingValues(publicBindings, nextPublicBindings);
      for (const resourceId of nextResources.keys()) {
        if (!generationByResourceId.has(resourceId)) generationByResourceId.set(resourceId, 0);
      }
      try {
        await startAffected(nextPlan);
        if (transition) {
          transition = { ...transition, status: 'target-ready' };
          await writeRetainOnlyTransition(retainOnlyTransitionPath, transition);
        }
        state = await writeCurrentState();
        io.stdout(`Reconciled local supervisor plan (${affected.size} affected resource${affected.size === 1 ? '' : 's'}).`);
      } catch (cause) {
        try {
          await stopAffected(nextPlan, cause instanceof LocalIncompleteRetirementError ? cause.resources : []);
        } catch (cleanupCause) {
          if (cleanupCause instanceof LocalIncompleteRetirementError) {
            stopped = true;
            failSession(cleanupCause);
            state = supervisorState(activePlan, lease, startedAt, publicBindings, currentRecords(), retainedInventory);
            await writeSupervisorState(statePath, state).catch(() => reportLocalRetirementWarning(io, 'Local unresolved ownership could not be persisted; lease remains held.'));
            throw cleanupCause; // No rollback startup over an unretired writer.
          }
          io.stderr(`Local reconcile cleanup warning: ${errorMessage(cleanupCause)}`);
        }
        if (transition) {
          transition = { ...transition, status: 'target-failed' };
          await writeRetainOnlyTransition(retainOnlyTransitionPath, transition);
          activePlan = previousPlan;
          replaceBindingValues(allBindings, previousBindings);
          replaceBindingValues(publicBindings, previousPublicBindings);
          state = await writeCurrentState();
          throw new Error(`Local retain-only reconciliation failed; removed writers remain stopped and retained volumes remain recoverable: ${errorMessage(cause)}`);
        }
        activePlan = previousPlan;
        replaceBindingValues(allBindings, previousBindings);
        replaceBindingValues(publicBindings, previousPublicBindings);
        try {
          await startAffected(previousPlan);
          state = await writeCurrentState();
          await writeCredentialBindings(secretsPath, previousPlan, allBindings);
          throw new Error(`Local plan reconciliation failed and the previous healthy plan was restored: ${errorMessage(cause)}`);
        } catch (rollbackCause) {
          if (rollbackCause instanceof Error && rollbackCause.message.startsWith('Local plan reconciliation failed and')) throw rollbackCause;
          const failure = new Error(`Local plan reconciliation failed and rollback could not restore the previous plan: ${errorMessage(cause)}; rollback: ${errorMessage(rollbackCause)}`);
          failSession(failure);
          throw failure;
        }
      }
      for (const resourceId of previousResources.keys()) {
        if (!nextResources.has(resourceId)) generationByResourceId.delete(resourceId);
      }
      if (transition) {
        transition = { ...transition, status: 'committed', committedAt: new Date().toISOString() };
        await writeRetainOnlyTransition(retainOnlyTransitionPath, transition);
      }
    }).finally(() => reservations?.close());
    try {
      await operation;
    } catch (cause) {
      operation = Promise.resolve();
      throw cause;
    }
    return structuredClone(state);
  };
  const stop = async (): Promise<void> => {
    if (stopCompleted) return;
    stopped = true;
    if (stopInProgress) return stopInProgress;
    const pending = (async () => {
      await operation.catch(() => undefined);
      await stopRecordedResources(currentRecords(), driver, io, { retired: retiredResources });
      await reservations?.close();
      await releaseLocalSupervisorLease(stateDirectory, lease.leaseId);
      stopCompleted = true;
    })();
    stopInProgress = pending;
    try { await pending; } finally { stopInProgress = undefined; }
  };
  const reset = async (): Promise<void> => {
    if (resetting) throw new Error('Local supervisor reset is already in progress.');
    resetting = true;
    try {
      await operation.catch(() => undefined);
      await assertLocalSupervisorResetCustody(stateDirectory);
      await assertNoPendingRetainOnlyTransition(retainOnlyTransitionPath);
      retainedInventory = mergeRetainedInventory(retainedInventory, await readRetainedInventory(retainedInventoryPath));
      await assertLocalSupervisorResetCustody(stateDirectory);
      await options.lifecycle?.beforeReset?.({ stateDirectory, bindings: { ...allBindings } });
      await assertLocalSupervisorResetCustody(stateDirectory);
      await stop();
      for (const resource of [...currentRecords()].reverse()) {
        await assertLocalSupervisorResetCustody(stateDirectory);
        await driver.remove(resource, { removeRetainedVolumes: true }).catch((cause) => io.stderr(`Local cleanup warning for ${resource.resourceId}: ${errorMessage(cause)}`));
      }
      await resetActiveSupervisorState(stateDirectory, state, retainedInventory);
    } catch (cause) {
      resetting = false;
      throw cause;
    }
  };
  if (options.signal) {
    options.signal.addEventListener('abort', () => {
      if (options.stopOnAbort !== false) void stop();
    }, { once: true });
  }
  return { stateDirectory, get state() { return structuredClone(state); }, failed, reload, reconcile, stop, reset };
}

export async function readLocalSupervisorStatus(stateDirectory: string): Promise<LocalSupervisorState | undefined> {
  await assertLegacySupervisorReadbackCustody(stateDirectory, 'status');
  const observed = await readSupervisorState(join(stateDirectory, 'state.json'));
  // A native owner appearing during the legacy read cannot become a stopped
  // legacy snapshot. These are bounded metadata observations, not live health.
  await assertLegacySupervisorReadbackCustody(stateDirectory, 'status');
  return observed;
}

export async function resetLocalSupervisor(
  stateDirectory: string,
  io: LocalSupervisorIo,
  driver: LocalSupervisorDriver = nodeLocalSupervisorDriver(io),
): Promise<void> {
  await assertLocalSupervisorResetCustody(stateDirectory);
  const lease = await readJson<LocalSupervisorLease>(join(stateDirectory, 'lease.json'));
  if (lease && processIsAlive(lease.pid)) {
    throw new Error(`Local supervisor reset refused: active lease ${lease.leaseId} is held by pid ${lease.pid}. Stop that process first.`);
  }
  await assertNoPendingRetainOnlyTransition(join(stateDirectory, 'retain-only-transition.json'));
  const retainedInventory = await readRetainedInventory(join(stateDirectory, 'retained-inventory.json'));
  const state = await readSupervisorState(join(stateDirectory, 'state.json'));
  if (state) {
    await stopRecordedResources(state.resources, driver, io, {
      beforeStop: () => assertLocalSupervisorResetCustody(stateDirectory),
    });
    for (const resource of [...state.resources].reverse()) {
      await assertLocalSupervisorResetCustody(stateDirectory);
      await driver.remove(resource, { removeRetainedVolumes: true });
    }
  }
  if (state) await resetActiveSupervisorState(stateDirectory, state, retainedInventory);
  else if (retainedInventory.length === 0) await removeLegacySupervisorFiles(stateDirectory);
}

/** Metadata-only refusal: generic reset cannot exercise native operation authority. */
export async function assertLocalSupervisorResetCustody(stateDirectory: string): Promise<void> {
  await assertLegacySupervisorReadbackCustody(stateDirectory, 'reset');
  for (const name of legacySupervisorRecordNames) {
    let entry: Stats;
    try { entry = await lstat(join(stateDirectory, name)); } catch (cause) {
      if (hasFilesystemErrorCode(cause, 'ENOENT')) continue;
      throw new Error(`Local reset refused: custody of ${name} could not be established.`, { cause });
    }
    if (!entry.isFile() || entry.isSymbolicLink()) {
      throw new Error(`Local reset refused: ${name} is not a regular supervisor record.`);
    }
  }
}

const nativeOperationDirectoryNames = ['native-operation-authority', 'native-operation-artifacts', 'released-v071-snapshot'];

/** Metadata-only compatibility fence; never opens or projects native authority. */
async function assertLegacySupervisorReadbackCustody(stateDirectory: string, operation: 'status' | 'reset'): Promise<void> {
  let root: Stats;
  try { root = await lstat(stateDirectory); } catch (cause) {
    if (hasFilesystemErrorCode(cause, 'ENOENT')) return;
    throw new Error(`Local ${operation} refused: state-directory custody could not be established.`, { cause });
  }
  if (!root.isDirectory() || root.isSymbolicLink()) {
    throw new Error(`Local ${operation} refused: state directory must be a real directory.`);
  }
  for (const name of nativeOperationDirectoryNames) {
    try { await lstat(join(stateDirectory, name)); } catch (cause) {
      if (hasFilesystemErrorCode(cause, 'ENOENT')) continue;
      throw new Error(`Local ${operation} refused: custody of ${name} could not be established.`, { cause });
    }
    if (operation === 'status') {
      throw new Error(`Local status refused: ${name} belongs to the API-owned native operation; read live status in the active Builder session.`);
    }
    throw new Error(`Local reset refused: ${name} belongs to the API-owned native operation; generic reset cannot remove it. Remove a start that never reached Ready with ${applicationLocalFailedStartDiscardCommand} (add ${applicationLocalRetainedDiscardFlag} to also remove retained data).`);
  }
}

const legacySupervisorRecordNames = ['credentials.json', 'lease.json', 'schedules.json', 'schedules.json.lock',
  'state.json', 'retained-inventory.json', 'retain-only-transition.json'];

function hasFilesystemErrorCode(cause: unknown, code: string): boolean {
  return typeof cause === 'object' && cause !== null && 'code' in cause && cause.code === code;
}

async function removeLegacySupervisorFiles(stateDirectory: string): Promise<void> {
  // Never recurse through the shared root. Unknown children, including native
  // custody created after our checks, remain intact and keep the directory alive.
  for (const name of legacySupervisorRecordNames) {
    await assertLocalSupervisorResetCustody(stateDirectory);
    const path = join(stateDirectory, name);
    let entry: Stats;
    try { entry = await lstat(path); } catch (cause) {
      if (hasFilesystemErrorCode(cause, 'ENOENT')) continue;
      throw cause;
    }
    if (!entry.isFile() || entry.isSymbolicLink()) {
      throw new Error(`Local reset refused: ${name} is not a regular supervisor record.`);
    }
    await rm(path, { force: true });
  }
  await assertLocalSupervisorResetCustody(stateDirectory);
  try { await rmdir(stateDirectory); } catch (cause) {
    if (!hasFilesystemErrorCode(cause, 'ENOENT') && !hasFilesystemErrorCode(cause, 'ENOTEMPTY')
      && !hasFilesystemErrorCode(cause, 'EEXIST')) throw cause;
  }
}

function supervisorState(
  plan: LocalSupervisorPlan,
  lease: LocalSupervisorLease,
  startedAt: string,
  bindings: Readonly<Record<string, string | number>>,
  resources: readonly LocalSupervisorDriverResource[],
  retainedInventory: readonly LocalDetachedRetainedVolume[],
): LocalSupervisorState {
  return {
    apiVersion: 'archimancy.localSupervisorState/v1alpha1',
    application: plan.application,
    target: plan.target,
    profile: plan.profile,
    projectDigest: plan.projectDigest,
    planDigest: digestLocalSupervisorPlan(plan),
    leaseId: lease.leaseId,
    startedAt,
    bindings: { ...bindings },
    resources: [...resources],
    ...(retainedInventory.length > 0 ? { retainedInventory: [...retainedInventory] } : {}),
  };
}

function validateRetainOnlyTransition(
  request: LocalRetainOnlyTransitionRequest | undefined,
  sourcePlan: LocalSupervisorPlan,
  targetPlan: LocalSupervisorPlan,
  lease: LocalSupervisorLease,
  runtimeResources: readonly LocalSupervisorDriverResource[],
  targetResources: ReadonlyMap<string, LocalSupervisorResource>,
): LocalRetainOnlyTransitionRecord | undefined {
  if (!request) return undefined;
  if (request.apiVersion !== 'archimancy.localRetainOnlyTransitionRequest/v1alpha1'
    || !request.transitionId.trim()) throw new Error('Retain-only transition request has an invalid version or empty identity.');
  const sourcePlanDigest = digestLocalSupervisorPlan(sourcePlan);
  const targetPlanDigest = digestLocalSupervisorPlan(targetPlan);
  if (request.application !== sourcePlan.application
    || request.target !== sourcePlan.target
    || request.profile !== sourcePlan.profile
    || request.projectDigest !== sourcePlan.projectDigest
    || request.leaseId !== lease.leaseId
    || request.sourcePlanDigest !== sourcePlanDigest
    || request.targetPlanDigest !== targetPlanDigest) {
    throw new Error('Retain-only transition request does not bind the exact application, profile, project, lease, and source/target plan digests.');
  }
  const current = new Map(runtimeResources.map((resource) => [resource.resourceId, resource]));
  const sourceResources = new Map(sourcePlan.resources.map((resource) => [resource.id, resource]));
  const removed = runtimeResources.filter((resource) => !targetResources.has(resource.resourceId));
  assertTransitionResources('removed', request.removedResources, removed);
  const preserved = runtimeResources.filter((resource) =>
    targetResources.has(resource.resourceId) && resource.volumes?.some(({ retained }) => retained));
  assertTransitionResources('preserved', request.preservedResources, preserved);
  for (const resource of request.preservedResources) {
    const source = sourceResources.get(resource.resourceId);
    const target = targetResources.get(resource.resourceId);
    if (!source || !target || target.kind !== resource.kind || !current.has(resource.resourceId)
      || retainedVolumeDeclarations(source) !== retainedVolumeDeclarations(target)) {
      throw new Error(`Retain-only transition preserved resource ${resource.resourceId} changes physical identity.`);
    }
  }
  return {
    ...request,
    apiVersion: 'archimancy.localRetainOnlyTransition/v1alpha1',
    status: 'prepared',
    recoveryLeaseIds: [],
    completedRemovedResourceIds: [],
    preparedAt: new Date().toISOString(),
  };
}

function retainedVolumeDeclarations(resource: LocalSupervisorResource): string {
  if (resource.kind !== 'container') return '[]';
  return JSON.stringify(resource.volumes
    .filter(({ retained }) => retained)
    .map(({ name, mountPath, hostPath }) => ({ name, mountPath, hostPath: hostPath ?? null }))
    .sort((left, right) => left.name.localeCompare(right.name)));
}

function assertTransitionResources(
  label: 'removed' | 'preserved',
  declared: readonly LocalRetainOnlyTransitionResource[],
  actual: readonly LocalSupervisorDriverResource[],
): void {
  const declaredIds = declared.map(({ resourceId }) => resourceId);
  if (new Set(declaredIds).size !== declaredIds.length) throw new Error(`Retain-only transition repeats a ${label} resource.`);
  const expected = [...actual].sort((a, b) => a.resourceId.localeCompare(b.resourceId));
  const received = [...declared].sort((a, b) => a.resourceId.localeCompare(b.resourceId));
  if (expected.length !== received.length) throw new Error(`Retain-only transition ${label} resource set is incomplete.`);
  for (const [index, left] of expected.entries()) {
    const right = received[index];
    if (!right) throw new Error(`Retain-only transition ${label} resource set is incomplete.`);
    const volumes = (left.volumes ?? []).filter(({ retained }) => retained).map(({ id }) => id).sort();
    const declaredVolumes = right.volumes.map(({ id }) => id).sort();
    if (left.resourceId !== right.resourceId || left.runtimeId !== right.runtimeId || left.kind !== right.kind
      || JSON.stringify(volumes) !== JSON.stringify(declaredVolumes)) {
      throw new Error(`Retain-only transition ${label} resource inventory does not match runtime identity and retained volumes.`);
    }
  }
}

function validateRetainOnlyRecovery(
  transition: LocalRetainOnlyTransitionRecord,
  sourceState: LocalSupervisorState,
  targetPlan: LocalSupervisorPlan,
): void {
  const removalsComplete = transition.removedResources.every(({ resourceId }) =>
    transition.completedRemovedResourceIds.includes(resourceId));
  const persistedPlanMatchesTransition = sourceState.planDigest === transition.sourcePlanDigest
    || (removalsComplete && sourceState.planDigest === transition.targetPlanDigest);
  const persistedLeaseMatchesTransition = sourceState.leaseId === transition.leaseId
    || transition.recoveryLeaseIds.includes(sourceState.leaseId);
  if (transition.application !== targetPlan.application
    || transition.target !== targetPlan.target
    || transition.profile !== targetPlan.profile
    || transition.projectDigest !== targetPlan.projectDigest
    || !persistedLeaseMatchesTransition
    || !persistedPlanMatchesTransition
    || transition.targetPlanDigest !== digestLocalSupervisorPlan(targetPlan)) {
    throw new Error('Retain-only transition recovery does not match the persisted source state and exact target plan.');
  }
}

function transitionProgress(
  transition: LocalRetainOnlyTransitionRecord,
  resourceId: string,
  status: LocalRetainOnlyTransitionRecord['status'],
): LocalRetainOnlyTransitionRecord {
  return {
    ...transition,
    status,
    completedRemovedResourceIds: [...new Set([...transition.completedRemovedResourceIds, resourceId])].sort(),
  };
}

function detachedVolumes(
  resource: LocalSupervisorDriverResource,
  sourcePlanDigest: string,
): LocalDetachedRetainedVolume[] {
  const detachedAt = new Date().toISOString();
  return (resource.volumes ?? []).filter(({ retained }) => retained).map(({ id }) => ({
    volumeId: id,
    resourceId: resource.resourceId,
    sourceRuntimeId: resource.runtimeId,
    sourcePlanDigest,
    lastLifecycleOwner: 'application',
    detachedAt,
  }));
}

function mergeRetainedInventory(
  current: readonly LocalDetachedRetainedVolume[],
  added: readonly LocalDetachedRetainedVolume[],
): LocalDetachedRetainedVolume[] {
  const merged = new Map(current.map((volume) => [volume.volumeId, volume]));
  for (const volume of added) {
    const prior = merged.get(volume.volumeId);
    if (prior && (prior.resourceId !== volume.resourceId || prior.sourceRuntimeId !== volume.sourceRuntimeId)) {
      throw new Error(`Detached retained volume ${volume.volumeId} is already bound to another source identity.`);
    }
    merged.set(volume.volumeId, prior ?? volume);
  }
  return [...merged.values()].sort((a, b) => a.volumeId.localeCompare(b.volumeId));
}

async function readRetainedInventory(path: string): Promise<LocalDetachedRetainedVolume[]> {
  const record = await readJson<LocalRetainedInventoryRecord>(path);
  if (record === undefined) return [];
  if (!record || typeof record !== 'object') throw new Error(`Local retained inventory ${path} is malformed.`);
  if (record.apiVersion !== 'archimancy.localRetainedInventory/v1alpha1') {
    throw new Error(`Local retained inventory ${path} has an unsupported apiVersion.`);
  }
  if (!Array.isArray(record.volumes) || !record.volumes.every((volume) =>
    typeof volume?.volumeId === 'string'
    && typeof volume.resourceId === 'string'
    && typeof volume.sourceRuntimeId === 'string'
    && typeof volume.sourcePlanDigest === 'string'
    && volume.lastLifecycleOwner === 'application'
    && typeof volume.detachedAt === 'string')) {
    throw new Error(`Local retained inventory ${path} is malformed.`);
  }
  return [...record.volumes];
}

async function writeRetainedInventory(path: string, volumes: readonly LocalDetachedRetainedVolume[]): Promise<void> {
  const record: LocalRetainedInventoryRecord = { apiVersion: 'archimancy.localRetainedInventory/v1alpha1', volumes };
  await writeFileAtomic(path, `${JSON.stringify(record, null, 2)}\n`, 0o600);
}

async function readRetainOnlyTransition(path: string): Promise<LocalRetainOnlyTransitionRecord | undefined> {
  const record = await readJson<LocalRetainOnlyTransitionRecord>(path);
  if (record === undefined) return undefined;
  if (!record || typeof record !== 'object') throw new Error(`Local retain-only transition ${path} is malformed.`);
  if (record.apiVersion !== 'archimancy.localRetainOnlyTransition/v1alpha1') {
    throw new Error(`Local retain-only transition ${path} has an unsupported apiVersion.`);
  }
  const statuses: readonly LocalRetainOnlyTransitionRecord['status'][] = [
    'prepared', 'removing', 'target-ready', 'target-failed', 'committed',
  ];
  const stringFields = [record.transitionId, record.application, record.target, record.profile,
    record.projectDigest, record.leaseId, record.sourcePlanDigest, record.targetPlanDigest, record.preparedAt];
  if (!statuses.includes(record.status)
    || stringFields.some((value) => typeof value !== 'string' || value.length === 0)
    || !Array.isArray(record.recoveryLeaseIds)
    || !record.recoveryLeaseIds.every((value) => typeof value === 'string' && value.length > 0)
    || !Array.isArray(record.completedRemovedResourceIds)
    || !record.completedRemovedResourceIds.every((value) => typeof value === 'string' && value.length > 0)
    || !Array.isArray(record.removedResources)
    || !record.removedResources.every(retainOnlyTransitionResourceIsValid)
    || !Array.isArray(record.preservedResources)
    || !record.preservedResources.every(retainOnlyTransitionResourceIsValid)) {
    throw new Error(`Local retain-only transition ${path} is malformed.`);
  }
  const removedIds = new Set(record.removedResources.map(({ resourceId }) => resourceId));
  const completedIds = new Set(record.completedRemovedResourceIds);
  if (removedIds.size !== record.removedResources.length
    || completedIds.size !== record.completedRemovedResourceIds.length
    || record.completedRemovedResourceIds.some((resourceId) => !removedIds.has(resourceId))
    || (record.status === 'prepared' && completedIds.size > 0)
    || ((record.status === 'target-ready' || record.status === 'committed') && completedIds.size !== removedIds.size)
    || (record.status === 'committed' && (typeof record.committedAt !== 'string' || record.committedAt.length === 0))) {
    throw new Error(`Local retain-only transition ${path} has inconsistent progress.`);
  }
  return record;
}

function retainOnlyTransitionResourceIsValid(resource: LocalRetainOnlyTransitionResource): boolean {
  return typeof resource?.resourceId === 'string' && resource.resourceId.length > 0
    && typeof resource.runtimeId === 'string' && resource.runtimeId.length > 0
    && (resource.kind === 'process' || resource.kind === 'container')
    && Array.isArray(resource.volumes)
    && resource.volumes.every((volume) => typeof volume.id === 'string' && volume.id.length > 0 && volume.retained === true);
}

async function writeRetainOnlyTransition(path: string, transition: LocalRetainOnlyTransitionRecord): Promise<void> {
  await writeFileAtomic(path, `${JSON.stringify(transition, null, 2)}\n`, 0o600);
}

async function assertNoPendingRetainOnlyTransition(path: string): Promise<void> {
  const transition = await readRetainOnlyTransition(path);
  if (transition && transition.status !== 'committed') {
    throw new Error(`Local reset refused while retain-only transition ${transition.transitionId} is ${transition.status}. Resume its exact target plan first.`);
  }
}

async function resetActiveSupervisorState(
  stateDirectory: string,
  state: LocalSupervisorState,
  retainedInventory: readonly LocalDetachedRetainedVolume[],
): Promise<void> {
  await assertLocalSupervisorResetCustody(stateDirectory);
  if (retainedInventory.length === 0) {
    await removeLegacySupervisorFiles(stateDirectory);
    return;
  }
  for (const name of ['credentials.json', 'lease.json', 'schedules.json', 'schedules.json.lock']) {
    await assertLocalSupervisorResetCustody(stateDirectory);
    await rm(join(stateDirectory, name), { force: true });
  }
  await writeRetainedInventory(join(stateDirectory, 'retained-inventory.json'), retainedInventory);
  await writeSupervisorState(join(stateDirectory, 'state.json'), { ...state, bindings: {}, resources: [], retainedInventory });
}

async function acquireLocalSupervisorLease(stateDirectory: string): Promise<LocalSupervisorLease> {
  const path = join(stateDirectory, 'lease.json');
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const lease: LocalSupervisorLease = {
      apiVersion: 'archimancy.localSupervisorLease/v1alpha1',
      pid: process.pid,
      leaseId: randomUUID(),
      acquiredAt: new Date().toISOString(),
    };
    try {
      const handle = await open(path, 'wx', 0o600);
      try { await handle.writeFile(`${JSON.stringify(lease, null, 2)}\n`); } finally { await handle.close(); }
      return lease;
    } catch (cause) {
      if (!isFileExistsError(cause)) throw cause;
      const current = await readJson<LocalSupervisorLease>(path);
      if (current && processIsAlive(current.pid)) {
        throw new Error(`A local supervisor is already active under pid ${current.pid} (lease ${current.leaseId}).`);
      }
      await rm(path, { force: true });
    }
  }
  throw new Error('Could not acquire the local supervisor lease after removing stale ownership.');
}

async function releaseLocalSupervisorLease(stateDirectory: string, leaseId: string): Promise<void> {
  const path = join(stateDirectory, 'lease.json');
  const current = await readJson<LocalSupervisorLease>(path);
  if (!current) return;
  if (current.leaseId !== leaseId) throw new Error(`Local supervisor lease ${leaseId} was replaced by ${current.leaseId}; refusing to remove another owner.`);
  await rm(path, { force: true });
}

async function resolveSecretBindings(bindings: readonly LocalSupervisorBinding[], path: string): Promise<Record<string, string>> {
  const prior = await readJson<Record<string, string>>(path) ?? {};
  const next: Record<string, string> = {};
  for (const binding of bindings.filter(({ sensitivity, kind }) => sensitivity === 'sensitive' && kind === 'credential')) {
    const retained = prior[binding.id];
    next[binding.id] = typeof retained === 'string' && retained ? retained : randomBytes(32).toString('base64url');
  }
  // Removed declarations are not credential revocations. Retain their keys for
  // rollback and explicit migration, but return only current-plan bindings.
  await writeFileAtomic(path, `${JSON.stringify({ ...prior, ...next }, null, 2)}\n`, 0o600);
  return next;
}

function resolveHostEnvironmentBindings(
  plan: LocalSupervisorPlan,
  environment: Readonly<Record<string, string | undefined>>,
): Record<string, string> {
  const resolved: Record<string, string> = {};
  const referenced = new Set(plan.resources.flatMap((resource) =>
    resource.kind === 'external'
      ? []
      : resource.environment.flatMap((entry) => 'binding' in entry
        ? [entry.binding]
        : entry.template.flatMap((segment) => segment.kind === 'binding' ? [segment.binding] : []))));
  for (const binding of plan.bindings.filter(({ kind, id }) => kind === 'hostEnvironment' && referenced.has(id))) {
    const source = binding.sourceEnvironment;
    const raw = source ? environment[source] : undefined;
    let value = raw;
    if (typeof raw === 'string' && binding.sourceProperty) {
      try {
        const parsed = JSON.parse(raw) as unknown;
        const candidate = parsed && typeof parsed === 'object'
          ? Reflect.get(parsed, binding.sourceProperty)
          : undefined;
        value = typeof candidate === 'string' ? candidate : undefined;
      } catch {
        value = undefined;
      }
    }
    if (!source || typeof value !== 'string' || value.length === 0) {
      throw new Error(`Required host environment variable ${source ?? '<invalid>'} for local binding ${binding.id} is unavailable.`);
    }
    resolved[binding.id] = value;
  }
  return resolved;
}

async function writeCredentialBindings(
  path: string,
  plan: LocalSupervisorPlan,
  bindings: Readonly<Record<string, string | number>>,
): Promise<void> {
  const sensitive = Object.fromEntries(plan.bindings
    .filter(({ sensitivity, kind }) => sensitivity === 'sensitive' && kind !== 'hostEnvironment')
    .flatMap(({ id }) => typeof bindings[id] === 'string' ? [[id, bindings[id]]] : []));
  const retained = await readJson<Record<string, string>>(path) ?? {};
  await writeFileAtomic(path, `${JSON.stringify({ ...retained, ...sensitive }, null, 2)}\n`, 0o600);
}

async function resolvePublicBindings(
  plan: LocalSupervisorPlan,
  allocatePort: () => Promise<number>,
  prior: Readonly<Record<string, string | number>> = {},
): Promise<Record<string, string | number>> {
  const result: Record<string, string | number> = {};
  const resources = new Map(plan.resources.map((resource) => [resource.id, resource]));
  for (const binding of plan.bindings.filter(({ sensitivity }) => sensitivity === 'public')) {
    if (binding.value !== undefined && !String(binding.value).startsWith('archimancy-local://')) {
      result[binding.id] = binding.value;
      continue;
    }
    if (binding.kind === 'port') {
      const resolvedPort = result[binding.id];
      const retainedPort = prior[binding.id];
      result[binding.id] = typeof resolvedPort === 'number' ? resolvedPort
        : typeof retainedPort === 'number' ? retainedPort : await allocatePort();
      continue;
    }
    if (binding.kind === 'endpoint') {
      const owner = resources.get(binding.owner);
      const portName = binding.id.split(':').at(-1);
      if (owner?.kind === 'container') {
        const port = owner.ports.find(({ name }) => name === portName) ?? owner.ports[0];
        if (!port) throw new Error(`Local endpoint ${binding.id} has no container port.`);
        const portBinding = `port:${binding.owner.replace(/^provider:/, '')}:${port.name}`;
        const hostPort = typeof result[portBinding] === 'number'
          ? result[portBinding]
          : typeof prior[portBinding] === 'number'
            ? prior[portBinding]
            : await allocatePort();
        result[portBinding] = hostPort;
        const authority = `127.0.0.1:${hostPort}`;
        result[binding.id] = binding.format === 'authority'
          ? authority
          : `${port.protocol === 'http' ? 'http' : protocolForProvider(owner.image)}://${authority}`;
      } else {
        const portBinding = `port:${binding.owner.replace(/^process:/, '')}:${portName ?? 'http'}`;
        const hostPort = typeof result[portBinding] === 'number'
          ? result[portBinding]
          : typeof prior[portBinding] === 'number'
            ? prior[portBinding]
            : await allocatePort();
        result[portBinding] = hostPort;
        result[binding.id] = `http://127.0.0.1:${hostPort}`;
      }
    }
    if (binding.kind === 'targetOutput') continue;
  }
  return result;
}

function containerPorts(resource: LocalSupervisorContainer, bindings: Readonly<Record<string, string | number>>): Record<string, number> {
  return Object.fromEntries(resource.ports.map((port) => {
    const id = `port:${resource.id.replace(/^provider:/, '')}:${port.name}`;
    const value = bindings[id];
    if (typeof value !== 'number') throw new Error(`Local container port ${id} was not allocated.`);
    return [port.name, value];
  }));
}

function resolveEnvironmentBinding(
  binding: string,
  values: Readonly<Record<string, string | number>>,
  runtime: 'process' | 'container',
  transform?: 'authority' | 'hostname' | 'port' | 'uriComponent',
): string {
  if (binding.startsWith('literal:')) return binding.slice('literal:'.length);
  const value = values[binding];
  if (value === undefined) throw new Error(`Local environment binding ${binding} was not resolved.`);
  const serialized = String(value);
  if (transform === 'uriComponent') return encodeURIComponent(serialized);
  if (transform === 'authority' || transform === 'hostname' || transform === 'port') {
    try {
      const url = new URL(serialized);
      const host = runtime === 'container' && isLoopbackHost(url.hostname) ? 'host.docker.internal' : url.hostname;
      return transform === 'hostname' ? host : transform === 'port' ? url.port : `${host}:${url.port}`;
    } catch {
      const [host, port] = serialized.split(':');
      const normalizedHost = runtime === 'container' && host && isLoopbackHost(host) ? 'host.docker.internal' : host;
      return transform === 'hostname' ? String(normalizedHost) : transform === 'port' ? String(port) : `${normalizedHost}:${port}`;
    }
  }
  if (runtime === 'container') {
    try {
      const url = new URL(serialized);
      if (isLoopbackHost(url.hostname)) url.hostname = 'host.docker.internal';
      return url.toString().replace(/\/$/u, '');
    } catch {
      return serialized;
    }
  }
  return serialized;
}

function resolveEnvironment(
  environment: LocalSupervisorEnvironment,
  values: Readonly<Record<string, string | number>>,
  runtime: 'process' | 'container',
): string {
  if ('binding' in environment) return resolveEnvironmentBinding(environment.binding, values, runtime);
  return environment.template.map((segment) => segment.kind === 'literal'
    ? segment.value
    : resolveEnvironmentBinding(segment.binding, values, runtime, segment.transform)).join('');
}

function isLoopbackHost(host: string): boolean {
  return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]';
}

function mergeResolvedBindings(
  plan: LocalSupervisorPlan,
  resource: LocalSupervisorResource,
  resolved: Readonly<Record<string, string | number>>,
  allBindings: Record<string, string | number>,
  publicBindings: Record<string, string | number>,
): void {
  for (const [bindingId, value] of Object.entries(resolved)) {
    const declaration = plan.bindings.find(({ id }) => id === bindingId);
    if (!declaration || declaration.owner !== resource.id) throw new Error(`Local target lifecycle resolved undeclared binding ${bindingId} for ${resource.id}.`);
    allBindings[bindingId] = value;
    if (declaration.sensitivity === 'public') publicBindings[bindingId] = value;
  }
}

function affectedLocalResources(
  previous: LocalSupervisorPlan,
  next: LocalSupervisorPlan,
  previousBindings: Readonly<Record<string, string | number>>,
  nextBindings: Readonly<Record<string, string | number>>,
): Set<string> {
  const affected = new Set<string>();
  const previousResources = new Map(previous.resources.map((resource) => [resource.id, resource]));
  const nextResources = new Map(next.resources.map((resource) => [resource.id, resource]));
  for (const resourceId of new Set([...previousResources.keys(), ...nextResources.keys()])) {
    if (canonicalLocalValue(previousResources.get(resourceId)) !== canonicalLocalValue(nextResources.get(resourceId))) affected.add(resourceId);
  }
  const previousBindingDeclarations = new Map(previous.bindings.map((binding) => [binding.id, binding]));
  const nextBindingDeclarations = new Map(next.bindings.map((binding) => [binding.id, binding]));
  const changedBindings = new Set<string>();
  for (const bindingId of new Set([...previousBindingDeclarations.keys(), ...nextBindingDeclarations.keys()])) {
    if (canonicalLocalValue(previousBindingDeclarations.get(bindingId)) !== canonicalLocalValue(nextBindingDeclarations.get(bindingId))
      || previousBindings[bindingId] !== nextBindings[bindingId]) changedBindings.add(bindingId);
  }
  for (const resource of [...previous.resources, ...next.resources]) {
    if (resource.kind === 'external') continue;
    const consumed = resource.environment.flatMap((environment) => 'binding' in environment
      ? [environment.binding]
      : environment.template.flatMap((segment) => segment.kind === 'binding' ? [segment.binding] : []));
    if (consumed.some((binding) => changedBindings.has(binding))) affected.add(resource.id);
  }
  let widened = true;
  while (widened) {
    widened = false;
    for (const resource of [...previous.resources, ...next.resources]) {
      if (!affected.has(resource.id) && resource.dependsOn.some((dependency) => affected.has(dependency))) {
        affected.add(resource.id);
        widened = true;
      }
    }
  }
  return affected;
}

function replaceBindingValues(
  target: Record<string, string | number>,
  source: Readonly<Record<string, string | number>>,
): void {
  for (const key of Object.keys(target)) delete target[key];
  Object.assign(target, source);
}

function canonicalLocalValue(value: unknown): string {
  if (value === undefined) return 'undefined';
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalLocalValue).join(',')}]`;
  return `{${Object.entries(value)
    .filter(([, entry]) => entry !== undefined)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, entry]) => `${JSON.stringify(key)}:${canonicalLocalValue(entry)}`)
    .join(',')}}`;
}

function topologicalLocalResources(resources: readonly LocalSupervisorResource[]): readonly LocalSupervisorResource[] {
  const byId = new Map(resources.map((resource) => [resource.id, resource]));
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const ordered: LocalSupervisorResource[] = [];
  const visit = (resource: LocalSupervisorResource): void => {
    if (visited.has(resource.id)) return;
    if (visiting.has(resource.id)) throw new Error(`Local supervisor dependency cycle includes ${resource.id}.`);
    visiting.add(resource.id);
    for (const dependency of resource.dependsOn) {
      const target = byId.get(dependency);
      if (!target) throw new Error(`Local resource ${resource.id} depends on missing ${dependency}.`);
      visit(target);
    }
    visiting.delete(resource.id);
    visited.add(resource.id);
    ordered.push(resource);
  };
  for (const resource of [...resources].sort((left, right) => left.id.localeCompare(right.id))) visit(resource);
  return ordered;
}

function nodeLocalSupervisorDriver(
  io: LocalSupervisorIo,
  hostEnvironment: Readonly<Record<string, string | undefined>> = process.env,
  releasePorts?: (resource: LocalSupervisorResource) => Promise<void>,
): LocalSupervisorDriver {
  const processExits = new Map<string, Promise<void>>();
  return {
    async startProcess(resource, environment) {
      const args = environment.PORT && resource.command === 'bun' && resource.args[0] === 'run'
        ? [...resource.args, '--port', environment.PORT]
        : [...resource.args];
      await releasePorts?.(resource);
      const child = spawn(resource.command, args, {
        cwd: resource.cwd,
        env: { ...localProcessToolchainEnvironment(hostEnvironment), ...environment },
        stdio: 'inherit',
      });
      if (!child.pid) throw new Error(`Local process ${resource.id} failed to start.`);
      const runtimeId = String(child.pid);
      processExits.set(runtimeId, new Promise<void>((resolveExit) => {
        child.once('exit', () => {
          processExits.delete(runtimeId);
          resolveExit();
        });
      }));
      return { resourceId: resource.id, runtimeId, kind: 'process', pid: child.pid };
    },
    async startContainer(resource, environment, ports, identity) {
      const name = `archimancy-${identity}`;
      await runCommand('docker', ['rm', '-f', name], io.cwd, true);
      const args = ['run', '--detach', '--name', name, '--label', `dev.archimancy.identity=${identity}`, '--add-host', 'host.docker.internal:host-gateway'];
      for (const port of resource.ports) args.push('--publish', `127.0.0.1:${ports[port.name]}:${port.containerPort}`);
      for (const [key, value] of Object.entries(environment)) args.push('--env', `${key}=${value}`);
      const volumes = resource.volumes.flatMap((volume) => volume.hostPath
        ? []
        : [{ id: `${name}-${volume.name}`, retained: volume.retained }]);
      for (const volume of resource.volumes) args.push('--volume', `${volume.hostPath ?? `${name}-${volume.name}`}:${volume.mountPath}`);
      args.push(resource.image, ...(resource.command ?? []));
      const runtimeId = await startLocalDockerContainer(args, io.cwd, async () => { await releasePorts?.(resource); });
      return { resourceId: resource.id, runtimeId: runtimeId || name, kind: 'container', ...(volumes.length > 0 ? { volumes } : {}) };
    },
    async resolveBindings(resource, runtime) {
      const resolved: Record<string, string> = {};
      for (const output of resource.readyOutputs ?? []) {
        const value = (await runCommand('docker', ['exec', runtime.runtimeId, ...output.command], io.cwd)).trim();
        if (!value) throw new Error(`Local resource ${resource.id} returned an empty value for ${output.binding}.`);
        resolved[output.binding] = value;
      }
      return resolved;
    },
    async stop(resource) {
      if (resource.kind === 'process') {
        if (resource.pid && processIsAlive(resource.pid)) {
          process.kill(resource.pid, 'SIGTERM');
          const exit = processExits.get(resource.runtimeId);
          if (exit) {
            const completed = await Promise.race([
              exit.then(() => true),
              new Promise<false>((resolveTimeout) => setTimeout(() => resolveTimeout(false), 5_000)),
            ]);
            if (!completed && processIsAlive(resource.pid)) {
              process.kill(resource.pid, 'SIGKILL');
              await processExits.get(resource.runtimeId);
            }
          } else {
            const deadline = Date.now() + 5_000;
            while (processIsAlive(resource.pid) && Date.now() < deadline) {
              await new Promise((resolveWait) => setTimeout(resolveWait, 25));
            }
            if (processIsAlive(resource.pid)) process.kill(resource.pid, 'SIGKILL');
          }
        }
        return;
      }
      await runCommand('docker', ['stop', '--time', '10', resource.runtimeId], io.cwd, true);
    },
    async remove(resource, options) {
      if (resource.kind !== 'container') return;
      await runCommand('docker', ['rm', '-f', resource.runtimeId], io.cwd, true);
      for (const volume of resource.volumes ?? []) {
        if (volume.retained && !options?.removeRetainedVolumes) continue;
        await runCommand('docker', ['volume', 'rm', '-f', volume.id], io.cwd, true);
      }
    },
    async waitHealthy(resource, bindings) {
      const deadline = Date.now() + resource.health.timeoutMs;
      let last: unknown;
      while (Date.now() < deadline) {
        try {
          if (resource.health.kind === 'process') return;
          const endpoint = resource.health.portBinding ? healthEndpoint(resource, bindings) : undefined;
          if (!endpoint) return;
          if (resource.health.kind === 'http') {
            const response = await fetch(endpoint, { signal: AbortSignal.timeout(1_000) });
            if (response.ok) return;
            last = new Error(`HTTP ${response.status}`);
          } else if (resource.health.kind === 'tcp') {
            await connectTcp(endpoint);
            return;
          }
        } catch (cause) { last = cause; }
        await new Promise((resolveWait) => setTimeout(resolveWait, 200));
      }
      throw new Error(`Local resource ${resource.id} did not become healthy within ${resource.health.timeoutMs}ms: ${errorMessage(last)}`);
    },
    async waitForExit(resource) {
      if (resource.kind === 'process') {
        await processExits.get(resource.runtimeId);
        return;
      }
      await runCommand('docker', ['wait', resource.runtimeId], io.cwd, true);
    },
  };
}

const localProcessToolchainEnvironmentNames = [
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'SHELL',
  'TMPDIR',
  'TMP',
  'TEMP',
  'LANG',
  'LC_ALL',
  'TZ',
  'TERM',
  'COLORTERM',
  'NO_COLOR',
  'FORCE_COLOR',
  'SystemRoot',
  'WINDIR',
  'ComSpec',
  'PATHEXT',
] as const;

function localProcessToolchainEnvironment(
  environment: Readonly<Record<string, string | undefined>>,
): Record<string, string> {
  return Object.fromEntries(localProcessToolchainEnvironmentNames.flatMap((name) => {
    const value = environment[name];
    return typeof value === 'string' ? [[name, value]] : [];
  }));
}

function healthEndpoint(resource: LocalSupervisorResource, bindings: Readonly<Record<string, string | number>>): string | undefined {
  const value = resource.health.portBinding ? bindings[resource.health.portBinding] : undefined;
  if (typeof value === 'number') return resource.health.kind === 'http' ? `http://127.0.0.1:${value}${resource.health.path ?? '/'}` : `127.0.0.1:${value}`;
  if (typeof value !== 'string') return undefined;
  if (resource.health.kind === 'http') return `${value.replace(/\/$/, '')}${resource.health.path ?? '/'}`;
  try { const url = new URL(value); return `${url.hostname}:${url.port}`; } catch { return value; }
}

async function connectTcp(endpoint: string): Promise<void> {
  const [host, portText] = endpoint.split(':');
  const port = Number(portText);
  if (!host || !Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error(`Invalid local TCP health endpoint ${endpoint}.`);
  }
  await new Promise<void>((resolveConnection, reject) => {
    const socket = new Socket();
    socket.setTimeout(1_000);
    socket.once('connect', () => { socket.destroy(); resolveConnection(); });
    socket.once('error', reject);
    socket.once('timeout', () => { socket.destroy(); reject(new Error('TCP health timeout')); });
    socket.connect(port, host);
  });
}

function localResourcePorts(resource: LocalSupervisorResource, plan: LocalSupervisorPlan, bindings: Readonly<Record<string, string | number>>): number[] {
  if (resource.kind === 'external') return [];
  return [...new Set(plan.bindings.flatMap(binding => {
    if (binding.owner !== resource.id || binding.sensitivity !== 'public') return [];
    const value = bindings[binding.id];
    if (binding.kind === 'port' && typeof value === 'number') return [value];
    if (binding.kind !== 'endpoint' || typeof value !== 'string') return [];
    try {
      const url = new URL(value.includes('://') ? value : `http://${value}`);
      const port = Number(url.port);
      return url.hostname === '127.0.0.1' && Number.isInteger(port) && port > 0 ? [port] : [];
    } catch { return []; }
  }))];
}

function reportLocalRetirementWarning(io: LocalSupervisorIo, message: string): void {
  try { io.stderr(message); } catch { /* Optional diagnostics never replace custody failure. */ }
}

class LocalIncompleteRetirementError extends Error {
  readonly resources: readonly LocalSupervisorDriverResource[];
  constructor(resources: readonly LocalSupervisorDriverResource[]) {
    super(`Local supervisor retirement is incomplete for ${resources.map(({ resourceId }) => resourceId).join(', ')}; ownership remains held.`);
    this.resources = Object.freeze([...resources]);
  }
}

async function stopLocalSupervisorResource(
  resource: LocalSupervisorDriverResource,
  driver: LocalSupervisorDriver,
  retired: WeakSet<LocalSupervisorDriverResource>,
): Promise<void> {
  if (retired.has(resource)) return;
  try { await driver.stop(resource); } catch {
    throw new LocalIncompleteRetirementError([resource]);
  }
  retired.add(resource);
}

async function stopRecordedResources(
  resources: readonly LocalSupervisorDriverResource[],
  driver: LocalSupervisorDriver,
  io: LocalSupervisorIo,
  context: {
    readonly retired?: WeakSet<LocalSupervisorDriverResource>;
    readonly unresolved?: readonly LocalSupervisorDriverResource[];
    readonly beforeStop?: () => Promise<void>;
  } = {},
): Promise<void> {
  const retired = context.retired ?? new WeakSet<LocalSupervisorDriverResource>();
  const unresolved = new Set(context.unresolved ?? []);
  for (const resource of [...resources].reverse()) {
    if (retired.has(resource) || unresolved.has(resource)) continue;
    await context.beforeStop?.();
    try { await stopLocalSupervisorResource(resource, driver, retired); } catch {
      unresolved.add(resource);
      reportLocalRetirementWarning(io, `Local resource retirement remains incomplete for ${resource.resourceId}; ownership is retained.`);
    }
  }
  if (unresolved.size > 0) throw new LocalIncompleteRetirementError([...unresolved]);
}

async function readSupervisorState(path: string): Promise<LocalSupervisorState | undefined> {
  const state = await readJson<LocalSupervisorState>(path);
  return state?.apiVersion === 'archimancy.localSupervisorState/v1alpha1' ? state : undefined;
}

async function writeSupervisorState(path: string, state: LocalSupervisorState): Promise<void> {
  await writeFileAtomic(path, `${JSON.stringify(state, null, 2)}\n`, 0o600);
}

async function writeFileAtomic(path: string, content: string, mode: number): Promise<void> {
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
  await writeFile(temporary, content, { mode });
  await chmod(temporary, mode);
  await rename(temporary, path);
}

async function readJson<T>(path: string): Promise<T | undefined> {
  if (!await access(path).then(() => true).catch(() => false)) return undefined;
  return JSON.parse(await readFile(path, 'utf8')) as T;
}


function localRuntimeIdentity(plan: LocalSupervisorPlan, resourceId: string): string {
  return createHash('sha256').update(`${plan.application}\0${plan.target}\0${plan.projectDigest}\0${resourceId}`).digest('hex').slice(0, 20);
}

function protocolForProvider(image: string): string {
  if (image.includes('postgres')) return 'postgres';
  if (image.includes('valkey')) return 'redis';
  if (image.includes('nats')) return 'nats';
  return 'tcp';
}

function processIsAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 1 || pid > 2_147_483_647) {
    throw new Error('Local supervisor process identity is invalid.');
  }
  try { process.kill(pid, 0); return true; } catch (cause) {
    // Only an explicit missing-process result proves absence. An unknown
    // observation must not reclaim a lease or advance process retirement.
    let code: unknown;
    if ((typeof cause === 'object' && cause !== null) || typeof cause === 'function') {
      try {
        const descriptor = Object.getOwnPropertyDescriptor(cause, 'code');
        if (descriptor && 'value' in descriptor) code = descriptor.value;
      } catch { /* Unavailable error metadata cannot prove absence. */ }
    }
    if (code === 'ESRCH') return false;
    // Permission denial already conservatively held the supervisor lease.
    if (code === 'EPERM') return true;
    throw new Error('Local supervisor process observation is unavailable.');
  }
}

function safePathSegment(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 24);
}

function isFileExistsError(cause: unknown): boolean {
  return cause instanceof Error && 'code' in cause && Reflect.get(cause, 'code') === 'EEXIST';
}

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
