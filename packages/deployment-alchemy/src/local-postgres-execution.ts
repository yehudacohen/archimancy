import { persistApplicationLocalPostgresOriginalCredentialCustody, assertApplicationLocalPostgresOriginalCredentialCustody, assertRetainedApplicationLocalPostgresCredentials } from './local-postgres-credential-custody.js';
import { observeApplicationLocalReopen } from './local-application-stop-custody.js';
import { applicationReaggregateFailure } from './application-failure-diagnostics.js';
// typecast-file-boundary: Persisted native execution records are revalidated
// against the exact selected digest and retained physical identity on read.
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { digestApplicationDeploymentValue } from '@archimancy/deployment-contract';
import { withApplicationAlchemyOperationalLease } from './deployment-lease.js';
import { localPostgresBootstrapScriptRole } from './local-postgres-bootstrap.js';
import { applicationLocalPostgresDockerObservationCommand, type ApplicationLocalPostgresDockerCommand, type ApplicationLocalPostgresRetainedIdentity, observeApplicationLocalPostgresDockerAuthorities } from './local-postgres-docker-authority.js';
import { assertApplicationLocalPostgresBorrowedFreshAuthority } from './local-postgres-fresh-authority.js';
import { type ApplicationLocalPostgresResourceInput, applicationLocalPostgresResourceProps, assertPrivateCredentialFile } from './local-postgres-resources.js';
import { applicationAlchemyOperationalIdentity } from './operational-identity.js';
import type { ApplicationAlchemyBorrowedOperationalLease } from './operational-lease.js';

const recordKey = 'native-postgres/execution-v1';
const freshAuthorityRecordKey = 'local-native-operation/v1alpha1';

interface ExecutionRecord {
  readonly apiVersion: 'archimancy.nativePostgresExecution/v1alpha1';
  readonly selectionDigest: string;
  readonly contributionDigest: string;
  /** Unpredictable exclusive Docker volume creation label, persisted before effects. */
  readonly volumeClaimToken: string;
  readonly phase: 'admitted' | 'effect-pending' | 'ready';
  readonly pendingImplementationId?: string;
  readonly retained: readonly ApplicationLocalPostgresRetainedIdentity[];
}

/** @internal Immutable origin pointer; it grants no restart, mount or mutation. */
export interface ApplicationLocalPostgresReadyRecordReference {
  readonly key: 'native-postgres/execution-v1' | 'native-postgres/failed-initial-execution-v1';
  readonly revision: number;
  readonly digest: string;
  readonly selectionDigest: string;
  readonly contributionDigest: string;
}
const readyReferences = new WeakMap<object, { readonly lease: ApplicationAlchemyBorrowedOperationalLease; readonly open: () => boolean }>();

/** Reprove the original record under its same still-open source-owned scope. */
export async function assertApplicationLocalPostgresReadyRecordReference(
  reference: ApplicationLocalPostgresReadyRecordReference,
  lease: ApplicationAlchemyBorrowedOperationalLease,
): Promise<void> {
  const issued = readyReferences.get(reference);
  if (!issued || issued.lease !== lease || !issued.open()) throw new Error('LOCAL_POSTGRES_READY_REFERENCE_UNISSUED');
  await lease.assertCurrent();
  const stored = await lease.readRecord(reference.key);
  if (!stored || stored.revision !== reference.revision || digestApplicationDeploymentValue(stored.value) !== reference.digest) {
    throw new Error('LOCAL_POSTGRES_READY_REFERENCE_CHANGED');
  }
  await lease.assertCurrent();
  if (!issued.open()) throw new Error('LOCAL_POSTGRES_READY_REFERENCE_RETIRED');
}

export interface ApplicationLocalPostgresExecutionInput {
  readonly stateRoot: string;
  readonly application: string;
  /** Operational state identity, never a provider selector. */
  readonly deploymentName: string;
  /** Digest of the exact selected, versioned implementation plan joined to the graph. */
  readonly selectionDigest: string;
  readonly resources: readonly ApplicationLocalPostgresResourceInput[];
  readonly dockerCommand?: ApplicationLocalPostgresDockerCommand;
  /** Existing API-owned operation claim. When present, no second lease is acquired. */
  readonly lease?: ApplicationAlchemyBorrowedOperationalLease;
  /** Reopen must consume a stopped root persisted by the API under this claim. */
  readonly reopen?: true;
  /** Exclusive fresh artifact creation under the same lease, before the Docker effect frontier. */
  readonly prepareFresh?: (resource: ApplicationLocalPostgresResourceInput, assertCurrent: () => Promise<void>) => Promise<void>;
  /** Executes the already-admitted native Alchemy contribution; no implicit retry is permitted. */
  readonly apply: (resource: ApplicationLocalPostgresResourceInput, assertCurrent: () => Promise<void>, lease: ApplicationAlchemyBorrowedOperationalLease, volumeClaimToken: string) => Promise<{ readonly containerId: string }>;
  /** Read-only proof of the restricted role, endpoint and readiness; no mutation or automatic recovery. */
  readonly ready: (resource: ApplicationLocalPostgresResourceInput, identity: ApplicationLocalPostgresRetainedIdentity, assertCurrent: () => Promise<void>) => Promise<void>;
}

export type ApplicationLocalPostgresRetainedObservationInput = Omit<
  ApplicationLocalPostgresExecutionInput,
  'apply' | 'prepareFresh'
>;

/**
 * Supported preview bridge: one operational lease owns the complete selected sibling set from
 * read-only physical admission through native effects and readiness. A crash
 * after the durable effect frontier is unknown, never silently replayed or
 * adopted. This is not a v0.7.1 lifecycle-authority transfer; a legacy state
 * requires the versioned migration protocol before invoking this boundary.
 * @experimental
 */
export async function executeApplicationLocalPostgres(input: ApplicationLocalPostgresExecutionInput): Promise<readonly ApplicationLocalPostgresRetainedIdentity[]> {
  return executeApplicationLocalPostgresWithinScope(input, async ({ execute }) => execute());
}

/**
 * @internal Owning Alchemy executor keeps its provider scope around the complete
 * admitted sibling loop, including SQL readiness and awaited scope retirement.
 * Not re-exported through the public preview boundary; requests cannot supply it.
 */
export async function executeApplicationLocalPostgresWithinScope(
  input: ApplicationLocalPostgresExecutionInput,
  within: (execution: {
    readonly lease: ApplicationAlchemyBorrowedOperationalLease;
    readonly volumeClaimToken: string;
    readonly freshRecordCreated: boolean;
    readonly reopen?: Awaited<ReturnType<typeof observeApplicationLocalReopen>>;
    execute(): Promise<readonly ApplicationLocalPostgresRetainedIdentity[]>;
    readyReference(): Promise<ApplicationLocalPostgresReadyRecordReference>;
  }) => Promise<readonly ApplicationLocalPostgresRetainedIdentity[]>,
): Promise<readonly ApplicationLocalPostgresRetainedIdentity[]> {
  if (!/^sha256:[a-f0-9]{64}$/u.test(input.selectionDigest) || !input.resources.length) {
    throw new Error('LOCAL_POSTGRES_SELECTION_INVALID');
  }
  const resources = Object.freeze(input.resources.map(resource => {
    const snapshot = structuredClone(resource);
    if (snapshot.runtimeBootstrap) Object.freeze(snapshot.runtimeBootstrap);
    return Object.freeze(snapshot);
  }));
  const ids = new Set<string>();
  for (const resource of resources) {
    applicationLocalPostgresResourceProps(resource);
    if (ids.has(resource.implementationId) || !resource.runtimeBootstrap) throw new Error('LOCAL_POSTGRES_SIBLING_SET_INVALID');
    ids.add(resource.implementationId);
  }
  const selectionDigest = input.selectionDigest;
  const contributionDigest = digestApplicationDeploymentValue(resources);
  const identity = applicationAlchemyOperationalIdentity({ application: input.application, name: input.deploymentName });
  const execute = async (lease: ApplicationAlchemyBorrowedOperationalLease) => {
    if (input.reopen && !input.lease) throw new Error('LOCAL_APPLICATION_REOPEN_CLAIM_UNAVAILABLE');
    const reopen = input.reopen ? await observeApplicationLocalReopen({
      lease, selectedPlanDigest: selectionDigest, ...(input.dockerCommand ? { command: input.dockerCommand } : {}),
    }) : undefined;
    const stored = await lease.readRecord(recordKey);
    let record: ExecutionRecord;
    let stoppedMembers: readonly ApplicationLocalPostgresRetainedIdentity[] = [];
    let revision = stored?.revision ?? 0;
    if (reopen) {
      const origin = reopen.teardown.nativeRecord;
      if (!stored || origin.key !== recordKey || stored.revision !== origin.revision
        || digestApplicationDeploymentValue(stored.value) !== origin.digest) throw new Error('LOCAL_APPLICATION_REOPEN_NATIVE_ORIGIN_CHANGED');
      // The record names the revision that stopped; its PostgreSQL resources must be declared exactly as before.
      const prior = readExecutionRecord(stored.value, reopen.teardown.selectedPlanDigest, contributionDigest, ids);
      if (prior.phase !== 'ready' || prior.retained.length !== ids.size) throw new Error('LOCAL_APPLICATION_REOPEN_NATIVE_ORIGIN_CHANGED');
      stoppedMembers = prior.retained;
      for (const resource of resources) {
        const saved = stoppedMembers.find(value => value.implementationId === resource.implementationId);
        const volume = reopen.teardown.retainedVolumes.find(value => value.context === resource.context && value.name === resource.volumeName);
        if (!saved || !volume || saved.daemonId !== volume.daemonId || saved.containerName !== resource.containerName
          || saved.volumeName !== resource.volumeName || saved.port !== resource.port) throw new Error('LOCAL_APPLICATION_REOPEN_NATIVE_ORIGIN_CHANGED');
        await assertRetainedApplicationLocalPostgresCredentials({ resource, lease, token: prior.volumeClaimToken }, reopen.teardown.epoch);
      }
      // The reopening revision now owns the same retained members.
      record = { ...prior, selectionDigest, phase: 'admitted', retained: [] };
    } else if (stored) {
      record = readExecutionRecord(stored.value, selectionDigest, contributionDigest, ids);
      if (record.phase === 'effect-pending') throw new Error('LOCAL_POSTGRES_EFFECT_OUTCOME_UNKNOWN');
    } else {
      if (input.lease) {
        await assertBorrowedFreshAuthority(input.lease, {
          operationId: input.deploymentName,
          application: input.application,
          selectedPlanDigest: selectionDigest,
          implementationIds: [...ids],
        });
      }
      // A previous supervisor or migration store cannot be adopted by an empty
      // native record. The caller must first prove the released-source migration.
      await observeApplicationLocalPostgresDockerAuthorities(resources, [], input.dockerCommand);
      const volumeClaimToken = randomBytes(32).toString('hex');
      record = { apiVersion: 'archimancy.nativePostgresExecution/v1alpha1', selectionDigest,
        contributionDigest, volumeClaimToken, phase: 'admitted', retained: [] };
      revision = await lease.commitRecord({ key: recordKey, expectedRevision: revision, value: record,
        // The API-owned fresh operation record is already present when this
        // executor borrows its claim. The authority checked the complete record
        // inventory before activation and the same claim prevents a new writer.
        ...(input.lease ? {} : { requireEmptyDeployment: true }) });
    }
    let executed = false;
    let scopeOpen = true;
    const executeSiblings = async () => {
      if (!scopeOpen) throw new Error('LOCAL_POSTGRES_SCOPE_RETIRED');
      if (executed) throw new Error('LOCAL_POSTGRES_SCOPE_EXECUTION_REPLAY_FORBIDDEN');
      executed = true;
      for (const resource of resources) {
        await lease.assertCurrent();
        const prior = record.retained.find(entry => entry.implementationId === resource.implementationId);
        // Observe the *whole* physical domain immediately before each operation.
        // The shared daemon ID, not Docker's possibly aliased context, fences
        // sibling names, volumes and ports. This read is not mutation authority.
        const before = reopen
          ? [] : await observeApplicationLocalPostgresDockerAuthorities(resources, record.retained, input.dockerCommand);
        if (prior) {
          await input.ready(resource, prior, () => lease.assertCurrent());
          await lease.assertCurrent();
          continue;
        }
        if (!reopen) await input.prepareFresh?.(resource, () => lease.assertCurrent());
        if (reopen) {
          const command = input.dockerCommand ?? applicationLocalPostgresDockerObservationCommand;
          if ((await command(resource.context, ['container', 'ls', '--all', '--filter', `publish=${resource.port}`, '--format', '{{.ID}}'])).trim()) {
            throw new Error('LOCAL_POSTGRES_PORT_IN_USE');
          }
        }
        await lease.assertCurrent();
        await assertPrivateCredentialFile(resource.credentialFile);
        const bootstrap = resource.runtimeBootstrap;
        if (!bootstrap) throw new Error('LOCAL_POSTGRES_RUNTIME_BOOTSTRAP_REQUIRED');
        await assertPrivateCredentialFile(bootstrap.credentialFile);
        await assertPrivateCredentialFile(bootstrap.scriptFile);
        if (!localPostgresBootstrapScriptRole(await readFile(bootstrap.scriptFile, 'utf8'))) {
          throw new Error('LOCAL_POSTGRES_BOOTSTRAP_MIGRATION_REQUIRED');
        }
        if (!reopen) {
          const custodyEpoch = await persistApplicationLocalPostgresOriginalCredentialCustody({ resource, lease, selectedPlanDigest: selectionDigest,
            token: record.volumeClaimToken });
          await assertApplicationLocalPostgresOriginalCredentialCustody({ resource, lease, selectedPlanDigest: selectionDigest,
            originalEpoch: custodyEpoch, token: record.volumeClaimToken });
        }
        record = { ...record, phase: 'effect-pending', pendingImplementationId: resource.implementationId };
        revision = await lease.commitRecord({ key: recordKey, expectedRevision: revision, value: record });
        await lease.assertCurrent();
        // No automatic retry after this point: failure, timeout, cancellation or
        // process death leaves an immutable unknown frontier for explicit recovery.
        const result = await input.apply(resource, () => lease.assertCurrent(), lease, record.volumeClaimToken);
        await lease.assertCurrent();
        if (!/^[a-f0-9]{64}$/u.test(result.containerId)) throw new Error('LOCAL_POSTGRES_CONTAINER_IDENTITY_INVALID');
        const observed = before.find(entry => entry.implementationId === resource.implementationId);
        if (!reopen && (!observed || observed.existingContainerId)) throw new Error('LOCAL_POSTGRES_DAEMON_CLAIM_REQUIRED');
        const daemonId = reopen ? stoppedMembers.find(value => value.implementationId === resource.implementationId)?.daemonId
          : observed?.daemonId;
        if (!daemonId) throw new Error('LOCAL_POSTGRES_DAEMON_CLAIM_REQUIRED');
        const current: ApplicationLocalPostgresRetainedIdentity = Object.freeze({
          implementationId: resource.implementationId, daemonId,
          containerId: result.containerId, containerName: resource.containerName,
          volumeName: resource.volumeName, port: resource.port,
        });
        const nextRetained = [...record.retained, current];
        const startedResources = reopen ? resources.filter(member => nextRetained.some(value => value.implementationId === member.implementationId)) : resources;
        await observeApplicationLocalPostgresDockerAuthorities(startedResources, nextRetained, input.dockerCommand);
        await lease.assertCurrent();
        await input.ready(resource, current, () => lease.assertCurrent());
        await lease.assertCurrent();
        record = { apiVersion: 'archimancy.nativePostgresExecution/v1alpha1', selectionDigest,
          contributionDigest, volumeClaimToken: record.volumeClaimToken, phase: 'ready', retained: nextRetained };
        revision = await lease.commitRecord({ key: recordKey, expectedRevision: revision, value: record });
      }
      return Object.freeze([...record.retained]);
    };
    await lease.assertCurrent();
    let result: readonly ApplicationLocalPostgresRetainedIdentity[] | undefined;
    let started: Promise<readonly ApplicationLocalPostgresRetainedIdentity[]> | undefined;
    let completed = false;
    const failures: unknown[] = [];
    const fail = (cause: unknown) => {
      if (!failures.some(previous => Object.is(previous, cause))) failures.push(cause);
    };
    try {
      result = await within(Object.freeze({ lease, volumeClaimToken: record.volumeClaimToken, freshRecordCreated: stored === undefined,
        ...(reopen ? { reopen } : {}),
        async readyReference() {
          if (!scopeOpen || !executed || !completed || failures.length || record.phase !== 'ready'
            || record.retained.length !== resources.length) throw new Error('LOCAL_POSTGRES_READY_REFERENCE_UNAVAILABLE');
          await lease.assertCurrent();
          const storedReady = await lease.readRecord(recordKey);
          if (!storedReady || storedReady.revision !== revision
            || digestApplicationDeploymentValue(storedReady.value) !== digestApplicationDeploymentValue(record)) {
            throw new Error('LOCAL_POSTGRES_READY_REFERENCE_CHANGED');
          }
          await lease.assertCurrent();
          if (!scopeOpen) throw new Error('LOCAL_POSTGRES_READY_REFERENCE_RETIRED');
          const reference: ApplicationLocalPostgresReadyRecordReference = Object.freeze({
            key: recordKey, revision, digest: digestApplicationDeploymentValue(record), selectionDigest, contributionDigest,
          });
          readyReferences.set(reference, { lease, open: () => scopeOpen });
          return reference;
        },
        execute() {
          const pending = executeSiblings();
          if (!started) {
            started = pending;
            // Register before the scope can retire; keep forgotten/rejected
            // execution observable and join it before releasing the claim.
            void pending.then(() => { completed = true; }, cause => { completed = true; fail(cause); });
          }
          return pending;
        } }));
    } catch (cause) { fail(cause); }
    finally { scopeOpen = false; }
    if (started) {
      if (!completed) fail(new Error('LOCAL_POSTGRES_SCOPE_EXECUTION_UNAWAITED'));
      try { await started; } catch (cause) { fail(cause); }
    }
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1) throw applicationReaggregateFailure(failures, [],
      'Native PostgreSQL execution and owning scope failed.');
    if (result === undefined || !executed || record.phase !== 'ready' || record.retained.length !== resources.length
      || digestApplicationDeploymentValue(result) !== digestApplicationDeploymentValue(record.retained)) {
      throw new Error('LOCAL_POSTGRES_SCOPE_EXECUTION_INCOMPLETE');
    }
    await lease.assertCurrent();
    return result;
  };
  if (!input.lease) {
    return withApplicationAlchemyOperationalLease({ stateRoot: input.stateRoot }, identity, execute);
  }
  if (input.lease.identity.key !== identity.key || input.lease.identity.digest !== identity.digest) {
    throw new Error('LOCAL_POSTGRES_BORROWED_LEASE_IDENTITY_INVALID');
  }
  await input.lease.assertCurrent();
  const result = await execute(input.lease);
  await input.lease.assertCurrent();
  return result;
}

/**
 * Re-observe an exact retained native deployment without entering an apply
 * frontier. Missing, partial, pending, changed, or foreign state fails closed;
 * this path never prepares artifacts or invokes a provider mutation.
 */
export async function observeApplicationLocalPostgresRetained(
  input: ApplicationLocalPostgresRetainedObservationInput,
): Promise<readonly ApplicationLocalPostgresRetainedIdentity[]> {
  if (input.lease || !/^sha256:[a-f0-9]{64}$/u.test(input.selectionDigest) || !input.resources.length) {
    throw new Error('LOCAL_POSTGRES_RETAINED_OBSERVATION_INVALID');
  }
  const resources = Object.freeze(input.resources.map(resource => {
    const snapshot = structuredClone(resource);
    if (snapshot.runtimeBootstrap) Object.freeze(snapshot.runtimeBootstrap);
    return Object.freeze(snapshot);
  }));
  const ids = new Set<string>();
  for (const resource of resources) {
    applicationLocalPostgresResourceProps(resource);
    if (ids.has(resource.implementationId) || !resource.runtimeBootstrap) {
      throw new Error('LOCAL_POSTGRES_SIBLING_SET_INVALID');
    }
    ids.add(resource.implementationId);
  }
  const contributionDigest = digestApplicationDeploymentValue(resources);
  const identity = applicationAlchemyOperationalIdentity({
    application: input.application,
    name: input.deploymentName,
  });
  return withApplicationAlchemyOperationalLease({ stateRoot: input.stateRoot }, identity, async lease => {
    const stored = await lease.readRecord(recordKey);
    if (!stored) throw new Error('LOCAL_POSTGRES_RETAINED_STATE_MISSING');
    const record = readExecutionRecord(
      stored.value,
      input.selectionDigest,
      contributionDigest,
      ids,
    );
    if (record.phase !== 'ready' || record.retained.length !== ids.size
      || ids.size !== new Set(record.retained.map(entry => entry.implementationId)).size) {
      throw new Error('LOCAL_POSTGRES_RETAINED_STATE_NOT_READY');
    }
    await lease.assertCurrent();
    await observeApplicationLocalPostgresDockerAuthorities(resources, record.retained, input.dockerCommand);
    await lease.assertCurrent();
    for (const resource of resources) {
      const retained = record.retained.find(entry => entry.implementationId === resource.implementationId);
      if (!retained) throw new Error('LOCAL_POSTGRES_RETAINED_STATE_NOT_READY');
      await input.ready(resource, retained, () => lease.assertCurrent());
      await lease.assertCurrent();
    }
    // The lease fences cooperating writers, not replacement or disappearance
    // in the external Docker authority while asynchronous SQL readiness runs.
    // Re-observe the complete sibling set before issuing any runtime capability.
    await observeApplicationLocalPostgresDockerAuthorities(
      resources,
      record.retained,
      input.dockerCommand,
    );
    await lease.assertCurrent();
    return Object.freeze([...record.retained]);
  });
}

async function assertBorrowedFreshAuthority(
  lease: ApplicationAlchemyBorrowedOperationalLease,
  expected: {
    readonly operationId: string;
    readonly application: string;
    readonly selectedPlanDigest: string;
    readonly implementationIds: readonly string[];
  },
): Promise<void> {
  const keys = await lease.listRecordKeys('');
  if (keys.length !== 1 || keys[0] !== freshAuthorityRecordKey) {
    throw new Error('LOCAL_POSTGRES_BORROWED_AUTHORITY_INVALID');
  }
  await assertApplicationLocalPostgresBorrowedFreshAuthority(lease, {
    ...expected,
    epoch: lease.epoch,
  });
}

function readExecutionRecord(value: unknown, selectionDigest: string, contributionDigest: string, ids: ReadonlySet<string>): ExecutionRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('LOCAL_POSTGRES_STATE_INVALID');
  const candidate = value as Partial<ExecutionRecord>;
  if (candidate.apiVersion !== 'archimancy.nativePostgresExecution/v1alpha1'
    || candidate.selectionDigest !== selectionDigest || candidate.contributionDigest !== contributionDigest
    || !/^[a-f0-9]{64}$/u.test(candidate.volumeClaimToken ?? '')
    || !['admitted', 'effect-pending', 'ready'].includes(candidate.phase ?? '')
    || !Array.isArray(candidate.retained) || candidate.retained.length > ids.size
    || new Set(candidate.retained.map(entry => entry.implementationId)).size !== candidate.retained.length
    || candidate.retained.some(entry => !ids.has(entry.implementationId) || !/^[a-f0-9]{64}$/u.test(entry.containerId)
      || !entry.daemonId || !Number.isInteger(entry.port))) throw new Error('LOCAL_POSTGRES_STATE_OR_MIGRATION_MISMATCH');
  const record = structuredClone(candidate as ExecutionRecord);
  return Object.freeze({ ...record, retained: Object.freeze(record.retained.map(entry => Object.freeze(entry))) });
}
