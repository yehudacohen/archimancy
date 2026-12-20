import { applicationRuntimeArtifactId, applicationRuntimeEndpointEnvironmentName } from '@archimancy/deployment-contract';
import type { ApplicationProviderPrivateRuntimeContract } from '@archimancy/core';
import { resolveApplicationLocalPrivateConfiguration } from '../../deployment-compiler/src/local-private-configuration.js';
import * as Redacted from 'effect/Redacted';
import { mkdtemp, readFile, realpath, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { compileLocalRuntimeWorkloadContributions } from '@archimancy/deployment-compiler/selected-local-alchemy-plan';
import { localRuntimeWorkloadFixture } from '../../deployment-compiler/test/fixtures/local-runtime-workloads.js';
import { createLocalApplicationEnvironment } from '../src/local-application-environment.js';
import { applicationLocalPostgresRuntimeBindingCapability } from '../src/local-postgres-connection.js';
import { createApplicationLocalHatchetArtifacts, readApplicationLocalHatchetArtifacts } from '../src/local-hatchet-artifacts.js';
import { createApplicationLocalS3Artifacts } from '../src/local-s3-artifacts.js';
import { completeSyntheticLocalHatchetBootstrap } from './fixtures/local-hatchet-private-artifacts.js';
import { localRuntimeStateScopeFixture } from './fixtures/local-runtime-state-scope.js';

function fixture(options?: Parameters<typeof localRuntimeWorkloadFixture>[2]) {
  const input = localRuntimeWorkloadFixture(undefined, undefined, options);
  const workloads = compileLocalRuntimeWorkloadContributions({ ...input, artifacts: [{ ...input.artifact,
    frameworkCredentials: [{ kind: 'context', environmentName: 'ARCHIMANCY_CONTEXT_SECRET' },
      { kind: 'http-context', environmentName: 'ARCHIMANCY_HTTP_CONTEXT_SECRET' },
      ...(input.artifact.frameworkCredentials ?? []).filter(credential => credential.kind.startsWith('runtime-secret-'))] }] });
  const implementationId = workloads.connections[0]?.implementationId;
  if (!implementationId) throw new Error('Missing fixture native binding');
  const native = new Map([[implementationId, applicationLocalPostgresRuntimeBindingCapability({ role: 'archimancy_runtime',
    hostname: '127.0.0.1', port: 24339, connection: Redacted.make('postgresql://inert-runtime@127.0.0.1:24339/archimancy') })]]);
  return { input, workloads, native, environment: createLocalApplicationEnvironment(native, undefined, undefined, undefined, localRuntimeStateScopeFixture(input.plan)) };
}

it('hydrates only exact compiler slots from the selected restricted binding and allocated listener', async () => {
  const { workloads, environment } = fixture();
  environment.select(workloads);
  const process = workloads.processes[0];
  if (!process) throw new Error('Missing fixture process');
  const values = await environment.resolve(process.props);
  expect(Object.keys(values).sort()).toEqual([...process.props.environmentNames]);
  expect(values.PORT).toBe('24340');
  expect(values.ARCHIMANCY_CONTEXT_SECRET).toBe(values.ARCHIMANCY_HTTP_CONTEXT_SECRET);
  expect(values.ARCHIMANCY_CONTEXT_SECRET).toHaveLength(43);
  // The workload connects as its own login role, never the shared runtime role.
  const connection = workloads.connections[0];
  if (!connection) throw new Error('Missing fixture connection');
  const url = new URL(values[connection.connectionEnvName] ?? 'postgresql://missing');
  const [role] = environment.workloadRoles(workloads, connection.implementationId);
  expect(url.username).toBe(role?.role);
  expect(url.username).toMatch(/^archimancy_w_[a-f0-9]{24}$/u);
  expect(decodeURIComponent(url.password)).toBe(role?.password);
  expect(`${url.host}${url.pathname}`).toBe('127.0.0.1:24339/archimancy');
  expect(role?.tables).toContainEqual({ schema: 'public', table: 'items', access: 'read' });
  expect(values).not.toHaveProperty('AWS_SECRET_ACCESS_KEY');
  expect(JSON.stringify(workloads)).not.toContain('inert-runtime@');
});

it('keeps each workload role password in the retained state scope across reopens', async () => {
  const { input, workloads, native } = fixture();
  const owner = await realpath(await mkdtemp(join(tmpdir(), 'neutral-api-owner-')));
  const scope = { root: owner, application: input.plan.application, profile: input.plan.profile.id };
  try {
    const first = createLocalApplicationEnvironment(native, undefined, undefined, undefined, scope);
    const reopened = createLocalApplicationEnvironment(native, undefined, undefined, undefined, { ...scope });
    const implementationId = workloads.connections[0]?.implementationId ?? 'missing';
    const roles = first.workloadRoles(workloads, implementationId);
    expect(roles).toHaveLength(1);
    expect(reopened.workloadRoles(workloads, implementationId)).toEqual(roles);
    expect(first.deferredWorkloadRoles(workloads, implementationId)).toEqual([]);
  } finally { await rm(owner, { recursive: true, force: true }); }
});

it('binds mutable state and framework keys to a captured API application/profile scope across generations and reopens', async () => {
  const { input, workloads, native } = fixture({ localActors: true, localSchedules: true });
  const owner = await realpath(await mkdtemp(join(tmpdir(), 'neutral-api-owner-')));
  const scope = { root: owner, application: input.plan.application, profile: input.plan.profile.id };
  const environment = createLocalApplicationEnvironment(native, undefined, undefined, undefined, scope);
  const reopened = createLocalApplicationEnvironment(native, undefined, undefined, undefined, { ...scope });
  scope.root = '/private/inert/unselected'; scope.application = 'unselected'; scope.profile = 'unselected';
  vi.stubEnv('ARCHIMANCY_ACTOR_STATE_PATH', '/private/ambient/actors.json');
  vi.stubEnv('ARCHIMANCY_SCHEDULE_STATE_PATH', '/private/ambient/schedules.json');
  try {
    const original = workloads.processes[0];
    if (!original) throw new Error('Missing fixture receiver');
    environment.select(workloads); reopened.select(workloads);
    const before = await environment.resolve(original.props);
    expect(before.ARCHIMANCY_ACTOR_STATE_PATH?.startsWith(join(owner, 'application-runtime-state') + '/')).toBe(true);
    expect(before.ARCHIMANCY_ACTOR_STATE_PATH).toMatch(/\/application-runtime-state\/[a-f0-9]{64}\/actors\.json$/u);
    expect(before.ARCHIMANCY_SCHEDULE_STATE_PATH).toBe(before.ARCHIMANCY_ACTOR_STATE_PATH?.replace(/actors\.json$/u, 'schedules.json'));
    const afterReopen = await reopened.resolve(original.props);
    expect(afterReopen.ARCHIMANCY_ACTOR_STATE_PATH).toBe(before.ARCHIMANCY_ACTOR_STATE_PATH);
    // A reopen against the same retained scope keeps the signing keys, so
    // cursors and signed references issued before the stop stay valid.
    expect(afterReopen.ARCHIMANCY_CONTEXT_SECRET).toBe(before.ARCHIMANCY_CONTEXT_SECRET);
    const retained = join(String(before.ARCHIMANCY_ACTOR_STATE_PATH).replace(/\/actors\.json$/u, ''), 'framework-credentials.json');
    expect((await stat(retained)).mode & 0o777).toBe(0o600);
    expect(await readFile(retained, 'utf8')).toContain(String(before.ARCHIMANCY_CONTEXT_SECRET));
    const updated = compileLocalRuntimeWorkloadContributions({ ...input, artifacts: [{ ...original.artifact,
      source: '/private/inert/next-generation/receiver.mjs', digest: `sha256:${'f'.repeat(64)}` }] });
    const next = updated.processes[0];
    if (!next) throw new Error('Missing updated receiver');
    environment.select(updated);
    expect((await environment.resolve(next.props)).ARCHIMANCY_ACTOR_STATE_PATH).toBe(before.ARCHIMANCY_ACTOR_STATE_PATH);
    expect((await environment.resolve(original.props)).ARCHIMANCY_ACTOR_STATE_PATH).toBe(before.ARCHIMANCY_ACTOR_STATE_PATH);
    const another = createLocalApplicationEnvironment(native, undefined, undefined, undefined,
      { root: owner, application: 'another-application', profile: input.plan.profile.id });
    another.select(workloads);
    const other = await another.resolve(original.props);
    expect(other.ARCHIMANCY_ACTOR_STATE_PATH).not.toBe(before.ARCHIMANCY_ACTOR_STATE_PATH);
    expect(other.ARCHIMANCY_CONTEXT_SECRET).not.toBe(before.ARCHIMANCY_CONTEXT_SECRET);
    expect(Object.keys(before).sort()).toEqual([...original.props.environmentNames]);
  } finally { vi.unstubAllEnvs(); await rm(owner, { recursive: true, force: true }); }
});

it('refuses missing or mismatched mutable-state scope before private credential reads', () => {
  const { workloads, native, input } = fixture({ localActors: true });
  const read = vi.fn(async () => ({ values: {}, sources: [] }));
  const missing = createLocalApplicationEnvironment(native, undefined, undefined, read);
  const wrongProfile = createLocalApplicationEnvironment(native, undefined, undefined, read,
    { root: '/private/inert/api-owner', application: input.plan.application, profile: 'other' });
  for (const environment of [missing, wrongProfile]) {
    expect(() => environment.select(workloads)).toThrow('STATE_SCOPE_UNRESOLVED');
    expect(environment.current()).toBeUndefined();
  }
  expect(read).not.toHaveBeenCalled();
});

it('does not invoke state-scope accessors, proxy traps or accept noncanonical owner roots', () => {
  let reads = 0;
  const scope = { root: '/private/inert/api-owner', application: 'neutral-app', profile: 'local' };
  const getter = { ...scope, get application(): string { reads++; throw new Error('UNEXPECTED_SCOPE_READ'); } };
  const proxy = new Proxy(scope, { getPrototypeOf() { reads++; throw new Error('UNEXPECTED_SCOPE_TRAP'); } });
  for (const candidate of [getter, proxy, { ...scope, root: '/' }, { ...scope, root: 'relative' },
    { ...scope, root: '/private/inert/../api-owner' }, { ...scope, profile: '' }, { ...scope, extra: 'unselected' }]) {
    expect(() => createLocalApplicationEnvironment(new Map(), undefined, undefined, undefined, candidate)).toThrow('STATE_SCOPE_INVALID');
  }
  expect(reads).toBe(0);
});

it('hydrates the selected profile required by generated constructors, never an ambient variant', async () => {
  const { input, workloads, environment } = fixture();
  const process = workloads.processes[0];
  if (!process) throw new Error('Missing fixture process');
  vi.stubEnv('ARCHIMANCY_PROFILE_VARIANT', 'unselected-ambient-profile');
  try {
    environment.select(workloads);
    const values = await environment.resolve(process.props);
    expect(process.props.environmentNames).toContain('ARCHIMANCY_PROFILE_VARIANT');
    expect(values.ARCHIMANCY_PROFILE_VARIANT).toBe(input.plan.profile.id);
    const clone = structuredClone(workloads);
    expect(() => environment.select(clone)).toThrow('AUTHORITY_INVALID');
  } finally { vi.unstubAllEnvs(); }
});

it('keeps old generation resolution correct while sharing framework authority across root updates', async () => {
  const { input, workloads, environment } = fixture();
  const original = workloads.processes[0];
  if (!original) throw new Error('Missing fixture process');
  environment.select(workloads);
  const before = await environment.resolve(original.props);
  const updated = compileLocalRuntimeWorkloadContributions({ ...input, artifacts: [{ ...original.artifact,
    source: '/private/inert/updated-receiver.mjs', digest: `sha256:${'f'.repeat(64)}` }] });
  environment.select(updated);
  const next = updated.processes[0];
  if (!next) throw new Error('Missing updated process');
  expect(await environment.resolve(original.props)).toEqual(before);
  expect((await environment.resolve(next.props)).ARCHIMANCY_CONTEXT_SECRET).toBe(before.ARCHIMANCY_CONTEXT_SECRET);
});

it('refuses cloned issuance, unknown process declarations and missing native readiness', async () => {
  const { workloads, native, environment } = fixture();
  expect(() => environment.select(structuredClone(workloads))).toThrow('AUTHORITY_INVALID');
  environment.select(workloads);
  const process = workloads.processes[0];
  if (!process) throw new Error('Missing fixture process');
  await expect(environment.resolve({ ...process.props, configurationDigest: `sha256:${'0'.repeat(64)}` }))
    .rejects.toThrow('AUTHORITY_INVALID');
  native.clear();
  await expect(environment.resolve(process.props)).rejects.toThrow('DATABASE_UNREADY');
});

it('hydrates only the compiler-selected managed event transport, not ambient broker configuration', async () => {
  const input = localRuntimeWorkloadFixture(undefined, undefined, { managedEvents: true });
  const workloads = compileLocalRuntimeWorkloadContributions(input);
  const { native } = fixture();
  const environment = createLocalApplicationEnvironment(native, undefined, undefined, undefined, localRuntimeStateScopeFixture(input.plan));
  environment.select(workloads);
  const process = workloads.processes[0];
  if (!process) throw new Error('Missing issued process');
  const values = await environment.resolve(process.props);
  expect(values.ARCHIMANCY_NATS_SERVERS).toBe('["nats://127.0.0.1:24222"]');
  expect(values.ARCHIMANCY_NATS_STREAM).toBe('ARCHIMANCY_EVENTS');
  expect(values.ARCHIMANCY_NATS_SUBJECT_PREFIX).toBe('archimancy');
  expect(values).not.toHaveProperty('ARCHIMANCY_NATS_TOKEN');
});

it('hydrates an external provider\'s issuer-resolved settings from the issued contract, never an ambient value', async () => {
  const input = localRuntimeWorkloadFixture(undefined, undefined, { externalIdentity: true });
  const provider = input.graph.nodes.find(node => node.kind === 'provider' && node.interface === 'IdentityProvider');
  const identity = input.plan.implementations.find(value => value.identity.provider.export === 'Identity.external');
  if (!provider || !identity) throw new Error('Missing fixture external identity');
  // typecast: a declared index contract is the narrowest graph reference to one provider node.
  const reference = { id: 'index.identity', kind: 'index', provider: { nodeId: provider.id } } as unknown as typeof provider;
  const workloads = compileLocalRuntimeWorkloadContributions({ ...input,
    graph: { ...input.graph, nodes: [...input.graph.nodes, reference] },
    artifacts: [{ ...input.artifact, executionNodeIds: [...(input.artifact.executionNodeIds ?? []), reference.id] }],
    externalConfiguration: [{ implementationId: identity.id, environment: [
      { name: 'INERT_IDENTITY_ISSUER', value: 'https://issuer.inert.example/' },
      { name: 'INERT_IDENTITY_TENANT', value: 'inert-tenant' }] }] });
  const process = workloads.processes[0];
  const implementationId = workloads.connections[0]?.implementationId;
  if (!process || !implementationId) throw new Error('Missing fixture process');
  const environment = createLocalApplicationEnvironment(new Map([[implementationId, applicationLocalPostgresRuntimeBindingCapability({ role: 'archimancy_runtime',
    hostname: '127.0.0.1', port: 24339, connection: Redacted.make('postgresql://inert-runtime@127.0.0.1:24339/archimancy') })]]), undefined, undefined, undefined, localRuntimeStateScopeFixture(input.plan));
  vi.stubEnv('INERT_IDENTITY_ISSUER', 'https://ambient.inert.example/');
  try {
    environment.select(workloads);
    const values = await environment.resolve(process.props);
    expect(Object.keys(values).sort()).toEqual([...process.props.environmentNames]);
    expect(values.INERT_IDENTITY_ISSUER).toBe('https://issuer.inert.example/');
    // Issuer-resolved settings are declared non-secret: never in the redaction set.
    expect(process.props.sensitiveEnvironmentNames).not.toContain('INERT_IDENTITY_ISSUER');
    expect(process.props.sensitiveEnvironmentNames).not.toContain('INERT_IDENTITY_TENANT');
    expect(environment.redactedValues(process.props)).toEqual({});
    expect(values.INERT_IDENTITY_TENANT).toBe('inert-tenant');
  } finally { vi.unstubAllEnvs(); }
});

it('hydrates an in-process provider\'s literal callable runtime environment from the issued contract, never an ambient value', async () => {
  const input = localRuntimeWorkloadFixture(undefined, undefined, { callableRuntimes: [
    { env: { INERT_CALLABLE_MODE: 'deterministic', INERT_CALLABLE_FIXTURES: '[]' } }] });
  const provider = input.graph.nodes.find(node => node.kind === 'provider' && node.interface === 'InertCallable0');
  if (!provider) throw new Error('Missing fixture callable provider');
  // typecast: a declared index contract is the narrowest graph reference to one provider node.
  const reference = { id: 'index.callable', kind: 'index', provider: { nodeId: provider.id } } as unknown as typeof provider;
  const workloads = compileLocalRuntimeWorkloadContributions({ ...input,
    graph: { ...input.graph, nodes: [...input.graph.nodes, reference] },
    artifacts: [{ ...input.artifact, executionNodeIds: [...(input.artifact.executionNodeIds ?? []), reference.id] }] });
  const process = workloads.processes[0];
  const implementationId = workloads.connections[0]?.implementationId;
  if (!process || !implementationId) throw new Error('Missing fixture process');
  const environment = createLocalApplicationEnvironment(new Map([[implementationId, applicationLocalPostgresRuntimeBindingCapability({ role: 'archimancy_runtime',
    hostname: '127.0.0.1', port: 24339, connection: Redacted.make('postgresql://inert-runtime@127.0.0.1:24339/archimancy') })]]), undefined, undefined, undefined, localRuntimeStateScopeFixture(input.plan));
  vi.stubEnv('INERT_CALLABLE_MODE', 'ambient');
  try {
    environment.select(workloads);
    const values = await environment.resolve(process.props);
    expect(Object.keys(values).sort()).toEqual([...process.props.environmentNames]);
    expect(values.INERT_CALLABLE_MODE).toBe('deterministic');
    expect(values.INERT_CALLABLE_FIXTURES).toBe('[]');
  } finally { vi.unstubAllEnvs(); }
});

it('keeps declared non-secret private configuration outside every child environment slot and the redaction set', async () => {
  const runtime: ApplicationProviderPrivateRuntimeContract = {
    apiVersion: 'archimancy.providerRuntime/v1alpha1', implementation: 'inert-external-identity',
    construct: { source: '() => { throw new Error("Authoring only"); }' }, validate: { source: '() => true' },
    credentials: [], postgres: [], configuration: [{ alias: 'issuer', reference: 'NEUTRAL_PRIVATE_ISSUER', valueType: 'url', required: true }],
    isolation: { secretDelivery: 'readOnlyVolume', construction: 'selectedWorkloadOnly', publicContractExposure: 'none' },
  };
  const input = localRuntimeWorkloadFixture(undefined, undefined, {
    externalIdentity: true, externalIdentityRuntime: runtime, externalIdentityEnvironment: false,
  });
  const identity = input.plan.implementations.find(member => member.identity.provider.export === 'Identity.external');
  const provider = input.graph.nodes.find(node => node.kind === 'provider' && node.interface === 'IdentityProvider');
  if (!identity || !provider) throw new Error('Missing exact private identity');
  const proof = resolveApplicationLocalPrivateConfiguration(identity, { NEUTRAL_PRIVATE_ISSUER: 'https://private.example.invalid' });
  if (!proof) throw new Error('Missing selected configuration proof');
  const workloads = compileLocalRuntimeWorkloadContributions({ ...input, privateConfiguration: [proof],
    artifacts: [{ ...input.artifact, executionNodeIds: [...(input.artifact.executionNodeIds ?? []), provider.id] }] });
  const { native } = fixture();
  const environment = createLocalApplicationEnvironment(native, undefined, undefined, undefined, localRuntimeStateScopeFixture(input.plan));
  environment.select(workloads);
  const process = workloads.processes[0];
  if (!process) throw new Error('Missing exact compiled process');
  const values = await environment.resolve(process.props);
  expect(values).not.toHaveProperty('NEUTRAL_PRIVATE_ISSUER');
  expect(process.props.environmentNames).not.toContain('NEUTRAL_PRIVATE_ISSUER');
  expect(environment.redactedValues(process.props)).toEqual({});
});


it('hydrates the reserved workflow SignalStore slot from the same selected restricted capability, never ambient URI', async () => {
  const input = localRuntimeWorkloadFixture();
  // typecast: preserve the compiler workflow artifact role discriminator.
  const baseline = compileLocalRuntimeWorkloadContributions(input);
  const signalSlot = baseline.connections[0]?.connectionEnvName;
  if (!signalSlot) throw new Error('Missing selected fixture database slot');
  // typecast: preserve the compiler workflow artifact discriminator.
  const artifact = { ...input.artifact, role: 'workflow' as const, signalDatabaseConnectionEnvName: signalSlot };
  const workloads = compileLocalRuntimeWorkloadContributions({ ...input, artifacts: [artifact], ports: [{ artifactId: applicationRuntimeArtifactId(artifact), port: 24340 }] });
  const { native } = fixture(); const environment = createLocalApplicationEnvironment(native, undefined, undefined, undefined, localRuntimeStateScopeFixture(input.plan));
  vi.stubEnv('ARCHIMANCY_SIGNAL_DATABASE_URL', 'postgresql://unselected-private-ambient');
  try {
    environment.select(workloads); const process = workloads.processes[0];
    if (!process) throw new Error('Missing selected process');
    const values = await environment.resolve(process.props);
    const canonical = workloads.connections.find(value => value.connectionEnvName !== 'ARCHIMANCY_SIGNAL_DATABASE_URL');
    if (!canonical) throw new Error('Missing canonical connection');
    expect(values.ARCHIMANCY_SIGNAL_DATABASE_URL).toBe(values[canonical.connectionEnvName]);
    expect(values.ARCHIMANCY_SIGNAL_DATABASE_URL).not.toContain('unselected-private-ambient');
    expect(process.props.sensitiveEnvironmentNames).toContain('ARCHIMANCY_SIGNAL_DATABASE_URL');
    native.clear(); await expect(environment.resolve(process.props)).rejects.toThrow('DATABASE_UNREADY');
  } finally { vi.unstubAllEnvs(); }
});


it('projects one selected receiver origin and the same internal authority to a registered remote caller, never ambient DNS', async () => {
  const { input, native } = fixture();
  const nodeId = input.artifact.databaseConsumerNodeIds?.[0];
  if (!nodeId) throw new Error('Missing genuine receiver member');
  const environmentName = applicationRuntimeEndpointEnvironmentName(nodeId);
  const frameworkCredentials = [{ kind: 'internal-operation' as const, environmentName: 'ARCHIMANCY_INTERNAL_OPERATION_SECRET' }];
  const receiver = { ...input.artifact, nodeId, name: 'neutral-control', executionNodeIds: [nodeId], frameworkCredentials };
  const caller = { ...input.artifact, frameworkCredentials, runtimeEndpoints: [{ nodeId, environmentName }],
    requiredNativeEnvironment: { apiVersion: 'archimancy.requiredNativeEnvironment/v1alpha1' as const,
      coverage: 'compiler-registered-readers' as const, environmentNames: ['ARCHIMANCY_INTERNAL_OPERATION_SECRET', environmentName] } };
  const workloads = compileLocalRuntimeWorkloadContributions({ ...input, artifacts: [caller, receiver],
    ports: [...input.ports, { artifactId: applicationRuntimeArtifactId(receiver), port: 24401 }] });
  const environment = createLocalApplicationEnvironment(native, undefined, undefined, undefined, localRuntimeStateScopeFixture(input.plan)); environment.select(workloads);
  const callerProcess = workloads.processes.find(process => process.artifact.nodeId === caller.nodeId);
  const receiverProcess = workloads.processes.find(process => process.artifact.nodeId === receiver.nodeId);
  if (!callerProcess || !receiverProcess) throw new Error('Missing issued receiver pair');
  vi.stubEnv(environmentName, 'http://foreign.invalid:8080');
  try {
    const call = await environment.resolve(callerProcess.props), serve = await environment.resolve(receiverProcess.props);
    expect(call[environmentName]).toBe('http://127.0.0.1:24401');
    expect(call.ARCHIMANCY_INTERNAL_OPERATION_SECRET === serve.ARCHIMANCY_INTERNAL_OPERATION_SECRET).toBe(true);
    expect(call.ARCHIMANCY_INTERNAL_OPERATION_SECRET).toHaveLength(43);
    expect(new URL('/__archimancy/v1/internal/schedules/manage', call[environmentName]).href)
      .toBe('http://127.0.0.1:24401/__archimancy/v1/internal/schedules/manage');
  } finally { vi.unstubAllEnvs(); }
});

// A Local workflow or job worker signs task queries with the gateway's
// task-query authority; the gateway verifies with its task-query context key.
it('gives a task worker the same task-query key the gateway verifies with', async () => {
  const input = localRuntimeWorkloadFixture();
  const authority = `ARCHIMANCY_TASK_QUERY_AUTHORITY_${'A'.repeat(64)}`;
  const workloads = compileLocalRuntimeWorkloadContributions({ ...input, artifacts: [{ ...input.artifact,
    frameworkCredentials: [{ kind: 'task-query-context', environmentName: 'ARCHIMANCY_TASK_QUERY_CONTEXT_SECRET' },
      { kind: 'task-query-authority', environmentName: authority },
      { kind: 'agent-query-context', environmentName: 'ARCHIMANCY_AGENT_QUERY_CONTEXT_SECRET' }] }] });
  const implementationId = workloads.connections[0]?.implementationId;
  if (!implementationId) throw new Error('Missing fixture native binding');
  const native = new Map([[implementationId, applicationLocalPostgresRuntimeBindingCapability({ role: 'archimancy_runtime',
    hostname: '127.0.0.1', port: 24339, connection: Redacted.make('postgresql://inert-runtime@127.0.0.1:24339/archimancy') })]]);
  const environment = createLocalApplicationEnvironment(native, undefined, undefined, undefined, localRuntimeStateScopeFixture(input.plan));
  environment.select(workloads);
  const process = workloads.processes[0];
  if (!process) throw new Error('Missing fixture process');
  const values = await environment.resolve(process.props);
  expect(values.ARCHIMANCY_TASK_QUERY_CONTEXT_SECRET).toHaveLength(43);
  expect(values[authority]).toBe(values.ARCHIMANCY_TASK_QUERY_CONTEXT_SECRET);
  expect(values.ARCHIMANCY_AGENT_QUERY_CONTEXT_SECRET).toBe(values.ARCHIMANCY_TASK_QUERY_CONTEXT_SECRET);
});

it('gives a runtime secret reader workload the key file under the retained state scope', async () => {
  const runtime: ApplicationProviderPrivateRuntimeContract = {
    apiVersion: 'archimancy.providerRuntime/v1alpha1', implementation: 'inert-external-identity',
    construct: { source: '() => { throw new Error("Inert constructor"); }' },
    validate: { source: '() => { throw new Error("Inert validator"); }' },
    credentials: [], postgres: [],
    isolation: { secretDelivery: 'readOnlyVolume', construction: 'selectedWorkloadOnly', publicContractExposure: 'none' },
  };
  const { input, workloads, native } = fixture({ externalIdentity: true, externalIdentityRuntime: runtime,
    externalIdentityEnvironment: false, runtimeSecretReader: true });
  const owner = await realpath(await mkdtemp(join(tmpdir(), 'neutral-secret-owner-')));
  try {
    const environment = createLocalApplicationEnvironment(native, undefined, undefined, undefined,
      { root: owner, application: input.plan.application, profile: input.plan.profile.id });
    environment.select(workloads);
    const process = workloads.processes[0];
    if (!process) throw new Error('Missing fixture process');
    const values = await environment.resolve(process.props);
    expect(values.ARCHIMANCY_RUNTIME_SECRET_KEYS_PATH)
      .toMatch(/\/application-runtime-state\/[a-f0-9]{64}\/runtime-secret-keys\.json$/u);
    expect(values.ARCHIMANCY_RUNTIME_SECRET_KEYS_PATH?.startsWith(join(owner, 'application-runtime-state') + '/')).toBe(true);
  } finally {
    await rm(owner, { recursive: true, force: true });
  }
});

it('delivers retained per-secret request keys and hands the same keys to the privileged setup of the secret database', async () => {
  const runtime: ApplicationProviderPrivateRuntimeContract = {
    apiVersion: 'archimancy.providerRuntime/v1alpha1', implementation: 'inert-external-identity',
    construct: { source: '() => { throw new Error("Inert constructor"); }' },
    validate: { source: '() => { throw new Error("Inert validator"); }' },
    credentials: [], postgres: [],
    isolation: { secretDelivery: 'readOnlyVolume', construction: 'selectedWorkloadOnly', publicContractExposure: 'none' },
  };
  const { input, workloads, native } = fixture({ externalIdentity: true, externalIdentityRuntime: runtime,
    externalIdentityEnvironment: false, runtimeSecretReader: true, runtimeSecretWriter: true });
  const owner = await realpath(await mkdtemp(join(tmpdir(), 'neutral-secret-keys-')));
  try {
    const scope = { root: owner, application: input.plan.application, profile: input.plan.profile.id };
    const process = workloads.processes[0];
    const database = workloads.connections.find(connection => connection.connectionEnvName === 'ARCHIMANCY_RUNTIME_SECRET_INERT_SIGNING_KEY_DATABASE_URL');
    if (!process || !database) throw new Error('Missing fixture process or secret connection');
    const first = createLocalApplicationEnvironment(native, undefined, undefined, undefined, scope);
    first.select(workloads);
    const values = await first.resolve(process.props);
    const writer = values.ARCHIMANCY_RUNTIME_SECRET_INERT_SIGNING_KEY_WRITER_KEY;
    const custodian = values.ARCHIMANCY_RUNTIME_SECRET_INERT_SIGNING_KEY_CUSTODIAN_KEY;
    expect(writer).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    expect(custodian).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    expect(writer).not.toBe(custodian);
    expect(first.runtimeSecretRequestKeys(workloads, database.implementationId)).toEqual([{ secret: 'inert-signing-key',
      writerKey: Buffer.from(writer ?? '', 'base64url'), custodianKey: Buffer.from(custodian ?? '', 'base64url') }]);
    expect(first.runtimeSecretRequestKeys(workloads, 'other-database')).toEqual([]);
    // A reopened lifetime keeps the keys the database rows were made with.
    const reopened = createLocalApplicationEnvironment(native, undefined, undefined, undefined, scope);
    reopened.select(workloads);
    const again = await reopened.resolve(process.props);
    expect(again.ARCHIMANCY_RUNTIME_SECRET_INERT_SIGNING_KEY_WRITER_KEY).toBe(writer);
    expect(again.ARCHIMANCY_RUNTIME_SECRET_INERT_SIGNING_KEY_CUSTODIAN_KEY).toBe(custodian);
  } finally {
    await rm(owner, { recursive: true, force: true });
  }
});

it('forwards explicit AWS STS profile and INI paths for aws-sts workloads alongside local object storage without leaking static host credentials', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-aws-sts-env-')));
  try {
    const objectDir = join(root, 'objects');
    const hatchetDir = join(root, 'hatchet');
    const input = localRuntimeWorkloadFixture(undefined, undefined, {
      nativeWorkflow: true,
      workflowHttpCaller: false,
      managedObjects: true,
      objectArtifactDirectory: objectDir,
      hatchetArtifactDirectory: hatchetDir,
      externalAI: 'aws-sts',
    });
    const worker = input.graph.nodes.find(node => node.kind === 'workflowWorker');
    const tasks = input.graph.nodes.filter(node => node.kind === 'taskHandler');
    const objectStore = input.graph.nodes.find(node => node.kind === 'objectStore');
    if (!worker || tasks.length === 0 || !objectStore) throw new Error('Expected workflow worker, task handlers, and object store');
    const workerArtifact = {
      ...input.artifact,
      nodeId: worker.id,
      name: 'inert-worker',
      role: 'workflow' as const,
      source: '/private/inert/worker.mjs',
      executionNodeIds: [worker.id, ...tasks.map(task => task.id), objectStore.id],
      databaseConsumerNodeIds: [],
      frameworkCredentials: [],
    };
    const workerId = applicationRuntimeArtifactId(workerArtifact);
    const workloads = compileLocalRuntimeWorkloadContributions({
      ...input,
      artifacts: [input.artifact, workerArtifact],
      ports: [...input.ports, { artifactId: workerId, port: 24342 }],
    });
    const workerProcess = workloads.processes.find(process => process.artifact.nodeId === worker.id);
    if (!workerProcess) throw new Error('Missing worker process');
    const dbId = workloads.connections[0]?.implementationId;
    const s3Entry = workloads.objectStores?.find(entry => entry.workloadIdentity === workerProcess.nodeId);
    const workflowEntry = workloads.workflows?.find(entry => entry.workloadIdentity === workerProcess.nodeId);
    if (!dbId || !s3Entry || !workflowEntry) throw new Error('Missing database, object store, or workflow binding');
    const native = new Map([[dbId, applicationLocalPostgresRuntimeBindingCapability({
      role: 'archimancy_runtime',
      hostname: '127.0.0.1',
      port: 24339,
      connection: Redacted.make('postgresql://inert-runtime@127.0.0.1:24339/archimancy'),
    })]]);
    const s3Capability = await createApplicationLocalS3Artifacts(objectDir, async () => {});
    const hatchetInput = {
      directory: hatchetDir,
      databaseHost: 'hatchet-db',
      databaseName: 'hatchet',
      databaseUser: 'hatchet',
      tenantId: '707d0855-80ab-4e1f-a156-f1c4546cbf52',
      apiOrigin: 'http://127.0.0.1:24440',
      grpcHostPort: '127.0.0.1:24441',
      tokenLifetimeSeconds: 3600,
      databasePool: { max: 2, queueMax: 2, ddlMax: 1 },
    };
    await createApplicationLocalHatchetArtifacts(hatchetInput, async () => {});
    await completeSyntheticLocalHatchetBootstrap(hatchetInput);
    const hatchetCapability = await readApplicationLocalHatchetArtifacts(hatchetInput, async () => {});
    const objects = new Map([[s3Entry.implementationId, s3Capability]]);
    const workflows = new Map([[workflowEntry.implementationId, hatchetCapability]]);
    const hostEnv = {
      AWS_PROFILE: 'neutral-agent-profile',
      HOME: '/private/inert/home',
      PATH: '/opt/custom/bin:/usr/bin:/bin',
      AWS_CONFIG_FILE: '/private/inert/aws/config',
      AWS_SHARED_CREDENTIALS_FILE: '/private/inert/aws/credentials',
      ANTHROPIC_API_KEY: 'sk-must-never-leak',
      AWS_ACCESS_KEY_ID: 'host-static-must-never-leak',
    };
    const environment = createLocalApplicationEnvironment(
      native,
      objects,
      workflows,
      undefined,
      localRuntimeStateScopeFixture(input.plan),
      undefined,
      hostEnv,
    );
    environment.select(workloads);
    const values = await environment.resolve(workerProcess.props);
    expect(Object.keys(values).sort()).toEqual([...workerProcess.props.environmentNames]);
    expect(values.ARCHIMANCY_AWS_STS_PROFILE).toBe('neutral-agent-profile');
    expect(values.HOME).toBe('/private/inert/home');
    expect(values.PATH).toBe('/opt/custom/bin:/usr/bin:/bin');
    expect(values.AWS_CONFIG_FILE).toBe('/private/inert/aws/config');
    expect(values.AWS_SHARED_CREDENTIALS_FILE).toBe('/private/inert/aws/credentials');
    // Local S3 keeps its own object-storage keys while STS profile stays separate and static host keys never leak.
    expect(values.AWS_ACCESS_KEY_ID).toBe(s3Capability.credentials().accessKeyId);
    expect(values.AWS_SECRET_ACCESS_KEY).toBe(s3Capability.credentials().secretAccessKey);
    expect(values.AWS_ACCESS_KEY_ID).not.toBe('host-static-must-never-leak');
    expect(values).not.toHaveProperty('ANTHROPIC_API_KEY');
    // Explicit ARCHIMANCY_AWS_STS_PROFILE overrides ambient AWS_PROFILE.
    const explicitEnvironment = createLocalApplicationEnvironment(
      native,
      objects,
      workflows,
      undefined,
      localRuntimeStateScopeFixture(input.plan),
      undefined,
      { ...hostEnv, ARCHIMANCY_AWS_STS_PROFILE: 'explicit-sts-profile' },
    );
    explicitEnvironment.select(workloads);
    const explicitValues = await explicitEnvironment.resolve(workerProcess.props);
    expect(explicitValues.ARCHIMANCY_AWS_STS_PROFILE).toBe('explicit-sts-profile');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('binds ARCHIMANCY_LAKEHOUSE_STATE_ROOT to the API runtime state scope and refuses missing scope', async () => {
  const base = localRuntimeWorkloadFixture();
  const baseProvider = base.graph.nodes.find(node => node.kind === 'provider');
  if (!baseProvider || baseProvider.kind !== 'provider') throw new Error('Missing fixture provider');
  const input = {
    ...base,
    graph: {
      ...base.graph,
      nodes: [
        ...base.graph.nodes,
        {
          ...baseProvider,
          id: 'provider.lakehouse.neutral-history',
          interface: 'LakehouseDataset' as const,
          implementation: 'duckdb-dataset',
          name: 'neutral-history',
          config: { qualification: { name: 'neutral-history' }, kind: 'duckdb-dataset', root: '.archimancy/state/lakehouse/neutral-history' },
        },
      ],
    },
  };
  const workloads = compileLocalRuntimeWorkloadContributions(input);
  const target = workloads.processes[0];
  if (!target) throw new Error('Missing fixture process');
  expect(target.props.environmentNames).toContain('ARCHIMANCY_LAKEHOUSE_STATE_ROOT');
  const native = new Map(workloads.connections.map(connection => [
    connection.implementationId,
    applicationLocalPostgresRuntimeBindingCapability({
      role: 'archimancy_runtime',
      hostname: '127.0.0.1',
      port: 24339,
      connection: Redacted.make('postgresql://inert-runtime@127.0.0.1:24339/archimancy'),
    }),
  ]));
  const missingScope = createLocalApplicationEnvironment(native);
  expect(() => missingScope.select(workloads)).toThrow('LOCAL_APPLICATION_ENVIRONMENT_STATE_SCOPE_UNRESOLVED');
  const owner = await realpath(await mkdtemp(join(tmpdir(), 'neutral-lakehouse-scope-')));
  vi.stubEnv('ARCHIMANCY_LAKEHOUSE_STATE_ROOT', '/private/ambient/lakehouse');
  try {
    const environment = createLocalApplicationEnvironment(native, undefined, undefined, undefined, {
      root: owner, application: input.plan.application, profile: input.plan.profile.id,
    });
    environment.select(workloads);
    const values = await environment.resolve(target.props);
    expect(values.ARCHIMANCY_LAKEHOUSE_STATE_ROOT?.startsWith(join(owner, 'application-runtime-state') + '/')).toBe(true);
    expect(values.ARCHIMANCY_LAKEHOUSE_STATE_ROOT).toMatch(/\/application-runtime-state\/[a-f0-9]{64}\/lakehouse$/u);
    expect(Object.keys(values).sort()).toEqual([...target.props.environmentNames]);
  } finally {
    vi.unstubAllEnvs();
    await rm(owner, { recursive: true, force: true });
  }
});
