// typecast-file-boundary: Fixed generated/forged contract literals exercise
// real compiler issuance and deliberate invalid phase unions before effects.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ApplicationGraph, JsonObject, JsonValue } from '@archimancy/core';
import { compileApplicationImplementationExecutionRequirements, issueSelectedApplicationImplementationExecution } from '@archimancy/deployment-compiler/implementation-contributions';
import { digestApplicationDeploymentValue } from '@archimancy/deployment-contract';
import { expect, it } from 'vitest';
import { createApplicationAssemblyProfileCatalog } from '../../archimancy/src/application-assembly-profiles.js';
import { Database, secret, TransactionalDatabase } from '../../archimancy/src/index.js';
import { applicationLocalPostgresContributor } from '../../cli/src/application-local-postgres-contributor.js';
import { applicationLocalPostgresVolumeClaim, executeApplicationLocalPostgresWithAlchemy } from '../src/local-postgres-fenced-execution.js';

function fixture(stateRoot = '/private/no-created-state', alias = false, environmentCredential = false) {
  const catalog = createApplicationAssemblyProfileCatalog('neutral-two-databases');
  const image = `postgres@sha256:${'b'.repeat(64)}`;
  const selectedPlan = catalog.profile('local', profile => {
    const credentials = environmentCredential ? {
      administratorCredential: secret.env('ARCHIMANCY_TEST_NATIVE_ADMIN_C1629'),
      runtimeCredential: secret.env('ARCHIMANCY_TEST_NATIVE_RUNTIME_C1629'),
    } : {};
    const primary = Database.postgres.local({ context: 'primary', image, ...credentials });
    profile.provide(TransactionalDatabase.named('primary'), primary);
    profile.provide(TransactionalDatabase.named('rights'), alias ? primary : Database.postgres.local({ context: 'alias', image, ...credentials }));
  }).plan();
  const artifactDirectories = selectedPlan.implementations.map((implementation, index) => ({
    implementationId: implementation.id, directory: `/private/neutral-${index}`,
  }));
  const bindings = selectedPlan.implementations.map((implementation, index) => {
    const directory = artifactDirectories[index]?.directory;
    if (!directory) throw new Error('Missing fixture directory');
    const configuration = implementation.configuration;
    if (!isObject(configuration) || typeof configuration.context !== 'string') throw new Error('Missing selected context');
    return { implementationId: implementation.id, configurationDigest: implementation.identity.configurationDigest,
      resources: { implementationId: implementation.id, context: configuration.context,
        containerName: `neutral-${index}`, volumeName: `neutral-${index}-data`,
        image, port: 23450 + index,
        credentialFile: join(directory, 'administrator-password'),
        runtimeBootstrap: { credentialFile: join(directory, 'runtime-password'), scriptFile: join(directory, 'runtime-bootstrap.sh') },
      }, configuration: [], administratorCredential: environmentCredential
        ? { source: 'environment' as const, reference: 'ARCHIMANCY_TEST_NATIVE_ADMIN_C1629' }
        : { source: 'generated' as const },
      runtimeCredential: environmentCredential
        ? { source: 'environment' as const, reference: 'ARCHIMANCY_TEST_NATIVE_RUNTIME_C1629' }
        : { source: 'generated' as const },
    };
  });
  const issued = compileApplicationImplementationExecutionRequirements(selectedPlan, [applicationLocalPostgresContributor(bindings)]);
  const selected = selectedPlan.bindings.map((binding, index) => {
    const implementation = selectedPlan.implementations.find(candidate => candidate.id === binding.implementation);
    if (!implementation || !isObject(implementation.configuration)) throw new Error('Missing fixture implementation');
    return { graphNodeId: `provider.neutral-${index}`, bindingId: binding.id,
      implementationId: implementation.id, configurationDigest: implementation.identity.configurationDigest,
      context: implementation.configuration.context };
  });
  // typecast: fixed compiler-owned provider graph shape enters the selected
  // graph admission boundary; all fields used by the issuer are checked.
  const graph = { metadata: { name: selectedPlan.application }, nodes: selected.map(entry => ({
    id: entry.graphNodeId, kind: 'provider', interface: 'TransactionalDatabase', implementation: 'local-postgres',
    config: { assemblyBinding: { apiVersion: 'archimancy.assemblyBinding/v1alpha1',
      profile: selectedPlan.profile.id, profileDigest: selectedPlan.profile.digest,
      bindingId: entry.bindingId, implementationId: entry.implementationId,
      configurationDigest: entry.configurationDigest },
    transactionalDatabase: { kind: 'local-postgres', retention: 'retain', context: entry.context,
      ...(environmentCredential ? { administratorCredential: secret.env('ARCHIMANCY_TEST_NATIVE_ADMIN_C1629'),
        runtimeCredential: secret.env('ARCHIMANCY_TEST_NATIVE_RUNTIME_C1629') } : {}) } },
  })) } as unknown as ApplicationGraph;
  const selectionAuthority = issueSelectedApplicationImplementationExecution({ graph,
    profile: selectedPlan.profile.id, selectedPlan, requirements: issued.artifact,
    requirementsDigest: issued.digest, selected });
  const resources = bindings.map(binding => binding.resources);
  const contributions = issued.artifact.contributions.map(entry => ({ implementationId: entry.implementation.id,
    contribution: entry.contribution }));
  const dockerReads: string[] = [];
  const input = { stateRoot, application: selectedPlan.application, deploymentName: 'dev',
    selectionDigest: issued.artifact.implementationPlanDigest, selectedPlan, selectionAuthority,
    resources, contributions, requirements: issued.artifact, requirementsDigest: issued.digest,
    artifactDirectories,
    dockerCommand: async (_context: string, args: readonly string[]) => {
      dockerReads.push(args.join(' ')); throw new Error('DOCKER_READ_SENTINEL');
    },
  };
  return { input, dockerReads, bindings, graph, selected };
}

function isObject(value: JsonValue): value is JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

it('admits genuine compiler-issued selected native requirements through the pre-effect boundary', async () => {
  const stateRoot = await mkdtemp(join(tmpdir(), 'archimancy-issued-native-'));
  try {
    const { input, dockerReads } = fixture(stateRoot);
    expect(input.requirements.requirements.map(entry => entry.phase)).toEqual(['apply', 'readiness', 'apply', 'readiness']);
    expect(input.requirements.requirements.filter(entry => entry.phase === 'apply').map(entry => entry.coveredNodes.length)).toEqual([2, 2]);
    await expect(executeApplicationLocalPostgresWithAlchemy(input)).rejects.toThrow('LOCAL_POSTGRES_DOCKER_CONTEXT_UNRESOLVED');
    expect(dockerReads).toHaveLength(1);
  } finally { await rm(stateRoot, { recursive: true }); }
});

it('rejects caller-injected effect callbacks or configuration before lease/state/Docker', async () => {
  const { input, dockerReads } = fixture();
  await expect(executeApplicationLocalPostgresWithAlchemy({ ...input,
    ready: async () => {} } as typeof input)).rejects.toThrow('LOCAL_POSTGRES_SOURCE_OWNED_EFFECT_REQUIRED');
  await expect(executeApplicationLocalPostgresWithAlchemy({ ...input,
    apply: async () => ({ containerId: 'a'.repeat(64) }) } as typeof input))
    .rejects.toThrow('LOCAL_POSTGRES_SOURCE_OWNED_EFFECT_REQUIRED');
  await expect(executeApplicationLocalPostgresWithAlchemy({ ...input,
    configuration: {} } as typeof input))
    .rejects.toThrow('LOCAL_POSTGRES_SOURCE_OWNED_EFFECT_REQUIRED');
  expect(dockerReads).toEqual([]);
});

it('binds selected environment Secrets before lease/state/Docker without exposing their values', async () => {
  const stateRoot = await mkdtemp(join(tmpdir(), 'archimancy-selected-native-secret-'));
  const adminKey = 'ARCHIMANCY_TEST_NATIVE_ADMIN_C1629';
  const runtimeKey = 'ARCHIMANCY_TEST_NATIVE_RUNTIME_C1629';
  const previous = [process.env[adminKey], process.env[runtimeKey]];
  try {
    const { input, dockerReads } = fixture(stateRoot, false, true);
    delete process.env[adminKey];
    delete process.env[runtimeKey];
    await expect(executeApplicationLocalPostgresWithAlchemy(input)).rejects.toThrow('LOCAL_POSTGRES_CREDENTIAL_SOURCE_UNAVAILABLE');
    expect(dockerReads).toEqual([]);
    process.env[adminKey] = 'opaque-administrator';
    process.env[runtimeKey] = 'opaque-administrator';
    await expect(executeApplicationLocalPostgresWithAlchemy(input)).rejects.toThrow('LOCAL_POSTGRES_CREDENTIAL_SOURCE_CONFLICT');
    expect(dockerReads).toEqual([]);
    process.env[runtimeKey] = 'opaque-runtime';
    await expect(executeApplicationLocalPostgresWithAlchemy(input)).rejects.toThrow('LOCAL_POSTGRES_DOCKER_CONTEXT_UNRESOLVED');
    expect(dockerReads).toHaveLength(1);
    expect(JSON.stringify(input)).not.toContain('opaque-');
    const second = input.selectedPlan.implementations[1];
    if (!second || !isObject(second.configuration)) throw new Error('Missing selected sibling');
    const selectedConfiguration = second.configuration;
    const alteredPlan = { ...input.selectedPlan, implementations: input.selectedPlan.implementations.map(entry =>
      entry.id === second.id ? { ...entry, configuration: { ...selectedConfiguration,
        runtimeCredential: { source: 'environment', reference: 'FOREIGN_SECRET' } } } : entry) };
    await expect(executeApplicationLocalPostgresWithAlchemy({ ...input, selectedPlan: alteredPlan }))
      .rejects.toThrow('LOCAL_POSTGRES_SELECTED_REQUIREMENTS_INVALID');
    expect(dockerReads).toHaveLength(1);
  } finally {
    for (const [index, key] of [adminKey, runtimeKey].entries()) {
      if (previous[index] === undefined) delete process.env[key];
      else process.env[key] = previous[index];
    }
    await rm(stateRoot, { recursive: true });
  }
});

it('derives stable distinct physical volume labels from one persisted sibling nonce', () => {
  const { input } = fixture();
  const left = input.resources[0], right = input.resources[1];
  if (!left || !right) throw new Error('Missing fixture siblings');
  const nonce = 'a'.repeat(64);
  const first = applicationLocalPostgresVolumeClaim(left, nonce);
  expect(first).toEqual(applicationLocalPostgresVolumeClaim(left, nonce));
  expect(first.name).toBe(left.volumeName);
  expect(first.token).toMatch(/^[a-f0-9]{64}$/u);
  expect(applicationLocalPostgresVolumeClaim(right, nonce).token).not.toBe(first.token);
  expect(() => applicationLocalPostgresVolumeClaim(left, 'foreign')).toThrow('LOCAL_POSTGRES_VOLUME_CLAIM_INVALID');
});

it('admits two graph-selected binding aliases for one physical implementation without a second provider', async () => {
  const stateRoot = await mkdtemp(join(tmpdir(), 'archimancy-alias-native-'));
  try {
    const { input, dockerReads } = fixture(stateRoot, true);
    expect(input.selectedPlan.bindings).toHaveLength(2);
    expect(input.selectedPlan.implementations).toHaveLength(1);
    expect(input.selectionAuthority.selectedBindingIds).toHaveLength(2);
    await expect(executeApplicationLocalPostgresWithAlchemy(input)).rejects.toThrow('LOCAL_POSTGRES_DOCKER_CONTEXT_UNRESOLVED');
    expect(dockerReads).toHaveLength(1);
  } finally { await rm(stateRoot, { recursive: true }); }
});

it('rejects zero, missing, foreign and unselected graph bindings before lease/state/Docker', async () => {
  const { input, dockerReads, bindings, graph, selected } = fixture();
  const first = input.selectedPlan.bindings[0];
  if (!first) throw new Error('Missing fixture binding');
  const variants = [
    { name: 'zero', bindings: [] },
    { name: 'missing sibling', bindings: [first] },
    { name: 'foreign extra', bindings: [...input.selectedPlan.bindings, { ...first, id: 'binding.foreign' }] },
  ];
  for (const variant of variants) {
    const selectedPlan = { ...input.selectedPlan, bindings: variant.bindings };
    const compiled = compileApplicationImplementationExecutionRequirements(selectedPlan, [applicationLocalPostgresContributor(bindings)]);
    expect(() => issueSelectedApplicationImplementationExecution({ graph, profile: selectedPlan.profile.id,
      selectedPlan, requirements: compiled.artifact, requirementsDigest: compiled.digest, selected }), variant.name)
      .toThrow('SELECTED_IMPLEMENTATION_GRAPH_BINDINGS_INVALID');
    await expect(executeApplicationLocalPostgresWithAlchemy({ ...input, selectedPlan,
      selectionDigest: compiled.artifact.implementationPlanDigest, requirements: compiled.artifact,
      requirementsDigest: compiled.digest,
      contributions: compiled.artifact.contributions.map(entry => ({ implementationId: entry.implementation.id,
        contribution: entry.contribution })),
    }), variant.name).rejects.toThrow('LOCAL_POSTGRES_SELECTED_REQUIREMENTS_INVALID');
  }
  expect(() => issueSelectedApplicationImplementationExecution({ graph, profile: input.selectedPlan.profile.id,
    selectedPlan: input.selectedPlan, requirements: input.requirements,
    requirementsDigest: input.requirementsDigest, selected: selected.slice(1) }))
    .toThrow('SELECTED_IMPLEMENTATION_GRAPH_BINDINGS_INVALID');
  const foreignGraph = { ...graph, nodes: [...graph.nodes, { ...graph.nodes[0], id: 'provider.foreign' }] } as ApplicationGraph;
  expect(() => issueSelectedApplicationImplementationExecution({ graph: foreignGraph,
    profile: input.selectedPlan.profile.id, selectedPlan: input.selectedPlan,
    requirements: input.requirements, requirementsDigest: input.requirementsDigest, selected }))
    .toThrow('SELECTED_IMPLEMENTATION_GRAPH_BINDINGS_INVALID');
  await expect(executeApplicationLocalPostgresWithAlchemy({ ...input,
    selectionAuthority: { ...input.selectionAuthority } })).rejects.toThrow('LOCAL_POSTGRES_SELECTED_REQUIREMENTS_INVALID');
  expect(dockerReads).toEqual([]);
});

it('rejects recomputed forged phase, node coverage, IDs, prerequisites and contracts before lease/state/Docker', async () => {
  const { input, dockerReads } = fixture();
  const baseline = input.requirements;
  const fake = (changes: (entries: typeof baseline.requirements) => typeof baseline.requirements) => {
    const requirements = { ...baseline, requirements: changes(baseline.requirements) };
    return { ...input, requirements, requirementsDigest: digestApplicationDeploymentValue(requirements) };
  };
  const mutations = [
    fake(entries => entries.map(entry => ({ ...entry, phase: entry.phase === 'apply' ? 'invented-one' as 'apply' : 'invented-two' as 'readiness' }))),
    fake(entries => entries.map(entry => entry.phase === 'apply' ? { ...entry, coveredNodes: [] } : entry)),
    fake(entries => entries.map(entry => ({ ...entry, id: `foreign-${entry.id}` }))),
    fake(entries => entries.map(entry => entry.phase === 'readiness' ? { ...entry, prerequisites: [] } : entry)),
    fake(entries => entries.map(entry => entry.phase === 'apply' ? { ...entry, contract: 'foreign/contributor' } : entry)),
  ];
  for (const candidate of mutations) {
    await expect(executeApplicationLocalPostgresWithAlchemy(candidate)).rejects.toThrow('LOCAL_POSTGRES_SELECTED_REQUIREMENTS_INVALID');
  }
  expect(dockerReads).toEqual([]);
});

it('rejects cloned compiler output, changed selected plan, altered sibling and foreign private artifact before work', async () => {
  const { input, dockerReads } = fixture();
  const clone = structuredClone(input.requirements);
  await expect(executeApplicationLocalPostgresWithAlchemy({ ...input, requirements: clone,
    requirementsDigest: digestApplicationDeploymentValue(clone) })).rejects.toThrow('LOCAL_POSTGRES_SELECTED_REQUIREMENTS_INVALID');
  const selectedPlan = { ...input.selectedPlan, application: 'foreign' };
  await expect(executeApplicationLocalPostgresWithAlchemy({ ...input, selectedPlan }))
    .rejects.toThrow('LOCAL_POSTGRES_SELECTED_REQUIREMENTS_INVALID');
  const first = input.contributions[0];
  const firstDirectory = input.artifactDirectories[0];
  if (!first || !firstDirectory) throw new Error('Missing fixture');
  await expect(executeApplicationLocalPostgresWithAlchemy({ ...input, contributions: [
    { ...first, contribution: { ...first.contribution, physicalClaims: [] } }, ...input.contributions.slice(1),
  ] })).rejects.toThrow('LOCAL_POSTGRES_SELECTED_REQUIREMENTS_INVALID');
  await expect(executeApplicationLocalPostgresWithAlchemy({ ...input, artifactDirectories: [
    { ...firstDirectory, directory: '/private/foreign' }, ...input.artifactDirectories.slice(1),
  ] })).rejects.toThrow('LOCAL_POSTGRES_ARTIFACT_AUTHORITY_INVALID');
  expect(dockerReads).toEqual([]);
});

it('rejects even a genuinely issued artifact when the selected native readiness contract is foreign', async () => {
  const { input, dockerReads, bindings, graph, selected } = fixture();
  const selectedPlan = { ...input.selectedPlan, implementations: input.selectedPlan.implementations.map(entry => ({
    ...entry, readiness: 'foreign/readiness',
  })) };
  const issued = compileApplicationImplementationExecutionRequirements(selectedPlan, [applicationLocalPostgresContributor(bindings)]);
  const selectionAuthority = issueSelectedApplicationImplementationExecution({ graph, profile: selectedPlan.profile.id,
    selectedPlan, requirements: issued.artifact, requirementsDigest: issued.digest, selected });
  await expect(executeApplicationLocalPostgresWithAlchemy({ ...input, selectedPlan, selectionAuthority,
    selectionDigest: issued.artifact.implementationPlanDigest, requirements: issued.artifact,
    requirementsDigest: issued.digest,
    contributions: issued.artifact.contributions.map(entry => ({ implementationId: entry.implementation.id,
      contribution: entry.contribution })),
  })).rejects.toThrow('LOCAL_POSTGRES_SELECTED_REQUIREMENTS_INVALID');
  expect(dockerReads).toEqual([]);
});
