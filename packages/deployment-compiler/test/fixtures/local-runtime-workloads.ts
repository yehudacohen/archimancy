import { AI, AIBackend, AIBackendCredential } from '../../../ai/src/index.js';
import { applicationLocalFixedCapacityBacking, applicationPrivatePostgresConnectionIdentity, applicationRuntimeSecretConnectionAlias, localHatchetLiteImage, localSeaweedFsImage } from '@archimancy/deployment-contract';
import { actor, ActorRuntime, app, applicationGraphFor, config, Database, defineApplicationCapabilityImplementation, defineApplicationProvider, EventLog,
  IdentityProvider, ObjectStorage, schedule, Scheduler, Search, TransactionalDatabase, WorkflowEngine, WorkflowGateway } from '../../../archimancy/src/index.js';
import { type } from 'arktype';
import { applicationProviderPrivateRuntimeImplementation } from '../../../archimancy/src/application-providers.js';
import { pgTable, text } from 'drizzle-orm/pg-core';
import type { ApplicationProviderPrivateRuntimeContract, ApplicationProviderRuntimeContract, JsonValue } from '@archimancy/core';
import type { ApplicationRuntimeArtifact } from '@archimancy/deployment-contract';
import { applicationRuntimeArtifactId } from '@archimancy/deployment-contract';
import { applicationLocalPostgresContributor } from '../../../deployment-alchemy/src/local-postgres-contributor.js';
import { compileApplicationImplementationExecutionRequirements, applicationLocalJetStreamContributor, applicationLocalObjectStorageContributor,
  type ApplicationImplementationPhysicalContributor } from '../../src/implementation-contributions.js';
import { applicationLocalHatchetContributor } from '../../src/local-hatchet-contribution.js';
import type { ApplicationDeploymentContribution } from '../../src/types.js';
import { applicationDeploymentGraphForImplementationPlan } from '../../src/implementation-plan-graph.js';
import { applicationGraphWithEntrypointPublicSurface } from '../../../compiler/src/application-facade/public-surface.js';

/** Neutral source fixture; no provider execution or database connection. */
export function localRuntimeWorkloadFixture(source = '/private/inert/receiver.mjs', digest: `sha256:${string}` = `sha256:${'c'.repeat(64)}`,
  options: { readonly nativePostgresImage?: string; readonly eventStorageSize?: '1Gi'; readonly objectStorageSize?: '1Gi';
    readonly capacityArtifactRoot?: string;
    readonly localActors?: boolean; readonly localSchedules?: boolean;
    /** Negative source-fixture control: omit only the selected profile binding. */
    readonly omitLocalSchedulerProfile?: boolean;
    /** Negative controls wrap genuine contributors, then use the actual requirements issuer. */
    readonly transformContribution?: (family: 'events' | 'objects', contribution: ApplicationDeploymentContribution) => ApplicationDeploymentContribution;
    readonly managedEvents?: boolean; readonly managedObjects?: boolean; readonly objectAliases?: boolean; readonly objectArtifactDirectory?: string; readonly inProcessProvider?: boolean; readonly databaseDependentProvider?: boolean;
    readonly httpServices?: boolean; readonly additionalReceiver?: boolean; readonly additionalQuery?: boolean; readonly secondaryDatabase?: boolean; readonly nativeWorkflow?: boolean; readonly workflowHttpCaller?: boolean; readonly nativeSignals?: boolean; readonly nativeScheduler?: boolean; readonly hatchetArtifactDirectory?: string; readonly externalIdentity?: boolean; readonly externalIdentityEnvironment?: Readonly<Record<string, string>> | false;
    readonly externalIdentityRuntime?: ApplicationProviderPrivateRuntimeContract;
    /** Declares a runtime secret read by the external identity runtime and adds its reader slot to the artifact. */
    readonly runtimeSecretReader?: boolean;
    /** The artifact also writes that runtime secret and holds its writer and custodian request keys. */
    readonly runtimeSecretWriter?: boolean;
    /** One infrastructure-free callable provider per entry, whose runtime binding is exactly that contract. */
    readonly callableRuntimes?: readonly ApplicationProviderRuntimeContract[];
    /** Adds an external (`provision: false`) Envoy AI Gateway provider referenced by a native workflow task. */
    readonly externalAI?: 'plain' | 'aws-sts' } = {}) {
  const application = app('compiled-runtime-workload');
  const localActorRuntime = options.localActors ? ActorRuntime.local() : undefined;
  if (localActorRuntime) {
    application.provide(ActorRuntime, localActorRuntime);
    const Counter = application.actor('inert.counter.v1', { key: type('string'), state: type({ count: 'number' }),
      protocol: { read: actor.command({ input: type({}), output: type({ count: 'number' }) }) } });
    Counter.on.initialize(() => ({ count: 0 }));
  }
  const fixedSchedule = options.localSchedules ? schedule({ id: 'inert.tick.v1', every: '1h' }, async () => undefined) : undefined;
  const localScheduler = fixedSchedule && !options.nativeScheduler ? Scheduler.local() : undefined;
  if (localScheduler) application.provide(Scheduler, localScheduler);
  const nativeWorkflow = options.nativeWorkflow ? WorkflowEngine.hatchet({
    name: 'inert-workflow-engine', namespace: 'inert-system', provision: true, mode: 'stack',
    worker: { healthPort: 24341, taskSlots: 1, durableSlots: 1, scaling: { mode: 'fixed' } },
  }) : undefined;
  if (nativeWorkflow) application.provide(WorkflowEngine, nativeWorkflow);
  const nativeScheduler = options.nativeScheduler ? Scheduler.hatchet() : undefined;
  if (nativeScheduler) application.provide(Scheduler, nativeScheduler);
  const Primary = TransactionalDatabase.named('primary');
  const native = Database.postgres.local({ context: 'inert-daemon', image: options.nativePostgresImage ?? `postgres@sha256:${'a'.repeat(64)}`,
    physical: { port: 24339, containerName: 'inert-workload-db', volumeName: 'inert-workload-data' } });
  const Secondary = TransactionalDatabase.named('secondary');
  const secondary = options.secondaryDatabase ? Database.postgres.local({ context: 'inert-daemon', image: options.nativePostgresImage ?? `postgres@sha256:${'a'.repeat(64)}`,
    physical: { port: 24349, containerName: 'inert-secondary-db', volumeName: 'inert-secondary-data' } }) : undefined;
  const ownedObjects = options.managedObjects ? ObjectStorage.s3({ bucket: 'inert-objects', region: 'us-east-1',
    forcePathStyle: true, ownership: 'direct-provisioned', credentialsSecret: { apiVersion: 'v1', kind: 'Secret', namespace: 'inert-system', name: 'inert-objects-credentials' },
    provisioning: { kind: 'local-s3', enabled: true, ...(options.objectStorageSize ? { storageSize: options.objectStorageSize } : {}) } }) : undefined;
  if (ownedObjects) application.provide(ObjectStorage, ownedObjects);
  const objectAlias = ownedObjects && options.objectAliases ? application.provide(ObjectStorage.named('archive'), ownedObjects) : undefined;
  const identityRuntime = options.externalIdentityRuntime
    ? applicationProviderPrivateRuntimeImplementation(IdentityProvider, options.externalIdentityRuntime) : undefined;
  const ExternalAI = options.externalAI ? AI.named('external-specialist') : undefined;
  const externalAIImpl = ExternalAI ? AI.envoy({
    name: 'inert-external-ai',
    namespace: 'inert-system',
    provision: false,
    versions: { envoyGateway: 'v1.6.0', aiGateway: 'v0.6.0', gatewayApi: 'v1.4.1' },
    models: {
      'inert-model': {
        fallback: 'disabled',
        backends: [AIBackend.openAICompatible('primary', {
          endpoint: 'https://model.example.invalid/v1',
          model: config.env('INERT_AI_MODEL'),
          capabilities: ['chat', 'tools', 'structured-output', 'text-input', 'text-output'],
          ...(options.externalAI === 'aws-sts' ? {
            credentials: AIBackendCredential.anthropicWorkloadIdentityFederation({
              identityToken: { source: 'aws-sts', region: 'us-east-1' },
              federationRuleId: config.env('INERT_FEDERATION_RULE_ID'),
              organizationId: config.env('INERT_FEDERATION_ORG_ID'),
              serviceAccountId: config.env('INERT_FEDERATION_SA_ID'),
              workspaceId: config.env('INERT_FEDERATION_WORKSPACE_ID'),
            }),
          } : {}),
        })],
      },
    },
  }) : undefined;
  if (ExternalAI && externalAIImpl) application.provide(ExternalAI, externalAIImpl);
  application.profile('local', profile => {
    profile.provide(Primary, native);
    if (ExternalAI && externalAIImpl) profile.provide(ExternalAI, externalAIImpl);
    if (secondary) profile.provide(Secondary, secondary);
    if (options.nativeSignals || options.localSchedules) profile.provide(TransactionalDatabase, native);
    if (nativeWorkflow) profile.provide(WorkflowEngine, nativeWorkflow);
    if (nativeScheduler) profile.provide(Scheduler, nativeScheduler);
    if (localScheduler && !options.omitLocalSchedulerProfile) profile.provide(Scheduler, localScheduler);
    if (localActorRuntime) profile.provide(ActorRuntime, localActorRuntime);
    profile.provide(EventLog, EventLog.jetStream({ name: 'inert-events', namespace: 'inert-system',
      ...(options.managedEvents ? {} : { provision: false }),
      ...(options.eventStorageSize ? { storageSize: options.eventStorageSize } : {}) }));
    if (ownedObjects) profile.provide(ObjectStorage, ownedObjects);
    if (ownedObjects && objectAlias) profile.provide(ObjectStorage.named('archive'), ownedObjects);
    if (options.inProcessProvider) profile.provide(WorkflowGateway.named('private'), WorkflowGateway.local());
    if (options.databaseDependentProvider) profile.provide(Search, Search.postgres({ database: native, schema: 'inert_search' }));
    // In-process callable providers whose operations read a declared runtime projection.
    for (const [index, runtime] of (options.callableRuntimes ?? []).entries()) {
      interface InertCallable { readonly kind: 'inert-callable'; readonly invoke: () => Promise<string> }
      const Callable = defineApplicationProvider<InertCallable>({
        interface: `InertCallable${index}`, version: 'v1', guarantees: ['callable'],
        runtime: {
          operations: { invoke: { module: `@inert/callable-${index}/runtime`, export: 'invoke', access: 'none' } },
          bind: () => runtime,
        },
        accepts: (value): value is InertCallable => Boolean(value && typeof value === 'object'
          && Reflect.get(value, 'kind') === 'inert-callable' && typeof Reflect.get(value, 'invoke') === 'function'),
      });
      profile.provide(Callable, defineApplicationCapabilityImplementation(Callable, {
        provider: { package: `@inert/callable-${index}`, export: 'deterministic', version: '1.0.0' },
        configuration: { kind: 'inert-callable' }, runtimeAdapter: `@inert/callable-${index}/runtime`,
        readiness: 'inert.callable.ready/v1', lifecycle: 'application', migration: 'inert.callable.migration/v1',
        maturity: 'experimental', value: { kind: 'inert-callable', invoke: async () => 'called' },
      }));
    }
    // An existing identity service reached through declared non-secret settings.
    // One explicitly selected application-lifecycle deny-all identity; no resource, credentials or environment projection.
    if ((nativeWorkflow || options.httpServices) && !options.externalIdentity) profile.provide(IdentityProvider, defineApplicationCapabilityImplementation(IdentityProvider, {
      provider: { package: '@inert/identity', export: 'Identity.inProcess', version: '1.0.0' },
      configuration: { kind: 'inert-in-process-identity' }, runtimeAdapter: '@inert/identity/runtime',
      readiness: 'inert.identity.readiness/v1', lifecycle: 'application', migration: 'inert.identity.migration/v1', maturity: 'experimental',
      value: IdentityProvider.from(async () => undefined),
    }));
    if (options.externalIdentity) profile.provide(IdentityProvider, defineApplicationCapabilityImplementation(IdentityProvider, {
      provider: { package: '@inert/identity', export: 'Identity.external', version: '1.0.0' },
      // typecast: typed configuration bindings are provider-owned JSON declarations in implementation configuration.
      configuration: { kind: 'inert-external-identity', ...(options.externalIdentityEnvironment === false ? {} : { runtimeEnvironment: options.externalIdentityEnvironment ?? {
        INERT_IDENTITY_ISSUER: config.env('INERT_ISSUER_SOURCE'), INERT_IDENTITY_TENANT: 'inert-tenant' } }) } as unknown as JsonValue,
      runtimeAdapter: '@inert/identity/runtime', readiness: 'inert.identity.readiness/v1', lifecycle: 'external',
      migration: 'inert.identity.migration/v1', maturity: 'experimental',
      dependencies: [{ slot: 'database', requirement: TransactionalDatabase, requiredGuarantees: ['transactions'],
        operations: ['database.read'], input: native, visibility: 'explicitly-provided' }],
      value: identityRuntime ?? IdentityProvider.from(async () => undefined),
    }));
  });
  if (options.managedObjects) application.objectStore('objects', { maxObjectBytes: 1000, contentTypes: ['text/plain'], mode: 'immutable', browser: { upload: 'none', download: 'signed' } });
  if (objectAlias) application.objectStore('archive-objects', { provider: objectAlias, enabled: false, maxObjectBytes: 1000, contentTypes: ['text/plain'], mode: 'immutable', browser: { upload: 'none', download: 'signed' } });
  const items = pgTable('items', { id: text('id').primaryKey() });
  const database = application.database.bind('items', { provider: application.inject(Primary), schema: { items } });
  const Item = application.model(items, { name: 'Item', database });
  if (options.runtimeSecretReader) {
    if (!identityRuntime) throw new Error('runtimeSecretReader needs externalIdentityRuntime');
    application.runtimeSecret('inert-signing-key', { value: type({ key: 'string' }), readers: [identityRuntime], database });
  }
  const Read = application.query('items.read.v1', { input: type({}), output: Item.schema.select.array(),
    database, reads: [Item], authorize: () => true,
    run: async ({ context }) => context.database(database).select().from(Item) });
  const queries = [Read];
  if (options.additionalQuery) queries.push(application.query('items.list.v1', { input: type({}), output: Item.schema.select.array(),
    database, reads: [Item], authorize: () => true,
    run: async ({ context }) => context.database(database).select().from(Item) }));
  if (secondary) {
    const otherItems = pgTable('other_items', { id: text('id').primaryKey() });
    const otherDatabase = application.database.bind('other-items', { provider: application.inject(Secondary), schema: { otherItems } });
    const Other = application.model(otherItems, { name: 'OtherItem', database: otherDatabase });
    queries.push(application.query('other-items.read.v1', { input: type({}), output: Other.schema.select.array(),
      database: otherDatabase, reads: [Other], authorize: () => true,
      run: async ({ context }) => context.database(otherDatabase).select().from(Other) }));
  }
  application.gateway('items', { queries, ...(options.managedEvents ? {
    commands: [Item.create], authorizeCommand: async () => false,
  } : {}),
    deployment: { namespace: 'inert-system',
    cursorSecret: { name: 'inert-cursor', key: 'key' },
    authenticate: async () => { throw new Error('Inert fixture denies all authentication'); } } });
  if (options.additionalReceiver) application.gateway('other-items', { queries, deployment: { namespace: 'inert-system',
    cursorSecret: { name: 'inert-other-cursor', key: 'key' }, authenticate: async () => { throw new Error('Inert fixture denies all authentication'); } } });
  if (options.nativeSignals) {
    application.provide(TransactionalDatabase, native);
    const approval = application.workflow.signal('inert.approval.v1', {
      input: type({ id: 'string' }), actions: { approve: type({ accepted: 'boolean' }) },
    });
    // Canonical source-capture metadata, supplied by discovery instrumentation.
    application.workflow('inert.signal-review.v1', { input: type({ id: 'string' }), output: type({ id: 'string' }) }, {
      worker: { group: 'inert-signal-worker' }, __generatedCalls: [approval], __generatedBindings: { approval },
    }, async input => ({ id: input.id }));
  }
  if (nativeWorkflow) {
    const start = application.workflow('inert.gateway-check.v1', {
    input: type({ accepted: 'boolean' }), output: type({ accepted: 'boolean' }),
    }, { worker: { group: 'inert-worker' } }, async input => ({ accepted: input.accepted }));
    if (ExternalAI) {
      application.workflow('inert.external-ai-task.v1', {
        input: type({}), output: type({ ok: 'boolean' }),
      }, { worker: { group: 'inert-worker' }, requires: [ExternalAI] }, async () => ({ ok: true }));
    }
    // Canonical compiler capture metadata, as supplied by discovery instrumentation.
    // No handler or workflow provider is invoked by this neutral source fixture.
    if (options.workflowHttpCaller !== false) application.http('workflow-caller').post('start', '/start', {
      input: type({ accepted: 'boolean' }), output: type({ accepted: 'boolean' }),
      __generatedCalls: [start], __generatedBindings: { start },
    }, async ({ input }) => start(input)).public();
  }
  if (options.httpServices) {
    // Server-only inert routes; an unexported route must say so since f8232132.
    application.http('alpha').post('ping', '/alpha', { internal: true, input: type({}), output: type({ message: 'string' }) }, async () => ({ message: 'alpha' })).public();
    application.http('beta').post('ping', '/beta', { internal: true, input: type({}), output: type({ message: 'string' }) }, async () => ({ message: 'beta' })).public();
  }
  if (options.localSchedules && !options.nativeSignals) application.provide(TransactionalDatabase, native);
  const baseGraph = applicationGraphFor(application.composition);
  if (!baseGraph) throw new Error('Expected authored source graph');
  // Use ordinary discovery's schedule projection, including its default state
  // authority binding, rather than attaching an unbound authored schedule node.
  const authored = fixedSchedule ? applicationGraphWithEntrypointPublicSurface(baseGraph,
    { operationIds: [], modelNames: [], schedules: [fixedSchedule.graphNode] }) : baseGraph;
  const plan = application.implementationPlan('local');
  const graph = applicationDeploymentGraphForImplementationPlan(authored, plan, options.externalAI ? {
    configuration: {
      INERT_AI_MODEL: 'inert-model-v1',
      ...(options.externalAI === 'aws-sts' ? {
        INERT_FEDERATION_RULE_ID: 'fdrl-inert',
        INERT_FEDERATION_ORG_ID: 'org-inert',
        INERT_FEDERATION_SA_ID: 'sa-inert',
        INERT_FEDERATION_WORKSPACE_ID: 'ws-inert',
      } : {}),
    },
  } : undefined);
  const gateway = graph.nodes.find(node => node.kind === 'gateway');
  const implementation = plan.implementations.find(node => {
    const value = node.configuration;
    const physical = value && typeof value === 'object' && !Array.isArray(value) ? Reflect.get(value, 'physical') : undefined;
    return node.identity.provider.export === 'Database.postgres.local' && physical && typeof physical === 'object'
      && !Array.isArray(physical) && Reflect.get(physical, 'containerName') === 'inert-workload-db';
  });
  const query = graph.nodes.find(node => node.kind === 'query');
  if (!gateway || !implementation || !query) throw new Error('Expected source-owned provider/gateway/query');
  const resources = { implementationId: implementation.id, context: 'inert-daemon',
    containerName: 'inert-workload-db', volumeName: 'inert-workload-data',
    image: options.nativePostgresImage ?? `postgres@sha256:${'a'.repeat(64)}`, port: 24339,
    credentialFile: '/private/inert/administrator-password', runtimeBootstrap: {
      credentialFile: '/private/inert/runtime-password', scriptFile: '/private/inert/runtime-bootstrap.sh' } };
  // Source-only external authority: these tests neither create nor claim broker
  // readiness. Native model commands declare it, but the tested read workload
  // does not consume or exercise the broker.
  const externalEventLog: ApplicationImplementationPhysicalContributor = {
    id: '@archimancy/deployment-compiler/providers/nats-jetstream',
    providers: [{ package: '@archimancy/archimancy', export: 'EventLog.jetStream', version: '0.1.0' }],
    contribute(implementation) {
      if (implementation.lifecycle !== 'external') throw new Error('Fixture cannot own an EventLog');
      return { nodes: [], edges: [], compositionFragments: [] };
    },
  };
  const eventImplementation = plan.implementations.find(value => value.identity.provider.export === 'EventLog.jetStream');
  if (!eventImplementation) throw new Error('Expected selected EventLog');
  const capacityArtifactRoot = options.capacityArtifactRoot ?? '/private/inert/capacity-artifacts';
  const eventContributor = options.managedEvents ? applicationLocalJetStreamContributor([{
    implementationId: eventImplementation.id, configurationDigest: eventImplementation.identity.configurationDigest,
    context: 'inert-daemon', image: `nats@sha256:${'b'.repeat(64)}`, containerName: 'inert-workload-events',
    volumeName: 'inert-workload-events-data', port: 24222,
    ...(options.eventStorageSize ? { fixedCapacityBacking: applicationLocalFixedCapacityBacking(capacityArtifactRoot, eventImplementation.id, 'darwin-apfs-sparseimage-1gi') } : {}),
  }]) : externalEventLog;
  const hatchet = plan.implementations.find(value => value.identity.provider.export === 'WorkflowEngine.hatchet');
  const hatchetImages = { postgresImage: `postgres@sha256:${'f'.repeat(64)}`, liteImage: localHatchetLiteImage };
  const hatchetAllocations = hatchet ? [{ implementationId: hatchet.id,
    configurationDigest: hatchet.identity.configurationDigest, context: 'inert-daemon', ...hatchetImages,
    networkName: 'inert-workflow-network', databaseAlias: 'hatchet-db', databaseVolumeName: 'inert-workflow-data',
    databaseContainerName: 'inert-workflow-db', liteContainerName: 'inert-workflow-lite',
    databasePort: 24439, apiPort: 24440, grpcPort: 24441, artifactDirectory: options.hatchetArtifactDirectory ?? '/private/inert/hatchet-artifacts',
    artifactUid: process.getuid?.() ?? 501, artifactGid: process.getgid?.() ?? 20, tokenLifetimeSeconds: 90 * 24 * 60 * 60,
    operationalDatabase: { maxConnections: 400, poolMaxConnections: 50, queueMaxConnections: 50, ddlMaxConnections: 5 },
  }] : [];
  const transform = options.transformContribution;
  const transformed = (family: 'events' | 'objects', contributor: ApplicationImplementationPhysicalContributor): ApplicationImplementationPhysicalContributor =>
    transform ? { ...contributor, contribute(implementation, dependencies) {
      return transform(family, contributor.contribute(implementation, dependencies));
    } } : contributor;
  const requirements = compileApplicationImplementationExecutionRequirements(plan, [applicationLocalPostgresContributor(plan.implementations.filter(value => value.identity.provider.export === 'Database.postgres.local').map(value => ({
    implementationId: value.id, configurationDigest: value.identity.configurationDigest,
    resources: value.id === implementation.id ? resources : { ...resources, implementationId: value.id,
      containerName: 'inert-secondary-db', volumeName: 'inert-secondary-data', port: 24349,
      credentialFile: '/private/inert/secondary-administrator-password', runtimeBootstrap: {
        credentialFile: '/private/inert/secondary-runtime-password', scriptFile: '/private/inert/secondary-runtime-bootstrap.sh' } },
    // typecast: generated is the closed credential-source discriminator in this neutral fixture.
    administratorCredential: { source: 'generated' as const }, runtimeCredential: { source: 'generated' as const }, configuration: [],
  }))), transformed('events', eventContributor), ...(hatchet ? [applicationLocalHatchetContributor(hatchetAllocations, hatchetImages)] : []), ...(options.managedObjects ? [transformed('objects', applicationLocalObjectStorageContributor(plan.implementations.filter(value => value.identity.provider.export === 'ObjectStorage.s3').map(value => ({
    implementationId: value.id, configurationDigest: value.identity.configurationDigest, context: 'inert-daemon', image: localSeaweedFsImage,
    containerName: 'inert-objects', volumeName: 'inert-objects-data', port: 28333, artifactDirectory: options.objectArtifactDirectory ?? '/private/inert/objects',
    ...(options.objectStorageSize ? { fixedCapacityBacking: applicationLocalFixedCapacityBacking(capacityArtifactRoot, value.id, 'darwin-apfs-sparseimage-1gi') } : {}),
  }))))] : [])]);
  const artifact: ApplicationRuntimeArtifact = { nodeId: gateway.id, name: 'items', role: 'reactive', source, digest,
    executionNodeIds: [gateway.id, ...(options.managedObjects ? graph.nodes.filter(node => node.kind === 'objectStore').map(node => node.id) : [])], databaseConsumerNodeIds: [...graph.nodes.filter(node => node.kind === 'query').map(node => node.id),
      ...(options.runtimeSecretReader ? plan.implementations.filter(value => value.privateRuntime?.implementation === options.externalIdentityRuntime?.implementation)
        .map(value => applicationPrivatePostgresConnectionIdentity(value.id, applicationRuntimeSecretConnectionAlias('inert-signing-key')).consumerNodeId) : []),
      ...(options.runtimeSecretWriter ? ['runtime-secret.inert-signing-key'] : [])], readiness: { path: '/ready', port: 8080 },
    frameworkCredentials: [{ kind: 'cursor', environmentName: 'ARCHIMANCY_CURSOR_SECRET' },
      ...(options.runtimeSecretWriter ? [
        { kind: 'runtime-secret-custodian' as const, environmentName: 'ARCHIMANCY_RUNTIME_SECRET_INERT_SIGNING_KEY_CUSTODIAN_KEY' },
        { kind: 'runtime-secret-writer' as const, environmentName: 'ARCHIMANCY_RUNTIME_SECRET_INERT_SIGNING_KEY_WRITER_KEY' }] : [])] };
  return { graph, authoredGraph: authored, plan, ...(hatchet ? { hatchetAllocations, hatchetImages } : {}), requirements: requirements.artifact, requirementsDigest: requirements.digest,
    artifact, artifacts: [artifact], executable: process.execPath, cwd: '/private/inert',
    ports: [{ artifactId: applicationRuntimeArtifactId(artifact), port: 24340 }] };
}
