import { createHash } from 'node:crypto';
import { applicationArtifactReferenceIdentity, applicationArtifactStateKeep, successfulApplicationArtifactState, type ApplicationArtifactKeepSourceFence, type ApplicationAlchemyArtifactKeepManifest } from './artifact-keep-set.js';
import { observeApplicationParentSyncSection } from './application-parent-runtime-observation.js';
import { STATE_STORE_VERSION } from 'alchemy/State/HttpStateApi';
import { type PersistedState, State, type StateService, StateStoreError } from 'alchemy/State/State';
import { encodeState, reviveState } from 'alchemy/State/StateEncoding';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import type { ApplicationAlchemyBorrowedOperationalLease } from './operational-lease.js';
import { persistedState } from './state.js';
import { assertCredentialSafeState } from './state-credential-guard.js';

const namespace = 'alchemy-state/v1';

/** @internal An Alchemy state authority scoped to one operational deployment lease. */
export function applicationAlchemyOperationalState(lease: ApplicationAlchemyBorrowedOperationalLease): Layer.Layer<State, never, never> {
  return Layer.succeed(State, Effect.succeed(applicationAlchemyOperationalStateService(lease)));
}

export function applicationAlchemyOperationalStateService(lease: ApplicationAlchemyBorrowedOperationalLease): StateService {
  const stack = lease.identity.key;
  const prefix = `${JSON.stringify([namespace, stack]).slice(0, -1)},`;
  const effect = <T>(run: () => Promise<T>) => Effect.tryPromise({
    try: run,
    catch: cause => new StateStoreError({ message: cause instanceof Error ? cause.message : 'Operational state operation failed.' }),
  });
  const assertStack = (requested: string) => {
    if (requested !== stack) throw new Error('Operational state cannot access another deployment stack.');
  };
  const key = (request: { stack: string; stage: string }, kind: 'resource' | 'output', fqn = '') => {
    assertStack(request.stack);
    if (!request.stage) throw new Error('Operational state stage is required.');
    return JSON.stringify([namespace, stack, request.stage, kind, fqn]);
  };
  const keys = async () => (await lease.listRecordKeys(prefix)).map(text => {
    const parts: unknown = JSON.parse(text);
    if (!Array.isArray(parts) || parts.length !== 5 || parts[0] !== namespace || parts[1] !== stack
      || parts.some(part => typeof part !== 'string') || !parts[2]
      || (parts[3] !== 'resource' && parts[3] !== 'output')) throw new Error('Invalid operational state key.');
    return { text, stage: String(parts[2]), kind: String(parts[3]), fqn: String(parts[4]) };
  });
  const read = async (recordKey: string) => {
    const record = await lease.readRecord(recordKey);
    if (!record || record.value === null) return undefined;
    if (typeof record.value !== 'object' || Array.isArray(record.value)) throw new Error('Invalid operational state envelope.');
    const envelope = observeApplicationParentSyncSection('state-decode', () => JSON.parse(JSON.stringify(record.value), reviveState));
    return envelope.value;
  };
  const write = async (recordKey: string, value: unknown, resource?: PersistedState) => {
    const current = await lease.readRecord(recordKey);
    let next = value;
    if (resource) {
      let previous = operationalArtifactHistory(current?.value);
      if (!previous.length && current?.value && typeof current.value === 'object' && !Array.isArray(current.value)) {
        const old: unknown = Object.getOwnPropertyDescriptor(current.value, 'value')?.value;
        const decoded: unknown = old === undefined ? undefined : JSON.parse(JSON.stringify(old), reviveState);
        if (successfulApplicationArtifactState(decoded)) {
          if (applicationArtifactStateKeep(decoded).fqn !== resource.fqn) throw new Error('OPERATIONAL_ARTIFACT_KEEP_HISTORY_INVALID');
          previous = [decoded];
        }
      }
      let history = previous.map(member => encodeState(member));
      if (successfulApplicationArtifactState(resource)) {
        const encoded = encodeState(resource);
        const identity = applicationArtifactReferenceIdentity(resource);
        if (!previous.length || applicationArtifactReferenceIdentity(previous[0]) !== identity) {
          history = [encoded, ...previous.map(member => encodeState(member))].slice(0, 2);
        }
      }
      // Same resource record, same expected revision and original lease: current
      // output plus its two successful versions commit atomically. No registry,
      // extra operational key, provider work or new lease is introduced.
      next = { value: encodeState(resource), artifactKeepHistory: history };
    }
    await lease.commitRecord({ key: recordKey, expectedRevision: current?.revision ?? 0, value: next });
  };
  const service: StateService = {
    id: 'archimancy-operational',
    getVersion: () => Effect.succeed(STATE_STORE_VERSION),
    listStacks: () => effect(async () => (await keys()).length ? [stack] : []),
    listStages: requested => effect(async () => {
      assertStack(requested);
      return [...new Set((await keys()).map(entry => entry.stage))].sort();
    }),
    get: request => effect(async () => {
      const value = await read(key(request, 'resource', request.fqn));
      return value === undefined ? undefined : persistedState(value);
    }),
    set: request => effect(async () => {
      observeApplicationParentSyncSection('state-credential-check', () => assertCredentialSafeState(request.value));
      const encoded = observeApplicationParentSyncSection('state-encode', () => encodeState(request.value));
      const captured = persistedState(JSON.parse(JSON.stringify(encoded), reviveState));
      if (captured.fqn !== request.fqn) throw new Error('Operational state identity does not match its key.');
      await write(key(request, 'resource', request.fqn), { value: encoded }, captured);
      return request.value;
    }),
    delete: request => effect(() => write(key(request, 'resource', request.fqn), null)),
    deleteStack: request => effect(async () => {
      assertStack(request.stack);
      for (const entry of await keys()) {
        if (request.stage === undefined || entry.stage === request.stage) await write(entry.text, null);
      }
      await lease.assertCurrent();
    }),
    list: request => effect(async () => {
      assertStack(request.stack);
      return (await keys()).filter(entry => entry.stage === request.stage && entry.kind === 'resource').map(entry => entry.fqn).sort();
    }),
    getOutput: request => effect(() => read(key(request, 'output'))),
    setOutput: request => effect(async () => {
      observeApplicationParentSyncSection('state-credential-check', () => assertCredentialSafeState(request.value));
      await write(key(request, 'output'), { value: observeApplicationParentSyncSection('state-encode', () => encodeState(request.value)) });
      return request.value;
    }),
    getReplacedResources: request => Effect.gen(function* () {
      const fqns = yield* service.list(request);
      const values = yield* Effect.all(fqns.map(fqn => service.get({ ...request, fqn })));
      return values.filter((value): value is Extract<PersistedState, { status: 'replaced' }> => value?.kind !== 'action' && value?.status === 'replaced');
    }),
  };
  return service;
}


/** Preserve at most two previously issued successful states inside the existing
 * atomic record. Unknown legacy envelopes have no invented last-good history. */
function operationalArtifactHistory(value: unknown): readonly unknown[] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return [];
  const history: unknown = Object.getOwnPropertyDescriptor(value, 'artifactKeepHistory')?.value;
  if (history === undefined) return [];
  if (!Array.isArray(history) || history.length > 2) throw new Error('OPERATIONAL_ARTIFACT_KEEP_HISTORY_INVALID');
  return history.map(member => {
    const decoded: unknown = JSON.parse(JSON.stringify(member), reviveState);
    if (!successfulApplicationArtifactState(decoded)) throw new Error('OPERATIONAL_ARTIFACT_KEEP_HISTORY_INVALID');
    return decoded;
  });
}

export interface ApplicationAlchemyOperationalArtifactKeepSet {
  readonly manifest: ApplicationAlchemyArtifactKeepManifest;
}
const operationalKeepSets = new WeakMap<ApplicationAlchemyOperationalArtifactKeepSet, () => Promise<void>>();
export async function assertApplicationAlchemyOperationalArtifactKeepSetCurrent(value: ApplicationAlchemyOperationalArtifactKeepSet): Promise<void> {
  const current = operationalKeepSets.get(value);
  if (!current) throw new Error('APPLICATION_ARTIFACT_KEEP_SET_UNISSUED');
  await current();
}

/** Owner-only projection using the ORIGINAL borrowed operational lease. Invoke
 * from its existing deployment lifetime, not from a public admission DTO or a
 * newly acquired substitute lease. No raw journal/body or live capability is
 * exported. Exact revisions and lease currentness fence the issued snapshot. */
export async function inspectApplicationAlchemyOperationalArtifactKeepSet(
  lease: ApplicationAlchemyBorrowedOperationalLease,
  input: { readonly stage: string; readonly resourceFqns: readonly string[] },
): Promise<ApplicationAlchemyOperationalArtifactKeepSet> {
  const stage = input.stage, fqns = Object.freeze([...input.resourceFqns]), stack = lease.identity.key, epoch = lease.epoch;
  const fail = () => new Error('OPERATIONAL_ARTIFACT_KEEP_SET_UNAVAILABLE');
  if (typeof stage !== 'string' || !stage || stage.length > 4096 || /[\0\r\n]/u.test(stage)
    || fqns.length > 4096 || new Set(fqns).size !== fqns.length
    || fqns.some(fqn => typeof fqn !== 'string' || !fqn || fqn.length > 32768 || /[\0\r\n]/u.test(fqn))) throw fail();
  await lease.assertCurrent();
  const selected = new Map<string, Readonly<{ revision: number; wire: string }> | undefined>();
  const resources: ApplicationAlchemyArtifactKeepManifest['resources'][number][] = [], missing: string[] = [];
  let total = 0;
  for (const fqn of fqns) {
    const key = JSON.stringify([namespace, stack, stage, 'resource', fqn]);
    const record = await lease.readRecord(key);
    if (!record || record.value === null) { selected.set(key, record ? { revision: record.revision, wire: 'null' } : undefined); missing.push(fqn); continue; }
    const wire = JSON.stringify(record.value); total += Buffer.byteLength(wire);
    if (Buffer.byteLength(wire) > 4 * 1024 * 1024 || total > 32 * 1024 * 1024) throw fail();
    selected.set(key, Object.freeze({ revision: record.revision, wire }));
    const envelope: unknown = JSON.parse(wire, reviveState);
    if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) throw fail();
    const current: unknown = Object.getOwnPropertyDescriptor(envelope, 'value')?.value;
    const versions = [current, ...operationalArtifactHistory(envelope)];
    for (const [index, value] of versions.entries()) {
      const state = applicationArtifactStateKeep(value);
      if (state.fqn !== fqn) throw fail();
      resources.push(Object.freeze({ fqn, version: index === 0 ? 'current' : index === 1 ? 'last-successful' : 'previous-successful', state }));
    }
  }
  const current = async () => {
    await lease.assertCurrent();
    if (lease.identity.key !== stack || lease.epoch !== epoch) throw fail();
    for (const [key, expected] of selected) {
      const actual = await lease.readRecord(key);
      if (expected ? !actual || actual.revision !== expected.revision || JSON.stringify(actual.value) !== expected.wire : actual !== undefined) throw fail();
    }
    await lease.assertCurrent();
  };
  await current();
  const scope = Object.freeze({ stack, stage });
  const snapshotDigest = 'sha256:' + createHash('sha256').update(JSON.stringify({ scope, epoch,
    members: [...selected].map(([key, value]) => [key, value ? [value.revision, createHash('sha256').update(value.wire).digest('hex')] : null]) })).digest('hex');
  const sourceFence: ApplicationArtifactKeepSourceFence = Object.freeze({ kind: 'owner-operational-journal', epoch,
    records: Object.freeze([...selected].map(([key, value]) => Object.freeze({ key, revision: value?.revision ?? null,
      sha256: value ? createHash('sha256').update(value.wire).digest('hex') : null }))), ownerReadbackRequired: true });
  const result: ApplicationAlchemyOperationalArtifactKeepSet = Object.freeze({ manifest: Object.freeze({
    schema: 'archimancy.alchemyArtifactKeepSet/v1alpha1', scope, snapshotDigest, stateStorage: 'operational-journal', sourceFence,
    resources: Object.freeze(resources), missingCurrentResources: Object.freeze(missing),
    coverage: 'explicit-resource-keys-only', deletionAuthority: false, liveUseCovered: false, legacyArtifactsCovered: false,
  }) });
  operationalKeepSets.set(result, current); return result;
}
