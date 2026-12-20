import { sameApplicationLocalBorrowedLeaseOrigin } from './local-postgres-fresh-authority.js';
import { reviveState } from 'alchemy/State/StateEncoding';
// typecast-file-boundary: Alchemy's retained rows are unknown at this boundary; every used field is checked against source-owned claims and physical observations.
import { digestApplicationDeploymentValue } from '@archimancy/deployment-contract';
import * as Effect from 'effect/Effect';
import { applicationAlchemyOperationalStateService } from './operational-state.js';
import type { ApplicationAlchemyBorrowedOperationalLease } from './operational-lease.js';
import { applicationLocalPostgresDockerObservationCommand, type ApplicationLocalPostgresDockerCommand } from './local-postgres-docker-authority.js';
import { assertApplicationLocalPostgresReadyRecordReference, type ApplicationLocalPostgresReadyRecordReference } from './local-postgres-execution.js';
import type { ApplicationLocalContainerClaim, ApplicationLocalNetworkClaim, ApplicationLocalPostgresVolumeClaim } from './local-postgres-fenced-docker.js';
import type { FixedBackingIdentity } from './local-fixed-capacity-custody.js';
import type { LocalWorkflowAuthorityStopEvidence } from './local-workflow-authority-directory.js';
import type { LocalAppliedMigrationEntry } from './local-completed-migration-continuation.js';
import { applicationLocalHatchetCredentialCommitment, type ApplicationLocalHatchetCredentialCapability } from './local-hatchet-artifacts.js';
import { applicationLocalS3CredentialCommitment, type ApplicationLocalS3CredentialCapability } from './local-s3-artifacts.js';

interface RecordReference { readonly key: string; readonly revision: number; readonly digest: string; }
interface PhysicalReference { readonly context: string; readonly daemonId: string; readonly name: string; readonly id?: string; readonly digest: string; }
interface RestartEvidence {
  /** Each completed migration and the journal it applied to its database (absent in stops recorded before it was kept). */
  readonly migrations: readonly { readonly nodeId: string; readonly digest: string; readonly applied?: readonly LocalAppliedMigrationEntry[] }[];
  readonly providerCredentials: readonly { readonly implementationId: string; readonly digest: string }[];
  readonly retainedEventResources?: readonly { readonly nodeId: string; readonly digest: string }[];
  readonly workflowAuthority?: LocalWorkflowAuthorityStopEvidence;
}
/** @internal Evidence only. Its serialized shape grants no restart or effects. */
export interface ApplicationLocalCompletedTeardownProof {
  readonly apiVersion: 'archimancy.localApplicationCompletedTeardown/v1alpha1';
  readonly epoch: number;
  readonly selectedPlanDigest: string;
  readonly nativeRecord: RecordReference;
  readonly alchemyRecords: readonly RecordReference[];
  readonly containers: readonly PhysicalReference[];
  readonly networks: readonly PhysicalReference[];
  readonly processIds: readonly number[];
  readonly retainedVolumes: readonly PhysicalReference[];
  readonly detachedBackings: readonly { readonly reference: RecordReference; readonly identity: FixedBackingIdentity }[];
  /** Present for a fully applied generation with migration completions from this scope. */
  readonly restartEvidence?: RestartEvidence;
}
const issued = new WeakMap<object, ApplicationAlchemyBorrowedOperationalLease>();
function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}
function fail(code: string): never { throw new Error('LOCAL_APPLICATION_STOP_' + code); }

/** @internal Bind the credentials of the applied storage and workflow providers without storing their bytes. */
export function captureLocalRetainedProviderCredentials(
  objects: ReadonlyMap<string, ApplicationLocalS3CredentialCapability>,
  workflows: ReadonlyMap<string, ApplicationLocalHatchetCredentialCapability>,
  volumeClaimToken: string,
): RestartEvidence['providerCredentials'] {
  const captured = new Map<string, string>();
  for (const [id, capability] of objects) captured.set(id, applicationLocalS3CredentialCommitment(capability, id, volumeClaimToken));
  for (const [id, capability] of workflows) {
    if (captured.has(id)) fail('CREDENTIAL_CUSTODY_AMBIGUOUS');
    captured.set(id, applicationLocalHatchetCredentialCommitment(capability, id, volumeClaimToken));
  }
  return Object.freeze([...captured.entries()]
    .sort(([left], [right]) => left < right ? -1 : Number(left > right))
    .map(([implementationId, digest]) => Object.freeze({ implementationId, digest })));
}

function parsePhysicalObject(text: string): Record<string, unknown> {
  try {
    const value = object(JSON.parse(text));
    if (value) return value;
  } catch { /* A physical response can contain private provider details. */ }
  return fail('PHYSICAL_RESPONSE_INVALID');
}

function retainedVolumePhysicalDigest(actual: Record<string, unknown>): string {
  return digestApplicationDeploymentValue({
    Name: actual.Name, Driver: actual.Driver, CreatedAt: actual.CreatedAt, Mountpoint: actual.Mountpoint,
    Labels: actual.Labels ?? {}, Options: actual.Options ?? {},
  });
}

async function readExpectedDockerDaemon(
  lease: ApplicationAlchemyBorrowedOperationalLease,
  command: ApplicationLocalPostgresDockerCommand,
  context: string,
  daemonId: string | undefined,
  args: readonly string[],
): Promise<string> {
  await lease.assertCurrent();
  if (!daemonId || await command(context, ['info', '--format', '{{.ID}}']) !== daemonId) fail('DAEMON_CHANGED');
  await lease.assertCurrent();
  const result = await command(context, args);
  await lease.assertCurrent();
  if (await command(context, ['info', '--format', '{{.ID}}']) !== daemonId) fail('DAEMON_CHANGED');
  await lease.assertCurrent();
  return result;
}

async function assertRetainedVolumeUnattached(
  volume: PhysicalReference,
  read: (context: string, args: readonly string[]) => Promise<string>,
): Promise<void> {
  const actual = parsePhysicalObject(await read(volume.context, ['volume', 'inspect', '--format', '{{json .}}', volume.name]));
  if (retainedVolumePhysicalDigest(actual) !== volume.digest) fail('VOLUME_CUSTODY_CHANGED');
  if ((await read(volume.context, ['container', 'ls', '--all', '--no-trunc', '--filter', `volume=${volume.name}`, '--format', '{{.ID}}'])).trim()) {
    fail('VOLUME_WRITER_PRESENT');
  }
}

/** Recover the exact released stop selected by the API's new starting row. */
export async function observeApplicationLocalReopen(input: {
  readonly lease: ApplicationAlchemyBorrowedOperationalLease;
  readonly selectedPlanDigest: string;
  readonly command?: ApplicationLocalPostgresDockerCommand;
}) {
  const { lease, selectedPlanDigest, command = applicationLocalPostgresDockerObservationCommand } = input;
  await lease.assertCurrent();
  const active = await lease.readRecord('local-native-operation/v1alpha1');
  const journal = await lease.readRecord('native-application/clean-reopen-v1');
  const origin = object(journal?.value);
  const state = object(active?.value), migration = object(state?.migration);
  const prior = object(origin?.stopped), stopped = object(prior?.applicationExecution);
  const completed = object(stopped?.completedStop), reference = object(origin?.originalAuthority);
  if (!active || !journal || state?.epoch !== lease.epoch || state.operationId !== lease.identity.name
    || object(state.selection)?.application !== lease.identity.application
    || object(state.selection)?.selectedPlanDigest !== selectedPlanDigest
    || migration?.state !== 'retained-reopened' || object(state.applicationExecution)?.state !== 'starting'
    || origin?.apiVersion !== 'archimancy.localCleanReopen/v1alpha1' || origin.phase !== 'preparing' || origin.claimEpoch !== lease.epoch
    || typeof origin.originalEpoch !== 'number' || origin.originalEpoch >= lease.epoch
    || origin.originalEpoch !== migration.stoppedEpoch || stopped?.epoch !== origin.originalEpoch || stopped.state !== 'stopped'
    || prior?.epoch !== undefined || prior?.pending !== undefined || prior?.operationId !== state.operationId
    || prior?.revision !== migration.stoppedRevision || reference?.revision !== prior?.revision
    || active.revision !== Number(reference?.revision) + 1 || state.revision !== active.revision
    || reference?.digest !== digestApplicationDeploymentValue(prior)
    || completed?.teardownDigest !== migration.teardownDigest) return fail('REOPEN_ORIGIN_INVALID');
  // The stopped origin and its teardown name the revision that stopped. The reopening revision may differ: it is
  // reconciled onto the same retained resources, which the API authority compared before this claim.
  const teardown = validateApplicationLocalCompletedTeardownRecord(completed?.teardown);
  if (teardown.epoch !== origin.originalEpoch || teardown.selectedPlanDigest !== object(prior?.selection)?.selectedPlanDigest
    || digestApplicationDeploymentValue(teardown) !== completed?.teardownDigest) return fail('REOPEN_ORIGIN_INVALID');
  const observe = (target: PhysicalReference, args: readonly string[]) =>
    readExpectedDockerDaemon(lease, command, target.context, target.daemonId, args);
  for (const [kind, targets] of [['container', teardown.containers], ['network', teardown.networks]] as const) {
    for (const target of targets) {
      const listed = await observe(target, [kind, 'ls', '--no-trunc', ...(kind === 'container' ? ['--all'] : []), '--format', '{{json .}}']);
      if (listed.split(/\r?\n/u).filter(Boolean).map(parsePhysicalObject).some(row =>
        row.Id === target.id || row.ID === target.id || row.Name === target.name || row.Names === target.name)) {
        fail('REOPEN_RUNTIME_ALREADY_PRESENT');
      }
    }
  }
  for (const target of teardown.retainedVolumes) await assertRetainedVolumeUnattached(target, (_, args) => observe(target, args));
  await lease.assertCurrent();
  return Object.freeze({
    teardown,
    async readVolume(claim: ApplicationLocalPostgresVolumeClaim) {
      const target = teardown.retainedVolumes.find(value => value.name === claim.name && value.context === claim.context);
      if (!target) return fail('REOPEN_VOLUME_UNSELECTED');
      const actual = parsePhysicalObject(await observe(target, ['volume', 'inspect', '--format', '{{json .}}', target.name]));
      if (retainedVolumePhysicalDigest(actual) !== target.digest
        || object(actual.Labels)?.['alchemy::archimancy-volume-claim'] !== claim.token) fail('VOLUME_CUSTODY_CHANGED');
      return actual;
    },
  });
}

/** Capture while the real configured root and native Ready origin are still open. */
export async function prepareApplicationLocalCompletedTeardown(input: {
  readonly lease: ApplicationAlchemyBorrowedOperationalLease;
  readonly native: ApplicationLocalPostgresReadyRecordReference;
  readonly containers: readonly ApplicationLocalContainerClaim[];
  readonly networks: readonly ApplicationLocalNetworkClaim[];
  readonly volumes: readonly ApplicationLocalPostgresVolumeClaim[];
  readonly pids: readonly number[];
  readonly restartEvidence?: RestartEvidence;
  readonly stoppedWorkflowAuthority?: () => Promise<LocalWorkflowAuthorityStopEvidence>;
  readonly detachedBackings: () => Promise<readonly { readonly reference: RecordReference; readonly identity: FixedBackingIdentity }[]>;
  readonly daemonContexts: readonly { readonly context: string; readonly daemonId: string }[];
  readonly command?: ApplicationLocalPostgresDockerCommand;
}): Promise<() => Promise<ApplicationLocalCompletedTeardownProof>> {
  const { lease, native } = input;
  const restartEvidence = input.restartEvidence && Object.freeze({
    migrations: Object.freeze(input.restartEvidence.migrations.map(row => Object.freeze({ ...row }))),
    providerCredentials: Object.freeze(input.restartEvidence.providerCredentials.map(row => Object.freeze({ ...row }))),
    ...(input.restartEvidence.retainedEventResources ? {
      retainedEventResources: Object.freeze(input.restartEvidence.retainedEventResources.map(row => Object.freeze({ ...row }))),
    } : {}),
  });
  const current = () => lease.assertCurrent();
  await assertApplicationLocalPostgresReadyRecordReference(native, lease);
  const command = input.command ?? applicationLocalPostgresDockerObservationCommand;
  const expectedDaemons = new Map(input.daemonContexts.map(value => [value.context, value.daemonId]));
  if (expectedDaemons.size !== input.daemonContexts.length) fail('DAEMON_AMBIGUOUS');
  const read = (context: string, args: readonly string[]) =>
    readExpectedDockerDaemon(lease, command, context, expectedDaemons.get(context), args);
  const state = applicationAlchemyOperationalStateService(lease);
  const stack = lease.identity.key, stage = 'resources';
  const fqns = await Effect.runPromise(state.list({ stack, stage }));
  const rows = await Promise.all(fqns.map(async fqn => ({ fqn, row: object(await Effect.runPromise(state.get({ stack, stage, fqn }))) })));
  const references: RecordReference[] = [];
  const daemons = new Map<string, string>();
  const identify = async (context: string) => {
    let value = daemons.get(context);
    if (!value) { value = await read(context, ['info', '--format', '{{.ID}}']); if (!value || /[\0\r\n]/u.test(value)) fail('DAEMON_INVALID'); daemons.set(context, value); }
    return value;
  };
  const capture = async (kind: 'container' | 'volume' | 'network', claim: { readonly name: string; readonly context?: string; readonly token: string }) => {
    if (typeof claim.context !== 'string' || !claim.context) fail('CONTEXT_MISSING');
    const context = claim.context;
    const matches = rows.filter(({ row }) => row?.resourceType === `Docker.${kind[0]?.toUpperCase()}${kind.slice(1)}`
      && object(row.props)?.context === context && object(row.attr)?.name === claim.name);
    if (matches.length !== 1 || !matches[0]?.row) fail('ALCHEMY_CUSTODY_MISSING');
    const { row, fqn } = matches[0];
    if ((row.status !== 'created' && row.status !== 'updated') || row.old !== undefined || row.adopting !== undefined
      || row.removalPolicy !== (kind === 'volume' ? 'retain' : 'destroy')) fail('ALCHEMY_CUSTODY_UNCERTAIN');
    const attr = object(row.attr); if (!attr) fail('ALCHEMY_CUSTODY_MISSING');
    const key = JSON.stringify(['alchemy-state/v1', stack, stage, 'resource', fqn]);
    const stored = await lease.readRecord(key); if (!stored) fail('ALCHEMY_CUSTODY_CHANGED');
    let decoded: unknown;
    try { decoded = JSON.parse(JSON.stringify(stored.value), reviveState); } catch { fail('ALCHEMY_CUSTODY_CHANGED'); }
    if (digestApplicationDeploymentValue(object(decoded)?.value) !== digestApplicationDeploymentValue(row)) fail('ALCHEMY_CUSTODY_CHANGED');
    references.push(Object.freeze({ key, revision: stored.revision, digest: digestApplicationDeploymentValue(stored.value) }));
    const id = kind === 'volume' ? undefined : attr.id;
    if (kind !== 'volume' && (typeof id !== 'string' || !/^[a-f0-9]{64}$/u.test(id))) fail('PHYSICAL_ID_MISSING');
    const daemonId = await identify(context);
    const actual = parsePhysicalObject(await read(context, [kind, 'inspect', '--format', '{{json .}}', typeof id === 'string' ? id : claim.name]));
    const labels = kind === 'container' ? object(object(actual.Config)?.Labels) : object(actual.Labels);
    if (labels?.[`alchemy::archimancy-${kind}-claim`] !== claim.token
      || (kind === 'container' ? actual.Name !== '/' + claim.name : actual.Name !== claim.name)
      || (kind !== 'volume' && actual.Id !== id)) fail('PHYSICAL_CUSTODY_CHANGED');
    if (kind === 'volume' && (actual.Driver !== attr.driver || actual.Mountpoint !== attr.mountpoint
      || typeof actual.CreatedAt !== 'string' || Date.parse(actual.CreatedAt) !== attr.createdAt
      || digestApplicationDeploymentValue(actual.Labels ?? {}) !== digestApplicationDeploymentValue(attr.labels ?? {})
      || digestApplicationDeploymentValue(actual.Options ?? {}) !== digestApplicationDeploymentValue(attr.driverOpts ?? {}))) fail('VOLUME_CUSTODY_CHANGED');
    const digest = kind === 'volume' ? retainedVolumePhysicalDigest(actual)
      : digestApplicationDeploymentValue({ Id: actual.Id, Name: actual.Name, Labels: labels });
    return Object.freeze({ context, daemonId, name: claim.name,
      ...(typeof id === 'string' ? { id } : {}), digest });
  };
  const containers = await Promise.all(input.containers.map(claim => capture('container', claim)));
  const networks = await Promise.all(input.networks.map(claim => capture('network', claim)));
  const retainedVolumes = await Promise.all(input.volumes.map(claim => capture('volume', claim)));
  const pids = [...input.pids];
  if (new Set(pids).size !== pids.length || pids.some(pid => !Number.isSafeInteger(pid) || pid < 1)) fail('PROCESS_ID_INVALID');
  await assertApplicationLocalPostgresReadyRecordReference(native, lease);
  for (const reference of references) {
    const row = await lease.readRecord(reference.key);
    if (!row || row.revision !== reference.revision || digestApplicationDeploymentValue(row.value) !== reference.digest) fail('ALCHEMY_CUSTODY_CHANGED');
  }
  let completed = false;
  return async () => {
    if (completed) fail('COMPLETION_REPLAY');
    await assertApplicationLocalPostgresReadyRecordReference(native, lease);
    for (const [context, daemon] of daemons) if (await read(context, ['info', '--format', '{{.ID}}']) !== daemon) fail('DAEMON_CHANGED');
    for (const [kind, values] of [['container', containers], ['network', networks]] as const) for (const value of values) {
      const found = (await read(value.context, [kind, 'ls', '--no-trunc', ...(kind === 'container' ? ['--all'] : []), '--format', '{{json .}}']))
        .split(/\r?\n/u).filter(Boolean).map(parsePhysicalObject);
      if (found.some(item => item.ID === value.id || item.Id === value.id || item.Name === value.name || item.Names === value.name)) fail('RESOURCE_STILL_PRESENT');
    }
    for (const value of retainedVolumes) await assertRetainedVolumeUnattached(value, read);
    for (const pid of pids) {
      await current();
      try { process.kill(pid, 0); fail('PROCESS_STILL_PRESENT'); }
      catch (cause) { if (!cause || typeof cause !== 'object' || Reflect.get(cause, 'code') !== 'ESRCH') throw cause; }
    }
    const detachedBackings = await input.detachedBackings();
    const workflowAuthority = await input.stoppedWorkflowAuthority?.();
    await assertApplicationLocalPostgresReadyRecordReference(native, lease);
    const proof = Object.freeze({ apiVersion: 'archimancy.localApplicationCompletedTeardown/v1alpha1' as const, epoch: lease.epoch,
      selectedPlanDigest: native.selectionDigest, nativeRecord: Object.freeze({ key: native.key, revision: native.revision, digest: native.digest }),
      alchemyRecords: Object.freeze(references.sort((left, right) => left.key.localeCompare(right.key))), containers: Object.freeze(containers), networks: Object.freeze(networks),
      processIds: Object.freeze(pids), retainedVolumes: Object.freeze(retainedVolumes), detachedBackings: Object.freeze([...detachedBackings]),
      ...(restartEvidence ? { restartEvidence: Object.freeze({ ...restartEvidence, ...(workflowAuthority ? { workflowAuthority } : {}) }) } : {}) });
    completed = true; issued.set(proof, lease); return proof;
  };
}
/** Consume only the original source-issued evidence under the same still-current claim. */
export async function validateApplicationLocalCompletedTeardownProof(proof: ApplicationLocalCompletedTeardownProof,
  lease: ApplicationAlchemyBorrowedOperationalLease): Promise<ApplicationLocalCompletedTeardownProof> {
  const origin = proof && issued.get(proof);
  if (!origin || !sameApplicationLocalBorrowedLeaseOrigin(origin, lease) || proof.epoch !== lease.epoch) fail('PROOF_UNISSUED');
  await lease.assertCurrent();
  const row = await lease.readRecord(proof.nativeRecord.key);
  if (!row || row.revision !== proof.nativeRecord.revision || digestApplicationDeploymentValue(row.value) !== proof.nativeRecord.digest) fail('NATIVE_ORIGIN_CHANGED');
  await lease.assertCurrent(); return proof;
}


/** @internal Pure persisted-data codec. It does not issue a nominal proof or grant restart. */
export function validateApplicationLocalCompletedTeardownRecord(value: unknown): ApplicationLocalCompletedTeardownProof {
  const invalid = (): never => fail('RECORD_INVALID');
  const exact = (input: unknown, fields: readonly string[]): Record<string, unknown> => {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return invalid();
    const prototype = Object.getPrototypeOf(input);
    if (prototype !== Object.prototype && prototype !== null) return invalid();
    const descriptors = Object.getOwnPropertyDescriptors(input), keys = Reflect.ownKeys(input);
    if (keys.length !== fields.length || fields.some(key => {
      const descriptor = descriptors[key];
      return !descriptor || !Object.hasOwn(descriptor, 'value') || descriptor.enumerable !== true;
    })) return invalid();
    return Object.fromEntries(fields.map(key => [key, descriptors[key]?.value]));
  };
  const sha = (input: unknown) => typeof input === 'string' && /^sha256:[a-f0-9]{64}$/u.test(input);
  const integer = (input: unknown) => typeof input === 'number' && Number.isSafeInteger(input) && input > 0;
  const text = (input: unknown) => typeof input === 'string' && input.length > 0 && !/[\0\r\n]/u.test(input);
  const reference = (input: unknown) => {
    const record = exact(input, ['key', 'revision', 'digest']);
    if (!text(record.key) || !integer(record.revision) || !sha(record.digest)) invalid();
  };
  const array = (input: unknown, check: (value: unknown) => void) => {
    if (!Array.isArray(input)) return invalid();
    for (const item of input) check(item);
    return input;
  };
  const unique = (values: readonly unknown[], key: (value: unknown) => unknown) => {
    const keys = values.map(key); if (new Set(keys).size !== keys.length) invalid();
  };
  try {
    const hasRestartEvidence = value !== null && typeof value === 'object' && Object.hasOwn(value, 'restartEvidence');
    const root = exact(value, ['apiVersion', 'epoch', 'selectedPlanDigest', 'nativeRecord', 'alchemyRecords',
      'containers', 'networks', 'processIds', 'retainedVolumes', 'detachedBackings', ...(hasRestartEvidence ? ['restartEvidence'] : [])]);
    if (root.apiVersion !== 'archimancy.localApplicationCompletedTeardown/v1alpha1'
      || !integer(root.epoch) || !sha(root.selectedPlanDigest)) invalid();
    reference(root.nativeRecord);
    if (!['native-postgres/execution-v1','native-postgres/failed-initial-execution-v1'].includes(String(object(root.nativeRecord)?.key))) invalid();
    const rows = array(root.alchemyRecords, reference);
    unique(rows, row => object(row)?.key);
    const physical = (input: unknown, withId: boolean) => {
      const record = exact(input, ['context', 'daemonId', 'name', ...(withId ? ['id'] : []), 'digest']);
      if (!text(record.context) || !text(record.daemonId) || !text(record.name) || !sha(record.digest)
        || (withId && (typeof record.id !== 'string' || !/^[a-f0-9]{64}$/u.test(record.id)))) invalid();
    };
    for (const name of ['containers', 'networks', 'retainedVolumes']) {
      const values = array(root[name], item => physical(item, name !== 'retainedVolumes'));
      unique(values, item => JSON.stringify([object(item)?.daemonId, object(item)?.name]));
      if (name !== 'retainedVolumes') unique(values, item => object(item)?.id);
    }
    const pids = array(root.processIds, pid => { if (!integer(pid)) invalid(); });
    unique(pids, pid => pid);
    const images = array(root.detachedBackings, item => {
      const backing = exact(item, ['reference', 'identity']); reference(backing.reference);
      const identity = exact(backing.identity, ['bindingId', 'imagePath', 'mountPath', 'capacityBytes', 'deletion',
        'directoryIdentity', 'fileIdentity', 'imageUUID']);
      if (!text(identity.bindingId) || !text(identity.imagePath) || !text(identity.mountPath)
        || identity.capacityBytes !== 1_073_741_824 || identity.deletion !== 'retain'
        || typeof identity.directoryIdentity !== 'string' || !/^[0-9]+:[0-9]+$/u.test(identity.directoryIdentity)
        || typeof identity.fileIdentity !== 'string' || !/^[0-9]+:[0-9]+$/u.test(identity.fileIdentity)
        || typeof identity.imageUUID !== 'string' || !/^[A-F0-9]{8}(?:-[A-F0-9]{4}){3}-[A-F0-9]{12}$/u.test(identity.imageUUID)) invalid();
    });
    unique(images, item => object(object(item)?.identity)?.bindingId);
    if (hasRestartEvidence) {
      const fields = ['migrations', 'providerCredentials'];
      const raw = object(root.restartEvidence);
      if (raw && Object.hasOwn(raw, 'retainedEventResources')) fields.push('retainedEventResources');
      if (raw && Object.hasOwn(raw, 'workflowAuthority')) fields.push('workflowAuthority');
      const evidence = exact(root.restartEvidence, fields);
      for (const [field, identity] of Object.entries({ migrations: 'nodeId', providerCredentials: 'implementationId', retainedEventResources: 'nodeId' })) {
        if (!fields.includes(field)) continue;
        let previous = '';
        array(evidence[field], item => {
          const applied = field === 'migrations' && object(item) && Object.hasOwn(item as object, 'applied');
          const row = exact(item, [identity, 'digest', ...(applied ? ['applied'] : [])]);
          const id = row[identity];
          if (typeof id !== 'string' || !text(id) || id <= previous || !sha(row.digest)) return invalid();
          if (applied) unique(array(row.applied, entry => {
            const value = exact(entry, ['key', 'hash', 'createdAt']);
            if (!text(value.key) || typeof value.hash !== 'string' || !/^[a-f0-9]{64}$/u.test(value.hash)
              || typeof value.createdAt !== 'number' || !Number.isSafeInteger(value.createdAt) || value.createdAt < 0) invalid();
          }), entry => object(entry)?.key);
          previous = id;
        });
      }
      if (fields.includes('workflowAuthority')) {
        const authority = exact(evidence.workflowAuthority, ['directoryIdentity', 'stateDigest']);
        if (typeof authority.directoryIdentity !== 'string' || !/^[0-9]+:[0-9]+$/u.test(authority.directoryIdentity)
          || (authority.stateDigest !== null && !sha(authority.stateDigest))) invalid();
      }
    }
    // Checked persisted JSON is data, not an entry in the private issuance map.
    return value as ApplicationLocalCompletedTeardownProof;
  } catch { return invalid(); }
}
