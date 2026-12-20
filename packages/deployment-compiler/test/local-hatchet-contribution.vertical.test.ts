import { app, WorkflowEngine } from '../../archimancy/src/index.js';
import type { ApplicationImplementationPlanNode } from '@archimancy/core';
import { localHatchetLiteImage, type ApplicationLocalHatchetAllocation } from '@archimancy/deployment-contract';
import { expect, it } from 'vitest';
import { applicationLocalHatchetContributor, assertApplicationLocalHatchetContribution } from '../src/local-hatchet-contribution.js';

const images = { postgresImage: `postgres@sha256:${'a'.repeat(64)}`, liteImage: localHatchetLiteImage };
const original = { name: 'inert-local-workflows', namespace: 'inert-system', provision: true,
  // typecast: Controlled fixture values and expected inventory members exercise exact admission and refusal cases.
  mode: 'stack' as const, tokenKey: 'HATCHET_CLIENT_TOKEN',
  // typecast: Controlled fixture values and expected inventory members exercise exact admission and refusal cases.
  worker: { replicas: 1, taskSlots: 8, durableSlots: 8, scaling: { mode: 'fixed' as const } } };

function selected(options: Parameters<typeof WorkflowEngine.hatchet>[0] = original, aliases = false) {
  const application = app('inert-native-hatchet');
  const engine = WorkflowEngine.hatchet(options);
  application.provide(WorkflowEngine, engine);
  const mirror = WorkflowEngine.named('mirror');
  if (aliases) application.provide(mirror, engine);
  application.profile('local', profile => {
    profile.provide(WorkflowEngine, engine);
    if (aliases) profile.provide(mirror, engine);
  });
  const plan = application.implementationPlan('local');
  const implementations = plan.implementations.filter(value => value.identity.provider.export === 'WorkflowEngine.hatchet');
  const implementation = implementations[0];
  if (!implementation) throw new Error('Missing public selected Hatchet implementation');
  const allocation: ApplicationLocalHatchetAllocation = {
    implementationId: implementation.id, configurationDigest: implementation.identity.configurationDigest,
    context: 'inert-daemon', ...images, networkName: 'inert-hatchet-network', databaseAlias: 'hatchet-db',
    databaseVolumeName: 'inert-hatchet-data', databaseContainerName: 'inert-hatchet-db', liteContainerName: 'inert-hatchet-lite',
    databasePort: 24991, apiPort: 24992, grpcPort: 24993, artifactDirectory: '/private/inert/hatchet-artifacts',
    artifactUid: 501, artifactGid: 20, tokenLifetimeSeconds: 90 * 24 * 60 * 60,
    operationalDatabase: { maxConnections: 400, poolMaxConnections: 50, queueMaxConnections: 50, ddlMaxConnections: 5 },
  };
  return { plan, implementation, implementations, allocation };
}

it('preserves the public selected stack settings in one secret-free ordered contribution', () => {
  const { implementation, allocation } = selected();
  const contribution = applicationLocalHatchetContributor([allocation], images).contribute(implementation, []);
  expect(contribution.nodes.map(node => node.spec.resourceType)).toEqual([
    'alchemy/Docker/Network', 'alchemy/Docker/Volume', 'alchemy/Docker/Container',
    'alchemy/Local/HatchetDatabaseReadiness', 'alchemy/Docker/Container', 'alchemy/Local/HatchetReadiness',
  ]);
  expect(contribution.nodes[5]?.spec.configuration).toMatchObject({ selectedSettings: {
    ...original, admission: { replayWindowSeconds: 604800, cleanupIntervalSeconds: 300, cleanupBatchSize: 1000 },
  } });
  expect(contribution.physicalClaims).toHaveLength(6);
  expect(contribution.edges).toHaveLength(7);
  expect(contribution.nodes[1]?.lifecycle.deletion).toBe('retain');
  expect(contribution.nodes.flatMap(node => node.outputs).every(output => output.sensitivity === 'public')).toBe(true);
  expect(JSON.stringify(contribution)).not.toContain('ADMIN_PASSWORD');
  expect(() => assertApplicationLocalHatchetContribution(contribution, implementation, allocation, images)).not.toThrow();
});

it('coalesces public provider aliases into the selected implementation instead of allocating a second engine', () => {
  const { plan, implementation, implementations, allocation } = selected(original, true);
  expect(implementations).toHaveLength(1);
  expect(plan.bindings.filter(binding => binding.implementation === implementation.id)).toHaveLength(2);
  expect(applicationLocalHatchetContributor([allocation], images).contribute(implementation, []).nodes).toHaveLength(6);
  expect(() => applicationLocalHatchetContributor([allocation, allocation], images)).toThrow('ALLOCATION_DUPLICATE');
});

// typecast: Controlled fixture members and tuple cases exercise exact custody, readiness and refusal semantics.
it.each([
  ['mode', { mode: 'ha' }],
  ['tls', { tls: true }],
  ['dashboard', { dashboard: 'disabled' }],
  ['database sizing', { database: { storageSize: '2Gi' } }],
  ['external database', { database: { provision: false } }],
  ['external token', { workerTokenSecret: { apiVersion: 'v1', kind: 'Secret', name: 'external-token', namespace: 'neutral-system' } }],
  ['scaling', { worker: { scaling: { mode: 'kedaHatchetSlots', maxReplicas: 2 } } }],
  ['image', { worker: { image: 'node:latest' } }],
] as const)('refuses %s before resource effects instead of dropping the authored contract', (_name, delta) => {
  const { implementation, allocation } = selected();
  // typecast: Controlled fixture values and expected inventory members exercise exact admission and refusal cases.
  const altered = { ...implementation, configuration: { ...implementation.configuration as object, ...delta } } as ApplicationImplementationPlanNode;
  expect(() => applicationLocalHatchetContributor([allocation], images).contribute(altered, [])).toThrow('UNSUPPORTED');
});

it('rejects digest, dependency, physical collision and foreign image mismatches', () => {
  const { implementation, allocation } = selected();
  expect(() => applicationLocalHatchetContributor([{ ...allocation, configurationDigest: `sha256:${'b'.repeat(64)}` }], images)
    .contribute(implementation, [])).toThrow('SELECTED_BINDING_INVALID');
  expect(() => applicationLocalHatchetContributor([{ ...allocation, liteImage: `ghcr.io/hatchet-dev/hatchet/hatchet-lite@sha256:${'c'.repeat(64)}` }], images)).toThrow('PHYSICAL_ALLOCATION_INVALID');
  expect(() => applicationLocalHatchetContributor([{ ...allocation, grpcPort: allocation.apiPort }], images)).toThrow('PHYSICAL_ALLOCATION_INVALID');
  expect(() => applicationLocalHatchetContributor([allocation, { ...allocation, implementationId: 'another-selected-engine' }], images)).toThrow('PHYSICAL_ALLOCATION_COLLISION');
  const contributor = applicationLocalHatchetContributor([allocation], images);
  // The exact existing dependency edge/contribution is irrelevant: this route
  // has not implemented any separately selected database or provider binding.
  // typecast: Controlled fixture values and expected inventory members exercise exact admission and refusal cases.
  expect(() => contributor.contribute(implementation, [{}] as never)).toThrow('SELECTED_BINDING_INVALID');
});

it('keeps an explicit capacity refusal for authored database sizing', () => {
  const { implementation, allocation } = selected();
  // typecast: Controlled fixture values and expected inventory members exercise exact admission and refusal cases.
  const altered = { ...implementation, configuration: { ...implementation.configuration as object, database: { storageSize: '2Gi' } } } as ApplicationImplementationPlanNode;
  expect(() => applicationLocalHatchetContributor([allocation], images).contribute(altered, []))
    .toThrow('requires=capacity-backed-durable-volume');
});

it('captures nested physical limits instead of following mutable caller input', () => {
  const { implementation, allocation } = selected();
  const limits = { ...allocation.operationalDatabase };
  const mutable = { ...allocation, operationalDatabase: limits };
  const contributor = applicationLocalHatchetContributor([mutable], images);
  limits.maxConnections = 999;
  expect(contributor.contribute(implementation, []).nodes[2]?.spec.configuration)
    .toMatchObject({ operationalDatabase: { maxConnections: allocation.operationalDatabase.maxConnections } });
});

it('regeneration catches altered network membership, readiness order and digest-covered settings', () => {
  const { implementation, allocation } = selected();
  const contribution = applicationLocalHatchetContributor([allocation], images).contribute(implementation, []);
  const reordered = { ...contribution, edges: contribution.edges.slice(1) };
  expect(() => assertApplicationLocalHatchetContribution(reordered, implementation, allocation, images)).toThrow('NATIVE_CONTRIBUTION_INVALID');
  const db = contribution.nodes[2];
  if (!db || db.kind !== 'externalProvider') throw new Error('Missing native DB');
  const changed = { ...contribution, nodes: contribution.nodes.map((node, index) => index !== 2 ? node : {
    // typecast: Controlled fixture values and expected inventory members exercise exact admission and refusal cases.
    ...db, inputs: { ...db.inputs, network: { kind: 'output' as const, nodeId: 'foreign.network', output: 'name', sensitivity: 'public' as const, persistence: 'state' as const } },
  }) };
  expect(() => assertApplicationLocalHatchetContribution(changed, implementation, allocation, images)).toThrow('NATIVE_CONTRIBUTION_INVALID');
});


it('binds the selected declared physical tuple to every contributed and reconstructed port', () => {
  const physical = { databasePort: 25441, apiPort: 25442, grpcPort: 25443 };
  const { implementation, allocation } = selected({ ...original, physical });
  const matched = { ...allocation, ...physical };
  const contribution = applicationLocalHatchetContributor([matched], images).contribute(implementation, []);
  expect(contribution.nodes[2]?.spec.configuration).toMatchObject({ port: physical.databasePort });
  expect(contribution.nodes[4]?.spec.configuration).toMatchObject({ apiPort: physical.apiPort, grpcPort: physical.grpcPort });
  expect(() => assertApplicationLocalHatchetContribution(contribution, implementation, matched, images)).not.toThrow();
  for (const key of ['databasePort', 'apiPort', 'grpcPort'] as const) {
    expect(() => applicationLocalHatchetContributor([{ ...matched, [key]: matched[key] + 10 }], images).contribute(implementation, []))
      .toThrow('LOCAL_HATCHET_SELECTED_PHYSICAL_PORTS_CHANGED');
  }
});
