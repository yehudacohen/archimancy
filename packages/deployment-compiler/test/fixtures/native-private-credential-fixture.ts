// Neutral real authoring/selection fixture; no credential reads or provider effects.
import { type ApplicationConfigSourceBinding, app, applicationGraphFor, config, Database, defineApplicationCapabilityImplementation,
  defineApplicationProviderRuntime, IdentityProvider, secret, TransactionalDatabase } from '../../../archimancy/src/index.js';
import type { ApplicationGraph } from '@archimancy/core';
import { digestApplicationDeploymentValue } from '@archimancy/deployment-contract';
import { applicationLocalPostgresContributor } from '../../../deployment-alchemy/src/local-postgres-contributor.js';
import { applicationImplementationGraphSelection } from '../../src/implementation-plan-graph.js';
import { compileApplicationImplementationExecutionRequirements } from '../../src/implementation-contributions.js';
import { issueSelectedApplicationImplementationExecution } from '../../src/selected-implementation-execution.js';

export function nativePrivateCredentialFixture(options: { application?: string; key?: string; explicitNamespace?: boolean; noDependency?: boolean; typedContext?: boolean;
  /** An application-owned member whose credential comes from secret.env(environment). */
  lifecycle?: 'external' | 'application'; environment?: string;
  /** Typed non-secret configuration the member's private runtime declares. */
  configuration?: Readonly<Record<string, ApplicationConfigSourceBinding<string | URL | number | boolean | undefined>>>; noCredentials?: boolean } = {}) {
  const application = app(options.application ?? 'neutral-protected-credential-proof', { namespace: 'neutral-private-system' });
  const accepts = IdentityProvider.accepts;
  if (!accepts) throw new Error('Missing real identity guard');
  const Primary = TransactionalDatabase.named('primary');
  const image = `postgres@sha256:${'a'.repeat(64)}`;
  const native = Database.postgres.local({ context: options.typedContext ? config.env('NEUTRAL_CREDENTIAL_POSTGRES_CONTEXT') : 'inert-daemon', image,
    physical: { port: 24339, containerName: 'neutral-credential-proof-db', volumeName: 'neutral-credential-proof-data' } });
  const credential: { secret: { apiVersion: 'v1'; kind: 'Secret'; name: string; namespace?: string }; key: string; source?: ReturnType<typeof secret.env> } = { secret: {
    apiVersion: 'v1', kind: 'Secret', name: 'neutral-provider-token',
    ...(options.explicitNamespace === false ? {} : { namespace: 'neutral-private-system' }),
  }, key: options.key ?? 'token', ...(options.environment ? { source: secret.env(options.environment) } : {}) };
  const runtime = defineApplicationProviderRuntime(IdentityProvider, {
    implementation: 'neutral-protected-identity', validate: accepts,
    ...(options.noCredentials ? {} : { credentials: { token: credential } }),
    ...(options.configuration ? { configuration: options.configuration } : {}),
    // Public closure capture is genuine; it must never execute in this proof test.
    construct: async () => { throw new Error('neutral-private-constructor-must-not-run'); },
  });
  const identity = defineApplicationCapabilityImplementation(IdentityProvider, {
    provider: { package: '@neutral/protected-identity', export: 'identity', version: '1' },
    configuration: { kind: 'neutral-protected-identity' }, runtimeAdapter: '@archimancy/identity/server',
    lifecycle: options.lifecycle ?? 'external', readiness: 'neutral.identity.ready.v1', migration: 'neutral.identity.migration.v1', maturity: 'beta',
    dependencies: options.noDependency ? [] : [{ slot: 'database', requirement: TransactionalDatabase, operations: ['database.read','database.write'],
      requiredGuarantees: ['transactions','strongReads'], input: native, visibility: 'explicitly-provided' }], value: runtime,
  });
  application.profile('local', profile => { profile.provide(Primary, native); profile.provide(IdentityProvider, identity); });
  // A real qualified injection makes the selected database graph binding explicit.
  application.inject(Primary);
  const authored = applicationGraphFor(application.composition);
  if (!authored) throw new Error('Missing genuine public graph');
  const plan = application.implementationPlan('local');
  const graph = applicationImplementationGraphSelection(authored, plan).graph;
  const postgres = plan.implementations.find(member => member.identity.provider.export === 'Database.postgres.local');
  const member = plan.implementations.find(member => member.identity.provider.package === '@neutral/protected-identity');
  if (!postgres || !member?.privateRuntime) throw new Error('Missing genuinely selected public implementations');
  // Actual contributor, with source-only physical inputs: never call apply/ready/providers.
  const contributor = applicationLocalPostgresContributor([{
    implementationId: postgres.id, configurationDigest: postgres.identity.configurationDigest,
    resources: { implementationId: postgres.id, context: 'inert-daemon', image,
      containerName: 'neutral-credential-proof-db', volumeName: 'neutral-credential-proof-data', port: 24339,
      credentialFile: '/private/inert/neutral-proof/administrator-password',
      runtimeBootstrap: { credentialFile: '/private/inert/neutral-proof/runtime-password', scriptFile: '/private/inert/neutral-proof/runtime-bootstrap.sh' } },
    administratorCredential: { source: 'generated' }, runtimeCredential: { source: 'generated' },
    configuration: options.typedContext ? [{ reference: 'NEUTRAL_CREDENTIAL_POSTGRES_CONTEXT', value: 'inert-daemon' }] : [],
  }]);
  const compiled = compileApplicationImplementationExecutionRequirements(plan, [contributor]);
  const selected = plan.bindings.map(binding => {
    const node = graph.nodes.find(node => node.kind === 'provider' && node.config?.assemblyBinding
      && typeof node.config.assemblyBinding === 'object' && Reflect.get(node.config.assemblyBinding, 'bindingId') === binding.id);
    const implementation = plan.implementations.find(member => member.id === binding.implementation);
    if (!node || !implementation) throw new Error('Missing genuine graph/binding correspondence');
    return { graphNodeId: node.id, bindingId: binding.id, implementationId: implementation.id,
      configurationDigest: implementation.identity.configurationDigest };
  });
  const select = (candidate: ApplicationGraph = graph, configuration?: Readonly<Record<string, string | undefined>>) => issueSelectedApplicationImplementationExecution({
    graph: candidate, profile: 'local', selectedPlan: plan, requirements: compiled.artifact,
    requirementsDigest: compiled.digest, selected, ...(configuration ? { configuration } : {}),
  });
  const selection = select();
  const context = { implementation: member, implementationPlanDigest: digestApplicationDeploymentValue(plan),
    graphDigest: selection.graphDigest, requirementsDigest: compiled.digest };
  return { member, runtime: member.privateRuntime, plan, graph, compiled, selection, select, context };
}

