import { applicationLocalFixedCapacityBacking, localNatsJetStreamImage, localSeaweedFsImage, localHatchetLiteImage, localHatchetPostgresImage, digestApplicationDeploymentValue, type ApplicationLocalHatchetAllocation } from '@archimancy/deployment-contract';
import { expect, test } from 'vitest';
import { createLocalNativeOperationAuthority, type LocalNativeCredentialSource,
  type LocalNativeFreshExecutionMaterialization, type LocalNativeFreshObservation, type LocalNativeOperationClaim, type LocalNativeOperationState,
  type LocalNativeSelectionIdentity, proposeLocalNativeV071Mapping } from '../src/local-native-operation-authority.js';

const generated: LocalNativeCredentialSource = { source: 'generated' };
const environment = (reference: string): LocalNativeCredentialSource => ({ source: 'environment', reference });

function fixture() {
  const values = new Map<string, LocalNativeOperationState>();
  const store = { async read(id: string) { return values.get(id); }, async compareAndSet(expected: number | undefined, next: LocalNativeOperationState) {
    const current = values.get(next.operationId); if (current?.revision !== expected) return false; if (!current && expected !== undefined) return false; values.set(next.operationId, next); return true;
  } };
  const digest = `sha256:${'a'.repeat(64)}`;
  const physical = (name: string) => ({ image: `registry.example/postgres@${digest}`, dockerContext: 'local',
    containerName: name, volumeName: `${name}-data`, loopbackPort: name === 'pg-a' ? 5433 : 5434,
    artifactRoot: `/private/tmp/${name}` });
  const selection: LocalNativeSelectionIdentity = { application: 'example', profile: 'local', selectedPlanDigest: digest,
    applicationPlanDigest: digest, physicalResourceIds: ['pg-a.data', 'pg-a.container', 'pg-b.data', 'pg-b.container'],
    requirementsDigest: digest, cohortDigest: digest,
    freshObservation: { genericSupervisorRecordPaths: ['/private/tmp/example-supervisor-state.json'] }, members: [
      { graphNodeId: 'database:a', bindingId: 'binding:a', implementationId: 'pg-a',
        configurationDigest: digest, physicalDeclarationDigest: digest, physical: physical('pg-a'),
        administratorCredentialSource: generated, runtimeCredentialSource: generated },
      { graphNodeId: 'database:alias', bindingId: 'binding:alias', implementationId: 'pg-a',
        configurationDigest: digest, physicalDeclarationDigest: digest, physical: physical('pg-a'),
        administratorCredentialSource: generated, runtimeCredentialSource: generated },
      { graphNodeId: 'database:b', bindingId: 'binding:b', implementationId: 'pg-b',
        configurationDigest: digest, physicalDeclarationDigest: digest, physical: physical('pg-b'),
        administratorCredentialSource: environment('PG_ADMIN_B'),
        runtimeCredentialSource: environment('PG_RUNTIME_B') },
    ] };
  const issuer = { async issue(id: string) { return id === 'operation-1' ? { operationId: id, selection,
    migration: proposeLocalNativeV071Mapping({ environment: 'fresh' }) } : undefined; } };
  return { values, store, issuer, selection, authority: createLocalNativeOperationAuthority(store, issuer) };
}

const completeObservation = (selection: LocalNativeSelectionIdentity): LocalNativeFreshObservation => ({
  apiVersion: 'archimancy.localNativeFreshObservation/v1alpha1',
  observedAt: '2026-10-02T12:00:00.000Z',
  checks: ['artifact-roots', 'containers', 'generic-supervisor-records',
    'host-ports', 'retained-volumes'],
  implementations: [...new Set(selection.members.map(member => member.implementationId))],
  genericSupervisorRecordPaths: selection.freshObservation.genericSupervisorRecordPaths,
  daemonContexts: [...new Set(selection.members.map(member => member.physical.dockerContext))]
    .map(context => ({ context, daemonId: `daemon:${context}` })),
  collisions: [],
});

function freshFixture(input: {
  readonly observation?: (selection: LocalNativeSelectionIdentity) => LocalNativeFreshObservation;
  readonly selection?: LocalNativeSelectionIdentity;
  readonly claimUnavailable?: boolean;
  readonly casConflict?: boolean;
  readonly crashAfterCommit?: boolean;
  readonly foreignRecord?: boolean;
  readonly selectionChangesAfterObservation?: boolean;
  readonly beforeClaim?: () => void;
} = {}) {
  const base = fixture();
  const selected = input.selection ?? base.selection;
  let issueCount = 0;
  let observations = 0;
  const trace: string[] = [];
  let locked = false;
  const store = { ...base.store,
    async withClaim<T>(operationId: string, run: (claim: LocalNativeOperationClaim) => Promise<T>): Promise<T> {
      if (input.claimUnavailable || locked) throw new Error('LOCAL_NATIVE_OPERATION_CLAIM_UNAVAILABLE');
      input.beforeClaim?.();
      locked = true;
      trace.push('claim');
      let current = true;
      try {
        return await run({ epoch: 7,
          async assertCurrent() { if (!current) throw new Error('LOCAL_NATIVE_OPERATION_CLAIM_LOST'); },
          async assertNoOtherRecords() {
            if (input.foreignRecord) throw new Error('LOCAL_NATIVE_OPERATION_EXISTING_DEPLOYMENT_STATE');
          },
          async read() { return base.values.get(operationId); },
          async compareAndSet(expectedRevision, next) {
            if (input.casConflict || base.values.get(operationId)?.revision !== expectedRevision) return false;
            base.values.set(operationId, next);
            if (input.crashAfterCommit) {
              current = false;
              throw new Error('SIMULATED_POST_COMMIT_CRASH');
            }
            return true;
          },
        });
      } finally { trace.push('release'); locked = false; }
    },
  };
  const observer = { async observe({ selection }: { readonly selection: LocalNativeSelectionIdentity }) {
    trace.push('observe'); observations++;
    return (input.observation ?? completeObservation)(selection);
  } };
  const issuer = { async issue(operationId: string) {
    trace.push(locked ? 'select-claimed' : 'select-unclaimed');
    const issued = operationId === 'operation-1' ? { operationId, selection: selected,
      migration: proposeLocalNativeV071Mapping({ environment: 'fresh' }) } : undefined;
    issueCount += 1;
    return input.selectionChangesAfterObservation && observations > 0 && issued
      ? { ...issued, selection: { ...issued.selection, profile: 'changed-during-observation' } }
      : issued;
  } };
  return { ...base, store, observer, trace, issueCount: () => issueCount,
    authority: createLocalNativeOperationAuthority(store, issuer, observer) };
}

function daemonAliasedSelection(input: { readonly collideContainer?: boolean; readonly collideVolume?: boolean } = {}) {
  const { selection } = fixture();
  const [first, _alias, second] = selection.members;
  if (!first || !second) throw new Error('Fixture requires two distinct implementations.');
  return { ...selection,
    members: [first, { ...second, physical: { ...second.physical,
      dockerContext: 'local-alias',
      containerName: input.collideContainer ? first.physical.containerName : second.physical.containerName,
      volumeName: input.collideVolume ? first.physical.volumeName : second.physical.volumeName,
    } }],
  } satisfies LocalNativeSelectionIdentity;
}

test('persists only an API-issued blocked operation and exposes no active borrowed epoch', async () => {
  const { authority } = fixture();
  const record = await authority.admit('operation-1');
  expect(record).toMatchObject({ revision: 1, migration: { code: 'FRESH_ENVIRONMENT_NOT_MIGRATION_PROOF' } });
  expect(await authority.admit('operation-1')).toBe(record);
  expect(record.selection.members.map(member => member.implementationId)).toEqual(['pg-a', 'pg-a', 'pg-b']);
  expect(record.selection.members[0]?.administratorCredentialSource).toEqual({ source: 'generated' });
  expect(record.selection.members[0]?.runtimeCredentialSource).toEqual({ source: 'generated' });
  expect(() => authority.borrowedEpoch(record)).toThrow('EPOCH_UNAVAILABLE');
});

test('rejects untrusted/changed selection, CAS races, stale borrowed guards, and all unsupported v071 source shapes', async () => {
  const { values, authority } = fixture();
  await expect(authority.admit('foreign')).rejects.toThrow('SELECTION_UNTRUSTED');
  const record = await authority.admit('operation-1');
  values.set('operation-1', { ...record, revision: 2, epoch: 1, pending: { id: 'unknown', epoch: 1 } }); await expect(authority.admit('operation-1')).rejects.toThrow('FRONTIER_UNRESOLVED');
  expect(proposeLocalNativeV071Mapping({ environment: 'retained' })).toMatchObject({ code: 'V071_SOURCE_RECEIPT_MISSING' });
  expect(proposeLocalNativeV071Mapping({ environment: 'retained', releasedSource: { ambiguous: true } })).toMatchObject({ code: 'V071_SOURCE_IDENTITY_AMBIGUOUS' });
  expect(proposeLocalNativeV071Mapping({ environment: 'retained', releasedSource: { receiptDigest: 'sha256:x', physicalIdentityDigest: 'sha256:y' } })).toMatchObject({ code: 'V071_SOURCE_CODEC_UNAVAILABLE' });
});

test('changed authenticated cohort and migration cannot replay or overwrite the blocked record', async () => {
  const { values, store, issuer, selection, authority } = fixture();
  const admitted = await authority.admit('operation-1');
  const changed = createLocalNativeOperationAuthority(store, { issue: async id => ({
    operationId: id, selection: { ...selection, profile: 'substituted' },
    migration: proposeLocalNativeV071Mapping({ environment: 'fresh' }),
  }) });
  // The refusal names the part that moved, not only that something did.
  await expect(changed.admit('operation-1')).rejects.toThrow('LOCAL_NATIVE_OPERATION_SELECTION_CHANGED: profile, not stopped');
  const changedMigration = createLocalNativeOperationAuthority(store, { issue: async id => ({
    operationId: id, selection, migration: proposeLocalNativeV071Mapping({ environment: 'retained' }),
  }) });
  await expect(changedMigration.admit('operation-1')).rejects.toThrow('MIGRATION_CHANGED');
  expect(values.get('operation-1')).toBe(admitted);
  expect(issuer).toBeDefined();
});

test('rejects missing siblings, conflicting aliases and untrusted migration before a store write', async () => {
  const { values, store, selection } = fixture();
  const [first, alias, second] = selection.members;
  if (!first || !alias || !second) throw new Error('Fixture requires two siblings and an alias.');
  const changed = (members: typeof selection.members, code: string) =>
    expect(createLocalNativeOperationAuthority(store, { issue: async operationId => ({
      operationId, selection: { ...selection, members }, migration: proposeLocalNativeV071Mapping({ environment: 'fresh' }),
    }) }).admit('operation-1')).rejects.toThrow(code);
  await changed([], 'SELECTION_INVALID');
  await changed([{ ...first, runtimeCredentialSource: { source: 'environment', reference: '' } }], 'CREDENTIAL_SOURCE_INVALID');
  await changed([{ ...first, administratorCredentialSource: { source: 'environment', reference: 'SHARED' },
    runtimeCredentialSource: { source: 'environment', reference: 'SHARED' } }], 'COHORT_INVALID');
  await changed([{ ...first }, { ...alias, configurationDigest: `sha256:${'b'.repeat(64)}` }], 'ALIAS_MISMATCH');
  await changed([{ ...first }, { ...second, physical: {
    ...second.physical, containerName: 'pg-a',
  } }], 'PHYSICAL_CLAIM_COLLISION');
  await changed([{ ...first }, { ...second, physical: {
    ...second.physical, dockerContext: 'alias-context', artifactRoot: first.physical.artifactRoot,
  } }], 'PHYSICAL_CLAIM_COLLISION');
  await changed([{ ...first }, { ...second, physical: {
    ...second.physical, dockerContext: 'alias-context', loopbackPort: first.physical.loopbackPort,
  } }], 'PHYSICAL_CLAIM_COLLISION');
  await expect(createLocalNativeOperationAuthority(store, { issue: async operationId => ({ operationId,
    selection: { ...selection, freshObservation: { genericSupervisorRecordPaths: [] } },
    migration: proposeLocalNativeV071Mapping({ environment: 'fresh' }),
  }) }).admit('operation-1')).rejects.toThrow('SELECTION_INVALID');
  await expect(createLocalNativeOperationAuthority(store, { issue: async operationId => ({ operationId,
    // typecast: deliberately malformed runtime migration exercises the untrusted issuer boundary.
    selection, migration: { state: 'target-activated', code: 'FRESH_ENVIRONMENT_NOT_MIGRATION_PROOF' } as never,
  }) }).admit('operation-1')).rejects.toThrow('MIGRATION_UNTRUSTED');
  expect(values.size).toBe(0);
});

test('rejects a selected Alchemy inventory that omits or invents a native resource before CAS', async () => {
  const { values, store, selection } = fixture();
  for (const physicalResourceIds of [
    ['pg-a.data', 'pg-a.container', 'pg-b.data'],
    [...selection.physicalResourceIds, 'unaccounted.process'],
  ]) {
    const authority = createLocalNativeOperationAuthority(store, {
      issue: async operationId => ({ operationId,
        selection: { ...selection, physicalResourceIds },
        migration: proposeLocalNativeV071Mapping({ environment: 'fresh' }),
      }),
    });
    await expect(authority.admit('operation-1')).rejects.toThrow('PHYSICAL_PLAN_INCOMPLETE');
    expect(values.size).toBe(0);
  }
});

test('retains exact generated, mixed and explicit credential source identities across aliases and replay', async () => {
  const { selection, store } = fixture();
  const [first, alias, second] = selection.members;
  if (!first || !alias || !second) throw new Error('Fixture requires two siblings and an alias.');
  const mixed = { ...first, administratorCredentialSource: environment('PG_ADMIN_A') };
  const mixedAlias = { ...alias, administratorCredentialSource: environment('PG_ADMIN_A') };
  const selected = { ...selection, members: [mixed, mixedAlias, second] };
  const issuer = { issue: async (operationId: string) => ({ operationId, selection: selected,
    migration: proposeLocalNativeV071Mapping({ environment: 'fresh' }) }) };
  const authority = createLocalNativeOperationAuthority(store, issuer);
  const admitted = await authority.admit('operation-1');
  expect(admitted.selection.members[0]?.administratorCredentialSource).toEqual({ source: 'environment', reference: 'PG_ADMIN_A' });
  expect(admitted.selection.members[0]?.runtimeCredentialSource).toEqual({ source: 'generated' });
  expect(admitted.selection.members[2]?.administratorCredentialSource).toEqual({ source: 'environment', reference: 'PG_ADMIN_B' });
  expect(admitted.selection.members[2]?.runtimeCredentialSource).toEqual({ source: 'environment', reference: 'PG_RUNTIME_B' });
  expect(await authority.admit('operation-1')).toBe(admitted);
  const changedSource = createLocalNativeOperationAuthority(store, { issue: async operationId => ({ operationId,
    selection: { ...selected, members: [{ ...mixed, administratorCredentialSource: generated }, mixedAlias, second] },
    migration: proposeLocalNativeV071Mapping({ environment: 'fresh' }),
  }) });
  await expect(changedSource.admit('operation-1')).rejects.toThrow('ALIAS_MISMATCH');
  const changedBothAliases = createLocalNativeOperationAuthority(store, { issue: async operationId => ({ operationId,
    selection: { ...selected, members: [first, alias, second] },
    migration: proposeLocalNativeV071Mapping({ environment: 'fresh' }),
  }) });
  await expect(changedBothAliases.admit('operation-1')).rejects.toThrow('SELECTION_CHANGED');
});

test('racing API admission loses CAS and an unknown post-effect frontier survives replay', async () => {
  const { store, issuer, values } = fixture();
  const racing = createLocalNativeOperationAuthority({ ...store,
    async compareAndSet() { return false; },
  }, issuer);
  await expect(racing.admit('operation-1')).rejects.toThrow('CAS_CONFLICT');
  expect(values.size).toBe(0);
  const authority = createLocalNativeOperationAuthority(store, issuer);
  const admitted = await authority.admit('operation-1');
  values.set('operation-1', { ...admitted, revision: 2, epoch: 7,
    pending: { id: 'native:pg-a:apply', epoch: 7 } });
  await expect(authority.admit('operation-1')).rejects.toThrow('FRONTIER_UNRESOLVED');
  expect(() => authority.borrowedEpoch(admitted)).toThrow('EPOCH_UNAVAILABLE');
  expect(values.get('operation-1')?.pending).toEqual({ id: 'native:pg-a:apply', epoch: 7 });
});

test('atomically records a complete fresh absence observation and initial pending frontier under one epoch', async () => {
  const { authority, values } = freshFixture();
  const active = await authority.activateFresh('operation-1');
  expect(active).toMatchObject({ revision: 2, epoch: 7,
    migration: { state: 'fresh-activated', observedAt: '2026-10-02T12:00:00.000Z' },
    pending: { epoch: 7 },
  });
  expect(active.migration.state === 'fresh-activated' && active.migration.observationDigest)
    .toMatch(/^sha256:[a-f0-9]{64}$/u);
  expect(active.pending?.id).toMatch(/^fresh-activation:[a-f0-9]{64}$/u);
  expect(values.get('operation-1')).toEqual(active);
  await expect(authority.admit('operation-1')).rejects.toThrow('FRONTIER_UNRESOLVED');
  await expect(authority.activateFresh('operation-1')).rejects.toThrow('FRONTIER_UNRESOLVED');
});

test('validates an existing fresh admission with the first claimed selection and retains the post-observation full selection', async () => {
  const fixture = freshFixture();
  const admitted = await fixture.authority.admit('operation-1');
  expect(fixture.issueCount()).toBe(1);
  fixture.trace.length = 0;
  await expect(fixture.authority.activateFresh('operation-1')).resolves.toMatchObject({revision:2,epoch:7});
  // Reverting the production optimization restores an extra unclaimed issue
  // and fails this ordering/count control. No validation callback is memoized.
  expect(fixture.trace).toEqual(['claim','select-claimed','observe','select-claimed','release']);
  expect(fixture.issueCount()).toBe(3);
  expect(admitted).toMatchObject({revision:1,migration:{state:'blocked'}});
});

test('keeps initial admission persistence outside the activation claim when no blocked record exists', async () => {
  const fixture = freshFixture();
  await fixture.authority.activateFresh('operation-1');
  expect(fixture.trace).toEqual(['select-unclaimed','claim','select-claimed','observe','select-claimed','release']);
  expect(fixture.issueCount()).toBe(3);
});

test('does not reuse persisted selection bytes or full migration as a currentness proof', async () => {
  for (const changed of ['selection','migration'] as const) {
    const fixture = freshFixture();
    const admitted = await fixture.authority.admit('operation-1');
    if (changed === 'selection') Object.assign(fixture.selection,{profile:'changed-before-start'});
    else {
      const migration = {...admitted.migration,untrustedExtra:true};
      fixture.values.set('operation-1',{...admitted,migration});
    }
    fixture.trace.length = 0;
    await expect(fixture.authority.activateFresh('operation-1')).rejects.toThrow(
      changed === 'selection' ? 'LOCAL_NATIVE_OPERATION_SELECTION_CHANGED' : 'LOCAL_NATIVE_OPERATION_MIGRATION_CHANGED');
    expect(fixture.trace).toEqual(['claim','select-claimed','release']);
    expect(fixture.values.get('operation-1')?.epoch).toBeUndefined();
  }
});

test('keeps the exact revision fence for an existing admission changed before claim acquisition', async () => {
  let change = () => {};
  const fixture = freshFixture({beforeClaim:()=>change()});
  const admitted = await fixture.authority.admit('operation-1');
  change = () => fixture.values.set('operation-1',{...admitted,revision:admitted.revision+1});
  fixture.trace.length = 0;
  await expect(fixture.authority.activateFresh('operation-1')).rejects.toThrow('LOCAL_NATIVE_OPERATION_FRESH_ADMISSION_CHANGED');
  expect(fixture.trace).toEqual(['claim','release']);
  expect(fixture.values.get('operation-1')?.epoch).toBeUndefined();
});

test('rechecks an existing admission after observation rather than lending its first claimed selection', async () => {
  const fixture = freshFixture({selectionChangesAfterObservation:true});
  await fixture.authority.admit('operation-1');
  fixture.trace.length = 0;
  await expect(fixture.authority.activateFresh('operation-1')).rejects.toThrow('LOCAL_NATIVE_OPERATION_SELECTION_CHANGED');
  expect(fixture.trace).toEqual(['claim','select-claimed','observe','select-claimed','release']);
  expect(fixture.values.get('operation-1')?.epoch).toBeUndefined();
});

test('accepts distinct physical claims when authored contexts resolve to the same Docker daemon', async () => {
  const selection = daemonAliasedSelection();
  const { authority } = freshFixture({ selection,
    observation: selected => ({ ...completeObservation(selected), daemonContexts: [
      { context: 'local', daemonId: 'daemon:shared' },
      { context: 'local-alias', daemonId: 'daemon:shared' },
    ] }),
  });
  await expect(authority.activateFresh('operation-1')).resolves.toMatchObject({
    revision: 2,
    migration: { state: 'fresh-activated' },
  });
});

test.each([
  ['container', daemonAliasedSelection({ collideContainer: true })],
  ['retained volume', daemonAliasedSelection({ collideVolume: true })],
])('rejects a %s claim collision after authored contexts resolve to the same Docker daemon', async (_kind, selection) => {
  const { authority, values } = freshFixture({ selection,
    observation: selected => ({ ...completeObservation(selected), daemonContexts: [
      { context: 'local', daemonId: 'daemon:shared' },
      { context: 'local-alias', daemonId: 'daemon:shared' },
    ] }),
  });
  await expect(authority.activateFresh('operation-1')).rejects
    .toThrow('LOCAL_NATIVE_OPERATION_FRESH_DAEMON_CLAIM_COLLISION');
  expect(values.get('operation-1')).toMatchObject({ revision: 1, migration: { state: 'blocked' } });
  expect(values.get('operation-1')?.epoch).toBeUndefined();
  expect(values.get('operation-1')?.pending).toBeUndefined();
});

test('does not reinterpret retained migration or a blocked-only store as fresh authority', async () => {
  const retained = fixture();
  const retainedAuthority = createLocalNativeOperationAuthority(retained.store, {
    issue: async operationId => ({ operationId, selection: retained.selection,
      migration: proposeLocalNativeV071Mapping({ environment: 'retained' }) }),
  }, { observe: async () => completeObservation(retained.selection) });
  await expect(retainedAuthority.activateFresh('operation-1')).rejects.toThrow('FRESH_ACTIVATION_INELIGIBLE');
  const blockedOnly = fixture();
  await expect(blockedOnly.authority.activateFresh('operation-1')).rejects.toThrow('FRESH_AUTHORITY_UNAVAILABLE');
});

test('rejects incomplete or colliding fresh observations without advancing the blocked record', async () => {
  for (const observation of [
    (selection: LocalNativeSelectionIdentity) => ({ ...completeObservation(selection),
      checks: ['containers'] as const }),
    (selection: LocalNativeSelectionIdentity) => ({ ...completeObservation(selection),
      implementations: ['pg-a'] }),
    (selection: LocalNativeSelectionIdentity) => ({ ...completeObservation(selection),
      daemonContexts: [] }),
    (selection: LocalNativeSelectionIdentity) => ({ ...completeObservation(selection),
      checks: [...completeObservation(selection).checks, 'alchemy-records'] as const }),
    (selection: LocalNativeSelectionIdentity) => ({ ...completeObservation(selection),
      genericSupervisorRecordPaths: ['/private/tmp/foreign-supervisor-state.json'] }),
    (selection: LocalNativeSelectionIdentity) => ({ ...completeObservation(selection),
      collisions: [{ kind: 'host-port' as const, identity: '127.0.0.1:5433' }] }),
  ]) {
    const { authority, values } = freshFixture({ observation });
    await expect(authority.activateFresh('operation-1')).rejects.toThrow(/FRESH_(?:OBSERVATION|DAEMON)/u);
    expect(values.get('operation-1')).toMatchObject({ revision: 1, migration: { state: 'blocked' } });
    expect(values.get('operation-1')?.epoch).toBeUndefined();
    expect(values.get('operation-1')?.pending).toBeUndefined();
  }
});

test('fails closed on competing claims, foreign state, and activation CAS loss', async () => {
  for (const input of [{ claimUnavailable: true }, { foreignRecord: true }, { casConflict: true },
    { selectionChangesAfterObservation: true }]) {
    const { authority, values } = freshFixture(input);
    await expect(authority.activateFresh('operation-1')).rejects.toThrow(/(?:CLAIM_UNAVAILABLE|EXISTING_DEPLOYMENT_STATE|CAS_CONFLICT|SELECTION_CHANGED)/u);
    expect(values.get('operation-1')).toMatchObject({ revision: 1, migration: { state: 'blocked' } });
  }
});

test('preserves a post-CAS crash as an unresolved pending frontier instead of reobserving or redispatching', async () => {
  const { authority, values } = freshFixture({ crashAfterCommit: true });
  await expect(authority.activateFresh('operation-1')).rejects.toThrow('SIMULATED_POST_COMMIT_CRASH');
  expect(values.get('operation-1')).toMatchObject({ revision: 2, epoch: 7,
    migration: { state: 'fresh-activated' }, pending: { epoch: 7 } });
  await expect(authority.activateFresh('operation-1')).rejects.toThrow('FRONTIER_UNRESOLVED');
});

// typecast: Closed malformed-selection variants preserve the fixture discriminator.
test.each(['getter', 'unknown', 'noncanonical'] as const)('refuses invalid managed S3 %s selection before store writes', async change => {
  const { values, store, selection } = fixture();
  const physical = { image: localSeaweedFsImage, dockerContext: 'local', containerName: 'neutral-s3',
    volumeName: 'neutral-s3-data', loopbackPort: 28333, artifactRoot: '/private/tmp/neutral-s3' };
  let getters = 0;
  const entry = { graphNodeId: 'objects:primary', bindingId: 'objects:binding', implementationId: 'objects-primary',
    configurationDigest: `sha256:${'a'.repeat(64)}`, physicalDeclarationDigest: `sha256:${'a'.repeat(64)}`, physical };
  if (change === 'getter') Object.defineProperty(entry, 'physical', { enumerable: true, get: () => { getters += 1; return physical; } });
  if (change === 'unknown') Object.assign(entry, { unselected: 'must-not-be-persisted' });
  if (change === 'noncanonical') physical.artifactRoot = '/private/tmp//neutral-s3';
  const selected = { ...selection, managedObjectStores: [entry], physicalResourceIds: [...selection.physicalResourceIds,
    'objects-primary.data', 'objects-primary.container', 'objects-primary.bucket-ready', 'runtime:neutral'],
    workloads: { digest: `sha256:${'a'.repeat(64)}`, physicalResourceIds: ['runtime:neutral'], processResourceIds: ['runtime:neutral'] } };
  const authority = createLocalNativeOperationAuthority(store, { async issue(operationId: string) {
    return { operationId, selection: selected, migration: proposeLocalNativeV071Mapping({ environment: 'fresh' }) };
  } });
  await expect(authority.admit('operation-1')).rejects.toThrow(/LOCAL_NATIVE_OPERATION_/u);
  expect(values.size).toBe(0);
  expect(getters).toBe(0);
});

function workflowSelection(): LocalNativeSelectionIdentity {
  const base = fixture().selection, digest = base.requirementsDigest;
  const allocation: ApplicationLocalHatchetAllocation = { implementationId: 'hatchet-owned', configurationDigest: digest,
    context: 'local', postgresImage: localHatchetPostgresImage, liteImage: localHatchetLiteImage,
    networkName: 'hatchet-network', databaseAlias: 'hatchet-db', databaseVolumeName: 'hatchet-data',
    databaseContainerName: 'hatchet-db', liteContainerName: 'hatchet-lite', databasePort: 25441, apiPort: 25442, grpcPort: 25443,
    artifactDirectory: '/private/tmp/hatchet-artifacts', artifactUid: 501, artifactGid: 20,
    tokenLifetimeSeconds: 7776000, operationalDatabase: { maxConnections: 400, poolMaxConnections: 50, queueMaxConnections: 50, ddlMaxConnections: 5 } };
  return { ...base, managedWorkflows: [{ graphNodeId: 'workflow-engine', bindingId: 'binding:workflow',
    implementationId: allocation.implementationId, configurationDigest: digest, physicalDeclarationDigest: digest, allocation }],
    physicalResourceIds: [...base.physicalResourceIds, ...['network', 'database-data', 'database-container', 'database-ready', 'container', 'ready'].map(suffix => `hatchet-owned.${suffix}`), 'runtime:hatchet-worker'],
    workloads: { digest, physicalResourceIds: ['runtime:hatchet-worker'], processResourceIds: ['runtime:hatchet-worker'], migrationResourceIds: [], consumerResourceIds: [] } };
}

function workflowObservation(selection: LocalNativeSelectionIdentity): LocalNativeFreshObservation {
  const base = completeObservation(selection), workflows = selection.managedWorkflows ?? [];
  return { ...base, checks: [...base.checks, 'networks'],
    implementations: [...base.implementations, ...workflows.map(entry => entry.implementationId)],
    daemonContexts: [...new Set([...selection.members.map(entry => entry.physical.dockerContext), ...workflows.map(entry => entry.allocation.context)])]
      .map(context => ({ context, daemonId: 'daemon:shared' })) };
}

test('persists the complete immutable workflow allocation and exactly six native resources', async () => {
  const selection = workflowSelection(), entry = selection.managedWorkflows?.[0];
  if (!entry) throw new Error('Missing workflow fixture');
  const limits = { ...entry.allocation.operationalDatabase };
  const input = { ...selection, managedWorkflows: [{ ...entry, allocation: { ...entry.allocation, operationalDatabase: limits } }] };
  const { authority } = freshFixture({ selection: input, observation: workflowObservation });
  const admitted = await authority.admit('operation-1');
  limits.maxConnections = 999;
  expect(admitted.selection.managedWorkflows?.[0]?.allocation.operationalDatabase.maxConnections).toBe(400);
  expect(Object.isFrozen(admitted.selection.managedWorkflows?.[0]?.allocation.operationalDatabase)).toBe(true);
  await expect(authority.admit('operation-1')).rejects.toThrow('SELECTION_CHANGED');
  const incomplete = { ...selection, physicalResourceIds: selection.physicalResourceIds.filter(id => id !== 'hatchet-owned.network') };
  await expect(freshFixture({ selection: incomplete }).authority.admit('operation-1')).rejects.toThrow('PHYSICAL_PLAN_INCOMPLETE');
});

test('workflow inventory refuses extra fields and own accessors without executing getters', async () => {
  const selection = workflowSelection(), entry = selection.managedWorkflows?.[0];
  if (!entry) throw new Error('Missing workflow fixture');
  for (const hostile of [{ ...entry.allocation, privateToken: 'inert-forbidden-value' }, { ...entry.allocation, operationalDatabase: { ...entry.allocation.operationalDatabase, guessed: 1 } }]) {
    await expect(freshFixture({ selection: { ...selection, managedWorkflows: [{ ...entry, allocation: hostile }] } }).authority.admit('operation-1')).rejects.toThrow('COHORT_INVALID');
  }
  let getters = 0;
  const hostile = { ...entry.allocation };
  Object.defineProperty(hostile, 'networkName', { enumerable: true, get() { getters += 1; return 'hatchet-network'; } });
  await expect(freshFixture({ selection: { ...selection, managedWorkflows: [{ ...entry, allocation: hostile }] } }).authority.admit('operation-1')).rejects.toThrow('COHORT_INVALID');
  expect(getters).toBe(0);
});

test('workflow claim collisions and omitted network observations refuse fresh activation', async () => {
  const selection = workflowSelection(), entry = selection.managedWorkflows?.[0], pg = selection.members[0];
  if (!entry || !pg) throw new Error('Missing collision fixture');
  await expect(freshFixture({ selection: { ...selection, managedWorkflows: [{ ...entry, allocation: { ...entry.allocation, databaseContainerName: pg.physical.containerName } }] } }).authority.admit('operation-1')).rejects.toThrow('PHYSICAL_CLAIM_COLLISION');
  const incomplete = freshFixture({ selection, observation: selected => ({ ...workflowObservation(selected), checks: completeObservation(selected).checks }) });
  await incomplete.authority.admit('operation-1');
  await expect(incomplete.authority.activateFresh('operation-1')).rejects.toThrow('FRESH_OBSERVATION_INVALID');
});

test('daemon aliases cannot hide a workflow container already claimed by a PostgreSQL sibling', async () => {
  const selection = workflowSelection(), entry = selection.managedWorkflows?.[0], pg = selection.members[0];
  if (!entry || !pg) throw new Error('Missing daemon alias fixture');
  const aliases = { ...selection, managedWorkflows: [{ ...entry, allocation: { ...entry.allocation, context: 'local-alias', databaseContainerName: pg.physical.containerName } }] };
  const { authority } = freshFixture({ selection: aliases, observation: workflowObservation });
  await authority.admit('operation-1');
  await expect(authority.activateFresh('operation-1')).rejects.toThrow('FRESH_DAEMON_CLAIM_COLLISION');
});

test('materialization hash cannot bless an omitted or changed workflow allocation', async () => {
  const base = workflowSelection(), workflow = base.managedWorkflows?.[0];
  if (!workflow) throw new Error('Missing workflow fixture');
  const postgres = [...new Map(base.members.map(entry => [entry.implementationId, entry])).values()];
  const original: LocalNativeFreshExecutionMaterialization = { apiVersion: 'archimancy.localNativeCompilerExecutionMaterialization/v1alpha1',
    selectedPlanDigest: base.selectedPlanDigest, requirementsDigest: base.requirementsDigest, ...(base.workloads ? { workloadDigest: base.workloads.digest } : {}),
    runtimeConnections: [], managedWorkflows: [workflow.allocation], localPostgres: postgres.map(entry => ({ implementationId: entry.implementationId,
      configurationDigest: entry.configurationDigest, administratorCredential: entry.administratorCredentialSource, runtimeCredential: entry.runtimeCredentialSource,
      resources: { implementationId: entry.implementationId, context: entry.physical.dockerContext, image: entry.physical.image,
        containerName: entry.physical.containerName, volumeName: entry.physical.volumeName, port: entry.physical.loopbackPort,
        credentialFile: `${entry.physical.artifactRoot}/administrator-password`, runtimeBootstrap: { credentialFile: `${entry.physical.artifactRoot}/runtime-password`, scriptFile: `${entry.physical.artifactRoot}/runtime-bootstrap.sh` } } })) };
  for (const materialization of [original, { ...original, managedWorkflows: [] }, { ...original, managedWorkflows: [{ ...workflow.allocation, networkName: 'foreign-network' }] }]) {
    const selection = { ...base, executionMaterializationDigest: digestApplicationDeploymentValue(materialization) };
    const { store } = fixture();
    const authority = createLocalNativeOperationAuthority(store, { async issue(operationId) { return { operationId, selection,
      migration: proposeLocalNativeV071Mapping({ environment: 'fresh' }), executionMaterialization: materialization }; } });
    if (materialization === original) await expect(authority.admit('operation-1')).resolves.toMatchObject({ revision: 1 });
    else await expect(authority.admit('operation-1')).rejects.toThrow('EXECUTION_MATERIALIZATION_INVALID');
  }
});

test('workflow authority state is admitted only for an exact selected process and stable path', async () => {
  const base = workflowSelection();
  if (!base.workloads) throw new Error('Missing workflow fixture');
  const localResourceAuthority = { workloadIdentity: 'runtime:hatchet-worker', statePath: '/private/tmp/workflow-authority/state.json' };
  const selected = { ...base, workloads: { ...base.workloads, localResourceAuthority } };
  const { authority } = freshFixture({ selection: selected });
  const admitted = await authority.admit('operation-1');
  expect(admitted.selection.workloads?.localResourceAuthority).toEqual(localResourceAuthority);
  expect(Object.isFrozen(admitted.selection.workloads?.localResourceAuthority)).toBe(true);
  for (const invalid of [{ ...localResourceAuthority, workloadIdentity: 'runtime:foreign' },
    { ...localResourceAuthority, statePath: '/private/tmp/../foreign/state.json' }, { ...localResourceAuthority, guessed: 'extra' }]) {
    await expect(freshFixture({ selection: { ...base, workloads: { ...base.workloads, localResourceAuthority: invalid } } }).authority.admit('operation-1'))
      .rejects.toThrow(/WORKLOAD_INVENTORY_INVALID|COHORT_INVALID/u);
  }
});

test('snapshots exact assigned listener ports and rejects collisions or incomplete inventory', async () => {
  const base = workflowSelection();
  if (!base.workloads) throw new Error('Missing workflow workload fixture');
  const ports = [31101, 25101, 8091];
  const selected = { ...base, workloads: { ...base.workloads, listenerPorts: ports } };
  const { authority } = freshFixture({ selection: selected });
  const admitted = await authority.admit('operation-1');
  ports[0] = 31102;
  expect(admitted.selection.workloads?.listenerPorts).toEqual([8091, 25101, 31101]);
  expect(Object.isFrozen(admitted.selection.workloads?.listenerPorts)).toBe(true);
  await expect(authority.admit('operation-1')).rejects.toThrow('SELECTION_CHANGED');
  for (const invalid of [[8091, 8091], [0], [65536], []]) {
    await expect(freshFixture({ selection: { ...base, workloads: { ...base.workloads, listenerPorts: invalid } } }).authority.admit('operation-1'))
      .rejects.toThrow('WORKLOAD_LISTENER_INVENTORY_INVALID');
  }
  // typecast: Controlled fixture values and expected inventory members exercise exact admission and refusal cases.
  await expect(freshFixture({ selection: { ...base, workloads: { ...base.workloads, listenerPorts: [base.members[0]!.physical.loopbackPort] } } }).authority.admit('operation-1'))
    .rejects.toThrow('PHYSICAL_CLAIM_COLLISION');
});

const capacityPrivateRoot = '/private/tmp/neutral-capacity-authority';
function capacitySelection(): LocalNativeSelectionIdentity {
  const base = fixture().selection, digest = base.requirementsDigest;
  const events = { graphNodeId: 'provider:capacity-events', bindingId: 'binding:capacity-events', implementationId: 'capacity-events',
    configurationDigest: digest, physicalDeclarationDigest: digest,
    physical: { image: localNatsJetStreamImage, dockerContext: 'orbstack', containerName: 'capacity-events', volumeName: 'capacity-events-data', loopbackPort: 24422,
      fixedCapacityBacking: applicationLocalFixedCapacityBacking(capacityPrivateRoot, 'capacity-events', 'darwin-apfs-sparseimage-1gi') } };
  const objects = { graphNodeId: 'provider:capacity-objects', bindingId: 'binding:capacity-objects', implementationId: 'capacity-objects',
    configurationDigest: digest, physicalDeclarationDigest: digest,
    physical: { image: localSeaweedFsImage, dockerContext: 'orbstack', containerName: 'capacity-objects', volumeName: 'capacity-objects-data', loopbackPort: 24433,
      artifactRoot: `${capacityPrivateRoot}/objects`, fixedCapacityBacking: applicationLocalFixedCapacityBacking(capacityPrivateRoot, 'capacity-objects', 'darwin-apfs-sparseimage-1gi') } };
  return { ...base, managedEventLogs: [events], managedObjectStores: [objects],
    physicalResourceIds: [...base.physicalResourceIds,
      ...['backing-image', 'backing-mount', 'data', 'container', 'stream'].map(suffix => `${events.implementationId}.${suffix}`),
      ...['backing-image', 'backing-mount', 'data', 'container', 'bucket-ready'].map(suffix => `${objects.implementationId}.${suffix}`), 'runtime:capacity'],
    workloads: { digest, physicalResourceIds: ['runtime:capacity'], processResourceIds: ['runtime:capacity'] } };
}
function capacityAuthority(selected: LocalNativeSelectionIdentity, materialization?: LocalNativeFreshExecutionMaterialization) {
  const base = fixture();
  const selection = materialization ? { ...selected, executionMaterializationDigest: digestApplicationDeploymentValue(materialization) } : selected;
  const authority = createLocalNativeOperationAuthority(base.store, { async issue(operationId) {
    return { operationId, selection, migration: proposeLocalNativeV071Mapping({ environment: 'fresh' }),
      ...(materialization ? { executionMaterialization: materialization } : {}) };
  } });
  return { authority, values: base.values };
}
function capacityMaterialization(selected: LocalNativeSelectionIdentity): LocalNativeFreshExecutionMaterialization {
  const postgres = [...new Map(selected.members.map(entry => [entry.implementationId, entry])).values()];
  return { apiVersion: 'archimancy.localNativeCompilerExecutionMaterialization/v1alpha1',
    selectedPlanDigest: selected.selectedPlanDigest, requirementsDigest: selected.requirementsDigest,
    ...(selected.workloads ? { workloadDigest: selected.workloads.digest } : {}), runtimeConnections: [],
    localPostgres: postgres.map(entry => ({ implementationId: entry.implementationId, configurationDigest: entry.configurationDigest,
      administratorCredential: entry.administratorCredentialSource, runtimeCredential: entry.runtimeCredentialSource,
      resources: { implementationId: entry.implementationId, context: entry.physical.dockerContext, image: entry.physical.image,
        containerName: entry.physical.containerName, volumeName: entry.physical.volumeName, port: entry.physical.loopbackPort,
        credentialFile: `${entry.physical.artifactRoot}/administrator-password`, runtimeBootstrap: {
          credentialFile: `${entry.physical.artifactRoot}/runtime-password`, scriptFile: `${entry.physical.artifactRoot}/runtime-bootstrap.sh` } } })),
    managedEventLogs: (selected.managedEventLogs ?? []).map(entry => ({ implementationId: entry.implementationId, configurationDigest: entry.configurationDigest,
      context: entry.physical.dockerContext, image: entry.physical.image, port: entry.physical.loopbackPort,
      containerName: entry.physical.containerName, volumeName: entry.physical.volumeName, ...(entry.physical.fixedCapacityBacking ? { fixedCapacityBacking: entry.physical.fixedCapacityBacking } : {}) })),
    managedObjectStores: (selected.managedObjectStores ?? []).map(entry => ({ implementationId: entry.implementationId, configurationDigest: entry.configurationDigest,
      context: entry.physical.dockerContext, image: entry.physical.image, port: entry.physical.loopbackPort,
      containerName: entry.physical.containerName, volumeName: entry.physical.volumeName, artifactDirectory: entry.physical.artifactRoot,
      ...(entry.physical.fixedCapacityBacking ? { fixedCapacityBacking: entry.physical.fixedCapacityBacking } : {}) })),
  };
}

test('captures closed backing for both managed providers with exact five-node inventory', async () => {
  const selected = capacitySelection(), materialization = capacityMaterialization(selected);
  const f = capacityAuthority(selected, materialization);
  const admitted = await f.authority.admit('operation-1');
  expect(admitted.selection.managedEventLogs?.[0]?.physical.fixedCapacityBacking).toEqual(selected.managedEventLogs?.[0]?.physical.fixedCapacityBacking);
  expect(admitted.selection.managedObjectStores?.[0]?.physical.fixedCapacityBacking).toEqual(selected.managedObjectStores?.[0]?.physical.fixedCapacityBacking);
  expect(Object.isFrozen(admitted.selection.managedEventLogs?.[0]?.physical.fixedCapacityBacking)).toBe(true);
  expect(Object.isFrozen(admitted.selection.managedObjectStores?.[0]?.physical.fixedCapacityBacking)).toBe(true);
  for (const id of ['capacity-events', 'capacity-objects']) expect(admitted.selection.physicalResourceIds.filter(value => value.startsWith(`${id}.`))).toHaveLength(5);
});

test.each(['capacity-events.backing-image', 'capacity-events.backing-mount', 'capacity-events.data',
  'capacity-objects.backing-image', 'capacity-objects.backing-mount', 'capacity-objects.data'])
  ('refuses missing capacity resource %s before authority CAS', async resource => {
    const selected = capacitySelection();
    const f = capacityAuthority({ ...selected, physicalResourceIds: selected.physicalResourceIds.filter(id => id !== resource) });
    await expect(f.authority.admit('operation-1')).rejects.toThrow(/LOCAL_NATIVE_OPERATION_/u);
    expect(f.values.size).toBe(0);
  });

test('rejects closed-backing tamper and accessors without reading the getter or committing authority', async () => {
  const selected = capacitySelection(), event = selected.managedEventLogs?.[0];
  if (!event?.physical.fixedCapacityBacking) throw new Error('Missing capacity fixture');
  let getterReads = 0;
  const accessor = { ...event.physical.fixedCapacityBacking };
  Object.defineProperty(accessor, 'mountPath', { enumerable: true, get() { getterReads++; return '/private/foreign/mount'; } });
  for (const bad of [{ ...event.physical.fixedCapacityBacking, capacityBytes: 1 },
    { ...event.physical.fixedCapacityBacking, imagePath: '/private/foreign/data.sparseimage' },
    { ...event.physical.fixedCapacityBacking, extra: true }, accessor]) {
    const physical = { ...event.physical }; Reflect.set(physical, 'fixedCapacityBacking', bad);
    const f = capacityAuthority({ ...selected, managedEventLogs: [{ ...event, physical }] });
    await expect(f.authority.admit('operation-1')).rejects.toThrow(/ALLOCATION_INVALID|COHORT_INVALID/u);
    expect(f.values.size).toBe(0);
  }
  expect(getterReads).toBe(0);
});

test('rejects a backing path claimed as another provider artifact directory before CAS', async () => {
  const selected = capacitySelection(), event = selected.managedEventLogs?.[0], object = selected.managedObjectStores?.[0];
  if (!event?.physical.fixedCapacityBacking || !object) throw new Error('Missing capacity fixture');
  const f = capacityAuthority({ ...selected, managedObjectStores: [{ ...object, physical: {
    ...object.physical, artifactRoot: event.physical.fixedCapacityBacking.rootPath,
  } }] });
  await expect(f.authority.admit('operation-1')).rejects.toThrow('PHYSICAL_CLAIM_COLLISION');
  expect(f.values.size).toBe(0);
});

test('a recomputed materialization hash cannot substitute a structurally valid foreign backing root', async () => {
  const selected = capacitySelection(), original = capacityMaterialization(selected), event = original.managedEventLogs?.[0];
  if (!event) throw new Error('Missing event allocation');
  const changed: LocalNativeFreshExecutionMaterialization = { ...original, managedEventLogs: [{ ...event,
    fixedCapacityBacking: applicationLocalFixedCapacityBacking('/private/tmp/foreign-capacity-root', event.implementationId, 'darwin-apfs-sparseimage-1gi'),
  }] };
  const f = capacityAuthority(selected, changed);
  await expect(f.authority.admit('operation-1')).rejects.toThrow('EXECUTION_MATERIALIZATION_INVALID');
  expect(f.values.size).toBe(0);
});

test('admits explicit immutable PostgreSQL repositories without rewriting the selected reference', async () => {
  const digest = 'a'.repeat(64);
  for (const image of [`docker.io/library/postgres@sha256:${digest}`, `docker.io/library/postgres:17-alpine@sha256:${digest}`,
    `library/postgres@sha256:${digest}`, `registry.example:5000/team/postgres@sha256:${digest}`]) {
    const f = fixture();
    const selection = { ...f.selection, members: f.selection.members.map(member => ({ ...member,
      physical: { ...member.physical, image } })) };
    const authority = createLocalNativeOperationAuthority(f.store, { issue: async operationId => ({
      operationId, selection, migration: proposeLocalNativeV071Mapping({ environment: 'fresh' }),
    }) });
    const admitted = await authority.admit('operation-1');
    expect(admitted.selection.members.map(member => member.physical.image)).toEqual([image, image, image]);
    expect(admitted.migration).toMatchObject({ state: 'blocked', code: 'FRESH_ENVIRONMENT_NOT_MIGRATION_PROOF' });
    expect(() => authority.borrowedEpoch(admitted)).toThrow('EPOCH_UNAVAILABLE');
  }
});

test('rejects mutable or malformed PostgreSQL image references before operation writes', async () => {
  const digest = 'a'.repeat(64);
  for (const image of ['postgres', 'postgres:17-alpine', `postgres@sha256:${digest}`, `postgres:17-alpine@sha256:${digest}`, `sha256:${digest}`, `postgres@sha256:${digest.slice(1)}`,
    `postgres@sha256:${'A'.repeat(64)}`, `postgres@@sha256:${digest}`, `postgres@sha512:${digest}`,
    ` postgres@sha256:${digest}`, `postgres@sha256:${digest}\n`, `postgres @sha256:${digest}`]) {
    const f = fixture();
    const selection = { ...f.selection, members: f.selection.members.map(member => ({ ...member,
      physical: { ...member.physical, image } })) };
    const authority = createLocalNativeOperationAuthority(f.store, { issue: async operationId => ({
      operationId, selection, migration: proposeLocalNativeV071Mapping({ environment: 'fresh' }),
    }) });
    await expect(authority.admit('operation-1')).rejects.toThrow('LOCAL_NATIVE_OPERATION_COHORT_INVALID: check=postgres-image-reference; member=pg-a; required=explicit-repository/name@sha256');
    expect(f.values.size).toBe(0);
  }
});

test('does not normalize different image spellings into one aliased physical identity', async () => {
  const f = fixture();
  const image = `library/postgres@sha256:${'a'.repeat(64)}`;
  const selection = { ...f.selection, members: f.selection.members.map((member, index) => ({ ...member,
    physical: { ...member.physical, image: index === 1 ? 'docker.io/' + image : image } })) };
  const authority = createLocalNativeOperationAuthority(f.store, { issue: async operationId => ({
    operationId, selection, migration: proposeLocalNativeV071Mapping({ environment: 'fresh' }),
  }) });
  await expect(authority.admit('operation-1')).rejects.toThrow('LOCAL_NATIVE_OPERATION_ALIAS_MISMATCH');
  expect(f.values.size).toBe(0);
});

test('malformed image diagnostics reject hostile or oversized member IDs without interpolating them', async () => {
  for (const id of ['pg-a\nforged-line', 'pg-a\r\nforged-line', 'pg-a\u001b[31m', 'pg-a\u2028forged-line', 'x'.repeat(257), '']) {
    const f = fixture();
    const first = f.selection.members[0];
    if (!first) throw new Error('Missing neutral member');
    const selection = { ...f.selection, members: [{ ...first, implementationId: id,
      physical: { ...first.physical, image: 'postgres:mutable' } }] };
    const authority = createLocalNativeOperationAuthority(f.store, { issue: async operationId => ({
      operationId, selection, migration: proposeLocalNativeV071Mapping({ environment: 'fresh' }),
    }) });
    let cause: unknown;
    try { await authority.admit('operation-1'); } catch (error) { cause = error; }
    if (!(cause instanceof Error)) throw new Error('Expected exact diagnostic refusal');
    expect(cause.message).toBe('LOCAL_NATIVE_OPERATION_COHORT_INVALID: check=postgres-image-reference; member=(invalid); required=explicit-repository/name@sha256; official=docker.io/library/<name>@sha256');
    expect(f.values.size).toBe(0);
  }
});
