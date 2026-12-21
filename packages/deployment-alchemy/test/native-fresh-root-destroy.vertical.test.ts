import { createLocalNativeRecoveryAttempt } from '../../server/src/local-native-recovery-attempt.js';
// typecast-file-boundary: Inert Docker has only the maintained provider's used
// leaves; exact typed props and real Alchemy/SQLite state are exercised below.
import { type ApplicationAlchemyBorrowedOperationalLease, acquireApplicationAlchemyOperationalLease } from '../src/operational-lease.js';
import { localApplicationBuildStage, reconcileLocalApplicationBuild } from '../src/local-application-build.js';
import { openApiLocalNativeOperationController } from '../../server/src/local-native-operation-api.js';
import type { createApiLocalNativeOperationAuthority } from '../../server/src/local-native-compiler-issuer.js';
import { runApiLocalApplicationFreshCapability } from '../../server/src/local-native-execution-dispatch.js';
import { validateApplicationLocalCompletedTeardownRecord } from '../src/local-application-stop-custody.js';
import { createHash } from 'node:crypto';
import { createServer } from 'node:net';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { emitGeneratedApplicationMigrations } from '../../compiler/src/application-migrations/index.js';
import { applicationPostgresMigrationArtifactRequirement } from '../../compiler/src/application-migrations/artifact.js';
import { mkdir } from 'node:fs/promises';
import type { ApplicationArtifactRequirement } from '../../deployment-compiler/src/types.js';
import { writeFile, readFile } from 'node:fs/promises';
import { applicationRuntimeArtifactId, applicationLocalRuntimeListenerPorts } from '@archimancy/deployment-contract';
import { createLocalNativeOperationAuthority, type LocalNativeSelectionIdentity, type LocalNativeOperationClaim } from '../../server/src/local-native-operation-authority.js';
import { openLocalNativeAtomicOperationStore } from '../../server/src/local-native-atomic-operation-store.js';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { TimeoutError } from '@nats-io/transport-node';
import { JetStreamApiError, JetStreamApiCodes, type StreamConfig, type StreamInfo } from '@nats-io/jetstream';
import * as LocalProvider from 'alchemy/Local/LocalProvider';
import { Docker } from 'alchemy/Docker/Docker';
import { encodeState } from 'alchemy/State/StateEncoding';
import type { CreatedResourceState } from 'alchemy/State/ResourceState';
import * as Effect from 'effect/Effect';
import { PlatformError, SystemError } from 'effect/PlatformError';
import { ExitCode } from 'effect/unstable/process/ChildProcessSpawner';
import { expect, it, vi } from 'vitest';
import { sourceProvenance, type ApplicationSourceProvenance } from '@archimancy/core';
import { digestApplicationDeploymentValue, localSeaweedFsImage, localNatsJetStreamImage,
  localHatchetLiteImage, localHatchetPostgresImage, type ApplicationLocalHatchetAllocation } from '@archimancy/deployment-contract';
import { compileLocalRuntimeWorkloadContributions } from '../../deployment-compiler/src/local-runtime-workload-contributions.js';
import { issueSelectedApplicationImplementationExecution } from '../../deployment-compiler/src/selected-implementation-execution.js';
import { applicationLocalHatchetContributor, applicationLocalJetStreamContributor,
  applicationLocalObjectStorageContributor, compileApplicationImplementationExecutionRequirements } from '../../deployment-compiler/src/implementation-contributions.js';
import { createApplicationAssemblyProfileCatalog } from '../../archimancy/src/application-assembly-profiles.js';
import { app, applicationGraphFor, Database, EventLog, ObjectStorage, TransactionalDatabase, WorkflowEngine } from '../../archimancy/src/index.js';
import { completeSyntheticLocalHatchetBootstrap } from './fixtures/local-hatchet-private-artifacts.js';
import { applicationLocalHatchetResourceProps } from '../src/local-hatchet-resources.js';
import { readApplicationLocalHatchetArtifacts } from '../src/local-hatchet-artifacts.js';
import { applicationDeploymentGraphForImplementationPlan } from '../../deployment-compiler/src/implementation-plan-graph.js';
import { applicationLocalPostgresContributor } from '../src/local-postgres-contributor.js';
import { type ApplicationLocalAlchemyApplicationRuntime, withApplicationLocalPostgresAlchemyApplication } from '../src/local-postgres-fenced-execution.js';
import { applicationAlchemyOperationalIdentity } from '../src/operational-identity.js';
import { openApplicationAtomicLeaseStore, type ApplicationAtomicLeaseClaim } from '../src/atomic-lease-store.js';

type Inspect = Docker.Container & { State: Docker.Container['State'] & { Running: boolean };
  HostConfig: Docker.Container['HostConfig'] & { NetworkMode: string }; Mounts?: { Type: string; Name: string }[] };
type Store = Awaited<ReturnType<typeof openApplicationAtomicLeaseStore>>;
const seams = vi.hoisted(() => ({ service: undefined as Docker['Service'] | undefined,
  inertMigration: false, migrationCalls: 0, migrationModes: [] as boolean[], migrationSources: [] as string[][],
  privilegedSetups: [] as { readonly containerId: string; readonly versioned: boolean }[],
  workloadGrants: [] as { readonly containerId: string }[],
  workloadRoleChecks: [] as string[],
  observeBucket: undefined as (() => void) | undefined,
  streamManager: undefined as { streams: object } | undefined,
  observeHatchet: undefined as ((reopen: boolean) => void) | undefined,
  containerRemoved: undefined as (() => Promise<void>) | undefined,
  ready: vi.fn(), artifactFailure: undefined as Error | undefined,
  command: undefined as ((context: string, args: readonly string[]) => Promise<string>) | undefined,
  admission: undefined as ((store: Store, claim: ApplicationAtomicLeaseClaim) => Promise<void>) | undefined,
  active: undefined as { store: Store; claim: ApplicationAtomicLeaseClaim } | undefined,
  apiWorkloads: undefined as object | undefined,
  selectionChanged: false,
  authorityFactory: undefined as ((store: Parameters<typeof createApiLocalNativeOperationAuthority>[0]) => ReturnType<typeof createApiLocalNativeOperationAuthority>) | undefined,
  releaseFailure: undefined as Error | undefined,
  releaseArmed: false,
  custodyProbeSource: undefined as string | undefined,
  custodyIntentCommitted: false,
  failPostIntentCurrentness: false, postIntentCurrentnessChecks: 0,
  spawnIntentVerified: false,
  holdActualClose: false,
  heldActualClose: undefined as (() => void) | undefined,
  heldActualPid: undefined as number | undefined,
  readHook: undefined as ((store: Store, identity: Parameters<Store['readRecord']>[0], key: string) => Promise<void>) | undefined }));
vi.mock('node:child_process', async importOriginal => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  const spawn = (...args: Parameters<typeof actual.spawn>) => {
    const target = seams.custodyProbeSource;
    if (!target || !Array.isArray(args[1]) || !args[1].includes(target)) return actual.spawn(...args);
    seams.spawnIntentVerified = seams.custodyIntentCommitted;
    if (!seams.custodyIntentCommitted) throw new Error('NEUTRAL_SPAWN_WITHOUT_DURABLE_INTENT');
    seams.custodyProbeSource = undefined;
    const child = actual.spawn(...args);
    if (seams.holdActualClose) {
      const emit = child.emit;
      child.emit = (event: string | symbol, ...eventArgs: unknown[]): boolean => {
        if (event === 'close' && seams.holdActualClose) {
          seams.holdActualClose = false;
          seams.heldActualPid = child.pid;
          seams.heldActualClose = () => { seams.heldActualClose = undefined; Reflect.apply(emit, child, [event, ...eventArgs]); };
          return true;
        }
        return Reflect.apply(emit, child, [event, ...eventArgs]);
      };
    }
    return child;
  };
  return { ...actual, spawn };
});
// Only compiler-issuer branding is inert; the genuine lowerer brand and all dispatcher/provider validation remain.
vi.mock('../../server/src/local-native-compiler-issuer.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../../server/src/local-native-compiler-issuer.js')>();
  return { ...actual, isApiCompilerIssuedLocalWorkloads: (value: object) => value === seams.apiWorkloads || actual.isApiCompilerIssuedLocalWorkloads(value),
    createApiLocalNativeOperationAuthority: (...args: Parameters<typeof actual.createApiLocalNativeOperationAuthority>) =>
      seams.authorityFactory ? seams.authorityFactory(args[0]) : actual.createApiLocalNativeOperationAuthority(...args) };
});
vi.mock('alchemy/Docker/Docker', async importOriginal => {
  const actual = await importOriginal<typeof import('alchemy/Docker/Docker')>();
  // static-import-exception: These factories execute before ordinary imports.
  const layer = await import('effect/Layer');
  // static-import-exception: The inert service is selected when its real layer is built.
  const effect = await import('effect/Effect');
  return { ...actual, DockerLive: layer.effect(actual.Docker, effect.sync(() => {
    if (!seams.service) throw new Error('Missing inert Docker service'); return seams.service;
  })) };
});
vi.mock('alchemy/AlchemyContext', async importOriginal => {
  const actual = await importOriginal<typeof import('alchemy/AlchemyContext')>();
  // static-import-exception: Context facade only; real providers/state/root are retained.
  const layer = await import('effect/Layer');
  return { ...actual, AlchemyContextLive: layer.succeed(actual.AlchemyContext,
    { dotAlchemy: 'inert-fresh-root', dev: false, adopt: false }) };
});
// Keep the real physical authority checks; only their CLI transport is inert in dispatcher mode.
vi.mock('../src/local-postgres-docker-authority.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/local-postgres-docker-authority.js')>();
  const read: typeof actual.applicationLocalPostgresDockerObservationCommand = async (context, args) => {
    if (!seams.command) throw new Error('Missing inert physical transport'); return seams.command(context, args);
  };
  return { ...actual, applicationLocalPostgresDockerObservationCommand: read,
    observeApplicationLocalPostgresDockerAuthorities: (resources: Parameters<typeof actual.observeApplicationLocalPostgresDockerAuthorities>[0],
      retained: Parameters<typeof actual.observeApplicationLocalPostgresDockerAuthorities>[1], command?: typeof read) =>
      actual.observeApplicationLocalPostgresDockerAuthorities(resources, retained, command ?? read),
    observeApplicationLocalPostgresDockerReconciliationAuthorities: (resources: Parameters<typeof actual.observeApplicationLocalPostgresDockerReconciliationAuthorities>[0],
      retained: Parameters<typeof actual.observeApplicationLocalPostgresDockerReconciliationAuthorities>[1], command?: typeof read) =>
      actual.observeApplicationLocalPostgresDockerReconciliationAuthorities(resources, retained, command ?? read) };
});
vi.mock('../src/postgres-retained-migration-executor.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/postgres-retained-migration-executor.js')>();
  const reconcile: typeof actual.reconcileApplicationLocalPostgresMigrationDeployment = (...args) => {
    if (!seams.inertMigration) return actual.reconcileApplicationLocalPostgresMigrationDeployment(...args);
    seams.migrationCalls += 1;
    seams.migrationModes.push(args[0].reopened === true);
    const migration = args[0].artifact.spec.postgresMigration;
    seams.migrationSources.push(migration && typeof migration === 'object' && 'sources' in migration && Array.isArray(migration.sources)
      ? migration.sources.map(source => String(Reflect.get(source, 'key'))) : []);
    return Promise.resolve({ artifactId: args[0].artifact.id, executed: 'none', ready: true });
  };
  return { ...actual, reconcileApplicationLocalPostgresMigrationDeployment: reconcile };
});
// The privileged setup's psql runs inside the real container; record the
// script it would send instead of exec-ing into the inert one.
vi.mock('../src/postgres-retained-migration-psql.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/postgres-retained-migration-psql.js')>();
  return { ...actual, executeApplicationLocalPostgresPrivilegedSetupPsql: async (sql: string, _context: string, containerId: string) => {
    if (sql.includes('archimancy.postgres-workload-grants')) seams.workloadGrants.push({ containerId });
    else seams.privilegedSetups.push({ containerId, versioned: sql.includes('archimancy_privileged_setup') });
  } };
});
vi.mock('../src/local-postgres-network.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/local-postgres-network.js')>();
  return { ...actual, ensureApplicationLocalPostgresNetwork: (input: Parameters<typeof actual.ensureApplicationLocalPostgresNetwork>[0],
    _command: unknown, current: () => Promise<void>) => actual.ensureApplicationLocalPostgresNetwork(input,
      args => { if (!seams.command) throw new Error('Missing inert CLI'); return seams.command(input.context, args); }, current) };
});
vi.mock('../src/local-postgres-connection.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/local-postgres-connection.js')>();
  const observe: typeof actual.observeApplicationLocalPostgresRestrictedRuntime = async (input, authorityLost) => {
    await seams.ready(input, authorityLost);
    authorityLost?.throwIfAborted();
    const connection = await actual.applicationLocalPostgresRuntimeConnection(input);
    authorityLost?.throwIfAborted();
    return actual.applicationLocalPostgresRuntimeBindingCapability({ ...input, ...connection });
  };
  return { ...actual, observeApplicationLocalPostgresRestrictedRuntime: observe,
    assertApplicationLocalPostgresWorkloadRole: async (_url: string, role: string) => { seams.workloadRoleChecks.push(role); } };
});
vi.mock('@distilled.cloud/aws/s3', async importOriginal => ({
  ...await importOriginal<typeof import('@distilled.cloud/aws/s3')>(),
  headBucket: () => Effect.sync(() => {
    if (!seams.observeBucket) throw new Error('Unexpected inert bucket request');
    seams.observeBucket();
  }),
}));
vi.mock('@nats-io/transport-node', async importOriginal => ({
  ...await importOriginal<typeof import('@nats-io/transport-node')>(),
  connect: async () => {
    if (!seams.streamManager) throw new Error('Unexpected inert stream connection');
    return { close: async () => {} };
  },
}));
vi.mock('@nats-io/jetstream', async importOriginal => ({
  ...await importOriginal<typeof import('@nats-io/jetstream')>(),
  jetstreamManager: async () => {
    if (!seams.streamManager) throw new Error('Unexpected inert stream operation');
    return seams.streamManager;
  },
}));
vi.mock('../src/local-hatchet-readiness.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/local-hatchet-readiness.js')>();
  return {
    ...actual,
    applicationLocalHatchetDatabaseReadinessProvider: () => LocalProvider.make(actual.ApplicationLocalHatchetDatabaseReadiness, import.meta.url,
      Effect.succeed({ start: ({ news }) => Effect.succeed({ ready: news.containerId }) })),
    applicationLocalHatchetReadinessProvider: (current: () => Promise<void>,
      capture: Parameters<typeof actual.applicationLocalHatchetReadinessProvider>[1]) => LocalProvider.make(actual.ApplicationLocalHatchetReadiness, import.meta.url,
      Effect.succeed({ start: ({ news }) => Effect.promise(async () => {
        const credential = await readApplicationLocalHatchetArtifacts(news, current);
        await capture?.(news, credential);
        return { ready: news.containerId };
      }) })),
  };
});
vi.mock('../src/local-hatchet-physical-readiness.js', async importOriginal => ({
  ...await importOriginal<typeof import('../src/local-hatchet-physical-readiness.js')>(),
  assertLocalHatchetPhysicalReady: async (input: { reopen?: boolean }) => { seams.observeHatchet?.(input.reopen === true); },
}));
vi.mock('../src/local-postgres-artifacts.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/local-postgres-artifacts.js')>();
  return { ...actual, async createApplicationLocalPostgresArtifacts(...args: Parameters<typeof actual.createApplicationLocalPostgresArtifacts>) {
    if (seams.artifactFailure) throw seams.artifactFailure;
    return actual.createApplicationLocalPostgresArtifacts(...args);
  } };
});
vi.mock('../src/atomic-lease-store.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/atomic-lease-store.js')>();
  return { ...actual, async openApplicationAtomicLeaseStore(root: string) {
    const store = await actual.openApplicationAtomicLeaseStore(root);
    return { ...store, async isCurrent(...args: Parameters<Store['isCurrent']>) {
      if (seams.failPostIntentCurrentness && seams.custodyIntentCommitted && ++seams.postIntentCurrentnessChecks === 2) return false;
      return store.isCurrent(...args);
    }, async release(claim: ApplicationAtomicLeaseClaim) {
      const result = await store.release(claim);
      if (seams.releaseFailure && seams.releaseArmed) throw seams.releaseFailure;
      return result;
    }, async readRecord(identity: Parameters<Store['readRecord']>[0], key: string) {
      await seams.readHook?.(store, identity, key); return store.readRecord(identity, key);
    }, async commitRecord(claim: ApplicationAtomicLeaseClaim, input: Parameters<Store['commitRecord']>[1]) {
      seams.active = { store, claim };
      const revision = await store.commitRecord(claim, input);
      if (revision !== undefined && input.key.startsWith('native-application/initial-process-custody-v1/')
        && input.value && typeof input.value === 'object' && Reflect.get(input.value, 'state') === 'intent') seams.custodyIntentCommitted = true;
      if (revision !== undefined && input.key === 'native-postgres/execution-v1'
        && input.value && typeof input.value === 'object' && Reflect.get(input.value, 'phase') === 'admitted') {
        seams.releaseArmed = true;
        await seams.admission?.(store, claim);
      }
      return revision;
    } };
  } };
});
const output = (stdout = '') => ({ stdout, stderr: '', exitCode: ExitCode(0) });
const missing = () => new PlatformError(new SystemError({ _tag: 'NotFound', module: 'Docker', method: 'inspect' }));
async function fixture(withNativeMigrations = false, withObjects = false, withAdditionalProviders = false) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-real-fresh-root-')));
  seams.inertMigration = withNativeMigrations; seams.migrationCalls = 0;
  seams.migrationModes = []; seams.migrationSources = []; seams.privilegedSetups = []; seams.workloadGrants = []; seams.workloadRoleChecks = [];
  seams.custodyProbeSource = undefined; seams.custodyIntentCommitted = false; seams.spawnIntentVerified = false;
  seams.failPostIntentCurrentness = false; seams.postIntentCurrentnessChecks = 0;
  seams.holdActualClose = false; seams.heldActualClose = undefined; seams.heldActualPid = undefined;
  const image = `registry.invalid/postgres@sha256:${'a'.repeat(64)}`;
  const application = app('neutral-real-fresh-root');
  const database = Database.postgres.local({ context: 'inert-daemon', image });
  const binding = application.provide(TransactionalDatabase, database);
  const objectStorage = withObjects ? ObjectStorage.s3({
    bucket: 'neutral-evidence', region: 'us-east-1', forcePathStyle: true,
    ownership: 'direct-provisioned', retention: 'retain',
    credentialsSecret: { apiVersion: 'v1', kind: 'Secret', name: 'neutral-storage', namespace: 'neutral-system' },
    provisioning: { kind: 'local-s3', enabled: true },
  }) : undefined;
  if (objectStorage) application.provide(ObjectStorage, objectStorage);
  if (withNativeMigrations) {
    const directory = join(root, 'migrations'); await mkdir(join(directory, 'meta'), { recursive: true });
    await writeFile(join(directory, '0000_records.sql'), 'CREATE TABLE records (id text PRIMARY KEY);');
    await writeFile(join(directory, '0001_parents.sql'), 'CREATE TABLE parents (id text PRIMARY KEY);');
    await writeFile(join(directory, 'meta/_journal.json'), JSON.stringify({ version: '7', dialect: 'postgresql', entries: [
      { idx: 0, version: '7', when: 1700000000000, tag: '0000_records', breakpoints: true },
    ] }));
    const records = pgTable('records', { id: text('id').primaryKey() });
    const native = application.database.bind('primary', { provider: binding, schema: { records }, migrations: { path: directory } });
    application.model(records, { name: 'Record', database: native });
  }
  const events = withAdditionalProviders ? EventLog.jetStream({ stream: 'NEUTRAL_EVENTS', subjectPrefix: 'neutral.events', streamRetentionPolicy: 'retain' })
    : withNativeMigrations ? EventLog.jetStream({ provision: false, name: 'neutral-migration-events', namespace: 'neutral-system' }) : undefined;
  if (events) application.provide(EventLog, events);
  const engine = withAdditionalProviders ? WorkflowEngine.hatchet({ name: 'neutral-workflows', namespace: 'neutral-system', mode: 'stack',
    provision: true, database: { database: 'neutral_workflows' }, worker: { replicas: 1, taskSlots: 8, durableSlots: 8, scaling: { mode: 'fixed' } } }) : undefined;
  if (engine) application.provide(WorkflowEngine, engine);
  // The same providers under a profile declared elsewhere in the program: an edited program's selected plan.
  const profilePlan = (provenance?: ApplicationSourceProvenance) => createApplicationAssemblyProfileCatalog('neutral-real-fresh-root').profile('local', profile =>
    {
      profile.provide(TransactionalDatabase, database);
      if (objectStorage) profile.provide(ObjectStorage, objectStorage);
      if (withAdditionalProviders && events) profile.provide(EventLog, events);
      if (engine) profile.provide(WorkflowEngine, engine);
    }, provenance ? { provenance } : {}).plan();
  const plan = profilePlan();
  const implementation = plan.implementations.find(value => value.identity.provider.export === 'Database.postgres.local'); if (!implementation) throw new Error('Missing genuine implementation');
  const directory = join(root, 'private');
  const resource = { implementationId: implementation.id, context: 'inert-daemon', image,
    containerName: 'inert-workload-db', volumeName: 'inert-workload-data', port: 24339,
    credentialFile: join(directory, 'administrator-password'), runtimeBootstrap: {
      credentialFile: join(directory, 'runtime-password'), scriptFile: join(directory, 'runtime-bootstrap.sh') } };
  const storageImplementation = plan.implementations.find(value => value.identity.provider.export === 'ObjectStorage.s3');
  const storage = storageImplementation && { implementationId: storageImplementation.id, configurationDigest: storageImplementation.identity.configurationDigest,
    context: 'inert-daemon', image: localSeaweedFsImage, containerName: 'inert-evidence', volumeName: 'inert-evidence-data',
    port: 28333, artifactDirectory: join(root, 'evidence-credentials') };
  const eventImplementation = plan.implementations.find(value => value.identity.provider.export === 'EventLog.jetStream' && value.lifecycle === 'application');
  const jetStream = eventImplementation && { implementationId: eventImplementation.id, configurationDigest: eventImplementation.identity.configurationDigest,
    context: resource.context, image: localNatsJetStreamImage, containerName: 'inert-events', volumeName: 'inert-events-data', port: 24222 };
  const engineImplementation = plan.implementations.find(value => value.identity.provider.export === 'WorkflowEngine.hatchet');
  const images = { postgresImage: localHatchetPostgresImage, liteImage: localHatchetLiteImage };
  const hatchet: ApplicationLocalHatchetAllocation | undefined = engineImplementation && {
    implementationId: engineImplementation.id, configurationDigest: engineImplementation.identity.configurationDigest, ...images,
    context: resource.context, networkName: 'inert-workflows-network', databaseAlias: 'hatchet-db',
    databaseVolumeName: 'inert-workflows-data', databaseContainerName: 'inert-workflows-db', liteContainerName: 'inert-workflows-engine',
    databasePort: 24490, apiPort: 24491, grpcPort: 24492, artifactDirectory: join(root, 'workflow-credentials'),
    artifactUid: process.getuid?.() ?? 0, artifactGid: process.getgid?.() ?? 0, tokenLifetimeSeconds: 3600,
    operationalDatabase: { maxConnections: 500, poolMaxConnections: 50, queueMaxConnections: 50, ddlMaxConnections: 5 },
  };
  const contributors = [applicationLocalPostgresContributor([
    { implementationId: implementation.id, configurationDigest: implementation.identity.configurationDigest, resources: resource, configuration: [],
      administratorCredential: { source: 'generated' }, runtimeCredential: { source: 'generated' } },
  ]), ...(storage ? [applicationLocalObjectStorageContributor([storage])] : []),
  ...(jetStream ? [applicationLocalJetStreamContributor([jetStream])] : []),
  ...(hatchet ? [applicationLocalHatchetContributor([hatchet], images)] : [])];
  const authored = applicationGraphFor(application); if (!authored) throw new Error('Missing genuine authored graph');
  // One selected program revision over the providers above: its requirements, graph and selection authority.
  const programRevision = (revisionPlan: typeof plan) => {
    const issued = compileApplicationImplementationExecutionRequirements(revisionPlan, contributors);
    const graph = applicationDeploymentGraphForImplementationPlan(authored, revisionPlan);
    const selected = revisionPlan.bindings.map(binding => {
      const node = graph.nodes.find(node => node.kind === 'provider' && node.config?.assemblyBinding
        && typeof node.config.assemblyBinding === 'object' && Reflect.get(node.config.assemblyBinding, 'bindingId') === binding.id);
      if (!node) throw new Error('Missing genuine graph binding');
      return { graphNodeId: node.id, bindingId: binding.id, implementationId: binding.implementation,
        configurationDigest: revisionPlan.implementations.find(value => value.id === binding.implementation)?.identity.configurationDigest ?? implementation.identity.configurationDigest };
    });
    const selectionAuthority = issueSelectedApplicationImplementationExecution({ graph, profile: revisionPlan.profile.id,
      selectedPlan: revisionPlan, requirements: issued.artifact, requirementsDigest: issued.digest, selected });
    const contributions = issued.artifact.contributions.filter(value => value.implementation.identity.provider.export === 'Database.postgres.local')
      .map(entry => ({ implementationId: entry.implementation.id, contribution: entry.contribution }));
    return { plan: revisionPlan, issued, graph, selected, selectionAuthority, contributions };
  };
  const firstRevision = programRevision(plan);
  const { issued, graph, selected, selectionAuthority } = firstRevision;
  const hatchetContribution = issued.artifact.contributions.find(value => value.implementation.id === hatchet?.implementationId);
  const hatchetArtifacts = hatchet && hatchetContribution && engineImplementation
    ? applicationLocalHatchetResourceProps(hatchetContribution.contribution, engineImplementation, hatchet, images).artifacts : undefined;
  const emitMigrations = async (generation: string, revision = firstRevision): Promise<readonly ApplicationArtifactRequirement[]> => {
    if (!withNativeMigrations) return [];
    const { graph, plan } = revision;
    const generated = await emitGeneratedApplicationMigrations({ graph, implementationPlan: plan,
      entrypoint: join(root, 'application.ts'), outDir: join(root, generation) });
    return generated.map(value => {
      if (!value.postgresMigration || !value.postgresMigrationDigest || !value.drizzleMigrationsPath
        || !value.retainedAdoptionPath || !value.retainedAdoptionSqlDigest || !value.retainedSupplemental) throw new Error('Missing genuine v6 emission');
      return applicationPostgresMigrationArtifactRequirement({ id: 'neutral-migration.records', name: value.name, graph, plan,
        entry: { source: value.sourcePath, sqlDigest: value.sqlDigest, digest: value.digest,
          databaseProviderId: value.databaseProviderId, postgresMigration: value.postgresMigration,
          postgresMigrationDigest: value.postgresMigrationDigest, drizzleMigrationsPath: value.drizzleMigrationsPath,
          retainedAdoption: { source: value.retainedAdoptionPath, sqlDigest: value.retainedAdoptionSqlDigest },
          retainedSupplemental: value.retainedSupplemental.map(source => ({ key: source.key, source: source.sourcePath, sqlDigest: source.sqlDigest })) } });
    });
  };
  const compileMigrations = async (generation: string) => compileLocalRuntimeWorkloadContributions({ graph, plan, requirements: issued.artifact,
    requirementsDigest: issued.digest, artifacts: [], executable: process.execPath, cwd: root, ports: [], migrations: await emitMigrations(generation) });
  const workloads = await compileMigrations('migration-one');
  const native = issued.artifact.contributions.filter(value => value.implementation.identity.provider.export === 'Database.postgres.local'); const resources = [resource];
  let container: Inspect | undefined;
  // Engine-restart simulation: this many next starts leave the container exited (the engine is still coming back).
  let startsLeftExited = 0;
  let objectContainer: Inspect | undefined;
  const otherContainers = new Map<string, Inspect>();
  type NeutralNetwork = Docker.Network & { readonly Options: Record<string, string> };
  let workflowNetwork: NeutralNetwork | undefined;
  let eventStream: StreamInfo | undefined;
  let eventSequence = 0;
  const objectData = new Map<string, Map<string, Uint8Array>>();
  let firstContainer: Inspect | undefined;
  const volumes = new Map<string, Docker.Volume>();
  const databaseData = new Map<string, Map<string, string>>();
  const effects: string[] = [];
  const alive = () => [...[container, objectContainer].filter((value): value is Inspect => value !== undefined), ...otherContainers.values()];
  const currentContainer = (id: string) => {
    const live = alive().find(value => value.Id === id || value.Name === `/${id}`);
    if (!live) throw missing();
    return live;
  };
  const inspect = (id: string) => structuredClone(currentContainer(id));
  seams.streamManager = jetStream ? { streams: {
    async info() {
      if (!eventStream) throw new JetStreamApiError({ code: 404, err_code: JetStreamApiCodes.StreamNotFound, description: 'Missing neutral stream' });
      return eventStream;
    },
    async add(config: StreamConfig) {
      effects.push('stream-create');
      eventSequence = 0;
      // typecast: the real stream provider reads only config and created.
      eventStream = { config, created: '2026-11-16T00:00:00Z' } as StreamInfo;
      return eventStream;
    },
    async delete() { effects.push('stream-delete'); eventStream = undefined; eventSequence = 0; return true; },
  } } : undefined;
  seams.observeHatchet = hatchet ? reopen => {
    const db = otherContainers.get(hatchet.databaseContainerName);
    const worker = otherContainers.get(hatchet.liteContainerName);
    expect(db?.State.Running).toBe(true);
    expect(worker?.State.Running).toBe(true);
    if (reopen) {
      expect(db?.Config.Cmd?.[2]).toContain('test -s "$PGDATA/PG_VERSION"');
      expect(worker?.Config.Cmd?.at(-1)).toBe('--reopen');
    }
  } : undefined;
  seams.observeBucket = storage ? () => {
    if (!objectContainer?.State.Running || !objectData.has(storage.volumeName)) throw new Error('Missing retained bucket');
  } : undefined;
  const service = {
    container: {
      create: (options: Parameters<Docker['Service']['container']['create']>[0]) => Effect.sync(() => {
        if (storage && options.name === storage.containerName) {
          effects.push('object-create');
          const id = createHash('sha256').update(`object-${effects.length}`).digest('hex');
          const initializers = (options.command ?? []).filter(value => value.startsWith('-bucket='));
          if (initializers.length) {
            effects.push('bucket-create');
            objectData.set(storage.volumeName, new Map());
          }
          objectContainer = { Id: id, Name: `/${options.name}`, Created: '2026-10-01T00:00:00Z',
            State: { Status: 'created', Running: false, Paused: false, Restarting: false, Dead: false, Error: '' },
            Config: { Image: options.image, User: '', Cmd: options.command, Entrypoint: ['/entrypoint.sh'], Labels: options.label },
            HostConfig: { NetworkMode: 'bridge', Privileged: false, PortBindings: { '8333/tcp': [{ HostIp: '127.0.0.1', HostPort: String(storage.port) }] } },
            NetworkSettings: { Networks: { bridge: { NetworkID: 'bridge-id', Aliases: null } },
              Ports: { '8333/tcp': [{ HostIp: '127.0.0.1', HostPort: String(storage.port) }] } },
            Mounts: (options.volume ?? []).map(binding => {
              const [host, destination, flag] = binding.split(':');
              return host === storage.volumeName ? { Type: 'volume', Name: host, Destination: destination, RW: flag !== 'ro' }
                : { Type: 'bind', Source: host, Destination: destination, RW: flag !== 'ro' };
            }),
          } as unknown as Inspect;
          return output(id);
        }
        const nats = jetStream && options.name === jetStream.containerName ? jetStream : undefined;
        const hatchetDatabase = hatchet && options.name === hatchet.databaseContainerName ? hatchet : undefined;
        const hatchetEngine = hatchet && options.name === hatchet.liteContainerName ? hatchet : undefined;
        if (nats || hatchetDatabase || hatchetEngine) {
          effects.push(`create:${options.name}`);
          const id = createHash('sha256').update(`${options.name}-${effects.length}`).digest('hex');
          const ports = nats ? { '4222/tcp': [{ HostIp: '127.0.0.1', HostPort: String(nats.port) }] }
            : hatchetDatabase ? { '5432/tcp': [{ HostIp: '127.0.0.1', HostPort: String(hatchetDatabase.databasePort) }] }
            : hatchetEngine ? { '8888/tcp': [{ HostIp: '127.0.0.1', HostPort: String(hatchetEngine.apiPort) }],
              '7070/tcp': [{ HostIp: '127.0.0.1', HostPort: String(hatchetEngine.grpcPort) }] } : {};
          const volumeName = nats?.volumeName ?? hatchetDatabase?.databaseVolumeName;
          const live = { Id: id, Name: `/${options.name}`, Created: '2026-10-01T00:00:00Z',
            State: { Status: 'created', Running: false, Paused: false, Restarting: false, Dead: false },
            Config: { Image: options.image, User: '', Cmd: options.command, Labels: options.label },
            HostConfig: { NetworkMode: nats ? 'bridge' : hatchet?.networkName, PortBindings: ports },
            NetworkSettings: { Networks: {}, Ports: ports },
            Mounts: (options.volume ?? []).map(binding => {
              const [host, destination, flag] = binding.split(':');
              return host === volumeName ? { Type: 'volume', Name: host, Destination: destination, RW: flag !== 'ro' }
                : { Type: 'bind', Source: host, Destination: destination, RW: flag !== 'ro' };
            }),
          } as unknown as Inspect;
          otherContainers.set(options.name, live);
          return output(id);
        }
        effects.push('create');
        container = { Id: (effects.filter(value => value === 'create').length === 1 ? 'c' : 'd').repeat(64), Name: '/' + options.name, Created: '2026-10-01T00:00:00Z',
          State: { Status: 'created', Running: false }, Config: { Image: options.image, Cmd: options.command ?? null,
            Env: Object.entries(options.env ?? {}).map(([name, value]) => `${name}=${value}`), Labels: options.label ?? {} },
          HostConfig: { NetworkMode: 'bridge', Binds: options.volume ?? null,
            RestartPolicy: { Name: options.restart, MaximumRetryCount: 0 }, AutoRemove: options.rm, PortBindings: { '5432/tcp': [{ HostIp: '127.0.0.1', HostPort: String(resource.port) }] } },
          NetworkSettings: { Networks: {}, Ports: { '5432/tcp': [{ HostIp: '127.0.0.1', HostPort: String(resource.port) }] } },
          Mounts: (options.volume ?? []).map(binding => {
            const [host, destination, flag] = binding.split(':');
            return host === resource.volumeName ? { Type: 'volume', Name: host, Destination: destination, RW: flag !== 'ro' }
              : { Type: 'bind', Source: host, Destination: destination, RW: flag !== 'ro' };
          }),
        } as unknown as Inspect;
        if (!firstContainer) firstContainer = structuredClone(container);
        return output(container.Id);
      }),
      inspect: (id: string) => Effect.suspend(() => { try { return Effect.succeed(inspect(id)); } catch { return Effect.fail(missing()); } }),
      start: (id: string) => Effect.promise(async () => {
        const live = currentContainer(id);
        if (startsLeftExited > 0) { startsLeftExited -= 1; effects.push('start-exited'); return output(); }
        effects.push('start');
        if (hatchet && hatchetArtifacts && live.Name === `/${hatchet.liteContainerName}` && live.Config.Cmd?.at(-1) !== '--reopen') {
          effects.push('hatchet-bootstrap');
          await completeSyntheticLocalHatchetBootstrap(hatchetArtifacts);
        }
        live.State = { ...live.State, Status: 'running', Running: true };
        return output();
      }),
      stop: (id: string) => Effect.sync(() => { const live = currentContainer(id); effects.push(`stop:${id}`); live.State = { ...live.State, Status: 'exited', Running: false }; return output(); }),
      remove: (id: string) => Effect.promise(async () => {
        const live = currentContainer(id); effects.push(`remove:${id}`);
        if (live === objectContainer) objectContainer = undefined;
        else if (live === container) { container = undefined; await seams.containerRemoved?.(); }
        else if (live.Name) otherContainers.delete(live.Name.slice(1));
        return output();
      }),
    },
    volume: {
      create: (options: Parameters<Docker['Service']['volume']['create']>[0]) => Effect.sync(() => {
        if (options.name === resource.volumeName || options.name === hatchet?.databaseVolumeName) databaseData.set(options.name, new Map());
        effects.push('volume-create'); volumes.set(options.name, { Name: options.name, Driver: 'local', Options: {},
          Labels: options.label ?? {}, CreatedAt: '2026-10-01T00:00:00Z', Mountpoint: '/inert/' + options.name, Scope: 'local' }); return output(options.name);
      }),
      inspect: (name: string) => Effect.suspend(() => { const value = volumes.get(name); return value ? Effect.succeed(structuredClone(value)) : Effect.fail(missing()); }),
      remove: () => Effect.sync(() => { effects.push('volume-remove'); throw new Error('Retained data removed'); }),
    },
    network: {
      create: (options: Parameters<Docker['Service']['network']['create']>[0]) => Effect.sync(() => {
        if (!hatchet || workflowNetwork || options.name !== hatchet.networkName) throw new Error('Unexpected inert network create');
        effects.push('network-create');
        const network: NeutralNetwork = { Name: options.name, Id: createHash('sha256').update(`network-${effects.length}`).digest('hex'),
          Driver: 'bridge', Scope: 'local', Created: '2026-10-01T00:00:00Z', EnableIPv6: false,
          Options: {}, Labels: options.label ?? {} };
        workflowNetwork = network;
        return output(network.Id);
      }),
      remove: () => Effect.sync(() => { workflowNetwork = undefined; return output(); }),
      disconnect: () => Effect.succeed(output()),
      inspect: (name: string) => Effect.suspend((): Effect.Effect<NeutralNetwork, PlatformError> => {
        if (name === 'bridge') return Effect.succeed({ Name: 'bridge', Id: 'bridge-id', Driver: 'bridge', Scope: 'local',
          Created: '2026-10-01T00:00:00Z', EnableIPv6: false, Options: { 'com.docker.network.bridge.default_bridge': 'true' }, Labels: {} });
        if (workflowNetwork && (name === workflowNetwork.Id || name === workflowNetwork.Name)) return Effect.succeed(workflowNetwork);
        return Effect.fail(missing());
      }),
      connect: (options: Parameters<Docker['Service']['network']['connect']>[0]) => Effect.sync(() => {
        const live = currentContainer(options.container);
        if (options.network === 'bridge') live.NetworkSettings.Networks = { bridge: { NetworkID: 'bridge-id', Aliases: null } };
        return output();
      }),
    },
  } as unknown as Docker['Service'];
  seams.service = service; seams.containerRemoved = undefined; seams.releaseArmed = false; seams.artifactFailure = undefined; seams.admission = undefined; seams.readHook = undefined; seams.active = undefined;
  const primary = new Error('INERT_SQL_READINESS_FAILURE');
  seams.ready.mockImplementation(async () => { throw primary; });
  const command = async (_context: string, args: readonly string[]) => {
    if (args[0] === 'info') return 'inert-daemon-id';
    if (args[0] === 'inspect') return args.includes('{{.Id}}') ? inspect(args.at(-1) ?? '').Id : JSON.stringify(inspect(args.at(-1) ?? ''));
    if (args[0] === 'port') return `127.0.0.1:${resource.port}`;
    if (args[0] === 'volume') return args[1] === 'inspect' ? JSON.stringify(volumes.get(args.at(-1) ?? '')) : [...volumes.keys()].join('\n');
    if (args[0] === 'network' && args[1] === 'ls') return workflowNetwork ? JSON.stringify({ ID: workflowNetwork.Id, Name: workflowNetwork.Name }) : '';
    if (args[0] === 'network' && args[1] === 'inspect' && workflowNetwork?.Id === args.at(-1)) return JSON.stringify(workflowNetwork);
    if (args[1] === 'inspect') return JSON.stringify(inspect(args.at(-1) ?? ''));
    if (args.includes('--filter')) {
      const filter = args[args.indexOf('--filter')+1] ?? '';
      if (filter.startsWith('volume=')) return alive().filter(live => live.Mounts?.some(mount => mount.Type === 'volume' && mount.Name === filter.slice(7))).map(live => live.Id).join('\n');
      if (filter === `publish=${storage?.port}`) return objectContainer?.Id ?? '';
      return container?.Id ?? '';
    }
    if (args.includes('{{json .}}')) return alive().map(live => JSON.stringify({ ID: live.Id, Names: live.Name?.slice(1) })).join('\n');
    return alive().map(live => live.Name?.slice(1)).join('\n');
  };
  seams.command = command;
  const input = { stateRoot: root, application: plan.application, deploymentName: 'development',
    selectionDigest: digestApplicationDeploymentValue(plan), selectedPlan: plan, selectionAuthority,
    requirements: issued.artifact, requirementsDigest: issued.digest, resources,
    contributions: native.map(entry => ({ implementationId: entry.implementation.id, contribution: entry.contribution })),
    artifactDirectories: resources.map(resource => ({ implementationId: resource.implementationId, directory: dirname(resource.credentialFile) })), dockerCommand: command };
  const identity = applicationAlchemyOperationalIdentity({ application: input.application, name: input.deploymentName });
  const read = async (key: string) => { const store = await openApplicationAtomicLeaseStore(join(root, 'operational-leases-v1')); try { return await store.readRecord(identity, key); } finally { store.close(); } };
  const custodyRows = async () => {
    const store = await openApplicationAtomicLeaseStore(join(root, 'operational-leases-v1'));
    try { return await Promise.all((await store.listRecordKeys(identity, 'native-application/initial-process-custody-v1/'))
      .map(key => store.readRecord(identity, key))); } finally { store.close(); }
  };
  const recoveryPairs: { before: number; after: number; healthUrl: string }[] = [];
  return { root, workloads, compileMigrations, primary, effects, resources, volumes, identity, read, custodyRows, recoveryPairs, container: () => container,
    async run() { return withApplicationLocalPostgresAlchemyApplication(input, workloads, async () => { throw new Error('Unexpected full application readiness'); }); },
    async runCompleted(afterApply: (runtime: ApplicationLocalAlchemyApplicationRuntime) => Promise<void> = async () => {}) {
      seams.ready.mockImplementation(async () => undefined);
      return withApplicationLocalPostgresAlchemyApplication(input, workloads, async runtime => {
        await runtime.apply(workloads);
        await afterApply(runtime);
      });
    },
    async apiStop(mode: 'ready' | 'never-ready' | 'forged' | 'dispatcher' | 'pid-mismatch' | 'cas-failure' | 'warm-recovery' | 'public-startup-failure' | 'public-no-spawn' | 'public-two-child-failure' | 'failed-after-ready' | 'public-warm-recovery' | 'public-recovery-fatal' | 'public-recovery-timeout' | 'public-reopen' | 'public-restart-not-ready' | 'public-engine-restart' = 'ready', variant = 'normal') {
      seams.ready.mockImplementation(async () => undefined);
      const generated = { source: 'generated' } as const;
      const reservation = createServer();
      await new Promise<void>(resolve => reservation.listen(0, '127.0.0.1', resolve));
      const address = reservation.address(); if (!address || typeof address === 'string') throw new Error('Missing neutral listener');
      const healthPort = address.port;
      await new Promise<void>((resolve, reject) => reservation.close(cause => cause ? reject(cause) : resolve()));
      const sourcePath = join(root, 'neutral-health.mjs');
      seams.custodyProbeSource = sourcePath;
      const recoveredFlag = join(root, 'neutral-recovered.flag');
      // A restarted child that finds the fault flag listens but never answers ready.
      const faultFlag = join(root, 'neutral-restart-fault.flag');
      const source = mode === 'public-restart-not-ready'
        ? `import http from 'node:http'; import { existsSync } from 'node:fs'; const faulted = existsSync(${JSON.stringify(faultFlag)}); const server = http.createServer((_req,res)=>{res.writeHead(faulted ? 503 : 200);res.end('ready');}); server.listen(Number(process.env.PORT),'127.0.0.1'); process.on('SIGTERM',()=>server.close(()=>process.exit(0)));`
        : `import http from 'node:http'; const server = http.createServer((_req,res)=>{res.writeHead(${mode === 'public-startup-failure' || mode === 'public-two-child-failure' ? 503 : 200});res.end('ready');}); server.listen(Number(process.env.PORT),'127.0.0.1'); process.on('SIGTERM',()=>server.close(()=>process.exit(0)));`;
      await writeFile(sourcePath, source);
      // Hand-authored neutral process artifact; actual compiler lowering issues the branded process contract.
      // Full application compiler/discovery is outside this real-root/state-machine fixture.
      const artifactNode = selected[0]?.graphNodeId; if (!artifactNode) throw new Error('Missing genuine execution node');
      const artifact = { nodeId: artifactNode, executionNodeIds: [artifactNode], databaseConsumerNodeIds: [], name: 'neutral-health', role: 'reactive' as const,
        source: sourcePath, digest: `sha256:${createHash('sha256').update(source).digest('hex')}` as const,
        readiness: { path: '/ready', port: healthPort } };
      const artifacts = [artifact] as import('@archimancy/deployment-contract').ApplicationRuntimeArtifact[];
      const ports = [{ artifactId: applicationRuntimeArtifactId(artifact), port: healthPort }];
      if (mode === 'public-two-child-failure' || mode === 'public-restart-not-ready') {
        const readyReservation = createServer();
        await new Promise<void>(resolve => readyReservation.listen(0, '127.0.0.1', resolve));
        const readyAddress = readyReservation.address(); if (!readyAddress || typeof readyAddress === 'string') throw new Error('Missing second neutral listener');
        const readyPort = readyAddress.port;
        await new Promise<void>((resolve, reject) => readyReservation.close(cause => cause ? reject(cause) : resolve()));
        const readyPath = join(root, 'neutral-ready-child.mjs');
        const readySource = `import http from 'node:http'; import { writeFileSync } from 'node:fs'; const server = http.createServer((_req,res)=>{writeFileSync(${JSON.stringify(join(root, 'neutral-ready-observed.json'))},JSON.stringify({pid:process.pid,status:200}));res.writeHead(200);res.end('ready');}); server.listen(Number(process.env.PORT),'127.0.0.1'); process.on('SIGTERM',()=>server.close(()=>process.exit(0)));`;
        await writeFile(readyPath, readySource);
        const readyArtifact = { ...artifact, role: 'job' as const, name: 'neutral-ready-child', source: readyPath,
          digest: `sha256:${createHash('sha256').update(readySource).digest('hex')}` as const, readiness: { path: '/ready', port: readyPort } };
        artifacts.unshift(readyArtifact); ports.unshift({ artifactId: applicationRuntimeArtifactId(readyArtifact), port: readyPort });
      }
      const apiMigrations = mode === 'public-reopen' && withNativeMigrations ? await emitMigrations('public-root-migrations') : [];
      // One issued program revision over the same providers: what the compiler issuer returns for it.
      const issueProgram = (revision: typeof firstRevision, programArtifacts: typeof artifacts, programPorts: typeof ports,
        migrations: typeof apiMigrations, databaseImage = image) => {
        const workloads = compileLocalRuntimeWorkloadContributions({ graph: revision.graph, plan: revision.plan, requirements: revision.issued.artifact,
          requirementsDigest: revision.issued.digest, artifacts: programArtifacts, executable: mode === 'public-no-spawn' ? join(root, 'absent-executable') : process.execPath, cwd: root,
          ports: programPorts, migrations });
        const planDigest = digestApplicationDeploymentValue(revision.plan);
        const processIds = workloads.processes.map(value => value.nodeId);
        const migrationIds = workloads.migrations.map(value => value.nodeId);
        const workloadDigest = digestApplicationDeploymentValue(workloads);
        const materialization = { apiVersion: 'archimancy.localNativeCompilerExecutionMaterialization/v1alpha1' as const,
          selectedPlanDigest: planDigest, requirementsDigest: revision.issued.digest, workloadDigest,
          ...(storage ? { managedObjectStores: [storage] } : {}),
          ...(jetStream ? { managedEventLogs: [jetStream] } : {}),
          ...(hatchet ? { managedWorkflows: [hatchet] } : {}),
          runtimeConnections: [], localPostgres: [{ implementationId: implementation.id,
            configurationDigest: implementation.identity.configurationDigest, resources: { ...resource, image: databaseImage },
            administratorCredential: generated, runtimeCredential: generated }] };
        const databaseAlias = revision.selected.find(value => value.implementationId === implementation.id);
        const storageAlias = revision.selected.find(value => value.implementationId === storage?.implementationId);
        const eventAlias = revision.selected.find(value => value.implementationId === jetStream?.implementationId);
        const workflowAlias = revision.selected.find(value => value.implementationId === hatchet?.implementationId);
        const databasePhysical = { image: databaseImage, dockerContext: resource.context, containerName: resource.containerName,
          volumeName: resource.volumeName, loopbackPort: resource.port, artifactRoot: directory };
        const selection: LocalNativeSelectionIdentity = { application: input.application, profile: 'local',
          selectedPlanDigest: planDigest, applicationPlanDigest: planDigest,
          executionMaterializationDigest: digestApplicationDeploymentValue(materialization), requirementsDigest: revision.issued.digest,
          cohortDigest: planDigest, physicalResourceIds: [implementation.id + '.data', implementation.id + '.container',
            ...(storage ? ['data', 'container', 'bucket-ready'].map(suffix => `${storage.implementationId}.${suffix}`) : []),
            ...(jetStream ? ['data', 'container', 'stream'].map(suffix => `${jetStream.implementationId}.${suffix}`) : []),
            ...(hatchetContribution ? hatchetContribution.contribution.nodes.map(node => node.id) : []), ...processIds, ...migrationIds],
          freshObservation: { genericSupervisorRecordPaths: [join(root, 'legacy-supervisor.json')] },
          workloads: { digest: workloadDigest, physicalResourceIds: [...processIds, ...migrationIds], processResourceIds: processIds,
            migrationResourceIds: migrationIds, consumerResourceIds: [], listenerPorts: applicationLocalRuntimeListenerPorts(workloads) },
          ...(storage && storageAlias && storageImplementation ? { managedObjectStores: [{
            ...storageAlias, physicalDeclarationDigest: digestApplicationDeploymentValue({ configuration: storageImplementation.configuration, physical: storage }),
            physical: { dockerContext: storage.context, image: storage.image, containerName: storage.containerName,
              volumeName: storage.volumeName, loopbackPort: storage.port, artifactRoot: storage.artifactDirectory },
          }] } : {}),
          ...(jetStream && eventAlias && eventImplementation ? { managedEventLogs: [{
            ...eventAlias, physicalDeclarationDigest: digestApplicationDeploymentValue({ configuration: eventImplementation.configuration, physical: jetStream }),
            physical: { dockerContext: jetStream.context, image: jetStream.image, containerName: jetStream.containerName,
              volumeName: jetStream.volumeName, loopbackPort: jetStream.port },
          }] } : {}),
          ...(hatchet && engineImplementation && workflowAlias ? { managedWorkflows: [{
            ...workflowAlias, allocation: hatchet,
            physicalDeclarationDigest: digestApplicationDeploymentValue({ configuration: engineImplementation.configuration, physical: hatchet }),
          }] } : {}),
          members: [{ graphNodeId: databaseAlias?.graphNodeId ?? 'provider:neutral', bindingId: databaseAlias?.bindingId ?? 'binding:neutral',
            implementationId: implementation.id, configurationDigest: implementation.identity.configurationDigest,
            physicalDeclarationDigest: digestApplicationDeploymentValue({ configuration: implementation.configuration, physical: databasePhysical }),
            physical: databasePhysical, administratorCredentialSource: generated, runtimeCredentialSource: generated }] };
        return { revision, workloads, materialization, selection };
      };
      let program = issueProgram(firstRevision, artifacts, ports, apiMigrations);
      const { selection, materialization, workloads: apiWorkloads } = program;
      seams.apiWorkloads = apiWorkloads;
      const store = await openLocalNativeAtomicOperationStore(root, { application: input.application,
        operationId: input.deploymentName, apiOwner: 'neutral-clean-stop-api' });
      try {
        const withClaim = store.withClaim;
        if (!withClaim) throw new Error('Missing actual store claim');
        const sourceStore = mode === 'cas-failure' ? { ...store,
          withClaim<T>(operationId: string, use: (claim: LocalNativeOperationClaim) => Promise<T>) {
            return withClaim(operationId, claim => use({ ...claim, async compareAndSet(revision, next) {
              if (next.applicationExecution?.state === 'ready') return false;
              return claim.compareAndSet(revision, next);
            } }));
          } } : store;
        const createAuthority = (targetStore: Parameters<typeof createLocalNativeOperationAuthority>[0]) => createLocalNativeOperationAuthority(targetStore, { async issue(operationId) {
          const { revision } = program;
          return { operationId, selection: seams.selectionChanged ? { ...program.selection, cohortDigest: 'sha256:' + 'e'.repeat(64) } : program.selection, migration: { state: 'blocked', code: 'FRESH_ENVIRONMENT_NOT_MIGRATION_PROOF' },
            executionMaterialization: program.materialization, compilerExecution: { privateArtifactRoot: root, workloads: program.workloads,
              selectedPlan: revision.plan, selectionAuthority: revision.selectionAuthority, requirements: revision.issued.artifact, requirementsDigest: revision.issued.digest,
              contributions: revision.contributions, runtimeConnections: [], artifactDirectories: input.artifactDirectories } };
        } }, { async observe({ assertCurrent }) {
          await assertCurrent();
          return { apiVersion: 'archimancy.localNativeFreshObservation/v1alpha1', observedAt: '2026-10-10T00:00:00.000Z',
            checks: ['artifact-roots', 'containers', 'generic-supervisor-records', 'host-ports', 'retained-volumes', ...(hatchet ? ['networks' as const] : [])],
            implementations: [implementation.id, ...[storage, jetStream, hatchet].flatMap(value => value ? [value.implementationId] : [])],
            genericSupervisorRecordPaths: [join(root, 'legacy-supervisor.json')],
            daemonContexts: [{ context: resource.context, daemonId: 'inert-daemon-id' }], collisions: [] };
        } });
        if (mode === 'public-startup-failure' || mode === 'public-no-spawn' || mode === 'public-two-child-failure' || mode === 'public-warm-recovery' || mode === 'public-recovery-fatal' || mode === 'public-recovery-timeout' || mode === 'public-reopen' || mode === 'public-restart-not-ready' || mode === 'public-engine-restart') {
          let currentLease: ApplicationAlchemyBorrowedOperationalLease | undefined;
          seams.authorityFactory = targetStore => {
            const withClaim = targetStore.withClaim;
            const trackedStore = withClaim && variant === 'full-providers' ? { ...targetStore,
              withClaim<T>(operationId: string, use: (claim: LocalNativeOperationClaim) => Promise<T>) {
                return withClaim(operationId, claim => {
                  if (claim.lease) currentLease = claim.lease;
                  return use(claim);
                });
              } } : targetStore;
            return { ...createAuthority(trackedStore),
              bindProtectedCredentialSources() { throw new Error('NEUTRAL_CREDENTIAL_BINDING_UNUSED'); },
              protectedCredentialStatus: () => [],
              adoptSourceRevision() { throw new Error('NEUTRAL_SOURCE_REVISION_UNUSED'); },
              async retireCompilerWriters() {}, async closeCompiler() {}, async admittedDiscovery() { throw new Error('NEUTRAL_DISCOVERY_UNUSED'); }, async runtimeConnections() { return []; }, async retainedRuntimeCapabilities() { return []; } };
          };
          const controllerOptions: Parameters<typeof openApiLocalNativeOperationController>[0] = { operationId: input.deploymentName,
            application: input.application, entrypoint: sourcePath, compositionName: 'application', profile: 'local',
            stateRoot: root, privateArtifactRoot: root, releasedSnapshotRoot: join(root, 'released-source'),
            configurationEnvironment: {}, environment: 'fresh', genericSupervisorRecordPaths: [join(root, 'legacy-supervisor.json')],
            apiOwner: 'neutral-public-startup', startupHostPolicy: { maximumConcurrentStarts: 1, maximumStartupTimeoutMs: 2000, maximumQueueWaitMs: 3000 },
            ...(mode === 'public-restart-not-ready' || mode === 'public-engine-restart' ? { recoveryHostPolicy: { attemptTimeoutMs: 120_000, memberRetryInitialDelayMs: 200, memberRetryMaximumDelayMs: 500 } } : {}) };
          const controller = await openApiLocalNativeOperationController(controllerOptions);
          if (mode === 'public-reopen') {
            let previous: string | undefined;
            let previousStorage: string | undefined;
            let buildRecord: string | undefined;
            const evidence = Uint8Array.of(0, 19, 173, 255);
            try {
              expect(await controller.startApplication()).toMatchObject({ applicationState: 'ready' });
              previous = container?.Id;
              const database = databaseData.get(resource.volumeName);
              if (!database) throw new Error('Missing original database volume');
              database.set('first-row', 'retained-value');
              previousStorage = objectContainer?.Id;
              if (storage) {
                const bucket = objectData.get(storage.volumeName);
                if (!bucket || !previousStorage) throw new Error('Missing original evidence bucket');
                bucket.set('evidence', evidence);
              }
              if (jetStream) {
                if (!eventStream) throw new Error('Missing retained stream fixture');
                eventSequence = 37;
              }
              if (hatchet) {
                const database = databaseData.get(hatchet.databaseVolumeName);
                if (!database) throw new Error('Missing original workflow database');
                database.set('first-run', 'workflow-complete');
              }
              if (variant === 'full-providers') {
                const lease = currentLease;
                if (!lease) throw new Error('Missing original application lease');
                const references = { baselineReference: '00000000-0000-0000-0000-000000000001',
                  artifactReference: '00000000-0000-0000-0000-000000000002' };
                await reconcileLocalApplicationBuild(root, { entrypoint: sourcePath, profile: 'local' }, {
                  async prepare() {
                    return { current: { globalFingerprint: 'neutral', closed: false, inputs: [],
                      targets: [{ id: 'neutral', fingerprint: 'neutral', inputs: [] }] },
                    verifiedOutputs: [], async assertCurrent() {},
                    async compile() { return { async commit() { return references; } }; } };
                  },
                }, lease, async () => {});
                buildRecord = JSON.stringify(['alchemy-state/v1', lease.identity.key, localApplicationBuildStage, 'output', '']);
                expect(await lease.readRecord(buildRecord)).toMatchObject({ revision: 1 });
              }
              expect(await controller.stopApplication()).toMatchObject({ applicationState: 'stopped' });
            } finally { await controller.close(); }
            const volume = volumes.get(resource.volumeName);
            if (!volume || !previous) throw new Error('Missing original retained data and runtime');
            const effectsBefore = effects.length;
            if (variant === 'volume-replaced') Object.assign(volume, { CreatedAt: '2026-10-02T00:00:00Z' });
            if (storage && variant === 'credential-changed') {
              const file = join(storage.artifactDirectory, 's3.json');
              const config = JSON.parse(await readFile(file, 'utf8'));
              config.identities[0].credentials[0].secretKey = 'b'.repeat(43);
              await writeFile(file, JSON.stringify(config));
            }
            const stoppedProgram = program;
            let edits = variant === 'program-changed' ? ['handler', 'plan', 'migration']
              : variant === 'handler-changed' ? ['handler'] : variant === 'plan-changed' ? ['plan'] : variant === 'migration-appended' ? ['migration']
              : variant === 'migration-edited' || variant === 'database-changed' ? ['handler', 'plan'] : [];
            if (edits.length) {
              // The developer edits the stopped program. handler: a handler body. plan: the profile declared elsewhere
              // in the source, a new selected plan and requirements, as an added route gives. migration: a model's
              // new migration appended to the journal. migration-edited instead edits the applied migration in
              // place, and database-changed redeclares the retained database's image: both are incompatible.
              const revisedSource = edits.includes('handler') ? source.replace("res.end('ready')", "res.end('ready again')") : source;
              await writeFile(sourcePath, revisedSource);
              const revisedArtifacts = artifacts.map(value => value === artifact
                ? { ...value, digest: `sha256:${createHash('sha256').update(revisedSource).digest('hex')}` as const } : value);
              const migrations = join(root, 'migrations');
              if (variant === 'migration-edited') {
                await writeFile(join(migrations, '0000_records.sql'), 'CREATE TABLE records (id text PRIMARY KEY, note text);');
              } else if (edits.includes('migration')) {
                await writeFile(join(migrations, '0002_tags.sql'), 'CREATE TABLE tags (id text PRIMARY KEY);');
                await writeFile(join(migrations, 'meta/_journal.json'), JSON.stringify({ version: '7', dialect: 'postgresql', entries: [
                  { idx: 0, version: '7', when: 1700000000000, tag: '0000_records', breakpoints: true },
                  { idx: 1, version: '7', when: 1700000002000, tag: '0002_tags', breakpoints: true },
                ] }));
              }
              const revision = edits.includes('plan')
                ? programRevision(profilePlan(sourceProvenance({ origin: 'authored', module: 'neutral/application.ts', symbol: 'local' }))) : firstRevision;
              if (edits.includes('plan')) {
                expect(digestApplicationDeploymentValue(revision.plan)).not.toBe(digestApplicationDeploymentValue(firstRevision.plan));
                expect(revision.issued.digest).not.toBe(firstRevision.issued.digest);
              }
              program = issueProgram(revision, revisedArtifacts, ports, await emitMigrations('public-root-migrations-revised', revision),
                variant === 'database-changed' ? `registry.invalid/postgres@sha256:${'b'.repeat(64)}` : image);
              expect(program.selection).not.toEqual(stoppedProgram.selection);
            }
            if (variant === 'migration-edited' || variant === 'database-changed') {
              // Refused before the reopen's first transition, naming what is incompatible; the stop stays reopenable.
              const refused = await openApiLocalNativeOperationController({ ...controllerOptions, environment: 'retained' });
              try {
                await expect(refused.admit()).rejects.toThrow(variant === 'migration-edited'
                  ? 'LOCAL_APPLICATION_RETAINED_STATE_CHANGED: database primary migration 0000_records.sql changed after it was applied'
                  : 'LOCAL_APPLICATION_RETAINED_STATE_CHANGED: database provider.transactional-database changed (physical.image, physicalDeclarationDigest)');
                await expect(refused.startApplication()).rejects.toThrow('LOCAL_APPLICATION_RETAINED_STATE_CHANGED');
              } finally { await refused.close().catch(() => {}); }
              expect((await store.read(input.deploymentName))?.applicationExecution).toMatchObject({ state: 'stopped', completedStop: expect.anything() });
              expect(effects.slice(effectsBefore)).toEqual([]);
              await writeFile(sourcePath, source);
              // Restore the stopped program; its unchanged reopen follows.
              await writeFile(join(root, 'migrations', '0000_records.sql'), 'CREATE TABLE records (id text PRIMARY KEY);');
              await rm(join(root, 'migrations', '0002_tags.sql'), { force: true });
              await writeFile(join(root, 'migrations', 'meta/_journal.json'), JSON.stringify({ version: '7', dialect: 'postgresql', entries: [
                { idx: 0, version: '7', when: 1700000000000, tag: '0000_records', breakpoints: true },
              ] }));
              program = stoppedProgram; edits = [];
            }
            if (variant === 'handler-broken') {
              // An edit whose program never becomes Ready (here its handler answers 503) fails the reopen. Its own
              // teardown keeps the stores and records the stop again, so undoing the edit reopens the same data.
              const broken = source.replace('res.writeHead(200)', 'res.writeHead(503)');
              expect(broken).not.toBe(source);
              await writeFile(sourcePath, broken);
              program = issueProgram(firstRevision, artifacts.map(value => value === artifact
                ? { ...value, digest: `sha256:${createHash('sha256').update(broken).digest('hex')}` as const } : value), ports, apiMigrations);
              const failing = await openApiLocalNativeOperationController({ ...controllerOptions, environment: 'retained' });
              try {
                expect(await failing.admit()).toMatchObject({ applicationState: 'stopped' });
                await expect(failing.startApplication()).rejects.toThrow();
              } finally { await failing.close().catch(() => {}); }
              expect((await store.read(input.deploymentName))?.applicationExecution).toMatchObject({ state: 'stopped',
                completedStop: { afterFailure: true, teardown: { restartEvidence: expect.anything() } } });
              expect(volumes.get(resource.volumeName)).toBe(volume);
              await writeFile(sourcePath, source);
              program = stoppedProgram;
            }
            const successor = await openApiLocalNativeOperationController({ ...controllerOptions, environment: 'retained' });
            try {
              expect(await successor.admit()).toMatchObject({ applicationState: 'stopped' });
              if (variant === 'volume-replaced' || variant === 'credential-changed') {
                await expect(successor.startApplication()).rejects.toThrow(variant === 'volume-replaced'
                  ? 'VOLUME_CUSTODY_CHANGED' : 'LOCAL_APPLICATION_REOPEN_CREDENTIALS_CHANGED');
                expect(effects.slice(effectsBefore)).toEqual([]);
              } else {
                expect(await successor.startApplication()).toMatchObject({ applicationState: 'ready' });
                if (buildRecord) expect(await read(buildRecord)).toMatchObject({ revision: 1 });
                expect(container?.Id).toBeDefined();
                expect(container?.Id).not.toBe(previous);
                expect(volumes.get(resource.volumeName)).toBe(volume);
                expect(container?.Config.Cmd?.some(part => part.includes('test -s "$PGDATA/PG_VERSION"; exec docker-entrypoint.sh postgres "$@"'))).toBe(true);
                const mountedDb = container?.Mounts?.find(mount => mount.Type === 'volume')?.Name;
                expect(databaseData.get(mountedDb ?? '')?.get('first-row')).toBe('retained-value');
                // The reopen converges each retained database to the reopening revision's migrations.
                // (The failed reopen before it converged them once more, idempotently.)
                if (apiMigrations.length) expect(seams.migrationModes).toEqual(variant === 'handler-broken' ? [false, true, true] : [false, true]);
                if (edits.includes('migration')) expect(seams.migrationSources.at(-1)).toEqual(expect.arrayContaining(['0000_records.sql', '0002_tags.sql']));
                if (edits.length) {
                  // The reopened processes run the edited program over the retained data.
                  const served = await fetch(`http://127.0.0.1:${healthPort}/ready`);
                  expect(await served.text()).toBe(edits.includes('handler') ? 'ready again' : 'ready');
                  expect((await store.read(input.deploymentName))?.selection).toMatchObject({
                    selectedPlanDigest: program.selection.selectedPlanDigest, requirementsDigest: program.selection.requirementsDigest,
                    executionMaterializationDigest: program.selection.executionMaterializationDigest, workloads: { digest: program.selection.workloads?.digest } });
                }
                if (storage) {
                  expect(objectContainer?.Id).toBeDefined();
                  expect(objectContainer?.Id).not.toBe(previousStorage);
                  const mounted = objectContainer?.Mounts?.find(mount => mount.Type === 'volume')?.Name;
                  expect(mounted).toBe(storage.volumeName);
                  expect(objectData.get(mounted ?? '')?.get('evidence')).toEqual(evidence);
                }
                if (jetStream) expect(eventSequence).toBe(37);
                if (hatchet) {
                  const database = otherContainers.get(hatchet.databaseContainerName);
                  const mounted = database?.Mounts?.find(mount => mount.Type === 'volume')?.Name;
                  expect(databaseData.get(mounted ?? '')?.get('first-run')).toBe('workflow-complete');
                }
                expect(await successor.stopApplication()).toMatchObject({ applicationState: 'stopped' });
                expect(effects.slice(effectsBefore)).toContain('create');
                expect(effects.slice(effectsBefore)).not.toContain('volume-create');
                expect(effects.slice(effectsBefore)).not.toContain('volume-remove');
                expect(effects.slice(effectsBefore)).not.toContain('bucket-create');
                expect(effects.slice(effectsBefore)).not.toContain('stream-create');
                expect(effects.slice(effectsBefore)).not.toContain('stream-delete');
                expect(effects.slice(effectsBefore)).not.toContain('hatchet-bootstrap');
              }
              const state = await store.read(input.deploymentName);
              if (!state) throw new Error('Missing reopened application record');
              return state;
            } finally { await successor.close().catch(() => {}); }
          }
          if (mode === 'public-warm-recovery') {
            if (process.env.ARCHIMANCY_TEST_BUN_RECOVERY === '1') expect(process.versions.bun).toBe('1.3.13');
            let resumeRecovery: () => void = () => {};
            const recoveryGate = new Promise<void>(resolve => { resumeRecovery = resolve; });
            try {
              expect(await controller.startApplication()).toMatchObject({ applicationState: 'ready' });
              const initialRecord = await store.read(input.deploymentName);
              const originalEpoch = initialRecord?.applicationExecution?.epoch;
              const initial = initialRecord?.applicationExecution?.processes[0];
              if (!initialRecord || !initial) throw new Error('Missing original public-controller process');
              let failed = false; void controller.failed.then(() => { failed = true; });
              let recoveryNativeChecks = 0;
              let databaseCheckHeld = false;
              seams.ready.mockImplementation(async () => {
                recoveryNativeChecks++;
                const revision = await store.read(input.deploymentName);
                if (revision?.applicationExecution?.state === 'updating' && !databaseCheckHeld) {
                  databaseCheckHeld = true;
                  await recoveryGate;
                }
              });
              process.kill(initial.pid, 'SIGTERM');
              await vi.waitFor(() => expect(databaseCheckHeld).toBe(true), { timeout: 15000, interval: 25 });
              expect(await controller.status()).toMatchObject({ phase: 'blocked', applicationState: 'updating',
                code: 'LOCAL_APPLICATION_UPDATING', revision: initialRecord.revision + 1 });
              expect(await controller.status()).not.toHaveProperty('endpoints');
              const observation = (await controller.status())?.recoveryObservation;
              expect(observation).toMatchObject({ phase: 'reconcile', reconciliationAttempt: 1,
                runtime: { phase: 'runtime-reconcile', backend: { phase: 'restricted-sql' } } });
              expect(Object.isFrozen(observation)).toBe(true);
              const checksBeforeStatus = recoveryNativeChecks;
              await new Promise(resolve => setTimeout(resolve, 25));
              const later = await controller.status();
              expect(later?.recoveryObservation?.elapsedMs).toBeGreaterThanOrEqual((observation?.elapsedMs ?? 0) + 10);
              expect(recoveryNativeChecks).toBe(checksBeforeStatus);
              expect((await store.read(input.deploymentName))?.revision).toBe(initialRecord.revision + 1);
              const recovering = await store.read(input.deploymentName);
              expect(recovering?.applicationExecution?.epoch).toBe(originalEpoch);
              expect(recovering?.applicationExecution?.processes).toEqual([]);
              expect(failed).toBe(false);
              resumeRecovery();
              await vi.waitFor(async () => {
                expect(await controller.status()).toMatchObject({ applicationState: 'ready' });
                expect(await controller.status()).not.toHaveProperty('recoveryObservation');
                const actual = (await store.read(input.deploymentName))?.applicationExecution?.processes[0];
                if (!actual) throw new Error('Missing controller replacement process');
                expect(actual.pid).not.toBe(initial.pid);
                const response = await fetch(actual.healthUrl); expect(response.status).toBe(200);
              }, { timeout: 15000, interval: 100 });
              const replacementRecord = await store.read(input.deploymentName);
              expect(replacementRecord?.applicationExecution?.epoch).toBe(originalEpoch);
              const replacement = replacementRecord?.applicationExecution?.processes[0];
              if (!replacement) throw new Error('Missing replaced process');
              expect(failed).toBe(false);
              recoveryPairs.push({ before: initial.pid, after: replacement.pid, healthUrl: replacement.healthUrl });
              expect(await controller.stopApplication()).toMatchObject({ applicationState: 'stopped' });
              const result = await store.read(input.deploymentName); if (!result) throw new Error('Missing owning stopped record');
              return result;
            } finally { resumeRecovery(); await controller.close(); }
          }
          if (mode === 'public-restart-not-ready') {
            try {
              expect(await controller.startApplication()).toMatchObject({ applicationState: 'ready' });
              const initial = await store.read(input.deploymentName);
              const processes = initial?.applicationExecution?.processes ?? [];
              const faulty = processes.find(value => new URL(value.healthUrl).port === String(healthPort));
              const steady = processes.find(value => value !== faulty);
              if (!initial || !faulty || !steady) throw new Error('Missing the two neutral children');
              let failed = false; void controller.failed.then(() => { failed = true; }, () => { failed = true; });
              await writeFile(faultFlag, 'fault');
              process.kill(faulty.pid, 'SIGTERM');
              // The restarted child never answers ready: that member is degraded and retried, the application stays up.
              await vi.waitFor(async () => expect((await controller.status())?.recoveryObservation?.degraded?.[0]?.failedAttempts ?? 0)
                .toBeGreaterThanOrEqual(2), { timeout: 90_000, interval: 100 });
              const status = await controller.status();
              expect(status).toMatchObject({ phase: 'blocked', applicationState: 'updating', code: 'LOCAL_APPLICATION_MEMBER_DEGRADED',
                recoveryObservation: { state: 'active', scope: { kind: 'host', nodeId: faulty.nodeId },
                  degraded: [{ nodeId: faulty.nodeId, lastCode: expect.stringMatching(/^APPLICATION_PROCESS_/u), lastStartupTimeoutMs: expect.any(Number) }] } });
              expect(failed).toBe(false);
              process.kill(steady.pid, 0);
              expect((await fetch(steady.healthUrl)).status).toBe(200);
              if (variant === 'recovers') {
                await rm(faultFlag, { force: true });
                await vi.waitFor(async () => expect(await controller.status()).toMatchObject({ phase: 'ready', applicationState: 'ready' }),
                  { timeout: 60_000, interval: 100 });
                const recovered = (await store.read(input.deploymentName))?.applicationExecution?.processes ?? [];
                expect(recovered.find(value => value.nodeId === steady.nodeId)?.pid).toBe(steady.pid);
                const replacement = recovered.find(value => value.nodeId === faulty.nodeId);
                expect(replacement?.pid).not.toBe(faulty.pid);
                expect((await fetch(replacement?.healthUrl ?? faulty.healthUrl)).status).toBe(200);
                expect(await controller.status()).not.toHaveProperty('recoveryObservation');
              }
              // A stop while degraded (or after) commits the same reopenable stop as any clean stop. (Each restart's
              // idempotent volume create resets this inert daemon's data map, so the row is written just before.)
              const volume = volumes.get(resource.volumeName);
              databaseData.get(resource.volumeName)?.set('first-row', 'kept-while-degraded');
              expect(await controller.stopApplication()).toMatchObject({ applicationState: 'stopped' });
              expect(failed).toBe(false);
              const stopped = await store.read(input.deploymentName);
              expect(stopped?.applicationExecution).toMatchObject({ state: 'stopped', processes: [], completedStop: { teardown: expect.anything() } });
              expect(stopped?.applicationExecution?.completedStop?.afterFailure).toBeUndefined();
              expect(volumes.has(resource.volumeName)).toBe(true);
              await controller.close();
              await rm(faultFlag, { force: true });
              const successor = await openApiLocalNativeOperationController({ ...controllerOptions, environment: 'retained' });
              try {
                expect(await successor.admit()).toMatchObject({ applicationState: 'stopped' });
                expect(await successor.startApplication()).toMatchObject({ applicationState: 'ready' });
                expect(volumes.get(resource.volumeName)).toBe(volume);
                const mounted = container?.Mounts?.find(mount => mount.Type === 'volume')?.Name;
                expect(databaseData.get(mounted ?? '')?.get('first-row')).toBe('kept-while-degraded');
                expect(await successor.stopApplication()).toMatchObject({ applicationState: 'stopped' });
                const reopened = await store.read(input.deploymentName);
                if (!reopened) throw new Error('Missing reopened application record');
                return reopened;
              } finally { await successor.close().catch(() => {}); }
            } finally { await controller.close().catch(() => {}); }
          }
          if (mode === 'public-engine-restart') {
            try {
              expect(await controller.startApplication()).toMatchObject({ applicationState: 'ready' });
              const initial = await store.read(input.deploymentName);
              const child = initial?.applicationExecution?.processes[0];
              const before = container;
              if (!initial || !child || !before) throw new Error('Missing the started provider and child');
              let failed = false; void controller.failed.then(() => { failed = true; }, () => { failed = true; });
              // The engine restarts: the provider container exits (same id, volume and claims), and the first re-applied
              // root's start does not hold while the engine is still coming back.
              startsLeftExited = 1;
              before.State = { ...before.State, Status: 'exited', Running: false };
              await vi.waitFor(async () => expect((await controller.status())?.recoveryObservation?.degraded?.[0]).toMatchObject({ kind: 'provider',
                failedAttempts: 1, lastCode: 'LOCAL_POSTGRES_OWNED_CONTAINER_STOPPED' }), { timeout: 30_000, interval: 50 });
              expect(effects).toContain('start-exited');
              expect(failed).toBe(false);
              // The next re-apply after its back-off finds the provider ready and the application is whole again.
              await vi.waitFor(async () => expect(await controller.status()).toMatchObject({ phase: 'ready', applicationState: 'ready' }),
                { timeout: 30_000, interval: 100 });
              expect(failed).toBe(false);
              expect(container?.Id).toBe(before.Id);
              expect(effects).not.toContain('volume-remove');
              expect(effects.filter(value => value === 'create')).toHaveLength(1);
              expect(await controller.stopApplication()).toMatchObject({ applicationState: 'stopped' });
              const stopped = await store.read(input.deploymentName);
              if (!stopped) throw new Error('Missing stopped record');
              return stopped;
            } finally { await controller.close().catch(() => {}); }
          }
          if (mode === 'public-recovery-fatal' || mode === 'public-recovery-timeout') {
            try {
              expect(await controller.startApplication()).toMatchObject({ applicationState: 'ready' });
              const initial = await store.read(input.deploymentName);
              const child = initial?.applicationExecution?.processes[0];
              if (!initial || !child) throw new Error('Missing owned failure-case child');
              const volume = volumes.get(resource.volumeName);
              if (variant === 'failure-reopen') databaseData.get(resource.volumeName)?.set('first-row', 'kept-across-failure');
              const unknown = mode === 'public-recovery-timeout' ? new TimeoutError() : new Error('NEUTRAL_UNCLASSIFIED_RECOVERY_FAILURE');
              seams.ready.mockRejectedValueOnce(unknown);
              process.kill(child.pid, 'SIGTERM');
              const failure = await controller.failed;
              expect(failure).toBe(unknown);
              if (mode === 'public-recovery-timeout') {
                expect(failure).toMatchObject({ primaryFailure: { code: 'LOCAL_APPLICATION_RECOVERY_STEP_FAILED',
                  recovery: { phase: 'restricted-sql', check: 'postgres-restricted-ready', resourceId: resource.implementationId.slice(0, 256).replace(/[^A-Za-z0-9._:/-]/gu, '?'), elapsedMs: expect.any(Number) } } });
                const diagnostic = Reflect.get(Object(failure), 'primaryFailure');
                expect(JSON.stringify(diagnostic)).not.toContain('TimeoutError');
                expect(JSON.stringify(diagnostic)).not.toContain(root);
              }
              // Local: the failed application's own teardown completed, so it records a reopenable stop marked
              // afterFailure (stores kept) instead of a refused frontier; the failure itself still escapes.
              expect(await controller.status()).toMatchObject({ applicationState: 'stopped', code: 'LOCAL_APPLICATION_STOPPED' });
              await expect(controller.stopApplication()).rejects.toBe(unknown);
              const final = await store.read(input.deploymentName);
              if (!final) throw new Error('Missing failed live-root record');
              // A terminal unknown cause never produces a replacement Ready CAS: the stop follows the last
              // committed Ready or updating frontier directly.
              expect([initial.revision + 1, initial.revision + 2]).toContain(final.revision);
              expect(final.applicationExecution).toMatchObject({ state: 'stopped', processes: [], completedStop: { afterFailure: true } });
              try { process.kill(child.pid, 0); throw new Error('Owned fault child survived failed recovery'); }
              catch (cause) { expect(cause).toMatchObject({ code: 'ESRCH' }); }
              if (variant === 'failure-reopen') {
                await controller.close().catch(() => {});
                // A new controller reopens the failure-stopped root on its kept stores; nothing is recreated empty.
                const effectsBefore = effects.length;
                const successor = await openApiLocalNativeOperationController({ ...controllerOptions, environment: 'retained' });
                try {
                  expect(await successor.admit()).toMatchObject({ applicationState: 'stopped' });
                  expect(await successor.startApplication()).toMatchObject({ applicationState: 'ready' });
                  expect(volumes.get(resource.volumeName)).toBe(volume);
                  const mounted = container?.Mounts?.find(mount => mount.Type === 'volume')?.Name;
                  expect(databaseData.get(mounted ?? '')?.get('first-row')).toBe('kept-across-failure');
                  expect(effects.slice(effectsBefore)).toContain('create');
                  expect(effects.slice(effectsBefore)).not.toContain('volume-create');
                  expect(effects.slice(effectsBefore)).not.toContain('volume-remove');
                  expect(await successor.stopApplication()).toMatchObject({ applicationState: 'stopped' });
                  const reopened = await store.read(input.deploymentName);
                  if (!reopened) throw new Error('Missing reopened application record');
                  return reopened;
                } finally { await successor.close().catch(() => {}); }
              }
              return final;
            } finally { await controller.close().catch(() => {}); }
          }
          let failure: unknown;
          try { await controller.startApplication(); } catch (cause) { failure = cause; }
          const reported = await controller.failed;
          expect(reported).toBe(failure);
          await controller.close();
          if (failure === undefined) throw new Error('Expected real public startup failure');
          throw failure;
        }
        const authority = createAuthority(sourceStore);
        return await authority.runApplication(input.deploymentName, true, async (capability, lifecycle) => {
          if (mode === 'dispatcher' || mode === 'failed-after-ready') return runApiLocalApplicationFreshCapability(capability, { stateRoot: root },
            async application => { await lifecycle.ready(application.processes); if (mode === 'failed-after-ready') throw primary; });
          const result = await withApplicationLocalPostgresAlchemyApplication({ ...input, lease: capability.lease }, apiWorkloads,
            async runtime => {
              const processes = await runtime.apply(apiWorkloads);
              if (mode !== 'never-ready') await lifecycle.ready(mode === 'pid-mismatch' ? processes.map(value => ({ ...value, pid: value.pid + 1 })) : processes);
              if (mode === 'warm-recovery') {
                const initial = processes[0]; if (!initial) throw new Error('Missing original owned process');
                process.kill(initial.pid, 'SIGTERM');
                await vi.waitFor(() => {
                  let running = true;
                  try { process.kill(initial.pid, 0); }
                  catch (cause) { if (cause instanceof Error && Reflect.get(cause, 'code') === 'ESRCH') running = false; else throw cause; }
                  expect(running).toBe(false);
                }, { timeout: 5_000 });
                await lifecycle.reconciling();
                const recovered = await runtime.reconcile(apiWorkloads);
                await runtime.checkReady();
                await lifecycle.ready(recovered);
                const replacement = recovered[0]; if (!replacement) throw new Error('Missing recovered owned process');
                expect(replacement.nodeId).toBe(initial.nodeId);
                expect(replacement.configurationDigest).toBe(initial.configurationDigest);
                expect(replacement.healthUrl).toBe(initial.healthUrl);
                recoveryPairs.push({ before: initial.pid, after: replacement.pid, healthUrl: replacement.healthUrl });
              }
            });
          return { apiVersion: 'archimancy.localNativeApplicationCompletion/v1alpha1',
            retainedIdentityDigest: digestApplicationDeploymentValue(result.retained), implementations: [implementation.id],
            ...(result.completedTeardown ? { completedTeardown: mode === 'forged' ? { ...result.completedTeardown } : result.completedTeardown } : {}) };
        });
      } finally { store.close(); }
    },
    async settledUpdatedVolume() {
      const active = seams.active; if (!active) throw new Error('Missing real active claim');
      const key = JSON.stringify(['alchemy-state/v1', identity.key, 'resources', 'resource', implementation.id + '.data']);
      const stored = await active.store.readRecord(identity, key); if (!stored) throw new Error('Missing original volume row');
      const value = structuredClone(stored.value) as { value: { status: string } };
      value.value.status = 'updated';
      if (await active.store.commitRecord(active.claim, { key, expectedRevision: stored.revision, value, now: Date.now() }) === undefined) throw new Error('Could not commit real updated row');
    },
    armDecodedPointerMismatch() {
      let reads = 0;
      const key = JSON.stringify(['alchemy-state/v1', identity.key, 'resources', 'resource', implementation.id + '.data']);
      seams.readHook = async (store, target, actualKey) => {
        if (actualKey !== key || ++reads !== 2) return;
        seams.readHook = undefined;
        const active = seams.active; if (!active) throw new Error('Missing actual writer');
        const stored = await store.readRecord(target, key); if (!stored) throw new Error('Missing actual row');
        const value = structuredClone(stored.value) as { value: { instanceId: string } };
        value.value.instanceId += '-neutral-pointer-control';
        if (await store.commitRecord(active.claim, { key, expectedRevision: stored.revision, value, now: Date.now() }) === undefined) throw new Error('Could not commit pointer control');
      };
    },
    swap() { if (!container) throw new Error('Missing actual created container'); container = { ...container, Id: 'f'.repeat(64) }; },
    async cleanup() { seams.containerRemoved = undefined; seams.admission = undefined; seams.artifactFailure = undefined; seams.service = undefined; seams.readHook = undefined; seams.active = undefined; seams.apiWorkloads = undefined; seams.authorityFactory = undefined; seams.releaseFailure = undefined; seams.releaseArmed = false; seams.selectionChanged = false; seams.ready.mockReset(); await rm(root, { recursive: true, force: true }); } };
}
it('uses the real fresh executor and Alchemy destroy, captures full IDs and retains its actual data volume', async () => {
  const f = await fixture();
  try {
    await expect(f.run()).rejects.toBe(f.primary);
    expect(f.effects.filter(value => value.startsWith('stop:') || value.startsWith('remove:')))
      .toEqual([`stop:${'c'.repeat(64)}`, `remove:${'c'.repeat(64)}`]);
    expect(f.container()).toBeUndefined(); expect(f.volumes.has(f.resources[0]?.volumeName ?? '')).toBe(true);
    expect(f.effects).not.toContain('volume-remove');
    expect((await f.read('native-postgres/execution-v1'))?.value).toMatchObject({ phase: 'effect-pending', retained: [] });
  } finally { await f.cleanup(); }
});
it('the real initial failure cleanup refuses a foreign same-name replacement even with copied claim labels', async () => {
  const f = await fixture();
  try {
    seams.ready.mockImplementation(async () => { f.swap(); throw f.primary; });
    await expect(f.run()).rejects.toMatchObject({ cause: f.primary, primaryFailure: { class: 'Error' },
      operationFailures: [{ class: 'Error' }], retirementFailures: [{ class: 'Error' }] });
    expect(f.container()?.Id).toBe('f'.repeat(64));
    expect(f.effects.some(value => value.startsWith('stop:') || value.startsWith('remove:'))).toBe(false);
    expect(f.effects).not.toContain('volume-remove');
    expect(f.volumes.has(f.resources[0]?.volumeName ?? '')).toBe(true);
  } finally { await f.cleanup(); }
});
it('computes the real prior Alchemy inventory and leaves its row intact on a pre-apply failure', async () => {
  const f = await fixture(); const priorFqn = 'prior.data';
  const key = JSON.stringify(['alchemy-state/v1', f.identity.key, 'resources', 'resource', priorFqn]);
  const prior: CreatedResourceState = { resourceType: 'Docker.Volume', namespace: undefined, fqn: priorFqn,
    logicalId: priorFqn, instanceId: 'previous-instance', providerVersion: 0, status: 'created', downstream: [], bindings: [],
    props: { context: 'inert-daemon', name: 'prior-data', driver: 'local' },
    attr: { id: 'prior-data', name: 'prior-data', driver: 'local', driverOpts: {}, labels: {}, mountpoint: '/inert/prior-data', createdAt: 1 }, removalPolicy: 'retain' };
  try {
    // Inject an older row into the real SQLite store immediately after genuine
    // native admission. No freshRootEmpty/created flags or stack methods are replaced.
    seams.admission = async (store, claim) => {
      f.volumes.set('prior-data', { Name: 'prior-data', Driver: 'local', Options: {}, Labels: {},
        CreatedAt: '1970-01-01T00:00:00.001Z', Mountpoint: '/inert/prior-data', Scope: 'local' });
      await store.commitRecord(claim, { key, expectedRevision: 0, value: { value: encodeState(prior) }, now: Date.now() });
    };
    seams.artifactFailure = f.primary;
    await expect(f.run()).rejects.toBe(f.primary);
    expect((await f.read(key))?.value).toEqual({ value: encodeState(prior) });
    expect(f.effects).toEqual([]); expect(f.volumes.has('prior-data')).toBe(true);
  } finally { await f.cleanup(); }
});


it('records source-issued completion only after the real configured root destroys its exact container and retains data', async () => {
  const f = await fixture();
  try {
    const result = await f.runCompleted();
    expect(result.completedTeardown).toMatchObject({ apiVersion: 'archimancy.localApplicationCompletedTeardown/v1alpha1',
      epoch: 1, containers: [{ name: 'inert-workload-db', id: 'c'.repeat(64) }],
      retainedVolumes: [{ name: 'inert-workload-data' }], networks: [], detachedBackings: [] });
    expect(result.completedTeardown?.nativeRecord.key).toBe('native-postgres/execution-v1');
    expect(result.completedTeardown?.alchemyRecords).toHaveLength(2);
    expect(f.container()).toBeUndefined();
    expect(f.volumes.has('inert-workload-data')).toBe(true);
    expect(f.effects.filter(value => value.startsWith('stop:') || value.startsWith('remove:')))
      .toEqual([`stop:${'c'.repeat(64)}`, `remove:${'c'.repeat(64)}`]);
    expect(f.effects).not.toContain('volume-remove');
  } finally { await f.cleanup(); }
});

it('does not return completed stop evidence after a callback fails despite joined actual teardown', async () => {
  const f = await fixture(), primary = new Error('neutral-application-failure');
  try {
    await expect(f.runCompleted(async () => { throw primary; })).rejects.toBe(primary);
    expect(f.container()).toBeUndefined();
    expect(f.volumes.has('inert-workload-data')).toBe(true);
  } finally { await f.cleanup(); }
});


it('persists completed stop only after Ready CAS and real joined root teardown under the original API claim', async () => {
  const f = await fixture();
  try {
    const state = await f.apiStop();
    expect(state).toMatchObject({ revision: 4, applicationExecution: { state: 'stopped', completedStop: {
      apiVersion: 'archimancy.localNativeCompletedStop/v1alpha1', readyRevision: 3,
      teardown: { containers: [{ id: 'c'.repeat(64) }], retainedVolumes: [{ name: 'inert-workload-data' }] } } } });
    expect(state.applicationExecution?.completedStop?.teardown.epoch).toBe(state.applicationExecution?.epoch);
    expect(state.epoch).toBeUndefined(); expect(state.pending).toBeUndefined();
    expect(f.container()).toBeUndefined(); expect(f.volumes.has('inert-workload-data')).toBe(true);
  } finally { await f.cleanup(); }
});

it('a stop before Ready leaves no restart eligibility despite successfully observed destruction', async () => {
  const f = await fixture();
  try {
    const state = await f.apiStop('never-ready');
    expect(state.applicationExecution?.state).toBe('stopped');
    expect(state.applicationExecution?.completedStop).toBeUndefined();
    expect(f.container()).toBeUndefined();
  } finally { await f.cleanup(); }
});

it('refuses copied teardown evidence before completing the API stopped frontier', async () => {
  const f = await fixture();
  try {
    await expect(f.apiStop('forged')).rejects.toThrow('LOCAL_APPLICATION_STOP_PROOF_UNISSUED');
    const stored = await f.read('local-native-operation/v1alpha1');
    expect(stored?.value).toMatchObject({ applicationExecution: { state: 'ready' } });
    const execution = stored?.value && typeof stored.value === 'object' ? Reflect.get(stored.value, 'applicationExecution') : undefined;
    expect(execution && Reflect.get(execution, 'completedStop')).toBeUndefined();
  } finally { await f.cleanup(); }
});


it('normal application teardown preserves a foreign same-name replacement with copied labels after real apply', async () => {
  const f = await fixture();
  try {
    await expect(f.runCompleted(async () => { f.swap(); })).rejects.toThrow();
    expect(f.container()?.Id).toBe('f'.repeat(64));
    expect(f.effects.some(value => value.startsWith('stop:') || value.startsWith('remove:'))).toBe(false);
    expect(f.volumes.has('inert-workload-data')).toBe(true);
  } finally { await f.cleanup(); }
});


it('rejects malformed persisted stop records even when their container/custody shapes were copied', async () => {
  const f = await fixture();
  try {
    const result = await f.runCompleted(), proof = result.completedTeardown;
    if (!proof) throw new Error('Missing source-issued complete stop');
    expect(validateApplicationLocalCompletedTeardownRecord(structuredClone(proof))).toEqual(proof);
    for (const mutate of [
      (value: typeof proof) => ({ ...value, nativeRecord: { ...value.nativeRecord, revision: 0 } }),
      (value: typeof proof) => ({ ...value, processIds: [0] }),
      (value: typeof proof) => ({ ...value, containers: value.containers.map(row => ({ ...row, id: 'short' })) }),
      (value: typeof proof) => ({ ...value, alchemyRecords: [...value.alchemyRecords, value.alchemyRecords[0]] }),
    ]) expect(() => validateApplicationLocalCompletedTeardownRecord(mutate(proof))).toThrow('LOCAL_APPLICATION_STOP_RECORD_INVALID');
    let reads = 0;
    const getter = { ...proof }; Object.defineProperty(getter, 'epoch', { enumerable: true, get() { reads++; return 1; } });
    expect(() => validateApplicationLocalCompletedTeardownRecord(getter)).toThrow('LOCAL_APPLICATION_STOP_RECORD_INVALID');
    expect(reads).toBe(0);
  } finally { await f.cleanup(); }
});


it('accepts a settled updated retained row with unchanged real custody after actual root apply', async () => {
  const f = await fixture();
  try {
    const result = await f.runCompleted(() => f.settledUpdatedVolume());
    expect(result.completedTeardown?.retainedVolumes).toHaveLength(1);
    expect(f.container()).toBeUndefined();
  } finally { await f.cleanup(); }
});

it('refuses a raw record pointer that changed after decoded state inspection and still joins real cleanup', async () => {
  const f = await fixture();
  try {
    await expect(f.runCompleted(async () => { f.armDecodedPointerMismatch(); })).rejects.toThrow('ALCHEMY_CUSTODY_CHANGED');
    expect(f.container()).toBeUndefined(); expect(f.volumes.has('inert-workload-data')).toBe(true);
  } finally { await f.cleanup(); }
});


it('accepts completion through the real production dispatcher and its validated borrowed lease snapshot', async () => {
  const f = await fixture();
  try {
    const state = await f.apiStop('dispatcher');
    expect(state.applicationExecution?.state).toBe('stopped');
    expect(state.applicationExecution?.completedStop?.readyRevision).toBe(3);
    expect(state.applicationExecution?.completedStop?.teardown.processIds).toHaveLength(1);
    expect(state.applicationExecution?.completedStop?.teardown.restartEvidence).toEqual({ migrations: [], providerCredentials: [] });
    expect(f.container()).toBeUndefined();
  } finally { await f.cleanup(); }
});

it.each(['normal', 'volume-replaced', 'mixed', 'credential-changed', 'full-providers',
  'handler-changed', 'plan-changed', 'migration-appended', 'program-changed', 'migration-edited', 'database-changed', 'handler-broken'])('reopens only the original retained volume through the public controller (%s)', async variant => {
  const edited = ['handler-changed', 'plan-changed', 'migration-appended', 'program-changed', 'migration-edited', 'database-changed', 'handler-broken'].includes(variant);
  const f = await fixture(variant === 'mixed' || edited, variant === 'mixed' || variant === 'credential-changed' || variant === 'full-providers' || variant === 'handler-broken',
    variant === 'full-providers' || variant === 'handler-broken');
  try {
    const state = await f.apiStop('public-reopen', variant);
    expect(state.migration.state).toBe('retained-reopened');
    expect(state.applicationExecution?.state).toBe(variant === 'volume-replaced' || variant === 'credential-changed' ? 'starting' : 'stopped');
  } finally { await f.cleanup(); }
}, 30000);


it('a rejected Ready CAS cannot create completed-stop evidence and still joins owning cleanup', async () => {
  const f = await fixture();
  try {
    await expect(f.apiStop('cas-failure')).rejects.toThrow('LOCAL_APPLICATION_CAS_CONFLICT');
    const row = await f.read('local-native-operation/v1alpha1');
    expect(row?.value).toMatchObject({ revision: 2, applicationExecution: { state: 'starting' } });
    expect(f.container()).toBeUndefined();
  } finally { await f.cleanup(); }
});

it('refuses teardown PIDs that do not match the last committed Ready process set', async () => {
  const f = await fixture();
  try {
    await expect(f.apiStop('pid-mismatch')).rejects.toThrow('LOCAL_APPLICATION_STOP_PROCESS_CUSTODY_CHANGED');
    const row = await f.read('local-native-operation/v1alpha1');
    expect(row?.value).toMatchObject({ applicationExecution: { state: 'ready' } });
    expect(f.container()).toBeUndefined();
  } finally { await f.cleanup(); }
});

// Same live API claim and real owned process/SQLite/Alchemy registry. Docker and
// restricted SQL transport are inert; this is not cold-root or v6 migration proof.
it('recovers an exited owned child in the same API root then records completed stop for the replacement', async () => {
  const f = await fixture();
  try {
    const state = await f.apiStop('warm-recovery');
    expect(f.recoveryPairs).toHaveLength(1);
    const pair = f.recoveryPairs[0]; if (!pair) throw new Error('Missing recovery identity pair');
    expect(pair.after).not.toBe(pair.before);
    expect(state.applicationExecution?.completedStop?.teardown.processIds).toContain(pair.after);
    expect(state.applicationExecution?.completedStop?.teardown.processIds).not.toContain(pair.before);
    expect(state.applicationExecution?.completedStop?.readyRevision).toBe(5);
    expect(state.applicationExecution?.state).toBe('stopped');
    expect(state.epoch).toBeUndefined(); expect(state.pending).toBeUndefined();
    expect(f.container()).toBeUndefined();
    expect(f.volumes.has('inert-workload-data')).toBe(true);
    expect(f.effects).not.toContain('volume-remove');
  } finally { await f.cleanup(); }
}, 20_000);


it('preserves the actual startup primary through dispatcher, operational lease and failed claim release', async () => {
  const f = await fixture(); const releaseFailure = Object.assign(new Error('inert-claim-release-denied'), { code: 'EPERM' });
  seams.releaseFailure = releaseFailure;
  try {
    let failure: unknown;
    try { await f.apiStop('public-startup-failure'); } catch (cause) { failure = cause; }
    expect(failure).toMatchObject({ primaryFailure: { class: 'Error', code: 'APPLICATION_PROCESS_READINESS_TIMEOUT', phase: 'readiness',
      resourceId: expect.stringContaining('runtime:reactive:'), lastHttpStatus: 503 },
      retirementFailures: expect.arrayContaining([{ class: 'Error' }]) });
    if (!(failure instanceof AggregateError)) throw new Error('Expected real authority-release aggregate');
    expect(failure.errors).toContain(releaseFailure);
    expect(Object.getOwnPropertyDescriptor(failure, 'primaryFailure')?.value).not.toHaveProperty('message');
    const stored = await f.read('local-native-operation/v1alpha1');
    expect(stored?.value).toMatchObject({ applicationExecution: { state: 'starting' } });
    expect(JSON.stringify(stored?.value)).not.toContain('completedStop');
  } finally { await f.cleanup(); }
}, 30000);

// Real configured Root/use/teardown path. The same-name replacement is foreign,
// so the real pinned Docker destroy refuses it; no fake stack.destroy is used.
it('keeps callback failure primary when real native teardown refuses foreign replacement', async () => {
  const f = await fixture();
  try {
    let failure: unknown;
    try { await f.runCompleted(async () => { f.swap(); throw f.primary; }); }
    catch (cause) { failure = cause; }
    expect(failure).toMatchObject({ primaryFailure: { class: 'Error' }, operationFailures: [{ class: 'Error' }],
      retirementFailures: expect.arrayContaining([expect.objectContaining({ class: 'Error' })]) });
    if (!(failure instanceof AggregateError)) throw new Error('Expected real native callback/retirement aggregate');
    expect(failure.errors[0]).toBe(f.primary);
    expect(f.container()?.Id).toBe('f'.repeat(64));
    expect(f.effects.some(value => value.startsWith('stop:') || value.startsWith('remove:'))).toBe(false);
    expect(f.effects).not.toContain('volume-remove');
    expect(f.volumes.has(f.resources[0]?.volumeName ?? '')).toBe(true);
  } finally { await f.cleanup(); }
}, 30000);

// Evidence is committed under the original real claim after joined disposal;
// it does not mutate the failed authority frontier or issue completedStop.
it('the public controller autonomously replaces an exited child and keeps its original API epoch', async () => {
  const f = await fixture();
  try {
    const state = await f.apiStop('public-warm-recovery');
    expect(f.recoveryPairs).toHaveLength(1); const pair = f.recoveryPairs[0]; if (!pair) throw new Error('Missing actual identity pair');
    expect(pair.after).not.toBe(pair.before);
    expect(state.applicationExecution?.completedStop?.readyRevision).toBe(5);
    expect(state.applicationExecution?.completedStop?.teardown.processIds).toEqual([pair.after]);
    expect(state.applicationExecution?.state).toBe('stopped');
    expect(f.container()).toBeUndefined(); expect(f.volumes.has('inert-workload-data')).toBe(true);
    for (const pid of [pair.before, pair.after]) {
      try { process.kill(pid, 0); throw new Error('Owned child still present'); }
      catch (cause) { expect(cause).toMatchObject({ code: 'ESRCH' }); }
    }
  } finally { await f.cleanup(); }
}, 30000);

// An engine restart stops the provider container; it is the same container and stores when it returns. The real
// controller re-applies the root, finds it not yet ready, retries after a back-off and returns to Ready on the same
// container (no create, no volume change), and the stop stays reopenable.
it('re-adopts a provider container restarted by its engine instead of ending the application', async () => {
  const f = await fixture();
  try {
    const state = await f.apiStop('public-engine-restart');
    expect(state.applicationExecution).toMatchObject({ state: 'stopped', completedStop: { teardown: expect.anything() } });
    expect(state.applicationExecution?.completedStop?.afterFailure).toBeUndefined();
  } finally { await f.cleanup(); }
}, 120_000);

// A worker restarted during recovery never answers ready. The other child keeps serving; the real controller
// degrades only that member and retries it through the real native root (no complete re-apply), and a stop
// while degraded commits a reopenable stop that a retained successor reopens on the same stores.
it('a recovery restart that never becomes ready degrades one member, keeps the application up and stays reopenable', async () => {
  const f = await fixture();
  try {
    const state = await f.apiStop('public-restart-not-ready');
    expect(state.applicationExecution).toMatchObject({ state: 'stopped', completedStop: { teardown: expect.anything() } });
    expect(state.migration.state).toBe('retained-reopened');
  } finally { await f.cleanup(); }
}, 180_000);

it('a degraded member returns the application to Ready once a retried restart answers', async () => {
  const f = await fixture();
  try {
    const state = await f.apiStop('public-restart-not-ready', 'recovers');
    expect(state.applicationExecution).toMatchObject({ state: 'stopped' });
  } finally { await f.cleanup(); }
}, 180_000);

// Local: an application that fails after Ready keeps its stores and a retained reopen resumes on them.
it('a failure-stopped root reopens retained on the same volume and data, recreating no store', async () => {
  const f = await fixture();
  try {
    const state = await f.apiStop('public-recovery-fatal', 'failure-reopen');
    expect(state.applicationExecution).toMatchObject({ state: 'stopped', completedStop: { teardown: expect.anything() } });
    expect(state.applicationExecution?.completedStop?.afterFailure).toBeUndefined();
    expect(state.migration.state).toBe('retained-reopened');
  } finally { await f.cleanup(); }
}, 30000);

// An unknown failure cannot become a retry grant merely because the child died.
it('the public recovery monitor preserves an unknown failure and refuses stale Ready after lifetime retirement', async () => {
  const f = await fixture();
  try {
    const state = await f.apiStop('public-recovery-fatal');
    expect(state.applicationExecution?.completedStop).toMatchObject({ afterFailure: true });
    expect(f.effects.filter(value => value === 'create')).toHaveLength(1);
    expect(f.container()).toBeUndefined();
    expect(f.volumes.has('inert-workload-data')).toBe(true);
  } finally { await f.cleanup(); }
}, 30000);


it('records the actual initial child close after failed public apply without granting failed-root retirement', async () => {
  const f = await fixture();
  try {
    let failure: unknown;
    try { await f.apiStop('public-startup-failure'); } catch (cause) { failure = cause; }
    expect(failure).toBeDefined();
    expect(seams.spawnIntentVerified).toBe(true);
    const rows = await f.custodyRows(); expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ revision: 3, value: { apiVersion: 'archimancy.initialProcessCustody/v1alpha1', state: 'joined-close' } });
    const value = rows[0]?.value;
    if (!value || typeof value !== 'object') throw new Error('Missing actual child attempt');
    const pid: unknown = Reflect.get(value, 'pid'); if (typeof pid !== 'number') throw new Error('Missing actual PID');
    try { process.kill(pid, 0); throw new Error('Actual child remains alive'); }
    catch (cause) { expect(cause).toMatchObject({ code: 'ESRCH' }); }
    expect(JSON.stringify(rows)).not.toContain('password');
    const authority = await f.read('local-native-operation/v1alpha1');
    expect(JSON.stringify(authority?.value)).not.toContain('completedStop');
    expect(f.volumes.has('inert-workload-data')).toBe(true);
  } finally { await f.cleanup(); }
}, 30000);


it('withholds the durable joined-close transition until the real child close event is joined', async () => {
  const f = await fixture(); let outcome: Promise<unknown> | undefined;
  try {
    seams.holdActualClose = true;
    outcome = f.apiStop('public-startup-failure').catch(cause => cause);
    await vi.waitFor(() => expect(seams.heldActualClose).toBeTypeOf('function'), { timeout: 15000 });
    expect(seams.spawnIntentVerified).toBe(true);
    const before = await f.custodyRows(); expect(before).toHaveLength(1);
    expect(before[0]).toMatchObject({ revision: 2, value: { state: 'spawned', pid: seams.heldActualPid } });
    let resolved = false; void outcome.then(() => { resolved = true; });
    await new Promise(resolve => setTimeout(resolve, 25)); expect(resolved).toBe(false);
    seams.heldActualClose?.(); await outcome;
    expect((await f.custodyRows())[0]).toMatchObject({ revision: 3, value: { state: 'joined-close', pid: seams.heldActualPid } });
    expect(JSON.stringify((await f.read('local-native-operation/v1alpha1'))?.value)).not.toContain('completedStop');
  } finally { seams.holdActualClose = false; seams.heldActualClose?.(); await outcome; await f.cleanup(); }
}, 30000);


it('records no-spawn only after the real absent-executable child error and close are joined', async () => {
  const f = await fixture();
  try {
    await expect(f.apiStop('public-no-spawn')).rejects.toThrow('APPLICATION_PROCESS_START_FAILED');
    expect(seams.spawnIntentVerified).toBe(true);
    const rows = await f.custodyRows(); expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ revision: 2, value: { state: 'no-spawn' } });
    expect(rows[0]?.value).not.toHaveProperty('pid');
    expect(JSON.stringify((await f.read('local-native-operation/v1alpha1'))?.value)).not.toContain('completedStop');
  } finally { await f.cleanup(); }
}, 30000);

it('preserves an unresolved intent when currentness refuses after intent and before the actual spawn', async () => {
  const f = await fixture();
  try {
    seams.failPostIntentCurrentness = true;
    let failure: unknown; try { await f.apiStop('public-startup-failure'); } catch (cause) { failure = cause; }
    expect(failure).toBeDefined(); expect(seams.postIntentCurrentnessChecks).toBeGreaterThanOrEqual(2);
    expect(seams.custodyIntentCommitted).toBe(true); expect(seams.spawnIntentVerified).toBe(false);
    const rows = await f.custodyRows(); expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ revision: 1, value: { state: 'intent' } });
    expect(rows[0]?.value).not.toHaveProperty('pid');
    expect(JSON.stringify((await f.read('local-native-operation/v1alpha1'))?.value)).not.toContain('completedStop');
  } finally { await f.cleanup(); }
}, 30000);

it('the real native root keeps an actually completed migration declaration across genuine v6 relocation', async () => {
  const f = await fixture(true); seams.artifactFailure = undefined; seams.admission = undefined;
  try {
    expect(f.workloads.migrations[0]?.artifact.spec.postgresMigration?.schemaVersion).toBe('archimancy.postgresMigration/v1alpha6');
    const stopped = await f.runCompleted(async runtime => {
      expect(seams.migrationCalls).toBe(1);
      // The privileged setup ran once in the database container before the migration.
      expect(seams.privilegedSetups).toEqual([{ containerId: expect.stringMatching(/^[a-f0-9]{64}$/u), versioned: true }]);
      // Workload grants followed the migration in the same container, and each role was checked.
      expect(seams.workloadGrants).toEqual([{ containerId: seams.privilegedSetups[0]?.containerId }]);
      expect(seams.workloadRoleChecks.every(role => /^archimancy_w_[a-f0-9]{24}$/u.test(role))).toBe(true);
      const next = await f.compileMigrations('migration-two');
      expect(next.migrations[0]?.artifact.spec.sourceDescriptor.frameworkSqlPath)
        .not.toBe(f.workloads.migrations[0]?.artifact.spec.sourceDescriptor.frameworkSqlPath);
      await runtime.apply(next);
      expect(seams.migrationCalls).toBe(1);
      // An update with the same setup script does not run it again.
      expect(seams.privilegedSetups).toHaveLength(1);
      await runtime.checkReady();
      expect(seams.migrationCalls).toBe(1);
    });
    const proof = stopped.completedTeardown;
    if (!proof?.restartEvidence) throw new Error('Missing source-issued complete stop');
    const { restartEvidence, ...priorFormat } = proof;
    // The stop records each database's applied journal, which the next start's migrations must extend.
    expect(restartEvidence.migrations).toEqual([
      { nodeId: f.workloads.migrations[0]?.nodeId, digest: expect.stringMatching(/^sha256:[a-f0-9]{64}$/u),
        applied: [{ key: '0000_records.sql', hash: expect.stringMatching(/^[a-f0-9]{64}$/u), createdAt: 1700000000000 }] },
    ]);
    expect(validateApplicationLocalCompletedTeardownRecord(structuredClone(proof))).toEqual(proof);
    const appliedRow = restartEvidence.migrations[0]?.applied?.[0];
    if (!appliedRow) throw new Error('Missing applied journal');
    for (const applied of [[{ ...appliedRow, hash: 'unverified' }], [appliedRow, appliedRow], [{ ...appliedRow, extra: true }]]) {
      expect(() => validateApplicationLocalCompletedTeardownRecord({ ...proof, restartEvidence: { ...restartEvidence,
        migrations: restartEvidence.migrations.map(row => ({ ...row, applied })) } })).toThrow('LOCAL_APPLICATION_STOP_RECORD_INVALID');
    }
    expect(validateApplicationLocalCompletedTeardownRecord(structuredClone(priorFormat))).toEqual(priorFormat);
    expect(() => validateApplicationLocalCompletedTeardownRecord({ ...proof,
      restartEvidence: { ...restartEvidence, migrations: [{ nodeId: 'neutral', digest: 'unverified' }] },
    })).toThrow('LOCAL_APPLICATION_STOP_RECORD_INVALID');
    expect(() => validateApplicationLocalCompletedTeardownRecord({ ...proof,
      restartEvidence: { ...restartEvidence, migrations: [...restartEvidence.migrations, ...restartEvidence.migrations] },
    })).toThrow('LOCAL_APPLICATION_STOP_RECORD_INVALID');
    expect(seams.migrationCalls).toBe(1);
  } finally { seams.inertMigration = false; await rm(f.root, { recursive: true, force: true }); }
});


it('the real native update refuses original source drift before any second migration effect', async () => {
  const f = await fixture(true); seams.artifactFailure = undefined; seams.admission = undefined;
  try {
    await expect(f.runCompleted(async runtime => {
      const next = await f.compileMigrations('migration-two');
      const source = f.workloads.migrations[0]?.artifact.spec.sourceDescriptor.frameworkSqlPath;
      if (typeof source !== 'string') throw new Error('Missing original source');
      await writeFile(source, 'SELECT 999;');
      await runtime.apply(next);
    })).rejects.toThrow('SOURCE_DRIFT');
    expect(seams.migrationCalls).toBe(1);
  } finally { seams.inertMigration = false; await rm(f.root, { recursive: true, force: true }); }
});

it('preserves the first failed recovery SQL check through the real public controller and teardown chain', async () => {
  const f = await fixture();
  try { const state = await f.apiStop('public-recovery-timeout'); expect(state.applicationExecution?.completedStop).toMatchObject({ afterFailure: true }); }
  finally { await f.cleanup(); }
}, 30000);

// A recovery re-applies exactly the last completed generation, whose migrations completed and are only continued
// (never re-run) by recovery. A recovery that stopped after its apply (a provider still coming back) can therefore be
// retried on the same open migration scope; the SQL is not repeated. A changed generation still needs a completed one.
it('the real open migration scope continues a retried recovery of the completed generation without repeating SQL', async () => {
  const f = await fixture(true); seams.artifactFailure = undefined; seams.admission = undefined;
  try {
    await f.runCompleted(async runtime => {
      expect(seams.migrationCalls).toBe(1);
      const original = new TimeoutError();
      seams.ready.mockRejectedValueOnce(original);
      await expect(runtime.reconcile(f.workloads)).rejects.toBe(original);
      await expect(runtime.reconcile(f.workloads)).resolves.toBeDefined();
      expect(seams.migrationCalls).toBe(1);
    });
  } finally { seams.inertMigration = false; await f.cleanup(); }
}, 30000);


it('a cancelled attempt fences the real native root before recovery effects but exact Alchemy retirement still retains data', async () => {
  const f = await fixture();
  let joined = () => {};
  try {
    await f.runCompleted(async runtime => {
      const attempt = createLocalNativeRecoveryAttempt({ policy: { attemptTimeoutMs: 10000 }, assertCurrent: async () => {} }); joined = attempt.joined;
      attempt.cancelForClose(); const before = [...f.effects];
      await expect(runtime.reconcile(f.workloads, attempt)).rejects.toThrow('CANCELLED_ON_CLOSE');
      expect(f.effects).toEqual(before);
      attempt.joined();
    });
    expect(f.container()).toBeUndefined(); expect(f.volumes.has('inert-workload-data')).toBe(true);
    expect(f.effects).not.toContain('volume-remove');
    expect(f.effects.filter(value => value.startsWith('stop:') || value.startsWith('remove:'))).toEqual([`stop:${'c'.repeat(64)}`, `remove:${'c'.repeat(64)}`]);
  } finally { joined(); await f.cleanup(); }
});
it('an attempt through the real native root continues the completed migration without re-executing SQL', async () => {
  const f = await fixture(true); seams.artifactFailure = undefined; seams.admission = undefined;
  let joined = () => {};
  try {
    await f.runCompleted(async runtime => {
      const attempt = createLocalNativeRecoveryAttempt({ policy: { attemptTimeoutMs: 10000 }, assertCurrent: async () => {} }); joined = attempt.joined;
      expect(seams.migrationCalls).toBe(1);
      await runtime.reconcile(f.workloads, attempt);
      await runtime.checkReady(); await attempt.assertCurrent();
      expect(seams.migrationCalls).toBe(1);
      // Keep the execution signal connected after root apply until its owner
      // joins, including the controller's later readiness/CAS boundary.
      attempt.cancelForClose();
      await expect(runtime.checkReady()).rejects.toThrow('CANCELLED_ON_CLOSE');
      attempt.joined();
    });
    expect(f.container()).toBeUndefined(); expect(f.volumes.has('inert-workload-data')).toBe(true);
  } finally { joined(); seams.inertMigration = false; await f.cleanup(); }
});


it('the real native root re-proves an expired SQLite epoch before any resumed recovery effect or retirement signal', async () => {
  const f = await fixture(); let before: string[] = []; const attemptCheck = vi.fn(async () => {});
  try {
    const outcome = await f.runCompleted(async runtime => {
      const active = seams.active; if (!active) throw Error('NEUTRAL_ACTUAL_CLAIM_MISSING');
      // Labelled suspension seam: expire the real SQLite lease, without an OS
      // sleep, renewal, successor epoch or fake assertCurrent callback.
      expect(await active.store.renew(active.claim, Date.now() - 60000, 1)).toBe(true);
      before = [...f.effects];
      await expect(runtime.reconcile(f.workloads, { signal: new AbortController().signal, assertCurrent: attemptCheck }))
        .rejects.toThrow('expired or ownership was lost');
      expect(attemptCheck).not.toHaveBeenCalled();
      expect(f.effects).toEqual(before);
    }).catch(cause => cause);
    expect(outcome).toBeInstanceOf(Error);
    expect(f.effects).toEqual(before); expect(f.container()?.Id).toBe('c'.repeat(64));
    expect(f.volumes.has('inert-workload-data')).toBe(true);
  } finally { await f.cleanup(); }
});
