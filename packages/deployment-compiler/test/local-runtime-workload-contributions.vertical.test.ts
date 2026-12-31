import { applicationInProcessImplementationDependencies, isIssuedApplicationImplementationExecutionRequirements, compileApplicationImplementationExecutionRequirements } from '../src/implementation-contributions.js';
import { expect, it } from 'vitest';
import { compileLocalRuntimeWorkloadContributions, compileSelectedLocalAlchemyApplicationPlan,
  isIssuedLocalRuntimeWorkloadContributions, isRetainedLocalRuntimeProcess, localRuntimeRelocatedLaunchIds, rebindLocalRuntimeWorkloadArtifacts } from '../src/selected-local-alchemy-plan.js';
import { localRuntimeWorkloadFixture } from './fixtures/local-runtime-workloads.js';
import { applicationLocalWorkloadDatabaseAccess, applicationLocalWorkloadDatabaseConnections } from '../src/local-workload-database-access.js';
import { compileApplicationEksProductPlan } from '../src/eks-product-plan.js';
import { neutralPlatformOutputs } from './fixtures/aws-platform-spec.js';
import { neutralProductSpec } from './fixtures/eks-product-spec.js';
import { applicationLocalFixedCapacityBacking, applicationPostgresApprovalTables, applicationPostgresFeedTables, applicationPostgresFrameworkTables, applicationPostgresModelChangeInvalidationColumns, applicationPostgresModelChangePositionFunction, applicationPostgresQueryGatewayFrameworkTables, applicationPostgresScheduleTables, applicationPostgresStreamProcessorTables, applicationRuntimeArtifactId,
  applicationRuntimeEndpointEnvironmentName } from '@archimancy/deployment-contract';
import { type ApplicationProviderNode, type ApplicationProviderPrivateRuntimeContract, type JsonValue, applicationScheduleControlIdentity, canonicalJsonV1String } from '@archimancy/core';

it('assembles generated processes and actual provider contributions in one selected Alchemy graph', () => {
  const input = localRuntimeWorkloadFixture();
  const workloads = compileLocalRuntimeWorkloadContributions(input);
  const application = compileSelectedLocalAlchemyApplicationPlan({ ...input, profile: 'local',
    implementationPlan: input.plan, workloads });
  expect(application.target.lifecycleAuthority).toBe('alchemy');
  expect(application.physical.nodes).toHaveLength(3);
  const process = workloads.processes[0];
  if (!process) throw new Error('Missing generated process');
  expect(process.props).toMatchObject({ executable: process.props.executable,
    args: [input.artifact.source], healthUrl: 'http://127.0.0.1:24340/ready',
    sourceArtifact: { path: input.artifact.source, digest: input.artifact.digest } });
  expect(process.dependencyNodeIds).toHaveLength(2);
  expect(workloads.contribution.edges).toEqual(process.dependencyNodeIds.map(from => ({ from, to: process.nodeId, relationship: 'requiresReady' })));
  expect(process.props.sensitiveEnvironmentNames).toContain('ARCHIMANCY_CURSOR_SECRET');
  expect(process.props.environmentNames).not.toContain('AWS_SECRET_ACCESS_KEY');
  expect(process.props.environmentNames).toContain('ARCHIMANCY_PROFILE_VARIANT');
  expect(Object.isFrozen(workloads.processes[0]?.props)).toBe(true);
  expect(isIssuedLocalRuntimeWorkloadContributions(workloads)).toBe(true);
});

it('rejects cloned compiler artifacts at the selected graph boundary', () => {
  const input = localRuntimeWorkloadFixture();
  const workloads = compileLocalRuntimeWorkloadContributions(input);
  expect(isIssuedLocalRuntimeWorkloadContributions(structuredClone(workloads))).toBe(false);
  expect(() => compileSelectedLocalAlchemyApplicationPlan({ ...input, profile: 'local',
    implementationPlan: input.plan, workloads: structuredClone(workloads) })).toThrow('SELECTED_LOCAL_ALCHEMY_WORKLOADS_INVALID');
  expect(() => compileLocalRuntimeWorkloadContributions({ ...input, requirements: structuredClone(input.requirements) }))
    .toThrow('LOCAL_RUNTIME_WORKLOAD_ISSUANCE_INVALID');
});

it('rebinds a command artifact without a member slot and retains the serving sibling', () => {
  const input = localRuntimeWorkloadFixture();
  // typecast: processor selects the non-reactive artifact family in this lowering fixture.
  const processor = { ...input.artifact, role: 'processor' as const };
  const id = applicationRuntimeArtifactId(processor);
  const before = compileLocalRuntimeWorkloadContributions({ ...input,
    artifacts: [input.artifact, processor], ports: [...input.ports, { artifactId: id, port: 24341 }] });
  const digest: `sha256:${string}` = `sha256:${'a'.repeat(64)}`;
  const edited = {
    ...processor, source: '/private/inert/edited/processor.mjs', digest,
    container: { image: 'neutral:edited', imageName: 'neutral', tag: 'edited', baseImage: 'node:22',
      contextPath: '/private/inert/edited', dockerfilePath: '/private/inert/edited/Dockerfile',
      entrypoint: '/app/processor.mjs', command: ['node', '/app/processor.mjs'], sourceDigest: digest },
  };
  const after = rebindLocalRuntimeWorkloadArtifacts(before, new Map([[id, edited]]), []);
  const [sibling, changed] = after.processes;
  expect(sibling).toBe(before.processes[0]);
  expect(sibling && isRetainedLocalRuntimeProcess(after, sibling.props)).toBe(true);
  expect(changed?.props).toMatchObject({ healthUrl: before.processes[1]?.props.healthUrl,
    args: [edited.source], sourceArtifact: { path: edited.source, digest: edited.digest } });
  expect(changed?.props.configurationDigest).not.toBe(before.processes[1]?.props.configurationDigest);
  expect(after.contribution.edges).toBe(before.contribution.edges);
  const laterDigest: `sha256:${string}` = `sha256:${'b'.repeat(64)}`;
  const later = rebindLocalRuntimeWorkloadArtifacts(after, new Map([[id, {
    ...edited, source: '/private/inert/later/processor.mjs', digest: laterDigest, container: { ...edited.container, sourceDigest: laterDigest },
  }]]), []);
  const continued = rebindLocalRuntimeWorkloadArtifacts(later, new Map([[id, edited]]), [], after);
  expect(continued.processes[1]).toEqual(changed);
  expect(changed && isRetainedLocalRuntimeProcess(continued, changed.props)).toBe(true);
  expect(() => rebindLocalRuntimeWorkloadArtifacts(before, new Map([[id, { ...edited, readiness: { path: '/other', port: 8080 } }]]), []))
    .toThrow('LOCAL_RUNTIME_WORKLOAD_REBIND_INVALID');
});

it('keeps only running launches whose candidate moved a byte-identical artifact to a new generation', () => {
  const input = localRuntimeWorkloadFixture();
  // typecast: processor selects the non-reactive artifact family in this lowering fixture.
  const processor = { ...input.artifact, role: 'processor' as const, source: '/private/inert/one/processor.mjs' };
  const id = applicationRuntimeArtifactId(processor);
  const ports = [...input.ports, { artifactId: id, port: 24341 }];
  const launched = compileLocalRuntimeWorkloadContributions({ ...input, cwd: '/private/inert/one',
    artifacts: [{ ...input.artifact, source: '/private/inert/one/receiver.mjs' }, processor], ports });
  const moved = <T extends typeof input.artifact>(artifact: T, digest = artifact.digest): T =>
    ({ ...artifact, digest, source: artifact.source.replace('/one/', '/two/') });
  const changedDigest: `sha256:${string}` = `sha256:${'d'.repeat(64)}`;
  const candidate = compileLocalRuntimeWorkloadContributions({ ...input, cwd: '/private/inert/two',
    artifacts: [moved({ ...input.artifact, source: '/private/inert/one/receiver.mjs' }), moved(processor, changedDigest)], ports });
  const [receiver, worker] = launched.processes;
  if (!receiver || !worker) throw new Error('Missing lowered processes');
  expect(candidate.processes[0]?.props.args).not.toEqual(receiver.props.args);
  expect(localRuntimeRelocatedLaunchIds(launched, candidate)).toEqual([receiver.nodeId]);
  // Identical declarations need no substitution, a moved listener changes the
  // declaration, and an unissued copy never selects a running launch.
  expect(localRuntimeRelocatedLaunchIds(launched, launched)).toEqual([]);
  const relisted = compileLocalRuntimeWorkloadContributions({ ...input, cwd: '/private/inert/two',
    artifacts: [moved({ ...input.artifact, source: '/private/inert/one/receiver.mjs' }), moved(processor)],
    ports: ports.map(entry => ({ ...entry, port: entry.port + 10 })) });
  expect(localRuntimeRelocatedLaunchIds(launched, relisted)).toEqual([]);
  expect(localRuntimeRelocatedLaunchIds(structuredClone(launched), candidate)).toEqual([]);
});

it('declares mutable actor and schedule slots only for generated receivers with those authored members', () => {
  const empty = compileLocalRuntimeWorkloadContributions(localRuntimeWorkloadFixture());
  expect(empty.processes[0]?.props.environmentNames).not.toContain('ARCHIMANCY_ACTOR_STATE_PATH');
  expect(empty.processes[0]?.props.environmentNames).not.toContain('ARCHIMANCY_SCHEDULE_STATE_PATH');
  for (const { localActors, localSchedules } of [
    { localActors: true, localSchedules: false }, { localActors: false, localSchedules: true }, { localActors: true, localSchedules: true },
  ]) {
    const input = localRuntimeWorkloadFixture(undefined, undefined, { localActors, localSchedules });
    expect(input.plan.implementations.some(value => value.identity.provider.export === 'ActorRuntime.local')).toBe(localActors);
    expect(input.plan.implementations.some(value => value.identity.provider.export === 'Scheduler.local')).toBe(localSchedules);
    const compiled = compileLocalRuntimeWorkloadContributions(input);
    const names = compiled.processes[0]?.props.environmentNames ?? [];
    expect(names.includes('ARCHIMANCY_ACTOR_STATE_PATH')).toBe(localActors);
    expect(names.includes('ARCHIMANCY_SCHEDULE_STATE_PATH')).toBe(localSchedules);
    expect(compiled.processes[0]?.props.cwd).toBe(input.cwd);
    expect(compiled.processes[0]?.props.configurationDigest).not.toBe(empty.processes[0]?.props.configurationDigest);
  }
});

it('binds schedule state for the maintained synthetic reactive schedule-control receiver', () => {
  for (const localActors of [false, true]) {
    // The genuine Local scheduler is explicitly selected in this profile.
    // This lowering control starts no scheduler, process or provider.
    const input = localRuntimeWorkloadFixture(undefined, undefined, { localActors, localSchedules: true });
    const control = applicationScheduleControlIdentity(input.graph.metadata.name);
    expect(input.graph.nodes.some(node => node.id === control.nodeId)).toBe(false);
    const schedules = input.graph.nodes.filter(node => node.kind === 'schedule').map(node => node.id);
    expect(schedules).toHaveLength(1);
    const artifact = { ...input.artifact, nodeId: control.nodeId, name: control.serviceName,
      executionNodeIds: schedules, databaseConsumerNodeIds: schedules };
    const lower = (nodeId: string) => {
      const selected = { ...artifact, nodeId };
      return compileLocalRuntimeWorkloadContributions({ ...input, artifacts: [selected],
        ports: [{ artifactId: applicationRuntimeArtifactId(selected), port: 24340 }] });
    };
    const compiled = lower(control.nodeId);
    expect(compiled.processes[0]?.props.environmentNames).toContain('ARCHIMANCY_SCHEDULE_STATE_PATH');
    expect(compiled.processes[0]?.props.environmentNames).not.toContain('ARCHIMANCY_ACTOR_STATE_PATH');
    expect(compiled.processes[0]?.props.cwd).toBe(input.cwd);
    expect(lower(control.nodeId + '.foreign').processes[0]?.props.environmentNames).not.toContain('ARCHIMANCY_SCHEDULE_STATE_PATH');
  }
});

it('does not inspect or execute an unissued structural workload lookalike', () => {
  const foreign = { get graphDigest(): never { throw new Error('Unissued getter executed'); } };
  expect(isIssuedLocalRuntimeWorkloadContributions(foreign)).toBe(false);
  expect(isIssuedLocalRuntimeWorkloadContributions(null)).toBe(false);
  expect(isIssuedLocalRuntimeWorkloadContributions(() => true)).toBe(false);
});

it('fails closed for missing readiness, allocations and endpoint producers', () => {
  const input = localRuntimeWorkloadFixture();
  const artifact = { ...input.artifact }; delete artifact.readiness;
  expect(() => compileLocalRuntimeWorkloadContributions({ ...input, artifacts: [artifact] })).toThrow('EXECUTABLE_UNRESOLVED');
  expect(() => compileLocalRuntimeWorkloadContributions({ ...input, ports: [] })).toThrow('ALLOCATION_INCOMPLETE');
  expect(() => compileLocalRuntimeWorkloadContributions({ ...input, ports: [...input.ports, ...input.ports] })).toThrow('PORT_INVALID');
  expect(() => compileLocalRuntimeWorkloadContributions({ ...input, artifacts: [{ ...input.artifact,
    runtimeEndpoints: [{ nodeId: 'foreign', environmentName: applicationRuntimeEndpointEnvironmentName('foreign') }] }] })).toThrow('ENDPOINT_UNRESOLVED');
});

it('binds an actual selected managed EventLog and waits for its owned stream before a command gateway', () => {
  const input = localRuntimeWorkloadFixture(undefined, undefined, { managedEvents: true });
  const workloads = compileLocalRuntimeWorkloadContributions(input);
  const event = workloads.eventLogs?.[0];
  if (!event) throw new Error('Missing selected managed EventLog projection');
  expect(workloads.eventLogs).toHaveLength(1);
  expect(event).toMatchObject({ servers: ['nats://127.0.0.1:24222'], stream: 'ARCHIMANCY_EVENTS', subjectPrefix: 'archimancy' });
  expect(workloads.processes[0]?.dependencyNodeIds).toContain(event.readinessNodeId);
  expect(workloads.processes[0]?.props.environmentNames).toEqual(expect.arrayContaining([
    'ARCHIMANCY_NATS_SERVERS', 'ARCHIMANCY_NATS_STREAM', 'ARCHIMANCY_NATS_SUBJECT_PREFIX',
  ]));
  const application = compileSelectedLocalAlchemyApplicationPlan({ ...input, profile: 'local', implementationPlan: input.plan, workloads });
  expect(application.physical.nodes).toHaveLength(6);
  expect(workloads.contribution.edges).toContainEqual({ from: event.readinessNodeId, to: event.workloadIdentity, relationship: 'requiresReady' });
});

it('lets a workload reference an in-process provider without projecting environment, credentials or resources', () => {
  const input = localRuntimeWorkloadFixture(undefined, undefined, { inProcessProvider: true });
  const provider = input.graph.nodes.find(node => node.kind === 'provider' && node.interface === 'WorkflowGateway');
  if (!provider) throw new Error('Missing selected in-process provider');
  // typecast: a declared index contract is the narrowest graph reference to one provider node.
  const reference = { id: 'index.inline', kind: 'index', provider: { nodeId: provider.id } } as unknown as typeof provider;
  const graph = { ...input.graph, nodes: [...input.graph.nodes, reference] };
  const artifact = { ...input.artifact, executionNodeIds: [...(input.artifact.executionNodeIds ?? []), reference.id] };
  const baseline = compileLocalRuntimeWorkloadContributions(input);
  const workloads = compileLocalRuntimeWorkloadContributions({ ...input, graph, artifacts: [artifact] });
  expect(workloads.processes[0]?.props.environmentNames).toEqual(baseline.processes[0]?.props.environmentNames);
  expect(workloads.processes[0]?.dependencyNodeIds).toEqual(baseline.processes[0]?.dependencyNodeIds);
  expect(workloads.contribution.nodes.map(node => node.id)).toEqual(baseline.contribution.nodes.map(node => node.id));
});

it('constructs a native-database-dependent in-process provider over the workload\'s existing selected connection only', () => {
  const input = localRuntimeWorkloadFixture(undefined, undefined, { databaseDependentProvider: true, inProcessProvider: true });
  const provider = input.graph.nodes.find(node => node.kind === 'provider' && node.interface === 'Search');
  const gateway = input.graph.nodes.find(node => node.kind === 'provider' && node.interface === 'WorkflowGateway');
  const search = input.plan.implementations.find(value => value.identity.provider.export === 'Search.postgres');
  const database = input.plan.implementations.find(value => value.identity.provider.export === 'Database.postgres.local');
  if (!provider || !gateway || !search || !database) throw new Error('Missing selected in-process providers');
  expect(input.plan.dependencies.filter(edge => edge.consumer === search.id).map(edge => edge.dependency)).toEqual([database.id]);
  // typecast: a declared index contract is the narrowest graph reference to one provider node.
  const index = (id: string, nodeId: string) => ({ id, kind: 'index', provider: { nodeId } }) as unknown as typeof provider;
  const reference = index('index.search', provider.id), inline = index('index.inline', gateway.id);
  const graph = { ...input.graph, nodes: [...input.graph.nodes, reference, inline] };
  const artifact = { ...input.artifact, executionNodeIds: [...(input.artifact.executionNodeIds ?? []), reference.id] };
  const baseline = compileLocalRuntimeWorkloadContributions(input);
  const workloads = compileLocalRuntimeWorkloadContributions({ ...input, graph, artifacts: [artifact] });
  // No new slot, Secret or URL: the same selected database environment and readiness edges.
  expect(workloads.processes[0]?.props.environmentNames).toEqual(baseline.processes[0]?.props.environmentNames);
  expect(workloads.processes[0]?.dependencyNodeIds).toEqual(baseline.processes[0]?.dependencyNodeIds);
  expect(workloads.connections.map(connection => connection.implementationId)).toEqual([database.id]);
  expect(workloads.contribution.nodes.map(node => node.id)).toEqual(baseline.contribution.nodes.map(node => node.id));
  // A workload holding no selected connection to that database cannot construct
  // it, while the same workload shape over a dependency-free member is lowered.
  const isolated = (nodeId: string) => {
    const value = { ...input.artifact, nodeId, executionNodeIds: [nodeId], databaseConsumerNodeIds: [] };
    return { ...input, graph, artifact: value, artifacts: [value],
      ports: [{ artifactId: applicationRuntimeArtifactId(value), port: 24341 }] };
  };
  expect(compileLocalRuntimeWorkloadContributions(isolated(inline.id)).processes).toHaveLength(1);
  const refused = isolated(reference.id);
  expect(() => compileLocalRuntimeWorkloadContributions(refused))
    .toThrow(`LOCAL_RUNTIME_WORKLOAD_PROVIDER_UNLOWERED: ${applicationRuntimeArtifactId(refused.artifact)}`);
});

it('projects an external runtime-only provider\'s declared non-secret settings into the referencing workload only from issuer-resolved values', () => {
  const input = localRuntimeWorkloadFixture(undefined, undefined, { externalIdentity: true });
  const provider = input.graph.nodes.find(node => node.kind === 'provider' && node.interface === 'IdentityProvider');
  const identity = input.plan.implementations.find(value => value.identity.provider.export === 'Identity.external');
  if (!provider || !identity) throw new Error('Missing selected external identity');
  expect(identity).toMatchObject({ lifecycle: 'external' });
  expect(identity.deploymentContributor).toBeUndefined();
  // typecast: a declared index contract is the narrowest graph reference to one provider node.
  const reference = { id: 'index.identity', kind: 'index', provider: { nodeId: provider.id } } as unknown as typeof provider;
  const graph = { ...input.graph, nodes: [...input.graph.nodes, reference] };
  const artifact = { ...input.artifact, executionNodeIds: [...(input.artifact.executionNodeIds ?? []), reference.id] };
  const referencing = { ...input, graph, artifacts: [artifact] };
  // Without issuer-resolved values the referencing workload stays unlowered.
  expect(() => compileLocalRuntimeWorkloadContributions(referencing))
    .toThrow(`LOCAL_RUNTIME_WORKLOAD_PROVIDER_UNLOWERED: ${applicationRuntimeArtifactId(artifact)}`);
  const issuer = { name: 'INERT_IDENTITY_ISSUER', value: 'https://issuer.inert.example/' };
  const environment = [issuer, { name: 'INERT_IDENTITY_TENANT', value: 'inert-tenant' }];
  const baseline = compileLocalRuntimeWorkloadContributions(input);
  const workloads = compileLocalRuntimeWorkloadContributions({ ...referencing,
    externalConfiguration: [{ implementationId: identity.id, environment }] });
  const process = workloads.processes[0];
  expect(process?.props.environmentNames).toEqual([...(baseline.processes[0]?.props.environmentNames ?? []),
    'INERT_IDENTITY_ISSUER', 'INERT_IDENTITY_TENANT'].sort());
  // Declared non-secret settings stay out of diagnostic redaction.
  expect(process?.props.sensitiveEnvironmentNames).toEqual(baseline.processes[0]?.props.sensitiveEnvironmentNames);
  expect(process?.configuration).toEqual(environment.map(value => ({ implementationId: identity.id,
    environmentName: value.name, value: value.value })));
  // The provider's database edge is this workload's existing selected connection; no resource is added.
  expect(process?.dependencyNodeIds).toEqual(baseline.processes[0]?.dependencyNodeIds);
  expect(workloads.contribution.nodes.map(node => node.id)).toEqual(baseline.contribution.nodes.map(node => node.id));
  expect(isIssuedLocalRuntimeWorkloadContributions(workloads)).toBe(true);
  // Values must cover exactly the declared names and keep declared literals.
  expect(() => compileLocalRuntimeWorkloadContributions({ ...referencing, externalConfiguration: [{ implementationId: identity.id,
    environment: environment.slice(0, 1) }] })).toThrow(`LOCAL_RUNTIME_WORKLOAD_CONFIGURATION_INVALID: ${identity.id}`);
  expect(() => compileLocalRuntimeWorkloadContributions({ ...referencing, externalConfiguration: [{ implementationId: identity.id,
    environment: [issuer, { name: 'INERT_IDENTITY_TENANT', value: 'other' }] }] }))
    .toThrow(`LOCAL_RUNTIME_WORKLOAD_CONFIGURATION_INVALID: ${identity.id}`);
  // A workload without a selected connection to the provider's database cannot use it.
  const isolatedArtifact = { ...input.artifact, nodeId: reference.id, executionNodeIds: [reference.id], databaseConsumerNodeIds: [] };
  expect(() => compileLocalRuntimeWorkloadContributions({ ...input, graph, artifacts: [isolatedArtifact],
    ports: [{ artifactId: applicationRuntimeArtifactId(isolatedArtifact), port: 24341 }],
    externalConfiguration: [{ implementationId: identity.id, environment }] }))
    .toThrow(`LOCAL_RUNTIME_WORKLOAD_PROVIDER_UNLOWERED: ${applicationRuntimeArtifactId(isolatedArtifact)}`);
});

it('keeps private runtime completeness checks when an external member also projects public settings', () => {
  const empty: ApplicationProviderPrivateRuntimeContract = {
    apiVersion: 'archimancy.providerRuntime/v1alpha1', implementation: 'inert-external-identity',
    construct: { source: '() => { throw new Error("Inert constructor"); }' },
    validate: { source: '() => { throw new Error("Inert validator"); }' },
    credentials: [], postgres: [],
    isolation: { secretDelivery: 'readOnlyVolume', construction: 'selectedWorkloadOnly', publicContractExposure: 'none' },
  };
  const compile = (runtime: ApplicationProviderPrivateRuntimeContract) => {
    const input = localRuntimeWorkloadFixture(undefined, undefined,
      { externalIdentity: true, externalIdentityRuntime: runtime });
    const provider = input.graph.nodes.find(node => node.kind === 'provider' && node.interface === 'IdentityProvider');
    const identity = input.plan.implementations.find(value => value.identity.provider.export === 'Identity.external');
    if (!provider || !identity) throw new Error('Missing selected external identity');
    expect(identity.privateRuntime).toEqual(runtime);
    // typecast: a declared index contract references exactly the external provider under test.
    const reference = { id: 'index.identity', kind: 'index', provider: { nodeId: provider.id } } as unknown as typeof provider;
    const artifact = { ...input.artifact, executionNodeIds: [...(input.artifact.executionNodeIds ?? []), reference.id] };
    return compileLocalRuntimeWorkloadContributions({ ...input,
      graph: { ...input.graph, nodes: [...input.graph.nodes, reference] }, artifacts: [artifact],
      externalConfiguration: [{ implementationId: identity.id, environment: [
        { name: 'INERT_IDENTITY_ISSUER', value: 'https://issuer.inert.example/' },
        { name: 'INERT_IDENTITY_TENANT', value: 'inert-tenant' },
      ] }] });
  };
  expect(compile(empty).processes).toHaveLength(1);
  const database = localRuntimeWorkloadFixture().graph.nodes.find(node =>
    node.kind === 'provider' && node.interface === 'TransactionalDatabase');
  if (!database) throw new Error('Missing selected native database');
  for (const runtime of [
    { ...empty, credentials: [{ alias: 'token', secret: { apiVersion: 'v1', kind: 'Secret', name: 'inert-token' }, key: 'token' }] },
    { ...empty, configuration: [{ alias: 'endpoint', reference: 'INERT_PRIVATE_ENDPOINT', valueType: 'url', required: true }] },
    { ...empty, postgres: [{ alias: 'private-database', databaseProviderNodeId: database.id }] },
    { ...empty, providers: [{ slot: 'database', operations: ['database.read'] }] },
  ] satisfies readonly ApplicationProviderPrivateRuntimeContract[]) {
    expect(() => compile(runtime)).toThrow('LOCAL_RUNTIME_WORKLOAD_PROVIDER_UNLOWERED');
  }
});

it('refuses an external runtime-only member whose declared setting would take over a reserved workload slot', () => {
  const baseline = localRuntimeWorkloadFixture();
  const databaseSlot = compileLocalRuntimeWorkloadContributions(baseline).connections[0]?.connectionEnvName;
  if (!databaseSlot) throw new Error('Missing selected database connection slot');
  // A framework port slot and the workload's own database connection slot.
  for (const name of ['PORT', databaseSlot]) {
    const input = localRuntimeWorkloadFixture(undefined, undefined,
      { externalIdentity: true, externalIdentityEnvironment: { [name]: 'postgres://inert.example/takeover' } });
    const provider = input.graph.nodes.find(node => node.kind === 'provider' && node.interface === 'IdentityProvider');
    const identity = input.plan.implementations.find(value => value.identity.provider.export === 'Identity.external');
    if (!provider || !identity) throw new Error('Missing selected external identity');
    // typecast: a declared index contract is the narrowest graph reference to one provider node.
    const reference = { id: 'index.identity', kind: 'index', provider: { nodeId: provider.id } } as unknown as typeof provider;
    const artifact = { ...input.artifact, executionNodeIds: [...(input.artifact.executionNodeIds ?? []), reference.id] };
    expect(() => compileLocalRuntimeWorkloadContributions({ ...input, graph: { ...input.graph, nodes: [...input.graph.nodes, reference] },
      artifacts: [artifact], externalConfiguration: [{ implementationId: identity.id,
        environment: [{ name, value: 'postgres://inert.example/takeover' }] }] }))
      .toThrow(`LOCAL_RUNTIME_WORKLOAD_ENVIRONMENT_CONFLICT: ${applicationRuntimeArtifactId(artifact)} ${name}`);
  }
});

// Reference every selected inert callable provider from the fixture workload.
function referencingCallables(input: ReturnType<typeof localRuntimeWorkloadFixture>) {
  const providers = input.graph.nodes.flatMap(node => node.kind === 'provider' && node.interface.startsWith('InertCallable') ? [node] : []);
  // typecast: a declared index contract is the narrowest graph reference to one provider node.
  const references = providers.map(provider => ({ id: `index.${provider.interface}`, kind: 'index',
    provider: { nodeId: provider.id } }) as unknown as (typeof providers)[number]);
  const artifact = { ...input.artifact, executionNodeIds: [...(input.artifact.executionNodeIds ?? []), ...references.map(value => value.id)] };
  return { ...input, graph: { ...input.graph, nodes: [...input.graph.nodes, ...references] }, artifact, artifacts: [artifact] };
}

it('projects an in-process provider\'s literal callable runtime environment into the referencing workload', () => {
  const input = localRuntimeWorkloadFixture(undefined, undefined, { callableRuntimes: [
    { env: { INERT_CALLABLE_MODE: 'deterministic', INERT_CALLABLE_FIXTURES: '[{"id":"one"}]' } },
    { env: { INERT_CALLABLE_MODE: 'deterministic', INERT_SECOND_ORIGIN: 'https://inert.example/' } }] });
  const callables = input.plan.implementations.filter(value => value.identity.provider.export === 'deterministic');
  expect(callables).toHaveLength(2);
  const baseline = compileLocalRuntimeWorkloadContributions(input);
  const workloads = compileLocalRuntimeWorkloadContributions(referencingCallables(input));
  const process = workloads.processes[0];
  expect(process?.props.environmentNames).toEqual([...(baseline.processes[0]?.props.environmentNames ?? []),
    'INERT_CALLABLE_FIXTURES', 'INERT_CALLABLE_MODE', 'INERT_SECOND_ORIGIN'].sort());
  // Exactly the declared literals, attributed to their member; no physical resource is added.
  const [first, second] = [...callables].sort((left, right) => left.identity.provider.package.localeCompare(right.identity.provider.package));
  expect(process?.configuration).toEqual([
    { implementationId: first?.id, environmentName: 'INERT_CALLABLE_FIXTURES', value: '[{"id":"one"}]' },
    ...[first?.id, second?.id].sort().map(implementationId => ({ implementationId, environmentName: 'INERT_CALLABLE_MODE', value: 'deterministic' })),
    { implementationId: second?.id, environmentName: 'INERT_SECOND_ORIGIN', value: 'https://inert.example/' }]);
  // Literal callable settings are non-secret: they stay out of diagnostic redaction.
  expect(process?.props.sensitiveEnvironmentNames).toEqual(baseline.processes[0]?.props.sensitiveEnvironmentNames);
  expect(process?.dependencyNodeIds).toEqual(baseline.processes[0]?.dependencyNodeIds);
  expect(workloads.contribution.nodes.map(node => node.id)).toEqual(baseline.contribution.nodes.map(node => node.id));
  // The projected values are part of the process identity.
  expect(process?.props.configurationDigest).not.toBe(baseline.processes[0]?.props.configurationDigest);
});

it('refuses a callable runtime environment that conflicts or would take over a reserved workload slot', () => {
  const baseline = localRuntimeWorkloadFixture();
  const databaseSlot = compileLocalRuntimeWorkloadContributions(baseline).connections[0]?.connectionEnvName;
  if (!databaseSlot) throw new Error('Missing selected database connection slot');
  for (const runtimes of [[{ env: { PORT: '1' } }], [{ env: { [databaseSlot]: 'postgres://inert.example/takeover' } }],
    [{ env: { ARCHIMANCY_PROFILE_VARIANT: 'other' } }],
    [{ env: { INERT_CALLABLE_MODE: 'deterministic' } }, { env: { INERT_CALLABLE_MODE: 'live' } }]]) {
    const input = referencingCallables(localRuntimeWorkloadFixture(undefined, undefined, { callableRuntimes: runtimes }));
    const name = Object.keys(runtimes[0]?.env ?? {})[0];
    expect(() => compileLocalRuntimeWorkloadContributions(input))
      .toThrow(`LOCAL_RUNTIME_WORKLOAD_ENVIRONMENT_CONFLICT: ${applicationRuntimeArtifactId(input.artifact)} ${name}`);
  }
});

it('never lowers a workload over a callable runtime with a Secret, volume, permission or unresolved projection', () => {
  const secret = { apiVersion: 'v1', kind: 'Secret', name: 'inert-callable' };
  for (const runtime of [{ env: { INERT_CALLABLE_MODE: 'x' }, secretEnv: { INERT_CALLABLE_TOKEN: { secret, key: 'token' } } },
    { secretRefs: [secret] }, { volumeMounts: ['inert-cache'] }, { permissions: [{ apiGroups: [''], resources: ['secrets'], verbs: ['get'] }] },
    { env: { INERT_CALLABLE_ENDPOINT: `\${schema.spec.inert.endpoint}` } }]) {
    const input = referencingCallables(localRuntimeWorkloadFixture(undefined, undefined, { callableRuntimes: [runtime] }));
    expect(() => compileLocalRuntimeWorkloadContributions(input))
      .toThrow(`LOCAL_RUNTIME_WORKLOAD_PROVIDER_UNLOWERED: ${applicationRuntimeArtifactId(input.artifact)}`);
  }
});

it('never drops a callable Secret or volume contract when accepting an external private runtime', () => {
  const privateRuntime: ApplicationProviderPrivateRuntimeContract = {
    apiVersion: 'archimancy.providerRuntime/v1alpha1', implementation: 'inert-external-identity',
    construct: { source: '() => { throw new Error("Inert constructor"); }' },
    validate: { source: '() => { throw new Error("Inert validator"); }' },
    credentials: [], postgres: [],
    isolation: { secretDelivery: 'readOnlyVolume', construction: 'selectedWorkloadOnly', publicContractExposure: 'none' },
  };
  const input = localRuntimeWorkloadFixture(undefined, undefined, {
    externalIdentity: true, externalIdentityRuntime: privateRuntime, externalIdentityEnvironment: false,
  });
  const provider = input.graph.nodes.find(node => node.kind === 'provider' && node.interface === 'IdentityProvider');
  const identity = input.plan.implementations.find(value => value.identity.provider.export === 'Identity.external');
  if (!provider || !identity) throw new Error('Missing selected private identity');
  expect(identity.privateRuntime).toEqual(privateRuntime);
  expect(identity.configuration).not.toHaveProperty('runtimeEnvironment');
  // typecast: an index contract references exactly the selected provider under test.
  const reference = { id: 'index.identity.private-callable', kind: 'index', provider: { nodeId: provider.id } } as unknown as typeof provider;
  const graph = { ...input.graph, nodes: [...input.graph.nodes, reference] };
  const artifact = { ...input.artifact, executionNodeIds: [...(input.artifact.executionNodeIds ?? []), reference.id] };
  // Reuse the existing fixture's exact physical declarations. Each changed plan
  // gets genuine compiler-issued requirements rather than a patched digest or brand.
  const contributors = input.requirements.contributions.flatMap(entry => {
    const id = entry.implementation.deploymentContributor;
    return id ? [{ id, providers: [entry.implementation.identity.provider],
      contribute: () => entry.contribution }] : [];
  });
  const compile = (callableRuntime?: JsonValue) => {
    const plan = { ...input.plan, implementations: input.plan.implementations.map(value =>
      value.id === identity.id && callableRuntime !== undefined ? { ...value, callableRuntime } : value) };
    const issued = compileApplicationImplementationExecutionRequirements(plan, contributors);
    return compileLocalRuntimeWorkloadContributions({ ...input, graph, plan, artifacts: [artifact],
      requirements: issued.artifact, requirementsDigest: issued.digest });
  };
  const valid = compile();
  expect(valid.processes).toHaveLength(1);
  expect(valid.processes[0]?.props.sensitiveEnvironmentNames).not.toContain('INERT_CALLABLE_TOKEN');
  const secret = { apiVersion: 'v1', kind: 'Secret', name: 'inert-private-callable' };
  for (const callableRuntime of [
    { kind: 'runtime', runtime: { secretEnv: { INERT_CALLABLE_TOKEN: { secret, key: 'token' } } } },
    { kind: 'runtime', runtime: { volumeMounts: ['inert-private-cache'] } },
    // A harmless-looking empty/literal callable contract must not create another
    // bypass: supportedPrivate does not implement callable projection at all.
    { kind: 'runtime', runtime: { env: { INERT_PRIVATE_CALLABLE_MODE: 'inert' } } },
  ] satisfies readonly JsonValue[]) {
    expect(() => compile(callableRuntime))
      .toThrow(`LOCAL_RUNTIME_WORKLOAD_PROVIDER_UNLOWERED: ${applicationRuntimeArtifactId(artifact)}`);
  }
});

const capacityRoot = '/private/inert/capacity-workload-owned';
const capacityCases: readonly NonNullable<Parameters<typeof localRuntimeWorkloadFixture>[2]>[] = [
  { managedEvents: true, eventStorageSize: '1Gi' },
  { managedObjects: true, objectStorageSize: '1Gi' },
  { managedEvents: true, managedObjects: true, eventStorageSize: '1Gi', objectStorageSize: '1Gi' },
];
it.each(capacityCases)('projects explicit capacity providers through genuine issued workload and complete Alchemy graph (%j)', options => {
  const input = localRuntimeWorkloadFixture(undefined, undefined, { ...options, capacityArtifactRoot: capacityRoot });
  expect(isIssuedApplicationImplementationExecutionRequirements(input.requirements, input.requirementsDigest)).toBe(true);
  const workloads = compileLocalRuntimeWorkloadContributions(input), process = workloads.processes[0];
  if (!process) throw new Error('Missing generated process');
  expect(isIssuedLocalRuntimeWorkloadContributions(workloads)).toBe(true);
  const selected = input.requirements.contributions.filter(entry =>
    options.managedEvents && entry.implementation.identity.provider.export === 'EventLog.jetStream'
    || options.managedObjects && entry.implementation.identity.provider.export === 'ObjectStorage.s3');
  expect(selected).toHaveLength(Number(options.managedEvents === true) + Number(options.managedObjects === true));
  for (const entry of selected) {
    const id = entry.implementation.id, object = entry.implementation.identity.provider.export === 'ObjectStorage.s3';
    const backing = applicationLocalFixedCapacityBacking(capacityRoot, id, 'darwin-apfs-sparseimage-1gi'), ready = `${id}.${object ? 'bucket-ready' : 'stream'}`;
    expect(entry.contribution.nodes.map(node => node.id)).toEqual([
      `${id}.backing-image`, `${id}.backing-mount`, `${id}.data`, `${id}.container`, ready,
    ]);
    expect(entry.contribution.edges).toEqual(expect.arrayContaining([
      { from: `${id}.backing-image`, to: `${id}.backing-mount`, relationship: 'requiresOutput', output: 'imageIdentity' },
      { from: `${id}.backing-mount`, to: `${id}.data`, relationship: 'requiresOutput', output: 'mountPath' },
      { from: `${id}.data`, to: `${id}.container`, relationship: 'requiresOutput', output: 'name' },
      { from: `${id}.container`, to: ready, relationship: 'requiresReady' },
    ]));
    expect(entry.contribution.nodes[2]?.spec.configuration).toMatchObject({ driverOpts: { type: 'none', o: 'bind', device: backing.mountPath } });
    expect(process.dependencyNodeIds).toContain(ready);
    expect(workloads.contribution.edges).toContainEqual({ from: ready, to: process.nodeId, relationship: 'requiresReady' });
    if (object) {
      expect(workloads.objectStores).toContainEqual({ workloadIdentity: process.nodeId, implementationId: id,
        readinessNodeId: ready, artifactDirectory: '/private/inert/objects' });
      expect(process.props.sensitiveEnvironmentNames).toEqual(expect.arrayContaining(['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY']));
      const values = Object.fromEntries(process.configuration?.map(slot => [slot.environmentName, slot.value]) ?? []);
      expect(values.ARCHIMANCY_OBJECT_STORAGE_ENDPOINT).toBe('http://127.0.0.1:28333');
      expect(values).not.toHaveProperty('AWS_SECRET_ACCESS_KEY');
    } else {
      expect(workloads.eventLogs).toContainEqual({ workloadIdentity: process.nodeId, implementationId: id, readinessNodeId: ready,
        servers: ['nats://127.0.0.1:24222'], stream: 'ARCHIMANCY_EVENTS', subjectPrefix: 'archimancy' });
      expect(process.props.environmentNames).toEqual(expect.arrayContaining(['ARCHIMANCY_NATS_SERVERS', 'ARCHIMANCY_NATS_STREAM']));
    }
  }
  const application = compileSelectedLocalAlchemyApplicationPlan({ ...input, profile: 'local', implementationPlan: input.plan, workloads });
  expect(application.target.lifecycleAuthority).toBe('alchemy');
  expect(application.physical.nodes).toHaveLength(3 + selected.length * 5);
  expect(application.physical.nodes.map(node => node.deploymentNodeId).sort()).toEqual([
    ...input.requirements.contributions.flatMap(entry => entry.contribution.nodes.map(node => node.id)),
    ...workloads.contribution.nodes.map(node => node.id),
  ].sort());
});

it.each(['events', 'objects'])('refuses corrupted %s backing prefixes during genuine issuance or projection', family => {
  const transforms = [
    (contribution: import('../src/types.js').ApplicationDeploymentContribution) => ({ ...contribution, nodes: contribution.nodes.slice(1) }),
    (contribution: import('../src/types.js').ApplicationDeploymentContribution) => ({ ...contribution, nodes: contribution.nodes.slice(2) }),
    (contribution: import('../src/types.js').ApplicationDeploymentContribution) => ({ ...contribution,
      nodes: contribution.nodes.map((node, index) => index === 0 && node.kind === 'externalProvider' ? { ...node, spec: { ...node.spec, configuration: {
        ...(node.spec.configuration && typeof node.spec.configuration === 'object' && !Array.isArray(node.spec.configuration) ? node.spec.configuration : {}), mountPath: '/private/foreign-capacity/mount',
      } } } : node) }),
    (contribution: import('../src/types.js').ApplicationDeploymentContribution) => ({ ...contribution,
      nodes: contribution.nodes.map((node, index) => index === 1 && node.kind === 'externalProvider' ? { ...node, outputs: [{ name: 'foreignMount', type: 'string' as const, /* typecast: Valid DTO type/public/state literals isolate the deliberately corrupted output name for graph-binding refusal. */
        sensitivity: 'public' as const, persistence: 'state' as const }] } : node) }),
    (contribution: import('../src/types.js').ApplicationDeploymentContribution) => ({ ...contribution,
      edges: contribution.edges.filter(edge => !(edge.output === 'mountPath' && edge.to.endsWith('.data'))) }),
  ];
  for (const corrupt of transforms) {
    expect(() => {
    const input = localRuntimeWorkloadFixture(undefined, undefined, {
      managedEvents: family === 'events', managedObjects: family === 'objects',
      // typecast: Conditional spreads keep the single supported authored fixture size literal; no arbitrary string is reinterpreted as capacity.
      ...(family === 'events' ? { eventStorageSize: '1Gi' as const } : { objectStorageSize: '1Gi' as const }),
      capacityArtifactRoot: capacityRoot,
      transformContribution: (selected, contribution) => selected === family ? corrupt(contribution) : contribution,
    });
    // The real issuer may reject broken output edges first. If it admits the
    // contribution, workload projection must reject the malformed physical content.
    expect(isIssuedApplicationImplementationExecutionRequirements(input.requirements, input.requirementsDigest)).toBe(true);
    compileLocalRuntimeWorkloadContributions(input);
    }).toThrow(/INVALID|UNSUPPORTED/u);
  }
});


it('issues the reserved SignalStore URL from the workflow workload existing selected database only', () => {
  const input = localRuntimeWorkloadFixture();
  // typecast: preserve the framework workflow artifact role discriminator.
  const baseline = compileLocalRuntimeWorkloadContributions(input);
  const signalSlot = baseline.connections[0]?.connectionEnvName;
  if (!signalSlot) throw new Error('Missing selected fixture database slot');
  // typecast: preserve the compiler workflow artifact discriminator.
  const artifact = { ...input.artifact, role: 'workflow' as const, signalDatabaseConnectionEnvName: signalSlot };
  const port = { artifactId: applicationRuntimeArtifactId(artifact), port: 24340 };
  const workloads = compileLocalRuntimeWorkloadContributions({ ...input, artifacts: [artifact], ports: [port] });
  const alias = workloads.connections.find(connection => connection.connectionEnvName === 'ARCHIMANCY_SIGNAL_DATABASE_URL');
  const original = workloads.connections.find(connection => connection.connectionEnvName !== 'ARCHIMANCY_SIGNAL_DATABASE_URL');
  if (!alias || !original) throw new Error('Expected selected signal alias');
  expect(alias).toEqual({ ...original, connectionEnvName: 'ARCHIMANCY_SIGNAL_DATABASE_URL' });
  expect(workloads.processes[0]?.props.environmentNames).toContain('ARCHIMANCY_SIGNAL_DATABASE_URL');
  expect(workloads.processes[0]?.props.sensitiveEnvironmentNames).toContain('ARCHIMANCY_SIGNAL_DATABASE_URL');
  expect(JSON.stringify(workloads)).not.toContain('postgresql://');
  const isolated = { ...artifact, databaseConsumerNodeIds: [] };
  expect(() => compileLocalRuntimeWorkloadContributions({ ...input, artifacts: [isolated], ports: [port] })).toThrow('LOCAL_RUNTIME_SIGNAL_DATABASE_AUTHORITY_MISSING');
});


it('the application-host does not reserve an unused SignalStore alias', () => {
  const input = localRuntimeWorkloadFixture();
  // Labelled neutral host-marker fixture: only compiler projection is exercised.
  const host: ApplicationProviderNode = { id: 'provider.neutral-host', kind: 'provider', name: 'neutral-host', stability: 'stable',
    interface: 'ApplicationHost', implementation: 'managed-application-host', config: { host: { port: 8080 } } };
  const graph = { ...input.graph, nodes: [...input.graph.nodes, host] };
  // typecast: preserve the compiler HTTP artifact role discriminator.
  const artifact = { ...input.artifact, nodeId: host.id, role: 'http' as const, executionNodeIds: [host.id, ...(input.artifact.executionNodeIds ?? [])] };
  const workloads = compileLocalRuntimeWorkloadContributions({ ...input, graph, artifacts: [artifact], ports: [{ artifactId: applicationRuntimeArtifactId(artifact), port: 24340 }] });
  const alias = workloads.connections.find(value => value.connectionEnvName === 'ARCHIMANCY_SIGNAL_DATABASE_URL');
  expect(alias).toBeUndefined();
  expect(workloads.processes[0]?.props.environmentNames).toContain('HOST');
  expect(workloads.processes[0]?.props.environmentNames).not.toContain('ARCHIMANCY_SIGNAL_DATABASE_URL');
});


it.each(['workflow', 'host'])('keeps a signal-free %s with two genuine database authorities admitted', kind => {
  const input = localRuntimeWorkloadFixture(undefined, undefined, { secondaryDatabase: true });
  expect(() => compileLocalRuntimeWorkloadContributions(input)).not.toThrow();
  const baseline = compileLocalRuntimeWorkloadContributions(input);
  expect(new Set(baseline.connections.map(value => value.implementationId)).size).toBe(2);
  const host: ApplicationProviderNode = { id: 'provider.neutral-host', kind: 'provider', name: 'neutral-host', stability: 'stable',
    interface: 'ApplicationHost', implementation: 'managed-application-host', config: { host: { port: 8080 } } };
  const graph = kind === 'host' ? { ...input.graph, nodes: [...input.graph.nodes, host] } : input.graph;
  // typecast: the neutral compiler fixture chooses one of the closed runtime roles.
  const artifact = { ...input.artifact, nodeId: kind === 'host' ? host.id : input.artifact.nodeId, role: kind === 'host' ? 'http' as const : 'workflow' as const };
  expect(() => compileLocalRuntimeWorkloadContributions({ ...input, graph, artifacts: [artifact], ports: [{ artifactId: applicationRuntimeArtifactId(artifact), port: 24340 }] })).not.toThrow();
  const workloads = compileLocalRuntimeWorkloadContributions({ ...input, graph, artifacts: [artifact], ports: [{ artifactId: applicationRuntimeArtifactId(artifact), port: 24340 }] });
  expect(new Set(workloads.connections.map(value => value.implementationId)).size).toBe(2);
  expect(workloads.connections.some(value => value.connectionEnvName === 'ARCHIMANCY_SIGNAL_DATABASE_URL')).toBe(false);
});

it('uses only the declared signal connection and refuses missing or conflicting reserved authority', () => {
  const input = localRuntimeWorkloadFixture(undefined, undefined, { secondaryDatabase: true });
  const baseline = compileLocalRuntimeWorkloadContributions(input);
  const first = baseline.connections[0], other = baseline.connections.find(value => value.implementationId !== first?.implementationId);
  if (!first || !other) throw new Error('Missing two genuine selected fixture authorities');
  // typecast: closed workflow role for the neutral declared-slot fixture.
  const artifact = { ...input.artifact, role: 'workflow' as const, signalDatabaseConnectionEnvName: other.connectionEnvName };
  const ports = [{ artifactId: applicationRuntimeArtifactId(artifact), port: 24340 }];
  const lower = (value = artifact, graph = input.graph) => compileLocalRuntimeWorkloadContributions({ ...input, graph, artifacts: [value], ports });
  expect(() => lower()).not.toThrow();
  const workloads = lower();
  expect(workloads.connections.find(value => value.connectionEnvName === 'ARCHIMANCY_SIGNAL_DATABASE_URL'))
    .toMatchObject({ implementationId: other.implementationId, consumers: other.consumers.map(consumer => ({ ...consumer, artifactId: applicationRuntimeArtifactId(artifact) })) });
  expect(() => lower({ ...artifact, signalDatabaseConnectionEnvName: 'NEUTRAL_UNISSUED_DATABASE_SLOT' }))
    .toThrow('LOCAL_RUNTIME_SIGNAL_DATABASE_AUTHORITY_MISSING');
  const origin = first.consumers[0]?.connection.consumerNodeId;
  if (!origin) throw new Error('Missing conflicting fixture consumer');
  const graph = { ...input.graph, nodes: input.graph.nodes.map(node => node.id === origin && node.kind === 'query' && node.database
    ? { ...node, database: { ...node.database, connectionEnvName: 'ARCHIMANCY_SIGNAL_DATABASE_URL' } } : node) };
  expect(() => lower(artifact, graph)).toThrow('LOCAL_RUNTIME_SIGNAL_DATABASE_AUTHORITY_AMBIGUOUS');
});

it('keeps the declared signal aliases independent for multiple workflows in one selected graph', () => {
  const input = localRuntimeWorkloadFixture(undefined, undefined, { secondaryDatabase: true });
  const baseline = compileLocalRuntimeWorkloadContributions(input);
  const first = baseline.connections[0], other = baseline.connections.find(value => value.implementationId !== first?.implementationId);
  const secondNode = input.graph.nodes.find(node => node.kind === 'query');
  if (!first || !other || !secondNode) throw new Error('Missing independent fixture authorities');
  // typecast: closed workflow discriminator for labelled compiler artifacts, not invoked workers.
  const role = 'workflow' as const;
  const artifacts = [
    { ...input.artifact, role, signalDatabaseConnectionEnvName: first.connectionEnvName },
    { ...input.artifact, role, nodeId: secondNode.id, name: 'other-worker', signalDatabaseConnectionEnvName: other.connectionEnvName },
  ];
  const workloads = compileLocalRuntimeWorkloadContributions({ ...input, artifacts,
    ports: artifacts.map((artifact, index) => ({ artifactId: applicationRuntimeArtifactId(artifact), port: 24340 + index })) });
  const aliases = workloads.connections.filter(value => value.connectionEnvName === 'ARCHIMANCY_SIGNAL_DATABASE_URL');
  expect(aliases).toHaveLength(2);
  for (const [index, artifact] of artifacts.entries()) {
    expect(aliases.find(value => value.workloadIdentity === `runtime:${applicationRuntimeArtifactId(artifact)}`)?.implementationId)
      .toBe(index === 0 ? first.implementationId : other.implementationId);
  }
});


it('refuses a registered required reader absent from the selected native delivery before issuing workloads', () => {
  const input = localRuntimeWorkloadFixture();
  const artifact = { ...input.artifact, requiredNativeEnvironment: {
    apiVersion: 'archimancy.requiredNativeEnvironment/v1alpha1', coverage: 'compiler-registered-readers',
    environmentNames: ['NEUTRAL_REQUIRED_ENDPOINT'] } } satisfies typeof input.artifact;
  expect(() => compileLocalRuntimeWorkloadContributions({ ...input, artifacts: [artifact] }))
    .toThrow(/LOCAL_RUNTIME_WORKLOAD_REQUIRED_ENVIRONMENT_UNISSUED: workload=.+; variable=NEUTRAL_REQUIRED_ENDPOINT/u);
  const supported = { ...artifact, requiredNativeEnvironment: { ...artifact.requiredNativeEnvironment, environmentNames: ['PORT'] } };
  expect(compileLocalRuntimeWorkloadContributions({ ...input, artifacts: [supported] }).processes).toHaveLength(1);
});

it('refuses undelivered selected query database and framework readers without changing the required manifest', () => {
  const input = localRuntimeWorkloadFixture();
  const query = input.graph.nodes.find(node => node.kind === 'query');
  if (query?.kind !== 'query' || !query.database) throw new Error('Missing genuine selected query database');
  const artifact = { ...input.artifact, frameworkCredentials: [
    { kind: 'cursor' as const, environmentName: 'ARCHIMANCY_CURSOR_SECRET' },
    { kind: 'context' as const, environmentName: 'ARCHIMANCY_CONTEXT_SECRET' },
  ], requiredNativeEnvironment: { apiVersion: 'archimancy.requiredNativeEnvironment/v1alpha1' as const,
    coverage: 'compiler-registered-readers' as const,
    environmentNames: ['ARCHIMANCY_CONTEXT_SECRET', 'ARCHIMANCY_CURSOR_SECRET', query.database.connectionEnvName].sort() } };
  expect(compileLocalRuntimeWorkloadContributions({ ...input, artifacts: [artifact] }).processes).toHaveLength(1);
  const withoutDatabase = { ...artifact, databaseConsumerNodeIds: [] };
  expect(() => compileLocalRuntimeWorkloadContributions({ ...input, artifacts: [withoutDatabase] }))
    .toThrow('LOCAL_RUNTIME_WORKLOAD_PROVIDER_UNLOWERED');
  // Missing the entire DB membership is rejected by the earlier provider
  // lowering gate; do not claim it reaches the later env-name check.
  for (const variable of ['ARCHIMANCY_CURSOR_SECRET', 'ARCHIMANCY_CONTEXT_SECRET']) {
    const missing = { ...artifact, frameworkCredentials: artifact.frameworkCredentials.filter(value => value.environmentName !== variable) };
    expect(() => compileLocalRuntimeWorkloadContributions({ ...input, artifacts: [missing] }))
      .toThrow(`LOCAL_RUNTIME_WORKLOAD_REQUIRED_ENVIRONMENT_UNISSUED: workload=reactive:${artifact.nodeId}; variable=${variable}`);
    expect(missing.requiredNativeEnvironment).toBe(artifact.requiredNativeEnvironment);
  }
});


it('requires the selected Local profile scheduler binding rather than borrowing a root provision', () => {
  for (const omitLocalSchedulerProfile of [false, true]) {
    const input = localRuntimeWorkloadFixture(undefined, undefined, { localSchedules:true,omitLocalSchedulerProfile });
    const implementation = input.plan.implementations.find(value => value.identity.provider.export === 'Scheduler.local');
    const schedule = input.graph.nodes.find(node => node.kind==='schedule');
    if (schedule?.kind!=='schedule') throw Error('MISSING_NEUTRAL_SCHEDULE');
    const provider = input.graph.nodes.find(node => node.id===schedule.scheduler.nodeId);
    if (provider?.kind!=='provider') throw Error('MISSING_NEUTRAL_SCHEDULER_PROVIDER');
    const control = applicationScheduleControlIdentity(input.graph.metadata.name);
    const artifact = {...input.artifact,nodeId:control.nodeId,name:control.serviceName,
      executionNodeIds:[schedule.id],databaseConsumerNodeIds:[schedule.id]};
    const lower = () => compileLocalRuntimeWorkloadContributions({...input,artifacts:[artifact],
      ports:[{artifactId:applicationRuntimeArtifactId(artifact),port:24340}]});
    if (omitLocalSchedulerProfile) {
      expect(implementation).toBeUndefined();expect(provider.config?.assemblyBinding).toBeUndefined();
      expect(lower).toThrow('LOCAL_RUNTIME_WORKLOAD_PROVIDER_UNLOWERED');
    } else {
      if (!implementation) throw Error('MISSING_SELECTED_NEUTRAL_LOCAL_SCHEDULER');
      expect(provider.config?.assemblyBinding).toMatchObject({implementationId:implementation.id,profile:'local'});
      expect(applicationInProcessImplementationDependencies(implementation,input.plan.dependencies)).toEqual([]);
      expect(lower().processes[0]?.props.environmentNames).toContain('ARCHIMANCY_SCHEDULE_STATE_PATH');
    }
  }
});

it('gives only a runtime secret reader workload its key file slot and reader connection', () => {
  const runtime: ApplicationProviderPrivateRuntimeContract = {
    apiVersion: 'archimancy.providerRuntime/v1alpha1', implementation: 'inert-external-identity',
    construct: { source: '() => { throw new Error("Inert constructor"); }' },
    validate: { source: '() => { throw new Error("Inert validator"); }' },
    credentials: [], postgres: [],
    isolation: { secretDelivery: 'readOnlyVolume', construction: 'selectedWorkloadOnly', publicContractExposure: 'none' },
  };
  const compile = (runtimeSecretReader: boolean) => {
    const input = localRuntimeWorkloadFixture(undefined, undefined,
      { externalIdentity: true, externalIdentityRuntime: runtime, externalIdentityEnvironment: false, runtimeSecretReader });
    return compileLocalRuntimeWorkloadContributions(input);
  };
  const reader = compile(true).processes[0]?.props.environmentNames ?? [];
  expect(reader).toContain('ARCHIMANCY_RUNTIME_SECRET_KEYS_PATH');
  expect(reader.some(name => name.startsWith('ARCHIMANCY_PRIVATE_POSTGRES_'))).toBe(true);
  const plain = compile(false).processes[0]?.props.environmentNames ?? [];
  expect(plain).not.toContain('ARCHIMANCY_RUNTIME_SECRET_KEYS_PATH');
});

it('gives a runtime secret reader connection the vault tables and, as custodian, only the completion function', () => {
  const runtime: ApplicationProviderPrivateRuntimeContract = {
    apiVersion: 'archimancy.providerRuntime/v1alpha1', implementation: 'inert-external-identity',
    construct: { source: '() => { throw new Error("Inert constructor"); }' },
    validate: { source: '() => { throw new Error("Inert validator"); }' },
    credentials: [], postgres: [],
    isolation: { secretDelivery: 'readOnlyVolume', construction: 'selectedWorkloadOnly', publicContractExposure: 'none' },
  };
  const workloads = compileLocalRuntimeWorkloadContributions(localRuntimeWorkloadFixture(undefined, undefined,
    { externalIdentity: true, externalIdentityRuntime: runtime, externalIdentityEnvironment: false, runtimeSecretReader: true }));
  const reader = workloads.connections.find(connection => connection.connectionEnvName.startsWith('ARCHIMANCY_PRIVATE_POSTGRES_'));
  expect(reader?.deferredStores).toEqual([]);
  // The reader slot shares the query-only gateway workload's login role, so it also holds the gateway's change positioner.
  expect(reader?.functions).toEqual([applicationPostgresModelChangePositionFunction, 'archimancy_runtime_secret_complete'].sort());
  expect(reader?.tables).toContainEqual({ schema: 'public', table: 'archimancy_runtime_secret_generations', access: 'write' });
  expect(reader?.tables).toContainEqual({ schema: 'public', table: 'archimancy_runtime_secret_requests', access: 'read' });
});

it('reads, not writes, a model a gateway lists only for its queries', () => {
  // The compiler lists a gateway query's read models among its database consumers; with no command on
  // that model the gateway's own role may only select from it.
  const input = localRuntimeWorkloadFixture();
  const model = input.graph.nodes.find(node => node.kind === 'model');
  if (!model) throw new Error('MISSING_NEUTRAL_MODEL');
  const artifact = { ...input.artifact, databaseConsumerNodeIds: [...input.artifact.databaseConsumerNodeIds ?? [], model.id] };
  const workloads = compileLocalRuntimeWorkloadContributions({ ...input, artifacts: [artifact] });
  const connection = workloads.connections.find(value => value.connectionEnvName === 'ARCHIMANCY_DATABASE_ITEMS_URL');
  expect(connection?.tables.filter(table => !table.table.startsWith('archimancy_'))).toEqual([{ schema: 'public', table: 'items', access: 'read' }]);
  expect(connection?.deferredStores).toEqual([]);
});

it('reads, not writes, an authority anchor model of a workload running its identity provider', () => {
  const input = localRuntimeWorkloadFixture(undefined, undefined, { httpServices: true });
  const identity = input.graph.nodes.find(value => value.kind === 'provider' && value.interface === 'IdentityProvider');
  const model = input.graph.nodes.find(value => value.kind === 'model');
  if (!identity || !model) throw new Error('MISSING_NEUTRAL_IDENTITY_OR_MODEL');
  const artifact = { ...input.artifact, executionNodeIds: [...input.artifact.executionNodeIds ?? [], identity.id],
    databaseConsumerNodeIds: [...input.artifact.databaseConsumerNodeIds ?? [], model.id] };
  const workloads = compileLocalRuntimeWorkloadContributions({ ...input, artifacts: [artifact] });
  const connection = workloads.connections.find(value => value.connectionEnvName === 'ARCHIMANCY_DATABASE_ITEMS_URL');
  expect(connection?.tables.filter(table => !table.table.startsWith('archimancy_'))).toEqual([{ schema: 'public', table: 'items', access: 'read' }]);
});

it('gives a schedule, stream processor or feed consumer its store tables, not a deferred store', () => {
  // These stores only verify their tables, which the framework migration creates, so the workload keeps its own role.
  const input = localRuntimeWorkloadFixture();
  const [connection] = applicationLocalWorkloadDatabaseConnections({ graph: input.graph, plan: input.plan, artifacts: [input.artifact] });
  const consumer = connection?.consumers[0];
  if (!consumer) throw new Error('MISSING_NEUTRAL_CONSUMER');
  const access = (consumerKind: 'schedule' | 'streamProcessor' | 'feed') => applicationLocalWorkloadDatabaseAccess({ graph: input.graph, plan: input.plan,
    artifacts: [input.artifact], consumers: [{ ...consumer, connection: { ...consumer.connection, consumerKind } }] });
  for (const [kind, tables] of [['schedule', applicationPostgresScheduleTables], ['streamProcessor', applicationPostgresStreamProcessorTables],
    ['feed', applicationPostgresFeedTables]] as const) {
    const value = access(kind);
    expect(value.deferredStores).toEqual([]);
    for (const table of tables) expect(value.tables).toContainEqual({ schema: 'public', table, access: 'write' });
  }
  expect(access('schedule').tables.some(table => table.table.startsWith('archimancy_stream_processor_'))).toBe(false);
  expect(access('feed').tables.some(table => table.table.startsWith('archimancy_schedule_') || table.table.startsWith('archimancy_stream_processor_'))).toBe(false);
});

it('gives a command-processor workload write access to archimancy_stream_processor_checkpoints for retired checkpoint pruning', () => {
  const input = localRuntimeWorkloadFixture();
  // typecast: minimal processor and model nodes isolate command-processor table grant inference.
  const graph = {
    ...input.graph,
    nodes: [
      ...input.graph.nodes,
      { id: 'processor.commands', kind: 'processor', name: 'commands', handlers: [] },
      { id: 'model.neutral-record', kind: 'model', runtime: { nativeRelational: { schema: 'public' }, tableName: 'neutral_records' } },
    ],
  } as unknown as typeof input.graph;
  const processorArtifact = { ...input.artifact, nodeId: 'processor.commands', role: 'processor' as const };
  // typecast: minimal model consumer connection for database access inference.
  const connection = { consumerKind: 'model', consumerNodeId: 'model.neutral-record' } as never;
  const value = applicationLocalWorkloadDatabaseAccess({
    graph,
    plan: input.plan,
    artifacts: [processorArtifact],
    consumers: [{ artifactId: applicationRuntimeArtifactId(processorArtifact), connection }],
  });
  expect(value.tables).toContainEqual({ schema: 'public', table: 'archimancy_stream_processor_checkpoints', access: 'write' });
});

it('gives an MCP workload its own role with the operation catalog tables, not a deferred store', () => {
  // The stateless MCP server only verifies the authority and catalog tables, which the framework migration creates.
  const input = localRuntimeWorkloadFixture();
  const artifact = { ...input.artifact, role: 'mcp' as const };
  const [connection] = applicationLocalWorkloadDatabaseConnections({ graph: input.graph, plan: input.plan, artifacts: [artifact] });
  const consumer = connection?.consumers[0];
  if (!consumer) throw new Error('MISSING_NEUTRAL_CONSUMER');
  const value = applicationLocalWorkloadDatabaseAccess({ graph: input.graph, plan: input.plan, artifacts: [artifact], consumers: [consumer] });
  expect(value.deferredStores).toEqual([]);
  for (const table of ['archimancy_operation_catalogs', 'archimancy_operation_catalog_references'])
    expect(value.tables).toContainEqual({ schema: 'public', table, access: 'write' });
});

it('gives the call-approval table only to a gateway that writes a model with an approval-gated operation', () => {
  const input = localRuntimeWorkloadFixture();
  // typecast: the neutral graph holds only the gateway, handler and model nodes that access inference reads.
  const graphWith = (approval: boolean) => ({ ...input.graph, nodes: [
    { id: 'gateway.records', kind: 'gateway', commands: [{ handler: { nodeId: 'commandHandler.record' } }] },
    { id: 'commandHandler.record', kind: 'commandHandler', model: { nodeId: 'model.record' } },
    { id: 'model.record', kind: 'model', runtime: { nativeRelational: { schema: 'public' }, tableName: 'records' },
      common: { operations: [{ name: 'delete', operation: 'delete', transport: 'command', publicId: 'Record.delete', authorization: 'application-defined',
        authority: { classification: 'application-policy', permissionIds: [], grantable: false, delegable: false, scope: { kind: 'all' },
          ...(approval ? { approval: { expiresIn: '10m', message: 'Remove?' } } : {}) } }] } },
  ] }) as unknown as typeof input.graph;
  const access = (approval: boolean, nodeId = 'gateway.records') => {
    const artifact = { ...input.artifact, nodeId };
    // typecast: the consumer connection carries only the model reference that access inference reads.
    const connection = { consumerKind: 'model', consumerNodeId: 'model.record' } as never;
    return applicationLocalWorkloadDatabaseAccess({ graph: graphWith(approval), plan: input.plan, artifacts: [artifact],
      consumers: [{ artifactId: applicationRuntimeArtifactId(artifact), connection }] });
  };
  for (const table of applicationPostgresApprovalTables) {
    expect(access(true).tables).toContainEqual({ schema: 'public', table, access: 'write' });
    // Controls: no approval policy, or a workload that is not the gateway writing the model.
    expect(access(false).tables.some(value => value.table === table)).toBe(false);
    expect(access(true, 'commandHandler.record').tables.some(value => value.table === table)).toBe(false);
  }
});

it('keeps a host that also runs an object store read-only on the models it serves', () => {
  const input = localRuntimeWorkloadFixture();
  // typecast: the neutral graph holds only the host, object store and model nodes that access inference reads.
  const graph = { ...input.graph, nodes: [
    { id: 'provider.neutral-host', kind: 'provider', interface: 'ApplicationHost' },
    { id: 'objectStore.neutral-files', kind: 'objectStore' },
    { id: 'provider.neutral-other', kind: 'provider', interface: 'NeutralUnknown' },
    { id: 'model.record', kind: 'model', runtime: { nativeRelational: { schema: 'public' }, tableName: 'records' } },
  ] } as unknown as typeof input.graph;
  const access = (executionNodeIds: string[]) => {
    // typecast: preserve the compiler HTTP artifact role discriminator.
    const artifact = { ...input.artifact, nodeId: 'provider.neutral-host', role: 'http' as const, executionNodeIds };
    // typecast: the consumer connection carries only the model reference that access inference reads.
    const connection = { consumerKind: 'model', consumerNodeId: 'model.record' } as never;
    return applicationLocalWorkloadDatabaseAccess({ graph, plan: input.plan, artifacts: [artifact],
      consumers: [{ artifactId: applicationRuntimeArtifactId(artifact), connection }] }).tables.find(value => value.table === 'records');
  };
  expect(access(['provider.neutral-host', 'objectStore.neutral-files'])).toEqual({ schema: 'public', table: 'records', access: 'read' });
  // Control: a member whose writes the graph does not state still keeps write access.
  expect(access(['provider.neutral-host', 'provider.neutral-other'])).toEqual({ schema: 'public', table: 'records', access: 'write' });
});

it('infers each workload connection its own tables: the models it reads, per database, plus the framework tables a query gateway uses', () => {
  const workloads = compileLocalRuntimeWorkloadContributions(localRuntimeWorkloadFixture(undefined, undefined, { secondaryDatabase: true, additionalQuery: true }));
  const application = (env: string) => workloads.connections.find(connection => connection.connectionEnvName === env);
  const primary = application('ARCHIMANCY_DATABASE_ITEMS_URL'), secondary = application('ARCHIMANCY_DATABASE_OTHER_ITEMS_URL');
  expect(primary?.tables.filter(table => !table.table.startsWith('archimancy_'))).toEqual([{ schema: 'public', table: 'items', access: 'read' }]);
  expect(secondary?.tables.filter(table => !table.table.startsWith('archimancy_'))).toEqual([{ schema: 'public', table: 'other_items', access: 'read' }]);
  // A query-only gateway: authority, catalog and observations, the change index columns, and no command or history table.
  for (const table of applicationPostgresQueryGatewayFrameworkTables) expect(primary?.tables).toContainEqual({ schema: 'public', table, access: 'write' });
  expect(primary?.tables).toContainEqual({ schema: 'public', table: 'archimancy_model_changes', access: 'read', columns: applicationPostgresModelChangeInvalidationColumns });
  expect(primary?.tables.some(table => table.table === 'archimancy_command_inbox' || table.table === 'archimancy_model_history')).toBe(false);
  expect(primary?.tables.some(table => table.table.startsWith('archimancy_runtime_secret_'))).toBe(false);
  expect(primary?.deferredStores).toEqual([]);
});

it('audits every runtime consumer kind: each gets its own tables, or names the store that keeps the runtime role', () => {
  // A workload's own role holds CONNECT by its grant and exactly these tables. A store that still creates its
  // schema at startup is named, and its workload keeps the runtime role (CONNECT and CREATE) until the store's
  // DDL moves into the framework migration. Search is covered with a real index in the compiler's search access test.
  const input = localRuntimeWorkloadFixture();
  const [connection] = applicationLocalWorkloadDatabaseConnections({ graph: input.graph, plan: input.plan, artifacts: [input.artifact] });
  const consumer = connection?.consumers[0];
  if (!consumer) throw new Error('MISSING_NEUTRAL_CONSUMER');
  const access = (role: typeof input.artifact.role, consumerKind = consumer.connection.consumerKind, signal = false) => {
    const artifact = { ...input.artifact, role, ...(signal ? { signalDatabaseConnectionEnvName: consumer.connection.connectionEnvName } : {}) };
    return applicationLocalWorkloadDatabaseAccess({ graph: input.graph, plan: input.plan, artifacts: [artifact],
      consumers: [{ ...consumer, artifactId: applicationRuntimeArtifactId(artifact), connection: { ...consumer.connection, consumerKind } }] });
  };
  const audit = {
    mcp: access('mcp'), actor: access('processor'), http: access('http'), gateway: access('reactive'), workflow: access('workflow'),
    schedule: access('processor', 'schedule'), streamProcessor: access('processor', 'streamProcessor'), feed: access('processor', 'feed'),
    agent: access('agent'), job: access('job'), lakehouse: access('lakehouse'), signalWorkflow: access('workflow', undefined, true),
  };
  expect(Object.fromEntries(Object.entries(audit).map(([kind, value]) => [kind, value.deferredStores]))).toEqual({
    mcp: [], actor: [], http: [], gateway: [], workflow: [], schedule: [], streamProcessor: [], feed: [],
    agent: ['agent-runtime'], job: [], lakehouse: ['lakehouse'], signalWorkflow: ['signal-store'],
  });
  // Every kind that can commit a model change keeps the full framework set; the query-only gateway keeps only what it reads,
  // and pure finite job workloads keep only job state + public stream facts.
  for (const [kind, value] of Object.entries(audit)) {
    if (kind === 'gateway' || kind === 'job') continue;
    for (const table of applicationPostgresFrameworkTables) expect(value.tables).toContainEqual({ schema: 'public', table, access: 'write' });
  }
  expect(audit.job.tables).toEqual([
    { schema: 'public', table: 'archimancy_public_stream_events', access: 'write' },
    { schema: 'public', table: 'items', access: 'read' },
  ]);
  expect(audit.job.functions).toEqual([]);
  // The query-only gateway's snapshot cursor reads the commit frontier and positions committed changes before reading them.
  expect(audit.gateway.tables.filter(table => table.table.startsWith('archimancy_')).map(table => table.table).sort())
    .toEqual([...applicationPostgresQueryGatewayFrameworkTables, 'archimancy_model_change_commit_frontier', 'archimancy_model_changes'].sort());
  expect(audit.gateway.tables).toContainEqual({ schema: 'public', table: 'archimancy_model_change_commit_frontier', access: 'read' });
  expect(audit.gateway.functions).toEqual([applicationPostgresModelChangePositionFunction]);
  for (const table of applicationPostgresScheduleTables) expect(audit.schedule.tables).toContainEqual({ schema: 'public', table, access: 'write' });
  for (const table of applicationPostgresStreamProcessorTables) expect(audit.streamProcessor.tables).toContainEqual({ schema: 'public', table, access: 'write' });
  for (const table of applicationPostgresFeedTables) expect(audit.feed.tables).toContainEqual({ schema: 'public', table, access: 'write' });
  expect(audit.gateway.tables.some(table => table.table.startsWith('archimancy_search_'))).toBe(false);
});

it('lowers external (provision: false) Envoy AI Gateway providers cleanly and declares explicit AWS STS slots only for aws-sts backends', () => {
  const buildWorker = (externalAI: 'plain' | 'aws-sts') => {
    const input = localRuntimeWorkloadFixture(undefined, undefined, { nativeWorkflow: true, workflowHttpCaller: false, externalAI });
    const worker = input.graph.nodes.find(node => node.kind === 'workflowWorker');
    const tasks = input.graph.nodes.filter(node => node.kind === 'taskHandler');
    if (!worker || tasks.length === 0) throw new Error('Expected workflow worker and task handlers');
    const workerArtifact = {
      ...input.artifact,
      nodeId: worker.id,
      name: 'inert-worker',
      role: 'workflow' as const,
      source: '/private/inert/worker.mjs',
      executionNodeIds: [worker.id, ...tasks.map(task => task.id)],
      databaseConsumerNodeIds: [],
      frameworkCredentials: [],
    };
    const workerId = applicationRuntimeArtifactId(workerArtifact);
    const workloads = compileLocalRuntimeWorkloadContributions({
      ...input,
      artifacts: [input.artifact, workerArtifact],
      ports: [...input.ports, { artifactId: workerId, port: 24342 }],
    });
    return { input, workloads, workerProcess: workloads.processes.find(process => process.artifact.nodeId === worker.id) };
  };

  const plain = buildWorker('plain');
  expect(plain.workerProcess).toBeDefined();
  expect(plain.workerProcess?.props.environmentNames).not.toContain('ARCHIMANCY_AWS_STS_PROFILE');
  expect(plain.workerProcess?.props.environmentNames).not.toContain('HOME');

  const federated = buildWorker('aws-sts');
  expect(federated.workerProcess).toBeDefined();
  expect(federated.workerProcess?.props.environmentNames).toEqual(expect.arrayContaining([
    'ARCHIMANCY_AWS_STS_PROFILE',
    'AWS_CONFIG_FILE',
    'AWS_SHARED_CREDENTIALS_FILE',
    'HOME',
    'PATH',
  ]));
  expect(federated.workerProcess?.props.sensitiveEnvironmentNames).not.toContain('ARCHIMANCY_AWS_STS_PROFILE');
  expect(federated.workerProcess?.props.sensitiveEnvironmentNames).not.toContain('PATH');
  // Non-STS receiver in the same application never receives the AWS STS slots.
  const receiverProcess = federated.workloads.processes.find(process => process.artifact.role === 'reactive');
  expect(receiverProcess?.props.environmentNames).not.toContain('ARCHIMANCY_AWS_STS_PROFILE');

  // Negative control: a managed (provision: true) Envoy AI Gateway provider without a contributor stays refused.
  const managedGraph = {
    ...federated.input.graph,
    nodes: federated.input.graph.nodes.map(node => (
      node.kind === 'provider' && node.interface === 'AI' && node.implementation === 'envoy-ai-gateway'
        && node.config && typeof node.config.ai === 'object' && node.config.ai !== null && !Array.isArray(node.config.ai)
        ? { ...node, config: { ...node.config, ai: { ...node.config.ai, provision: true } } }
        : node
    )),
  };
  const worker = federated.input.graph.nodes.find(node => node.kind === 'workflowWorker');
  const tasks = federated.input.graph.nodes.filter(node => node.kind === 'taskHandler');
  if (!worker || tasks.length === 0) throw new Error('Expected workflow worker and task handlers');
  const workerArtifact = {
    ...federated.input.artifact,
    nodeId: worker.id,
    name: 'inert-worker',
    role: 'workflow' as const,
    source: '/private/inert/worker.mjs',
    executionNodeIds: [worker.id, ...tasks.map(task => task.id)],
    databaseConsumerNodeIds: [],
    frameworkCredentials: [],
  };
  expect(() => compileLocalRuntimeWorkloadContributions({
    ...federated.input,
    graph: managedGraph,
    artifacts: [federated.input.artifact, workerArtifact],
    ports: [...federated.input.ports, { artifactId: applicationRuntimeArtifactId(workerArtifact), port: 24342 }],
  })).toThrow('LOCAL_RUNTIME_WORKLOAD_PROVIDER_UNLOWERED');
});

it('lowers external HTTP search providers whose runtimeEnvironment identically covers callableRuntime env alongside in-process HTTP retrievers', () => {
  const input = localRuntimeWorkloadFixture(undefined, undefined, {
    externalIdentity: true,
    externalIdentityEnvironment: {
      ARCHIMANCY_WEB_SEARCH_KIND: 'searxng',
      ARCHIMANCY_WEB_SEARCH_ENDPOINT: 'https://search.example.test',
      ARCHIMANCY_WEB_SEARCH_TIMEOUT_MS: '10000',
      ARCHIMANCY_WEB_SEARCH_MAX_RESPONSE_BYTES: '2000000',
    },
  });
  const externalProvider = input.graph.nodes.find(
    (node) => node.kind === 'provider' && node.interface === 'IdentityProvider',
  );
  const externalImpl = input.plan.implementations.find(
    (impl) => impl.identity.provider.export === 'Identity.external',
  );
  if (!externalProvider || !externalImpl) {
    throw new Error('Expected external provider and implementation.');
  }
  const externalWithMatchingCallable = {
    ...externalImpl,
    callableRuntime: {
      kind: 'runtime' as const,
      runtime: {
        env: {
          ARCHIMANCY_WEB_SEARCH_KIND: 'searxng',
          ARCHIMANCY_WEB_SEARCH_ENDPOINT: 'https://search.example.test',
          ARCHIMANCY_WEB_SEARCH_TIMEOUT_MS: '10000',
          ARCHIMANCY_WEB_SEARCH_MAX_RESPONSE_BYTES: '2000000',
        },
      },
    },
  };
  const plan = {
    ...input.plan,
    implementations: input.plan.implementations.map((impl) =>
      impl.id === externalImpl.id ? externalWithMatchingCallable : impl,
    ),
  };
  const contributors = input.requirements.contributions.flatMap((entry) => {
    const id = entry.implementation.deploymentContributor;
    return id
      ? [{ id, providers: [entry.implementation.identity.provider], contribute: () => entry.contribution }]
      : [];
  });
  const compiled = compileApplicationImplementationExecutionRequirements(plan, contributors);
  // typecast: narrow graph node referencing the external provider under test.
  const reference = { id: 'index.external-search', kind: 'index', provider: { nodeId: externalProvider.id } } as unknown as typeof externalProvider;
  const graph = { ...input.graph, nodes: [...input.graph.nodes, reference] };
  const artifact = {
    ...input.artifact,
    executionNodeIds: [...(input.artifact.executionNodeIds ?? []), reference.id],
  };
  const workloads = compileLocalRuntimeWorkloadContributions({
    ...input,
    graph,
    plan,
    requirements: compiled.artifact,
    requirementsDigest: compiled.digest,
    artifacts: [artifact],
    externalConfiguration: [{
      implementationId: externalImpl.id,
      environment: [
        { name: 'ARCHIMANCY_WEB_SEARCH_ENDPOINT', value: 'https://search.example.test' },
        { name: 'ARCHIMANCY_WEB_SEARCH_KIND', value: 'searxng' },
        { name: 'ARCHIMANCY_WEB_SEARCH_MAX_RESPONSE_BYTES', value: '2000000' },
        { name: 'ARCHIMANCY_WEB_SEARCH_TIMEOUT_MS', value: '10000' },
      ],
    }],
  });
  const process = workloads.processes[0];
  expect(process?.props.environmentNames).toEqual(expect.arrayContaining([
    'ARCHIMANCY_WEB_SEARCH_ENDPOINT',
    'ARCHIMANCY_WEB_SEARCH_KIND',
    'ARCHIMANCY_WEB_SEARCH_MAX_RESPONSE_BYTES',
    'ARCHIMANCY_WEB_SEARCH_TIMEOUT_MS',
  ]));
});

it('grants conversation companion tables to workloads writing a conversation-state model, in both Local and EKS plans, without widening read-only gateways', () => {
  const conversationTables = [
    'archimancy_conversations',
    'archimancy_conversation_messages',
    'archimancy_conversation_runs',
    'archimancy_conversation_run_events',
  ];
  const buildConnections = (schema: string) => {
    const input = localRuntimeWorkloadFixture(undefined, undefined, { nativeWorkflow: true, workflowHttpCaller: false, externalAI: 'aws-sts' });
    const worker = input.graph.nodes.find(node => node.kind === 'workflowWorker');
    const tasks = input.graph.nodes.filter(node => node.kind === 'taskHandler');
    const conversationModel = input.graph.nodes.find(node => node.kind === 'model');
    if (!worker || tasks.length === 0 || !conversationModel || !conversationModel.runtime || !conversationModel.common) {
      throw new Error('Expected workflow worker, task handlers, and model');
    }
    const graph = {
      ...input.graph,
      nodes: input.graph.nodes.map(node => (
        node.id === conversationModel.id && node.kind === 'model' && node.runtime && node.common
          ? {
            ...node,
            runtime: {
              ...node.runtime,
              tableName: 'archimancy_conversations',
              ...(node.runtime.nativeRelational
                ? { nativeRelational: { ...node.runtime.nativeRelational, schema } }
                : {}),
            },
            common: { ...node.common, runtimeRoles: ['archimancy.conversation-state/v1'] },
          }
          : node
      )),
    };
    const workerArtifact = {
      ...input.artifact,
      nodeId: worker.id,
      name: 'inert-ai-worker',
      role: 'workflow' as const,
      source: '/private/inert/ai-worker.mjs',
      executionNodeIds: [worker.id, ...tasks.map(task => task.id)],
      databaseConsumerNodeIds: [conversationModel.id],
      frameworkCredentials: [],
    };
    const gatewayArtifact = {
      ...input.artifact,
      databaseConsumerNodeIds: [...input.artifact.databaseConsumerNodeIds ?? [], conversationModel.id],
    };
    const connections = applicationLocalWorkloadDatabaseConnections({
      graph,
      plan: input.plan,
      artifacts: [gatewayArtifact, workerArtifact],
    });
    const workerIdentity = `runtime:${applicationRuntimeArtifactId(workerArtifact)}`;
    const gatewayIdentity = `runtime:${applicationRuntimeArtifactId(gatewayArtifact)}`;
    return {
      connections,
      workerIdentity,
      gatewayIdentity,
      workerConnection: connections.find(connection => connection.workloadIdentity === workerIdentity),
      gatewayConnection: connections.find(connection => connection.workloadIdentity === gatewayIdentity),
    };
  };

  for (const schema of ['public', 'conversation_store']) {
    const result = buildConnections(schema);
    expect(result.workerConnection?.deferredStores).toEqual([]);
    for (const table of conversationTables) {
      expect(result.workerConnection?.tables).toContainEqual({ schema, table, access: 'write' });
    }
    // Control: a read-only query gateway keeps read-only access on the root table and receives no companion grants.
    expect(result.gatewayConnection?.tables).toContainEqual({ schema, table: 'archimancy_conversations', access: 'read' });
    for (const companion of conversationTables.slice(1)) {
      expect(result.gatewayConnection?.tables.some(entry => entry.table === companion)).toBe(false);
    }
  }

  // EKS product plan propagates the exact same per-workload table grants into product.database-grants.
  const eksInput = buildConnections('public');
  const platformOutputs = neutralPlatformOutputs();
  const { plan, bindings } = compileApplicationEksProductPlan(
    {
      ...platformOutputs,
      services: {
        ...platformOutputs.services,
        postgres: {
          ...platformOutputs.services.postgres,
          clientImage: 'ghcr.io/cloudnative-pg/postgresql:18.7-system-trixie',
        },
      },
    },
    neutralProductSpec({ databases: [{ id: 'default', workloads: eksInput.connections }] }),
  );
  const workerRole = bindings.databases[0]?.workloads.find(entry => entry.workload === eksInput.workerIdentity)?.role;
  const gatewayRole = bindings.databases[0]?.workloads.find(entry => entry.workload === eksInput.gatewayIdentity)?.role;
  expect(workerRole).toBeDefined();
  expect(gatewayRole).toBeDefined();
  const grantsResource = plan.resources.find(resource => resource.id === 'product.database-grants');
  const spec = grantsResource?.configuration.spec;
  const serialized = JSON.stringify(spec);
  expect(serialized).toContain(workerRole);
  expect(serialized).toContain(gatewayRole);
  const databases = typeof spec === 'object' && spec !== null && !Array.isArray(spec) ? Reflect.get(spec, 'databases') : undefined;
  const firstDatabase = Array.isArray(databases) ? databases[0] : undefined;
  const roles = typeof firstDatabase === 'object' && firstDatabase !== null && !Array.isArray(firstDatabase) ? Reflect.get(firstDatabase, 'roles') : undefined;
  const findRoleTables = (roleName: string | undefined) => {
    if (!Array.isArray(roles) || !roleName) return undefined;
    const entry = roles.find(candidate => typeof candidate === 'object' && candidate !== null && Reflect.get(candidate, 'role') === roleName);
    return typeof entry === 'object' && entry !== null ? Reflect.get(entry, 'tables') : undefined;
  };
  const eksWorkerTables = findRoleTables(workerRole);
  const eksGatewayTables = findRoleTables(gatewayRole);
  for (const table of conversationTables) {
    expect(eksWorkerTables).toContainEqual({ schema: 'public', table, access: 'write' });
  }
  expect(eksGatewayTables).toContainEqual({ schema: 'public', table: 'archimancy_conversations', access: 'read' });
  for (const companion of conversationTables.slice(1)) {
    expect(Array.isArray(eksGatewayTables) && eksGatewayTables.some(entry => typeof entry === 'object' && entry !== null && Reflect.get(entry, 'table') === companion)).toBe(false);
  }
});

it('declares ARCHIMANCY_LAKEHOUSE_STATE_ROOT only when the graph contains local lakehouse nodes', () => {
  const plain = compileLocalRuntimeWorkloadContributions(localRuntimeWorkloadFixture());
  expect(plain.processes[0]?.props.environmentNames).not.toContain('ARCHIMANCY_LAKEHOUSE_STATE_ROOT');

  const input = localRuntimeWorkloadFixture();
  const baseProvider = input.graph.nodes.find(node => node.kind === 'provider');
  if (!baseProvider || baseProvider.kind !== 'provider') throw new Error('Missing fixture provider');
  const withLakehouse = compileLocalRuntimeWorkloadContributions({
    ...input,
    graph: {
      ...input.graph,
      nodes: [
        ...input.graph.nodes,
        {
          ...baseProvider,
          id: 'provider.lakehouse.neutral-history',
          interface: 'LakehouseDataset',
          implementation: 'duckdb-dataset',
          name: 'neutral-history',
          config: { qualification: { name: 'neutral-history' }, kind: 'duckdb-dataset', root: '.archimancy/state/lakehouse/neutral-history' },
        },
      ],
    },
  });
  expect(withLakehouse.processes[0]?.props.environmentNames).toContain('ARCHIMANCY_LAKEHOUSE_STATE_ROOT');
});

it('reuses the cached selected Alchemy plan across rebound workload artifactPath updates with bit-for-bit identical output', () => {
  const input = localRuntimeWorkloadFixture();
  // typecast: processor selects the non-reactive artifact family in this lowering fixture.
  const processor = { ...input.artifact, role: 'processor' as const };
  const id = applicationRuntimeArtifactId(processor);
  const before = compileLocalRuntimeWorkloadContributions({
    ...input,
    artifacts: [input.artifact, processor],
    ports: [...input.ports, { artifactId: id, port: 24341 }],
  });
  const basePlan = compileSelectedLocalAlchemyApplicationPlan({
    ...input,
    profile: 'local',
    implementationPlan: input.plan,
    workloads: before,
  });
  const nextDigest: `sha256:${string}` = `sha256:${'e'.repeat(64)}`;
  const edited = {
    ...processor,
    source: '/private/inert/rebound/processor.mjs',
    digest: nextDigest,
    container: {
      image: 'neutral:rebound',
      imageName: 'neutral',
      tag: 'rebound',
      baseImage: 'node:22',
      contextPath: '/private/inert/rebound',
      dockerfilePath: '/private/inert/rebound/Dockerfile',
      entrypoint: '/app/processor.mjs',
      command: ['node', '/app/processor.mjs'],
      sourceDigest: nextDigest,
    },
  };
  const rebound = rebindLocalRuntimeWorkloadArtifacts(before, new Map([[id, edited]]), []);
  const fastPlan = compileSelectedLocalAlchemyApplicationPlan({
    ...input,
    profile: 'local',
    implementationPlan: input.plan,
    workloads: rebound,
  });
  // Baseline reuse retains the exact frozen semantic and physical node tables
  // while recomputing native plan content digests for the rebound deployment.
  expect(fastPlan.semantic).toBe(basePlan.semantic);
  expect(fastPlan.physical.nodes).toBe(basePlan.physical.nodes);
  expect(fastPlan.physical.nativePlans[0]?.contentDigest).not.toBe(basePlan.physical.nativePlans[0]?.contentDigest);
  expect(Object.isFrozen(fastPlan)).toBe(true);

  // Compare against a completely cold plan compiled with a distinct requirements instance.
  const fresh = localRuntimeWorkloadFixture();
  const freshBefore = compileLocalRuntimeWorkloadContributions({
    ...fresh,
    artifacts: [fresh.artifact, { ...fresh.artifact, role: 'processor' as const }],
    ports: [...fresh.ports, { artifactId: id, port: 24341 }],
  });
  const freshRebound = rebindLocalRuntimeWorkloadArtifacts(freshBefore, new Map([[id, edited]]), []);
  const freshPlan = compileSelectedLocalAlchemyApplicationPlan({
    ...fresh,
    profile: 'local',
    implementationPlan: fresh.plan,
    workloads: freshRebound,
  });
  expect(canonicalJsonV1String(fastPlan)).toBe(canonicalJsonV1String(freshPlan));
});
