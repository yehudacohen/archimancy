import { nativePrivateCredentialFixture as fixture } from './fixtures/native-private-credential-fixture.js';
import { assertNativePrivateCredentialEmissionMembership, withNativePrivateCredentialReferences,
  nativePrivateCredentialReference, nativePrivateCredentialSource, nativePrivateCredentialGenerationReferences,
} from '../../compiler/src/pipeline/native-private-credential-references.js';
import { bindApplicationLocalPrivateCredentials, readApplicationLocalPrivateCredentials } from '../../deployment-alchemy/src/local-application-private-credentials.js';
import { createLocalApplicationEnvironment } from '../../deployment-alchemy/src/local-application-environment.js';
import { compileLocalRuntimeWorkloadContributions, applicationLocalRuntimePrivateCredentialProofs } from '../src/local-runtime-workload-contributions.js';
import { applicationRuntimeArtifactId, type ApplicationRuntimeArtifact } from '@archimancy/deployment-contract';
// Real public authoring/selection and source metadata capture; no provider/SQL/auth/listener effects.
import { chmod, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { digestApplicationDeploymentValue } from '@archimancy/deployment-contract';
import { afterEach, expect, it } from 'vitest';
import { captureLocalProtectedCredentialSource, type LocalProtectedCredentialReference } from '../../deployment-alchemy/src/local-protected-credential-source.js';
import { applicationImplementationGraphSelection } from '../src/implementation-plan-graph.js';
import { isIssuedApplicationLocalPrivateCredentials,
  issueApplicationLocalPrivateCredentials, validateApplicationLocalPrivateCredentials } from '../src/local-private-credentials.js';

const owned: string[] = [];
afterEach(async () => {
  for (const root of owned.splice(0)) await rm(root, { recursive: true, force: true });
});


const reference: LocalProtectedCredentialReference = Object.freeze({ apiVersion: 'v1', kind: 'Secret',
  namespace: 'neutral-private-system', name: 'neutral-provider-token', key: 'token' });
async function sourceFixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-pure-credential-proof-')));
  owned.push(root); await chmod(root, 0o700);
  const path = join(root, 'token-source');
  await writeFile(path, 'neutral-inert-value', { mode: 0o600, flag: 'wx' });
  const source = await captureLocalProtectedCredentialSource({ reference, path });
  return { root, path, source };
}
function issue(f: ReturnType<typeof fixture>) {
  return issueApplicationLocalPrivateCredentials({ selection: f.selection, implementationId: f.member.id });
}

it('issues an exact declaration from the selected implementation without a source', () => {
  const f = fixture(), proof = issue(f);
  if (!proof) throw new Error('Missing issued private credential projection');
  expect(proof).toEqual({ implementationId: f.member.id, runtimeDigest: digestApplicationDeploymentValue(f.runtime),
    implementationPlanDigest: f.context.implementationPlanDigest, graphDigest: f.context.graphDigest,
    requirementsDigest: f.context.requirementsDigest, slots: [{ alias: 'token', reference }] });
  expect(validateApplicationLocalPrivateCredentials(proof, f.context)).toBe(proof);
  expect(isIssuedApplicationLocalPrivateCredentials(proof)).toBe(true);
  expect(Object.isFrozen(proof.slots[0]?.reference)).toBe(true);
});

it('refuses cloned proofs and declarations outside the selected runtime', () => {
  const f = fixture(), proof = issue(f);
  if (!proof) throw new Error('Missing issued projection');
  for (const clone of [JSON.parse(JSON.stringify(proof)), structuredClone(proof)]) {
    expect(isIssuedApplicationLocalPrivateCredentials(clone)).toBe(false);
    expect(() => validateApplicationLocalPrivateCredentials(clone, f.context)).toThrow('PROOF_UNISSUED');
  }
  expect(() => issueApplicationLocalPrivateCredentials({ selection: structuredClone(f.selection), implementationId: f.member.id })).toThrow('SELECTION_UNISSUED');
  const foreign = fixture({ application: 'foreign-protected-credential-proof' });
  expect(() => issueApplicationLocalPrivateCredentials({ selection: foreign.selection, implementationId: 'archimancy://unselected-credential-member' })).toThrow('MEMBER_UNSUPPORTED');
  expect(() => validateApplicationLocalPrivateCredentials(proof, foreign.context)).toThrow('PROOF_MISMATCH');
  const alternate = fixture({ key: 'other-token' });
  expect(() => validateApplicationLocalPrivateCredentials(proof, { ...f.context, implementation: alternate.member })).toThrow('PROOF_MISMATCH');
  expect(() => issue(fixture({ explicitNamespace: false }))).toThrow('NAMESPACE_REQUIRED');
  expect(() => validateApplicationLocalPrivateCredentials(proof, { ...f.context, requirementsDigest: `sha256:${'0'.repeat(64)}` })).toThrow('PROOF_MISMATCH');
});

it('binds only the reached process to nominal source proofs and keeps credential bytes out of workload data', async () => {
  const f = fixture({ noDependency: true }), file = await sourceFixture(), proof = issue(f);
  if (!proof) throw new Error('Missing source proof');
  const identity = f.graph.nodes.find(node => node.kind === 'provider' && node.interface === 'IdentityProvider');
  const database = f.graph.nodes.find(node => node.kind === 'provider' && node.interface === 'TransactionalDatabase');
  if (!identity || !database) throw new Error('Missing genuine selected provider receivers');
  // Compiler-owned artifact metadata fixture only; no emitted code, process or
  // readiness is claimed. Provider receivers are actual selected graph nodes.
  const artifacts: ApplicationRuntimeArtifact[] = [identity, database].map(node => ({ nodeId: node.id,
    name: node.id, role: 'http', source: '/private/inert/credential-receiver.mjs', digest: `sha256:${'c'.repeat(64)}`,
    executionNodeIds: [node.id], databaseConsumerNodeIds: [], readiness: { path: '/ready', port: 8080 } }));
  const input = { graph: f.graph, plan: f.plan, requirements: f.compiled.artifact, requirementsDigest: f.compiled.digest,
    artifacts, executable: process.execPath, cwd: '/private/inert',
    ports: artifacts.map((artifact, index) => ({ artifactId: applicationRuntimeArtifactId(artifact), port: 25340 + index })) };
  expect(() => compileLocalRuntimeWorkloadContributions(input)).toThrow('LOCAL_RUNTIME_WORKLOAD_PROVIDER_UNLOWERED');
  expect(() => compileLocalRuntimeWorkloadContributions({ ...input, privateCredentials: [proof] }))
    .toThrow('LOCAL_PRIVATE_CREDENTIAL_SELECTION_UNISSUED');
  expect(() => compileLocalRuntimeWorkloadContributions({ ...input,
    graph: { ...input.graph, nodes: input.graph.nodes.map(node => node.id === identity.id ? { ...node, name: 'changed-neutral-receiver' } : node) },
    privateCredentials: [proof], privateCredentialSelection: f.selection }))
    .toThrow('LOCAL_PRIVATE_CREDENTIAL_SELECTION_UNISSUED');
  const workloads = compileLocalRuntimeWorkloadContributions({ ...input, privateCredentials: [proof], privateCredentialSelection: f.selection });
  const reached = workloads.processes.find(process => process.artifact.nodeId === identity.id);
  const untouched = workloads.processes.find(process => process.artifact.nodeId === database.id);
  if (!reached || !untouched) throw new Error('Missing generated metadata processes');
  expect(reached.privateCredentials).toEqual([{ implementationId: f.member.id, runtimeDigest: proof.runtimeDigest,
    proofDigest: digestApplicationDeploymentValue(proof), aliases: ['token'] }]);
  expect(untouched.privateCredentials).toBeUndefined();
  expect(applicationLocalRuntimePrivateCredentialProofs(workloads, reached.nodeId)).toEqual([proof]);
  expect(applicationLocalRuntimePrivateCredentialProofs(workloads, untouched.nodeId)).toEqual([]);
  expect(() => applicationLocalRuntimePrivateCredentialProofs(structuredClone(workloads), reached.nodeId))
    .toThrow('LOCAL_PRIVATE_CREDENTIAL_WORKLOAD_UNISSUED');
  expect(reached.props.environmentNames).not.toContain('token');
  expect(JSON.stringify(workloads)).not.toContain('neutral-inert-value');
  const resourceOnly = await withNativePrivateCredentialReferences([proof], async () => {
    expect(nativePrivateCredentialSource(f.member.id, f.runtime, 'token')).toEqual(proof.slots[0]?.reference);
    return {};
  });
  expect(nativePrivateCredentialGenerationReferences(resourceOnly)).toEqual([]);
  expect(() => assertNativePrivateCredentialEmissionMembership(workloads, []))
    .toThrow('EMISSION_MEMBERSHIP_MISMATCH');
  const emitted = await withNativePrivateCredentialReferences([proof], async () => {
    nativePrivateCredentialReference(f.member.id, f.runtime, 'token', reached.artifact);
    return {};
  });
  const footprint = nativePrivateCredentialGenerationReferences(emitted);
  expect(() => assertNativePrivateCredentialEmissionMembership(workloads, footprint)).not.toThrow();
  // The same globally reached source cannot be added to a second, unrelated artifact.
  const entry = footprint[0]; if (!entry) throw new Error('Missing actual source read registration');
  expect(() => assertNativePrivateCredentialEmissionMembership(workloads, [...footprint,
    { ...entry, artifactId: applicationRuntimeArtifactId(untouched.artifact) }]))
    .toThrow('EMISSION_MEMBERSHIP_MISMATCH');
  expect(() => assertNativePrivateCredentialEmissionMembership(workloads, [{ ...entry, artifactId: 'http:foreign' }]))
    .toThrow('EMITTED_ARTIFACT_UNKNOWN');
  expect(() => assertNativePrivateCredentialEmissionMembership(structuredClone(workloads), footprint))
    .toThrow('WORKLOAD_UNISSUED');

  await expect(bindApplicationLocalPrivateCredentials(workloads, [])).rejects.toThrow('SOURCE_PENDING');
  await expect(bindApplicationLocalPrivateCredentials(workloads, [structuredClone(file.source)])).rejects.toThrow('SOURCE_UNISSUED');
  const collision = await captureLocalProtectedCredentialSource({ reference, path: file.path });
  await expect(bindApplicationLocalPrivateCredentials(workloads, [file.source, collision])).rejects.toThrow('SOURCE_COLLISION');
  const foreignSource = await captureLocalProtectedCredentialSource({ reference: { ...reference, name: 'foreign-token' }, path: file.path });
  await expect(bindApplicationLocalPrivateCredentials(workloads, [foreignSource])).rejects.toThrow('SOURCE_UNDECLARED');
  await bindApplicationLocalPrivateCredentials(workloads, [file.source]);
  const environment = createLocalApplicationEnvironment(new Map(), new Map(), new Map(), (compiled, nodeId) =>
    readApplicationLocalPrivateCredentials(compiled, nodeId, async () => {}));
  environment.select(workloads);
  expect(() => environment.redactedValues(reached.props)).toThrow('LOCAL_APPLICATION_PRIVATE_CREDENTIAL_UNREADY');
  const publicEnvironment = await environment.resolve(reached.props);
  expect(JSON.stringify(publicEnvironment)).not.toContain('neutral-inert-value');
  expect(environment.redactedValues(reached.props)).toEqual({ [f.member.id + ':token']: 'neutral-inert-value' });
  const unaffected = await environment.resolve(untouched.props);
  expect(JSON.stringify(unaffected)).not.toContain(file.path);
  expect(environment.redactedValues(untouched.props)).toEqual({});
  await writeFile(file.path, 'rotated-private-input');
  await expect(environment.resolve(reached.props)).rejects.toThrow('SOURCE_READ_INVALID');
});


it('binds a typed materialized graph using the exact maintained configuration projection', async () => {
  const f = fixture({ noDependency: true, typedContext: true });
  const configuration = { NEUTRAL_CREDENTIAL_POSTGRES_CONTEXT: 'inert-daemon' };
  const runtimeGraph = applicationImplementationGraphSelection(f.graph, f.plan, { configuration }).graph;
  expect(() => f.select(runtimeGraph)).toThrow('SELECTED_IMPLEMENTATION_GRAPH_BINDINGS_INVALID');
  expect(() => f.select(runtimeGraph, { NEUTRAL_CREDENTIAL_POSTGRES_CONTEXT: 'foreign-daemon' }))
    .toThrow('SELECTED_IMPLEMENTATION_GRAPH_BINDINGS_INVALID');
  const runtimeSelection = f.select(runtimeGraph, configuration);
  expect(runtimeSelection.graphDigest).toBe(digestApplicationDeploymentValue(runtimeGraph));
  expect(runtimeSelection.graphDigest).not.toBe(f.selection.graphDigest);
  const proof = issueApplicationLocalPrivateCredentials({ selection: runtimeSelection, implementationId: f.member.id });
  expect(proof?.graphDigest).toBe(runtimeSelection.graphDigest);
  if (!proof) throw new Error('Missing typed graph credential proof');
  expect(() => validateApplicationLocalPrivateCredentials(proof, { ...f.context, graphDigest: runtimeSelection.graphDigest })).not.toThrow();
  expect(() => validateApplicationLocalPrivateCredentials(proof, f.context)).toThrow('PROOF_MISMATCH');
});
