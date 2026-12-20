// Genuine public selection/WLC plus owned neutral files. No provider effects,
// credential hydration, application execution or worker authority is claimed.
import { chmod, mkdtemp, readFile, realpath, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { app, applicationGraphFor, config, Database, defineApplicationCapabilityImplementation,
  defineApplicationProviderRuntime, IdentityProvider, TransactionalDatabase } from '@archimancy/archimancy';
import { applicationRuntimeArtifactId, type ApplicationRuntimeArtifact } from '@archimancy/deployment-contract';
import { afterEach, expect, it, vi } from 'vitest';
import { captureLocalProtectedCredentialSource } from '../../deployment-alchemy/src/local-protected-credential-source.js';
import { applicationLocalPostgresContributor } from '../../deployment-alchemy/src/local-postgres-contributor.js';
import { applicationImplementationGraphSelection } from '../../deployment-compiler/src/implementation-plan-graph.js';
import { compileApplicationImplementationExecutionRequirements, resolveApplicationLocalPrivateConfiguration } from '../../deployment-compiler/src/implementation-contributions.js';
import { isIssuedApplicationLocalPrivateCredentials, issueApplicationLocalPrivateCredentials } from '../../deployment-compiler/src/local-private-credentials.js';
import { compileLocalRuntimeWorkloadContributions, isIssuedLocalRuntimeWorkloadContributions } from '../../deployment-compiler/src/local-runtime-workload-contributions.js';
import { issueSelectedApplicationImplementationExecution } from '../../deployment-compiler/src/selected-implementation-execution.js';
import { adoptNativePrivateConfigurationGenerationReferences, assertNativePrivateConfigurationFiles,
  nativePrivateConfigurationFileReference, nativePrivateConfigurationGenerationReferences, withNativePrivateConfigurationFiles } from '../src/pipeline/native-private-configuration-files.js';
import { adoptNativePrivateCredentialGenerationReferences, nativePrivateCredentialGenerationReferences, nativePrivateCredentialReference,
  nativePrivateCredentialSource, snapshotNativePrivateCredentialEmissionMetadata, withNativePrivateCredentialEmissionMetadata,
  withNativePrivateCredentialReferences } from '../src/pipeline/native-private-credential-references.js';

const io = vi.hoisted((): { opens: string[] } => ({ opens: [] }));
vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  const open: typeof actual.open = async (path, flags, mode) => {
    io.opens.push(String(path));
    return actual.open(path, flags, mode);
  };
  return { ...actual, open };
});
const owned: string[] = [];
afterEach(async () => { io.opens.length = 0; for (const root of owned.splice(0)) await rm(root, { recursive: true, force: true }); });

async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-private-emission-handoff-')));
  owned.push(root); await chmod(root, 0o700);
  const application = app('neutral-private-emission-handoff', { namespace: 'neutral-private-system' });
  const Primary = TransactionalDatabase.named('primary');
  const image = `postgres@sha256:${'a'.repeat(64)}`;
  const database = Database.postgres.local({ context: 'inert-daemon', image,
    physical: { port: 26339, containerName: 'neutral-handoff-db', volumeName: 'neutral-handoff-data' } });
  const accepts = IdentityProvider.accepts;
  if (!accepts) throw new Error('Missing genuine identity validator');
  // typecast: fixed literal Secret coordinates are the actual public constructor declaration.
  const reference = { apiVersion: 'v1', kind: 'Secret', namespace: 'neutral-private-system', name: 'neutral-provider-token', key: 'token' } as const;
  const runtime = defineApplicationProviderRuntime(IdentityProvider, {
    implementation: 'neutral-private-handoff-identity', validate: accepts,
    credentials: { token: { secret: { apiVersion: reference.apiVersion, kind: reference.kind, namespace: reference.namespace, name: reference.name }, key: reference.key } },
    configuration: { note: config.env('NEUTRAL_HANDOFF_NOTE') },
    construct: async () => { throw new Error('NEUTRAL_CONSTRUCTOR_MUST_NOT_EXECUTE'); },
  });
  const identity = defineApplicationCapabilityImplementation(IdentityProvider, {
    provider: { package: '@neutral/private-handoff', export: 'identity', version: '1' },
    configuration: { kind: 'neutral-private-handoff-identity' }, runtimeAdapter: '@archimancy/identity/server', lifecycle: 'external',
    readiness: 'neutral.identity.ready.v1', migration: 'neutral.identity.migration.v1', maturity: 'beta', value: runtime,
  });
  application.profile('local', profile => { profile.provide(Primary, database); profile.provide(IdentityProvider, identity); });
  application.inject(Primary);
  const authored = applicationGraphFor(application.composition);
  if (!authored) throw new Error('Missing genuine authored graph');
  const plan = application.implementationPlan('local'), graph = applicationImplementationGraphSelection(authored, plan).graph;
  const member = plan.implementations.find(value => value.identity.provider.package === '@neutral/private-handoff');
  const postgres = plan.implementations.find(value => value.identity.provider.export === 'Database.postgres.local');
  if (!member?.privateRuntime || !postgres) throw new Error('Missing actual selected members');
  const selectedRuntime = member.privateRuntime;
  const contributor = applicationLocalPostgresContributor([{
    implementationId: postgres.id, configurationDigest: postgres.identity.configurationDigest,
    resources: { implementationId: postgres.id, context: 'inert-daemon', image, port: 26339,
      containerName: 'neutral-handoff-db', volumeName: 'neutral-handoff-data', credentialFile: '/private/inert/handoff/admin',
      runtimeBootstrap: { credentialFile: '/private/inert/handoff/runtime', scriptFile: '/private/inert/handoff/bootstrap.sh' } },
    administratorCredential: { source: 'generated' }, runtimeCredential: { source: 'generated' }, configuration: [],
  }]);
  const compiled = compileApplicationImplementationExecutionRequirements(plan, [contributor]);
  const selected = plan.bindings.map(binding => {
    const node = graph.nodes.find(node => node.kind === 'provider' && node.config?.assemblyBinding
      && typeof node.config.assemblyBinding === 'object' && Reflect.get(node.config.assemblyBinding, 'bindingId') === binding.id);
    const implementation = plan.implementations.find(value => value.id === binding.implementation);
    if (!node || !implementation) throw new Error('Missing selected binding correspondence');
    return { graphNodeId: node.id, bindingId: binding.id, implementationId: implementation.id, configurationDigest: implementation.identity.configurationDigest };
  });
  const selection = issueSelectedApplicationImplementationExecution({ graph, profile: 'local', selectedPlan: plan,
    requirements: compiled.artifact, requirementsDigest: compiled.digest, selected });
  const sourcePath = join(root, 'neutral-source');
  await writeFile(sourcePath, 'neutral-credential-bytes-never-handed-off', { mode: 0o600, flag: 'wx' });
  await captureLocalProtectedCredentialSource({ reference, path: sourcePath });
  const proof = issueApplicationLocalPrivateCredentials({ selection, implementationId: member.id });
  const configuration = resolveApplicationLocalPrivateConfiguration(member, { NEUTRAL_HANDOFF_NOTE: 'neutral-scalar' });
  if (!proof || !configuration) throw new Error('Missing genuine private inputs');
  const receivers = graph.nodes.filter(node => node.kind === 'provider' && ['IdentityProvider', 'TransactionalDatabase'].includes(node.interface));
  const artifacts: ApplicationRuntimeArtifact[] = receivers.map(node => ({ nodeId: node.id, name: node.id, role: 'http',
    source: '/private/inert/handoff/receiver.mjs', digest: `sha256:${'c'.repeat(64)}`, executionNodeIds: [node.id],
    databaseConsumerNodeIds: [], readiness: { path: '/ready', port: 8080 } }));
  const workload = () => compileLocalRuntimeWorkloadContributions({ graph, plan, requirements: compiled.artifact, requirementsDigest: compiled.digest,
    artifacts, executable: process.execPath, cwd: root, ports: artifacts.map((artifact, index) => ({ artifactId: applicationRuntimeArtifactId(artifact), port: 26340 + index })),
    privateCredentials: [proof], privateCredentialSelection: selection, privateConfiguration: [configuration] });
  const workloads = workload();
  const receiver = workloads.processes.find(process => process.privateCredentials?.some(value => value.implementationId === member.id));
  if (!receiver) throw new Error('Missing genuine private-input receiver');
  const publishConfiguration = () => withNativePrivateConfigurationFiles(root, [configuration], async () => {
    const reference = nativePrivateConfigurationFileReference(member.id, selectedRuntime);
    if (!reference) throw new Error('Missing actual private-file registration');
    return {};
  });
  return { root, member, runtime: selectedRuntime, proof, configuration, workloads, workload, receiver, sourcePath, publishConfiguration };
}

it('hands off frozen metadata without blessing proof clones or reading credential bytes', async () => {
  const f = await fixture(), metadata = snapshotNativePrivateCredentialEmissionMetadata([f.proof]);
  expect(Object.keys(metadata[0] ?? {}).sort()).toEqual(['implementationId', 'runtimeDigest', 'slots']);
  expect(isIssuedApplicationLocalPrivateCredentials(metadata[0])).toBe(false);
  expect(JSON.stringify(metadata)).not.toContain('neutral-credential-bytes-never-handed-off');
  expect(() => snapshotNativePrivateCredentialEmissionMetadata([structuredClone(f.proof)])).toThrow('PROOF_UNISSUED');
  await expect(withNativePrivateCredentialReferences([structuredClone(f.proof)], async () => ({}))).rejects.toThrow('PROOF_UNISSUED');
  const payload = structuredClone(metadata);
  await unlink(f.sourcePath); // No byte/source-currentness grant is exercised by emission.
  io.opens.length = 0;
  const emitted = await withNativePrivateCredentialEmissionMetadata(payload, async () => {
    const slot = payload[0]?.slots[0];
    if (!slot) throw new Error('Missing metadata slot');
    Reflect.set(slot.reference, 'name', 'caller-mutation');
    const source = nativePrivateCredentialReference(f.member.id, f.runtime, 'token', f.receiver.artifact);
    expect(source).toEqual(f.proof.slots[0]?.reference);
    expect(Object.isFrozen(source)).toBe(true);
    return {};
  });
  const records = nativePrivateCredentialGenerationReferences(emitted);
  adoptNativePrivateCredentialGenerationReferences(f.workloads, structuredClone(records));
  expect(nativePrivateCredentialGenerationReferences(f.workloads)).toEqual(records);
  expect(isIssuedLocalRuntimeWorkloadContributions(f.workloads)).toBe(true);
  expect(isIssuedLocalRuntimeWorkloadContributions(records)).toBe(false);
  expect(io.opens).toEqual([]);
});

it('retains actual runtime/reference coverage and refuses foreign WLC or child membership', async () => {
  const f = await fixture(), metadata = snapshotNativePrivateCredentialEmissionMetadata([f.proof]);
  await expect(withNativePrivateCredentialEmissionMetadata([{ ...metadata[0], implementationId: f.member.id, runtimeDigest: `sha256:${'0'.repeat(64)}`, slots: metadata[0]?.slots ?? [] }],
    async () => nativePrivateCredentialSource(f.member.id, f.runtime, 'token'))).rejects.toThrow('RUNTIME_MISMATCH');
  const changed = structuredClone(metadata), slot = changed[0]?.slots[0];
  if (!slot) throw new Error('Missing actual metadata slot');
  Reflect.set(slot.reference, 'key', 'other-token');
  await expect(withNativePrivateCredentialEmissionMetadata(changed, async () => nativePrivateCredentialSource(f.member.id, f.runtime, 'token')))
    .rejects.toThrow('REFERENCE_MISMATCH');
  const emitted = await withNativePrivateCredentialEmissionMetadata(metadata, async () => {
    nativePrivateCredentialReference(f.member.id, f.runtime, 'token', f.receiver.artifact); return {};
  });
  const records = nativePrivateCredentialGenerationReferences(emitted);
  expect(() => adoptNativePrivateCredentialGenerationReferences(structuredClone(f.workloads), records)).toThrow('WORKLOAD_UNISSUED');
  expect(() => adoptNativePrivateCredentialGenerationReferences(f.workloads, [])).toThrow('EMISSION_MEMBERSHIP_MISMATCH');
  expect(() => adoptNativePrivateCredentialGenerationReferences(f.workloads, records.map(record => ({ ...record, artifactId: 'http:unknown-artifact' }))))
    .toThrow('EMITTED_ARTIFACT_UNKNOWN');
  expect(() => nativePrivateCredentialGenerationReferences(f.workloads)).toThrow('GENERATION_UNISSUED');
});

it('rejects credential handoff getters and proof flags before invoking emitter code', async () => {
  const f = await fixture(), metadata = snapshotNativePrivateCredentialEmissionMetadata([f.proof]);
  const accessor = structuredClone(metadata), entry = accessor[0];
  if (!entry) throw new Error('Missing metadata entry');
  let reads = 0, emissions = 0;
  Object.defineProperty(entry, 'runtimeDigest', { enumerable: true, get() { reads++; throw new Error('MUST_NOT_READ_METADATA_GETTER'); } });
  await expect(withNativePrivateCredentialEmissionMetadata(accessor, async () => { emissions++; return {}; }))
    .rejects.toThrow('EMISSION_METADATA_INVALID');
  const flagged = metadata.map(value => ({ ...value, proofIssued: true }));
  await expect(withNativePrivateCredentialEmissionMetadata(flagged, async () => { emissions++; return {}; }))
    .rejects.toThrow('EMISSION_METADATA_INVALID');
  expect(reads).toBe(0); expect(emissions).toBe(0);
});

it('adopts only exact derived private-file registrations on a genuine WLC', async () => {
  const f = await fixture(), child = await f.publishConfiguration(), files = nativePrivateConfigurationGenerationReferences(child);
  expect(files).toHaveLength(1);
  const before = await readFile(files[0]?.path ?? '');
  await adoptNativePrivateConfigurationGenerationReferences(f.workloads, f.root, [f.configuration], structuredClone(files));
  expect(nativePrivateConfigurationGenerationReferences(f.workloads)).toEqual(files);
  expect(await readFile(files[0]?.path ?? '')).toEqual(before);
  await expect(assertNativePrivateConfigurationFiles(f.workloads)).resolves.toBeUndefined();
});

it('refuses altered/missing/extra configuration handoff before opening any caller-selected file', async () => {
  const f = await fixture(), child = await f.publishConfiguration(), files = nativePrivateConfigurationGenerationReferences(child);
  const file = files[0]; if (!file) throw new Error('Missing emitted file');
  io.opens.length = 0;
  for (const references of [[], [...files, file], [{ ...file, path: join(f.root, 'foreign.json') }], [{ ...file, digest: `sha256:${'0'.repeat(64)}` }]]) {
    await expect(adoptNativePrivateConfigurationGenerationReferences(f.workloads, f.root, [f.configuration], references))
      .rejects.toThrow('EMISSION_MEMBERSHIP_MISMATCH');
  }
  await expect(adoptNativePrivateConfigurationGenerationReferences(structuredClone(f.workloads), f.root, [f.configuration], files))
    .rejects.toThrow('WORKLOAD_UNISSUED');
  const changed = structuredClone(f.configuration), slot = changed.slots[0];
  if (!slot) throw new Error('Missing configuration slot');
  Reflect.set(slot, 'value', 'changed-scalar');
  await expect(adoptNativePrivateConfigurationGenerationReferences(f.workloads, f.root, [changed], files)).rejects.toThrow('EMISSION_MEMBERSHIP_MISMATCH');
  expect(io.opens).toEqual([]);
  expect(() => nativePrivateConfigurationGenerationReferences(f.workloads)).toThrow('GENERATION_UNISSUED');
});

it('rejects configuration handoff accessors and child proof flags before file IO', async () => {
  const f = await fixture(), child = await f.publishConfiguration(), files = nativePrivateConfigurationGenerationReferences(child);
  const accessor = structuredClone(files), file = accessor[0];
  if (!file) throw new Error('Missing actual file reference');
  let reads = 0;
  Object.defineProperty(file, 'path', { enumerable: true, get() { reads++; throw new Error('MUST_NOT_READ_CHILD_PATH_GETTER'); } });
  io.opens.length = 0;
  await expect(adoptNativePrivateConfigurationGenerationReferences(f.workloads, f.root, [f.configuration], accessor)).rejects.toThrow('HANDOFF_INVALID');
  await expect(adoptNativePrivateConfigurationGenerationReferences(f.workloads, f.root, [f.configuration], files.map(value => ({ ...value, proofIssued: true }))))
    .rejects.toThrow('HANDOFF_INVALID');
  expect(reads).toBe(0); expect(io.opens).toEqual([]);
  expect(() => nativePrivateConfigurationGenerationReferences(f.workloads)).toThrow('GENERATION_UNISSUED');
});

it('refuses changed/private-mode/missing files without registration or repair', async () => {
  const f = await fixture(), child = await f.publishConfiguration(), files = nativePrivateConfigurationGenerationReferences(child);
  const file = files[0]; if (!file) throw new Error('Missing actual emitted file');
  const original = await readFile(file.path);
  await chmod(file.path, 0o644);
  await expect(adoptNativePrivateConfigurationGenerationReferences(f.workloads, f.root, [f.configuration], files)).rejects.toThrow('FILE_CHANGED');
  await chmod(file.path, 0o600); await writeFile(file.path, 'neutral-tamper');
  await expect(adoptNativePrivateConfigurationGenerationReferences(f.workloads, f.root, [f.configuration], files)).rejects.toThrow('FILE_CHANGED');
  expect(await readFile(file.path, 'utf8')).toBe('neutral-tamper');
  await writeFile(file.path, original); await unlink(file.path);
  await expect(adoptNativePrivateConfigurationGenerationReferences(f.workloads, f.root, [f.configuration], files)).rejects.toThrow('FILE_CHANGED');
  await expect(readFile(file.path)).rejects.toMatchObject({ code: 'ENOENT' });
  expect(() => nativePrivateConfigurationGenerationReferences(f.workloads)).toThrow('GENERATION_UNISSUED');
});
