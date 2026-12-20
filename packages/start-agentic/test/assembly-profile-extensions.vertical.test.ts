// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  ApplicationHost,
  ActorRuntime,
  CelldOperator,
  ContainerRegistry,
  app,
  applicationGraphFor,
  config,
  Database,
  defineApplicationCapabilityImplementation,
  defineApplicationProvider,
  defineApplicationProviderRuntime,
  EventLog,
  IdentityProvider,
  KubernetesCluster,
  ObjectStorage,
  Observability,
  postgres,
  profileFragment,
  Scheduler,
  schedule,
  WorkflowEngine,
} from '@archimancy/archimancy';
import { generatedApplicationFetchGatewayModules } from '@archimancy/compiler';
import type { ApplicationGraph, ApplicationImplementationPlan } from '@archimancy/core';
import {
  applicationDeploymentGraphForImplementationPlan,
  applicationImplementationGraphSelection,
} from '@archimancy/deployment-compiler';
import { applicationInProcessImplementationDependencies } from '@archimancy/deployment-compiler/implementation-contributions';
import { NotificationDelivery } from '@archimancy/notifications';
import { SmtpNotificationDelivery } from '@archimancy/notifications-smtp';
import {
  AgenticDeveloper,
  AgenticExternal,
  AgenticPrincipalScope,
  AgenticStarter,
  agenticProfilesWith,
  type AgenticProfilesOptions,
} from '@archimancy/start-agentic';
import { jsonSchemaCallableValidationProtocol } from '@archimancy/sdk/schema-runtime';
import { type } from 'arktype';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { transform } from 'esbuild';
import { describe, expect, it } from 'vitest';
import {
  applicationHostDatabaseConsumerNodeIds,
  emitGeneratedApplicationHost,
} from '../../compiler/src/application-host/index.js';
import { applicationPrivateIdentityRuntime } from '../../compiler/src/application-private-identity.js';
import { emitGeneratedApplicationHttpServers } from '../../compiler/src/application-http/index.js';
import {
  captureDiscoveredApplicationProfileAuthority,
  inheritSelectedApplicationAssemblyProfileAuthority,
} from '../../compiler/src/application-profile-authority.js';
import { emitGeneratedApplicationReactive } from '../../compiler/src/application-reactive/index.js';
import { discoverApplicationGraphWithExports } from '../../compiler/src/pipeline/index.js';

describe('Agentic Start assembly-profile extensions', () => {
  it('places every provider and the web host in the namespace the deployment names, such as a shared platform\'s product namespace', () => {
    const namespaced = (namespace?: string) => {
      const application = app('platform-tenant', {
        spec: type({ name: 'string', profile: "'starter' | 'developer' | 'dedicated' | 'external'" }),
        status: type({ ready: 'boolean' }),
      });
      application.include(agenticProfilesWith(namespace ? { namespace } : {}));
      return application.implementationPlan('starter').implementations
        .map(({ configuration }) => (configuration && typeof configuration === 'object' && !Array.isArray(configuration) ? Reflect.get(configuration, 'namespace') : undefined))
        .filter((value): value is string => typeof value === 'string');
    };
    expect(new Set(namespaced())).toEqual(new Set(['platform-tenant-system']));
    const placed = namespaced('platform-tenant-staging');
    expect(placed.length).toBeGreaterThan(3);
    expect(new Set(placed)).toEqual(new Set(['platform-tenant-staging']));
  });

  it('lets the installation select the managed web-search engines of the Developer assembly', () => {
    const application = app('research-engines', {
      spec: type({ name: 'string', profile: "'starter' | 'developer' | 'dedicated' | 'external'" }),
      status: type({ ready: 'boolean' }),
    });
    application.include(agenticProfilesWith({}));
    const searches = application.implementationPlan('developer').implementations
      .filter(item => item.deploymentContributor === '@archimancy/deployment-typekro/providers/searxng');
    expect(searches).toHaveLength(1);
    expect(searches[0]?.configuration).toMatchObject({
      kind: 'searxng',
      deployment: {
        management: 'typekro',
        name: 'research-engines-web-search',
        engineNames: '${schema.spec.providers.webSearch.engineNames}',
      },
    });
  });

  it('injects an existing Celld operator through the maintained Developer actor binding without replacing its storage or other profiles', () => {
    const application = app('referenced-developer-actors', {
      spec: type({ name: 'string', profile: "'starter' | 'developer' | 'dedicated' | 'external'" }),
      status: type({ ready: 'boolean' }),
    });
    const cluster = KubernetesCluster.current({ namespace: 'referenced-developer-actors-system' });
    const image = `sha256:${'a'.repeat(64)}`;
    const operator = CelldOperator.external({ cluster,
      crd: { name: 'celldfleets.celld.archimancy.io', uid: 'existing-crd-uid' },
      deployment: { namespace: 'operators', name: 'celld', uid: 'existing-controller-uid', image,
        replicas: 2, serviceAccountName: 'celld' },
    });
    let selections = 0;
    application.include(agenticProfilesWith({
      developerActorRuntime: (context, { stateStore }) => {
        selections++;
        expect(context.namespace).toBe('referenced-developer-actors-system');
        return ActorRuntime.celld({ cluster, operator, stateStore, namespace: context.namespace, replicas: 1 });
      },
    }));
    expect(selections).toBe(1);
    const plan = application.implementationPlan('developer');
    const actors = plan.implementations.find(item => item.identity.capability.interface === 'ActorRuntime@v1alpha1');
    const external = plan.implementations.find(item => item.identity.capability.interface === 'CelldOperator@v1alpha1');
    const storage = plan.implementations.find(item => item.identity.capability.interface === 'ObjectStorage@v1alpha1');
    expect(external).toMatchObject({ lifecycle: 'external', configuration: {
      deployment: { image, uid: 'existing-controller-uid' }, crd: { uid: 'existing-crd-uid' },
    } });
    expect(plan.dependencies).toContainEqual(expect.objectContaining({ consumer: actors?.id, slot: 'operator', dependency: external?.id }));
    expect(plan.dependencies).toContainEqual(expect.objectContaining({ consumer: actors?.id, slot: 'state-store', dependency: storage?.id }));
    expect(plan.bindings.filter(binding => binding.capability.interface === 'ActorRuntime@v1alpha1')).toHaveLength(1);
    for (const profile of ['starter', 'dedicated', 'external']) {
      expect(application.implementationPlan(profile).implementations.some(item => item.identity.capability.interface === 'CelldOperator@v1alpha1')).toBe(false);
    }
  });
  it.each(['default', 'smtp', 'declared'])('selects local transactional notifications once (%s) without overriding another profile', mode => {
    const application = app('local-notification-fixture');
    const namespace = 'local-notification-system';
    const smtp = SmtpNotificationDelivery.fromSecret({ host: 'smtp.example.test', port: 587,
      username: { name: 'smtp', namespace, key: 'username' }, password: { name: 'smtp', namespace, key: 'password' },
      sender: { email: 'sender@example.test' }, resolveSecret: async () => { throw new Error('No discovery-time Secret access'); },
    });
    const declared = defineApplicationCapabilityImplementation(NotificationDelivery, {
      provider: { package: '@example/notifications', export: 'createDelivery', version: '1.0.0' },
      runtimeAdapter: '@archimancy/notifications/runtime', readiness: 'fixture.delivery.ready.v1',
      lifecycle: 'external', migration: 'fixture.delivery.migration.v1', maturity: 'external',
      configuration: { provider: 'smtp', kind: 'smtp', mode: 'live', marker: 'original-declaration' }, value: smtp,
    }).identified('notification-source');
    application.include(agenticProfilesWith({ localProviders: {
      database: Database.postgres.local(), events: EventLog.jetStream(),
      workflows: WorkflowEngine.hatchet({ provision: false, hostPort: 'workflow.example.test:7070', apiUrl: 'https://workflow.example.test' }),
      identity: AgenticStarter.identity({ identitySchema: '{"type":"object"}' }, { application: application.name, namespace }),
      host: ApplicationHost.managed({ name: 'local-notification-app', namespace }),
      ...(mode === 'default' ? {} : { notifications: mode === 'declared' ? declared : smtp }),
    } }));
    const selected = application.implementationPlan('local').implementations
      .filter(value => value.identity.capability.interface === 'NotificationDelivery@v1alpha1');
    expect(selected).toHaveLength(1);
    expect(selected[0]?.configuration).toMatchObject({ provider: mode === 'default' ? 'local' : 'smtp' });
    if (mode === 'declared') {
      expect(selected[0]).toMatchObject({ lifecycle: 'external', configuration: { marker: 'original-declaration' },
        identity: { provider: { package: '@example/notifications', export: 'createDelivery', version: '1.0.0' } } });
      expect(selected[0]?.id).toContain('notification-source');
    }
    const starter = application.implementationPlan('starter').implementations
      .filter(value => value.identity.capability.interface === 'NotificationDelivery@v1alpha1');
    expect(starter).toHaveLength(1);
    expect(starter[0]?.configuration).toMatchObject({ provider: 'local', mode: 'inspectable' });
  });

  it('keeps a named local variant on the same maintained infrastructure with its selected fragments', () => {
    const application = app('local-variant-fixture');
    const namespace = 'local-variant-fixture-system';
    const Example = defineApplicationProvider<{ readonly kind: 'example' }>({
      interface: 'ExampleVariant', version: 'v1', accepts: (value): value is { readonly kind: 'example' } =>
        typeof value === 'object' && value !== null && Reflect.get(value, 'kind') === 'example',
    }).named('variant');
    const fragment = profileFragment('example.local.variant', profile => profile.provide(Example,
      defineApplicationCapabilityImplementation(Example, {
        provider: { package: '@example/variant', export: 'exampleVariant', version: '1.0.0' },
        configuration: { kind: 'example' }, runtimeAdapter: '@example/variant/runtime',
        readiness: 'example.ready.v1', lifecycle: 'external', migration: 'example.migration.v1',
        maturity: 'experimental', value: { kind: 'example' },
      })));
    application.include(agenticProfilesWith({ localProviders: {
      database: Database.postgres.local(), events: EventLog.jetStream(),
      workflows: WorkflowEngine.hatchet({ provision: false, hostPort: 'workflow.example.test:7070', apiUrl: 'https://workflow.example.test' }),
      identity: AgenticStarter.identity({ identitySchema: '{"type":"object"}' }, { application: application.name, namespace }),
      host: ApplicationHost.managed({ name: 'local-variant-app', namespace }),
      profileVariants: { 'local-variant': [fragment] },
    } }));
    const standard = application.implementationPlan('local');
    const variant = application.implementationPlan('local-variant');
    expect(variant.implementations).toContainEqual(expect.objectContaining({ configuration: { kind: 'example' } }));
    expect(standard.implementations).not.toContainEqual(expect.objectContaining({ configuration: { kind: 'example' } }));
    const standardDatabase = standard.bindings.find(binding => binding.capability.interface.startsWith('TransactionalDatabase'));
    const variantDatabase = variant.bindings.find(binding => binding.capability.interface.startsWith('TransactionalDatabase'));
    if (!standardDatabase || !variantDatabase) throw new Error('Expected Local database bindings.');
    expect(variantDatabase).toMatchObject({
      id: standardDatabase.id,
      capability: standardDatabase.capability,
      implementation: standardDatabase.implementation,
      provenance: { symbol: 'local-variant' },
    });
  });

  it('selects an existing external Ory issuer for local identity only through typed settings; the provisioned form stays retained', () => {
    const local = (identity: ReturnType<typeof AgenticStarter.identity>) => {
      const application = app('local-external-identity');
      application.include(agenticProfilesWith({ localProviders: {
        database: Database.postgres.local(), events: EventLog.jetStream(),
        workflows: WorkflowEngine.hatchet({ provision: false, hostPort: 'workflow.example.test:7070', apiUrl: 'https://workflow.example.test' }),
        identity, host: ApplicationHost.managed({ name: 'local-external-identity-app', namespace: 'local-identity-system' }),
      } }));
      const selected = application.implementationPlan('local').implementations
        .filter(value => value.identity.capability.interface === 'IdentityProvider@v1alpha1');
      // An external local identity also gets its own qualified declaration for the named primary role (3cb3b2b4).
      expect(selected.map(value => value.identity.capability.qualifier ?? 'default').sort())
        .toEqual(selected.length === 1 ? ['default'] : ['default', 'primary']);
      return selected.find(value => value.identity.capability.qualifier === undefined);
    };
    const context = { application: 'local-external-identity', namespace: 'local-identity-system' };
    const issuer = config.env('NEUTRAL_LOCAL_IDENTITY_ISSUER');
    const external = local(AgenticStarter.identity({ identitySchema: '{"type":"object"}', issuer,
      connection: { publicUrl: config.env('NEUTRAL_LOCAL_IDENTITY_PUBLIC_URL'),
        adminUrl: config.env('NEUTRAL_LOCAL_IDENTITY_ADMIN_URL') } }, context));
    // External runtime-only: no infrastructure or contributor, and exactly the
    // Starter runtime's Ory settings declared as typed references.
    expect(external).toMatchObject({ lifecycle: 'external',
      identity: { provider: { export: 'AgenticStart.localIdentity' } },
      configuration: { runtimeEnvironment: { ARCHIMANCY_APPLICATION_NAME: 'local-external-identity',
        ARCHIMANCY_ORY_KRATOS_ISSUER: { kind: 'config', reference: 'NEUTRAL_LOCAL_IDENTITY_ISSUER' },
        ARCHIMANCY_ORY_KRATOS_PUBLIC_URL: { kind: 'config', reference: 'NEUTRAL_LOCAL_IDENTITY_PUBLIC_URL' },
        ARCHIMANCY_ORY_KRATOS_ADMIN_URL: { kind: 'config', reference: 'NEUTRAL_LOCAL_IDENTITY_ADMIN_URL' } } } });
    expect(external?.configuration).not.toHaveProperty('infrastructure');
    expect(external?.deploymentContributor).toBeUndefined();
    // The provisioned form is unchanged: retained Ory infrastructure, no declared workload settings.
    const provisioned = local(AgenticStarter.identity({ identitySchema: '{"type":"object"}', issuer }, context));
    expect(provisioned).toMatchObject({ lifecycle: 'retained',
      configuration: { infrastructure: { kind: 'ory', provision: true } } });
    expect(provisioned?.configuration).not.toHaveProperty('runtimeEnvironment');
    // An external connection never derives the issuer.
    expect(() => AgenticStarter.identity({ identitySchema: '{"type":"object"}',
      connection: { publicUrl: 'https://public.example.test', adminUrl: 'https://admin.example.test' } }, context))
      .toThrow('AgenticStarter.identity({ connection }) requires an explicit issuer.');
  });

  it('preserves ordered migration sources through the public Starter database binding', () => {
    const application = app('ordered-migration-authoring', {
      spec: type({ name: 'string', profile: "'starter' | 'developer' | 'dedicated' | 'external'" }),
      status: type({ ready: 'boolean' }),
    });
    const rows = pgTable('ordered_migration_rows', { id: text('id').primaryKey() });
    const migrations = {
      path: './drizzle',
      digest: `sha256:${'a'.repeat(64)}`,
      afterFramework: { path: './conversion', digest: `sha256:${'b'.repeat(64)}` },
    };
    const providers = application.include(agenticProfilesWith({
      schema: { rows },
      migrations: {
        path: migrations.path,
        digest: migrations.digest,
        afterFramework: migrations.afterFramework,
      },
    }));
    application.model(rows, { name: 'OrderedMigrationRows', database: providers.database });
    const graph = applicationGraphFor(application.composition);
    if (!graph) throw new Error('Expected authored application graph.');
    const model = graph.nodes.find(node => node.kind === 'model' && node.name === 'OrderedMigrationRows');
    if (model?.kind !== 'model') throw new Error('Expected authored native model.');
    expect(model.native?.artifact.migrations).toEqual(migrations);
    expect(providers.database.migrations).toEqual(migrations);
  });

  it('selects explicit Developer provider evidence without replacing Starter identity', () => {
    const application = app('developer-evidence-identity', {
      spec: type({ name: 'string', profile: "'starter' | 'developer' | 'dedicated' | 'external'" }),
      status: type({ ready: 'boolean' }),
    });
    const identity = IdentityProvider.fromEvidence(async () => ({
      kind: 'provider-identity-evidence',
      principal: {
        id: 'verified-client', kind: 'workload', authenticationMethod: 'verified-introspection',
        identity: { id: 'verified-client', issuer: 'https://identity.example.test', subject: 'client', kind: 'workload' },
        audience: ['developer-evidence-identity'],
      },
      trustedContext: { issuer: 'https://identity.example.test' },
    }), {
      handle: async () => new Response(null, { status: 404 }),
      authenticateOptional: async () => ({ state: 'rejected' }),
    });
    const rows = pgTable('identity_authority_rows', { id: text('id').primaryKey() });
    const providers = application.include(agenticProfilesWith({ schema: { rows }, developerIdentity: () => identity }));
    application.model(rows, { name: 'IdentityRows', database: providers.database });
    const plan = application.implementationPlan('developer');
    const selected = plan.implementations.filter(item => item.identity.capability.interface === 'IdentityProvider@v1alpha1');
    expect(selected).toHaveLength(1);
    expect(selected[0]).toMatchObject({ lifecycle: 'external', configuration: {
      kind: 'identity-provider',
    } });
    const graph = applicationGraphFor(application.composition);
    if (!graph) throw new Error('Missing application graph');
    const provider = graph.nodes.find(node => node.kind === 'provider' && node.interface === 'IdentityProvider' && !node.config?.qualification);
    expect(provider).toMatchObject({ config: { identity: { authenticationProfile: { cases: { developer: { authenticationMode: 'provider-evidence' } } } } } });
    const deployed = applicationDeploymentGraphForImplementationPlan(graph, plan, { configuration: {} });
    expect(deployed.nodes.find(node => node.kind === 'provider' && node.interface === 'IdentityProvider'
      && !node.config?.qualification)).toMatchObject({ config: { identity: {
        authenticationProfile: { cases: { developer: {
          authenticationMode: 'provider-evidence', authenticationSource: expect.stringContaining('verified-introspection'),
        } } },
      } } });
    const gateway = generatedApplicationFetchGatewayModules(deployed);
    expect(gateway).toBeDefined();
    expect(Object.values(gateway?.files ?? {}).join('\n')).toContain('admitApplicationProviderIdentityEvidence');
    expect(plan.dependencies).toContainEqual(expect.objectContaining({ consumer: selected[0]?.id, slot: 'database' }));
    const starter = application.implementationPlan('starter');
    expect(starter.implementations.some(item => item.identity.provider.export === 'IdentityProvider.fromEvidence')).toBe(false);
  });

  it('hydrates a selected private Developer identity in generated typed HTTP admission', async () => {
    const application = app('private-developer-identity', {
      spec: type({ name: 'string', profile: "'starter' | 'developer' | 'dedicated' | 'external'" }),
      status: type({ ready: 'boolean' }),
    });
    const namespace = 'private-developer-identity-system';
    const privateIdentity = defineApplicationProviderRuntime(IdentityProvider, {
      implementation: 'private-provider-evidence',
      credentials: {
        clientSecret: {
          secret: {
            apiVersion: 'v1',
            kind: 'Secret',
            name: 'private-identity',
            namespace,
          },
          key: 'client-secret',
        },
      },
      validate: IdentityProvider.accepts!,
      construct: async runtime => ({
        kind: 'identity-provider' as const,
        authenticationMode: 'provider-evidence' as const,
        authenticate: async () => ({
          kind: 'provider-identity-evidence' as const,
          principal: {
            id: `private-${runtime.credentials.clientSecret.length}`,
            kind: 'workload' as const,
            authenticationMethod: 'private-introspection',
            identity: {
              id: 'private-client',
              issuer: 'https://identity.example.test',
              subject: 'private-client',
              kind: 'workload' as const,
            },
            audience: ['private-developer-identity'],
          },
          trustedContext: { issuer: 'https://identity.example.test' },
        }),
      }),
    });
    const selectedIdentity = defineApplicationCapabilityImplementation(
      IdentityProvider,
      {
        provider: {
          package: '@example/private-identity',
          export: 'privateIdentity',
          version: '1.0.0',
        },
        configuration: { kind: 'private-provider-evidence' },
        runtimeAdapter: '@example/private-identity/runtime',
        readiness: 'example.private-identity.readiness/v1',
        lifecycle: 'external',
        migration: 'example.private-identity.migration/v1',
        maturity: 'experimental',
        value: privateIdentity,
      },
    );
    const providers = application.include(agenticProfilesWith({
      developerIdentity: () => selectedIdentity,
    }));
    const sessions = pgTable('private_identity_sessions', {
      id: text('id').primaryKey(),
    });
    application.model(sessions, {
      name: 'PrivateIdentitySession',
      database: providers.database,
    });
    const ScheduledIdentityCheck = application.workflow(
      'private-identity-check.v1',
      { input: type({}), output: type({ ok: 'boolean' }) },
      async () => ({ ok: true }),
    );
    schedule(
      { id: 'private-identity-check-schedule.v1', input: type({}) },
      async input => ScheduledIdentityCheck(input),
    );
    const http = application.http('private-identity', { namespace });
    http.post('session', '/session', { internal: true,
      input: type({}),
      output: type({ ok: 'boolean' }),
    }, async () => ({ ok: true })).public();
    const authored = applicationGraphFor(application.composition);
    if (!authored) throw new Error('Expected authored graph.');
    const plan = application.implementationPlan('developer');
    const identityImplementation = plan.implementations.find(implementation =>
      implementation.identity.capability.interface === 'IdentityProvider@v1alpha1'
      && implementation.identity.capability.qualifier === undefined
    );
    expect(identityImplementation?.privateRuntime).toBeDefined();
    expect(plan.dependencies).toContainEqual(expect.objectContaining({
      consumer: identityImplementation?.id,
      slot: 'database',
      visibility: 'explicitly-provided',
    }));
    captureDiscoveredApplicationProfileAuthority(authored);
    const selection = applicationImplementationGraphSelection(
      authored,
      plan,
      { configuration: {} },
    );
    const selected = selection.graph;
    const authorities = selection.bindings.map(binding => {
      const implementation = plan.implementations.find(candidate =>
        candidate.id === binding.implementationId
      );
      if (!implementation) {
        throw new Error(`Missing selected implementation ${binding.implementationId}.`);
      }
      return {
        providerNodeId: binding.providerNodeId,
        bindingId: binding.bindingId,
        implementationId: binding.implementationId,
        profileDigest: plan.profile.digest,
        configurationDigest: implementation.identity.configurationDigest,
      };
    });
    const ungrantedDirectory = await mkdtemp(join(tmpdir(), 'archimancy-ungranted-private-identity-http-'));
    try {
      await expect(emitGeneratedApplicationHttpServers({
        graph: structuredClone(selected),
        outDir: ungrantedDirectory,
        entrypoint: new URL('./assembly-profile-extensions.vertical.test.ts', import.meta.url).pathname,
        executionTarget: 'local',
      })).rejects.toThrow(/no trusted selected assembly-profile branch/u);
    } finally {
      await rm(ungrantedDirectory, { recursive: true, force: true });
    }
    expect(() => inheritSelectedApplicationAssemblyProfileAuthority(
      authored,
      structuredClone(selected),
      'developer',
      application.assemblyProfiles.list().map(profile => profile.name),
      authorities.map((authority, index) => index === 0
        ? { ...authority, configurationDigest: `sha256:${'f'.repeat(64)}` }
        : authority),
      plan,
    )).toThrow(/no exact implementation-plan branch/u);
    expect(() => inheritSelectedApplicationAssemblyProfileAuthority(
      authored,
      structuredClone(selected),
      'developer',
      application.assemblyProfiles.list().map(profile => profile.name),
      authorities.map((authority, index) => index === 0
        ? { ...authority, profileDigest: `sha256:${'e'.repeat(64)}` }
        : authority),
      plan,
    )).toThrow(/no exact selected implementation plan/u);
    expect(inheritSelectedApplicationAssemblyProfileAuthority(
      authored,
      selected,
      'developer',
      application.assemblyProfiles.list().map(profile => profile.name),
      authorities,
      plan,
    )).toBe(true);
    const identityNode = selected.nodes.find(node =>
      node.kind === 'provider'
      && node.interface === 'IdentityProvider'
      && !node.config?.qualification
    );
    expect(identityNode?.kind).toBe('provider');
    if (identityNode?.kind !== 'provider') throw new Error('Expected selected identity provider.');
    // The selected host owns its namespace even when application metadata omits it.
    expect(selected.metadata.namespace).toBeUndefined();
    const selectedHost = selected.nodes.find(node =>
      node.kind === 'provider' && node.interface === 'ApplicationHost');
    if (selectedHost?.kind !== 'provider') throw new Error('Expected selected application host.');
    expect(selectedHost.config?.host).toMatchObject({ namespace });
    expect(() => applicationHostDatabaseConsumerNodeIds(selected)).not.toThrow();
    expect(applicationHostDatabaseConsumerNodeIds(selected)).toEqual(expect.arrayContaining(
      selected.nodes.filter(node => node.kind === 'schedule').map(node => node.id),
    ));
    // An actual different worker namespace still cannot consume this Secret.
    expect(() => applicationPrivateIdentityRuntime(selected, identityNode,
      'different-worker-system', 'private-identity-namespace-control'))
      .toThrow(/credential clientSecret is in namespace private-developer-identity-system, but its generated worker is in different-worker-system/u);
    const fetchGateway = generatedApplicationFetchGatewayModules(selected);
    const fetchSource = fetchGateway?.files['gateway.generated.ts'] ?? '';
    expect(fetchGateway).toBeDefined();
    expect(fetchSource).toContain('const admission = await ((...args) =>');
    expect(fetchSource).toContain('privateProviderOperationReference(');
    expect(fetchSource).not.toContain('Selected private IdentityProvider was not hydrated');
    expect(fetchSource.match(/import \{ readFile \} from 'node:fs\/promises';/gu)).toHaveLength(1);
    expect(Object.keys(fetchGateway?.files ?? {}).some(file =>
      file.startsWith('provider-') && file.endsWith('.generated.ts'))).toBe(true);
    await expect(transform(fetchSource, { loader: 'ts', format: 'esm' })).resolves.toBeDefined();
    const directory = await mkdtemp(join(tmpdir(), 'archimancy-private-identity-http-'));
    try {
      const artifacts = await emitGeneratedApplicationHttpServers({
        graph: selected,
        outDir: directory,
        entrypoint: new URL('./assembly-profile-extensions.vertical.test.ts', import.meta.url).pathname,
        executionTarget: 'local',
      });
      expect(artifacts).toHaveLength(1);
      const source = await readFile(
        join(directory, 'private-identity', 'http.generated.ts'),
        'utf8',
      );
      expect(source.includes('does not implement authenticate for the selected profile')).toBe(true);
      expect(source.includes('const authenticate = (...args) =>')).toBe(true);
      expect(source.includes("from './identity.generated.js'")).toBe(false);
      expect(source.includes('runtime-secret-value')).toBe(false);
      const resources = JSON.stringify(artifacts[0]?.resources);
      expect(resources.includes('provider-private')).toBe(true);
      expect(resources.includes('private-identity')).toBe(true);
      expect(resources.includes('client-secret')).toBe(true);
      const generatedFiles = await readdir(join(directory, 'private-identity'));
      let selectedConstructorFile: string | undefined;
      for (const file of generatedFiles) {
        if (!file.startsWith('provider-') || !file.endsWith('.generated.ts')) continue;
        const candidate = await readFile(join(directory, 'private-identity', file), 'utf8');
        if (candidate.includes('createConstructor')) {
          selectedConstructorFile = file;
          break;
        }
      }
      if (!selectedConstructorFile) throw new Error('Expected executable private identity constructor.');
      // static-import-exception: this module exists only in the per-test compiler output and the cache-busting URL proves the generated constructor itself.
      const constructorModule = await import(
        `${pathToFileURL(join(directory, 'private-identity', selectedConstructorFile)).href}?test=${Date.now()}`
      ) as { createConstructor(): (runtime: unknown) => Promise<{ authenticate(request: Request): Promise<unknown> }> };
      const runtimeIdentity = await constructorModule.createConstructor()({
        credentials: { clientSecret: 'runtime-secret-value' },
        configuration: {},
        parameters: {},
        postgres: {},
        providers: {},
      });
      expect(await runtimeIdentity.authenticate(new Request('https://application.example.test/session')))
        .toMatchObject({
          kind: 'provider-identity-evidence',
          principal: { id: 'private-20', authenticationMethod: 'private-introspection' },
        });

      const artifactSource = 'export default { selected: true };\n';
      await mkdir(join(directory, '.archimancy/web-artifacts'), { recursive: true });
      await mkdir(join(directory, 'dist/server/server'), { recursive: true });
      await writeFile(join(directory, 'dist/server/server/index.mjs'), artifactSource);
      await writeFile(join(directory, '.archimancy/web-artifacts/server.json'), JSON.stringify({
        apiVersion: 'archimancy.webArtifact/v1alpha1', queryValidationProtocol: jsonSchemaCallableValidationProtocol,
        application: 'src/application.ts',
        output: 'dist/server',
        target: 'server',
        digest: `sha256:${'a'.repeat(64)}`,
        entrypoint: 'server/index.mjs',
        artifacts: [{
          path: 'server/index.mjs',
          bytes: artifactSource.length,
          digest: createHash('sha256').update(artifactSource).digest('hex'),
        }],
      }));
      const hostResources = await emitGeneratedApplicationHost({
        graph: selected,
        entrypoint: join(directory, 'src/application.ts'),
        outDir: join(directory, 'host'),
      });
      const hostDeployment = hostResources.find(resource => resource.kind === 'Deployment');
      expect(JSON.stringify(hostDeployment)).toContain('provider-private');
      expect(hostDeployment).toMatchObject({
        metadata: { namespace },
        spec: { template: { spec: {
          containers: [expect.objectContaining({
            env: expect.arrayContaining([expect.objectContaining({
              name: 'ARCHIMANCY_PROFILE_VARIANT',
              value: 'developer',
            })]),
            volumeMounts: expect.arrayContaining([expect.objectContaining({
              mountPath: expect.stringContaining('/var/run/secrets/archimancy/provider-private/'),
            })]),
          })],
          volumes: expect.arrayContaining([expect.objectContaining({
            secret: expect.objectContaining({ secretName: 'private-identity' }),
          })]),
        } } },
      });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }

    const aliasMismatch = structuredClone(selected);
    const aliasIdentityIndex = aliasMismatch.nodes.findIndex(node =>
      node.kind === 'provider'
      && node.interface === 'IdentityProvider'
      && !node.config?.qualification
    );
    const aliasIdentity = aliasMismatch.nodes[aliasIdentityIndex];
    if (aliasIdentity?.kind !== 'provider') throw new Error('Expected aliased identity provider.');
    (aliasMismatch.nodes as ApplicationGraph['nodes'][number][])[aliasIdentityIndex] = {
      ...aliasIdentity,
      config: { ...aliasIdentity.config, aliasOf: 'provider.missing-private-identity' },
    };
    expect(inheritSelectedApplicationAssemblyProfileAuthority(
      authored,
      aliasMismatch,
      'developer',
      application.assemblyProfiles.list().map(profile => profile.name),
      authorities,
      plan,
    )).toBe(true);
    const aliasDirectory = await mkdtemp(join(tmpdir(), 'archimancy-alias-private-identity-http-'));
    try {
      await expect(emitGeneratedApplicationHttpServers({
        graph: aliasMismatch,
        outDir: aliasDirectory,
        entrypoint: new URL('./assembly-profile-extensions.vertical.test.ts', import.meta.url).pathname,
        executionTarget: 'local',
      })).rejects.toThrow(/references missing provider provider\.missing-private-identity/u);
    } finally {
      await rm(aliasDirectory, { recursive: true, force: true });
    }

    const changed = structuredClone(selected);
    expect(inheritSelectedApplicationAssemblyProfileAuthority(
      authored,
      changed,
      'developer',
      application.assemblyProfiles.list().map(profile => profile.name),
      authorities,
      plan,
    )).toBe(true);
    const changedDirectory = await mkdtemp(join(tmpdir(), 'archimancy-changed-private-identity-http-'));
    try {
      const changedIdentityIndex = changed.nodes.findIndex(node =>
        node.kind === 'provider'
        && node.interface === 'IdentityProvider'
        && !node.config?.qualification
      );
      const changedIdentity = changed.nodes[changedIdentityIndex];
      if (changedIdentity?.kind !== 'provider') throw new Error('Expected changed identity provider.');
      (changed.nodes as ApplicationGraph['nodes'][number][])[changedIdentityIndex] = {
        ...changedIdentity,
        config: { ...changedIdentity.config, authorityProbe: 'changed-after-grant' },
      };
      await expect(emitGeneratedApplicationHttpServers({
        graph: changed,
        outDir: changedDirectory,
        entrypoint: new URL('./assembly-profile-extensions.vertical.test.ts', import.meta.url).pathname,
        executionTarget: 'local',
      })).rejects.toThrow(/no trusted selected assembly-profile branch/u);
    } finally {
      await rm(changedDirectory, { recursive: true, force: true });
    }
  }, 60_000);

  it('preserves a provider-private identity dependency beside the framework authority database', () => {
    interface IdentityVerifier {
      readonly kind: 'identity-verifier';
      verify(subject: string): Promise<boolean>;
    }
    const acceptsVerifier = (value: unknown): value is IdentityVerifier => Boolean(
      value && typeof value === 'object'
      && Reflect.get(value, 'kind') === 'identity-verifier'
      && typeof Reflect.get(value, 'verify') === 'function',
    );
    const Verifier = defineApplicationProvider<IdentityVerifier>({
      interface: 'AgenticIdentityVerifier',
      version: 'v1',
      accepts: acceptsVerifier,
    }).named('primary');
    const verifier = defineApplicationCapabilityImplementation(Verifier, {
      provider: { package: '@example/identity-verifier', export: 'create', version: '1.0.0' },
      configuration: { kind: 'identity-verifier' },
      runtimeAdapter: '@example/identity-verifier/runtime',
      readiness: 'example.identity-verifier.readiness/v1',
      lifecycle: 'external',
      migration: 'example.identity-verifier.migration/v1',
      maturity: 'experimental',
      value: defineApplicationProviderRuntime(Verifier, {
        implementation: 'identity-verifier',
        validate: acceptsVerifier,
        construct: async () => ({
          kind: 'identity-verifier' as const,
          async verify(subject: string) { return subject === 'selected-reader'; },
        }),
      }),
    });
    const identityProviderAccepts = IdentityProvider.accepts;
    if (!identityProviderAccepts) {
      throw new Error('IdentityProvider must expose its versioned runtime validator.');
    }
    const privateIdentity = defineApplicationProviderRuntime(IdentityProvider, {
      implementation: 'dependent-private-identity',
      validate: identityProviderAccepts,
      providers: { verifier: { input: verifier, operations: ['verify'] } },
      construct: async runtime => ({
        kind: 'identity-provider' as const,
        authenticationMode: 'provider-evidence' as const,
        authenticate: async (request: Request) => {
          const subject = request.headers.get('x-selected-identity') ?? '';
          if (!await runtime.providers.verifier.verify(subject)) return undefined;
          return {
            kind: 'provider-identity-evidence' as const,
            principal: {
              id: subject,
              kind: 'human' as const,
              authenticationMethod: 'dependent-private-identity',
              identity: { id: subject, issuer: 'dependent-private-identity', subject, kind: 'human' as const },
              audience: ['dependent-private-identity'],
            },
            trustedContext: {},
          };
        },
      }),
    });
    const selectedIdentity = defineApplicationCapabilityImplementation(IdentityProvider, {
      provider: { package: '@example/dependent-private-identity', export: 'create', version: '1.0.0' },
      configuration: { kind: 'dependent-private-identity' },
      runtimeAdapter: '@example/dependent-private-identity/runtime',
      readiness: 'example.dependent-private-identity.readiness/v1',
      lifecycle: 'external',
      migration: 'example.dependent-private-identity.migration/v1',
      maturity: 'experimental',
      value: privateIdentity,
    });
    const application = app('dependent-private-identity', {
      spec: type({ name: 'string', profile: "'starter' | 'developer' | 'dedicated' | 'external'" }),
      status: type({ ready: 'boolean' }),
    });
    application.include(agenticProfilesWith({
      developerIdentity: () => selectedIdentity,
    }));
    const plan = application.implementationPlan('developer');
    const identity = plan.implementations.find(implementation =>
      implementation.identity.capability.interface === 'IdentityProvider@v1alpha1'
      && implementation.identity.capability.qualifier === undefined);
    expect(identity?.privateRuntime?.providers).toEqual([
      expect.objectContaining({ slot: 'verifier', operations: ['verify'] }),
    ]);
    expect(plan.dependencies.filter(({ consumer }) => consumer === identity?.id)
      .map(({ slot }) => slot).sort()).toEqual(['database', 'verifier']);
  });

  it('hydrates private identity only through public selected-profile discovery', async () => {
    const entrypoint = new URL('./fixtures/private-identity-profile-app.ts', import.meta.url).pathname;
    const developer = await discoverApplicationGraphWithExports(
      entrypoint,
      'composition',
      { profile: 'developer' },
    );
    if (!developer.ok) throw new Error(developer.error.message);
    expect(developer.ok).toBe(true);
    const directory = await mkdtemp(join(tmpdir(), 'archimancy-discovered-private-identity-http-'));
    try {
      const artifacts = await emitGeneratedApplicationHttpServers({
        graph: developer.value.graph,
        outDir: directory,
        entrypoint,
        executionTarget: 'local',
      });
      const source = await readFile(join(directory, 'private-identity', 'http.generated.ts'), 'utf8');
      expect(artifacts).toHaveLength(1);
      expect(source.includes('const authenticate = (...args) =>')).toBe(true);
      expect(source.includes("from './identity.generated.js'")).toBe(false);
      expect(source.includes('runtime-secret-value')).toBe(false);
      const reactive = await emitGeneratedApplicationReactive({
        graph: developer.value.graph, outDir: directory, entrypoint, executionTarget: 'local',
      });
      const gateway = reactive.find(artifact => artifact.kind === 'queryGateway' && artifact.nodeId === 'gateway.sessions');
      if (!gateway) throw new Error('Expected compiled private identity query gateway.');
      const gatewaySource = await readFile(join(directory, gateway.name, 'gateway.generated.ts'), 'utf8');
      expect(gatewaySource).toContain('const authenticateRequest = (...args) =>');
      expect(gatewaySource).not.toContain("from './authentication.generated.js'");
      expect(gatewaySource).toContain('privateProviderFileWatches.values()');
      expect(gatewaySource).toContain('providerPrivateSqlClients.map');
      expect(gatewaySource).toContain("readinessCheck('identity', () =>");
      const deployment = gateway.resources.find(resource => resource.kind === 'Deployment');
      expect(JSON.stringify(deployment)).toContain('private-identity');
      expect(JSON.stringify(deployment)).toContain('client-secret');
      expect(JSON.stringify(deployment)).not.toContain('runtime-secret-value');
      expect(gateway.credentialProjections).toContainEqual({ target: 'kubernetes',
        namespace: 'private-identity-profile-fixture-system', name: 'private-identity', keys: ['client-secret'] });
      const explicit = reactive.find(artifact => artifact.nodeId === 'gateway.explicit-authentication');
      if (!explicit) throw new Error('Expected explicit-authentication gateway.');
      const explicitSource = await readFile(join(directory, explicit.name, 'gateway.generated.ts'), 'utf8');
      expect(explicitSource).toContain("from './authentication.generated.js'");
      expect(explicitSource).not.toContain('const authenticateRequest = (...args) =>');
      // The gateway keeps its own authentication callback but still runs the selected identity provider's
      // readiness check, so it binds the provider's private runtime resources (887a743ed).
      expect(explicitSource).toContain("readinessCheck('identity', () =>");
      expect(explicit.credentialProjections.some(projection => projection.name === 'private-identity')).toBe(true);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }

    const starter = await discoverApplicationGraphWithExports(
      entrypoint,
      'composition',
      { profile: 'starter' },
    );
    expect(starter.ok).toBe(true);
    if (!starter.ok) throw new Error(starter.error.message);
    const starterDirectory = await mkdtemp(join(tmpdir(), 'archimancy-discovered-public-identity-http-'));
    try {
      await emitGeneratedApplicationHttpServers({
        graph: starter.value.graph,
        outDir: starterDirectory,
        entrypoint,
        executionTarget: 'local',
      });
      const source = await readFile(join(starterDirectory, 'private-identity', 'http.generated.ts'), 'utf8');
      expect(source.includes("from './identity.generated.js'")).toBe(true);
      expect(source.includes('provider-private')).toBe(false);
      const reactive = await emitGeneratedApplicationReactive({
        graph: starter.value.graph, outDir: starterDirectory, entrypoint, executionTarget: 'local',
      });
      const gateway = reactive.find(artifact => artifact.kind === 'queryGateway');
      if (!gateway) throw new Error('Expected concrete identity query gateway.');
      const gatewaySource = await readFile(join(starterDirectory, gateway.name, 'gateway.generated.ts'), 'utf8');
      expect(gatewaySource).toContain("from './authentication.generated.js'");
      expect(gatewaySource).not.toContain('const authenticateRequest = (...args) =>');
    } finally {
      await rm(starterDirectory, { recursive: true, force: true });
    }
  }, 90_000);

  it.each(['owned', 'injected'] as const)('preserves %s Developer identity lifecycle and dependencies', mode => {
    const application = app(`developer-identity-${mode}`, {
      spec: type({ name: 'string', profile: "'starter' | 'developer' | 'dedicated' | 'external'" }),
      status: type({ ready: 'boolean' }),
    });
    application.include(agenticProfilesWith({ developerIdentity: context => {
      const owned = AgenticStarter.identity({ identitySchema: '{"type":"object"}', issuer: 'https://identity.example.test' }, context);
      if (mode === 'owned') return owned;
      if (!owned.infrastructure) throw new Error('Missing typed Ory installation');
      return IdentityProvider.from(owned.authenticate, {
        infrastructure: { ...owned.infrastructure, provision: false },
        ...(owned.handle ? { handle: owned.handle } : {}),
        ...(owned.ready ? { ready: owned.ready } : {}),
        ...(owned.authenticateOptional ? { authenticateOptional: owned.authenticateOptional } : {}),
      });
    } }) as never);
    const plan = application.implementationPlan('developer');
    const identity = plan.implementations.find(item => item.identity.capability.interface === 'IdentityProvider@v1alpha1');
    expect(identity).toMatchObject({ lifecycle: mode === 'owned' ? 'retained' : 'external', configuration: {
      infrastructure: { kind: 'ory', stack: 'platform', provision: mode === 'owned', deletionPolicy: 'retain', spec: { kratos: { publicBaseUrl: 'https://identity.example.test' } } },
    } });
    expect(plan.dependencies).toContainEqual(expect.objectContaining({ consumer: identity?.id, slot: 'database' }));
    expect(plan.bindings.filter(binding => binding.capability.interface === 'IdentityProvider@v1alpha1')
      .map(binding => binding.implementation)).toEqual([identity?.id, identity?.id]);
    expect(application.implementationPlan('starter').implementations.find(item => item.identity.capability.interface === 'IdentityProvider@v1alpha1'))
      .toMatchObject({ configuration: { kind: 'identity-provider' } });
    expect(application.implementationPlan('starter').implementations.find(item => item.identity.capability.interface === 'IdentityProvider@v1alpha1')?.configuration)
      .not.toHaveProperty('infrastructure');
  });

  it('propagates explicit Developer identity rejection without selecting a default', () => {
    const application = app('rejected-developer-identity', {
      spec: type({ name: 'string', profile: "'starter' | 'developer' | 'dedicated' | 'external'" }),
      status: type({ ready: 'boolean' }),
    });
    expect(() => application.include(agenticProfilesWith({ developerIdentity: () => {
      throw new Error('Selected identity connection rejected');
    } }) as never)).toThrow('Selected identity connection rejected');
  });

  it('rejects a second Developer storage authority from a profile fragment', () => {
    const application = app('conflicting-storage', {
      spec: type({ name: 'string', profile: "'starter' | 'developer' | 'dedicated' | 'external'" }),
      status: type({ ready: 'boolean' }),
    });
    const objects = ObjectStorage.s3({
      bucket: 'existing-objects', endpoint: 'https://rgw.example.test', region: 'us-east-1', ownership: 'external',
    });
    expect(() => application.include(agenticProfilesWith({
      developerObjects: () => objects,
      assemblyProfileFragments: {
        developer: [profileFragment('conflicting-storage', profile => profile.provide(ObjectStorage, objects))],
      },
    }))).toThrow(/binds ObjectStorage@v1alpha1:default more than once/);
  });

  it.each(['owned-claim', 'external-rgw'])('shares explicit Developer %s storage with Celld without changing Starter or local', mode => {
    const application = app('typed-ceph-profile', {
      spec: type({ name: 'string', profile: "'starter' | 'developer' | 'dedicated' | 'external'" }),
      status: type({ ready: 'boolean' }),
    });
    const namespace = 'typed-ceph-profile-system';
    const credentialsSecret = { apiVersion: 'v1', kind: 'Secret', namespace, name: 'typed-ceph-profile-objects' };
    const connection = {
      bucket: 'typed-ceph-profile-objects',
      endpoint: 'http://rook-ceph-rgw.storage.svc:80',
      credentialsSecret,
      region: 'us-east-1',
    };
    const objects = mode === 'owned-claim'
      ? ObjectStorage.rookCeph({
          ...connection,
          cluster: KubernetesCluster.current({ namespace }),
          namespace,
          name: 'typed-ceph-profile-objects',
          storageClassName: 'ceph-bucket-retain',
          retention: 'retain',
        })
      : ObjectStorage.s3({ ...connection, ownership: 'external', forcePathStyle: true });
    application.include(agenticProfilesWith({
      developerObjects: context => {
        expect(context).toEqual({ application: 'typed-ceph-profile', namespace });
        return objects;
      },
      developerActorRuntime: (context, { stateStore }) => ActorRuntime.celld({
        namespace: context.namespace,
        stateStore,
        replicas: 1,
      }),
      localProviders: {
        database: Database.postgres.local(),
        events: EventLog.jetStream(),
        workflows: AgenticStarter.workflows({ application: 'typed-ceph-profile', namespace }),
        identity: AgenticStarter.identity({ identitySchema: '{"type":"object"}' }, { application: 'typed-ceph-profile', namespace }),
        host: ApplicationHost.managed({ name: 'typed-ceph-profile-app', namespace }),
      },
    }));

    const developer = application.implementationPlan('developer');
    const storage = developer.implementations.filter(item => item.identity.capability.interface === 'ObjectStorage@v1alpha1');
    expect(storage).toHaveLength(1);
    expect(storage[0]).toMatchObject({
      lifecycle: mode === 'owned-claim' ? 'retained' : 'external',
      configuration: connection,
    });
    const storageBindings = developer.bindings.filter(item => item.capability.interface === 'ObjectStorage@v1alpha1');
    expect(storageBindings.map(item => item.implementation)).toEqual([storage[0]?.id, storage[0]?.id]);
    const actors = developer.implementations.find(item => item.identity.provider.export === 'ActorRuntime.celld');
    expect(actors).toMatchObject({ configuration: { stateStore: connection } });
    expect(developer.dependencies).toContainEqual(expect.objectContaining({
      consumer: actors?.id, dependency: storage[0]?.id, slot: 'state-store',
    }));
    expect(JSON.stringify(developer)).not.toContain('local-s3');
    if (mode === 'owned-claim') {
      expect(storage[0]).toMatchObject({
        deploymentContributor: '@archimancy/deployment-typekro/providers/rook-ceph-object-storage',
        configuration: { provisioning: { kind: 'object-bucket-claim', storageClassName: 'ceph-bucket-retain' } },
      });
    } else {
      expect(storage[0]?.deploymentContributor).toBeUndefined();
      expect(JSON.stringify(developer)).not.toContain('object-bucket-claim');
    }
    for (const name of ['starter', 'local']) {
      const unchanged = application.implementationPlan(name);
      const unchangedStorage = unchanged.implementations.filter(item => item.identity.capability.interface === 'ObjectStorage@v1alpha1');
      expect(unchangedStorage).toHaveLength(1);
      expect(unchangedStorage[0]).toMatchObject({ configuration: { provisioning: { kind: 'local-s3' } } });
      // Starter and Local both use an owned Rivet engine; neither depends on the object store for actor state.
      expect(JSON.stringify(unchanged)).not.toContain('ceph-bucket-retain');
    }
    const graph = applicationGraphFor(application.composition);
    if (!graph) throw new Error('Missing authored application graph');
    const selected = applicationDeploymentGraphForImplementationPlan(graph, developer, { configuration: {} });
    const primary = selected.nodes.find(node => node.id === 'provider.object-storage.v1alpha1.primary');
    expect(primary?.kind).toBe('provider');
    expect(JSON.stringify(primary?.kind === 'provider' ? primary.config : undefined)).toContain('rook-ceph-rgw.storage.svc');
  });

  it('selects one injected local object store for application objects', () => {
    const application = app('injected-local-objects', {
      spec: type({ name: 'string', profile: "'starter' | 'developer' | 'dedicated' | 'external'" }),
      status: type({ ready: 'boolean' }),
    });
    const namespace = 'injected-local-objects-system';
    const connection = {
      bucket: 'existing-objects', endpoint: 'http://127.0.0.1:8333',
      region: 'us-east-1', ownership: 'external' as const, forcePathStyle: true,
    };
    application.include(agenticProfilesWith({ localProviders: {
      database: Database.postgres.local(),
      events: EventLog.jetStream(),
      objects: ObjectStorage.s3(connection),
      workflows: AgenticStarter.workflows({ application: 'injected-local-objects', namespace }),
      identity: AgenticStarter.identity({ identitySchema: '{"type":"object"}' }, { application: 'injected-local-objects', namespace }),
      host: ApplicationHost.managed({ name: 'injected-local-objects-app', namespace }),
    } }));

    const local = application.implementationPlan('local');
    const storage = local.implementations.filter(item => item.identity.capability.interface === 'ObjectStorage@v1alpha1');
    expect(storage).toHaveLength(1);
    expect(storage[0]).toMatchObject({ lifecycle: 'external', configuration: connection });
    expect(storage[0]?.deploymentContributor).toBeUndefined();
    expect(local.implementations.map(item => item.identity.provider.export)).toContain('ActorRuntime.rivet');
    expect(local.implementations.map(item => item.identity.provider.export)).not.toContain('ActorRuntime.celld');
    const starter = application.implementationPlan('starter');
    expect(starter.implementations.find(item => item.identity.capability.interface === 'ObjectStorage@v1alpha1'))
      .toMatchObject({ configuration: { provisioning: { kind: 'local-s3' } } });
    const graph = applicationGraphFor(application.composition);
    if (!graph) throw new Error('Missing authored application graph');
    const selected = applicationDeploymentGraphForImplementationPlan(graph, local, { configuration: {} });
    const provider = selected.nodes.find(node => node.id === 'provider.object-storage.v1alpha1.primary');
    expect(provider?.kind).toBe('provider');
    expect(JSON.stringify(provider?.kind === 'provider' ? provider.config : undefined)).toContain(connection.bucket);
  });

  it('binds an explicitly required database policy to matching concrete local provider access', () => {
    const policy = postgres.rls({ context: AgenticPrincipalScope, column: 'principalScope' });
    const makeApplication = (name: string) => app(name, {
      spec: type({ name: 'string', profile: "'starter' | 'developer' | 'dedicated' | 'external'" }),
      status: type({ ready: 'boolean' }),
    });
    const localProviders = {
      database: Database.postgres.local({ access: policy }),
      events: EventLog.jetStream(),
      workflows: AgenticStarter.workflows({ application: 'agentic-rls-policy', namespace: 'agentic-rls-policy-system' }),
      identity: AgenticStarter.identity({ identitySchema: '{"type":"object"}' }, {
        application: 'agentic-rls-policy', namespace: 'agentic-rls-policy-system',
      }),
      host: ApplicationHost.managed({ name: 'agentic-rls-policy-app' }),
    };
    const matching = makeApplication('agentic-rls-policy');
    const handles = matching.include(agenticProfilesWith({ localProviders, databaseAccess: policy }));
    expect(handles.database.access?.default).toBe('required');
    expect(handles.primaryDatabase).toMatchObject({
      kind: 'applicationProvider',
      token: expect.objectContaining({ name: 'TransactionalDatabase' }),
      qualification: expect.objectContaining({ name: 'primary' }),
    });
    // A private runtime receives this qualified selection rather than trying
    // to reconstruct a binding from the public Drizzle handle. Its selected
    // implementation is intentionally lowered separately from that handle.
    expect(handles.database.provider.kind).toBe('postgres');
    expect(handles.database.access?.context.contract.jsonSchema).toEqual(AgenticPrincipalScope.contract.jsonSchema);
    expect(matching.implementationPlan('local').implementations).toEqual(expect.arrayContaining([
      expect.objectContaining({ identity: expect.objectContaining({ provider: expect.objectContaining({ export: 'Database.postgres.local' }) }) }),
    ]));
    const wrong = makeApplication('agentic-rls-conflict');
    expect(() => wrong.include(agenticProfilesWith({ localProviders }))).toThrow(/admits only a default required/);
    const missing = makeApplication('agentic-rls-missing');
    expect(() => missing.include(agenticProfilesWith({
      databaseAccess: policy,
      localProviders: { ...localProviders, database: Database.postgres.local() },
    }))).toThrow(/requires provider-declared required trusted-context\/RLS access/);
    const noPolicy = makeApplication('agentic-rls-default');
    const ordinary = noPolicy.include(agenticProfilesWith({}));
    expect(ordinary.database.access?.default).toBe('global');
  });

  it('accepts an identified Rivet local workflow engine as localProviders.workflows without a cast', () => {
    const application = app('typed-local-rivet-workflows');
    const namespace = 'typed-local-rivet-workflows-system';
    const actorRuntime = ActorRuntime.rivet({ namespace, pool: 'actors' });
    const workflows = WorkflowEngine.rivet({
      pool: 'workflows', namespace, actorRuntime, worker: { replicas: 1, taskSlots: 8, durableSlots: 8 },
    }).identified('typed-local-rivet-workflows.workflows');
    // The type regression, checked by `bun run typecheck`: the option takes the Rivet binding as it is.
    const option: NonNullable<NonNullable<AgenticProfilesOptions['localProviders']>['workflows']> = workflows;
    application.include(agenticProfilesWith({
      localProviders: {
        database: Database.postgres.local(),
        events: EventLog.jetStream(),
        actorRuntime,
        workflows: option,
        identity: AgenticStarter.identity({ identitySchema: '{"type":"object"}' }, { application: application.name, namespace }),
        host: ApplicationHost.managed({ name: 'typed-local-rivet-workflows-app', namespace }),
      },
    }));

    const engines = application.implementationPlan('local').implementations
      .filter(implementation => implementation.identity.capability.interface === 'WorkflowEngine@v1alpha1');
    expect(engines.length).toBeGreaterThan(0);
    for (const engine of engines) {
      expect(engine).toMatchObject({
        identity: { provider: { export: 'WorkflowEngine.rivet' } },
        configuration: { kind: 'rivet-workflows', pool: 'workflows', namespace },
      });
    }
  });

  it('registers a complete target-free local profile without changing Starter', () => {
    const application = app('typed-local-profile', {
      spec: type({ name: 'string', profile: "'starter' | 'developer' | 'dedicated' | 'external'" }),
      status: type({ ready: 'boolean' }),
    });
    application.include(agenticProfilesWith({
      localProviders: {
        database: Database.postgres.local(),
        events: EventLog.jetStream(),
        workflows: AgenticStarter.workflows({ application: 'typed-local-profile', namespace: 'typed-local-profile-system' }),
        identity: AgenticStarter.identity({ identitySchema: '{"type":"object"}' }, {
          application: 'typed-local-profile', namespace: 'typed-local-profile-system',
        }),
        host: ApplicationHost.managed({ name: 'typed-local-profile-app', namespace: 'typed-local-profile-system' }),
      },
    }));

    const local = application.implementationPlan('local');
    expect(local.implementations).toEqual(expect.arrayContaining([
      expect.objectContaining({ identity: expect.objectContaining({ provider: expect.objectContaining({ export: 'Database.postgres.local' }) }) }),
      expect.objectContaining({ identity: expect.objectContaining({ provider: expect.objectContaining({ export: 'EventLog.jetStream' }) }) }),
      expect.objectContaining({ identity: expect.objectContaining({ provider: expect.objectContaining({ export: 'WorkflowEngine.rivet' }) }) }),
      expect.objectContaining({ identity: expect.objectContaining({ provider: expect.objectContaining({ export: 'ApplicationHost.managed' }) }) }),
    ]));
    const localWorkflow = local.implementations.find(
      implementation => implementation.identity.provider.export === 'WorkflowEngine.rivet',
    );
    expect(localWorkflow).toMatchObject({
      configuration: {
        kind: 'rivet-workflows',
        pool: 'workflows',
        namespace: 'typed-local-profile-system',
        worker: { replicas: 1, taskSlots: 8, durableSlots: 8 },
      },
    });
    const graph = applicationGraphFor(application.composition);
    const profileProvider = graph?.nodes.find(
      node => node.kind === 'provider' && node.id === 'provider.workflow-engine.v1alpha1.primary',
    );
    expect(profileProvider?.kind).toBe('provider');
    expect(JSON.stringify(profileProvider?.kind === 'provider' ? profileProvider.config?.profile : undefined))
      .toContain('rivet-workflows');
    const starter = application.implementationPlan('starter');
    expect(starter.implementations.some(item => item.identity.provider.export === 'Database.postgres.local')).toBe(false);
    expect(starter.implementations).toEqual(expect.arrayContaining([
      expect.objectContaining({
        identity: expect.objectContaining({ capability: expect.objectContaining({ interface: 'LakehouseDataset@v1alpha1' }) }),
        configuration: expect.objectContaining({ kind: 'object-storage-dataset', prefix: 'lakehouse/historical-usage' }),
      }),
      expect.objectContaining({
        identity: expect.objectContaining({ capability: expect.objectContaining({ interface: 'LakehouseQuery@v1alpha1' }) }),
        configuration: expect.objectContaining({ kind: 'object-storage-queries' }),
      }),
    ]));
    expect(local.implementations).toEqual(expect.arrayContaining([
      expect.objectContaining({
        identity: expect.objectContaining({ capability: expect.objectContaining({ interface: 'LakehouseDataset@v1alpha1' }) }),
        configuration: expect.objectContaining({ kind: 'duckdb-dataset' }),
      }),
    ]));
    expect(local.implementations).toEqual(expect.arrayContaining([
      expect.objectContaining({
        identity: expect.objectContaining({ capability: expect.objectContaining({ interface: 'WorkflowGateway@v1alpha1' }) }),
        configuration: { kind: 'local-workflow-gateway' },
        runtimeAdapter: '@archimancy/server/local-resource',
      }),
    ]));
  });

  it('selects local actor and telemetry providers before the maintained defaults bind them, and keeps single assignment for fragments', () => {
    const options = (name: string) => {
      const namespace = `${name}-system`;
      return {
        database: Database.postgres.local(),
        events: EventLog.jetStream(),
        workflows: AgenticStarter.workflows({ application: name, namespace }),
        identity: AgenticStarter.identity({ identitySchema: '{"type":"object"}' }, { application: name, namespace }),
        host: ApplicationHost.managed({ name: `${name}-app`, namespace }),
      };
    };
    const schema = { spec: type({ name: 'string', profile: "'starter' | 'developer' | 'dedicated' | 'external'" }),
      status: type({ ready: 'boolean' }) };
    const exports = (application: { implementationPlan(profile: 'local' | 'starter' | 'developer'): ApplicationImplementationPlan }, profile: 'local' | 'starter' | 'developer') =>
      application.implementationPlan(profile).implementations.map(item => item.identity.provider.export);

    const defaults = app('local-defaults', schema);
    defaults.include(agenticProfilesWith({ localProviders: options('local-defaults') }));
    // Local defaults to the actor runtime and object store it owns, never Celld or the cluster-shaped Starter store.
    expect(exports(defaults, 'local')).toEqual(expect.arrayContaining(['ActorRuntime.rivet', 'ObjectStorage.s3', 'Observability.local']));
    expect(exports(defaults, 'local')).not.toContain('ActorRuntime.celld');
    expect(exports(defaults, 'local')).not.toContain('Observability.clickStack');

    const selected = app('local-selected', schema);
    selected.include(agenticProfilesWith({ localProviders: { ...options('local-selected'),
      actorRuntime: ActorRuntime.local(), observability: Observability.local() } }));
    const local = exports(selected, 'local');
    expect(local).toEqual(expect.arrayContaining(['ActorRuntime.local', 'Observability.local']));
    expect(local).not.toContain('ActorRuntime.celld');
    expect(local).not.toContain('Observability.clickStack');
    const observability = selected.implementationPlan('local').implementations
      .find(item => item.identity.provider.export === 'Observability.local');
    expect(observability).toMatchObject({ lifecycle: 'application', configuration: { kind: 'local-otel' } });
    expect(observability?.deploymentContributor).toBeUndefined();
    // Both selected members are in the structural in-process admission class
    // (no infrastructure, contributor or typed source), unlike the defaults they replace.
    const localPlan = selected.implementationPlan('local');
    const localScheduler = localPlan.implementations.find(item => item.identity.provider.export === 'Scheduler.local');
    const localEngine = localPlan.implementations.find(item => item.identity.provider.export === 'WorkflowEngine.rivet');
    expect(localScheduler).toBeDefined(); expect(localEngine).toBeDefined();
    expect(localPlan.implementations.find(item => item.identity.provider.export === 'Scheduler.hatchet')).toBeUndefined();
    for (const name of ['ActorRuntime.local', 'Observability.local', 'Scheduler.local']) {
      const member = localPlan.implementations.find(item => item.identity.provider.export === name);
      if (!member) throw new Error(`Missing ${name}`);
      expect(applicationInProcessImplementationDependencies(member, localPlan.dependencies), name).toBeDefined();
    }
    // Other profiles keep their maintained defaults.
    expect(exports(selected, 'starter')).toContain('ActorRuntime.rivet');
    expect(exports(selected, 'developer')).toContain('Observability.clickStack');

    // A fragment still cannot rebind a slot the profile pack already bound.
    const rebound = app('local-rebound', schema);
    expect(() => rebound.include(agenticProfilesWith({
      localProviders: options('local-rebound'),
      assemblyProfileFragments: { local: [profileFragment('rebind-actor', profile => {
        profile.provide(ActorRuntime, ActorRuntime.local());
      })] },
    }))).toThrow(/binds ActorRuntime@v1alpha1:default more than once/);
  });

  it('selects an explicit owned identity only for Starter while preserving other profile defaults', () => {
    const application = app('starter-owned-identity', {
      spec: type({ name: 'string', profile: "'starter' | 'developer' | 'dedicated' | 'external'" }),
      status: type({ ready: 'boolean' }),
    });
    application.include(agenticProfilesWith({
      starterIdentity: context => AgenticStarter.identity({
        identitySchema: '{"type":"object"}',
      }, context),
    }) as never);

    const starter = application.implementationPlan('starter');
    expect(starter.implementations).toEqual(expect.arrayContaining([
      expect.objectContaining({
        identity: expect.objectContaining({
          capability: expect.objectContaining({ interface: 'WorkflowGateway@v1alpha1' }),
        }),
        configuration: { kind: 'kubernetes-workflow-gateway' },
        runtimeAdapter: '@archimancy/runtime-kubernetes/workflow-gateway-admission',
      }),
    ]));
    const starterIdentity = starter.implementations.find(
      implementation => implementation.identity.provider.export === 'AgenticStarter.identity',
    );
    expect(starterIdentity).toMatchObject({
      lifecycle: 'retained',
      configuration: {
        infrastructure: {
          kind: 'ory',
          stack: 'platform',
          provision: true,
        },
      },
    });
    const developer = application.implementationPlan('developer');
    expect(developer.implementations).toEqual(expect.arrayContaining([
      expect.objectContaining({
        identity: expect.objectContaining({
          capability: expect.objectContaining({ interface: 'WorkflowGateway@v1alpha1' }),
        }),
        configuration: { kind: 'kubernetes-workflow-gateway' },
        runtimeAdapter: '@archimancy/runtime-kubernetes/workflow-gateway-admission',
      }),
    ]));
    expect(developer.implementations.some(
      implementation => implementation.identity.provider.export === 'AgenticStarter.identity',
    )).toBe(false);
    expect(developer.implementations).toEqual(expect.arrayContaining([
      expect.objectContaining({
        identity: expect.objectContaining({
          provider: expect.objectContaining({ export: 'IdentityProvider.from' }),
        }),
      }),
    ]));

    const graph = applicationGraphFor(application.composition);
    if (!graph) throw new Error('Missing application graph');
    expect(graph.nodes.find(node => node.kind === 'provider' && node.interface === 'IdentityProvider'
      && node.id === 'provider.identity-provider')).toMatchObject({ config: { identity: {
        optionalAuthenticationProfile: { cases: {
          starter: { source: expect.stringContaining('authenticateOptionalAgenticProfileRequest') },
          developer: { source: expect.stringContaining('authenticateOptionalAgenticStarterRequest') },
          dedicated: { source: expect.stringContaining('authenticateOptionalAgenticProfileRequest') },
          external: { source: expect.stringContaining('authenticateOptionalAgenticProfileRequest') },
        } },
      } } });
    // The maintained Starter now selects the complete typed Ory platform.
    // A legacy Docker supervisor fixture cannot qualify that Kubernetes binding.
    const selected = applicationDeploymentGraphForImplementationPlan(graph, starter, { configuration: {} });
    expect(selected.nodes.find(node => node.kind === 'provider' && node.interface === 'IdentityProvider'
      && !node.config?.qualification)).toMatchObject({ config: { infrastructure: {
        kind: 'ory', stack: 'platform', provision: true, deletionPolicy: 'retain',
        spec: { kratos: { identitySchema: '{"type":"object"}' } },
      } } });
  });

  it('retains owned database capacity in compatibility and assembly profiles without configuring external servers', () => {
    const application = app('explicit-database-capacity', {
      spec: type({ name: 'string', profile: "'starter' | 'developer' | 'dedicated' | 'external'" }),
      status: type({ ready: 'boolean' }),
    });
    // typecast: this minimal schema isolates provider composition from unrelated installation fields.
    application.include(agenticProfilesWith({ managedDatabaseMaxConnections: 256 }) as never);
    for (const name of ['starter', 'developer', 'dedicated']) {
      const selected = application.implementationPlan(name).implementations.filter(item => item.identity.provider.export === 'Database.postgres');
      expect(selected.length).toBeGreaterThan(0);
      for (const item of selected) expect(item.configuration).toMatchObject({ maxConnections: 256 });
    }
    const graph = applicationGraphFor(application.composition);
    const provider = graph?.nodes.find(node => node.id === 'provider.transactional-database.v1alpha1.primary');
    const profile = provider?.kind === 'provider' ? provider.config?.profile : undefined;
    if (!profile || typeof profile !== 'object' || Array.isArray(profile)) throw new Error('Missing database compatibility profile');
    const branches = Reflect.get(profile, 'branches');
    if (!Array.isArray(branches)) throw new Error('Missing database branches');
    for (const variant of ['starter', 'developer', 'dedicated']) expect(branches).toContainEqual(expect.objectContaining({ variant, config: expect.objectContaining({ maxConnections: 256 }) }));
    const external = branches.find(branch => branch.variant === 'external');
    expect(external?.config).not.toHaveProperty('maxConnections');
  });
  it('honors an explicit external inference binding in compatibility and assembly profiles', () => {
    const application = app('explicit-local-inference', {
      spec: type({ name: 'string', profile: "'starter' | 'developer' | 'dedicated' | 'external'" }),
      status: type({ ready: 'boolean' }),
    });
    const endpoint = 'http://127.0.0.1:18017/v1';
    const model = 'qualified-local-model';
    // typecast: this minimal application exercises profile composition without unrelated installation fields.
    application.include(agenticProfilesWith({
      developerInference: (_spec, context) => AgenticExternal.inference({
        endpoint, model, credentialSecretName: 'local-inference-credential',
        credentialKey: 'token', allowInsecureHttp: true,
      }, context),
    }) as never);
    const expected = {
      kind: 'envoy-ai-gateway', provision: false,
      models: { fast: { fallback: 'disabled', backends: [expect.objectContaining({
        model, endpoint, allowInsecureHttp: true,
        credentials: expect.objectContaining({ name: 'local-inference-credential', key: 'token' }),
      })] } },
    };
    const plan = application.implementationPlan('developer');
    const selected = plan.implementations.find(item => item.identity.provider.export === 'AI.envoy');
    expect(selected?.configuration).toMatchObject(expected);
    const provider = applicationGraphFor(application.composition)?.nodes.find(
      node => node.id === 'provider.ai.v1alpha1.inference',
    );
    const profile = provider?.kind === 'provider' ? provider.config?.profile : undefined;
    if (!profile || typeof profile !== 'object' || Array.isArray(profile)) {
      throw new Error('Missing compatibility profile');
    }
    const branches: unknown = Reflect.get(profile, 'branches');
    if (!Array.isArray(branches)) throw new Error('Missing compatibility profile branches');
    const branch = branches.find((value: unknown) => value && typeof value === 'object'
      && !Array.isArray(value) && Reflect.get(value, 'variant') === 'developer');
    expect(branch).toMatchObject({ variant: 'developer', config: expected });
  });

  it('forwards allowInsecureHttp through AgenticDeveloper.inference for local OpenAI-compatible gateways', () => {
    const application = app('developer-local-inference', {
      spec: type({ name: 'string', profile: "'starter' | 'developer' | 'dedicated' | 'external'" }),
      status: type({ ready: 'boolean' }),
    });
    const endpoint = 'http://inference.local.test:8080/v1';
    const model = 'local-openai-compatible-model';
    // typecast: this minimal application exercises profile composition without unrelated installation fields.
    application.include(agenticProfilesWith({
      developerInference: (_spec, context) => AgenticDeveloper.inference(
        {
          endpoint,
          model,
          credentialSecretName: 'developer-inference-credential',
          credentialKey: 'apiKey',
          allowInsecureHttp: true,
        },
        context,
      ),
    }) as never);
    const plan = application.implementationPlan('developer');
    const selected = plan.implementations.find(item => item.identity.provider.export === 'AI.envoy');
    expect(selected?.configuration).toMatchObject({
      kind: 'envoy-ai-gateway',
      provision: true,
      models: {
        fast: { backends: [expect.objectContaining({ endpoint, model, allowInsecureHttp: true })] },
        'interactive-assistant': { backends: [expect.objectContaining({ endpoint, model, allowInsecureHttp: true })] },
        'research-specialist': { backends: [expect.objectContaining({ endpoint, model, allowInsecureHttp: true })] },
      },
    });
  });

  it('does not replace a rejected explicit binding with a default provider', () => {
    const application = app('rejected-inference', {
      spec: type({ name: 'string', profile: "'starter' | 'developer' | 'dedicated' | 'external'" }),
      status: type({ ready: 'boolean' }),
    });
    // typecast: the minimal schema isolates provider construction failure.
    expect(() => application.include(agenticProfilesWith({
      developerInference: () => { throw new Error('Explicit inference configuration rejected'); },
    }) as never)).toThrow('Explicit inference configuration rejected');
  });

  it('composes product-owned capabilities into each selected target-free profile', () => {
    const application = app('extended-agentic', {
      spec: type({
        name: 'string',
        profile: "'starter' | 'developer' | 'dedicated' | 'external'",
      }),
      status: type({ ready: 'boolean' }),
    });
    const productScheduling = profileFragment(
      'product.scheduling.v1',
      (profile) => {
        profile.provide(
          Scheduler.named('product'),
          Scheduler.local().identified('product.scheduler.v1'),
        );
      },
    );

    // This test deliberately installs the reusable profile fragment into a
    // typecast: use a minimal schema that omits Agentic Start's full contract.
    application.include(agenticProfilesWith({
      assemblyProfileFragments: {
        starter: [productScheduling],
        developer: [productScheduling],
        dedicated: [productScheduling],
        external: [productScheduling],
      },
    }) as never);

    for (const name of ['starter', 'developer', 'dedicated', 'external']) {
      const profile = application.assemblyProfiles.get(name);
      expect(profile?.fragments).toContain('product.scheduling.v1');
      const plan = application.implementationPlan(name);
      if (name === 'developer') {
        const inference = plan.implementations.find(
          implementation => implementation.identity.provider.export === 'AI.envoy',
        );
        expect(inference).toBeDefined();
        // AI provider materialization consumes the serialized implementation configuration.
        const runtime = JSON.stringify(inference?.configuration);
        expect(runtime).toContain('providers.inference.endpoint');
        expect(runtime).toContain('providers.inference.model');
        expect(runtime).toContain('providers.inference.credentialSecretName');
        expect(runtime).not.toContain('openrouter.ai');
        expect(runtime).not.toContain('nemotron');
      }
      expect(plan.bindings).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            capability: expect.objectContaining({
              interface: 'Scheduler@v1alpha1',
              qualifier: 'product',
            }),
          }),
        ]),
      );
      expect(plan.bindings).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            capability: expect.objectContaining({
              interface: 'ApplicationHost@v1alpha1',
            }),
          }),
          expect.objectContaining({
            capability: expect.objectContaining({
              interface: 'ActorRuntime@v1alpha1',
            }),
          }),
          expect.objectContaining({
            capability: expect.objectContaining({
              interface: 'IdentityProvider@v1alpha1',
              qualifier: 'primary',
            }),
          }),
        ]),
      );
    }
  });

  it('lets starter and developer profile fragments supply a custom ContainerRegistry without double-binding the local fallback', () => {
    const customRegistry = profileFragment('product.custom-registry.v1', (profile) => {
      profile.provide(
        ContainerRegistry,
        ContainerRegistry.oci({
          endpoint: ContainerRegistry.origin('https://registry.example.test'),
          repositoryPrefix: 'custom-app',
        }).identified('product.registry.v1'),
      );
    });

    const withOverride = app('custom-registry-demo', { namespace: 'custom-registry-demo' });
    // typecast: use a minimal schema that omits Agentic Start's full contract.
    withOverride.include(agenticProfilesWith({
      assemblyProfileFragments: {
        starter: [customRegistry],
        developer: [customRegistry],
      },
    }) as never);

    for (const name of ['starter', 'developer'] as const) {
      const plan = withOverride.implementationPlan(name);
      const registryBindings = plan.bindings.filter(
        (binding) => binding.capability.interface === 'ContainerRegistry@v1alpha1',
      );
      expect(registryBindings).toHaveLength(1);
      const registryImpl = plan.implementations.find(
        (implementation) => implementation.id === registryBindings[0]?.implementation,
      );
      expect(registryImpl?.identity.provider.export).toBe('ContainerRegistry.oci');
      expect(
        plan.implementations.some((implementation) => implementation.identity.provider.export === 'ContainerRegistry.local'),
      ).toBe(false);
    }

    const withDefaults = app('default-registry-demo', { namespace: 'default-registry-demo' });
    // typecast: use a minimal schema that omits Agentic Start's full contract.
    withDefaults.include(agenticProfilesWith({}) as never);

    for (const name of ['starter', 'developer'] as const) {
      const plan = withDefaults.implementationPlan(name);
      const registryBindings = plan.bindings.filter(
        (binding) => binding.capability.interface === 'ContainerRegistry@v1alpha1',
      );
      expect(registryBindings).toHaveLength(1);
      const registryImpl = plan.implementations.find(
        (implementation) => implementation.id === registryBindings[0]?.implementation,
      );
      expect(registryImpl?.identity.provider.export).toBe('ContainerRegistry.local');
    }
  });
});
