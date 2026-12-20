import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { openApplicationAtomicLeaseStore } from './atomic-lease-store.js';
import { applicationLocalPostgresDockerObservationCommand, type ApplicationLocalPostgresDockerCommand } from './local-postgres-docker-authority.js';
import { applicationLocalOwnedDockerClaims } from './local-owned-docker-claims.js';
import { applicationAlchemyOperationalIdentity, type ApplicationAlchemyOperationalIdentity } from './operational-identity.js';
import { acquireApplicationAlchemyOperationalLease } from './operational-lease.js';

const operationRecordKey = 'local-native-operation/v1alpha1';
const nativeExecutionKey = 'native-postgres/execution-v1';
const stackLabel = 'alchemy::stack';
const claimLabels = { container: 'alchemy::archimancy-container-claim', volume: 'alchemy::archimancy-volume-claim',
  network: 'alchemy::archimancy-network-claim' } as const;
type Kind = keyof typeof claimLabels;

/** The supported recovery command a refusal names. */
export const applicationLocalFailedStartDiscardCommand = 'archimancy dev --discard-failed-start';
export const applicationLocalRetainedDiscardFlag = '--confirm-discard-retained';

export interface ApplicationLocalDiscardedObject { readonly kind: Kind; readonly context: string; readonly name: string; readonly owned: boolean }

export interface ApplicationLocalFailedStartDiscardResult {
  readonly application: string;
  /** True when the record shows a run that reached Ready, or a lost one that may have. */
  readonly retained: boolean;
  readonly removed: readonly ApplicationLocalDiscardedObject[];
  /** With `abandonedOnly`: the record is not an activated start that never reached Ready, so nothing was touched. */
  readonly skipped?: true;
}

interface Found extends ApplicationLocalDiscardedObject { readonly id: string; readonly running: boolean; readonly claim: string | undefined }

function object(value: unknown): Record<string, unknown> | undefined {
  // typecast: persisted JSON and Docker inspect output are plain objects; every used field is checked where it is read.
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}
function list(value: unknown): readonly Record<string, unknown>[] {
  return Array.isArray(value) ? value.flatMap(entry => { const found = object(entry); return found ? [found] : []; }) : [];
}
function text(value: unknown): string {
  if (typeof value !== 'string' || !value) throw new Error('LOCAL_DISCARD_RECORD_INVALID');
  return value;
}

/**
 * A start that never reached Ready keeps nothing anyone needs. Only an
 * activated fresh record still `starting`, or an admission that was never
 * activated, is such a start. Every other frontier may hold data from a run
 * that reached Ready (a stop, a reopen or a lost update).
 */
/** An activated fresh start still `starting`: it may have created objects, and none of them holds Ready data. */
function abandonedStart(state: Record<string, unknown>): boolean {
  return object(state.migration)?.state === 'fresh-activated' && !reachedReady(state);
}

function reachedReady(state: Record<string, unknown> | undefined): boolean {
  if (!state) return false;
  const migration = object(state.migration), execution = object(state.applicationExecution);
  if (migration?.state === 'blocked' && state.execution === undefined && execution === undefined) return false;
  return !(migration?.state === 'fresh-activated' && state.execution === undefined && execution?.state === 'starting'
    && Array.isArray(execution.processes) && execution.processes.length === 0);
}

/**
 * @internal Remove exactly the Docker objects of one Local application's
 * operation, under its own operation claim, so that the next start is fresh.
 *
 * Objects are found by the Alchemy stack label of this application's
 * operational identity. An object is the start's own when its claim label
 * equals the token derived from the nonce the start recorded; that proves this
 * start created it. Anything else under the same stack label (an earlier
 * store's start, or a run that reached Ready) is removed only with
 * `confirmRetained`, and an unproven object a running container uses is never
 * removed. Names alone never select an object.
 */
export async function discardApplicationLocalFailedStart(input: {
  /** The operation authority directory, which holds `operational-leases-v1`. */
  readonly authorityRoot: string;
  readonly operationId: string;
  readonly owner: string;
  readonly confirmRetained?: boolean;
  /** Act only on an activated start that never reached Ready (a start's recovery of an earlier failed or
   * interrupted start); any other recorded frontier is left untouched and reported as `skipped`. */
  readonly abandonedOnly?: boolean;
  readonly command?: ApplicationLocalPostgresDockerCommand;
}): Promise<ApplicationLocalFailedStartDiscardResult> {
  const command = input.command ?? applicationLocalPostgresDockerObservationCommand;
  try { await lstat(join(input.authorityRoot, 'operational-leases-v1', 'leases.sqlite3')); }
  catch { throw new Error(`LOCAL_DISCARD_NO_AUTHORITY: no Local operation record exists here. Run \`archimancy dev\` once (its refusal records the application), then ${applicationLocalFailedStartDiscardCommand}.`); }
  const identity = await findOperationIdentity(input.authorityRoot, input.operationId);
  // Decide from a claim-free read first. Taking the operation claim starts a new claim epoch, and a stopped
  // run reopens only from the epoch its stop recorded: a skip or a refusal must leave the claim untouched.
  const store = await openApplicationAtomicLeaseStore(join(input.authorityRoot, 'operational-leases-v1'));
  let preview: DiscardPlan;
  try { preview = await planDiscard(input, identity, command, key => store.readRecord(identity, key), async () => {}); }
  finally { store.close(); }
  if (preview.skipped) return preview.skipped;
  refuseUnconfirmed(preview, input.confirmRetained === true);
  let lease: Awaited<ReturnType<typeof acquireApplicationAlchemyOperationalLease>>;
  try {
    lease = await acquireApplicationAlchemyOperationalLease(input.authorityRoot, identity,
      { owner: input.owner, ttlMs: 120_000, acquireTimeoutMs: 1_000 });
  } catch (cause) {
    throw new Error('LOCAL_DISCARD_SESSION_ACTIVE: a running Local session holds this application\'s operation claim. Stop it (or wait 30 s after it exited) and retry.', { cause });
  }
  try {
    const assertCurrent = () => lease.assertCurrent();
    // The same decision again under the claim, from the record the preview read.
    const plan = await planDiscard(input, identity, command, key => lease.readRecord(key), assertCurrent);
    if (plan.revision !== preview.revision) throw new Error('LOCAL_DISCARD_RECORD_CHANGED: the Local operation changed while it was being discarded. Retry.');
    if (plan.skipped) return plan.skipped;
    refuseUnconfirmed(plan, input.confirmRetained === true);
    const { found, retained } = plan;
    // Containers first, so their volumes and networks become unattached. Each kind's objects are verified one
    // by one, then removed in batched Docker calls; a volume is verified only after the containers are gone.
    const removed: ApplicationLocalDiscardedObject[] = [];
    const running = found.filter(entry => entry.kind === 'container' && entry.running && !entry.owned);
    if (running.length) {
      throw new Error(`LOCAL_DISCARD_FOREIGN_CONTAINER_RUNNING: ${running.map(entry => entry.name).join(', ')} is running without this start's claim. Stop the session that runs it first.`);
    }
    for (const kind of ['container', 'network', 'volume'] as const) {
      const entries = found.filter(value => value.kind === kind);
      for (const entry of entries) await verifyExact(command, entry, identity.key, assertCurrent);
      await removeBatched(command, kind, entries, assertCurrent);
      for (const entry of entries) removed.push(Object.freeze({ kind, context: entry.context, name: entry.name, owned: entry.owned }));
    }
    return Object.freeze({ application: identity.application, retained, removed: Object.freeze(removed) });
  } finally {
    await lease.release();
  }
}

interface DiscardPlan {
  readonly revision: number;
  readonly skipped?: ApplicationLocalFailedStartDiscardResult;
  readonly found: readonly Found[];
  readonly retained: boolean;
}

/** What a discard of this operation would remove, and whether it is the start's own: read, never written. */
async function planDiscard(input: { readonly operationId: string; readonly abandonedOnly?: boolean },
  identity: ApplicationAlchemyOperationalIdentity, command: ApplicationLocalPostgresDockerCommand,
  readRecord: (key: string) => Promise<{ revision: number; value: unknown } | undefined>, assertCurrent: () => Promise<void>): Promise<DiscardPlan> {
  const record = await readRecord(operationRecordKey);
  const state = object(record?.value);
  const selection = object(state?.selection);
  if (!record || !state || state.operationId !== input.operationId || selection?.application !== identity.application) {
    throw new Error('LOCAL_DISCARD_RECORD_INVALID');
  }
  if (input.abandonedOnly && !abandonedStart(state)) {
    return { revision: record.revision, found: [], retained: reachedReady(state), skipped: Object.freeze({ application: identity.application,
      retained: reachedReady(state), removed: Object.freeze([]), skipped: true as const }) };
  }
  const nonce = object((await readRecord(nativeExecutionKey))?.value)?.volumeClaimToken;
  const physical = (entries: unknown) => list(entries).map(entry => {
    const value = object(entry.physical);
    return { implementationId: text(entry.implementationId), physical: { dockerContext: text(value?.dockerContext),
      containerName: text(value?.containerName), volumeName: text(value?.volumeName) } };
  });
  const postgres = physical(selection.members), eventLogs = physical(selection.managedEventLogs);
  const objectStores = physical(selection.managedObjectStores);
  const actorRuntimes = list(selection.managedActorRuntimes).map(entry => {
    const allocation = object(entry.allocation);
    return { implementationId: text(entry.implementationId), physical: { dockerContext: text(allocation?.context),
      containerName: text(allocation?.containerName), volumeName: text(allocation?.volumeName) } };
  });
  const workflows = list(selection.managedWorkflows).map(entry => {
    const allocation = object(entry.allocation);
    return { implementationId: text(entry.implementationId), allocation: { context: text(allocation?.context),
      databaseVolumeName: text(allocation?.databaseVolumeName), networkName: text(allocation?.networkName),
      databaseContainerName: text(allocation?.databaseContainerName), liteContainerName: text(allocation?.liteContainerName) } };
  });
  const oryService = (value: Record<string, unknown> | undefined) => ({ containerName: text(value?.containerName), volumeName: text(value?.volumeName) });
  const identities = list(selection.managedIdentities).map(entry => {
    const allocation = object(entry.allocation), hydra = object(allocation?.hydra);
    return { implementationId: text(entry.implementationId), allocation: { context: text(allocation?.context),
      kratos: oryService(object(allocation?.kratos)), ...(hydra ? { hydra: oryService(hydra) } : {}) } };
  });
  const claims = typeof nonce === 'string'
    ? applicationLocalOwnedDockerClaims({ nonce, postgres, eventLogs, objectStores, actorRuntimes, workflows, identities }) : undefined;
  const contexts = [...new Set([...postgres, ...eventLogs, ...objectStores, ...actorRuntimes].map(entry => entry.physical.dockerContext)
    .concat(workflows.map(entry => entry.allocation.context), identities.map(entry => entry.allocation.context)))].sort();
  const found: Found[] = [];
  for (const context of contexts) {
    for (const kind of ['container', 'volume', 'network'] as const) {
      const owned = claims?.[`${kind}s`] ?? [];
      for (const entry of await observe(command, context, kind, identity.key, assertCurrent)) {
        const claim = owned.find(value => value.context === context && value.name === entry.name);
        found.push({ ...entry, kind, context, owned: Boolean(claim && entry.claim === claim.token) });
      }
    }
  }
  return { revision: record.revision, found, retained: reachedReady(state) };
}

/** Ready data, and objects no recorded start claims, are removed only when the caller confirms it. */
function refuseUnconfirmed({ found, retained }: DiscardPlan, confirmRetained: boolean): void {
  const unproven = found.filter(entry => !entry.owned);
  if ((retained || unproven.length) && !confirmRetained) {
    const names = (retained ? found : unproven).map(entry => `${entry.kind} ${entry.name}`).join(', ') || 'none';
    throw new Error(`${retained ? 'LOCAL_DISCARD_RETAINED_REFUSED: this Local operation reached Ready, so its data is retained'
      : 'LOCAL_DISCARD_UNCLAIMED_REFUSED: these objects carry this application\'s stack label but no claim from its recorded start, so they may hold data from a run that reached Ready'}`
      + ` (${names}). To remove them anyway, run ${applicationLocalFailedStartDiscardCommand} ${applicationLocalRetainedDiscardFlag}.`);
  }
}

async function findOperationIdentity(root: string, operationId: string): Promise<ApplicationAlchemyOperationalIdentity> {
  const store = await openApplicationAtomicLeaseStore(join(root, 'operational-leases-v1'));
  try {
    for (const deployment of await store.listDeployments()) {
      const application = object(object((await store.readRecord(deployment, operationRecordKey))?.value)?.selection)?.application;
      if (typeof application !== 'string') continue;
      const identity = applicationAlchemyOperationalIdentity({ application, name: operationId });
      if (identity.key === deployment.key && identity.digest === deployment.digest) return identity;
    }
  } finally { store.close(); }
  throw new Error(`LOCAL_DISCARD_NO_AUTHORITY: no Local operation ${operationId} is recorded here.`);
}

async function inspect(command: ApplicationLocalPostgresDockerCommand, context: string, kind: Kind, reference: string) {
  const value = object(JSON.parse(await command(context, [kind, 'inspect', '--format', '{{json .}}', reference])));
  if (!value) throw new Error('LOCAL_DISCARD_PHYSICAL_RESPONSE_INVALID');
  const labels = object(kind === 'container' ? object(value.Config)?.Labels : value.Labels) ?? {};
  const name = String(value.Name ?? '').replace(/^\//u, '');
  const id = kind === 'volume' ? name : String(value.Id ?? '');
  return { id, name, labels, running: kind === 'container' && object(value.State)?.Running === true };
}

async function observe(command: ApplicationLocalPostgresDockerCommand, context: string, kind: Kind, stack: string,
  assertCurrent: () => Promise<void>): Promise<readonly Omit<Found, 'kind' | 'context' | 'owned'>[]> {
  await assertCurrent();
  const args = kind === 'container' ? ['container', 'ls', '--all', '--no-trunc'] : [kind, 'ls'];
  const references = (await command(context, [...args, '--filter', `label=${stackLabel}=${stack}`,
    '--format', kind === 'volume' ? '{{.Name}}' : '{{.ID}}'])).split('\n').map(value => value.trim()).filter(Boolean);
  const found = [];
  for (const reference of references) {
    const actual = await inspect(command, context, kind, reference);
    // The daemon's filter is rechecked against the inspected labels.
    if (actual.labels[stackLabel] !== stack) continue;
    const claim = actual.labels[claimLabels[kind]];
    found.push({ id: actual.id, name: actual.name, running: actual.running, claim: typeof claim === 'string' ? claim : undefined });
  }
  await assertCurrent();
  return found;
}

/** Docker takes many ids per `rm`; this bounds each command line. */
const removeChunkSize = 50;

/** Re-reads one object and checks that it is still the one observed as this start's own. */
async function verifyExact(command: ApplicationLocalPostgresDockerCommand, entry: Found, stack: string,
  assertCurrent: () => Promise<void>): Promise<void> {
  await assertCurrent();
  // Re-read the exact object: same identity, stack and claim as observed.
  const actual = await inspect(command, entry.context, entry.kind, entry.id);
  const claim = actual.labels[claimLabels[entry.kind]];
  if (actual.id !== entry.id || actual.labels[stackLabel] !== stack || (typeof claim === 'string' ? claim : undefined) !== entry.claim) {
    throw new Error(`LOCAL_DISCARD_OBJECT_CHANGED: ${entry.kind} ${entry.name} changed while it was being discarded.`);
  }
  if (entry.kind === 'volume') {
    const users = (await command(entry.context, ['container', 'ls', '--all', '--no-trunc', '--filter', `volume=${entry.name}`, '--format', '{{.ID}}'])).trim();
    if (users) throw new Error(`LOCAL_DISCARD_VOLUME_IN_USE: volume ${entry.name} is still used by a container.`);
  }
  await assertCurrent();
}

function removeArgs(kind: Kind, ids: readonly string[]): readonly string[] {
  return kind === 'container' ? ['container', 'rm', '--force', ...ids] : [kind, 'rm', ...ids];
}

/**
 * Removes verified objects of one kind: one `rm` per context and chunk. If a
 * batch fails, some of it may already be gone, so each object of that chunk is
 * removed alone; an object already absent counts as removed, and any other
 * failure names the object.
 */
async function removeBatched(command: ApplicationLocalPostgresDockerCommand, kind: Kind, entries: readonly Found[],
  assertCurrent: () => Promise<void>): Promise<void> {
  const byContext = new Map<string, Found[]>();
  for (const entry of entries) byContext.set(entry.context, [...(byContext.get(entry.context) ?? []), entry]);
  for (const [context, group] of byContext) {
    for (let start = 0; start < group.length; start += removeChunkSize) {
      const chunk = group.slice(start, start + removeChunkSize);
      await assertCurrent();
      try {
        await command(context, removeArgs(kind, chunk.map(entry => entry.id)));
      } catch {
        for (const entry of chunk) await removeOne(command, entry, assertCurrent);
      }
      await assertCurrent();
    }
  }
}

async function removeOne(command: ApplicationLocalPostgresDockerCommand, entry: Found, assertCurrent: () => Promise<void>): Promise<void> {
  await assertCurrent();
  try {
    await command(entry.context, removeArgs(entry.kind, [entry.id]));
  } catch (cause) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    if (/no such (container|volume|network)/iu.test(detail)) return;
    throw new Error(`LOCAL_DISCARD_REMOVE_FAILED: ${entry.kind} ${entry.name} could not be removed: ${detail}`, { cause });
  }
  await assertCurrent();
}
