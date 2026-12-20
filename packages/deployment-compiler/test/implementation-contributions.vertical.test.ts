// typecast-file-boundary: Invalid imported plan variants exercise preflight rejection.
import {
  type ApplicationGraph,
  type ApplicationImplementationDeclaration,
  resolveApplicationImplementationPlan,
  sourceProvenance,
} from '@archimancy/core';
import { expect, it, vi } from 'vitest';
import { digestApplicationDeploymentValue } from '@archimancy/deployment-contract';
import { config, secret } from '../../archimancy/src/index.js';
import { applicationLocalPostgresResourcePlan, applicationLocalPostgresResourcesFromPlan } from '../../deployment-alchemy/src/local-postgres-resources.js';
import {
  type ApplicationImplementationPhysicalContributor,
  compileApplicationImplementationContributions,
  compileApplicationImplementationExecutionRequirements,
  applicationInProcessImplementationDependencies,
  applicationExternalRuntimeEnvironment,
  applicationCallableRuntimeEnvironment,
  isApplicationInProcessImplementation,
  isIssuedApplicationImplementationExecutionRequirements,
  pruneUnreachedApplicationImplementations,
} from '../src/implementation-contributions.js';

const provenance = sourceProvenance({ origin: 'authored', module: 'src/providers.ts', symbol: 'assembly' });
function declaration(key: string, dependencies: ApplicationImplementationDeclaration['dependencies'] = []): ApplicationImplementationDeclaration {
  return {
    key, capability: { interface: key },
    provider: { package: '@example/provider', export: key, version: '1' },
    identity: { kind: 'named', name: key }, provenance,
    configuration: { kind: key }, configurationDigest: `sha256:${'a'.repeat(64)}`,
    configurationSources: [], guarantees: ['ready'], runtimeAdapter: `${key}/runtime`,
    deploymentContributor: `${key}/contributor`, readiness: `${key}/ready`,
    lifecycle: 'application', migration: `${key}/migration`, evidence: [], maturity: 'experimental', dependencies,
  };
}
const database = declaration('database');
const dependency = {
  slot: 'database', requirement: database.capability, requiredGuarantees: ['ready'],
  operations: ['transaction.use'], input: { kind: 'implementation' as const, declaration: 'database' },
  visibility: 'private' as const,
};
function fixture() {
  const { deploymentContributor: _contributor, ...external } = declaration('external');
  return resolveApplicationImplementationPlan({
    application: 'example', profile: { id: 'assembly', digest: `sha256:${'b'.repeat(64)}`, provenance: [provenance] },
    declarations: [database, declaration('first', [dependency]), declaration('second', [dependency]),
      { ...external, lifecycle: 'external' }],
    bindings: ['first', 'second', 'external'].map(key => ({
      id: `binding.${key}`, capability: { interface: key }, implementation: key, provenance,
    })),
  });
}
const native = (implementationId = 'example.database') => ({
  ...applicationLocalPostgresResourcePlan({
    implementationId, context: 'owned-engine', containerName: 'owned-db', volumeName: 'owned-data',
    image: `postgres@sha256:${'c'.repeat(64)}`, port: 23452, credentialFile: '/private/owned/password',
  }),
  compositionFragments: [],
});
function contributors() {
  const calls: string[] = [];
  const supplied: ApplicationImplementationPhysicalContributor[] = ['database', 'first', 'second'].map(key => ({
    id: `${key}/contributor`, providers: [{ package: '@example/provider', export: key, version: '1' }],
    contribute(implementation, dependencies) {
      calls.push(implementation.identity.provider.export);
      if (key === 'database') return native();
      expect(dependencies).toHaveLength(1);
      expect(dependencies[0]?.edge.operations).toEqual(['transaction.use']);
      expect(dependencies[0]?.edge.visibility).toBe('private');
      expect(dependencies[0]?.contribution.nodes).toHaveLength(2);
      expect(Object.isFrozen(dependencies[0]?.contribution.nodes[0])).toBe(true);
      return { nodes: [], edges: [], compositionFragments: [] };
    },
  }));
  return { supplied, calls };
}

it('binds complete managed apply and all implementation readiness requirements to one artifact', () => {
  const { supplied } = contributors();
  const plan = fixture();
  const result = compileApplicationImplementationExecutionRequirements(plan, supplied);
  expect(result.digest).toBe(digestApplicationDeploymentValue(result.artifact));
  expect(result.artifact.implementationPlanDigest).toBe(digestApplicationDeploymentValue(plan));
  const requirements = result.artifact.requirements;
  expect(requirements.filter(entry => entry.phase === 'readiness')).toHaveLength(4);
  expect(requirements.filter(entry => entry.phase === 'apply')).toHaveLength(1);
  const database = result.artifact.contributions.find(entry => entry.implementation.identity.provider.export === 'database');
  if (!database) throw new Error('Missing database');
  const apply = requirements.find(entry => entry.implementationId === database.implementation.id && entry.phase === 'apply');
  const ready = requirements.find(entry => entry.implementationId === database.implementation.id && entry.phase === 'readiness');
  if (!apply || !ready) throw new Error('Missing required database work');
  expect(apply.coveredNodes).toEqual(database.contribution.nodes.map(node => node.id).sort());
  expect(ready.prerequisites).toContain(apply.id);
  for (const edge of plan.dependencies) {
    const consumerReady = requirements.find(entry => entry.implementationId === edge.consumer && entry.phase === 'readiness');
    expect(consumerReady?.prerequisites).toContain(ready.id);
  }
  expect(result.artifact.dependencies).toEqual(plan.dependencies);
  expect(Object.isFrozen(requirements[0]?.prerequisites)).toBe(true);
  expect(Object.isFrozen(result.artifact.contributions)).toBe(true);
  expect(isIssuedApplicationImplementationExecutionRequirements(result.artifact, result.digest)).toBe(true);
  const forgery = structuredClone(result.artifact);
  expect(digestApplicationDeploymentValue(forgery)).toBe(result.digest);
  expect(isIssuedApplicationImplementationExecutionRequirements(forgery, result.digest)).toBe(false);
});

it('classifies only infrastructure-free, source-free, dependency-free application implementations as in-process', () => {
  const { deploymentContributor: _contributor, ...base } = declaration('inline');
  const binding = { apiVersion: 'archimancy.configurationBinding/v1alpha1', kind: 'config', source: 'environment',
    reference: 'INLINE_ENDPOINT', valueType: 'string', required: true };
  const plan = (variant: Partial<ApplicationImplementationDeclaration>) => {
    const inline = { ...base, ...variant } as ApplicationImplementationDeclaration;
    const resolved = resolveApplicationImplementationPlan({
      application: 'example', profile: { id: 'assembly', digest: `sha256:${'b'.repeat(64)}`, provenance: [provenance] },
      declarations: [database, inline],
      bindings: ['database', 'inline'].map(key => ({ id: `binding.${key}`, capability: { interface: key }, implementation: key, provenance })),
    });
    const implementation = resolved.implementations.find(entry => entry.identity.provider.export === 'inline');
    if (!implementation) throw new Error('Missing inline implementation');
    return isApplicationInProcessImplementation(implementation, resolved.dependencies);
  };
  expect(plan({})).toBe(true);
  // Owned infrastructure, external/retained lifecycles, typed sources and
  // implementation dependencies need their owning contributor or connection.
  expect(plan({ deploymentContributor: 'inline/contributor' })).toBe(false);
  expect(plan({ lifecycle: 'external' })).toBe(false);
  expect(plan({ lifecycle: 'retained' })).toBe(false);
  expect(plan({ configuration: { kind: 'inline', endpoint: binding } })).toBe(false);
  expect(plan({ configurationSources: [{ kind: 'config', reference: 'INLINE_ENDPOINT', required: true }] })).toBe(false);
  expect(plan({ dependencies: [{ ...dependency }] })).toBe(false);
  // A callable runtime binding whose selected local branch is literal
  // environment only is projected by the consuming workload's lowering.
  expect(plan({ callableRuntime: { kind: 'runtime', runtime: {} } })).toBe(true);
  expect(plan({ callableRuntime: { kind: 'runtime', runtime: { env: { NEUTRAL_MODE: 'deterministic' } } } })).toBe(true);
  expect(plan({ callableRuntime: { kind: 'targetSelection', targets: {
    local: { kind: 'runtime', runtime: { env: { NEUTRAL_MODE: 'deterministic' } } } } } })).toBe(true);
  // Secret references, volumes, permissions, readiness dependencies, unresolved
  // installation references and branches the local host cannot select carry a
  // projection the in-process class never delivers; they stay refused.
  const secretRef = { apiVersion: 'v1', kind: 'Secret', name: 'neutral-runtime' };
  for (const runtime of [{ env: { NEUTRAL_MODE: 'deterministic' }, secretEnv: { NEUTRAL_TOKEN: { secret: secretRef, key: 'token' } } },
    { secretRefs: [secretRef] }, { volumeMounts: ['neutral-cache'] }, { permissions: [{ resource: 'neutral', verbs: ['read'] }] },
    { readiness: { dependencies: [secretRef] } }, { env: { NEUTRAL_ENDPOINT: `\${schema.spec.neutral.endpoint}` } },
    { env: { NODE_OPTIONS: '--require=/private/neutral.js' } }]) {
    expect(plan({ callableRuntime: { kind: 'runtime', runtime } })).toBe(false);
  }
  expect(plan({ callableRuntime: { kind: 'targetSelection', targets: { kubernetes: { kind: 'runtime', runtime: {} } } } })).toBe(false);
  expect(plan({ callableRuntime: { kind: 'profileSelection', selector: `\${schema.spec.variant}`, cases: {},
    default: { kind: 'runtime', runtime: {} } } })).toBe(false);
});

// A provider-generated descriptor and token with the mixed high-entropy shape of a generated secret.
const generatedToken = 'Neutral1-Neutral2-Neutral3-Neutral4';
const generatedDescriptor = JSON.stringify({ definition: { id: 'neutral-decision.v1', digest: generatedToken }, provider: { kind: 'Fixed_1' } });

it('reads only the literal local environment of a callable runtime binding, naming every refused projection', () => {
  const { deploymentContributor: _contributor, ...base } = declaration('inline');
  const resolved = resolveApplicationImplementationPlan({
    application: 'example', profile: { id: 'assembly', digest: `sha256:${'b'.repeat(64)}`, provenance: [provenance] },
    declarations: [database, base as ApplicationImplementationDeclaration],
    bindings: ['database', 'inline'].map(key => ({ id: `binding.${key}`, capability: { interface: key }, implementation: key, provenance })),
  });
  const inline = resolved.implementations.find(entry => entry.identity.provider.export === 'inline');
  if (!inline) throw new Error('Missing inline implementation');
  // typecast: the helper inspects selected plan JSON; binding variants are the subject under test.
  const read = (callableRuntime: unknown) => applicationCallableRuntimeEnvironment({ ...inline, callableRuntime } as unknown as typeof inline);
  expect(applicationCallableRuntimeEnvironment(inline)).toBeUndefined();
  vi.stubEnv('NEUTRAL_MODE', 'ambient');
  try {
    expect(read({ kind: 'targetSelection', targets: { kubernetes: { kind: 'runtime', runtime: { env: { NEUTRAL_MODE: 'cluster' } } },
      local: { kind: 'runtime', runtime: { env: { NEUTRAL_MODE: 'deterministic', NEUTRAL_FIXTURES: '[]' } } } } })).toEqual({
      supported: true, environment: [{ name: 'NEUTRAL_FIXTURES', value: '[]' }, { name: 'NEUTRAL_MODE', value: 'deterministic' }] });
  } finally { vi.unstubAllEnvs(); }
  const secretRef = { apiVersion: 'v1', kind: 'Secret', name: 'neutral-runtime' };
  const refused = (runtime: unknown) => read({ kind: 'runtime', runtime });
  expect(refused({ env: { NEUTRAL_MODE: 'x' }, secretEnv: { NEUTRAL_TOKEN: { secret: secretRef, key: 'token' } } }))
    .toEqual({ supported: false, detail: 'secretEnv' });
  expect(refused({ secretRefs: [secretRef], volumeMounts: ['cache'], permissions: [] }))
    .toEqual({ supported: false, detail: 'permissions,secretRefs,volumeMounts' });
  expect(refused({ readiness: { dependencies: [] } })).toEqual({ supported: false, detail: 'readiness' });
  // A typed installation reference has no local source: diagnosed, never defaulted.
  expect(refused({ env: { NEUTRAL_ENDPOINT: `\${schema.spec.neutral.endpoint}` } }))
    .toEqual({ supported: false, detail: 'env.NEUTRAL_ENDPOINT:unresolved' });
  // Non-literal values, malformed and process-control names are refused.
  expect(refused({ env: { NEUTRAL_ENDPOINT: config.env('NEUTRAL_ENDPOINT_SOURCE') } }))
    .toEqual({ supported: false, detail: 'env.NEUTRAL_ENDPOINT' });
  for (const name of ['PATH', 'NODE_OPTIONS', 'BUN_OPTIONS', 'LD_PRELOAD', 'DYLD_INSERT_LIBRARIES', 'neutral-name']) {
    expect(refused({ env: { [name]: 'value' } })).toEqual({ supported: false, detail: `env.${name}` });
  }
  // Configuration is printed, never redacted: a secret, by name or by value, belongs in secretEnv.
  for (const name of ['NEUTRAL_TOKEN', 'NEUTRAL_CLIENT_SECRET', 'NEUTRAL_PASSWORD', 'NEUTRAL_API_KEY', 'NEUTRAL_CREDENTIALS',
    'NEUTRAL_TOKEN_URL', 'NEUTRAL_ACCESS_KEY_ID', 'NEUTRAL_SECRET_KEYS_PATH']) {
    expect(() => refused({ env: { [name]: 'value' } }))
      .toThrow(`CONFIGURATION_SECRET_SETTING: ${inline.id} ${name}: its name says it holds a secret`);
  }
  expect(() => refused({ env: { NEUTRAL_MODE: 'sk-neutralneutralneutralneutral' } }))
    .toThrow(`CONFIGURATION_SECRET_SETTING: ${inline.id} NEUTRAL_MODE: its value looks like a secret`);
  expect(() => refused({ env: { NEUTRAL_ORIGIN: 'https://neutral:pass@neutral.example/' } }))
    .toThrow(`CONFIGURATION_SECRET_SETTING: ${inline.id} NEUTRAL_ORIGIN: its URL carries credentials`);
  // A binding's environment is generated by the provider (a serialised descriptor, a digest), not declared by the
  // author: a generated-looking value is accepted, while a credential shape or credential URL above is still refused.
  for (const value of [generatedDescriptor, generatedToken]) {
    expect(refused({ env: { NEUTRAL_DESCRIPTOR: value } })).toEqual({ supported: true, environment: [{ name: 'NEUTRAL_DESCRIPTOR', value }] });
  }
  for (const name of ['NEUTRAL_PUBLISHABLE_KEY', 'NEUTRAL_KEY_PREFIX']) {
    expect(refused({ env: { [name]: 'value' } })).toEqual({ supported: true, environment: [{ name, value: 'value' }] });
  }
  expect(refused({ env: { NEUTRAL_MODE: '' } })).toEqual({ supported: false, detail: 'env.NEUTRAL_MODE' });
  expect(read({ kind: 'targetSelection', targets: {} })).toEqual({ supported: false, detail: 'targetSelection.local' });
  expect(read({ kind: 'profileSelection', selector: `\${schema.spec.variant}`, cases: {}, default: { kind: 'runtime', runtime: {} } }))
    .toEqual({ supported: false, detail: 'profileSelection' });
});

it('refuses an in-process member that carries private dependencies; credentials and typed configuration need the caller proof', () => {
  const { deploymentContributor: _contributor, ...base } = declaration('inline');
  const resolved = resolveApplicationImplementationPlan({
    application: 'example', profile: { id: 'assembly', digest: `sha256:${'b'.repeat(64)}`, provenance: [provenance] },
    declarations: [database, base as ApplicationImplementationDeclaration],
    bindings: ['database', 'inline'].map(key => ({ id: `binding.${key}`, capability: { interface: key }, implementation: key, provenance })),
  });
  const inline = resolved.implementations.find(entry => entry.identity.provider.export === 'inline');
  if (!inline) throw new Error('Missing inline implementation');
  const callback = { module: 'neutral/runtime', export: 'neutral' };
  const empty = { apiVersion: 'archimancy.providerRuntime/v1alpha1', implementation: 'inline', construct: callback,
    validate: callback, credentials: [], postgres: [] };
  const withRuntime = (change: Record<string, unknown>) => isApplicationInProcessImplementation(
    // typecast: the predicate inspects selected plan data; private runtime variants are the subject under test.
    { ...inline, privateRuntime: { ...empty, ...change } } as unknown as typeof inline, resolved.dependencies);
  expect(withRuntime({})).toBe(true);
  // Structurally in-process; applicationLocalPrivateRuntimeRefusals refuses it without an issued credential proof.
  expect(withRuntime({ credentials: [{ alias: 'token',
    secret: { apiVersion: 'v1', kind: 'Secret', name: 'neutral-runtime' }, key: 'token' }] })).toBe(true);
  // Typed non-secret configuration is likewise structural; the caller's issued configuration proof gates it.
  expect(withRuntime({ configuration: [{ alias: 'endpoint', reference: 'NEUTRAL_ENDPOINT', valueType: 'url', required: true }] })).toBe(true);
  expect(withRuntime({ postgres: [{ alias: 'database' }] })).toBe(false);
  expect(withRuntime({ providers: [{ slot: 'database' }] })).toBe(false);
});

it('exposes an in-process member\'s own dependency edges for caller proof, never for a non-in-process member', () => {
  const { deploymentContributor: _contributor, ...base } = declaration('inline');
  const edges = (variant: Partial<ApplicationImplementationDeclaration>) => {
    const inline = { ...base, ...variant } as ApplicationImplementationDeclaration;
    const resolved = resolveApplicationImplementationPlan({
      application: 'example', profile: { id: 'assembly', digest: `sha256:${'b'.repeat(64)}`, provenance: [provenance] },
      declarations: [database, inline],
      bindings: ['database', 'inline'].map(key => ({ id: `binding.${key}`, capability: { interface: key }, implementation: key, provenance })),
    });
    const implementation = resolved.implementations.find(entry => entry.identity.provider.export === 'inline');
    const target = resolved.implementations.find(entry => entry.identity.provider.export === 'database');
    if (!implementation || !target) throw new Error('Missing inline implementation');
    return { result: applicationInProcessImplementationDependencies(implementation, resolved.dependencies), target: target.id };
  };
  expect(edges({}).result).toEqual([]);
  const dependent = edges({ dependencies: [{ ...dependency }] });
  expect(dependent.result?.map(edge => [edge.slot, edge.dependency])).toEqual([['database', dependent.target]]);
  // The dependency never widens the class: owned infrastructure or typed sources stay excluded.
  expect(edges({ dependencies: [{ ...dependency }], deploymentContributor: 'inline/contributor' }).result).toBeUndefined();
  expect(edges({ dependencies: [{ ...dependency }], lifecycle: 'retained' }).result).toBeUndefined();
  expect(edges({ dependencies: [{ ...dependency }],
    configurationSources: [{ kind: 'config', reference: 'INLINE_ENDPOINT', required: true }] }).result).toBeUndefined();
  expect(edges({ dependencies: [{ ...dependency }], callableRuntime: { kind: 'runtime',
    runtime: { secretEnv: { NEUTRAL_TOKEN: { secret: { apiVersion: 'v1', kind: 'Secret', name: 'neutral' }, key: 'token' } } } } }).result)
    .toBeUndefined();
});

it('reads only an external runtime-only member\'s declared non-secret runtime environment, never resolving it', () => {
  const external = fixture().implementations.find(entry => entry.lifecycle === 'external');
  if (!external) throw new Error('Missing external implementation');
  const declared = (runtimeEnvironment: unknown, change: Record<string, unknown> = {}) => applicationExternalRuntimeEnvironment(
    // typecast: the helper inspects provider-owned configuration JSON; invalid shapes are the subject under test.
    { ...external, ...change, configuration: { kind: 'external', runtimeEnvironment } } as unknown as typeof external);
  expect(applicationExternalRuntimeEnvironment(external)).toBeUndefined();
  expect(declared({ NEUTRAL_TENANT: 'tenant', NEUTRAL_ISSUER: config.env.url('NEUTRAL_ISSUER_SOURCE') })).toEqual([
    { name: 'NEUTRAL_ISSUER', source: { kind: 'config', reference: 'NEUTRAL_ISSUER_SOURCE', valueType: 'url' } },
    { name: 'NEUTRAL_TENANT', source: { kind: 'literal', value: 'tenant' } },
  ]);
  // Owned, contributed or retained members are not external runtime-only.
  expect(declared({ NEUTRAL_TENANT: 'tenant' }, { lifecycle: 'retained' })).toBeUndefined();
  expect(declared({ NEUTRAL_TENANT: 'tenant' }, { deploymentContributor: 'external/contributor' })).toBeUndefined();
  // A Secret reference is refused, not resolved; malformed names and empty declarations too.
  expect(() => declared({ NEUTRAL_TOKEN: secret.env('NEUTRAL_TOKEN_SOURCE') }))
    .toThrow(`IMPLEMENTATION_RUNTIME_ENVIRONMENT_INVALID: ${external.id} NEUTRAL_TOKEN`);
  expect(() => declared({ 'neutral-name': 'tenant' })).toThrow('IMPLEMENTATION_RUNTIME_ENVIRONMENT_INVALID');
  // A secret is refused as configuration, by name (literal or config reference alike) or by declared value.
  const secretSetting = (name: string, reason: string) => `CONFIGURATION_SECRET_SETTING: ${external.id} ${name}: ${reason}`;
  expect(() => declared({ NEUTRAL_API_TOKEN: 'raw-value' })).toThrow(secretSetting('NEUTRAL_API_TOKEN', 'its name says it holds a secret'));
  expect(() => declared({ NEUTRAL_DB_PASSWORD: config.env('NEUTRAL_DB_PASSWORD_SOURCE') }))
    .toThrow(secretSetting('NEUTRAL_DB_PASSWORD', 'its name says it holds a secret'));
  expect(() => declared({ NEUTRAL_TOKEN_URL: config.env.url('NEUTRAL_TOKEN_URL_SOURCE') }))
    .toThrow(secretSetting('NEUTRAL_TOKEN_URL', 'its name says it holds a secret'));
  expect(() => declared({ NEUTRAL_ISSUER: config.env.url('NEUTRAL_SECRET_SOURCE') }))
    .toThrow(secretSetting('NEUTRAL_SECRET_SOURCE', 'its name says it holds a secret'));
  expect(() => declared({ NEUTRAL_TENANT: 'ghp_neutralneutralneutralneutral' })).toThrow(secretSetting('NEUTRAL_TENANT', 'its value looks like a secret'));
  // Control: the same generated-looking values declared by the author as configuration are still refused.
  for (const value of [generatedDescriptor, generatedToken]) {
    expect(() => declared({ NEUTRAL_TENANT: value })).toThrow(secretSetting('NEUTRAL_TENANT', 'its value looks like a secret'));
  }
  expect(() => declared({ NEUTRAL_ISSUER: 'https://neutral:neutral-pass@neutral.example/' }))
    .toThrow(secretSetting('NEUTRAL_ISSUER', 'its URL carries credentials'));
  expect(() => declared({})).toThrow(`IMPLEMENTATION_RUNTIME_ENVIRONMENT_INVALID: ${external.id} declaration`);
  // A callable runtime projection would be dropped, so the member is refused.
  expect(() => declared({ NEUTRAL_TENANT: 'tenant' }, { callableRuntime: { kind: 'runtime', runtime: { env: { NEUTRAL_MODE: 'x' } } } }))
    .toThrow(`IMPLEMENTATION_RUNTIME_ENVIRONMENT_INVALID: ${external.id} callableRuntime`);
  expect(() => declared(
    { NEUTRAL_TENANT: 'tenant' },
    { callableRuntime: { kind: 'runtime', runtime: { env: { NEUTRAL_TENANT: 'tenant' }, secretEnv: { SECRET: { name: 's', key: 'k' } } } } },
  )).toThrow(`IMPLEMENTATION_RUNTIME_ENVIRONMENT_INVALID: ${external.id} callableRuntime`);
  // When callableRuntime declares only env entries identically covered by runtimeEnvironment,
  // nothing is dropped and the external slots lower cleanly for both literals and config.env bindings.
  expect(declared(
    { NEUTRAL_KIND: 'search', NEUTRAL_ENDPOINT: config.env.url('NEUTRAL_SEARCH_ENDPOINT') },
    { callableRuntime: { kind: 'runtime', runtime: { env: { NEUTRAL_KIND: 'search', NEUTRAL_ENDPOINT: config.env.url('NEUTRAL_SEARCH_ENDPOINT') } } } },
  )).toEqual([
    { name: 'NEUTRAL_ENDPOINT', source: { kind: 'config', reference: 'NEUTRAL_SEARCH_ENDPOINT', valueType: 'url' } },
    { name: 'NEUTRAL_KIND', source: { kind: 'literal', value: 'search' } },
  ]);
  // Interpreter, loader and executable-lookup names never come from a member.
  for (const name of ['PATH', 'NODE_OPTIONS', 'NODE_PATH', 'BUN_OPTIONS', 'LD_PRELOAD', 'DYLD_INSERT_LIBRARIES']) {
    expect(() => declared({ [name]: 'value' })).toThrow(`IMPLEMENTATION_RUNTIME_ENVIRONMENT_INVALID: ${external.id} ${name}`);
  }
  expect(declared({ NEUTRAL_PATH: 'value' })).toEqual([{ name: 'NEUTRAL_PATH', source: { kind: 'literal', value: 'value' } }]);
});

it('does not silently omit external readiness or accept missing readiness contracts', () => {
  const { supplied, calls } = contributors();
  const plan = fixture();
  const external = plan.implementations.find(entry => entry.lifecycle === 'external');
  if (!external) throw new Error('Missing external implementation');
  const result = compileApplicationImplementationExecutionRequirements(plan, supplied);
  expect(result.artifact.requirements.filter(entry => entry.implementationId === external.id))
    .toMatchObject([{ phase: 'readiness', coveredNodes: [], contract: external.readiness }]);
  calls.length = 0;
  expect(() => compileApplicationImplementationExecutionRequirements({ ...plan,
    implementations: plan.implementations.map(entry => entry.id === external.id ? { ...entry, readiness: '' } : entry),
  }, supplied)).toThrow('READINESS_CONTRACT_MISSING');
  expect(calls).toEqual([]);
});

it('captures completeness before contributor callbacks can replace the source implementation list', () => {
  const source = fixture();
  const plan = { ...source, implementations: [...source.implementations], dependencies: [...source.dependencies] };
  const { supplied } = contributors();
  const captured = compileApplicationImplementationExecutionRequirements(plan, supplied.map(provider => ({
    ...provider, contribute(implementation, dependencies) {
      plan.implementations.length = 0;
      plan.dependencies.length = 0;
      return provider.contribute(implementation, dependencies);
    },
  })));
  expect(captured.artifact.contributions).toHaveLength(4);
  expect(captured.artifact.requirements.filter(entry => entry.phase === 'readiness')).toHaveLength(4);
  expect(captured.artifact.dependencies).toEqual(source.dependencies);
});

it('changes the artifact identity when a required readiness contract or physical input changes', () => {
  const { supplied } = contributors();
  const plan = fixture();
  const original = compileApplicationImplementationExecutionRequirements(plan, supplied);
  const changed = compileApplicationImplementationExecutionRequirements({ ...plan,
    implementations: plan.implementations.map(entry => ({ ...entry, readiness: `${entry.readiness}/v2` })),
  }, supplied);
  expect(changed.digest).not.toBe(original.digest);
  expect(changed.artifact.requirements.map(entry => entry.id)).toEqual(original.artifact.requirements.map(entry => entry.id));
  expect(digestApplicationDeploymentValue({ ...original.artifact,
    requirements: original.artifact.requirements.filter(entry => entry.phase !== 'readiness'),
  })).not.toBe(original.digest);
  const changedPhysical = compileApplicationImplementationExecutionRequirements(plan, supplied.map(provider => ({
    ...provider, contribute(implementation, dependencies) {
      return provider.id === 'database/contributor' ? native('changed.database') : provider.contribute(implementation, dependencies);
    },
  })));
  expect(changedPhysical.digest).not.toBe(original.digest);
});

it('requires fragment-only consumer apply after dependency readiness and before its own readiness', () => {
  const plan = fixture();
  const { supplied } = contributors();
  const { artifact } = compileApplicationImplementationExecutionRequirements(plan, supplied.map(provider => ({
    ...provider, contribute(implementation, dependencies) {
      return provider.id === 'first/contributor'
        ? { nodes: [], edges: [], compositionFragments: [{ id: 'fragment-only', sourceNodeId: implementation.id }] }
        : provider.contribute(implementation, dependencies);
    },
  })));
  const first = plan.implementations.find(entry => entry.identity.provider.export === 'first');
  const database = plan.implementations.find(entry => entry.identity.provider.export === 'database');
  const firstApply = artifact.requirements.find(entry => entry.implementationId === first?.id && entry.phase === 'apply');
  const firstReady = artifact.requirements.find(entry => entry.implementationId === first?.id && entry.phase === 'readiness');
  const databaseReady = artifact.requirements.find(entry => entry.implementationId === database?.id && entry.phase === 'readiness');
  if (!firstApply || !firstReady || !databaseReady) throw new Error('Missing required work');
  expect(firstApply.coveredNodes).toEqual([]);
  expect(firstApply.contract).toBe('first/contributor');
  expect(firstApply.prerequisites).toContain(databaseReady.id);
  expect(firstReady.prerequisites).toContain(firstApply.id);
});

it('plans a private shared native dependency once before both consumers without a global target', () => {
  const { supplied, calls } = contributors();
  const plan = fixture();
  const output = compileApplicationImplementationContributions(plan, supplied);
  expect(calls).toEqual(['database', 'first', 'second']);
  expect(output).toHaveLength(4);
  expect(output.flatMap(entry => entry.contribution.nodes)).toHaveLength(2);
  const databaseContribution = output.find(entry => entry.implementation.identity.provider.export === 'database');
  if (!databaseContribution) throw new Error('Missing database contribution');
  expect(() => applicationLocalPostgresResourcesFromPlan(databaseContribution.contribution)).not.toThrow();
  expect(output.find(entry => entry.implementation.lifecycle === 'external')?.contribution.nodes).toEqual([]);
  const reversed = { ...plan, implementations: [...plan.implementations].reverse(), dependencies: [...plan.dependencies].reverse() };
  expect(compileApplicationImplementationContributions(reversed, supplied)).toEqual(output);
});

it('rejects missing or wrong-version contributors before invoking any contributor', () => {
  for (const wrongVersion of [false, true]) {
    const { supplied, calls } = contributors();
    const candidates = wrongVersion
      ? supplied.map(entry => entry.id === 'second/contributor'
        ? { ...entry, providers: [{ package: '@example/provider', export: 'second', version: '2' }] }
        : entry)
      : supplied.filter(entry => entry.id !== 'second/contributor');
    expect(() => compileApplicationImplementationContributions(fixture(), candidates)).toThrow('UNQUALIFIED');
    expect(calls).toEqual([]);
  }
});

it('rejects imported cycles and missing dependency endpoints before contributor execution', () => {
  const plan = fixture();
  const edge = plan.dependencies[0];
  if (!edge) throw new Error('Missing fixture edge');
  for (const extra of [{ ...edge, id: 'cycle', consumer: edge.dependency, dependency: edge.consumer },
    { ...edge, id: 'missing', dependency: 'archimancy://missing' as const }]) {
    const { supplied, calls } = contributors();
    expect(() => compileApplicationImplementationContributions({ ...plan, dependencies: [...plan.dependencies, extra] }, supplied)).toThrow(/CYCLE|DEPENDENCY_INVALID/u);
    expect(calls).toEqual([]);
  }
});

it('rejects independent contributors claiming the same resource declaration', () => {
  const { supplied } = contributors();
  expect(() => compileApplicationImplementationContributions(fixture(), supplied.map(entry => ({ ...entry, contribute: () => native() }))))
    .toThrow('RESOURCE_COLLISION');
});

it('rejects managed resource contributions from external implementations', () => {
  const plan = fixture();
  const { supplied } = contributors();
  const externalDatabase = { ...plan, implementations: plan.implementations.map(entry =>
    entry.identity.provider.export === 'database' ? { ...entry, lifecycle: 'external' as const } : entry) };
  expect(() => compileApplicationImplementationContributions(externalDatabase, supplied)).toThrow('EXTERNAL_OWNERSHIP');
});

it('captures contributor callbacks before invoking the first contributor', () => {
  const { supplied } = contributors();
  const later = supplied[1];
  const first = supplied[0];
  if (!later || !first) throw new Error('Missing fixture contributor');
  const replaced = vi.fn();
  const original = first.contribute;
  const mutable = { ...later };
  compileApplicationImplementationContributions(fixture(), [{ ...first, contribute(implementation, dependencies) {
    mutable.contribute = replaced;
    return original(implementation, dependencies);
  } }, mutable, ...supplied.slice(2)]);
  expect(replaced).not.toHaveBeenCalled();
});


it('rejects distinct logical declarations claiming the same physical resource name', () => {
  const { supplied } = contributors();
  expect(() => compileApplicationImplementationContributions(fixture(), supplied.map(entry => ({
    ...entry, contribute: () => native(entry.id.replaceAll('/', '.')),
  })))).toThrow('PHYSICAL_COLLISION');
});

it('requires actual managed resource claims instead of treating node ID uniqueness as ownership proof', () => {
  const { supplied } = contributors();
  expect(() => compileApplicationImplementationContributions(fixture(), supplied.map(entry => ({
    ...entry, contribute: () => ({ ...native(), physicalClaims: [] }),
  })))).toThrow('CLAIM_MISSING');
});

it('rejects a selected native graph whose output input or dependency edge is missing or substituted', () => {
  const { supplied } = contributors();
  const baseline = native();
  const variants = [
    { ...baseline, edges: [] },
    { ...baseline, edges: [{ ...baseline.edges[0]!, output: 'wrong-output' }] },
    { ...baseline, edges: [{ from: 'missing-volume', to: baseline.nodes[1]!.id, relationship: 'requiresReady' as const }] },
    { ...baseline, nodes: [baseline.nodes[0]!, {
      ...baseline.nodes[1]!, inputs: { dataVolume: {
        kind: 'output' as const, nodeId: 'missing-volume', output: 'name',
        sensitivity: 'public' as const, persistence: 'state' as const,
      } },
    }] },
    { ...baseline, nodes: [{ ...baseline.nodes[0]!, outputs: [] }, baseline.nodes[1]!] },
    { ...baseline, nodes: [baseline.nodes[0]!, { ...baseline.nodes[1]!, inputs: { dataVolume: {
      kind: 'output' as const, nodeId: baseline.nodes[0]!.id, output: 'name',
      sensitivity: 'sensitive' as const, persistence: 'state' as const,
    } } }] },
  ];
  for (const variant of variants) {
    expect(() => compileApplicationImplementationContributions(fixture(), supplied.map(entry => ({
      ...entry, contribute: (implementation, dependencies) => entry.id === 'database/contributor'
        ? variant : entry.contribute(implementation, dependencies),
    })))).toThrow(/IMPLEMENTATION_CONTRIBUTION_(OUTPUT_BINDING|EDGE)_INVALID/u);
  }
});

it('prunes only unreached implementations, names them, keeps reached closures and refuses unreached infrastructure or retained state', () => {
  const external = (key: string, variant: Partial<ApplicationImplementationDeclaration> = {}): ApplicationImplementationDeclaration => {
    const { deploymentContributor: _contributor, ...rest } = declaration(key);
    return { ...rest, lifecycle: 'external', ...variant };
  };
  const needs = (key: string) => ({ slot: key, requirement: { interface: key }, requiredGuarantees: ['ready'],
    operations: ['use'], input: { kind: 'implementation' as const, declaration: key }, visibility: 'private' as const });
  const resolve = (extra: ApplicationImplementationDeclaration[]) => {
    const declarations = [external('dep'), external('reached', { dependencies: [needs('dep')] }), external('admitted'),
      external('unusedA'), external('unusedB', { lifecycle: 'application', dependencies: [needs('unusedA')] }), ...extra];
    return resolveApplicationImplementationPlan({
      application: 'example', profile: { id: 'assembly', digest: `sha256:${'b'.repeat(64)}`, provenance: [provenance] },
      declarations, bindings: declarations.map(entry => ({
        id: `binding.${entry.key}`, capability: { interface: entry.key }, implementation: entry.key, provenance })),
    });
  };
  const idOf = (plan: ReturnType<typeof resolve>, key: string) => {
    const found = plan.implementations.find(entry => entry.identity.provider.export === key);
    if (!found) throw new Error(`Missing ${key}`);
    return found.id;
  };
  const providerNode = (plan: ReturnType<typeof resolve>, key: string) => ({ id: `provider.${key}`, kind: 'provider', interface: key,
    config: { assemblyBinding: { implementationId: idOf(plan, key), bindingId: `binding.${key}` } } });
  const graphFor = (plan: ReturnType<typeof resolve>, keys: string[], nodes: object[] = []) => ({
    metadata: { name: 'example' }, edges: [], providerRequirements: [],
    nodes: [...keys.map(key => providerNode(plan, key)), ...nodes],
  }) as unknown as ApplicationGraph;
  const keys = ['dep', 'reached', 'admitted', 'unusedA', 'unusedB'];
  const plan = resolve([]);
  const consumer = { id: 'index.search', kind: 'index', provider: { nodeId: 'provider.reached' } };
  const admitted = new Set([idOf(plan, 'admitted')]);

  const pruning = pruneUnreachedApplicationImplementations(graphFor(plan, keys, [consumer]), plan, admitted);
  expect(pruning.refused).toEqual([]);
  expect(pruning.pruned.map(entry => entry.provider).sort()).toEqual(['@example/provider#unusedA@1', '@example/provider#unusedB@1']);
  expect(pruning.plan.implementations.map(entry => entry.identity.provider.export).sort()).toEqual(['admitted', 'dep', 'reached']);
  // Bindings and dependency edges follow the kept members exactly.
  expect(pruning.plan.bindings.map(entry => entry.implementation).sort()).toEqual(
    ['admitted', 'dep', 'reached'].map(key => idOf(plan, key)).sort());
  expect(pruning.plan.dependencies.map(edge => [edge.consumer, edge.dependency]))
    .toEqual([[idOf(plan, 'reached'), idOf(plan, 'dep')]]);
  expect(plan.implementations).toHaveLength(5);

  // Without a consuming node the closure is gone; an admitted member is always kept.
  const orphan = pruneUnreachedApplicationImplementations(graphFor(plan, keys), plan, admitted);
  expect(orphan.plan.implementations.map(entry => entry.identity.provider.export)).toEqual(['admitted']);
  // A graph edge or provider requirement also reaches a provider.
  const edge = { ...graphFor(plan, keys, [{ id: 'node.x', kind: 'widget' }]),
    edges: [{ from: { nodeId: 'node.x' }, to: { nodeId: 'provider.unusedA' } }] } as unknown as ApplicationGraph;
  expect(pruneUnreachedApplicationImplementations(edge, plan, admitted).plan.implementations.map(entry => entry.identity.provider.export).sort())
    .toEqual(['admitted', 'unusedA']);
  const requirement = { ...graphFor(plan, keys), providerRequirements: [{ consumer: { nodeId: 'x' }, provider: { nodeId: 'provider.reached' } }] } as unknown as ApplicationGraph;
  expect(pruneUnreachedApplicationImplementations(requirement, plan, admitted).plan.implementations.map(entry => entry.identity.provider.export).sort())
    .toEqual(['admitted', 'dep', 'reached']);

  // Nothing unreached: the input plan itself is returned.
  const all = pruneUnreachedApplicationImplementations(graphFor(plan, keys, [consumer, { id: 'i2', kind: 'index', provider: { nodeId: 'provider.unusedB' } }]), plan, admitted);
  expect(all.plan).toBe(plan);
  expect(all.pruned).toEqual([]);

  // Unreached infrastructure owners and retained or shared state are never dropped.
  for (const [key, owner] of [['infra', declaration('infra')], ['kept', external('kept', { lifecycle: 'retained' })],
    ['shared', external('shared', { lifecycle: 'shared' })]] as const) {
    const withOwner = resolve([owner]);
    const refusal = pruneUnreachedApplicationImplementations(graphFor(withOwner, [...keys, key], [consumer]), withOwner, new Set([idOf(withOwner, 'admitted')]));
    expect(refusal.refused.map(entry => entry.provider)).toEqual([`@example/provider#${key}@1`]);
    // The droppable members are still pruned; the owner stays selected so the caller refuses by name.
    expect(refusal.plan.implementations.map(entry => entry.identity.provider.export).sort()).toEqual(['admitted', 'dep', key, 'reached'].sort());
    expect(refusal.pruned).toHaveLength(2);
    // Reached, the same owner is not a pruning concern.
    const reachedOwner = graphFor(withOwner, [...keys, key], [consumer, { id: 'i3', kind: 'index', provider: { nodeId: `provider.${key}` } }]);
    expect(pruneUnreachedApplicationImplementations(reachedOwner, withOwner, new Set([idOf(withOwner, 'admitted')])).refused).toEqual([]);
  }

  // A graph whose declared references cannot be derived prunes nothing.
  const broken = graphFor(plan, keys, [{ id: 'g', kind: 'gateway', commands: [{ handler: { nodeId: 'missing' } }], queries: [] }]);
  expect(pruneUnreachedApplicationImplementations(broken, plan, admitted).plan).toBe(plan);
});

function graphOnlyPruningFixture(planEdge?: 'root' | 'dependency') {
  const needs = (key: string) => ({ slot: key, requirement: { interface: key }, requiredGuarantees: ['ready'],
    operations: ['use'], input: { kind: 'implementation' as const, declaration: key }, visibility: 'private' as const });
  const keys = ['root', 'dependency', 'leaf', 'unusedA', 'unusedB'];
  const declarations = keys.map(key => {
    const { deploymentContributor: _contributor, ...value } = declaration(key);
    return { ...value, lifecycle: 'external' as const, dependencies: key === planEdge
      ? [needs(key === 'root' ? 'dependency' : 'leaf')] : [] };
  });
  const plan = resolveApplicationImplementationPlan({ application: 'example',
    profile: { id: 'assembly', digest: `sha256:${'b'.repeat(64)}`, provenance: [provenance] }, declarations,
    bindings: keys.map(key => ({ id: `binding.${key}`, capability: { interface: key }, implementation: key, provenance })),
  });
  const id = (key: string) => {
    const member = plan.implementations.find(value => value.identity.provider.export === key);
    if (!member) throw new Error('Missing neutral pruning member');
    return member.id;
  };
  const graph = { metadata: { name: 'example' }, nodes: keys.map(key => ({ id: `provider.${key}`, kind: 'provider',
    interface: key, config: { assemblyBinding: { implementationId: id(key), bindingId: `binding.${key}` } } })),
    edges: [], providerRequirements: [] } as unknown as ApplicationGraph;
  const reference = { id: 'index.root', kind: 'index', provider: { nodeId: 'provider.root' } } as unknown as ApplicationGraph['nodes'][number];
  const edge = (from: string, to: string, relationship: 'provides' | 'dependsOn' | 'reads') => ({
    from: { nodeId: `provider.${from}` }, to: { nodeId: `provider.${to}` }, relationship });
  const retained = (value: ReturnType<typeof pruneUnreachedApplicationImplementations>) =>
    value.plan.implementations.map(member => member.identity.provider.export).sort();
  return { plan, graph, id, reference, edge, retained };
}

it.each(['absent', 'unmapped'] as const)('preserves the original plan when provider mapping is %s', kind => {
  const f = graphOnlyPruningFixture();
  const graph = { ...f.graph, nodes: kind === 'absent' ? [] : f.graph.nodes.map(node => ({ ...node, config: {} })) };
  for (const admitted of [new Set<string>(), new Set([f.id('root')])]) {
    const result = pruneUnreachedApplicationImplementations(graph, f.plan, admitted);
    expect(result.plan).toBe(f.plan); expect(result.pruned).toEqual([]); expect(result.refused).toEqual([]);
  }
});

it.each(['provides', 'dependsOn'] as const)('retains a graph-only provider dependency with %s direction', relationship => {
  const f = graphOnlyPruningFixture(); expect(f.plan.dependencies).toEqual([]);
  const dependency = relationship === 'provides' ? f.edge('dependency', 'root', relationship) : f.edge('root', 'dependency', relationship);
  const graph = { ...f.graph, nodes: [...f.graph.nodes, f.reference], edges: [dependency] };
  const result = pruneUnreachedApplicationImplementations(graph, f.plan, new Set());
  expect(f.retained(result)).toEqual(['dependency', 'root']);
  expect(result.pruned.map(value => value.provider).sort()).toEqual(['@example/provider#leaf@1', '@example/provider#unusedA@1', '@example/provider#unusedB@1']);
  expect(f.plan.implementations).toHaveLength(5);
});

it.each(['root', 'dependency'] as const)('closes mixed graph and plan provider paths with %s plan edge', planEdge => {
  const f = graphOnlyPruningFixture(planEdge);
  const dependency = planEdge === 'root' ? f.edge('leaf', 'dependency', 'provides') : f.edge('dependency', 'root', 'provides');
  const graph = { ...f.graph, nodes: [...f.graph.nodes, f.reference], edges: [dependency] };
  expect(f.retained(pruneUnreachedApplicationImplementations(graph, f.plan, new Set()))).toEqual(['dependency', 'leaf', 'root']);
});

it('keeps disconnected provider cycles and downstream consumers prunable', () => {
  const f = graphOnlyPruningFixture();
  const graph = { ...f.graph, nodes: [...f.graph.nodes, f.reference], edges: [f.edge('unusedA', 'unusedB', 'dependsOn'),
    f.edge('unusedB', 'unusedA', 'dependsOn'), f.edge('root', 'unusedA', 'provides')] };
  const result = pruneUnreachedApplicationImplementations(graph, f.plan, new Set());
  expect(f.retained(result)).toEqual(['root']); expect(result.pruned).toHaveLength(4);
});

it('propagates admitted and alias provider seeds without seeding unrelated graph components', () => {
  const f = graphOnlyPruningFixture();
  const root = f.graph.nodes.find(node => node.id === 'provider.root'); if (!root) throw new Error('Missing root');
  const graph = { ...f.graph, nodes: [...f.graph.nodes, { ...root, id: 'provider.root-alias' }], edges: [
    f.edge('dependency', 'root-alias', 'provides'), f.edge('unusedA', 'unusedB', 'dependsOn')] };
  const result = pruneUnreachedApplicationImplementations(graph, f.plan, new Set([f.id('root')]));
  expect(f.retained(result)).toEqual(['dependency', 'root']);
  expect(result.plan.bindings.map(value => value.implementation).sort()).toEqual([f.id('dependency'), f.id('root')].sort());
});

it('retains reached opaque provider relationships conservatively without granting execution', () => {
  const f = graphOnlyPruningFixture();
  const graph = { ...f.graph, nodes: [...f.graph.nodes, f.reference], edges: [f.edge('dependency', 'root', 'reads')] };
  expect(f.retained(pruneUnreachedApplicationImplementations(graph, f.plan, new Set()))).toEqual(['dependency', 'root']);
});
